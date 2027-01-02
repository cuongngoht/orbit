// WHAT ORBIT TODAY KNOWS OF ITS OWNER'S WORK, AS SOMETHING A RESPONSIBILITY FINDS (pure). Today reads what is its owner's at
// a provider, as far as they may, and says of it what the provider's own events say: it became theirs, its commit or its state
// is another. So it is asked the same questions as those (provider-findings.ts), and one thing is called the same whichever of
// the two tells of it -- what a webhook said first is not found again when Today reads it.
//
//   - Only ITS OWNER'S: an issue or a work item that is assigned to them, a pull request they are asked to review. What others
//     have, Today does not know -- nor a label, a comment or a check, which are not said to be missing.
//   - What was theirs before anybody watched is no news. It is there: what is so, and what there is to do, says it.
//   - Nothing of a conversation is ever found here: what was written to a person is theirs to give away.
import type { StandingCondition, TodayEventType, TodayRoundBasis } from "@orbit-web/contracts";
import { azurePull, azureWorkItem, inKey, type NewsOf, type ProviderNews, type ToldOfThing } from "../../automation/domain/provider-news.js";
import { lineOf } from "../../shared/domain.js";
import { dayAtProvider } from "../../today/domain/due.js";
import { objectNumberOf } from "../../today/domain/scopes.js";
import { FACTS_ROOM, factsWithin } from "./facts.js";
import type { ToDo } from "./gathering.js";
import { cameTo, exactly, known, REOPENED, type Moment } from "./moments.js";
import type { Found, Occurrence, OccurrenceFacts } from "./occurrence.js";
import type { Place, Repository } from "./places.js";
import { asItIs, everyRound, foundOf, happenedTo, lately, standsSo, type Thing } from "./provider-findings.js";
import { localDay, workingDaysLater, type WorkingTime } from "./working-time.js";

export const TODAY = "today";
const HOUR = 3_600_000;
const DAY = 86_400_000;
const ms = (at: string): number => Date.parse(at);

// One thing of its owner's, as Today has it now.
export interface OnToday {
  id: string;
  provider: "github" | "azure_devops";
  // By its provider's own ids (today/domain/scopes.ts), and where that is.
  objectKey: string;
  place: Place;
  kind: "issue" | "pull_request" | "work_item";
  label: string;
  title: string;
  url: string;
  itemType: string | null;
  state: string;
  author: string | null;
  // Who it is assigned to, or whose review is asked for (null: the provider only says that it is the owner's).
  assignee: string | null;
  owner: string;
  dueAt: string | null;
  base: string | null;
  commit: string | null;
  draft: boolean;
  fork: boolean;
  createdAt: string | null;
  // Whether it is its owner's now, and since when it is this time.
  open: boolean;
  round: { startedAt: string; basis: TodayRoundBasis };
  // When anything last happened to it.
  movedAt: string;
}
// What Today wrote down of it. Of a state, after when it came to it at the earliest.
export interface TodayTold {
  itemId: string;
  type: TodayEventType;
  detail: Readonly<Record<string, string | number | boolean | null>>;
  at: string;
  after: string | null;
}
// It was closed, and was its owner's again: that it was reopened is somewhere between the two.
export interface Again {
  itemId: string;
  after: string;
  at: string;
}

const isPull = (i: OnToday): boolean => i.kind === "pull_request";
// (By the name of its organization, as its events say it: its id is Today's alone.)
export function subjectOf(i: Pick<OnToday, "provider" | "kind" | "objectKey" | "place">): string {
  if (i.kind === "work_item") return azureWorkItem(i.place.owner, objectNumberOf(i.objectKey));
  return i.provider === "azure_devops" ? azurePull(i.objectKey.split(":")[3] as string, objectNumberOf(i.objectKey)) : i.objectKey;
}

