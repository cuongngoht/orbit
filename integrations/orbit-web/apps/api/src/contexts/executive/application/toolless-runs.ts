// AN EMPLOYEE'S AI, RUN WITH NO TOOL (Executive, application; ADR 0062, ADR 0067, ADR 0069): the one way it runs, whatever it
// is asked for -- the CEO's answer in CEO Chat (turn-runner.ts), the plan of their owner's day (day-plan-runner.ts), or what
// something is that an employee's responsibility found (autonomy's reading-runner.ts). What asks for it is an ERRAND: whom
// it is asked of and whether they may answer it now, the fixed words they are told first, what they are asked, and what
// becomes of what they wrote.
//
// Before anything starts, everything is checked again as it is NOW: whoever it was asked of may still answer it (the errand
// says so: a CEO who is not in office any more answers nothing -- never another employee's words), the employee can work,
// its runtime has a strategy here (executive-runtimes.ts: Claude Code, OpenAI Codex or Google Antigravity) that PROVES its
// connection answers with that model holding no tool, its connection is connected and offers its model, and the company's
// policy lets it run, as the employee, on that model (governance run kind `executive`). Then a sandbox of its own (its
// connection's home alone) -- and, since the wait for one can be long, whether they may answer is asked once more and WHAT
// THEY ARE ASKED IS MADE LAST: they are given what may be given at that moment, and not what might have been when it was
// asked for. The CLI runs with NO tool: one that starts with a tool or tries one is stopped. The end is decided from the
// process's real exit and the CLI's own result line, never from the text. No line below names a runtime: what differs per
// CLI is its strategy's. What the run held is given back once its process is gone.
//
// Its lease is renewed from the moment it was admitted, and a Stop asked anywhere (or a connection gone) is read with it,
// also while it still waits for its sandbox.
import { Inject, Injectable, Logger, Optional, type BeforeApplicationShutdown } from "@nestjs/common";
import type { RuntimeKind } from "@orbit-web/contracts";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AppConfig } from "../../../config/config.js";
import { APP_CONFIG } from "../../../core/tokens.js";
import { LineSplitter } from "../../../infra/process/lines.js";
import type { ExitInfo, ProcessHandle } from "../../../infra/process/process.port.js";
import { redactSecrets, tail } from "../../../infra/security/redact.js";
import { decideOutcome } from "../../../modules/claude-runner/outcome.js";
import { TEXT_LIMIT, type MappedEvent } from "../../../modules/claude-runner/stream-mapper.js";
import { ConnectionProbe } from "../../../modules/connections/probe.js";
import { ProviderLimits } from "../../../modules/connections/provider-limits.js";
import { RunConnections, type RunConnection } from "../../../modules/connections/run-connections.js";
import { contextOf, type GovernanceContext } from "../../../modules/auth/principal.js";
import { RunGovernanceService, type RunPlan } from "../../../modules/governance/run-governance.service.js";
import { NoPlace } from "../../../modules/session-sandbox/run-places.js";
import { SESSION_SANDBOXES, type SessionLease, type SessionSandboxes } from "../../../modules/session-sandbox/session-sandboxes.js";
import { AdmissionService } from "../../execution/application/admission.service.js";
import { workerTimings, type WorkerTimings } from "../../execution/application/execution.worker.js";
import { WorkerSignals } from "../../execution/application/worker-signals.js";
import { stillWaited, waitsFor } from "../../execution/domain/run-failure.js";
import { ConversationRunRepository, type ConversationRunRecord, type ModelUsage } from "../../execution/infrastructure/conversation-runs.repository.js";
import type { Eligibility } from "../../workforce/application/eligibility.js";
import type { TurnFailure } from "../domain/conversation.js";
import { executiveRuntimeOf, type ChatStreamMapper, type ExecutiveRuntime, type ExecutiveStart, type ToollessScript } from "../infrastructure/executive-runtimes.js";

const STDERR_LIMIT = 16 * 1024;

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

