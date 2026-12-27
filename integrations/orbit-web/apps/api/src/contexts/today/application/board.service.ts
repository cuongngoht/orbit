// ORBIT TODAY (F3): what waits for a person, in one list. It is made when it is asked for, in one snapshot: what the
// sources that still prove the right to it found, and what waits inside Orbit, read from whoever decides on that. Nothing
// is asked of a provider or a model for it, and reading it changes nothing -- that a person has SEEN something is said by
// their page, in a request of its own.
//
// A page after the first goes on from the moment the first was made: what was due that day is due that day there too, so
// nothing changes its place between two pages. What may be shown is always decided now.
import { Inject, Injectable } from "@nestjs/common";
import {
  checkTodayNamed,
  checkTodayQuery,
  checkTodaySeen,
  TODAY_DELEGATION_LIMITS,
  TODAY_DONE_DAYS,
  TODAY_ENTRY_KINDS,
  TODAY_GROUPS,
  TODAY_LIST_LIMITS,
  TODAY_ORIGINS,
  TODAY_PLAN_LIMITS,
  TODAY_PROVIDERS,
  TODAY_TALK_DONE_HOURS,
  TODAY_TIERS,
  type TodayBoard,
  type TodayCoverage,
  type TodayFilter,
  type TodayFilterChoices,
  type TodayItemDetail,
  type TodayItemPage,
  type TodayItemView,
  type TodayLinkView,
  type TodayNamed,
  type TodayPage,
  type TodayPreferences,
  type TodayProvider,
  type TodaySeen,
  type TodaySourceBehind,
  type TodaySourceStanding,
} from "@orbit-web/contracts";
import { accepted } from "../../../common/errors.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { AccountStore } from "../../../infra/accounts/stores.js";
import { Db } from "../../../infra/db/db.js";
import { MicrosoftApps } from "../../../infra/microsoft/app-in-use.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { instantOf, invalid, missing } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { inDays } from "../domain/due.js";
import { isListed, itemIdOf, ofItem, ofOrbitWork, type Entry, type FoundItem } from "../domain/entry.js";
import { asksAgain, foldedChanges, linkView, namesOf } from "../domain/links.js";
import { orbitKeyOf, type MissionNamed, type OrbitWork } from "../domain/orbit-work.js";
import { agendaOf, planned } from "../domain/plan.js";
import { byRank, isTheirs, momentOf, passes, placed, type Moment, type Placed } from "../domain/ranking.js";
import { sourceTitle } from "../domain/scopes.js";
import { proves, standingOf } from "../domain/showing.js";
import { TodayBoardReader, type ItemRecord } from "../infrastructure/board.reader.js";
import { summaryOf, TodayBriefingRepository } from "../infrastructure/briefings.repository.js";
import { TodayConnectionRepository } from "../infrastructure/connections.repository.js";
import { TodayLinkReader } from "../infrastructure/links.reader.js";
import { TodayPlanRepository } from "../infrastructure/plans.repository.js";
import { TodayPreferencesRepository } from "../infrastructure/preferences.repository.js";
import { TodayReminderRepository } from "../infrastructure/reminders.repository.js";
import { TodaySourceRepository, type TodaySource } from "../infrastructure/sources.repository.js";
import { OrbitWorkReader } from "./orbit-work.js";

const DAY = 86_400_000;
const RESOURCE = "today:items";
const ITEM = "The item";
const EVER = new Date(0).toISOString();
const iso = (ms: number): string => new Date(ms).toISOString();

export interface WatchedSource extends TodaySource {
  standing: TodaySourceStanding;
  // What it found may be shown.
  proven: boolean;
}

// One item that may be shown now, whole; what the account watches, and how its person's day runs.
export interface ShownItem {
  record: ItemRecord;
  preferences: TodayPreferences;
  sources: WatchedSource[];
}

// The list of an account as it stands: everything on it, each in its place.
export interface TodayList {
  entries: Placed[];
  moment: Moment;
  preferences: TodayPreferences;
  sources: WatchedSource[];
  // Not all of Orbit's own was read: there is more of it than a list holds.
  cut: boolean;
}

interface Cursor {
  // The moment the list was made, and the last of it that was shown.
  at: number;
  after: string;
}

const cursorOf = (at: number, last: Placed): string => Buffer.from(JSON.stringify([iso(at), last.order])).toString("base64url");