// What a thing that is called so here is called there. (`organizations`: those at Azure DevOps that Today reads, by id and name.)
export function namesOnToday(subject: string, organizations: readonly { id: string; name: string }[]): string[] {
  const [provider, kind, where, number] = subject.split(":");
  if (where === undefined || number === undefined) return [];
  if (provider === "github") return kind === "issue" || kind === "pull" ? [subject] : [];
  if (provider !== "azure") return [];
  if (kind === "pull") return organizations.map((o) => `azure:pull:${o.id}:${where}:${number}`);
  return kind === "work_item" ? organizations.filter((o) => o.name.toLowerCase() === where).map((o) => `azure:work_item:${o.id}:${number}`) : [];
}

// It, in the words of an event: how it stands now, but for what one event of it says it was then.
function newsOf(i: OnToday, over: Partial<ProviderNews>): ProviderNews {
  const names = i.assignee === null ? [i.owner] : i.provider === "github" ? i.assignee.split(", ") : [i.assignee];
  return {
    kind: i.kind, thing: subjectOf(i), says: [], at: i.movedAt, place: { owner: i.place.owner, project: i.place.project, projectId: null, repository: i.place.name ?? null, repositoryId: null }, number: objectNumberOf(i.objectKey), name: null,
    title: lineOf(i.title, 300).trim() || i.label, url: i.url, type: i.itemType, state: i.state, open: i.open, labels: [], assignees: isPull(i) ? [] : names, reviewers: isPull(i) ? names : [], author: i.author, by: null, priority: null,
    severity: null, branch: null, base: i.base, commit: i.commit, draft: isPull(i) ? i.draft : null, fork: isPull(i) ? i.fork : null, review: null, pulls: [], since: i.createdAt, stateSince: null, ...over,
  };
}

const text = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
// Between two readings of it: that is all Today knows of when something happened.
const between = (i: OnToday, what: string, after: string | null, at: string): Moment => (after !== null && ms(after) < ms(at) ? { subject: subjectOf(i), what, after, at } : exactly(subjectOf(i), what, at));
const cameToState = (i: OnToday, e: TodayTold, to: string): Moment => between(i, cameTo(inKey(to)), e.after, e.at);

// What one of its events says, when that was -- as whoever told of it first called it -- and what it was then. That it was
// found, or became its owner's before anybody watched (`since`), is said to nobody.
function saysOf(i: OnToday, e: TodayTold, since: string, moments: readonly Moment[]): { says: NewsOf[]; at: string; was: Partial<ProviderNews> } | null {
  if (e.type === "found" || e.type === "round_started") {
    const at = e.detail.basis === "provider" ? (text(e.detail.at) ?? e.at) : e.at;
    return e.detail.basis === "found" || ms(at) < ms(since) ? null : { says: [isPull(i) ? "review_requested" : "assigned"], at, was: {} };
  }
  const to = text(e.detail.to);
  if (e.type === "head" && isPull(i) && to !== null) return { says: ["updated", "review_requested"], at: e.at, was: { commit: to } };
  return e.type === "state" && i.kind === "work_item" && to !== null ? { says: ["changed"], at: known(moments, cameToState(i, e, to))?.at ?? e.at, was: { state: to } } : null;
}

// Everything there is to know of it. (`told`: what Today wrote down of it since `since`.)
export function onToday(i: OnToday, told: readonly TodayTold[], since: string, moments: readonly Moment[], at: readonly Repository[]): Thing {
  const entry = (news: ProviderNews, when: string, receivedAt: string): ToldOfThing => ({ id: i.id, receivedAt, at: when, taken: true, causalDepth: 0, correlationId: `today:${i.id}`, news });
  const said = told.flatMap((e) => {
    const x = saysOf(i, e, since, moments);
    return x === null ? [] : [entry(newsOf(i, { says: x.says, at: x.at, ...x.was }), x.at, e.at)];
  });
  const is = entry(newsOf(i, {}), i.movedAt, i.movedAt);
  return { history: [is, ...said.sort((a, b) => ms(b.at) - ms(a.at) || ms(b.receivedAt) - ms(a.receivedAt))], moments, at };
}

