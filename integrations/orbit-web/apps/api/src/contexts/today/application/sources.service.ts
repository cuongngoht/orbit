// WHAT TODAY WATCHES (Settings › Connections, F1): the repositories, projects and channels a person chose with their own
// connection. Choosing one reads it at the provider first, with that connection, and keeps the ids found there -- never what
// the page said it was. It gives nobody anything: no repository is registered, no employee, department or Factory order may
// read it for that. What is watched from now on is read at once, not at its next turn (sync-runner.ts), and what is watched
// at Teams, Microsoft is asked at once to tell of (teams-subscriptions.service.ts).
//
// The chats of a Teams account are not chosen: they are watched from the moment the account is added, for as long as it is
// there. A person who does not want them read pauses them. And what is at Teams is read whole once a day, as Microsoft allows
// an app to: how often is not the person's to set.
import { Inject, Injectable } from "@nestjs/common";
import {
  checkChangeTodaySource,
  checkChooseTodaySources,
  checkPreviewScope,
  isAzureOrganization,
  isGuid,
  isWorkforceId,
  STREAMS_OF,
  TODAY_PREVIEW_ITEMS,
  TODAY_SOURCE_LIMITS,
  type ChosenTodaySources,
  type TodayPreviewItem,
  type TodayProvider,
  type TodayReason,
  type TodayScopePage,
  type TodayScopePreview,
  type TodayScopeRef,
  type TodayScopeView,
  type TodaySourceView,
  type TodayStream,
  type TodaySyncReason,
} from "@orbit-web/contracts";
import { accepted, badRequest } from "../../../common/errors.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, missing, stale } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { dueAtProvider } from "../domain/due.js";
import type { Observation } from "../domain/observation.js";
import { suggestedPreferences } from "../domain/preferences.js";
import { isScopeOf, PROVIDER_LABELS, reasonOf, sourceTitle } from "../domain/scopes.js";
import { TodayConnectionRepository, type TodayConnection } from "../infrastructure/connections.repository.js";
import { TodayKeepings } from "../infrastructure/keepings.repository.js";
import { TodayPreferencesRepository } from "../infrastructure/preferences.repository.js";
import { TodaySourceRepository, type TodaySource } from "../infrastructure/sources.repository.js";
import { ConnectionAccess, type SignInInUse } from "./connection-access.js";
import { TodayConnectionsService } from "./connections.service.js";
import type { FoundScope, ProviderScope } from "./provider.port.js";
import { asRequestError, asScopeError, isAccessLost } from "./provider-refusals.js";
import { TodaySyncRunner } from "./sync-runner.js";
import { TeamsSubscriptionsService } from "./teams-subscriptions.service.js";

const SOURCE = "The source";
const CHANGED = "This source changed since you read it: reload and try again.";
const CURSOR = /^[1-9]\d{0,3}$/;

type Move = "pause" | "resume" | "remove";

