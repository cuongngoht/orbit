// READING NOW, AND HOW THE READINGS WENT (Orbit Today, F2), as a person asks for both. A request reads what is watched
// whatever its time; what is under way already takes it along, so asking twice reads once. Each connection is asked for
// by itself: one that cannot be read now -- its sign-in ended, the provider asks to wait -- is said with why, and holds
// back no other.
import { Inject, Injectable } from "@nestjs/common";
import { checkAskTodaySync, isWorkforceId, type AskTodaySync, type TodaySourceRetried, type TodaySyncAccepted, type TodaySyncReason, type TodaySyncRunPage, type TodaySyncRunView } from "@orbit-web/contracts";
import { accepted } from "../../../common/errors.js";
import { Db } from "../../../infra/db/db.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { CLOCK, type Clock } from "../../shared/application/clock.js";
import { idFilter, nextCursorOf, pageOf } from "../../shared/application/paging.js";
import { conflictWith, DomainError, missing } from "../../shared/domain.js";
import { PROVIDER_LABELS, sourceTitle } from "../domain/scopes.js";
import type { TodayConnection } from "../infrastructure/connections.repository.js";
import { TodayRunRepository } from "../infrastructure/runs.repository.js";
import { TodaySourceRepository } from "../infrastructure/sources.repository.js";
import { ConnectionAccess } from "./connection-access.js";
import { TodayConnectionsService } from "./connections.service.js";
import { TodaySourcesService } from "./sources.service.js";
import { TodaySyncRunner } from "./sync-runner.js";

@Injectable()
export class TodaySyncService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(TodayConnectionsService) private readonly connections: TodayConnectionsService,
    @Inject(TodaySourcesService) private readonly watched: TodaySourcesService,
    @Inject(TodaySourceRepository) private readonly sources: TodaySourceRepository,
    @Inject(TodayRunRepository) private readonly kept: TodayRunRepository,
    @Inject(TodaySyncRunner) private readonly runner: TodaySyncRunner,
    @Inject(ConnectionAccess) private readonly access: ConnectionAccess,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // Every connection of the account, one, or some of its sources. Refused only when nothing at all is read of it.
  async ask(actor: Actor, body: unknown): Promise<TodaySyncAccepted> {
    assertPerson(actor, "reads the sources of Orbit Today");
    const orbitId = actor.command.orbitId;
    const wanted = await this.wanted(orbitId, accepted(checkAskTodaySync(body)));
    const runs: string[] = [];
    const refused: { said: TodaySyncAccepted["refused"][number]; err: DomainError }[] = [];
    for (const [connectionId, sourceIds] of wanted) {
      const c = await this.connections.record(orbitId, connectionId);
      try {
        runs.push(await this.begun(actor, c, sourceIds, "manual"));
      } catch (err) {
        if (!(err instanceof DomainError)) throw err;
        refused.push({ said: { connectionId, provider: c.view.provider, code: err.code, message: err.message }, err });
      }
    }
    const [first] = refused;
    if (runs.length === 0 && first !== undefined) throw first.err;
    return { runs: await this.views(orbitId, runs), refused: refused.map((r) => r.said) };
  }

  // One source, whatever became of its last reading.
  async retry(actor: Actor, id: string, expected: number): Promise<TodaySourceRetried> {
    const source = await this.watched.readable(actor, id, expected);
    const c = await this.connections.record(actor.command.orbitId, source.connectionId);
    const run = await this.begun(actor, c, [source.id], "retry");
    return { source, run: (await this.views(actor.command.orbitId, [run]))[0] as TodaySyncRunView };
  }

  async runs(actor: Actor, q: { connectionId?: unknown; cursor?: unknown; limit?: unknown }): Promise<TodaySyncRunPage> {
    assertPerson(actor, "reads Orbit Today");
    await this.governance.authorizeRead(actor, "today.read", "today:sync-runs");
    const connectionId = idFilter(q.connectionId);
    const { limit, cursor } = pageOf(q);
    const found = connectionId === false ? [] : await this.db.snapshot(() => this.kept.page(actor.command.orbitId, { connectionId, before: cursor, limit }));
    const runs = found.slice(0, limit);
    const last = runs.at(-1);
    return { runs, nextCursor: nextCursorOf(found.length > limit, last === undefined ? undefined : { at: last.requestedAt, id: last.id }), asOf: this.clock.now().toISOString() };
  }

  async run(actor: Actor, id: string): Promise<TodaySyncRunView> {
    assertPerson(actor, "reads Orbit Today");
    await this.governance.authorizeRead(actor, "today.read", "today:sync-runs");
    const found = isWorkforceId(id) ? await this.db.snapshot(() => this.kept.view(actor.command.orbitId, id)) : null;
    if (found === null) throw missing("The reading");
    return found;
  }

  // The sources to read, by their connection.
  private async wanted(orbitId: string, { connectionId, sourceIds }: AskTodaySync): Promise<Map<string, string[]>> {
    const c = connectionId === null ? null : await this.connections.record(orbitId, connectionId);
    if (c?.view.state === "ended") throw conflictWith("connection_ended", `This ${PROVIDER_LABELS[c.view.provider]} connection has ended: connect again in Settings.`);
    const at = (await this.sources.list(orbitId)).map((s) => s.view).filter((s) => connectionId === null || s.connectionId === connectionId);
    const named = sourceIds?.map((id) => at.find((s) => s.id === id));
    if (named?.includes(undefined)) throw missing("The source");
    const read = named?.filter((s) => s !== undefined) ?? at.filter((s) => s.state === "active");
    const still = read.find((s) => s.state !== "active");
    if (still !== undefined) throw conflictWith("source_state", `${sourceTitle(still)} is ${still.state.replace("_", " ")}: it is not read.`);
    if (read.length === 0) throw conflictWith("nothing_to_read", "Nothing is watched here: choose a repository or a project first.");
    const by = new Map<string, string[]>();
    for (const s of read) by.set(s.connectionId, [...(by.get(s.connectionId) ?? []), s.id]);
    return by;
  }

  // The run that reads these: one transaction for one connection, so that two requests and a run that ends each wait for
  // the other's in turn.
  private begun(actor: Actor, c: TodayConnection, sourceIds: readonly string[], reason: TodaySyncReason): Promise<string> {
    const { orbitId, actor: by, correlationId } = actor.command;
    const { id } = c.view;
    this.access.usable(c);
    return this.governance.command(actor, "today.sync.ask", id, async () => {
      await this.governance.holdChain(actor);
      await this.governance.authorize(actor, "today.sync", `today:connection:${id}`, { connection: id });
      const run = await this.runner.ask({ orbitId, connectionId: id, reason, by, correlationId, sourceIds });
      await this.governance.recorded(actor, "today.sync.ask", "today_connection", id, c.view.version, `${sourceIds.length} source(s), run ${run}`);
      return run;
    });
  }

  private views(orbitId: string, ids: readonly string[]): Promise<TodaySyncRunView[]> {
    return this.db.snapshot(async () => {
      const views: TodaySyncRunView[] = [];
      for (const id of ids) views.push((await this.kept.view(orbitId, id)) as TodaySyncRunView);
      return views;
    });
  }
}
