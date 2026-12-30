// TODAY'S CONNECTIONS (Settings › Connections, F1 and F9): who this account's person is at GitHub, at Azure DevOps and at
// Microsoft Teams, checked when they ask, and ended when they say. What is ended is gone at once: the sign-in is deleted,
// whatever was being read with it stops, and what Orbit kept of what it read is emptied (connection-endings.ts).
import { Inject, Injectable } from "@nestjs/common";
import { checkSetTodaySignsIn, isWorkforceId, TODAY_CLI_PROVIDERS, type TodayCliProvider, type TodayConnectionsView, type TodayConnectionView, type TodayHearing, type TodayProviderView, type TodaySourceView, type TodayTeamsAccount } from "@orbit-web/contracts";
import { accepted } from "../../../common/errors.js";
import { ExternalIdentityStore } from "../../../infra/accounts/stores.js";
import { Db } from "../../../infra/db/db.js";
import { CHAT_SEND, mayReadChannels } from "../../../infra/microsoft/scopes.js";
import { ProviderError } from "../../../infra/providers/transport.js";
import { ExternalIdentities, type ProvenIdentity } from "../../../modules/auth/external-identities.service.js";
import type { Owner } from "../../../modules/auth/principal.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, missing, stale } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { sourceTitle } from "../domain/scopes.js";
import { TodayConnectionRepository, type TodayConnection } from "../infrastructure/connections.repository.js";
import { TodayKeepings } from "../infrastructure/keepings.repository.js";
import { NO_SOURCES, TodaySourceRepository, type TodaySource } from "../infrastructure/sources.repository.js";
import { ANOTHER_IDENTITY, ConnectionAccess } from "./connection-access.js";
import { ConnectionEndings } from "./connection-endings.js";
import type { FoundScope, ProviderIdentity } from "./provider.port.js";
import { asRequestError, isAccessLost, ofTheSignIn, troubleOf } from "./provider-refusals.js";
import { TodaySignInService } from "./sign-in.service.js";
import { TodaySyncRunner } from "./sync-runner.js";
import { TEAMS_COMPANY, type TeamsCompany } from "./teams-company.port.js";
import { TeamsSubscriptionsService } from "./teams-subscriptions.service.js";

const CONNECTION = "The connection";
const NOT_HEARD: TodayHearing = { state: "off", lastAt: null, trouble: null };

