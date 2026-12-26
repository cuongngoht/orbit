// WHAT TODAY WATCHES (Settings › Connections, F1): the repositories and projects a person chose with their own connection.
// Choosing one reads it at the provider first, with that connection, and keeps the ids found there -- never what the page
// said it was. It gives nobody anything: no repository is registered, no employee, department or Factory order may read
// it for that.
import { Inject, Injectable } from "@nestjs/common";
import {
  checkChangeTodaySource,
  checkChooseTodaySources,
  isAzureOrganization,
  isWorkforceId,
  TODAY_SOURCE_LIMITS,
  type ChosenTodaySources,
  type TodayScopePage,
  type TodayScopeRef,
  type TodayScopeView,
  type TodaySourceView,
} from "@orbit-web/contracts";
import { accepted, badRequest } from "../../../common/errors.js";
import { CLOCK, type Clock } from "../../shared/application/clock.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, missing, stale } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { suggestedPreferences } from "../domain/preferences.js";
import { isScopeOf, PROVIDER_LABELS, sourceTitle } from "../domain/scopes.js";
import { TodayConnectionRepository, type TodayConnection } from "../infrastructure/connections.repository.js";
import { TodayKeepings } from "../infrastructure/keepings.repository.js";
import { TodayPreferencesRepository } from "../infrastructure/preferences.repository.js";
import { TodaySourceRepository, type TodaySource } from "../infrastructure/sources.repository.js";
import { ConnectionAccess, type SignInInUse } from "./connection-access.js";
import { TodayConnectionsService } from "./connections.service.js";
import type { FoundScope, ProviderScope } from "./provider.port.js";
import { asRequestError, isAccessLost } from "./provider-refusals.js";