// What happened to it that has to have one name whoever tells of it: when it was reopened, and when it came to a state.
export function momentsOnToday(i: OnToday, told: readonly TodayTold[], again: readonly Again[], states: boolean): Moment[] {
  const came = (e: TodayTold): Moment[] => {
    const to = e.type === "state" && i.kind === "work_item" ? text(e.detail.to) : null;
    return to === null ? [] : [cameToState(i, e, to)];
  };
  return [...(isPull(i) ? [] : again.map((a) => between(i, REOPENED, a.after, a.at))), ...(states ? told.flatMap(came) : [])];
}

// What is said of it here: whether it has labels is not known. Its id on Today is kept with it, so that what is written from it
// goes when its text does there.
function asKnown<T extends Pick<Found, "facts">>(f: T, i: OnToday, zone: string): T {
  const { labels: _unknown, ...facts } = f.facts;
  const due: OccurrenceFacts = i.dueAt === null ? {} : { due: dayAtProvider(i.provider, i.dueAt, zone) };
  return { ...f, facts: { today: i.id, ...factsWithin({ ...facts, ...due }, FACTS_ROOM - 100) } };
}

export function happenedOnToday(t: Thing, i: OnToday, d: Parameters<typeof happenedTo>[2], since: string, zone: string): Found | null {
  const f = happenedTo(t, TODAY, d, since);
  return f === null ? null : asKnown(f, i, zone);
}

// The same of every round of it. (Of what is its owner's no more, Today says nothing.)
export const everyRoundOnToday = (t: Thing, i: OnToday, d: Parameters<typeof happenedTo>[2], since: string, zone: string): Found[] => everyRound(t, TODAY, d, since).map((f) => asKnown(f, i, zone));

// Since when a review waits; on which day something is due.
function standsThere(t: Thing, i: OnToday, c: StandingCondition, works: WorkingTime, now: number): Found | null {
  if (c.kind === "unresolved") return standsSo(t, TODAY, c, null, now);
  const by = t.history[0] as ToldOfThing;
  const as = isPull(i) ? "review_requested" : null;
  if (c.kind === "review_waiting") {
    const hours = Math.floor((now - ms(i.round.startedAt)) / HOUR);
    return isPull(i) && hours >= c.hours ? foundOf(t, TODAY, { what: "condition", as, round: i.commit ?? i.round.startedAt, by, more: { hours } }) : null;
  }
  if (c.kind !== "due_soon" || i.dueAt === null) return null;
  const [day, today, last] = [dayAtProvider(i.provider, i.dueAt, works.timezone), localDay(works.timezone, now), localDay(works.timezone, workingDaysLater(works, now, c.workingDays))];
  return day >= today && day <= last ? foundOf(t, TODAY, { what: "condition", as, round: `due-${day}`, by, more: { dueInDays: Math.round((ms(day) - ms(today)) / DAY) } }) : null;
}
export function standsOnToday(t: Thing, i: OnToday, c: StandingCondition, works: WorkingTime, now: number): Found | null {
  const f = i.open ? standsThere(t, i, c, works, now) : null;
  return f === null ? null : asKnown(f, i, works.timezone);
}

// It, as one of several things to do about.
export function thereOnToday(t: Thing, i: OnToday, from: string, zone: string): ToDo {
  const { item, newsAt } = lately(t, TODAY, from);
  return { item: asKnown(item, i, zone), newsAt: item.facts.happened === undefined ? null : newsAt };
}

// How what was found of it stands now (null: it is not so any more).
export function asOnToday(t: Thing, i: OnToday, o: Pick<Occurrence, "what" | "round" | "facts">, c: StandingCondition | null, works: WorkingTime, now: number): Found | null {
  if (o.what === "condition") {
    const f = c === null ? null : standsOnToday(t, i, c, works, now);
    return f?.round === o.round ? f : null;
  }
  const f = asItIs(t, TODAY, o, null, now);
  return f === null ? null : asKnown(f, i, works.timezone);
}