@Injectable()
export class TodayConnectionsService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(TodayConnectionRepository) private readonly connections: TodayConnectionRepository,
    @Inject(TodaySourceRepository) private readonly sources: TodaySourceRepository,
    @Inject(TodayKeepings) private readonly keepings: TodayKeepings,
    @Inject(ConnectionEndings) private readonly endings: ConnectionEndings,
    @Inject(ExternalIdentityStore) private readonly identities: ExternalIdentityStore,
    @Inject(ExternalIdentities) private readonly waysIn: ExternalIdentities,
    @Inject(TodaySignInService) private readonly signIns: TodaySignInService,
    @Inject(ConnectionAccess) private readonly access: ConnectionAccess,
    @Inject(TodaySyncRunner) private readonly runner: TodaySyncRunner,
    @Inject(TeamsSubscriptionsService) private readonly subscriptions: TeamsSubscriptionsService,
    @Inject(TEAMS_COMPANY) private readonly company: TeamsCompany,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async list(actor: Actor): Promise<TodayConnectionsView> {
    assertPerson(actor, "reads Orbit Today");
    await this.governance.authorizeRead(actor, "today.read", "today:connections");
    const orbitId = actor.command.orbitId;
    const { sessionId } = actor.owner as Owner;
    const kept = await this.db.snapshot(async () => ({
      live: await this.connections.live(orbitId),
      ended: await this.connections.ended(orbitId),
      counts: await this.sources.counts(orbitId),
      waysIn: await this.identities.keysOf(orbitId),
      hearing: await this.subscriptions.hearing(orbitId),
    }));
    const providerView = (provider: TodayCliProvider): TodayProviderView => {
      const connection = kept.live.find((c) => c.view.provider === provider)?.view ?? null;
      return { provider, connection, sources: (connection === null ? undefined : kept.counts.get(connection.id)) ?? NO_SOURCES, signIn: this.signIns.view(orbitId, sessionId, provider) };
    };
    const teamsView = (c: TodayConnection): TodayTeamsAccount => ({
      connection: c.view,
      sources: kept.counts.get(c.view.id) ?? NO_SOURCES,
      hearing: kept.hearing.get(c.view.id) ?? NOT_HEARD,
      channels: mayReadChannels(c.granted),
      signsIn: kept.waysIn.has(c.identityKey),
    });
    return { providers: TODAY_CLI_PROVIDERS.map(providerView), teams: kept.live.filter((c) => c.view.provider === "microsoft_teams").map(teamsView), ended: kept.ended, asOf: this.clock.now().toISOString() };
  }

  // Asks the provider, now, who the sign-in is and whether it still reads each thing it watches. What it answers is kept:
  // a sign-in that ended, a repository or a project this person can no longer read, one they can read again. One a person
  // paused, or has not confirmed for this identity, is left as it is: nothing is read of it.
  async check(actor: Actor, id: string): Promise<TodayConnectionView> {
    assertPerson(actor, "checks a connection");
    const orbitId = actor.command.orbitId;
    const c = await this.record(orbitId, id);
    await this.governance.authorize(actor, "today.source.manage", `today:connection:${c.view.provider}`, { target: c.view.provider });
    const watched = (await this.sources.of(orbitId, id)).filter((s) => s.view.state === "active" || s.view.state === "access_lost");
    try {
      const read = await this.access.use(c, async ({ provider, profile, ask }) => {
        const identity = await provider.identify(profile, ask);
        return { identity, scopes: identity.key === c.identityKey ? await provider.find(profile, watched.map((s) => s.view), ask) : [] };
      });
      await this.checked(actor, c, watched, read.identity, read.scopes);
    } catch (err) {
      await this.failed(c, err);
      throw asRequestError(err);
    }
    return (await this.record(orbitId, id)).view;
  }

  // What a check learnt, kept only while the sign-in it used is still the one in use.
  private async checked(actor: Actor, c: TodayConnection, watched: TodaySource[], identity: ProviderIdentity, scopes: FoundScope[]): Promise<void> {
    const { orbitId } = c;
    const used = c.profile as string;
    const at = this.clock.now().toISOString();
    if (identity.key !== c.identityKey) return this.access.lose(c, used, ANOTHER_IDENTITY);
    const back = await this.db.tx(async () => {
      await this.governance.holdChain(actor);
      if (!(await this.connections.verified(orbitId, c.view.id, used, identity, at))) return [];
      const { lost, regained } = await this.compared(orbitId, watched, scopes, at);
      await this.keepings.accessLost(orbitId, lost.map((v) => v.id), at);
      await this.outbox.touched(orbitId, ["today"]);
      if (lost.length > 0) await this.governance.recorded(actor, "today.source.access_lost", "today_connection", c.view.id, c.view.version, lost.map(sourceTitle).join(", "));
      return regained;
    });
    await this.runner.soon({ orbitId, connectionId: c.view.id, reason: "resume", by: actor.command.actor, correlationId: actor.command.correlationId, sourceIds: back });
  }

  // Each watched source beside what the provider said of it: its names now, its access lost, or back. Returns those it
  // lost, and the ids of those it regained.
  private async compared(orbitId: string, watched: TodaySource[], scopes: FoundScope[], at: string): Promise<{ lost: TodaySourceView[]; regained: string[] }> {
    const [lost, regained]: [TodaySourceView[], string[]] = [[], []];
    for (const [i, { view }] of watched.entries()) {
      const answer = scopes[i] as FoundScope;
      if (answer.found !== null && view.state === "access_lost") {
        await this.sources.activate(orbitId, view.id, answer.found, at);
        regained.push(view.id);
      } else if (answer.found !== null) await this.sources.renamed(orbitId, view.id, answer.found, at);
      else if (view.state !== "access_lost" && isAccessLost(answer.why)) {
        await this.sources.stop(orbitId, view.id, "access_lost", answer.why, at);
        lost.push(view);
      }
    }
    return { lost, regained };
  }

  // A check that failed for a reason other than the sign-in's own (written by whoever used it) is said on the connection.
  private async failed(c: TodayConnection, err: unknown): Promise<void> {
    if (err instanceof ProviderError && !ofTheSignIn(err) && c.profile !== null) await this.connections.troubled(c.orbitId, c.view.id, c.profile, troubleOf(err), null, this.clock.now().toISOString());
  }

  // Ends it: its sign-in is deleted, its reads stop, and nothing it proved is shown again.
  async disconnect(actor: Actor, id: string, expected: number): Promise<TodayConnectionView> {
    assertPerson(actor, "disconnects");
    const orbitId = actor.command.orbitId;
    const read = await this.record(orbitId, id);
    const profile = await this.governance.command(actor, "today.connection.end", id, async () => {
      await this.governance.holdChain(actor);
      const c = (await this.connections.get(orbitId, id, "update")) as TodayConnection;
      await this.governance.authorize(actor, "today.source.manage", `today:connection:${c.view.provider}`, { target: c.view.provider });
      if (c.view.version !== expected) throw stale("This connection changed since you read it: reload and try again.");
      if (c.view.state === "ended") return null;
      const said = await this.endings.end(c, "disconnected", actor.command.actor, this.clock.now().toISOString());
      await this.outbox.touched(orbitId, ["today"]);
      await this.governance.recorded(actor, "today.connection.end", "today_connection", id, expected + 1, said);
      return c.profile;
    });
    if (profile !== null) {
      if (read.view.provider === "microsoft_teams") this.subscriptions.part(orbitId, id, profile);
      this.access.forget(read.view.provider, orbitId, profile);
    }
    return (await this.record(orbitId, id)).view;
  }

  // A Teams account sends nothing any more, at once and without asking Microsoft: what was let go and is not out yet is called
  // off with it, and what waits for a person's approval is held to this when they give it. To let it again, its person signs
  // in to it again.
  async stopSending(actor: Actor, id: string, expected: number): Promise<TodayConnectionView> {
    assertPerson(actor, "says what a Teams account may do");
    const orbitId = actor.command.orbitId;
    await this.record(orbitId, id);
    await this.governance.command(actor, "today.connection.stop_sending", id, async () => {
      await this.governance.holdChain(actor);
      const c = (await this.connections.get(orbitId, id, "update")) as TodayConnection;
      await this.governance.authorize(actor, "today.source.manage", `today:connection:${c.view.provider}`, { target: c.view.provider });
      if (c.view.version !== expected) throw stale("This connection changed since you read it: reload and try again.");
      if (c.view.provider !== "microsoft_teams" || c.view.state === "ended") throw conflictWith("not_a_teams_account", "Only a Teams account of yours that is connected sends messages.");
      if (c.view.canWrite !== true) return;
      const at = this.clock.now().toISOString();
      await this.connections.writesNoMore(orbitId, id, CHAT_SEND, at);
      const said = [`${c.view.login} sends nothing any more`, ...(await this.company.silenced(orbitId, id, at))];
      await this.outbox.touched(orbitId, ["today", "teams"]);
      await this.governance.recorded(actor, "today.connection.stop_sending", "today_connection", id, expected + 1, said.join("; "));
    });
    return (await this.record(orbitId, id)).view;
  }

  // Whether a Teams account of theirs signs them in to Orbit Web too. It is known by Microsoft's ids of it, as the person
  // proved them when they added it; and it is theirs while it is connected here.
  async signsIn(actor: Actor, id: string, body: unknown): Promise<TodayConnectionsView> {
    assertPerson(actor, "chooses what signs them in to Orbit Web");
    const orbitId = actor.command.orbitId;
    const read = await this.record(orbitId, id);
    const asked = accepted(checkSetTodaySignsIn(body));
    const owner = actor.owner as Owner;
    const proven = async (): Promise<ProvenIdentity> => {
      await this.governance.holdChain(actor);
      const c = (await this.connections.get(orbitId, id, "update")) as TodayConnection;
      if (c.view.provider !== "microsoft_teams" || c.view.state !== "connected") throw conflictWith("not_a_teams_account", "Only a Teams account of yours that is connected can sign you in to Orbit Web.");
      return { provider: "microsoft", key: c.identityKey, label: c.view.login };
    };
    if (asked.on) await this.waysIn.allow(owner, asked.password, proven);
    else await this.waysIn.stop(owner, read.identityKey);
    await this.outbox.touched(orbitId, ["today"]);
    return this.list(actor);
  }

  // The account's own connection (another account's is as if it did not exist).
  async record(orbitId: string, id: string): Promise<TodayConnection> {
    const c = isWorkforceId(id) ? await this.connections.get(orbitId, id) : null;
    if (c === null) throw missing(CONNECTION);
    return c;
  }
}