function readCursor(v: string, now: number): Cursor {
  const [at, after] = parsed(v);
  const instant = instantOf(at);
  if (instant === null || Date.parse(instant) > now || typeof after !== "string" || !/^\d\|/.test(after)) throw invalid("invalid_request", "cursor must be one a page of this list gave");
  return { at: Date.parse(instant), after };
}

function parsed(v: string): unknown[] {
  try {
    const read: unknown = JSON.parse(Buffer.from(v, "base64url").toString("utf8"));
    return Array.isArray(read) ? read : [];
  } catch {
    return [];
  }
}

@Injectable()
export class TodayBoardService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(TodayPreferencesRepository) private readonly preferences: TodayPreferencesRepository,
    @Inject(TodayConnectionRepository) private readonly connections: TodayConnectionRepository,
    @Inject(TodaySourceRepository) private readonly sources: TodaySourceRepository,
    @Inject(TodayBoardReader) private readonly kept: TodayBoardReader,
    @Inject(TodayLinkReader) private readonly linked: TodayLinkReader,
    @Inject(TodayPlanRepository) private readonly plans: TodayPlanRepository,
    @Inject(TodayReminderRepository) private readonly reminders: TodayReminderRepository,
    @Inject(TodayBriefingRepository) private readonly briefings: TodayBriefingRepository,
    @Inject(MicrosoftApps) private readonly microsoft: MicrosoftApps,
    @Inject(AccountStore) private readonly accounts: AccountStore,
    @Inject(OrbitWorkReader) private readonly own: OrbitWorkReader,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // ---- what is asked --------------------------------------------------------------------------------------------------

  // The first of every group, and how much there is of each.
  async board(actor: Actor, q: Record<string, unknown>): Promise<TodayBoard> {
    const { filter, limit } = accepted(checkTodayQuery(q));
    const orbitId = await this.reading(actor);
    return this.db.snapshot(async () => {
      const now = this.clock.now().getTime();
      const list = await this.list(orbitId, now);
      const asked = list.entries.filter((e) => passes(e, filter));
      const pages = TODAY_GROUPS.map((g) => pageOf(asked.filter((e) => e.group === g), limit, now));
      const looks = await this.kept.looks(orbitId, pages.flatMap((p) => p.entries.flatMap((e) => e.itemId ?? [])));
      const theirs = list.entries.filter(isTheirs);
      const briefing = await this.briefings.newest(orbitId);
      return {
        day: list.moment.day,
        timezone: list.moment.timezone,
        groups: byName(TODAY_GROUPS, (_, i) => shown(pages[i] as Page, looks)),
        counts: byName(TODAY_GROUPS, (g) => list.entries.filter((e) => e.group === g).length),
        needsYou: theirs.length,
        pressing: byName(TODAY_TIERS, (t) => theirs.filter((e) => e.tier === t).length),
        waitingForYou: whoWaits(theirs),
        agenda: agendaOf(list.entries).slice(0, TODAY_PLAN_LIMITS.agenda),
        pins: pinnedOn(list),
        briefing: briefing === null ? null : summaryOf(briefing),
        choices: choicesOf(list, filter),
        coverage: await this.coverage(orbitId, list),
        setup: {
          company: await this.kept.company(orbitId),
          connections: (await this.connections.live(orbitId)).length,
          day: (await this.preferences.get(orbitId)) !== null,
          certificateRunsOutAt: (await this.accounts.firstCustomer()) === orbitId ? await this.microsoft.runsOutAt() : null,
        },
        asOf: iso(now),
      };
    });
  }

  // More of one group, or of everything in turn.
  async page(actor: Actor, q: Record<string, unknown>): Promise<TodayItemPage> {
    const query = accepted(checkTodayQuery(q));
    const orbitId = await this.reading(actor);
    return this.db.snapshot(async () => {
      const now = this.clock.now().getTime();
      const cursor = query.cursor === null ? null : readCursor(query.cursor, now);
      const at = cursor?.at ?? now;
      const { entries } = await this.list(orbitId, now, { at });
      const asked = entries.filter((e) => passes(e, query.filter) && (query.group === null || e.group === query.group));
      const page = pageOf(cursor === null ? asked : asked.filter((e) => e.order > cursor.after), query.limit, at);
      const looks = await this.kept.looks(orbitId, page.entries.flatMap((e) => e.itemId ?? []));
      return { ...shown(page, looks), total: asked.length, asOf: iso(at) };
    });
  }

  // One of them, with what became of it. What is not on the list -- another account's, one the person may not see now, one
  // that is long over -- does not exist here.
  async item(actor: Actor, key: string): Promise<TodayItemDetail> {
    const orbitId = await this.reading(actor);
    return this.db.snapshot(async () => {
      const itemId = itemIdOf(key);
      const now = this.clock.now().getTime();
      return itemId === null ? this.ownDetail(orbitId, key, now) : this.itemDetail(orbitId, itemId, now);
    });
  }

  // What things are called that something else names by their keys (a CEO's answer, its plan of the day): those the person
  // may see now, on the list or not.
  async named(actor: Actor, q: Record<string, unknown>): Promise<TodayNamed> {
    const { keys } = accepted(checkTodayNamed(q));
    const orbitId = await this.reading(actor);
    return this.db.snapshot(async () => {
      const now = this.clock.now().getTime();
      const list = await this.list(orbitId, now);
      const views = await this.views(orbitId, list, keys);
      return { day: list.moment.day, timezone: list.moment.timezone, items: keys.flatMap((k) => views.get(k) ?? []), asOf: iso(now) };
    });
  }

  // The person has seen what happened to an item up to there; what they were reminded of about it, they know now.
  async seen(actor: Actor, key: string, body: unknown): Promise<TodaySeen> {
    const { upTo } = accepted(checkTodaySeen(body));
    const orbitId = await this.reading(actor);
    const itemId = itemIdOf(key);
    if (itemId === null) throw missing(ITEM);
    return this.db.tx(async () => {
      const at = this.clock.now().getTime();
      if ((await this.shown(orbitId, itemId, at)) === null) throw missing(ITEM);
      const [moved, told] = [await this.plans.seen(orbitId, itemId, upTo, iso(at)), await this.reminders.readOf(orbitId, key, iso(at))];
      if (moved || told > 0) await this.outbox.touched(orbitId, ["today"]);
      const look = (await this.kept.looks(orbitId, [itemId])).get(itemId);
      return { upTo: look?.readSeq ?? 0, lookedAt: look?.at ?? iso(at) };
    });
  }

  private async reading(actor: Actor): Promise<string> {
    assertPerson(actor, "reads Orbit Today");
    await this.governance.authorizeRead(actor, "today.read", RESOURCE);
    return actor.command.orbitId;
  }

  // ---- the list ---------------------------------------------------------------------------------------------------------

  // Everything on an account's list, in order. `now` decides what may be shown; `at`, where each stands; `doneSince`, how
  // far back what ended goes (at least TODAY_DONE_DAYS; a conversation, TODAY_TALK_DONE_HOURS).
  async list(orbitId: string, now: number, { at = now, doneSince = at }: { at?: number; doneSince?: number } = {}): Promise<TodayList> {
    const preferences = await this.preferences.inEffect(orbitId);
    const sources = await this.watched(orbitId, preferences.syncMinutes, now);
    const since = iso(Math.min(doneSince, at - TODAY_DONE_DAYS * DAY));
    const items = await this.withMissions(orbitId, await this.kept.items(orbitId, provenIds(sources), since));
    const { work, more } = await this.own.waiting(orbitId);
    const own = [...work, ...(await this.own.settled(orbitId, since))];
    const moment = momentOf(preferences, at);
    const talksSince = Math.min(doneSince, at - TODAY_TALK_DONE_HOURS * 3_600_000);
    const found = items.map((i) => ofItem(i.found, preferences.timezone)).filter((e) => isListed(e, Date.parse(since), talksSince));
    const said = await this.saidThere(orbitId, own, found);
    const entries: Entry[] = [...found, ...ofOrbitWork(own.filter((w) => !said.has(w.key)), preferences.timezone)];
    return { entries: await this.placed(orbitId, entries, moment), moment, preferences, sources, cut: more };
  }

  // To take the draft of a review is no second thing beside the review itself: while the list says of the pull request how
  // its draft stands, the decision about that draft is found there.
  private async saidThere(orbitId: string, own: readonly OrbitWork[], found: readonly Entry[]): Promise<Set<string>> {
    const drafts = own.filter((w) => w.kind === "decision" && w.type === "acceptance" && w.mission !== null);
    const about = await this.kept.reviewsOf(orbitId, drafts.map((w) => (w.mission as MissionNamed).id));
    const on = new Set(found.map((e) => e.itemId));
    return new Set(drafts.filter((w) => on.has(about.get((w.mission as MissionNamed).id) ?? "")).map((w) => w.key));
  }

  // Each in its place, with what the person planned for it.
  private async placed(orbitId: string, entries: readonly Entry[], moment: Moment): Promise<Placed[]> {
    return placed(planned(entries, await this.plans.all(orbitId), moment.now), moment);
  }

  // These items, also those that ended before a list goes back to: as far as they may be shown now.
  async older(orbitId: string, { sources, preferences, moment }: TodayList, itemIds: readonly string[]): Promise<Placed[]> {
    const items = await this.withMissions(orbitId, await this.kept.items(orbitId, provenIds(sources), EVER, itemIds));
    return this.placed(orbitId, items.map((i) => ofItem(i.found, preferences.timezone)), moment);
  }

  // What these keys name, as it is now: only what may be shown of them.
  async views(orbitId: string, list: TodayList, keys: readonly string[]): Promise<Map<string, TodayItemView>> {
    const on = new Map(list.entries.map((e) => [e.view.key, e]));
    const entries = [...keys.flatMap((k) => on.get(k) ?? []), ...(await this.older(orbitId, list, keys.flatMap((k) => (on.has(k) ? [] : (itemIdOf(k) ?? [])))))];
    const looks = await this.kept.looks(orbitId, entries.flatMap((e) => e.itemId ?? []));
    return new Map(entries.map((e) => [e.view.key, viewOf(e, looks)]));
  }

  // What the account watches, each with how it stands now.
  async watching(orbitId: string): Promise<WatchedSource[]> {
    return this.watched(orbitId, (await this.preferences.inEffect(orbitId)).syncMinutes, this.clock.now().getTime());
  }

  private async watched(orbitId: string, usualMinutes: number, now: number): Promise<WatchedSource[]> {
    const states = new Map((await this.connections.live(orbitId)).map((c) => [c.view.id, c.view.state]));
    return (await this.sources.list(orbitId)).map((s) => {
      const connection = states.get(s.view.connectionId) ?? "ended";
      return { ...s, standing: standingOf(s.view, connection, usualMinutes, now), proven: proves(s.view, connection, now) };
    });
  }

  // Each with the mission made of it, and whether that one asks for its person: it is at work, and the item changed since.
  private async withMissions(orbitId: string, records: ItemRecord[]): Promise<ItemRecord[]> {
    const missions = await this.linked.missions(orbitId, records.map((r) => r.found.id));
    const atWork = [...missions].filter(([, m]) => m.mission.state === "open").map(([itemId, { knownSeq }]) => ({ itemId, knownSeq }));
    const since = await this.linked.changesOf(orbitId, atWork);
    return records.map((r) => {
      const { mission, knownMessageAt = null } = missions.get(r.found.id) ?? {};
      const asks = mission !== undefined && asksAgain({ mission, requirement: null, followed: false, knownMessageAt }, foldedChanges(since.get(r.found.id) ?? []), r.found.talk);
      return { ...r, found: { ...r.found, mission: mission === undefined ? null : { ...mission, asks } } };
    });
  }

  // How many things at these providers were the person's when they were last read, and are not shown.
  async hidden(orbitId: string, { sources }: TodayList, providers: readonly TodayProvider[] = TODAY_PROVIDERS): Promise<number> {
    return this.kept.hidden(orbitId, sources.filter((s) => s.proven || !providers.includes(s.view.provider)).map((s) => s.view.id));
  }

  async coverage(orbitId: string, list: TodayList): Promise<TodayCoverage> {
    const { sources, preferences, cut } = list;
    const paused = sources.filter((s) => s.standing === "paused").length;
    const behind = sources.filter((s) => !["paused", "updated"].includes(s.standing)).sort((a, b) => PRESSING.indexOf(a.standing) - PRESSING.indexOf(b.standing));
    const wanted = sources.length - paused;
    const hidden = await this.hidden(orbitId, list);
    const read = sources.flatMap((s) => s.view.lastSuccessAt ?? []).sort();
    return {
      sources: wanted,
      updated: wanted - behind.length,
      behind: behind.slice(0, TODAY_LIST_LIMITS.behind).map(behindOf),
      paused,
      readingOn: preferences.discoveryOn,
      hidden,
      complete: wanted > 0 && behind.length === 0 && paused === 0 && hidden === 0 && !cut,
      lastReadAt: read.at(-1) ?? null,
    };
  }

  // ---- one of them ------------------------------------------------------------------------------------------------------

  // An item with all that is known of it, if it may be shown now: one that is the person's, that ended in the last days, or
  // that a mission still works on.
  async shown(orbitId: string, itemId: string, now: number): Promise<ShownItem | null> {
    const preferences = await this.preferences.inEffect(orbitId);
    const sources = await this.watched(orbitId, preferences.syncMinutes, now);
    const [record] = await this.withMissions(orbitId, await this.kept.items(orbitId, provenIds(sources), iso(now - TODAY_DONE_DAYS * DAY), [itemId]));
    return record === undefined ? null : { record, preferences, sources };
  }

  // What is known of it alone.
  async showable(orbitId: string, itemId: string, now: number): Promise<FoundItem | null> {
    return (await this.shown(orbitId, itemId, now))?.record.found ?? null;
  }

  // Those of these that may be shown now, however long ago they ended.
  async showing(orbitId: string, itemIds: readonly string[], now: number): Promise<Map<string, FoundItem>> {
    const sources = await this.watched(orbitId, (await this.preferences.inEffect(orbitId)).syncMinutes, now);
    const items = await this.kept.items(orbitId, provenIds(sources), EVER, itemIds);
    return new Map(items.map((i) => [i.found.id, i.found]));
  }

  // Those of these whose text is kept, but may not be shown now: nothing proves the right to it, or the provider says there
  // is none any more.
  async withheld(orbitId: string, itemIds: readonly string[], now: number): Promise<Set<string>> {
    const kept = await this.kept.kept(orbitId, itemIds);
    if (kept.length === 0) return new Set();
    const showing = await this.showing(orbitId, kept, now);
    return new Set(kept.filter((id) => !showing.has(id)));
  }

  // What was made of an item, with what became of it since.
  async links(orbitId: string, { record: { found }, preferences }: ShownItem): Promise<TodayLinkView[]> {
    const links = await this.linked.ofItem(orbitId, found.id);
    if (links.length === 0) return [];
    const events = await this.linked.changesOf(orbitId, [{ itemId: found.id, knownSeq: Math.min(...links.map((l) => l.knownSeq)) }]);
    return links.map((l) => linkView(l, events.get(found.id) ?? [], found, preferences.timezone));
  }

  private async itemDetail(orbitId: string, itemId: string, now: number): Promise<TodayItemDetail> {
    const on = await this.shown(orbitId, itemId, now);
    if (on === null) throw missing(ITEM);
    const { record, preferences, sources } = on;
    const looks = await this.kept.looks(orbitId, [itemId]);
    const look = looks.get(itemId);
    const history = await this.kept.history(orbitId, itemId, look?.readSeq ?? 0, TODAY_LIST_LIMITS.history);
    const moment = momentOf(preferences, now);
    const [entry] = await this.placed(orbitId, [ofItem(record.found, preferences.timezone)], moment);
    return {
      item: viewOf(entry as Placed, looks),
      day: moment.day,
      timezone: moment.timezone,
      baseRef: record.baseRef,
      headSha: record.headSha,
      fork: record.fork,
      createdAt: record.createdAt,
      foundIn: sources.filter((s) => record.found.sources.includes(s.view.id)).map((s) => ({ sourceId: s.view.id, title: sourceTitle(s.view) })),
      rounds: await this.kept.rounds(orbitId, itemId),
      history: history.map((e) => inDays(e, record.found.provider, preferences.timezone)),
      upTo: history[0]?.seq ?? 0,
      lookedAt: look?.at ?? null,
      links: await this.links(orbitId, on),
      named: await this.linked.named(orbitId, itemId, namesOf(record.found), TODAY_DELEGATION_LIMITS.named),
      company: await this.kept.company(orbitId),
      asOf: iso(now),
    };
  }

  // One of Orbit's own: its history is where it is decided, not here.
  private async ownDetail(orbitId: string, key: string, now: number): Promise<TodayItemDetail> {
    if (orbitKeyOf(key) === null) throw missing(ITEM);
    const preferences = await this.preferences.inEffect(orbitId);
    const own = [...(await this.own.waiting(orbitId)).work, ...(await this.own.settled(orbitId, iso(now - TODAY_DONE_DAYS * DAY)))];
    const moment = momentOf(preferences, now);
    const entry = (await this.placed(orbitId, ofOrbitWork(own, preferences.timezone), moment)).find((e) => e.view.key === key);
    if (entry === undefined) throw missing(ITEM);
    return { item: viewOf(entry, new Map()), day: moment.day, timezone: moment.timezone, baseRef: null, headSha: null, fork: false, createdAt: null, foundIn: [], rounds: [], history: [], upTo: 0, lookedAt: null, links: [], named: [], company: true, asOf: iso(now) };
  }
}