type StopReason = Extract<TurnFailure, "stopped" | "server_restart" | "connection_disconnected" | "withdrawn" | "time_limit" | "lost">;

// What was asked of a run (conversation_runs.stop_requested), as the reason it stops for.
export const stopReasonOf = (asked: string): StopReason => (asked === "disconnected" ? "connection_disconnected" : asked === "withdrawn" ? "withdrawn" : asked === "server_restart" ? "lost" : "stopped");

// How something ends that ends for this reason without an answer: taken back, cut off, or failed.
export const endStateOf = (code: TurnFailure): "failed" | "interrupted" | "cancelled" =>
  code === "stopped" ? "cancelled" : code === "server_restart" || code === "lost" || code === "connection_disconnected" || code === "time_limit" ? "interrupted" : "failed";

// Why a run could not start.
export class NotStarted extends Error {
  constructor(
    readonly code: TurnFailure,
    readonly detail: string | null = null,
  ) {
    super(detail ?? code);
  }
}

// An employee as they are at work now, and the AI they run on.
export interface AtWork {
  name: string;
  title: string;
  duties: string;
  instructions: string;
  runtime: RuntimeKind;
  // The connection it really answers through (the account's default one, when its profile names none).
  connectionId: string;
}

export interface RunEnd {
  state: "completed" | "failed" | "interrupted";
  // Why it did not complete (null: it did), and what the CLI said of it.
  code: TurnFailure | null;
  detail: string | null;
  // What was written, as far as it came.
  answer: string;
  model: string;
  effort: string | null;
}

export interface ToollessErrand {
  // Whom it is asked of: nobody else answers for them. Whether they may, as it is now (NotStarted: why not).
  readonly who: { employeeId: string; name: string };
  stands(): Promise<Eligibility>;
  // The yes it is asked under (absent: it is not about anything an employee looks after by themselves), once it stands.
  under?(): Promise<string>;
  // What they are told first, and how long they may take before they are stopped where they are.
  readonly script: ToollessScript;
  readonly minutes: number;
  // What asks for it and in whose name, as governance is told, and what its sandbox is named after.
  readonly askedBy: string;
  readonly startedBy: string;
  readonly place: string;
  // Why it came to nothing, as its run's row says it.
  readonly words: Readonly<Record<TurnFailure, string>>;
  // It was admitted, and still waits.
  waits(reason: string): Promise<void>;
  // Nobody waits to see what they say (absent: somebody does): it has no place that is kept for what somebody waits to see, and
  // after so many minutes without one it is let go -- and says so here, not to `refused`.
  readonly unseen?: { patience: number; noPlace(): Promise<void> };
  // What they are asked (`governance`: the run's own, for whatever is looked up for it as them). NotStarted: why they are
  // not asked after all.
  prompt(who: AtWork, governance: GovernanceContext): Promise<string>;
  // Its CLI runs. False: it is not wanted any more, and is stopped.
  began(model: string): Promise<boolean>;
  // A piece of what it writes, from where on.
  says(offset: number, text: string): void;
  // It ended -- or never started, and why.
  ended(end: RunEnd): Promise<void>;
  refused(code: TurnFailure, detail: string | null): Promise<void>;
  // Everything it held was given back.
  after(): Promise<void>;
}

interface Starting {
  stopped: StopReason | null;
}

interface Active {
  run: ConversationRunRecord;
  connectionId: string;
  began: string;
  errand: ToollessErrand;
  handle: ProcessHandle;
  rt: ExecutiveRuntime;
  mapper: ChatStreamMapper;
  splitter: LineSplitter;
  answer: string;
  answering: boolean;
  segments: Map<string, number>;
  stoppedBy: StopReason | null;
  refused: string | null;
  stderr: string;
  // What its CLI says it waits for outside (null: it goes on).
  waiting: string | null;
  timers: NodeJS.Timeout[];
  plan: RunPlan;
  lease: SessionLease;
  finalizing: boolean;
  done: Promise<void>;
}

