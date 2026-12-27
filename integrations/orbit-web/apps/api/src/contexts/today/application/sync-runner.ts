// WHEN THE SOURCES ARE READ, AND BY WHOM (Orbit Today, F2). A run reads one connection: what a person asked for, and what is
// due by itself. It is a durable job, so a run outlives the server that began it; and a connection has one at a time, so
// two servers, two browsers and a provider's event end up at the same run.
//
//   - Every minute the connections with something due are given a run, the longest overdue first, a few at a time: work a
//     person waits for is never behind them.
//   - A run whose worker stopped is taken up again by another: what was being read goes on where it stood.
//   - What is the sign-in's own trouble -- it ended, the provider asks to wait -- ends the run: every source it had not
//     come to stays due, and is read once the connection can be. A provider that does not answer who the sign-in is counts
//     as a failure of each: it is asked again later, and later again.
//   - One conversation can be read by itself (`wake`): it is kept that it is to be, and a run comes to it like to any
//     source -- at once, or after its short rest when it was read a moment ago.
//
// Nothing here writes to a provider, starts work or asks a model: a reading only learns.
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { isWorkforceId, type TodaySyncReason, type TodaySyncState, type TodayTrouble } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { Db } from "../../../infra/db/db.js";
import { ProviderError, RequestMeter } from "../../../infra/providers/transport.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { OfficeGovernance, systemActor } from "../../shared/application/commands.js";
import { DomainError } from "../../shared/domain.js";
import { JobQueue, type JobContext, type JobOutcome, type JobRecord } from "../../shared/infrastructure/jobs.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { suggestedPreferences } from "../domain/preferences.js";
import { TodayConnectionRepository, type TodayConnection } from "../infrastructure/connections.repository.js";
import { TodayPreferencesRepository } from "../infrastructure/preferences.repository.js";
import { TodayRunRepository, type RunTally, type SyncRun } from "../infrastructure/runs.repository.js";
import { TodaySourceRepository } from "../infrastructure/sources.repository.js";
import { TodayWakeRepository } from "../infrastructure/wakes.repository.js";
import { ConnectionAccess, type SignInInUse } from "./connection-access.js";
import { ofTheSignIn, troubleOf } from "./provider-refusals.js";
import type { ProviderIdentity } from "./provider.port.js";
import { LEASE_MS, SourceReading, TODAY_ACTOR, WAKE_REST_MS } from "./source-reading.js";

export const TODAY_SYNC_JOB = "today.sync";

const TICK_MS = 60_000;
// A run stops taking sources up after a while, and the job it is has some more to end in: what it did not come to is the
// next run's.
const RUN_MS = 3.5 * 60_000;
const DEADLINE_MS = 5 * 60_000;
// How often a run looks again for what was asked of it since, before it ends.
const ROUNDS = 10;
// Sources of one connection read at once.
const SOURCES_AT_ONCE = 4;
// Runs under way at once in this process -- one that finds no room waits a moment -- and how many of all the servers' may
// be the schedule's: the rest is a person's.
const RUNS_AT_ONCE = 4;
const SCHEDULED_AT_ONCE = 3;
const NO_ROOM_MS = 2_000;
// What only looks at a few things again takes the provider's word on the sign-in from a short while ago.
const BRIEF: readonly TodaySyncReason[] = ["webhook", "reminder", "visit", "review"];
// What is asked for though nothing is read by itself: what a reminder or a review that is prepared is about, and what a
// person asked for.
const WHATEVER: readonly TodaySyncReason[] = ["reminder", "review", "manual"];

export interface RunAsked {
  orbitId: string;
  connectionId: string;
  reason: TodaySyncReason;
  by: string;
  correlationId: string;
  // Read whatever their time (none: what is due).
  sourceIds: readonly string[];
}

// Some things of one source, by their ids.
export interface WakeAsked extends Omit<RunAsked, "sourceIds"> {
  sourceId: string;
  objectKeys: readonly string[];
}