// All that is pinned and not over, as the person ordered it.
export const pinnedOn = (list: TodayList): string[] => list.entries.filter((e) => e.view.done === null && e.view.plan.pinned).sort(byRank).map((e) => e.view.key);

// What keeps a source from being up to date, what needs a person first.
const PRESSING: readonly TodaySourceStanding[] = ["signed_out", "access_lost", "unconfirmed", "failing", "late", "reading"];

export const behindOf = ({ view: v, standing }: WatchedSource): TodaySourceBehind => ({ sourceId: v.id, connectionId: v.connectionId, provider: v.provider, title: sourceTitle(v), standing, trouble: v.trouble, lastSuccessAt: v.lastSuccessAt });

const provenIds = (sources: readonly WatchedSource[]): string[] => sources.filter((s) => s.proven).map((s) => s.view.id);

function byName<K extends string, V>(names: readonly K[], of: (name: K, i: number) => V): Record<K, V> {
  return Object.fromEntries(names.map((n, i) => [n, of(n, i)])) as Record<K, V>;
}

// ---- pages ----------------------------------------------------------------------------------------------------------------

type Looks = Awaited<ReturnType<TodayBoardReader["looks"]>>;

interface Page {
  entries: Placed[];
  total: number;
  nextCursor: string | null;
}

