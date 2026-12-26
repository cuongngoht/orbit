// TODAY'S CONNECTIONS (Settings › Connections, F1): who this account's person is at GitHub and at Azure DevOps, checked
// when they ask, and ended when they say. What is ended is gone at once: the sign-in is deleted, whatever was being read
// with it stops, and what Orbit kept of what it read is emptied (infrastructure/keepings.repository.ts).
import { Inject, Injectable } from "@nestjs/common";
import { isWorkforceId, TODAY_PROVIDERS, type TodayConnectionsView, type TodayConnectionView, type TodayProvider, type TodayProviderView, type TodaySourceView } from "@orbit-web/contracts";
import { Db } from "../../../infra/db/db.js";
import { ProviderError } from "../../../infra/providers/transport.js";
import type { Owner } from "../../../modules/auth/principal.js";
import { CLOCK, type Clock } from "../../shared/application/clock.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { missing, stale } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { sourceTitle } from "../domain/scopes.js";
import { TodayConnectionRepository, type TodayConnection } from "../infrastructure/connections.repository.js";
import { TodayKeepings } from "../infrastructure/keepings.repository.js";
import { TodayRunRepository } from "../infrastructure/runs.repository.js";
import { NO_SOURCES, TodaySourceRepository, type TodaySource } from "../infrastructure/sources.repository.js";
import { ANOTHER_IDENTITY, ConnectionAccess } from "./connection-access.js";
import type { FoundScope, ProviderIdentity } from "./provider.port.js";
import { asRequestError, isAccessLost, ofTheSignIn, troubleOf } from "./provider-refusals.js";
import { TodaySignInService } from "./sign-in.service.js";
import { TodaySyncRunner } from "./sync-runner.js";

const CONNECTION = "The connection";

@Injectable()
export class TodayConnectionsService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(TodayConnectionRepository) private readonly connections: TodayConnectionRepository,
    @Inject(TodaySourceRepository) private readonly sources: TodaySourceRepository,
    @Inject(TodayRunRepository) private readonly runs: TodayRunRepository,
    @Inject(TodayKeepings) private readonly keepings: TodayKeepings,
    @Inject(TodaySignInService) private readonly signIns: TodaySignInService,
    @Inject(ConnectionAccess) private readonly access: ConnectionAccess,
    @Inject(TodaySyncRunner) private readonly runner: TodaySyncRunner,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async list(actor: Actor): Promise<TodayConnectionsView> {
    assertPerson(actor, "reads Orbit Today");
    await this.governance.authorizeRead(actor, "today.read", "today:connections");
    const orbitId = actor.command.orbitId;
    const { sessionId } = actor.owner as Owner;
    const kept = await this.db.snapshot(async () => ({ live: await this.connections.live(orbitId), ended: await this.connections.ended(orbitId), counts: await this.sources.counts(orbitId) }));
    const providerView = (provider: TodayProvider): TodayProviderView => {
      const connection = kept.live.find((c) => c.view.provider === provider)?.view ?? null;
      return { provider, connection, sources: (connection === null ? undefined : kept.counts.get(connection.id)) ?? NO_SOURCES, signIn: this.signIns.view(orbitId, sessionId, provider) };
    };
    return { providers: TODAY_PROVIDERS.map(providerView), ended: kept.ended, asOf: this.clock.now().toISOString() };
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
    const at = new Date().toISOString();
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
        await this.sources.activate(orbitId, view.id, answer.found, at, this.clock.now().toISOString());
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
    if (err instanceof ProviderError && !ofTheSignIn(err) && c.profile !== null) await this.connections.troubled(c.orbitId, c.view.id, c.profile, troubleOf(err), null, new Date().toISOString());
  }

  // Ends it: its sign-in is deleted, its reads stop, and nothing it proved is shown again.
  async disconnect(actor: Actor, id: string, expected: number): Promise<TodayConnectionView> {
    assertPerson(actor, "disconnects");
    const orbitId = actor.command.orbitId;
    await this.record(orbitId, id);
    const profile = await this.governance.command(actor, "today.connection.end", id, async () => {
      await this.governance.holdChain(actor);
      const c = (await this.connections.get(orbitId, id, "update")) as TodayConnection;
      await this.governance.authorize(actor, "today.source.manage", `today:connection:${c.view.provider}`, { target: c.view.provider });
      if (c.view.version !== expected) throw stale("This connection changed since you read it: reload and try again.");
      if (c.view.state === "ended") return null;
      const at = new Date().toISOString();
      await this.connections.end(orbitId, id, "disconnected", actor.command.actor, at);
      await this.runs.cancelQueued(orbitId, id, at);
      const stopped = await this.sources.removeAll(orbitId, id, at);
      await this.keepings.connectionEnded(orbitId, id, at);
      await this.outbox.touched(orbitId, ["today"]);
      await this.governance.recorded(actor, "today.connection.end", "today_connection", id, expected + 1, `${c.view.provider} as ${c.view.login}, ${stopped} source(s)`);
      return c.profile;
    });
    if (profile !== null) this.access.forget(orbitId, profile);
    return (await this.record(orbitId, id)).view;
  }

  // The account's own connection (another account's is as if it did not exist).
  async record(orbitId: string, id: string): Promise<TodayConnection> {
    const c = isWorkforceId(id) ? await this.connections.get(orbitId, id) : null;
    if (c === null) throw missing(CONNECTION);
    return c;
  }
}