// The account's pace for a source that has none of its own, and whether anything is read by itself.
interface Pace {
  usualMinutes: number;
  discoveryOn: boolean;
}

@Injectable()
export class TodaySyncRunner implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger("TodaySync");
  private readonly stopping = new AbortController();
  private underWay = 0;
  private timer: NodeJS.Timeout | null = null;
  // The next look for what rests, and when that is by this machine's own count.
  private rested: { fires: number; timer: NodeJS.Timeout } | null = null;
  private ticking: Promise<void> | null = null;
  private readonly listeners: ((orbitId: string) => Promise<void>)[] = [];

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(TodayConnectionRepository) private readonly connections: TodayConnectionRepository,
    @Inject(TodaySourceRepository) private readonly sources: TodaySourceRepository,
    @Inject(TodayWakeRepository) private readonly wakes: TodayWakeRepository,
    @Inject(TodayRunRepository) private readonly runs: TodayRunRepository,
    @Inject(TodayPreferencesRepository) private readonly preferences: TodayPreferencesRepository,
    @Inject(SourceReading) private readonly reading: SourceReading,
    @Inject(ConnectionAccess) private readonly access: ConnectionAccess,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  private now = (): string => this.clock.now().toISOString();

  onModuleInit(): void {
    this.jobs.register({ kind: TODAY_SYNC_JOB, deadlineMs: DEADLINE_MS, maxAttempts: 2, handle: (job, ctx) => this.handle(job, ctx), dead: (job, why) => this.died(job.accountId, job.payload.runId, why) });
  }

  onApplicationBootstrap(): void {
    if (process.env.ORBIT_WEB_DISABLE_TIMERS === "1") return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
    void this.tick();
  }

  // The runs under way are left where they stand: whoever starts next takes them up again.
  async onModuleDestroy(): Promise<void> {
    if (this.timer !== null) clearInterval(this.timer);
    if (this.rested !== null) clearTimeout(this.rested.timer);
    this.stopping.abort();
    await this.ticking?.catch(() => undefined);
  }

  // Who is told of an account that a run found something new for, before the run's job is over: one after the other.
  onChanged(listener: (orbitId: string) => Promise<void>): void {
    this.listeners.push(listener);
  }

  // ---- asking for a run -----------------------------------------------------------------------------------------------

  // The run that reads these sources: the connection's, when it has one that is not over, or a new one. In the caller's
  // transaction when there is one. Returns its id.
  ask(a: RunAsked): Promise<string> {
    return this.begun(a, true);
  }

  // `whole`: everything of each is read, whatever its time; otherwise only what is to be read of it by itself.
  private async begun(a: RunAsked, whole: boolean): Promise<string> {
    return this.db.tx(async () => {
      for (;;) {
        const live = await this.runs.live(a.orbitId, a.connectionId);
        const id = live?.id ?? randomUUID();
        // Another transaction gave the connection a run since: that one, then.
        if (live === null && !(await this.runs.insert({ ...a, id, at: this.now() }))) continue;
        if (live === null) await this.jobs.enqueue(a.orbitId, TODAY_SYNC_JOB, id, { runId: id });
        if (whole) await this.sources.due(a.orbitId, a.sourceIds, this.now());
        await this.runs.ask(a.orbitId, id, a.sourceIds);
        await this.outbox.touched(a.orbitId, ["today"]);
        return id;
      }
    });
  }

  // Reads these now if they are read by themselves at all, and can be: a person changed what is watched, or the provider
  // said that something happened there. It never fails who asks: what is due is the next round's anyway.
  async soon(a: RunAsked): Promise<void> {
    try {
      if (a.sourceIds.length === 0 || !(await this.paceOf(a.orbitId)).discoveryOn) return;
      const c = await this.connections.get(a.orbitId, a.connectionId);
      if (c !== null && this.canBeRead(c)) await this.ask(a);
    } catch (err) {
      this.logger.warn(`a reading that could begin now waits for the next round: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // Reads these now, whether or not anything is read by itself: something is about to be said of what they hold. It never
  // fails who asks: what cannot be read now is not said.
  async verify(a: RunAsked): Promise<void> {
    try {
      const c = await this.connections.get(a.orbitId, a.connectionId);
      if (c !== null && this.canBeRead(c)) await this.ask(a);
    } catch (err) {
      this.logger.warn(`what a reminder is about could not be asked for: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // These things of one source are read again, each by its id: the provider said that something happened in them, one is
  // about to be told of or given away, or their person came to look. That they are to be is kept first -- so whoever told of
  // it may be answered -- and then a run is asked for. Only the keeping can fail who asks.
  async wake(a: WakeAsked): Promise<void> {
    const now = this.clock.now().getTime();
    const due = Date.parse(await this.wakes.ask(a.orbitId, a.sourceId, a.objectKeys, new Date(now).toISOString(), WAKE_REST_MS));
    if (due > now) return this.whenRested(due);
    try {
      const c = await this.connections.get(a.orbitId, a.connectionId);
      if (c === null || !this.canBeRead(c) || (!WHATEVER.includes(a.reason) && !(await this.paceOf(a.orbitId)).discoveryOn)) return;
      await this.begun({ ...a, sourceIds: [a.sourceId] }, false);
    } catch (err) {
      this.logger.warn(`a conversation that could be read now waits for the next round: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // A round each minute finds what has rested; one that looks as soon as it has finds it sooner.
  private whenRested(at: number): void {
    const ms = Math.max(0, at - this.clock.now().getTime()) + 50;
    const fires = performance.now() + ms;
    if (this.timer === null || ms >= TICK_MS || (this.rested !== null && this.rested.fires <= fires)) return;
    if (this.rested !== null) clearTimeout(this.rested.timer);
    const timer = setTimeout(() => {
      this.rested = null;
      void this.tick();
    }, ms);
    this.rested = { fires, timer };
    timer.unref();
  }

  private canBeRead(c: TodayConnection): boolean {
    try {
      this.access.usable(c);
      return true;
    } catch (err) {
      if (err instanceof DomainError) return false;
      throw err;
    }
  }

  private async paceOf(orbitId: string): Promise<Pace> {
    const p = (await this.preferences.get(orbitId))?.preferences ?? suggestedPreferences("UTC");
    return { usualMinutes: p.syncMinutes, discoveryOn: p.discoveryOn };
  }

  // ---- the schedule -----------------------------------------------------------------------------------------------------

  // Gives what is due a run. One round at a time; asked for during one, it is that one's answer.
  tick(): Promise<void> {
    this.ticking ??= this.round()
      .catch((err: unknown) => this.logger.error(`the sources' readings could not be scheduled: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => {
        this.ticking = null;
      });
    return this.ticking;
  }

  private async round(): Promise<void> {
    const rests = await this.wakes.next(this.now());
    if (rests !== null) this.whenRested(Date.parse(rests));
    const live = await this.runs.allLive();
    for (const r of live) await this.orphaned(r);
    const room = SCHEDULED_AT_ONCE - live.filter((r) => r.reason === "schedule").length;
    if (room <= 0 || this.stopping.signal.aborted) return;
    const now = this.now();
    for (const { orbitId, connectionId } of await this.sources.dueConnections(now, room)) {
      const id = randomUUID();
      await this.db.tx(async () => {
        if (!(await this.runs.insert({ orbitId, id, connectionId, reason: "schedule", by: TODAY_ACTOR, correlationId: `today:${id}`, at: now }))) return;
        await this.jobs.enqueue(orbitId, TODAY_SYNC_JOB, id, { runId: id });
      });
    }
  }

  // A run whose job is over without having ended it (the job was cancelled, or died and could not say so) would hold its
  // connection for ever.
  private async orphaned(r: SyncRun): Promise<void> {
    const job = (await this.jobs.byKeys(r.orbitId, TODAY_SYNC_JOB, [r.id])).get(r.id);
    if (job !== undefined && ["ready", "leased", "retry_wait"].includes(job.state)) return;
    await this.died(r.orbitId, r.id, "its job ended without it");
  }

  private async died(orbitId: string, runId: unknown, why: string): Promise<void> {
    if (!isWorkforceId(runId)) return;
    await this.db.tx(async () => {
      const run = await this.runs.get(orbitId, runId, true);
      if (run === null || !["queued", "running"].includes(run.state)) return;
      const trouble: TodayTrouble = { code: "stopped", message: `This reading did not come to its end: ${why}. What it had not read is tried again.` };
      await this.sources.reclaim(orbitId, run.connectionId, this.now());
      await this.sources.failedAll(orbitId, run.connectionId, trouble, this.now(), (await this.paceOf(orbitId)).usualMinutes);
      await this.runs.finish(run, "failed", trouble, 0, this.now());
      await this.outbox.touched(orbitId, ["today"]);
    });
  }

  // ---- a run --------------------------------------------------------------------------------------------------------------

  private async handle(job: JobRecord, ctx: JobContext): Promise<JobOutcome> {
    const runId = job.payload.runId;
    if (!isWorkforceId(runId)) return undefined;
    if (this.underWay >= RUNS_AT_ONCE) return { deferUntil: new Date(Date.now() + NO_ROOM_MS).toISOString() };
    this.underWay += 1;
    try {
      await this.run(job.accountId, runId, AbortSignal.any([ctx.signal, this.stopping.signal]));
    } catch (err) {
      // This server is stopping: the run is the next one's to take up, and no try of the job is spent on it.
      if (this.stopping.signal.aborted) return { deferUntil: new Date().toISOString() };
      throw err;
    } finally {
      this.underWay -= 1;
    }
    // There is room for another now.
    if (!this.stopping.signal.aborted) void this.tick();
    return undefined;
  }

  // What a run found is told of at once, not at the next look. That one could not be told is no failure of the run, nor the
  // next one's: whoever is told looks again by itself.
  private async tell(orbitId: string): Promise<void> {
    for (const told of this.listeners) await told(orbitId).catch((err: unknown) => this.logger.error(`what a reading found could not be told of yet: ${err instanceof Error ? err.message : String(err)}`));
  }

  private async run(orbitId: string, id: string, signal: AbortSignal): Promise<void> {
    const run = await this.runs.begin(orbitId, id, this.now());
    if (run === null) return;
    await this.outbox.touched(orbitId, ["today"]);
    // One run reads a connection at a time: whatever still holds a source of it has stopped.
    await this.sources.reclaim(orbitId, run.connectionId, this.now());
    const until = Date.now() + RUN_MS;
    let calls = 0;
    for (let round = 1; ; round += 1) {
      const c = (await this.connections.get(orbitId, run.connectionId)) as TodayConnection;
      const meter = new RequestMeter(c.view.provider);
      const why = await this.stoppedBy(run, c, () => this.access.use(c, (use) => this.readAll(run, c, use, until), { signal, meter }), signal);
      calls += meter.calls;
      if (await this.ended(run, why, calls, round < ROUNDS ? until : 0)) break;
    }
    if ((await this.runs.tally(orbitId, id)).changed > 0) await this.tell(orbitId);
  }

  // What ended the run before every source was read (null: nothing did). A failure of Orbit Web's own is the job's: it is
  // tried again.
  private async stoppedBy(run: SyncRun, c: TodayConnection, work: () => Promise<void>, signal: AbortSignal): Promise<TodayTrouble | null> {
    try {
      await this.allowed(run);
      await work();
      return null;
    } catch (err) {
      if (signal.aborted) throw err;
      if (err instanceof ProviderError) return this.unanswered(run, c, err);
      if (!(err instanceof DomainError)) throw err;
      const why: TodayTrouble = { code: err.code, message: err.message };
      if (err.code === "policy_denied") await this.sources.refusedAll(run.orbitId, run.connectionId, why, this.now(), (await this.paceOf(run.orbitId)).usualMinutes);
      return why;
    }
  }

  // The account's policy lets Orbit Web read with this connection: asked before the run, and again before each source.
  private allowed(run: SyncRun): Promise<void> {
    return this.governance.authorizeRead(systemActor(run.orbitId, TODAY_ACTOR, run.correlationId), "today.sync", `today:connection:${run.connectionId}`);
  }

  // The provider did not say who the sign-in is. When that is not the sign-in's own trouble (which is written already), it
  // is every due source's: said on the connection, and tried again later each time.
  private async unanswered(run: SyncRun, c: TodayConnection, err: ProviderError): Promise<TodayTrouble> {
    const why = troubleOf(err);
    if (ofTheSignIn(err)) return why;
    await this.connections.troubled(run.orbitId, c.view.id, c.profile as string, why, null, this.now());
    await this.sources.failedAll(run.orbitId, run.connectionId, why, this.now(), (await this.paceOf(run.orbitId)).usualMinutes);
    return why;
  }

  // Each source of the run, several at once, until there is none left or no time.
  private async readAll(run: SyncRun, c: TodayConnection, use: SignInInUse, until: number): Promise<void> {
    const who = await this.access.identified(c, use, { brief: BRIEF.includes(run.reason) });
    await this.connections.verified(run.orbitId, c.view.id, c.profile as string, who, this.now());
    const pace = await this.paceOf(run.orbitId);
    let stopped: { err: unknown } | null = null;
    const lane = async (): Promise<void> => {
      while (stopped === null && Date.now() < until && !use.ask.signal.aborted) {
        try {
          if (!(await this.next(run, who, use, pace, until))) return;
        } catch (err) {
          stopped ??= { err };
        }
      }
    };
    await Promise.all(Array.from({ length: SOURCES_AT_ONCE }, lane));
    if (stopped !== null) throw (stopped as { err: unknown }).err;
  }

  // Takes one source up and reads it. False: there is none to read.
  private async next(run: SyncRun, who: ProviderIdentity, use: SignInInUse, pace: Pace, until: number): Promise<boolean> {
    await this.allowed(run);
    const holder = randomUUID();
    const now = this.now();
    const taken = await this.sources.take(run.orbitId, run.connectionId, { run: run.id, all: pace.discoveryOn, holder, now, until: new Date(Date.parse(now) + LEASE_MS).toISOString(), usualMinutes: pace.usualMinutes });
    if (taken === null) return false;
    const { source, whole } = taken;
    await this.runs.reading(run, source.view.id, now);
    await this.reading.read({ run, source, whole, holder, who, use, every: source.view.syncMinutes ?? pace.usualMinutes, until });
    return true;
  }

  // Ends the run, unless a source was asked for since that it has time for. True: it is over.
  private ended(run: SyncRun, why: TodayTrouble | null, calls: number, until: number): Promise<boolean> {
    return this.db.tx(async () => {
      const now = await this.runs.get(run.orbitId, run.id, true);
      // Ended, or taken up by another worker: that one says how it went.
      if (now === null || now.state !== "running" || now.retries !== run.retries) return true;
      const tally = await this.runs.tally(run.orbitId, run.id);
      if (why === null && tally.left > 0 && Date.now() < until) return false;
      const c = await this.connections.get(run.orbitId, run.connectionId);
      await this.runs.finish(run, c?.view.state === "ended" ? "cancelled" : stateOf(tally, why), why, calls, this.now());
      await this.outbox.touched(run.orbitId, ["today"]);
      return true;
    });
  }
}

function stateOf(t: RunTally, why: TodayTrouble | null): TodaySyncState {
  if (why === null && t.failed + t.left === 0) return "completed";
  return t.read > 0 ? "partial" : "failed";
}