// What it runs on, once everything was checked: its runtime's strategy, the run's governance, its connection, its
// environment, its effort, and the model entry its strategy proved with (written where the CLI reads it).
interface Ready {
  rt: ExecutiveRuntime;
  plan: RunPlan;
  who: AtWork;
  // The connection's own home (where its sign-in is).
  connectionHome: string;
  env: Record<string, string>;
  effort: string | null;
  modelFile: string | null;
}

// How it starts where it runs, as its runtime prepared it.
interface Place {
  lease: SessionLease;
  env: Record<string, string>;
  cwd: string | null;
  start?: ExecutiveStart;
}

// The model entry a strategy proved with, written once by its content into the connection's own home -- the one place
// of Orbit Web's the CLI's sandbox holds, at the same path -- and named to the CLI (null: none).
function modelFileOf(rc: RunConnection, entry: string | null): string | null {
  if (entry === null) return null;
  const path = join(rc.configDir, `orbit-executive-model-${createHash("sha256").update(entry).digest("hex").slice(0, 16)}.json`);
  if (existsSync(path)) return path;
  const temp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temp, entry, { mode: 0o600 });
  renameSync(temp, path);
  return path;
}

@Injectable()
export class ToollessRuns implements BeforeApplicationShutdown {
  private readonly logger = new Logger("ToollessRuns");
  private readonly starting = new Map<string, Starting>();
  private readonly active = new Map<string, Active>();
  private readonly timings: WorkerTimings;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(ConversationRunRepository) private readonly runs: ConversationRunRepository,
    @Inject(AdmissionService) private readonly admission: AdmissionService,
    @Inject(RunConnections) private readonly connections: RunConnections,
    @Inject(RunGovernanceService) private readonly governance: RunGovernanceService,
    @Inject(SESSION_SANDBOXES) private readonly sandboxes: SessionSandboxes,
    @Inject(WorkerSignals) private readonly signals: WorkerSignals,
    @Inject(ProviderLimits) private readonly limits: ProviderLimits,
    @Optional() @Inject(ConnectionProbe) private readonly probe: ConnectionProbe | null = null,
  ) {
    this.timings = workerTimings(config.sourceEnv);
  }

  // ---- what its callers ask ---------------------------------------------------------------------------------------------

  // One run, from its admission to the end of all it held. What stands in its way is its errand's to say; nothing is
  // thrown.
  async run(run: ConversationRunRecord, errand: ToollessErrand): Promise<void> {
    const s: Starting = { stopped: null };
    this.starting.set(run.id, s);
    const beat = setInterval(() => void this.beat(run, (why) => (s.stopped ??= why)), this.timings.heartbeatMs).unref();
    let plan: RunPlan | null = null;
    let place: Place | null = null;
    try {
      const ready = await this.ready(run, errand);
      plan = ready.plan;
      place = await this.placed(run, errand, ready);
      await errand.stands();
      if (s.stopped !== null) throw new NotStarted(s.stopped);
      const prompt = await errand.prompt(ready.who, contextOf({ kind: "agent", binding: ready.plan.binding }));
      if (s.stopped !== null) throw new NotStarted(s.stopped);
      this.start(run, errand, ready, place, prompt);
    } catch (err) {
      await place?.lease.release().catch(() => undefined);
      if (plan !== null) await this.governance.finished(plan, run.id, "failed", null).catch(() => undefined);
      if (err instanceof NoPlace) {
        await this.endRun(run.orbitId, run.id, "cancelled", err.message);
        await errand.unseen?.noPlace();
        return await errand.after();
      }
      const why = err instanceof NotStarted ? err : new NotStarted("cli_error", message(err));
      await this.endRun(run.orbitId, run.id, endStateOf(why.code), why.detail ?? errand.words[why.code]);
      await errand.refused(why.code, why.detail);
      await errand.after();
    } finally {
      clearInterval(beat);
      this.starting.delete(run.id);
    }
  }

  // Admitted, and not wanted any more: it ends before anything starts.
  async letGo(orbitId: string, runId: string, detail: string): Promise<void> {
    await this.endRun(orbitId, runId, "cancelled", detail);
  }

  // Whether this process runs it, or is about to.
  holds(runId: string): boolean {
    return this.active.has(runId) || this.starting.has(runId);
  }

  // A person's Stop on a run that is here (one elsewhere reads the request on its next heartbeat).
  stopLocal(runId: string): boolean {
    const s = this.starting.get(runId);
    if (s !== undefined) s.stopped ??= "stopped";
    const a = this.active.get(runId);
    if (a !== undefined) this.stop(a, "stopped");
    return s !== undefined || a !== undefined;
  }

  async beforeApplicationShutdown(): Promise<void> {
    for (const s of this.starting.values()) s.stopped ??= "server_restart";
    for (const a of this.active.values()) this.stop(a, "server_restart");
    await Promise.race([Promise.all([...this.active.values()].map((a) => a.done)), new Promise((r) => setTimeout(r, this.config.limits.stopGraceMs * 2).unref())]);
  }

  // How many run here now (tests).
  get running(): number {
    return this.active.size;
  }

  // ---- before it starts ---------------------------------------------------------------------------------------------------

  // Everything checked again as it is now, and what it runs on. (`ceo_unavailable`: whoever was asked cannot answer now. The
  // word is kept in the turns of CEO Chat.)
  private async ready(run: ConversationRunRecord, errand: ToollessErrand): Promise<Ready> {
    const { orbitId, requested } = run;
    const { who } = errand;
    const el = await errand.stands();
    const rt = executiveRuntimeOf(requested.runtime);
    if (rt === null) throw new NotStarted("runtime_unsupported", `${who.name} runs on ${requested.runtime}.`);
    const refusal = rt.refusal(this.config);
    if (refusal !== null) throw new NotStarted("runtime_unsupported", refusal);
    const rc = await this.connections.readyChat(orbitId, requested.connectionId);
    if (rc === null) throw new NotStarted("ceo_unavailable", `${who.name}'s AI connection is not connected: check it in Settings → AI Connections.`);
    const model = rc.connection.catalog.models.find((m) => m.id === requested.model);
    if (model === undefined) throw new NotStarted("ceo_unavailable", `${who.name}'s model ${requested.model} is not offered by its connection now: choose another on the profile.`);
    const effort = model.efforts.length === 0 ? null : requested.effort !== null && model.efforts.includes(requested.effort) ? requested.effort : null;
    if (model.efforts.length > 0 && requested.effort !== null && effort === null) throw new NotStarted("ceo_unavailable", `${requested.model} takes no effort ${requested.effort}: choose another on the profile.`);
    const proof = await rt.toolless(this.probe, rc, requested.model, errand.script);
    if (!proof.ok) throw new NotStarted("runtime_unsupported", `${rt.label} cannot answer with ${requested.model} holding no tool: ${proof.reason}.`);
    const authorizationId = (await errand.under?.()) ?? null;
    const prepared = await this.governance.prepareExecutive({ accountId: orbitId, employeeId: who.employeeId, title: who.name, departmentId: el.departmentId, authorizationId }, run.id, { startedBy: { kind: "system", id: errand.askedBy, accountId: orbitId }, startedByLabel: errand.startedBy, runtime: rt.kind, model: requested.model });
    if (!prepared.ok) throw new NotStarted("governance", prepared.message);
    const atWork: AtWork = { name: el.name, title: el.profile.title, duties: el.profile.duties, instructions: el.profile.instructions, runtime: rt.kind, connectionId: rc.connection.id };
    return { rt, plan: prepared.plan, who: atWork, connectionHome: rc.configDir, env: { ...rt.env(this.config, rc), ...prepared.plan.env }, effort, modelFile: modelFileOf(rc, proof.modelEntry) };
  }

  // Its own sandbox (its connection's home alone), or the agent's place -- and what the runtime makes where it runs, before
  // it starts (Google Antigravity: a HOME of the answer's own, and the mode it starts in).
  private async placed(run: ConversationRunRecord, errand: ToollessErrand, ready: Ready): Promise<Place> {
    const waiting = (running: number) => void errand.waits(`Waiting for a sandbox to answer in: all ${running} are in use by other runs.`).catch(() => undefined);
    let lease: SessionLease;
    try {
      lease = await this.sandboxes.acquire({ accountId: run.orbitId, sessionId: errand.place, connectionId: ready.who.connectionId, runId: run.id, kind: "executive", workspace: "none", switches: { github: false, azure: false } }, { waiting, ...(errand.unseen === undefined ? {} : { patienceMs: errand.unseen.patience * this.timings.minuteMs }) });
    } catch (err) {
      if (err instanceof NoPlace) throw err;
      throw new NotStarted("ceo_unavailable", `No sandbox could be made to answer in (${message(err)}).`);
    }
    if (ready.rt.prepare === undefined) return { lease, env: ready.env, cwd: null };
    try {
      const made = await ready.rt.prepare({ script: errand.script, port: lease.port, sandboxed: lease.sandboxed, config: this.config, connectionHome: ready.connectionHome, runId: run.id, connectionId: ready.who.connectionId, model: run.requested.model, env: ready.env, probe: this.probe });
      return { lease: made.cleanup === null ? lease : withRoom(lease, made.cleanup), env: { ...ready.env, ...made.env }, cwd: made.cwd, ...(made.start !== undefined ? { start: made.start } : {}) };
    } catch (err) {
      await lease.release().catch(() => undefined);
      throw err;
    }
  }

  // ---- while it runs ------------------------------------------------------------------------------------------------------

  private start(run: ConversationRunRecord, errand: ToollessErrand, ready: Ready, place: Place, prompt: string): void {
    const { rt, effort, plan, modelFile } = ready;
    const { lease, env, start } = place;
    const model = run.requested.model;
    const cwd = place.cwd ?? this.config.data.home;
    const handle = lease.port.spawn(rt.binary(this.config), rt.args({ script: errand.script, model, effort, maxBudgetUsd: this.config.maxBudgetUsd, modelFile, runId: run.id, ...(start !== undefined ? { start } : {}) }), { cwd, env });
    let resolveDone: () => void = () => undefined;
    const a: Active = {
      run,
      connectionId: ready.who.connectionId,
      began: new Date().toISOString(),
      errand,
      handle,
      rt,
      mapper: rt.mapper({ runId: run.id, model, effort, cwd }),
      splitter: new LineSplitter((line) => this.onLine(a, line)),
      answer: "",
      answering: false,
      segments: new Map(),
      stoppedBy: null,
      refused: null,
      stderr: "",
      waiting: null,
      timers: [],
      plan,
      lease,
      finalizing: false,
      done: new Promise<void>((r) => (resolveDone = r)),
    };
    this.active.set(run.id, a);
    handle.onStdout((chunk) => a.splitter.push(chunk));
    handle.onStderr((chunk) => (a.stderr = (a.stderr + chunk).slice(-STDERR_LIMIT)));
    handle.onExit((exit) => void this.finalize(a, exit).finally(() => resolveDone()));
    a.timers.push(setInterval(() => void (a.finalizing || this.beat(a.run, (why) => this.stop(a, why))), this.timings.heartbeatMs));
    a.timers.push(setTimeout(() => this.stop(a, "time_limit"), errand.minutes * this.timings.minuteMs));
    for (const t of a.timers) t.unref();
    // The CLI is given its prompt once its start is said: nothing it answers can be said before it. One nobody wants any
    // more is never given it.
    void this.began(a)
      .catch((err: unknown) => {
        this.logger.warn(`The start of run ${run.id} was not recorded: ${message(err)}`);
        return true;
      })
      .then((wanted) => {
        if (!wanted) return this.stop(a, "stopped");
        handle.write(rt.input?.(prompt) ?? prompt);
        handle.closeInput();
      });
  }

  // The run is running, and what asked for it says so.
  private async began(a: Active): Promise<boolean> {
    await this.runs.move(a.run.orbitId, a.run.id, ["starting"], "running", { startedAt: new Date().toISOString() });
    return a.errand.began(a.run.requested.model);
  }

  // Its lease renewed (admission leased the run to this process's worker: lost, it is not this process's any more, and it
  // stops); and what was asked of it anywhere, read.
  private async beat(run: ConversationRunRecord, stop: (why: StopReason) => void): Promise<void> {
    const held = await this.runs.renew(run.orbitId, run.id, this.signals.owner, this.timings.leaseMs).catch(() => true);
    if (!held) return stop("lost");
    const now = await this.runs.get(run.orbitId, run.id).catch(() => null);
    if (now?.stopRequested !== null && now?.stopRequested !== undefined) stop(stopReasonOf(now.stopRequested));
  }

  private stop(a: Active, why: StopReason): void {
    if (a.stoppedBy !== null || a.finalizing) return;
    a.stoppedBy = why;
    const grace = this.config.limits.stopGraceMs;
    a.handle.kill("SIGINT");
    a.timers.push(setTimeout(() => a.handle.kill("SIGTERM"), grace).unref());
    a.timers.push(setTimeout(() => a.handle.kill("SIGKILL"), grace * 2).unref());
  }

  private onLine(a: Active, line: string): void {
    if (line.trim().length === 0) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    if (!isRecord(parsed)) return;
    a.waiting = waitsFor(a.waiting, parsed);
    const violation = a.rt.violation(parsed, a.errand.script.answer);
    if (violation !== null) return this.refuse(a, violation);
    for (const e of a.mapper.push(parsed)) this.onMapped(a, e);
  }

  private onMapped(a: Active, e: MappedEvent): void {
    if (a.refused !== null) return;
    if (e.type === "tool.started" || e.type === "plan.proposed" || e.type === "permission.denied") return this.refuse(a, a.errand.words.tool_refused);
    if (e.type === "message.started" && e.data.role === "assistant" && e.data.parentToolUseId === null) return this.segment(a, e.data.messageId);
    if (e.type === "message.delta") return this.delta(a, e.data.messageId, e.data.offset, e.data.text);
    if (e.type === "message.completed" && e.data.role === "assistant" && e.data.parentToolUseId === null) return this.completed(a, e.data.messageId, e.data.text);
  }

  private segment(a: Active, segmentId: string): void {
    if (!a.answering) a.answering = true;
    else if (a.answer.length > 0) this.append(a, "\n\n");
    a.segments.set(segmentId, a.answer.length);
  }

  private delta(a: Active, segmentId: string, offset: number, text: string): void {
    const base = a.segments.get(segmentId);
    if (base === undefined || base + offset !== a.answer.length) return;
    this.append(a, text);
  }

  private append(a: Active, text: string): void {
    if (a.answer.length + text.length > TEXT_LIMIT) return;
    const offset = a.answer.length;
    a.answer += text;
    a.errand.says(offset, text);
  }

  // A segment's whole text: what its deltas did not say yet -- all of it, for a CLI whose answer arrives whole -- is said
  // now, as one delta.
  private completed(a: Active, segmentId: string, text: string): void {
    if (!a.segments.has(segmentId)) this.segment(a, segmentId);
    const base = a.segments.get(segmentId) ?? a.answer.length;
    const said = a.answer.slice(base);
    if (text.length > said.length && text.startsWith(said)) this.append(a, text.slice(said.length));
    a.answer = a.answer.slice(0, base) + text;
  }

  private refuse(a: Active, reason: string): void {
    if (a.refused !== null) return;
    a.refused = reason;
    this.logger.warn(`Run ${a.run.id} was stopped: ${reason}`);
    a.handle.kill("SIGKILL");
  }

  // ---- its end --------------------------------------------------------------------------------------------------------------

  // How it ended: completed, interrupted (stopped, restarted, timed out, a connection gone) or failed.
  private outcomeOf(a: Active, exit: ExitInfo): Pick<RunEnd, "state" | "code" | "detail"> {
    if (a.refused !== null) return { state: "failed", code: "tool_refused", detail: null };
    const o = decideOutcome({ stoppedBy: a.stoppedBy === null ? null : a.stoppedBy === "server_restart" || a.stoppedBy === "lost" ? "server_restart" : "user_stop", exit, result: a.mapper.result, stderrTail: tail(a.stderr, 6), cli: a.rt.label });
    if (o.type === "session.completed") return { state: "completed", code: null, detail: null };
    if (o.type === "session.interrupted") return { state: "interrupted", code: a.stoppedBy ?? "stopped", detail: a.stoppedBy === "time_limit" && a.waiting !== null ? stillWaited(redactSecrets(a.waiting)) : null };
    return { state: "failed", code: "cli_error", detail: o.data.message.slice(0, 600) };
  }

  // Once, whoever notices the end first: what became of it is its errand's to keep; then what the run held is given back,
  // governance told, and its errand goes on.
  private async finalize(a: Active, exit: ExitInfo): Promise<void> {
    if (a.finalizing) return;
    a.finalizing = true;
    for (const t of a.timers) clearTimeout(t);
    a.splitter.end();
    for (const e of a.mapper.finish()) this.onMapped(a, e);
    const outcome = this.outcomeOf(a, exit);
    const { orbitId, id } = a.run;
    try {
      await a.errand.ended({ ...outcome, answer: a.answer, model: a.run.requested.model, effort: a.run.requested.effort });
    } catch (err) {
      this.logger.error(`The end of run ${id} could not be written: ${message(err)}`);
    } finally {
      this.active.delete(id);
      await a.lease.release().catch(() => undefined);
    }
    const { result, limit = null } = a.mapper;
    await this.limits.ran(orbitId, a.connectionId, { began: a.began, answered: outcome.state === "completed", said: a.refused === null ? [outcome.detail, a.waiting].filter((x) => x !== null).join("\n") : "", told: limit });
    const usage = result === null ? null : { costUsd: result.costUsd, turns: result.turns, durationMs: result.durationMs };
    await this.endRun(orbitId, id, outcome.state === "completed" ? "succeeded" : outcome.state, outcome.detail, usage).catch((err: unknown) => this.logger.error(`Run ${id} was not released: ${message(err)}`));
    await this.governance.finished(a.plan, id, outcome.state === "completed" ? "completed" : outcome.state, exit.code).catch((err: unknown) => this.logger.error(`The end of run ${id} was not recorded: ${message(err)}`));
    await a.errand.after().catch((err: unknown) => this.logger.warn(`What follows run ${id} did not start: ${message(err)}`));
  }

  // The run's end, and what it held given back (its process is gone) -- and a pass asked for now, since what waited for
  // that compute (an employee's attempt, another answer) may start (not on the worker's next tick).
  private async endRun(orbitId: string, runId: string, state: "succeeded" | "failed" | "interrupted" | "cancelled", detail: string | null, modelUsage: ModelUsage | null = null): Promise<void> {
    await this.runs.move(orbitId, runId, ["requested", "waiting", "starting", "running"], state, { detail, endedAt: new Date().toISOString(), modelUsage });
    if (await this.admission.releaseConversation(orbitId, runId, state)) this.signals.kick();
  }
}

// A lease whose release also takes away a room the server made for it.
const withRoom = (lease: SessionLease, room: string): SessionLease => ({
  ...lease,
  release: async () => {
    rmSync(room, { recursive: true, force: true });
    await lease.release();
  },
});