function pageOf(asked: readonly Placed[], limit: number, at: number): Page {
  const entries = asked.slice(0, limit);
  const last = entries.at(-1);
  return { entries, total: asked.length, nextCursor: asked.length > limit && last !== undefined ? cursorOf(at, last) : null };
}

const shown = (p: Page, looks: Looks): TodayPage => ({ items: p.entries.map((e) => viewOf(e, looks)), total: p.total, nextCursor: p.nextCursor });

function viewOf(e: Placed, looks: Looks): TodayItemView {
  const look = e.itemId === null ? null : { seen: looks.has(e.itemId), changes: looks.get(e.itemId)?.changes ?? 0 };
  return { ...e.view, group: e.group, tier: e.tier, look };
}

// ---- what is said of all of it -------------------------------------------------------------------------------------------

// Who waits for the person, the one with the most first.
function whoWaits(theirs: readonly Placed[]): TodayBoard["waitingForYou"] {
  const by = new Map<string, TodayBoard["waitingForYou"][number]>();
  for (const { view } of theirs) {
    if (view.waiting === null) continue;
    const id = view.waiting.employeeId ?? `${view.origin}:${view.waiting.name}`;
    by.set(id, { ...view.waiting, origin: view.origin, items: (by.get(id)?.items ?? 0) + 1 });
  }
  return [...by.values()].sort((a, b) => b.items - a.items || a.name.localeCompare(b.name));
}

// What there is to choose from: only what leads to something, and what was chosen already.
function choicesOf({ entries, sources }: TodayList, filter: TodayFilter): TodayFilterChoices {
  const origins = new Set(entries.map((e) => e.view.origin));
  const kinds = new Set(entries.map((e) => e.view.kind));
  const finds = new Set(entries.flatMap((e) => e.sources));
  return {
    origins: TODAY_ORIGINS.filter((o) => origins.has(o)),
    sources: sources.filter((s) => finds.has(s.view.id) || s.view.id === filter.source).map(({ view }) => ({ id: view.id, provider: view.provider, title: sourceTitle(view) })),
    kinds: TODAY_ENTRY_KINDS.filter((k) => kinds.has(k)),
    states: [...new Set(entries.flatMap((e) => e.view.state ?? []))].sort((a, b) => a.localeCompare(b)),
  };
}
