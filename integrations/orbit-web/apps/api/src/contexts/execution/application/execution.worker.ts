// THE EXECUTION WORKER (Execution context, ADR 0061): what turns a run's durable intent into an attempt, and an attempt
// back into a fact Work decides on. One per Orbit Web process.
//
//   ADMIT     a pass of the admission service (one at a time across the deployment) moves pending attempts to `starting`
//             with their resources reserved and a LEASE in this worker's name -- or records why they wait.
//   DISPATCH  with no transaction open: the assignment and the employee are checked again (still this attempt's, still
//             able to run), the run is decided and bound under the account's policy, the execution asked is resolved
//             against the connection's own catalog, the workspace is prepared, both planes are started (idempotent by the
//             dispatch key; the handle written at once), the attempt is attested, and only then is the run `running` and
//             the CLI started in the model plane. Its init line is checked: anything it was not given stops it (fail
//             closed).
//   WATCH     the CLI's stream is folded into facts (never a prompt's or a file's contents); a heartbeat renews the lease,
//             samples usage and reads stop requests (pause, cancel); the time limit stops it.
//   SETTLE    usage read, both planes stopped and REMOVED (verified), the reservation released -- only then -- the run's
//             end written under its fence and lease, the run's governance binding ended, and Work told what happened.
//   RECOVER   a run whose lease ran out (its worker died) is taken over: what the provider still has of it is stopped and
//             removed, and Work is told the attempt was interrupted -- never a second spawn to guess. When the provider
//             cannot say, the run is `unknown`, the assignment RECOVERING, and a person decides.
import { MANAGED_REPOSITORIES, repositoryRef, type AttemptAt, type AttemptRepository, type ManagedRepositories, type PreparedRepositories } from "./managed-repositories.port.js";
import { CONVERSATION_DISPATCH, type ConversationDispatch } from "./conversation-dispatch.port.js";
import { TEAM_KNOWN, type TeamKnown } from "./team-known.port.js";
import { WorkerSignals } from "./worker-signals.js";
import { ConversationRunRepository } from "../infrastructure/conversation-runs.repository.js";
import { Inject, Injectable, Logger, Optional, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { EXPERIENCE_DIR, EXPERIENCE_LIMITS, experienceNameOf, noteQuoted, RUNTIME_LABELS, type ExecutionProfile, type ProtectionEvidence, type ResourceEvidence, type ResourceProfile, type RunState, type SandboxAttestation } from "@orbit-web/contracts";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { hostname } from "node:os";
import type { AppConfig } from "../../../config/config.js";
import { loadSandboxConfig } from "../../../config/sandbox-config.js";
import { agingMinutesOf } from "../../../config/scheduling-config.js";
import { APP_CONFIG } from "../../../core/tokens.js";
import { Db } from "../../../infra/db/db.js";
import { runtimeDirIn } from "../../../infra/connections/homes.js";
import { baseEnv } from "../../../infra/process/env.js";
import { LineSplitter } from "../../../infra/process/lines.js";
import type { ExitInfo, ProcessHandle } from "../../../infra/process/process.port.js";
import { RunConnectionLog, type RunNetworkSummary } from "../../../infra/egress/connection-log.js";
import { redactSecrets } from "../../../infra/security/redact.js";
import { AuditService } from "../../../modules/governance/audit.service.js";
import { RunGovernanceService, type EmployeeNetwork, type RunPlan } from "../../../modules/governance/run-governance.service.js";
import { systemActor, type Actor } from "../../shared/application/commands.js";
import { DomainError } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { ConnectionsReader, usable, type ConnectionFacts } from "../../workforce/infrastructure/connections.reader.js";
import { classifyCliFailure, stillWaited, waitsFor } from "../domain/run-failure.js";
import { emptyFacts, promptOf, systemPromptOf, type StreamFacts, type UnnamedStep } from "../infrastructure/claude-employee.adapter.js";
import { employeeNetworkOf, type EmployeeNetworkConfig } from "../infrastructure/employee-network.js";
import { agyEmployeeAgent, CODEX_MODEL_FILE, EMPLOYEE_RUNTIMES, type EmployeeRuntime } from "../infrastructure/employee-runtimes.js";
import { AGY_RUN_HOME_SCRIPT, agyRunHomeEnv } from "../../../modules/connections/agy-agent.js";
import { ToolsService } from "./tools.service.js";
import { RunRepository, type RunRecord } from "../infrastructure/runs.repository.js";
import { AdmissionService } from "./admission.service.js";
import { CONNECTION_SECRETS, type ConnectionSecrets } from "./connection-secrets.port.js";
import { AttemptManifest } from "../infrastructure/attempt-manifest.js";
import { AttemptInputs, attemptInputPath, type StagedInput } from "./attempt-inputs.js";
import { RUN_OUTCOMES, type AttemptContext, type RunEnd, type RunOutcomes, type TeamRoom } from "./run-outcomes.port.js";
import { SANDBOX_PROVIDER, type AttemptHandle, type AttemptSpec, type SandboxIds, type SandboxProvider } from "./sandbox.port.js";
import { AllocatorError } from "../infrastructure/sandbox/allocator-protocol.js";
import { EXPERIENCE_INTAKE, type AttemptRef, type ExperienceIntake, type NoteFile } from "./experience-intake.port.js";
import { GRANT_USES, type GrantUses } from "./grant-uses.port.js";
import { WorkspacePublisher } from "./workspace-publisher.js";
import { ConnectionProbe } from "../../../modules/connections/probe.js";
import { ProviderLimits } from "../../../modules/connections/provider-limits.js";
import { posix } from "node:path";

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const attemptRefOf = (run: RunRecord): AttemptRef => ({ id: run.id, employeeId: run.employeeId, assignmentId: run.assignmentId });

// Why Orbit stops an attempt it is running.
type StopWhy = "pause" | "cancel" | "accepted" | "replaced" | "disconnected" | "access_revoked" | "security" | "handed_over" | "timeout" | "lost_lease" | "shutdown";

export interface WorkerTimings {
  tickMs: number;
  leaseMs: number;
  heartbeatMs: number;
  sweepMs: number;
  graceMs: number;
  agingMinutes: number;
  guardMinutes: number;
  // How long a minute of a run's own time limit lasts: a test makes it short.
  minuteMs: number;
}

const DEFAULT_TIMINGS: WorkerTimings = { tickMs: 1000, leaseMs: 60_000, heartbeatMs: 15_000, sweepMs: 30_000, graceMs: 10_000, agingMinutes: 30, guardMinutes: 60, minuteMs: 60_000 };

const intEnv = (env: AppConfig["sourceEnv"], name: string, fallback: number): number => {
  const raw = env[name];
  const n = raw === undefined || raw === "" ? NaN : Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

export function workerTimings(env: AppConfig["sourceEnv"]): WorkerTimings {
  return {
    tickMs: intEnv(env, "ORBIT_WEB_WORKER_TICK_MS", DEFAULT_TIMINGS.tickMs),
    leaseMs: intEnv(env, "ORBIT_WEB_RUN_LEASE_MS", DEFAULT_TIMINGS.leaseMs),
    heartbeatMs: intEnv(env, "ORBIT_WEB_RUN_HEARTBEAT_MS", DEFAULT_TIMINGS.heartbeatMs),
    sweepMs: intEnv(env, "ORBIT_WEB_RECOVERY_SWEEP_MS", DEFAULT_TIMINGS.sweepMs),
    graceMs: intEnv(env, "ORBIT_WEB_STOP_GRACE_MS", DEFAULT_TIMINGS.graceMs),
    agingMinutes: agingMinutesOf(env),
    guardMinutes: intEnv(env, "ORBIT_WEB_STARVATION_GUARD_MINUTES", DEFAULT_TIMINGS.guardMinutes),
    minuteMs: intEnv(env, "ORBIT_WEB_RUN_MINUTE_MS", DEFAULT_TIMINGS.minuteMs),
  };
}

// One attempt this worker drives.
interface Active {
  orbitId: string;
  runId: string;
  handle: AttemptHandle | null;
  child: ProcessHandle | null;
  // The first reason Orbit asked it to stop (null: it was not asked), and the stop request's own word when its work ended
  // by design.
  stopFor: StopWhy | null;
  byDesign: string | null;
  stopTimer: NodeJS.Timeout | null;
  done: Promise<void>;
}

// What an attempt's CLI said as it ended, where it ended badly: of itself, and what it was waiting for -- never what the model
// wrote, nor anything of a run Orbit Web stopped for what it did.
const saidAtTheEnd = (w: { facts: StreamFacts; violation: string | null; stderr: string; waiting: string | null }): string =>
  w.violation !== null ? "" : [w.facts.result?.isError === true ? w.facts.result.text : null, w.waiting, ...w.stderr.trim().split("\n").slice(-2)].filter((x) => x !== null).join("\n");

// What a stop request written by the connections' hook asks for: its AI connection was disconnected or removed.
export const CONNECTION_GONE = "disconnected";

// The most steps an attempt's stream may say without naming them (each one a read in its model plane; observed: one in a
// run at most). One more is a violation.
const RECALLS_PER_ATTEMPT = 16;

// What a stop request written by the access watch asks for: something the attempt was given to read is no longer its.
export const ACCESS_REVOKED = "access_revoked";

// What a stop request written by runtime security asks for (ADR 0063): an incident's deterministic response.
export const SECURITY_STOP = "security";

// What an attempt that ended its work BY DESIGN was asked to stop for (ADR 0061 §8): it gave its work to its team, asked a
// question and waits for the answer, answered or moved up its team's questions, or waits for its team. Such an attempt
// SUCCEEDED -- its compute goes back at once instead of when its CLI happens to exit -- and says why.
const BY_DESIGN: Record<string, string> = {
  delegated: "it gave its work to its team",
  waiting_for_answer: "it asked a question and waits for the answer",
  answered: "it answered its team",
  escalated: "it moved its team's question one level up",
  waiting_for_team: "it waits for its team",
};

// What a stop request written by Work (`stop_requested`) asks for.
const stopOf = (requested: string): "pause" | "cancel" | "accepted" | "replaced" | "disconnected" | "access_revoked" | "security" | "handed_over" => {
  if (requested.startsWith("pause")) return "pause";
  if (Object.hasOwn(BY_DESIGN, requested)) return "handed_over";
  if (requested === "accepted" || requested === "replaced" || requested === CONNECTION_GONE || requested === ACCESS_REVOKED || requested === SECURITY_STOP) return requested;
  return "cancel";
};

// What Work is told about an attempt that never started because it was asked to stop first.
const notWanted = (requested: string | null): RunEnd["stoppedFor"] => {
  const why = requested === null ? "cancel" : stopOf(requested);
  return why === "pause" ? "pause" : why === "handed_over" ? "handed_over" : "cancel";
};

// (An employee's own work, whose responsibility names no commands.)
const NO_COMMANDS = "What this work began for does not name running commands: file tools only.";
const NETWORK_TEXT = (n: EmployeeNetwork): string => {
  if (n.mode === "RESTRICTED" && n.allow.length === 0) return "nothing outside your sandbox is reachable from it: every connection is refused.";
  return n.mode === "RESTRICTED"
    ? `only these hosts are reachable from your sandbox: ${n.allow.join(", ")}; every other connection is refused. Private and internal addresses are always refused.`
    : "your sandbox reaches public websites, registries and APIs over HTTP and HTTPS through Orbit's proxy, which records every connection; private and internal addresses are always refused.";
};

@Injectable()
export class ExecutionWorker implements OnApplicationBootstrap, OnModuleDestroy {
  // This process's worker's name: the lease owner of what it admits (WorkerSignals: shared with the conversations' runner).
  readonly owner: string;
  private readonly logger = new Logger("ExecutionWorker");
  private readonly active = new Map<string, Active>();
  private readonly timings: WorkerTimings;
  private timer: NodeJS.Timeout | null = null;
  private heartbeat: NodeJS.Timeout | null = null;
  private ticking = false;
  private again = false;
  private closing = false;
  private lastSweep = 0;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(Db) private readonly db: Db,
    @Inject(RunRepository) private readonly runs: RunRepository,
    @Inject(AdmissionService) private readonly admission: AdmissionService,
    @Inject(RunGovernanceService) private readonly governance: RunGovernanceService,
    @Inject(ConnectionsReader) private readonly connections: ConnectionsReader,
    @Inject(RUN_OUTCOMES) private readonly outcomes: RunOutcomes,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(WorkspacePublisher) private readonly desk: WorkspacePublisher,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(AttemptInputs) private readonly inputs: AttemptInputs,
    @Inject(AttemptManifest) private readonly manifest: AttemptManifest,
    @Optional() @Inject(SANDBOX_PROVIDER) private readonly provider: SandboxProvider | null = null,
    // Each repository an attempt brings in: its employee's own managed copy (Workforce, P13).
    @Optional() @Inject(MANAGED_REPOSITORIES) private readonly managed: ManagedRepositories | null = null,
    @Optional() @Inject(CONNECTION_SECRETS) private readonly secrets: ConnectionSecrets | null = null,
    // What says whether an OpenAI Codex model is held to Orbit's tools, and gives Orbit's entry for it (observed).
    @Optional() @Inject(ConnectionProbe) private readonly probe: ConnectionProbe | null = null,
    // Conversation runs (an employee's answer with no tool: conversation-router.ts says to whom which goes): admitted and
    // recovered here, run by whoever binds the port.
    @Optional() @Inject(ConversationRunRepository) private readonly conversationRuns: ConversationRunRepository | null = null,
    @Optional() @Inject(CONVERSATION_DISPATCH) private readonly conversations: ConversationDispatch | null = null,
    @Optional() @Inject(WorkerSignals) private readonly signals: WorkerSignals | null = null,
    // The tools a run is offered (Google Antigravity names each of the bridge's to its model).
    @Optional() @Inject(ToolsService) private readonly tools: ToolsService | null = null,
    // What an attempt's work taught its employee, and the grants it was given its inputs under (Employee intelligence, 0.8.2).
    @Optional() @Inject(EXPERIENCE_INTAKE) private readonly experience: ExperienceIntake | null = null,
    @Optional() @Inject(GRANT_USES) private readonly grantUses: GrantUses | null = null,
    // What a provider said of its limit, remembered of the connection an attempt ran on (0.9.1).
    @Optional() @Inject(ProviderLimits) private readonly limits: ProviderLimits | null = null,
    // What a lead is told of whoever it may give a part to (0.9.1).
    @Optional() @Inject(TEAM_KNOWN) private readonly teamKnown: TeamKnown | null = null,
  ) {
    this.timings = workerTimings(config.sourceEnv);
    this.owner = signals?.owner ?? `${hostname()}:${process.pid}:${randomBytes(4).toString("hex")}`;
  }

  async onApplicationBootstrap(): Promise<void> {
    if (this.provider === null) {
      this.logger.warn("No sandbox provider is configured: employees' work waits until one is.");
      return;
    }
    // Runs an earlier process on this host was driving are this host's to recover now, not after their lease ran out.
    await this.db.run("UPDATE workforce.runs SET lease_until = now() WHERE state IN ('starting', 'running', 'unknown') AND lease_owner LIKE $1 AND lease_owner <> $2", [`${hostname()}:%`, this.owner]);
    await this.conversationRuns?.expireHost(hostname(), this.owner);
    // Anything appended to the outbox (a run requested, resources released, a budget or a profile changed) asks for a pass,
    // and so does a conversation run requested (WorkerSignals).
    this.outbox.onAppended(() => this.kick());
    this.signals?.onKick(() => this.kick());
    this.timer = setInterval(() => this.kick(), this.timings.tickMs);
    this.timer.unref();
    this.heartbeat = setInterval(() => void this.beat(), this.timings.heartbeatMs);
    this.heartbeat.unref();
    this.kick();
  }

  // Stop taking work; what runs is stopped (verified), released and reported as interrupted.
  async onModuleDestroy(): Promise<void> {
    this.closing = true;
    if (this.timer !== null) clearInterval(this.timer);
    if (this.heartbeat !== null) clearInterval(this.heartbeat);
    for (const a of this.active.values()) this.stop(a, "shutdown");
    const all = Promise.all([...this.active.values()].map((a) => a.done));
    await Promise.race([all, new Promise((r) => setTimeout(r, this.timings.graceMs * 2).unref())]);
  }

  // How many attempts this worker drives now (health, tests).
  get running(): number {
    return this.active.size;
  }

  // Ask for a pass soon (coalesced: one at a time, again once more if asked meanwhile).
  kick(): void {
    if (this.closing || this.provider === null) return;
    if (this.ticking) {
      this.again = true;
      return;
    }
    this.ticking = true;
    void this.tick().finally(() => {
      this.ticking = false;
      if (this.again && !this.closing) {
        this.again = false;
        this.kick();
      }
    });
  }

  private async tick(): Promise<void> {
    try {
      await this.stopRequested();
      await this.stopWaitingConversations();
      if ((await this.runs.pending(1)).length > 0 || (await this.conversationRuns?.anyPending()) === true) {
        const pass = await this.admission.pass(this.owner, { agingMinutes: this.timings.agingMinutes, guardMinutes: this.timings.guardMinutes }, this.timings.leaseMs);
        for (const a of pass.admitted) {
          if (a.kind === "conversation") await this.converse(a.orbitId, a.runId);
          else this.launch(a.orbitId, a.runId);
        }
        for (const h of pass.held) await this.conversations?.held(h.orbitId, h.runId, { kind: h.kind, reason: h.reason }).catch((err: unknown) => this.logger.warn(`A conversation run's wait was not told: ${this.messageOf(err)}`));
      }
      if (Date.now() - this.lastSweep >= this.timings.sweepMs) {
        this.lastSweep = Date.now();
        await this.recover();
      }
    } catch (err) {
      this.logger.warn(`The worker's pass failed: ${redactSecrets(err instanceof Error ? err.message : String(err))}`);
    }
  }

  // ---- one conversation run (its caller runs it: CONVERSATION_DISPATCH) ------------------------------------------------

  private async converse(orbitId: string, runId: string): Promise<void> {
    if (this.conversations !== null) return this.conversations.admitted(orbitId, runId);
    // Nobody here runs conversations: it never starts, and what it reserved goes back.
    await this.conversationRuns?.move(orbitId, runId, ["starting"], "failed", { detail: "Nothing in this installation answers a conversation run.", endedAt: new Date().toISOString() });
    await this.admission.releaseConversation(orbitId, runId, "nothing runs conversations here");
  }

  // A conversation run asked to stop before it was admitted: it holds nothing, and its caller is told why it ended.
  private async stopWaitingConversations(): Promise<void> {
    for (const run of (await this.conversationRuns?.stoppedWaiting()) ?? []) {
      const reason = run.stopRequested ?? "stopped";
      if (!(await this.conversationRuns?.move(run.orbitId, run.id, ["requested", "waiting"], "cancelled", { detail: `It was asked to stop before it started (${reason}).`, endedAt: new Date().toISOString() }))) continue;
      await this.conversations?.interrupted(run.orbitId, run.id, reason).catch((err: unknown) => this.logger.warn(`A conversation run stopped while it waited was not told: ${this.messageOf(err)}`));
    }
  }

  // A conversation run whose process is gone (its lease ran out): interrupted, released, its caller told -- never run
  // again.
  private async recoverConversations(): Promise<void> {
    for (const run of (await this.conversationRuns?.expired()) ?? []) {
      const at = new Date().toISOString();
      if (!(await this.conversationRuns?.move(run.orbitId, run.id, ["starting", "running"], "interrupted", { detail: "Its process was lost (a restart, or it stopped answering): it is not run again.", endedAt: at }))) continue;
      await this.admission.releaseConversation(run.orbitId, run.id, "interrupted: its process was lost");
      await this.conversations?.interrupted(run.orbitId, run.id, "server_restart").catch((err: unknown) => this.logger.warn(`An interrupted conversation run was not told: ${this.messageOf(err)}`));
    }
  }

  // ---- one attempt --------------------------------------------------------------------------------------------------

  private launch(orbitId: string, runId: string): void {
    if (this.active.has(runId)) return;
    const entry: Active = { orbitId, runId, handle: null, child: null, stopFor: null, byDesign: null, stopTimer: null, done: Promise.resolve() };
    this.active.set(runId, entry);
    entry.done = this.attempt(entry)
      .catch((err: unknown) => this.logger.warn(`Attempt ${runId} ended in error: ${redactSecrets(err instanceof Error ? err.message : String(err))}`))
      .finally(() => {
        if (entry.stopTimer !== null) clearTimeout(entry.stopTimer);
        // Its door at the tool endpoint goes with it: its planes are gone, and nothing more can ask.
        this.tools?.release(runId);
        this.active.delete(runId);
      });
  }

  // What of the mission's repositories this attempt brings in, and what its employee is told of them (a failure is said
  // there, never a reason the attempt does not start): each one its employee may still read is its OWN managed copy,
  // synced on the assignment's first attempt, mounted read-only and cloned into the work tree (P13). A role denied
  // connectors (the CEO) is handed none -- only the list of attached repositories, so it can pass
  // `share_repositories: true` when delegating to departments.
  private async repositoryInputs(at: AttemptAt, repositories: readonly AttemptRepository[], connectorsDenied: string | null): Promise<PreparedRepositories> {
    const none: PreparedRepositories = { mounts: [], inputs: [], clones: [], lines: [] };
    if (repositories.length === 0) return none;
    if (connectorsDenied !== null) return { ...none, lines: repositories.map((r) => `- ${r.fullName} (${r.source}${r.branch ? `, branch ${r.branch}` : ""})`) };
    if (this.managed === null) return none;
    try {
      return await this.managed.prepare(at, repositories);
    } catch (err) {
      return { ...none, lines: [`- The repositories could not be brought in (${this.messageOf(err)}): read them through your connector tools instead.`] };
    }
  }

  // Orbit Web's own runtime security backend (ORBIT_WEB_RUNTIME_SECURITY), read once; a sandbox configuration that does not
  // load makes no provider, so nothing is dispatched to ask this.
  private ownBackend: "off" | "tetragon" | null = null;
  private runtimeBackend(): "off" | "tetragon" {
    if (this.ownBackend === null) this.ownBackend = loadSandboxConfig(this.config.sourceEnv).runtimeSecurity.backend;
    return this.ownBackend;
  }

  // Why this host cannot hold an attempt to the runtime security its policy requires (observe or enforce), from the
  // allocator's last probe (null: it can):
  //   - (0.8.2) Orbit Web and the allocator run the SAME backend -- the deployment says one thing. Orbit Web off and the
  //     allocator on: what the sensor observes is never read here (no incident, no evidence). Orbit Web on and the
  //     allocator off: nothing observes. Either way the requirement would be weakened in silence, so the attempt is refused
  //     -- for observe as for enforce;
  //   - enforce: the host proved it can prevent -- the canary refused where its policy names it, and ran where it does not.
  private async runtimeSecurityRefusal(provider: SandboxProvider, mode: "observe" | "enforce"): Promise<{ code: "runtime_protection_unavailable" | "runtime_security_mismatch"; cause: string } | null> {
    const unavailable = (cause: string) => ({ code: "runtime_protection_unavailable" as const, cause });
    if (provider.kind === "process") return unavailable("the development provider runs attempts without a container: runtime security cannot hold them");
    const caps = await provider.probe(false).catch(() => null);
    const rs = caps?.runtimeSecurity;
    if (rs === undefined) return unavailable("the allocator reported no runtime security probe");
    const own = this.runtimeBackend();
    if ((own === "off") !== (rs.backend === "disabled")) {
      return { code: "runtime_security_mismatch", cause: own === "off" ? `the allocator runs a runtime security backend (${rs.backend}) but Orbit Web's configuration says ORBIT_WEB_RUNTIME_SECURITY=off, so nothing it observes would be read: set the same in both services (docker/compose.runtime-security.yaml does) and restart them` : "Orbit Web's configuration says ORBIT_WEB_RUNTIME_SECURITY=tetragon but the allocator runs no runtime security backend, so nothing would observe the attempt: set the same in both services (docker/compose.runtime-security.yaml does) and restart them" };
    }
    if (mode === "observe") return null;
    if (rs.backend === "disabled") return unavailable("this host runs no runtime security backend (ORBIT_WEB_RUNTIME_SECURITY=off)");
    const prevent = rs.capabilities.find((c) => c.capability === "prevent.exec");
    if (prevent?.state !== "SUPPORTED") return unavailable(`this host has not proven it can prevent (prevent.exec ${prevent?.state ?? "UNKNOWN"}: ${prevent?.detail ?? "never probed"})`);
    return null;
  }

  private async attempt(entry: Active): Promise<void> {
    const run = await this.runs.get(entry.orbitId, entry.runId);
    if (run === null || run.state !== "starting" || run.leaseOwner !== this.owner || this.provider === null) return;
    const provider = this.provider;
    const actor = systemActor(run.orbitId, "execution-worker", `run:${run.id}`);
    const ctx = await this.outcomes.current(run.orbitId, run.assignmentId, run.fence);
    if (ctx === null || !ctx.current || run.stopRequested !== null) return this.unstarted(run, actor, null, { state: "cancelled", detail: "The assignment no longer waits for this attempt (paused, cancelled or replaced).", stoppedFor: notWanted(run.stopRequested) });
    if (!ctx.employee.eligible || ctx.employee.sandboxId === null || ctx.employee.profile === null) return this.unstarted(run, actor, null, { state: "failed", detail: ctx.employee.reason ?? "The employee cannot run work now.", stoppedFor: "refused" });
    // Snapshot the exact awaiting hand-ins shown to this attempt at dispatch (T0) so parts arriving during container
    // start or attestation are never falsely marked undecided when the review ends.
    const shownUnits = ctx.team.units.filter((u) => u.state === "AWAITING_ACCEPTANCE" && u.handoff !== null).map((u) => ({ key: u.key, digest: u.handoff!.digest }));
    // Bound as the EMPLOYEE (its own principal), for this work, in its department now; started by whoever gave the work.
    const prep = await this.governance.prepareAssignment(
      { accountId: run.orbitId, employeeId: run.employeeId, title: ctx.employee.name, assignmentId: run.assignmentId, missionId: ctx.missionId, departmentId: ctx.employee.departmentId, confined: ctx.confined !== null },
      run.id,
      { startedBy: actor.principal, startedByLabel: ctx.createdBy, webSearch: run.requested.webSearch === true, runtime: run.requested.runtime ?? "claude", model: run.requested.model },
    );
    if (!prep.ok) return this.unstarted(run, actor, null, { state: "failed", detail: prep.message, stoppedFor: "refused" });
    // Confined work reads what it was given: it searches nothing.
    const resolved = await this.resolve(run.orbitId, ctx.confined === null ? run.requested : { ...run.requested, webSearch: false }, prep.plan);
    if (typeof resolved === "string") return this.unstarted(run, actor, prep.plan, { state: "failed", detail: resolved, stoppedFor: "refused" });
    const requested = run.resources?.requested ?? null;
    if (requested === null) return this.unstarted(run, actor, prep.plan, { state: "failed", detail: "The attempt was admitted without its resources: it was not started.", stoppedFor: "refused" });
    const apiKey = resolved.connection.method === "api_key" ? (this.secrets?.read(resolved.connection.credentialRef) ?? null) : null;
    if (resolved.connection.method === "api_key" && apiKey === null) return this.unstarted(run, actor, prep.plan, { state: "failed", detail: `The API key of the connection "${resolved.connection.label}" is missing: enter it again in Settings → AI Connections.`, stoppedFor: "refused" });
    const ids: SandboxIds = { orbitId: run.orbitId, employeeId: run.employeeId, sandboxId: ctx.employee.sandboxId };
    const { modelPlane, ...profile } = requested;
    const spec: AttemptSpec = {
      ...ids,
      runId: run.id,
      dispatchKey: run.dispatchKey,
      fence: run.fence,
      assignmentId: run.assignmentId,
      resources: profile as ResourceProfile,
      modelPlane: { cpuMillis: modelPlane.cpuMillis, memoryMiB: modelPlane.memoryMiB, connectionHome: resolved.connection.home, env: this.modelPlaneWayOut(provider.kind) },
      egress: { proxyHost: this.netOf(provider.kind).host, proxyPort: this.netOf(provider.kind).toolEgressPort, runToken: prep.token },
      bridge: { url: this.toolUrl(), runToken: prep.token },
      // Every file of /input is named by the ATTEMPT (its manifest, below): the reader serves only what it may read.
      inputs: [],
      teamRoom: null,
      runtimeSecurity: { mode: prep.runtimeSecurity.mode, controls: prep.runtimeSecurity.controls },
    };
    // Runtime security (ADR 0063): an attempt the policy holds to ENFORCE is never started on a host that has not proven it
    // can prevent -- refused here, before any container, and never quietly observed instead. (0.8.2) Nor is one held to
    // observe or enforce where Orbit Web and the allocator do not run the same backend.
    if (prep.runtimeSecurity.mode !== "disabled") {
      const mode = prep.runtimeSecurity.mode;
      const refused = await this.runtimeSecurityRefusal(provider, mode);
      if (refused !== null) {
        await this.audit.record(actor.governance, { type: "runtime_security.admission.refused", outcome: "refused", runId: run.id, data: { runId: run.id, mode, cause: refused.cause } }).catch(() => undefined);
        return this.unstarted(run, actor, prep.plan, { state: "failed", detail: `${refused.code}: the policy requires ${mode === "enforce" ? "enforced" : "observed"} runtime security (${prep.runtimeSecurity.from.mode}), and ${refused.cause}`, stoppedFor: "refused" });
      }
    }

    // The workspace, then both planes (written down at once: a crash after this point is recovered by its dispatch key).
    // The desk first holds everything the employee had accepted (its next work starts from that, toolbox included). What an
    // employee began by itself works on a copy of the desk as it stands: what is still to reach it holds that up by nothing.
    try {
      if (!ctx.own) await this.desk.publishPending(run.orbitId, run.employeeId);
    } catch (err) {
      return this.unstarted(run, actor, prep.plan, { state: "failed", detail: `The employee's desk could not be brought up to date with its accepted work: ${this.messageOf(err)}`, stoppedFor: null });
    }
    let handle: AttemptHandle;
    // The mission's repositories: each its employee's own managed copy -- synced on the assignment's first attempt, then
    // pinned -- mounted read-only as the attempt starts and cloned into its work tree before it does (never a copy of the
    // whole repositories area, never writable).
    const at: AttemptAt = { orbitId: run.orbitId, employeeId: run.employeeId, sandboxId: ids.sandboxId, assignmentId: run.assignmentId, runId: run.id, own: ctx.own };
    const asked = await this.governance.mayBring(prep.plan, ctx.repositories);
    const repositories = await this.repositoryInputs(at, asked.flatMap(({ repository, why }) => (why === null ? [repository] : [])), ctx.team.connectorsDenied);
    // What it may read (ADR 0061 §9): staged from its grant alone, written down with why each, recorded -- before it starts.
    // A repository is a row of the manifest the access watch holds the attempt to; its bytes are the mount, never /input.
    const staged: StagedInput[] = [...this.inputs.stagedOf(run.orbitId, { sources: ctx.sources, handoffs: ctx.data.handoffs, input: ctx.data.input, files: ctx.data.files }), ...repositories.inputs.map((i) => ({ name: i.name, storePath: i.storePath, origin: "repository" as const, ref: repositoryRef(i.repositoryId, i.branch), why: "a repository of the mission, the employee's own managed copy (mounted read-only)" }))];
    const told = [...asked.flatMap(({ repository, why }) => (why === null ? [] : [`- ${repository.fullName}: not brought along -- ${why}.`])), ...repositories.lines];
    let attemptSpec: AttemptSpec;
    let room: TeamRoom | null = null;
    try {
      const digest = await this.manifest.write(run.orbitId, run.id, staged);
      await this.audit.record(actor.governance, { type: "office.run.inputs", outcome: "staged", runId: run.id, data: { runId: run.id, assignmentId: run.assignmentId, inputs: staged.length, digest } });
      await provider.prepareWorkspace(ids, run.assignmentId, profile.scratchStorageMiB, ctx.confined !== null);
      if (this.managed !== null && repositories.clones.length > 0) told.push(...(await this.managed.cloneInto(at, ctx.employee.name, repositories)));
      // Open the department's team room only after workspace preparation succeeded so failed starts never leak room quota.
      room = await this.outcomes.roomFor(run.orbitId, run.assignmentId, ctx.employee.departmentId);
      const files = staged.filter((i) => i.origin !== "repository").map((i) => ({ name: i.name, storePath: attemptInputPath(run.orbitId, run.id, i.name) }));
      attemptSpec = { ...spec, teamRoom: room === null ? null : { id: room.id, quotaMiB: room.quotaMiB }, inputs: files, ...(repositories.mounts.length > 0 ? { repositories: repositories.mounts } : {}) };
      handle = await provider.startAttempt(attemptSpec);
      // What it was handed under a grant, recorded as used: each share of its mission's data, each repository.
      await this.recordUses(run, [...staged.filter((i) => i.origin === "share" && i.ref !== null).map((i) => `share:${i.ref as string}`), ...repositories.inputs.map((i) => `repository:${i.repositoryId}`)]);
    } catch (err) {
      return this.failedStart(run, actor, prep.plan, `The sandbox could not be started: ${this.messageOf(err)}`, ids);
    }
    entry.handle = handle;
    await this.runs.set(run.orbitId, run.id, { handle });

    // What isolates it, read from outside its shell. The account's policy may oblige isolation; it may forbid commands.
    let attestation: SandboxAttestation;
    let evidence: ResourceEvidence;
    try {
      const e = await provider.attest(handle, attemptSpec);
      attestation = e.attestation;
      evidence = { requested, applied: e.applied, observed: e.observed };
    } catch (err) {
      return this.settle(entry, run, actor, prep.plan, null, { state: "failed", detail: `The sandbox could not be attested: ${this.messageOf(err)}`, stoppedFor: null });
    }
    if (prep.isolationRequired && attestation.state !== "attested") return this.settle(entry, run, actor, prep.plan, null, { state: "failed", detail: `The account's policy requires the agent to run isolated, and this attempt's sandbox was not attested: ${attestation.detail}`, stoppedFor: "refused" });
    if (attestation.shell && !prep.plan.execute) attestation = { ...attestation, shell: false, detail: prep.plan.own?.actions.includes("workspace.execute") === false ? NO_COMMANDS : "The account's policy does not allow running commands in the workspace (workspace.execute): file tools only." };
    if (attestation.shell && ctx.confined?.commands === false) attestation = { ...attestation, shell: false, detail: "this work is about something nobody here has approved, and may run no command: it is read" };
    // What the allocator proved before anything the employee runs may start, and the gate that opens the attempt.
    const protection = handle.protection ?? null;
    if (prep.runtimeSecurity.mode === "enforce" && protection?.state !== "VERIFIED") {
      const cause = protection?.detail ?? "the sandbox established no runtime protection";
      await this.audit.record(actor.governance, { type: "runtime_security.admission.refused", outcome: "refused", runId: run.id, data: { runId: run.id, mode: "enforce", cause } }).catch(() => undefined);
      return this.settle(entry, run, actor, prep.plan, null, { state: "failed", detail: `runtime_protection_not_established: the policy requires enforced runtime security, and this attempt's protection was not proven: ${cause}`, stoppedFor: "refused" });
    }
    let opened: { protection: ProtectionEvidence | null };
    try {
      opened = await provider.open(handle);
    } catch (err) {
      return this.settle(entry, run, actor, prep.plan, null, { state: "failed", detail: `The attempt could not be opened: ${this.messageOf(err)}`, stoppedFor: "refused" });
    }
    const proven = opened.protection ?? protection;
    if (proven !== null && (proven.state === "PROTECTED" || proven.state === "OBSERVING")) await this.audit.record(actor.governance, { type: "runtime_security.protection.verified", outcome: proven.state.toLowerCase(), runId: run.id, data: { runId: run.id, mode: proven.mode, policy: proven.policy, digest: proven.digest, backend: proven.backend, controls: proven.controls.join(",") || null, checks: proven.checks.length } }).catch(() => undefined);
    attestation = { ...attestation, protection: proven };
    if (entry.stopFor !== null) return this.settle(entry, run, actor, prep.plan, null, this.stoppedEnd(entry.stopFor, profile, entry.byDesign));

    const startedAt = new Date().toISOString();
    if (!(await this.runs.transition(run.orbitId, run.id, ["starting"], "running", { startedAt, resolved: resolved.profile, sandbox: attestation, resources: evidence }, run.fence, this.owner))) {
      return this.settle(entry, run, actor, prep.plan, null, { state: "cancelled", detail: "The attempt was taken over before it ran.", stoppedFor: "recover" });
    }
    // The office says who executes from the runs themselves: a run starting or ending is news for it (0.8.2).
    await this.outbox.touched(run.orbitId, ["roster"], null);
    try {
      await this.outcomes.started(actor, run.assignmentId, run.fence);
    } catch (err) {
      if (!this.isStale(err)) throw err;
      return this.settle(entry, run, actor, prep.plan, null, { state: "cancelled", detail: "The assignment moved on before the attempt ran.", stoppedFor: "cancel" });
    }

    // The CLI, in the model plane.
    const p = ctx.employee.profile;
    const systemPrompt = systemPromptOf({ name: ctx.employee.name, title: p.title, duties: p.duties, instructions: p.instructions, handoffStandard: p.handoffStandard, reportingRule: p.reportingRule, shell: attestation.shell, shellReason: attestation.shell ? null : attestation.detail, network: NETWORK_TEXT(prep.network), cites: ctx.sources.length > 0, experience: this.experience !== null && ctx.confined === null && ctx.checks === null, confined: ctx.confined !== null, own: ctx.own, shows: ctx.shows !== null, checks: ctx.checks !== null });
    const rt = EMPLOYEE_RUNTIMES[resolved.profile.runtime];
    const modelFile = resolved.modelFile === null ? null : posix.join(handle.modelPlaneCwd, CODEX_MODEL_FILE);
    if (modelFile !== null && resolved.modelFile !== null) {
      const written = await this.writeModelFile(handle, modelFile, resolved.modelFile);
      if (written !== null) return this.settle(entry, run, actor, prep.plan, null, { state: "failed", detail: written, stoppedFor: "refused" });
    }
    const bridge = { command: handle.bridgeCommand.command, args: handle.bridgeCommand.args, env: { ORBIT_TOOL_URL: spec.bridge.url, ORBIT_RUN_TOKEN: prep.token } };
    const sessionId = randomUUID();
    // Google Antigravity runs in a HOME of the attempt's own, made in the model plane's working directory by the plane's
    // own node: the connection's sign-in copied in and the attempt's agent -- each of the bridge's tools named to its
    // model, and its own web search when the run may search -- and nothing of the connection's home, which a chat's
    // commands could have written (agy-agent.ts).
    let home = handle.modelPlaneHome;
    if (resolved.profile.runtime === "agy") {
      const names = this.tools === null ? [] : (await this.tools.list(run.id)).map((t) => t.name);
      if (names.length === 0) return this.settle(entry, run, actor, prep.plan, null, { state: "failed", detail: "Orbit's tools could not be named to Google Antigravity: nothing was run.", stoppedFor: "refused" });
      home = posix.join(handle.modelPlaneCwd, AGY_ATTEMPT_HOME);
      const env = agyRunHomeEnv({ home, connectionHome: runtimeDirIn(handle.modelPlaneHome, "agy"), agent: agyEmployeeAgent({ bridge, systemPrompt, sessionId }, names, resolved.profile.webSearch) });
      const made = await this.runInPlane(handle, AGY_RUN_HOME_SCRIPT, env, "Google Antigravity's sign-in and agent could not be given to the model plane");
      if (made !== null) return this.settle(entry, run, actor, prep.plan, null, { state: "failed", detail: made, stoppedFor: "refused" });
    }
    // A model plane of the allocator's is a container of its own; the development provider's is a process beside Orbit Web.
    const args = rt.args({ model: resolved.profile.model, effort: resolved.profile.effort, webSearch: resolved.profile.webSearch, bridge, systemPrompt, sessionId, modelFile, contained: handle.provider === "container" });
    const env = rt.env(this.modelPlaneBase(handle), home, apiKey);
    const promptUnits = this.withStagedNames(run.orbitId, ctx.team.units, staged);
    const known = await this.knownOf(run, ctx, prep.plan);
    const watched = await this.watched(entry, run, () => this.watch(entry, handle, rt, args, env, promptOf({ shows: ctx.shows, repositories: told, goal: ctx.brief.goal, deliverables: ctx.brief.deliverables, criteria: ctx.brief.acceptanceCriteria, revisions: ctx.brief.revisions, answers: ctx.brief.answers, inputs: staged.filter((i) => i.origin !== "repository"), withheld: ctx.data.withheld, team: { ...ctx.team, units: promptUnits, room: room?.domain ?? null, wakeReason: run.wakeReason, own: ctx.own, held: ctx.lets !== null, checks: ctx.checks !== null, known } }), resolved.profile.webSearch, profile.timeoutMinutes));
    if (room !== null) await this.roomAfter(handle, run, room.id);
    if (ctx.confined === null && ctx.checks === null) await this.notesAfter(handle, run);
    const end = this.endOf(entry, watched, profile);
    await this.limits?.ran(run.orbitId, resolved.connection.id, { began: watched.began, answered: end.state === "succeeded", said: saidAtTheEnd(watched), told: watched.facts.limit });
    await this.settle(entry, run, actor, prep.plan, watched, { ...end, reviewedUnits: shownUnits });
  }

  // What a lead is told of whoever it may give a part to. It can choose without: what cannot be read now is not told.
  private async knownOf(run: RunRecord, ctx: AttemptContext, plan: RunPlan): Promise<ReadonlyMap<string, string>> {
    if (this.teamKnown === null || !ctx.team.canDelegate) return new Map();
    return this.teamKnown.of(run.orbitId, run.assignmentId, ctx.repositories, (departments) => this.governance.mayKnow(plan, departments)).catch((err: unknown) => {
      this.logger.warn(`What is known of whom run ${run.id} may give parts to could not be read: ${this.messageOf(err)}`);
      return new Map<string, string>();
    });
  }

  // Pair each supervision unit's artifacts with the exact staged /input file names written for this attempt.
  private withStagedNames(orbitId: string, units: AttemptContext["team"]["units"], staged: readonly StagedInput[]) {
    const byLength = [...units].sort((a, b) => b.key.length - a.key.length);
    const queues = new Map<string, string[]>();
    for (const i of staged) {
      if (i.origin !== "supervision") continue;
      const prefix = `artifact:${orbitId}/`;
      if (!i.storePath.startsWith(prefix)) continue;
      const sha = i.storePath.slice(prefix.length);
      const owner = byLength.find((u) => i.name.startsWith(`unit-${u.key}-`));
      if (owner === undefined) continue;
      const k = `${owner.key}:${sha}`;
      const list = queues.get(k) ?? [];
      list.push(i.name);
      queues.set(k, list);
    }
    return units.map((u) => ({
      ...u,
      handoff:
        u.handoff === null
          ? null
          : {
              ...u.handoff,
              artifacts: u.handoff.artifacts.map((a) => {
                const stagedName = queues.get(`${u.key}:${a.sha256}`)?.shift();
                return stagedName === undefined ? a : { ...a, stagedName };
              }),
            },
    }));
  }

  // The CLI's end, and -- when its work ended by design (it delegated, asked, answered) while it still ran -- that reason,
  // read from the run's own stop request: a CLI that exits on its own after "stop here" ended by design all the same.
  private async watched<T>(entry: Active, run: RunRecord, watch: () => Promise<T>): Promise<T> {
    const out = await watch();
    if (entry.stopFor === null) {
      const now = await this.runs.get(run.orbitId, run.id);
      if (now?.stopRequested !== null && now?.stopRequested !== undefined && Object.hasOwn(BY_DESIGN, now.stopRequested)) {
        entry.stopFor = "handed_over";
        entry.byDesign = now.stopRequested;
      }
    }
    return out;
  }

  // What this attempt's work taught its employee (Employee intelligence, 0.8.2): when it handed its work in, the notes it
  // wrote in its work tree (EXPERIENCE_DIR), taken with that hand-in -- read before its planes go, at most a hand-in's
  // worth, each at most a note's size (one larger, or grown past it since it was listed, is taken unread and refused
  // so). Only a file directly in that folder is a note; anything else there, and a note gone before it was read, is
  // named as not taken. Nothing of them changes how the attempt ended.
  private async notesAfter(handle: AttemptHandle, run: RunRecord): Promise<void> {
    const intake = this.experience;
    if (intake === null) return;
    const provider = this.provider as SandboxProvider;
    try {
      if (!(await intake.handedIn(run.orbitId, run.id))) return;
      const entries = await provider.list(handle, EXPERIENCE_DIR, 200).catch((err: unknown) => {
        if (err instanceof AllocatorError && err.code === "not_found") return [];
        throw err;
      });
      const files: NoteFile[] = [];
      const left: string[] = [];
      for (const e of entries) {
        // Named from its area's root (FileEntry): .orbit/experience/<file>.
        const fileName = e.path.slice(e.path.lastIndexOf("/") + 1);
        const name = e.type === "file" && `/work/${e.path}` === `${EXPERIENCE_DIR}/${fileName}` ? experienceNameOf(fileName) : null;
        if (name === null) {
          left.push(`${noteQuoted(fileName)}: not a note (a file <name>.md directly in ${EXPERIENCE_DIR}, its name lowercase letters, digits and hyphens)`);
          continue;
        }
        if (files.length >= EXPERIENCE_LIMITS.notesPerHandIn) {
          left.push(`${noteQuoted(fileName)}: one hand-in takes at most ${EXPERIENCE_LIMITS.notesPerHandIn} notes`);
          continue;
        }
        const read = e.size <= EXPERIENCE_LIMITS.fileBytes ? await this.noteBytes(handle, `${EXPERIENCE_DIR}/${fileName}`) : { bytes: null };
        // Its size is what was read, when it was read (it may have changed since it was listed); a note taken unread keeps
        // the size it was listed with, whatever that is.
        if ("left" in read) left.push(`${noteQuoted(fileName)}: ${read.left}`);
        else files.push({ name, size: read.bytes === null ? e.size : read.bytes.length, bytes: read.bytes });
      }
      await intake.take(run.orbitId, attemptRefOf(run), files, left);
    } catch (err) {
      this.logger.warn(`The notes ${run.id} left could not be taken: ${this.messageOf(err)}`);
    }
  }

  // A note's bytes, at most a note's size -- null when it grew past that since it was listed (taken unread, refused so)
  // -- or why it was not read: it went, or is no longer a file its work tree holds.
  private async noteBytes(handle: AttemptHandle, path: string): Promise<{ bytes: Buffer | null } | { left: string }> {
    try {
      const bytes = await (this.provider as SandboxProvider).readFile(handle, path, EXPERIENCE_LIMITS.fileBytes);
      return bytes === null ? { left: "gone before it was read" } : { bytes };
    } catch (err) {
      if (!(err instanceof AllocatorError) || !["file_too_large", "not_found", "bad_request"].includes(err.code)) throw err;
      // Said in Orbit Web's words: what the allocator said may repeat the file's name.
      return err.code === "file_too_large" ? { bytes: null } : { left: err.code === "not_found" ? "gone before it was read" : "not a file its work tree holds" };
    }
  }

  // What an attempt was handed under a grant (GrantUses): a record that fails is said, never the attempt's problem.
  private async recordUses(run: RunRecord, scopes: readonly string[]): Promise<void> {
    if (this.grantUses === null || scopes.length === 0) return;
    await this.grantUses.used(run.orbitId, attemptRefOf(run), [...new Set(scopes)]).catch((err: unknown) => this.logger.warn(`What ${run.id} was handed under a grant could not be recorded: ${this.messageOf(err)}`));
  }

  // The team room as this attempt left it (read before its planes go): what differs from the room's last known state is
  // recorded as this attempt's change. Files above 5 MiB are named by size only.
  private async roomAfter(handle: AttemptHandle, run: RunRecord, roomId: string): Promise<void> {
    const provider = this.provider as SandboxProvider;
    try {
      const entries = (await provider.list(handle, "/team", 1000)).filter((e) => e.type === "file");
      const files: { path: string; sha256: string; size: number }[] = [];
      for (const e of entries) {
        const bytes = e.size <= 5 * 1024 * 1024 ? await provider.readFile(handle, `/team/${e.path.replace(/^\/?team\//, "").replace(/^\//, "")}`, 5 * 1024 * 1024) : null;
        files.push({ path: e.path.replace(/^\/?team\//, "").replace(/^\//, ""), sha256: bytes === null ? `size:${e.size}` : createHash("sha256").update(bytes).digest("hex"), size: e.size });
      }
      await this.outcomes.teamRoomChanged(run.orbitId, roomId, { runId: run.id, assignmentId: run.assignmentId, employeeId: run.employeeId }, files);
    } catch (err) {
      this.logger.warn(`The team room after ${run.id} could not be read: ${this.messageOf(err)}`);
    }
  }

  // The execution asked, held to what the connection's own CLI says now (catalog, efforts, search) and to the policy.
  private async resolve(orbitId: string, requested: RunRecord["requested"], plan: RunPlan): Promise<{ profile: ExecutionProfile; connection: ConnectionFacts; modelFile: string | null } | string> {
    const runtime = requested.runtime ?? "claude";
    if (EMPLOYEE_RUNTIMES[runtime] === undefined) return `${RUNTIME_LABELS[runtime] ?? runtime} is not a runtime Orbit Web knows.`;
    const connection = requested.connectionId ? await this.connections.get(orbitId, requested.connectionId) : await this.connections.defaultFor(orbitId, runtime);
    if (connection === null) return "The employee's AI connection was removed: choose another in its profile.";
    if (!usable(connection)) return `The AI connection "${connection.label}" cannot run work now${connection.reason ? `: ${connection.reason}` : ""}. Reconnect it in Settings → AI Connections, then retry.`;
    const refusal = EMPLOYEE_RUNTIMES[runtime].refusal(connection);
    if (refusal !== null) return refusal;
    const option = connection.catalog.models.find((m) => m.id === requested.model) ?? null;
    if (option === null) return `The model ${String(requested.model)} is not in the catalog of "${connection.label}" any more: choose another in the employee's profile.`;
    const effort = requested.effort ?? null;
    if (effort !== null && option.efforts.length > 0 && !option.efforts.includes(effort as never)) return `${option.label} does not take the effort level ${effort} any more.`;
    const webSearch = requested.webSearch === true && connection.capabilities.webSearch === "yes" && plan.webTools;
    // OpenAI Codex: the model's entry, made Orbit's and observed held on the binary installed -- the file its model plane
    // is given as its catalog (never a run of a model whose tools were not seen).
    let modelFile: string | null = null;
    if (runtime === "codex") {
      const held = this.probe === null ? null : await this.probe.codexEmployeeModel(connection, option.id);
      if (held === null || held.split !== "yes" || held.file === null) return `OpenAI Codex cannot run ${option.label} for an employee here: ${held?.reason ?? "it was not observed held to Orbit's tools"}.`;
      modelFile = held.file;
    }
    return { connection, modelFile, profile: { runtime, connectionId: connection.id, model: option.id, effort: option.efforts.length === 0 ? null : effort, webSearch, orbitPlugin: false } };
  }

  // Runs the CLI to its end: its stream folded into facts, its init line checked, its time limit kept.
  private async watch(entry: Active, handle: AttemptHandle, rt: EmployeeRuntime, args: string[], env: Record<string, string>, prompt: string, webSearch: boolean, timeoutMinutes: number): Promise<{ began: string; exit: ExitInfo; facts: StreamFacts; violation: string | null; stderr: string; waiting: string | null }> {
    const port = (this.provider as SandboxProvider).modelPlane(handle);
    // The development provider runs the CLI installed here; a container's model plane finds it on its own PATH.
    const program = handle.provider === "process" ? this.config.binaries[rt.runtime] : rt.program;
    const began = new Date().toISOString();
    const child = port.spawn(program, args, { cwd: handle.modelPlaneCwd, env });
    entry.child = child;
    let facts = emptyFacts();
    let violation: string | null = null;
    let stderr = "";
    let waiting: string | null = null;
    let over = false;
    // The run's door at the tool endpoint (ToolsService): held while a step of its own is judged, shut once it is refused.
    const door = (verdict: Promise<string | null>): void => {
      if (!over) this.tools?.hold(entry.runId, verdict);
    };
    const refuse = (why: string): void => {
      if (violation !== null) return;
      violation = why;
      door(Promise.resolve(why));
      child.kill("SIGKILL");
    };
    const foreign = (tool: string): string => `The model plane used a tool Orbit Web did not give it (${tool}): the run was stopped.`;
    // A step the stream said without naming it (Google Antigravity's can): asked of the CLI's own record, in the model
    // plane, where the CLI keeps it in the HOME it runs in -- one at a time, in order, and no more than a run may ask; each
    // judged when its record comes back, the run's tools waiting for it; nothing more asked once the run is refused; and
    // the run judged only once every one has been, within its time limit (fail closed: a record not read is a violation).
    const asked = new Set<number>();
    let recalls: Promise<void> = Promise.resolve();
    const recall = (step: UnnamedStep): void => {
      asked.add(step.index);
      if (asked.size > RECALLS_PER_ATTEMPT) {
        refuse(foreign(`more than ${RECALLS_PER_ATTEMPT} steps its stream did not name`));
        return;
      }
      recalls = recalls.then(async () => {
        if (violation !== null) return;
        const record = rt.recall === undefined ? null : await this.readInPlane(handle, rt.recall.script, rt.recall.env(env.HOME ?? "", step));
        facts = rt.recall === undefined ? { ...facts, foreignTool: "a step its stream did not name" } : rt.recall.judged(facts, step, record, webSearch);
        if (facts.foreignTool !== null) refuse(foreign(facts.foreignTool));
      });
      door(recalls.then(() => violation));
    };
    const splitter = new LineSplitter((line) => {
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (!isRecord(message)) return;
      waiting = waitsFor(waiting, message);
      if (facts.init === null && rt.isInit(message)) {
        const v = rt.initViolation(message, webSearch);
        if (v !== null) refuse(v);
      }
      facts = rt.fold(facts, message, webSearch);
      if (facts.foreignTool !== null) refuse(foreign(facts.foreignTool));
      for (const step of facts.unnamed) if (violation === null && !asked.has(step.index)) recall(step);
    });
    child.onStdout((chunk) => splitter.push(chunk));
    child.onStderr((chunk) => {
      stderr = (stderr + chunk).slice(-8192);
    });
    let expire: () => void = () => undefined;
    const expired = new Promise<void>((resolve) => (expire = resolve));
    const limit = setTimeout(() => {
      this.stop(entry, "timeout");
      expire();
    }, Math.max(1, timeoutMinutes) * this.timings.minuteMs);
    limit.unref();
    if (entry.stopFor !== null) this.stop(entry, entry.stopFor);
    child.write(rt.input(prompt));
    child.closeInput();
    const exit = await child.exited;
    splitter.end();
    await Promise.race([recalls, expired]);
    clearTimeout(limit);
    if (facts.unnamed.length > 0) refuse(foreign("a step its stream did not name, never judged"));
    over = true;
    return { began, exit, facts, violation, stderr, waiting };
  }

  // Orbit's model catalog entry (OpenAI Codex) or the attempt's agent (Google Antigravity), written into the model plane
  // beside the CLI (its working directory) by the plane's own node -- one program run through the plane's runner, given
  // the text in its environment. What went wrong, or null.
  private writeModelFile(handle: AttemptHandle, path: string, text: string): Promise<string | null> {
    return this.runInPlane(handle, WRITE_FILE, { ORBIT_FILE: path, ORBIT_CONTENT: text }, "Orbit's model entry could not be written into the model plane");
  }

  // One script of Orbit's own, run by the model plane's node in its working directory, its output read back (bounded, in
  // size and in time): what it printed when it ended well, else null -- a plane that could not run it read nothing.
  private async readInPlane(handle: AttemptHandle, script: string, env: Record<string, string>): Promise<string | null> {
    try {
      const port = (this.provider as SandboxProvider).modelPlane(handle);
      const child = port.spawn(handle.bridgeCommand.command, ["-e", script], { cwd: handle.modelPlaneCwd, env: { ...this.modelPlaneBase(handle), ...env } });
      let out = "";
      child.onStdout((chunk) => {
        out = (out + chunk).slice(0, 8192);
      });
      child.closeInput();
      const limit = setTimeout(() => child.kill("SIGKILL"), 30_000);
      limit.unref();
      const exit = await child.exited;
      clearTimeout(limit);
      return exit.code === 0 ? out : null;
    } catch {
      return null;
    }
  }

  // One script of Orbit's own, run by the model plane's node in its working directory, told what it needs in its
  // environment. What went wrong (`what`, and how it ended), or null.
  private async runInPlane(handle: AttemptHandle, script: string, env: Record<string, string>, what: string): Promise<string | null> {
    const port = (this.provider as SandboxProvider).modelPlane(handle);
    const child = port.spawn(handle.bridgeCommand.command, ["-e", script], { cwd: handle.modelPlaneCwd, env: { ...this.modelPlaneBase(handle), ...env } });
    child.closeInput();
    const exit = await child.exited;
    return exit.code === 0 ? null : `${what} (${exit.spawnError ?? (exit.signal !== null ? `stopped by ${exit.signal}` : `exit ${String(exit.code)}`)}): nothing was run.`;
  }

  // Orbit asks an attempt to stop: the CLI first (TERM, then KILL after the grace); the planes are removed when it settles.
  private stop(entry: Active, why: StopWhy, requested: string | null = null): void {
    if (entry.stopFor === null) {
      entry.stopFor = why;
      if (why === "handed_over") entry.byDesign = requested;
    }
    const child = entry.child;
    if (child === null) return;
    child.kill("SIGTERM");
    if (entry.stopTimer === null) {
      entry.stopTimer = setTimeout(() => child.kill("SIGKILL"), this.timings.graceMs);
      entry.stopTimer.unref();
    }
  }

  // `waited`: what it was still waiting for then, said with a limit it ran past.
  private stoppedEnd(why: StopWhy, profile: Omit<ResourceProfile, never>, byDesign: string | null = null, waited: string | null = null): RunEnd {
    if (why === "handed_over") return { state: "succeeded", detail: `Ended by design: ${BY_DESIGN[byDesign ?? ""] ?? "its work went on elsewhere"}.`, stoppedFor: "handed_over" };
    if (why === "pause") return { state: "cancelled", detail: "Stopped: the assignment was paused.", stoppedFor: "pause" };
    if (why === "cancel") return { state: "cancelled", detail: "Stopped: the assignment was cancelled.", stoppedFor: "cancel" };
    if (why === "accepted") return { state: "succeeded", detail: "Ended after its hand-in was accepted.", stoppedFor: "cancel" };
    if (why === "replaced") return { state: "cancelled", detail: "Stopped: a newer attempt of the assignment replaced it.", stoppedFor: "cancel" };
    if (why === "disconnected") return { state: "failed", detail: "Stopped: the AI connection it ran on was disconnected. Connect it again in Settings → AI Connections, then retry.", stoppedFor: null };
    if (why === "security") return { state: "failed", detail: "Stopped by runtime security: an incident's response required it (Governance → Runtime security). It is held for a person's review before it may run again.", stoppedFor: null };
    if (why === "access_revoked") return { state: "failed", detail: "Stopped: something it was given to read is no longer its to read (a share revoked, a repository its employee may no longer read, or its employee moved to another department). Nothing it did after is handed in; retry once access is settled.", stoppedFor: null };
    if (why === "timeout") return { state: "failed", detail: [`It ran past its limit of ${profile.timeoutMinutes} minutes and was stopped.`, waited].filter((s) => s !== null).join(" "), stoppedFor: "timeout" };
    if (why === "shutdown") return { state: "interrupted", detail: "Orbit Web was shut down while this attempt ran: it was stopped. Retry it when Orbit Web is back.", stoppedFor: null };
    return { state: "interrupted", detail: "This worker lost the attempt's lease: another worker reconciles it.", stoppedFor: "recover" };
  }

  // How an attempt that ran ended, from what Orbit observed (never from what the agent said about itself).
  private endOf(entry: Active, w: { exit: ExitInfo; facts: StreamFacts; violation: string | null; stderr: string; waiting: string | null }, profile: ResourceProfile): RunEnd {
    if (w.violation !== null) return { state: "failed", detail: `${w.violation} (isolation not established)`, stoppedFor: "refused" };
    if (entry.stopFor !== null) return this.stoppedEnd(entry.stopFor, profile, entry.byDesign, stillWaited(w.waiting === null ? null : redactSecrets(w.waiting)));
    if (w.exit.spawnError !== null) return { state: "failed", detail: `The AI CLI could not be started in the model plane (${w.exit.spawnError}).`, stoppedFor: null };
    const r = w.facts.result;
    if (w.exit.code === 0 && r !== null && !r.isError) return { state: "succeeded", detail: null, stoppedFor: null };
    const classified = classifyCliFailure({
      isError: r?.isError === true,
      subtype: r?.subtype ?? null,
      text: r?.text ?? null,
      signal: w.exit.signal,
      exitCode: w.exit.code,
      stderrTail: redactSecrets(w.stderr.trim().split("\n").slice(-2).join(" ")),
    });
    return { state: "failed", detail: classified.detail, stoppedFor: null };
  }

  // ---- settling ---------------------------------------------------------------------------------------------------------

  // Nothing was started (the dispatch check refused it, or it was no longer wanted): the run ends, its reservation goes
  // back at once, and Work is told.
  private async unstarted(run: RunRecord, actor: Actor, plan: RunPlan | null, end: RunEnd): Promise<void> {
    const moved = await this.runs.transition(run.orbitId, run.id, ["starting"], end.state, { endedAt: new Date().toISOString(), detail: end.detail }, run.fence, this.owner);
    if (!moved) return;
    await this.admission.release(run.orbitId, run.id, `not started: ${end.state}`);
    await this.releaseUncreatedScratch(run, null);
    if (plan !== null) await this.governance.finished(plan, run.id, end.state, null);
    await this.report(actor, run, end);
    await this.runs.releaseLease(run.orbitId, run.id, this.owner);
  }

  // The planes may exist (a start that failed half-way): found by the dispatch key, stopped and removed, then settled.
  private async failedStart(run: RunRecord, actor: Actor, plan: RunPlan, detail: string, ids: SandboxIds): Promise<void> {
    const provider = this.provider as SandboxProvider;
    const found = await provider.find(run.dispatchKey).catch(() => undefined);
    if (found === undefined) {
      await this.runs.transition(run.orbitId, run.id, ["starting"], "unknown", { detail: `${detail} What it started could not be read back.` }, run.fence, this.owner);
      await this.outcomes.recovering(actor, run.assignmentId, run.fence, `${detail} Whether anything of it still runs could not be read back: Orbit Web checks again before anything new starts.`).catch((e: unknown) => this.ignoreStale(e));
      await this.governance.finished(plan, run.id, "unknown", null);
      await this.runs.releaseLease(run.orbitId, run.id, this.owner);
      return;
    }
    const entry: Active = { orbitId: run.orbitId, runId: run.id, handle: found?.handle ?? null, child: null, stopFor: null, byDesign: null, stopTimer: null, done: Promise.resolve() };
    await this.settle(entry, run, actor, plan, null, { state: "failed", detail, stoppedFor: null });
    if (found === null) await this.releaseUncreatedScratch(run, ids);
  }

  // Release scratch committed at admission when an attempt failed before ever running and no earlier run created a
  // workspace on disk (verified removed when `removeWorkspaceIds` is provided so disk and DB never disagree).
  private async releaseUncreatedScratch(run: RunRecord, removeWorkspaceIds: SandboxIds | null): Promise<void> {
    if (run.startedAt !== null) return;
    const prior = await this.db.one("SELECT 1 AS one FROM workforce.runs WHERE account_id = $1 AND assignment_id = $2 AND started_at IS NOT NULL LIMIT 1", [run.orbitId, run.assignmentId]);
    if (prior !== null) return;
    if (removeWorkspaceIds !== null && this.provider !== null) {
      const removed = await this.provider.removeWorkspace(removeWorkspaceIds, run.assignmentId).catch(() => ({ gone: false }));
      if (!removed.gone) return;
    }
    await this.admission.releaseScratch(run.orbitId, run.assignmentId);
  }

  private async settle(entry: Active, run: RunRecord, actor: Actor, plan: RunPlan, watched: { exit: ExitInfo; facts: StreamFacts } | null, end: RunEnd): Promise<void> {
    const provider = this.provider as SandboxProvider;
    const handle = entry.handle;
    let usage: RunRecord["usage"] = null;
    let gone = { gone: true, detail: "nothing was started" };
    let oom = { modelPlane: false, toolPlane: false };
    if (handle !== null) {
      oom = (await provider.find(run.dispatchKey).catch(() => null))?.oomKilled ?? oom;
      usage = await provider.usage(handle).catch(() => null);
      await provider.stop(handle, this.timings.graceMs).catch(() => undefined);
      gone = await provider.remove(handle).catch((err: unknown) => ({ gone: false, detail: this.messageOf(err) }));
    }
    const final = this.withOom(end, oom, run.requested.runtime ?? "claude");
    const lost = end.stoppedFor === "recover";
    if (gone.gone) await this.admission.release(run.orbitId, run.id, `attempt ${final.state}`);
    if (lost) return;
    const network = handle === null ? null : await this.network(run, actor);
    const f = watched?.facts ?? null;
    const detail = gone.gone ? final.detail : `${final.detail ?? ""} Its sandbox was not verified removed (${gone.detail}): its resources stay reserved until it is.`.trim();
    await this.runs.transition(
      run.orbitId,
      run.id,
      ["starting", "running"],
      final.state,
      {
        endedAt: new Date().toISOString(),
        detail,
        usage,
        observed: f === null ? (network === null ? null : { network }) : { cli: f.init === null ? null : { model: f.init.model, version: f.init.version, tools: f.init.tools, plugins: f.init.plugins, mcpServers: f.init.mcpServers }, toolCalls: f.toolCalls, webSearches: f.webSearches, exit: watched === null ? null : { code: watched.exit.code, signal: watched.exit.signal }, network },
        modelUsage: f?.result === null || f === null ? null : { costUsd: f.result.costUsd, turns: f.result.turns, durationMs: f.result.durationMs },
      },
      run.fence,
      this.owner,
    );
    // Its work, accepted while this attempt was ending, waited for that end to reach the desk: asked for now.
    await this.desk.attemptEnded(run.orbitId, run.assignmentId, run.id).catch((err: unknown) => this.logger.warn(`Asking for the desk after ${run.id} ended failed: ${this.messageOf(err)}`));
    await this.outbox.touched(run.orbitId, ["roster"], null);
    await this.governance.finished(plan, run.id, final.state, watched?.exit.code ?? null);
    await this.report(actor, run, final);
    await this.runs.releaseLease(run.orbitId, run.id, this.owner);
  }

  // What the attempt reached on the network (the egress proxy's log of it), summed up on the account's chain. A summary
  // that cannot be read is said in the run's record, never invented.
  private async network(run: RunRecord, actor: Actor): Promise<(Omit<RunNetworkSummary, "hosts"> & { hosts: string[]; hostCount: number }) | null> {
    try {
      const n = await new RunConnectionLog(this.db).summary(run.orbitId, run.id);
      const hosts = n.hosts.slice(0, 50);
      await this.audit.record(actor.governance, { type: "office.run.network", outcome: n.refused > 0 ? "refusals" : "ok", runId: run.id, data: { runId: run.id, connections: n.connections, allowed: n.allowed, refused: n.refused, limited: n.limited, hosts: hosts.join(" "), bytesIn: n.bytesIn, bytesOut: n.bytesOut, digest: n.digest } });
      return { ...n, hosts, hostCount: n.hosts.length };
    } catch (err) {
      this.logger.warn(`The network summary of ${run.id} could not be recorded: ${this.messageOf(err)}`);
      return null;
    }
  }

  // A container the kernel killed for memory: said as such, and the model plane's never charged to the employee.
  private withOom(end: RunEnd, oom: { modelPlane: boolean; toolPlane: boolean }, runtime: string): RunEnd {
    if (end.stoppedFor === "pause" || end.stoppedFor === "cancel") return end;
    if (oom.toolPlane) return { state: "failed", detail: "Out of memory: the sandbox reached the employee's memory limit and the kernel stopped it. Raise the limit (Sandbox & resources) or retry.", stoppedFor: null };
    if (oom.modelPlane) return { state: "failed", detail: `model_plane_out_of_memory: the AI CLI ran out of memory (not charged to the employee's limits). The operator can raise ORBIT_WEB_MODEL_PLANE_${runtime.toUpperCase()}_MEMORY.`, stoppedFor: null };
    return end;
  }

  private async report(actor: Actor, run: RunRecord, end: RunEnd): Promise<void> {
    const startedAt = end.startedAt !== undefined ? end.startedAt : ((await this.runs.get(run.orbitId, run.id))?.startedAt ?? null);
    const stoppedFor = end.state === "interrupted" && end.stoppedFor === null && startedAt === null ? "reconciled" : end.stoppedFor;
    await this.outcomes.ended(actor, run.assignmentId, run.fence, { ...end, startedAt, stoppedFor }).catch((e: unknown) => this.ignoreStale(e));
  }

  // ---- heartbeat, stop requests, recovery ----------------------------------------------------------------------------

  private async beat(): Promise<void> {
    for (const entry of [...this.active.values()]) {
      try {
        if (!(await this.runs.renew(entry.orbitId, entry.runId, this.owner, this.timings.leaseMs))) {
          this.stop(entry, "lost_lease");
          continue;
        }
        if (entry.handle !== null && this.provider !== null) {
          const usage = await this.provider.usage(entry.handle).catch(() => null);
          if (usage !== null) await this.runs.set(entry.orbitId, entry.runId, { usage });
        }
      } catch (err) {
        this.logger.warn(`Heartbeat of ${entry.runId} failed: ${this.messageOf(err)}`);
      }
    }
  }

  private async stopRequested(): Promise<void> {
    if (this.active.size === 0) return;
    for (const r of await this.runs.withStopRequested()) {
      const entry = this.active.get(r.id);
      if (entry !== undefined && r.stopRequested !== null) this.stop(entry, stopOf(r.stopRequested), r.stopRequested);
    }
  }

  private async recover(): Promise<void> {
    await this.recoverConversations().catch((err: unknown) => this.logger.warn(`Recovery of conversation runs failed: ${this.messageOf(err)}`));
    // Accepted work an attempt waits for (admission's `desk_publishing`), or a claim of it nobody settled: a job asks on.
    await this.desk.wakeWaiting().catch((err: unknown) => this.logger.warn(`Asking on for accepted work that attempts wait for failed: ${this.messageOf(err)}`));
    for (const run of await this.runs.orphaned()) {
      if (this.active.has(run.id) || !(await this.runs.lease(run.orbitId, run.id, this.owner, this.timings.leaseMs))) continue;
      await this.reconcile(run).catch((err: unknown) => this.logger.warn(`Recovery of ${run.id} failed: ${this.messageOf(err)}`));
    }
    for (const run of await this.runs.unreleased()) {
      if (this.active.has(run.id) || !(await this.runs.lease(run.orbitId, run.id, this.owner, this.timings.leaseMs))) continue;
      await this.removeLeftover(run).catch((err: unknown) => this.logger.warn(`Clean-up of ${run.id} failed: ${this.messageOf(err)}`));
    }
    for (const run of await this.runs.unsettledEndedRuns()) {
      if (this.active.has(run.id) || !(await this.runs.lease(run.orbitId, run.id, this.owner, this.timings.leaseMs))) continue;
      await this.settleUnsettled(run).catch((err: unknown) => this.logger.warn(`Settlement of unsettled assignment ${run.assignmentId} failed: ${this.messageOf(err)}`));
    }
    for (const orphan of await this.runs.missingRunOrphans()) {
      const actor = systemActor(orphan.orbitId, "execution-worker", `orphan-missing-run:${orphan.assignmentId}:${orphan.fence}`);
      await this.outcomes.settleOrphaned(actor, orphan.assignmentId, orphan.fence).catch((e: unknown) => this.ignoreStale(e));
    }
    for (const orphan of await this.runs.orphanedCancelling()) {
      const actor = systemActor(orphan.orbitId, "execution-worker", `orphan-cancelling:${orphan.assignmentId}`);
      await this.outcomes.settleOrphaned(actor, orphan.assignmentId, orphan.fence).catch((e: unknown) => this.ignoreStale(e));
    }
  }

  // A run whose worker is gone: whatever the provider still has of it is stopped and removed -- verified -- before its
  // resources go back and Work hears it was interrupted. If that cannot be established, a person decides.
  private async reconcile(run: RunRecord): Promise<void> {
    const provider = this.provider as SandboxProvider;
    const actor = systemActor(run.orbitId, "execution-worker", `recover:${run.id}`);
    const found = await provider.find(run.dispatchKey).catch(() => undefined);
    let gone = found === null;
    if (found !== undefined && found !== null) {
      await provider.stop(found.handle, this.timings.graceMs).catch(() => undefined);
      gone = (await provider.remove(found.handle).catch(() => ({ gone: false }))).gone;
    }
    if (!gone) {
      if (run.state !== "unknown") {
        await this.runs.transition(run.orbitId, run.id, ["starting", "running"], "unknown", { detail: "Its worker stopped, and whether its sandbox still runs could not be established." }, run.fence, this.owner);
        await this.outcomes.recovering(actor, run.assignmentId, run.fence, "The worker running this attempt stopped, and whether its sandbox still runs could not be established. Orbit Web keeps checking; retry once it says the attempt is gone.").catch((e: unknown) => this.ignoreStale(e));
      }
      await this.runs.releaseLease(run.orbitId, run.id, this.owner);
      return;
    }
    const wasUnknown = run.state === "unknown";
    const detail = "Orbit Web stopped while this attempt ran; what it had started was stopped and removed. Retry it to run it again.";
    await this.runs.transition(run.orbitId, run.id, ["starting", "running", "unknown"], "interrupted", { endedAt: new Date().toISOString(), detail }, run.fence, this.owner);
    await this.admission.release(run.orbitId, run.id, "attempt interrupted");
    if (run.startedAt === null) {
      const sb = await this.db.one("SELECT id FROM workforce.sandboxes WHERE account_id = $1 AND employee_id = $2", [run.orbitId, run.employeeId]);
      await this.releaseUncreatedScratch(run, sb === null ? null : { orbitId: run.orbitId, employeeId: run.employeeId, sandboxId: String(sb.id) });
    }
    await this.governance.abandoned(run.orbitId, run.id, "interrupted");
    await this.outcomes.ended(actor, run.assignmentId, run.fence, { state: "interrupted", detail, stoppedFor: wasUnknown || run.startedAt === null ? "reconciled" : null, startedAt: run.startedAt }).catch((e: unknown) => this.ignoreStale(e));
    await this.runs.releaseLease(run.orbitId, run.id, this.owner);
  }

  // An ended run whose sandbox was not verified removed: removed now, and its resources released once it is.
  private async removeLeftover(run: RunRecord): Promise<void> {
    const provider = this.provider as SandboxProvider;
    const found = await provider.find(run.dispatchKey);
    const gone = found === null ? true : (await provider.stop(found.handle, this.timings.graceMs).then(() => provider.remove(found.handle))).gone;
    if (gone) await this.admission.release(run.orbitId, run.id, "sandbox removed after its run ended");
    await this.runs.releaseLease(run.orbitId, run.id, this.owner);
  }

  // An assignment still in an acting state whose fenced attempt already ended with its lease and compute reservation
  // released: replay the terminal outcome into Work so it either auto-retries cleanly or moves to BLOCKED.
  private async settleUnsettled(run: RunRecord): Promise<void> {
    const actor = systemActor(run.orbitId, "execution-worker", `settle-unsettled:${run.id}`);
    const end = this.unsettledEndOf(run);
    await this.outcomes.ended(actor, run.assignmentId, run.fence, end).catch((e: unknown) => this.ignoreStale(e));
    await this.runs.releaseLease(run.orbitId, run.id, this.owner);
  }

  private unsettledEndOf(run: RunRecord): RunEnd {
    if (run.state === "interrupted") {
      return { state: "interrupted", detail: run.detail ?? "Orbit Web stopped while this attempt ran; what it had started was stopped and removed. Retry it to run it again.", stoppedFor: "reconciled", startedAt: run.startedAt };
    }
    if (run.state === "failed") return { state: "failed", detail: run.detail ?? "The attempt failed.", stoppedFor: null, startedAt: run.startedAt };
    if (run.state === "cancelled") return { state: "cancelled", detail: run.detail ?? "The attempt was stopped before completing.", stoppedFor: null, startedAt: run.startedAt };
    return { state: "succeeded", detail: run.detail, stoppedFor: null, startedAt: run.startedAt };
  }

  // ---- small things ---------------------------------------------------------------------------------------------------

  private netOf(kind: SandboxProvider["kind"]): EmployeeNetworkConfig {
    return employeeNetworkOf(this.config, kind === "container");
  }

  private toolUrl(): string {
    const kind = this.provider?.kind ?? "process";
    return this.config.sourceEnv.ORBIT_WEB_TOOL_URL ?? `http://${this.netOf(kind).host}:${this.config.port}/api/runtime/tools`;
  }

  // A container's model plane leaves only through the model-plane egress (the providers' hosts), and reaches Orbit Web's
  // tool endpoint directly on its network.
  private modelPlaneWayOut(kind: SandboxProvider["kind"]): Record<string, string> {
    if (kind !== "container") return {};
    const n = this.netOf(kind);
    const proxy = `http://${n.host}:${n.modelEgressPort}`;
    const direct = `${n.host},localhost,127.0.0.1`;
    return { HTTPS_PROXY: proxy, https_proxy: proxy, HTTP_PROXY: proxy, http_proxy: proxy, NO_PROXY: direct, no_proxy: direct };
  }

  // The model plane's own environment: a container's image provides its PATH; the development provider runs the CLI
  // here, with the server's allow-listed variables and an empty HOME.
  private modelPlaneBase(handle: AttemptHandle): Record<string, string> {
    if (handle.provider === "process") return { ...baseEnv(this.config, handle.modelPlaneCwd, false), HOME: handle.modelPlaneCwd };
    return { HOME: handle.modelPlaneCwd, LANG: "C.UTF-8", NO_COLOR: "1", ...this.modelPlaneWayOut(handle.provider) };
  }

  private isStale(err: unknown): boolean {
    return err instanceof DomainError && (err.code === "stale_fence" || err.code === "invalid_transition");
  }

  private ignoreStale(err: unknown): void {
    if (!this.isStale(err)) this.logger.warn(`A run's end could not be reported: ${this.messageOf(err)}`);
  }

  private messageOf(err: unknown): string {
    return redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 500);
  }
}

export type { AttemptContext, RunState };

// What the model plane's node runs to write Orbit's model entry: the path and the text from its environment, nothing else.
// Where a Google Antigravity attempt's own HOME is made, in the model plane's working directory.
const AGY_ATTEMPT_HOME = ".orbit-agy-home";

const WRITE_FILE = 'const fs = require("node:fs"); fs.mkdirSync(require("node:path").dirname(process.env.ORBIT_FILE), { recursive: true, mode: 0o700 }); fs.writeFileSync(process.env.ORBIT_FILE, process.env.ORBIT_CONTENT, { mode: 0o600 })';