const SOURCE = "The source";
const CURSOR = /^[1-9]\d{0,3}$/;
const now = (): string => new Date().toISOString();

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
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async list(actor: Actor): Promise<TodaySourceView[]> {
    assertPerson(actor, "reads Orbit Today");
    await this.governance.authorizeRead(actor, "today.read", "today:sources");
    return (await this.sources.list(actor.command.orbitId)).map((s) => s.view);
  }

  // What the connection's person can choose from, as the provider lists it now.
  async scopes(actor: Actor, connectionId: string, at: { organization?: string; cursor?: string }): Promise<TodayScopePage> {
    assertPerson(actor, "chooses what Orbit Today watches");
    const organization = at.organization === undefined || at.organization === "" ? null : at.organization;
    const cursor = at.cursor === undefined || at.cursor === "" ? null : at.cursor;
    if (organization !== null && !isAzureOrganization(organization)) throw badRequest("organization must be an Azure DevOps organization's name");
    if (cursor !== null && !CURSOR.test(cursor)) throw badRequest("cursor must be the nextCursor of the page before");
    const orbitId = actor.command.orbitId;
    const c = await this.connections.record(orbitId, connectionId);
    await this.governance.authorizeRead(actor, "today.read", `today:connection:${c.view.provider}`);
    const page = await this.asked(c, (s) => s.provider.scopes(s.profile, { organization, cursor }, { signal: s.signal }));
    const watched = new Map((await this.sources.of(orbitId, connectionId)).map((s) => [s.view.scopeKey, s.view.id]));
    return { connectionId, organizations: page.organizations, organization: page.organization, scopes: page.scopes.map((s) => scopeView(s, watched.get(s.scopeKey) ?? null)), nextCursor: page.nextCursor };
  }

  // Each scope is read at the provider with the person's own connection; those found are watched from now on.
  async choose(actor: Actor, body: unknown): Promise<ChosenTodaySources> {
    assertPerson(actor, "chooses what Orbit Today watches");
    const { connectionId, scopes } = accepted(checkChooseTodaySources(body));
    const orbitId = actor.command.orbitId;
    const c = await this.connections.record(orbitId, connectionId);
    await this.governance.authorize(actor, "today.source.manage", `today:connection:${c.view.provider}`, { target: c.view.provider });
    const other = scopes.find((s) => !isKindOf(c, s));
    if (other !== undefined) throw badRequest(`${other.name} is not at ${PROVIDER_LABELS[c.view.provider]}`);
    const read = await this.asked(c, (s) => s.provider.find(s.profile, scopes, { signal: s.signal }));
    const found = distinct(read.flatMap((r) => (r.found === null ? [] : [r.found])));
    if (found.length > 0) await this.watch(actor, c, found);
    const keys = new Set(found.map((s) => s.scopeKey));
    const sources = (await this.sources.of(orbitId, connectionId)).map((s) => s.view).filter((v) => keys.has(v.scopeKey));
    return { sources, refused: read.flatMap((r, i) => (r.found === null ? [{ scope: scopes[i] as TodayScopeRef, ...r.why }] : [])) };
  }

  private watch(actor: Actor, read: TodayConnection, found: ProviderScope[]): Promise<void> {
    const orbitId = read.orbitId;
    return this.governance.command(actor, "today.source.choose", read.view.id, async () => {
      await this.governance.holdChain(actor);
      await this.governance.authorize(actor, "today.source.manage", `today:connection:${read.view.provider}`, { target: read.view.provider });
      // The identity they were read with is still the one connected (its row held, so it stays so to the end).
      const c = await this.kept.get(orbitId, read.view.id, "update");
      if (c === null || c.view.state === "ended") throw conflictWith("connection_ended", `This ${PROVIDER_LABELS[read.view.provider]} connection has ended: connect again.`);
      const before = new Map((await this.sources.of(orbitId, c.view.id, true)).map((s) => [s.view.scopeKey, s.view]));
      const fresh = found.filter((s) => !before.has(s.scopeKey));
      if ((await this.sources.count(orbitId)) + fresh.length > TODAY_SOURCE_LIMITS.sources) throw conflictWith("source_limit", `Orbit Today watches at most ${TODAY_SOURCE_LIMITS.sources} repositories and projects for an account: remove some first.`);
      const at = now();
      const dueAt = this.clock.now().toISOString();
      for (const s of fresh) await this.sources.insert(orbitId, c.view.id, s, actor.command.actor, at, dueAt);
      // One chosen again that waited for a person's word, or had been lost, is read again.
      const again = found.filter((s) => ["unconfirmed", "access_lost"].includes(before.get(s.scopeKey)?.state ?? ""));
      for (const s of again) await this.sources.activate(orbitId, (before.get(s.scopeKey) as TodaySourceView).id, s, at, dueAt);
      await this.outbox.touched(orbitId, ["today"]);
      await this.governance.recorded(actor, "today.source.choose", "today_connection", c.view.id, c.view.version, `${fresh.length + again.length}: ${[...fresh, ...again].map(sourceTitle).join(", ")}`);
    });
  }

  // How often one is read (null: as the account's preferences say).
  async change(actor: Actor, id: string, body: unknown, expected: number): Promise<TodaySourceView> {
    assertPerson(actor, "changes what Orbit Today watches");
    const { syncMinutes } = accepted(checkChangeTodaySource(body));
    return this.changed(actor, "today.source.change", id, expected, async (s, at) => {
      const own = syncMinutes ?? (await this.preferences.get(actor.command.orbitId))?.preferences.syncMinutes ?? suggestedPreferences("UTC").syncMinutes;
      await this.sources.paced(actor.command.orbitId, s.view.id, syncMinutes, new Date(this.clock.now().getTime() + own * 60_000).toISOString(), at);
      return `every ${own} min`;
    });
  }

  pause = (actor: Actor, id: string, expected: number): Promise<TodaySourceView> => this.move(actor, "pause", id, expected);
  resume = (actor: Actor, id: string, expected: number): Promise<TodaySourceView> => this.move(actor, "resume", id, expected);
  remove = (actor: Actor, id: string, expected: number): Promise<TodaySourceView> => this.move(actor, "remove", id, expected);

  private move(actor: Actor, move: Move, id: string, expected: number): Promise<TodaySourceView> {
    assertPerson(actor, "changes what Orbit Today watches");
    const orbitId = actor.command.orbitId;
    return this.changed(actor, `today.source.${move}`, id, expected, async (s, at) => {
      if (move === "remove") {
        await this.sources.stop(orbitId, id, "removed", null, at);
        await this.keepings.unwatched(orbitId, s.view.connectionId, at);
        return "";
      }
      const from = move === "pause" ? "active" : "paused";
      if (s.view.state !== from) throw conflictWith("source_state", `${sourceTitle(s.view)} is ${s.view.state.replace("_", " ")}: it cannot be ${move}d.`);
      if (move === "pause") await this.sources.stop(orbitId, id, "paused", null, at);
      else await this.sources.activate(orbitId, id, { ...s.view, archived: false, member: s.member }, at, this.clock.now().toISOString());
      return "";
    });
  }

  // A person's word that a scope chosen with the identity before is to be watched with this one: read with it first.
  async confirm(actor: Actor, id: string, expected: number): Promise<TodaySourceView> {
    assertPerson(actor, "changes what Orbit Today watches");
    const orbitId = actor.command.orbitId;
    const s = await this.source(orbitId, id);
    const c = await this.connections.record(orbitId, s.view.connectionId);
    if (s.view.state !== "unconfirmed") throw conflictWith("source_state", `${sourceTitle(s.view)} is ${s.view.state.replace("_", " ")}: there is nothing to confirm.`);
    await this.governance.authorize(actor, "today.source.manage", `today:source:${id}`, { target: s.view.scopeKey });
    const [read] = (await this.asked(c, (u) => u.provider.find(u.profile, [s.view], { signal: u.signal }))) as [FoundScope];
    if (read.found === null && !isAccessLost(read.why)) throw conflictWith("source_unread", `${read.why.message} Nothing was changed: try again.`);
    return this.changed(actor, "today.source.confirm", id, expected, async (_, at) => {
      if (read.found !== null) await this.sources.activate(orbitId, id, read.found, at, this.clock.now().toISOString());
      else await this.sources.stop(orbitId, id, "access_lost", read.why, at);
      return read.found === null ? "this identity cannot read it" : "";
    });
  }

  // One change of one source, made against the version a person read.
  private async changed(actor: Actor, command: string, id: string, expected: number, change: (s: TodaySource, at: string) => Promise<string>): Promise<TodaySourceView> {
    const orbitId = actor.command.orbitId;
    await this.source(orbitId, id);
    await this.governance.command(actor, command, id, async () => {
      await this.governance.holdChain(actor);
      const s = (await this.sources.get(orbitId, id, true)) as TodaySource;
      await this.governance.authorize(actor, "today.source.manage", `today:source:${id}`, { target: s.view.scopeKey });
      if (s.view.version !== expected) throw stale("This source changed since you read it: reload and try again.");
      const detail = await change(s, now());
      await this.outbox.touched(orbitId, ["today"]);
      await this.governance.recorded(actor, command, "today_source", id, expected + 1, [sourceTitle(s.view), detail].filter((d) => d !== "").join(", "));
    });
    return ((await this.sources.get(orbitId, id)) as TodaySource).view;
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

const KINDS = { github: ["github_repository"], azure_devops: ["azure_project", "azure_repository"] } as const;

// Whether a scope is of the connection's provider, and its key of the kind it is said to be.
const isKindOf = (c: TodayConnection, s: TodayScopeRef): boolean => (KINDS[c.view.provider] as readonly string[]).includes(s.kind) && (s.scopeKey === null || isScopeOf(s.kind, s.scopeKey));

// As the page is given it: the identity's own id there stays here.
const scopeView = (s: ProviderScope, sourceId: string | null): TodayScopeView => ({ kind: s.kind, scopeKey: s.scopeKey, organization: s.organization, project: s.project, name: s.name, archived: s.archived, sourceId });

const distinct = (scopes: ProviderScope[]): ProviderScope[] => [...new Map(scopes.map((s) => [s.scopeKey, s])).values()];