@Injectable()
export class TodaySourcesService {
  constructor(
    @Inject(TodayConnectionsService) private readonly connections: TodayConnectionsService,
    @Inject(TodayConnectionRepository) private readonly kept: TodayConnectionRepository,
    @Inject(TodaySourceRepository) private readonly sources: TodaySourceRepository,
    @Inject(TodayPreferencesRepository) private readonly preferences: TodayPreferencesRepository,
    @Inject(TodayKeepings) private readonly keepings: TodayKeepings,
    @Inject(ConnectionAccess) private readonly access: ConnectionAccess,
    @Inject(TodaySyncRunner) private readonly runner: TodaySyncRunner,
    @Inject(TeamsSubscriptionsService) private readonly subscriptions: TeamsSubscriptionsService,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  private now(): string {
    return this.clock.now().toISOString();
  }

  async list(actor: Actor): Promise<TodaySourceView[]> {
    assertPerson(actor, "reads Orbit Today");
    await this.governance.authorizeRead(actor, "today.read", "today:sources");
    return (await this.sources.list(actor.command.orbitId)).map((s) => s.view);
  }

  // What the connection's person can choose from, as the provider lists it now. `organization`: one of Azure DevOps, by its
  // name; a team of Microsoft Teams, by its id.
  async scopes(actor: Actor, connectionId: string, at: { organization?: string; cursor?: string }): Promise<TodayScopePage> {
    assertPerson(actor, "chooses what Orbit Today watches");
    const organization = at.organization === undefined || at.organization === "" ? null : at.organization;
    const cursor = at.cursor === undefined || at.cursor === "" ? null : at.cursor;
    const orbitId = actor.command.orbitId;
    const c = await this.connections.record(orbitId, connectionId);
    const { provider } = c.view;
    if (organization !== null && provider === "microsoft_teams" && !isGuid(organization)) throw badRequest("organization must be the id of a team, as it was listed");
    if (organization !== null && provider !== "microsoft_teams" && !isAzureOrganization(organization)) throw badRequest("organization must be an Azure DevOps organization's name");
    if (cursor !== null && !CURSOR.test(cursor)) throw badRequest("cursor must be the nextCursor of the page before");
    await this.governance.authorizeRead(actor, "today.read", `today:connection:${provider}`);
    const page = await this.asked(c, (s) => s.provider.scopes(s.profile, { organization, cursor }, s.ask));
    const watched = new Map((await this.sources.of(orbitId, connectionId)).map((s) => [s.view.scopeKey, s.view.id]));
    return { connectionId, organizations: page.organizations, organization: page.organization, scopes: page.scopes.map((s) => scopeView(s, watched.get(s.scopeKey) ?? null)), nextCursor: page.nextCursor };
  }

  // A look at a scope before it is chosen: what is the person's there now, by the first page of each thing Today would
  // read. Nothing of it is kept.
  async preview(actor: Actor, connectionId: string, query: Record<string, unknown>): Promise<TodayScopePreview> {
    assertPerson(actor, "chooses what Orbit Today watches");
    const ref = accepted(checkPreviewScope(query));
    const orbitId = actor.command.orbitId;
    const c = await this.connections.record(orbitId, connectionId);
    await this.governance.authorizeRead(actor, "today.read", `today:connection:${c.view.provider}`);
    assertIsAt(c, [ref]);
    const { scope, lists } = await this.asked(c, (s) => this.looked(c, s, ref));
    const watched = (await this.sources.of(orbitId, connectionId)).find((s) => s.view.scopeKey === scope.scopeKey);
    const { timezone } = await this.preferences.inEffect(orbitId);
    return {
      scope: scopeView(scope, watched?.view.id ?? null),
      items: lists.flatMap((l) => l.found.slice(0, TODAY_PREVIEW_ITEMS).map((o) => previewOf(o, reasonOf(ref.kind, l.stream), c.view.provider, timezone))),
      more: lists.some((l) => l.more || l.found.length > TODAY_PREVIEW_ITEMS),
      asOf: this.now(),
    };
  }

  private async looked(c: TodayConnection, s: SignInInUse, ref: TodayScopeRef): Promise<{ scope: ProviderScope; lists: { stream: TodayStream; found: Observation[]; more: boolean }[] }> {
    const [who, [one]] = await Promise.all([this.access.identified(c, s), s.provider.find(s.profile, [ref], s.ask) as Promise<[FoundScope]>]);
    if (one.found === null) throw asScopeError(one.why);
    const reader = await s.provider.open(s.profile, one.found, who, s.ask);
    const list = async (stream: TodayStream): Promise<{ stream: TodayStream; found: Observation[]; more: boolean }> => {
      const page = await reader.page(stream, { cursor: null, etag: null });
      return { stream, found: page?.found ?? [], more: page !== null && page.next !== null };
    };
    return { scope: reader.scope, lists: await Promise.all(STREAMS_OF[ref.kind].map(list)) };
  }

  // Each scope is read at the provider with the person's own connection; those found are watched from now on.
  async choose(actor: Actor, body: unknown): Promise<ChosenTodaySources> {
    assertPerson(actor, "chooses what Orbit Today watches");
    const { connectionId, scopes } = accepted(checkChooseTodaySources(body));
    const orbitId = actor.command.orbitId;
    const c = await this.connections.record(orbitId, connectionId);
    await this.governance.authorize(actor, "today.source.manage", `today:connection:${c.view.provider}`, { target: c.view.provider });
    assertIsAt(c, scopes);
    const read = await this.asked(c, (s) => s.provider.find(s.profile, scopes, s.ask));
    const found = distinct(read.flatMap((r) => (r.found === null ? [] : [r.found])));
    if (found.length > 0) await this.readSoon(actor, connectionId, "manual", await this.watch(actor, c, found));
    const keys = new Set(found.map((s) => s.scopeKey));
    const sources = (await this.sources.of(orbitId, connectionId)).map((s) => s.view).filter((v) => keys.has(v.scopeKey));
    return { sources, refused: read.flatMap((r, i) => (r.found === null ? [{ scope: scopes[i] as TodayScopeRef, ...r.why }] : [])) };
  }

  // Returns the sources that are read from now on and were not.
  private async watch(actor: Actor, read: TodayConnection, found: ProviderScope[]): Promise<string[]> {
    const orbitId = read.orbitId;
    const ids = await this.governance.command(actor, "today.source.choose", read.view.id, async () => {
      await this.governance.holdChain(actor);
      await this.governance.authorize(actor, "today.source.manage", `today:connection:${read.view.provider}`, { target: read.view.provider });
      // The identity they were read with is still the one connected (its row held, so it stays so to the end).
      const c = await this.kept.get(orbitId, read.view.id, "update");
      if (c === null || c.view.state === "ended") throw conflictWith("connection_ended", `This ${PROVIDER_LABELS[read.view.provider]} connection has ended: connect again.`);
      const before = new Map((await this.sources.of(orbitId, c.view.id, true)).map((s) => [s.view.scopeKey, s.view]));
      const fresh = found.filter((s) => !before.has(s.scopeKey));
      if ((await this.sources.count(orbitId)) + fresh.length > TODAY_SOURCE_LIMITS.sources) throw conflictWith("source_limit", `Orbit Today watches at most ${TODAY_SOURCE_LIMITS.sources} repositories, projects and channels for an account: remove some first.`);
      const at = this.now();
      const ids: string[] = [];
      for (const s of fresh) ids.push(await this.sources.insert(orbitId, c.view.id, s, actor.command.actor, at));
      // One chosen again that waited for a person's word, or had been lost, is read again.
      const again = found.filter((s) => ["unconfirmed", "access_lost"].includes(before.get(s.scopeKey)?.state ?? ""));
      for (const s of again) {
        const { id } = before.get(s.scopeKey) as TodaySourceView;
        await this.sources.activate(orbitId, id, s, at);
        ids.push(id);
      }
      await this.outbox.touched(orbitId, ["today"]);
      await this.governance.recorded(actor, "today.source.choose", "today_connection", c.view.id, c.view.version, `${ids.length}: ${[...fresh, ...again].map(sourceTitle).join(", ")}`);
      return ids;
    });
    this.toBeTold(read.view.provider);
    return ids;
  }

  // What Microsoft is to say follows what is watched there: that is seen to now, and nobody waits for it.
  private toBeTold(provider: TodayProvider): void {
    if (provider === "microsoft_teams") void this.subscriptions.look();
  }

  private readSoon(actor: Actor, connectionId: string, reason: TodaySyncReason, sourceIds: readonly string[]): Promise<void> {
    const { orbitId, actor: by, correlationId } = actor.command;
    return this.runner.soon({ orbitId, connectionId, reason, by, correlationId, sourceIds });
  }

  // How often one is read (null: as the account's preferences say).
  async change(actor: Actor, id: string, body: unknown, expected: number): Promise<TodaySourceView> {
    assertPerson(actor, "changes what Orbit Today watches");
    const { syncMinutes } = accepted(checkChangeTodaySource(body));
    return this.changed(actor, "today.source.change", id, expected, async (s, at) => {
      if (s.view.provider === "microsoft_teams") throw conflictWith("once_a_day", "Microsoft lets an app read what is at Teams once a day, and tells Orbit Web in between: how often is not yours to set.");
      const own = syncMinutes ?? (await this.preferences.get(actor.command.orbitId))?.preferences.syncMinutes ?? suggestedPreferences("UTC").syncMinutes;
      await this.sources.paced(actor.command.orbitId, s.view.id, syncMinutes, new Date(this.clock.now().getTime() + own * 60_000).toISOString(), at);
      return `every ${own} min`;
    });
  }

  pause = (actor: Actor, id: string, expected: number): Promise<TodaySourceView> => this.move(actor, "pause", id, expected);
  resume = async (actor: Actor, id: string, expected: number): Promise<TodaySourceView> => this.begun(actor, "resume", await this.move(actor, "resume", id, expected));
  remove = (actor: Actor, id: string, expected: number): Promise<TodaySourceView> => this.move(actor, "remove", id, expected);

  private move(actor: Actor, move: Move, id: string, expected: number): Promise<TodaySourceView> {
    assertPerson(actor, "changes what Orbit Today watches");
    const orbitId = actor.command.orbitId;
    return this.changed(actor, `today.source.${move}`, id, expected, async (s, at) => {
      if (move === "remove") {
        if (s.view.kind === "teams_chats") throw conflictWith("comes_with_account", "The chats of a Teams account come with it: pause them, or remove the account.");
        await this.sources.stop(orbitId, id, "removed", null, at);
        await this.keepings.unwatched(orbitId, s.view.connectionId, at);
        return "";
      }
      const from = move === "pause" ? "active" : "paused";
      if (s.view.state !== from) throw conflictWith("source_state", `${sourceTitle(s.view)} is ${s.view.state.replace("_", " ")}: it cannot be ${move}d.`);
      if (move === "pause") await this.sources.stop(orbitId, id, "paused", null, at);
      else await this.sources.activate(orbitId, id, { ...s.view, archived: false, member: s.member }, at);
      return "";
    });
  }

  // It is read from now on: at once, when it can be.
  private async begun(actor: Actor, reason: TodaySyncReason, view: TodaySourceView): Promise<TodaySourceView> {
    if (view.state === "active") await this.readSoon(actor, view.connectionId, reason, [view.id]);
    return view;
  }

  // A person's word that a scope chosen with the identity before is to be watched with this one: read with it first.
  async confirm(actor: Actor, id: string, expected: number): Promise<TodaySourceView> {
    assertPerson(actor, "changes what Orbit Today watches");
    const orbitId = actor.command.orbitId;
    const s = await this.source(orbitId, id);
    if (s.view.state !== "unconfirmed") throw conflictWith("source_state", `${sourceTitle(s.view)} is ${s.view.state.replace("_", " ")}: there is nothing to confirm.`);
    const read = await this.reread(actor, s);
    const view = await this.changed(actor, "today.source.confirm", id, expected, async (_, at) => {
      if (read.found !== null) await this.sources.activate(orbitId, id, read.found, at);
      else await this.sources.stop(orbitId, id, "access_lost", read.why, at);
      return read.found === null ? "this identity cannot read it" : "";
    });
    return this.begun(actor, "manual", view);
  }

  // A source a person wants tried again, as it can be read now. One whose access was lost is asked for first: given back,
  // it is watched again; refused still, it stays as it was and the answer says why.
  async readable(actor: Actor, id: string, expected: number): Promise<TodaySourceView> {
    assertPerson(actor, "changes what Orbit Today watches");
    const orbitId = actor.command.orbitId;
    const s = await this.source(orbitId, id);
    if (s.view.version !== expected) throw stale(CHANGED);
    if (s.view.state === "active") return s.view;
    if (s.view.state !== "access_lost") throw conflictWith("source_state", `${sourceTitle(s.view)} is ${s.view.state}: ${s.view.state === "paused" ? "resume" : "confirm"} it first.`);
    const read = await this.reread(actor, s);
    if (read.found === null) throw asScopeError(read.why);
    const { found } = read;
    return this.changed(actor, "today.source.regain", id, expected, async (_, at) => {
      await this.sources.activate(orbitId, id, found, at);
      return "";
    });
  }

  // One source as the provider has it now, read with its connection's own sign-in. That it may not be read is an answer;
  // that the provider could not say is none.
  private async reread(actor: Actor, s: TodaySource): Promise<FoundScope> {
    const c = await this.connections.record(actor.command.orbitId, s.view.connectionId);
    await this.governance.authorize(actor, "today.source.manage", `today:source:${s.view.id}`, { target: s.view.scopeKey });
    const [read] = (await this.asked(c, (u) => u.provider.find(u.profile, [s.view], u.ask))) as [FoundScope];
    if (read.found === null && !isAccessLost(read.why)) throw conflictWith("source_unread", `${read.why.message} Nothing was changed: try again.`);
    return read;
  }

  // One change of one source, made against the version a person read.
  private async changed(actor: Actor, command: string, id: string, expected: number, change: (s: TodaySource, at: string) => Promise<string>): Promise<TodaySourceView> {
    const orbitId = actor.command.orbitId;
    await this.source(orbitId, id);
    await this.governance.command(actor, command, id, async () => {
      await this.governance.holdChain(actor);
      const s = (await this.sources.get(orbitId, id, true)) as TodaySource;
      await this.governance.authorize(actor, "today.source.manage", `today:source:${id}`, { target: s.view.scopeKey });
      if (s.view.version !== expected) throw stale(CHANGED);
      const detail = await change(s, this.now());
      await this.outbox.touched(orbitId, ["today"]);
      await this.governance.recorded(actor, command, "today_source", id, expected + 1, [sourceTitle(s.view), detail].filter((d) => d !== "").join(", "));
    });
    const { view } = (await this.sources.get(orbitId, id)) as TodaySource;
    this.toBeTold(view.provider);
    return view;
  }

  // The account's own source, while it is watched (one removed is gone).
  private async source(orbitId: string, id: string): Promise<TodaySource> {
    const s = isWorkforceId(id) ? await this.sources.get(orbitId, id) : null;
    if (s === null || s.view.state === "removed") throw missing(SOURCE);
    return s;
  }

  private async asked<T>(c: TodayConnection, work: (s: SignInInUse) => Promise<T>): Promise<T> {
    try {
      return await this.access.use(c, work);
    } catch (err) {
      throw asRequestError(err);
    }
  }
}

// What is chosen at each.
const KINDS = { github: ["github_repository"], azure_devops: ["azure_project", "azure_repository"], microsoft_teams: ["teams_channel"] } as const;

// Whether a scope is of the connection's provider, and its key of the kind it is said to be.
const isKindOf = (c: TodayConnection, s: TodayScopeRef): boolean => (KINDS[c.view.provider] as readonly string[]).includes(s.kind) && (s.scopeKey === null || isScopeOf(s.kind, s.scopeKey));

function assertIsAt(c: TodayConnection, scopes: readonly TodayScopeRef[]): void {
  const other = scopes.find((s) => !isKindOf(c, s));
  if (other !== undefined) throw badRequest(`${other.name} is not at ${PROVIDER_LABELS[c.view.provider]}`);
}

// As the page is given it: the identity's own id there stays here.
const scopeView = (s: ProviderScope, sourceId: string | null): TodayScopeView => ({ kind: s.kind, scopeKey: s.scopeKey, organization: s.organization, project: s.project, name: s.name, archived: s.archived, sourceId });

const previewOf = ({ kind, facts: f }: Observation, reason: TodayReason, provider: TodayProvider, timezone: string): TodayPreviewItem => ({
  kind,
  label: f.label,
  title: f.title,
  url: f.url,
  reason,
  state: f.providerState,
  author: f.author,
  due: dueAtProvider(provider, f.dueAt, f.dueFrom, timezone),
});

const distinct = (scopes: ProviderScope[]): ProviderScope[] => [...new Map(scopes.map((s) => [s.scopeKey, s])).values()];
