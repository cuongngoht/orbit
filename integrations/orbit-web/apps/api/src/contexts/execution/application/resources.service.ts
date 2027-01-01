// RESOURCES (Execution context reads them; Governance owns the account's budget): what the host can give employee
// containers, what each account may use and keep, and what its attempts hold now.
//
//   capacity   the SYSTEM account's one row: the host's CPU, memory and workforce storage -- detected by the sandbox
//              provider's probe (or this process's host when there is none) or set by the operator
//              (ORBIT_WEB_CAPACITY_CPU / _MEMORY / _STORAGE) -- minus the HEADROOM Orbit Web itself, PostgreSQL, the
//              proxy, the allocator and the OS keep (ORBIT_WEB_CAPACITY_RESERVE_*), giving the USABLE capacity.
//   budget     an account's row: CPU, memory, storage, concurrency and per-employee ceilings, never above the operator's
//              AUTHORIZATION (by default: the usable capacity); the owner may lower it, never raise it above that. The
//              counters of what its admitted attempts hold move only under this row's lock (admission.service.ts).
//
// The host is read again AT EVERY START (a resized host, a pool of another size, ORBIT_WEB_CAPACITY_* changed), and an
// authorization that comes from the capacity follows it: a budget value that stood at the old authorization moves with
// it, one the owner had lowered stays (never above the new one). An authorization the operator set
// (`governance.js budget set`) is the operator's, and stays.
//   storage    per category and owner: what is committed (a quota promised: desks, caches, team rooms) and what is used.
//
// An idle employee holds NO CPU or memory: compute is reserved at admission and released when the attempt's containers
// are verified gone. A hire is refused by a per-employee ceiling, the storage budget, or admission's own rule that its
// attempts could NEVER start here (neverAdmitted: its limits and its runtime's model plane above the account's budget
// or the host's usable capacity) -- never because the account's compute is busy right now (then its work waits). What
// Orbit chooses itself -- the presets it offers, an assistant's resources -- is fitted to the room that rule leaves.
import { Inject, Injectable, Logger, Optional, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import {
  type UsageView,
  ceilingProblems,
  DEFAULT_PRESETS,
  fitFactoryResourceProfile,
  type AccountResourceBudget,
  type BudgetAuthorization,
  type InfrastructureCapacity,
  type KeptFor,
  type PerEmployeeCeiling,
  type ResourcePreset,
  type ResourceProfile,
  type ResourceSummary,
  RUNTIME_KINDS,
  type RuntimeKind,
  STORAGE_CATEGORIES,
  type StorageCategory,
  type UpdateBudgetRequest,
} from "@orbit-web/contracts";
import { cpus, totalmem } from "node:os";
import { statfsSync } from "node:fs";
import type { AppConfig } from "../../../config/config.js";
import { APP_CONFIG } from "../../../core/tokens.js";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";
import { refused, stale, unprocessable } from "../../shared/domain.js";
import { loadSandboxConfig, MODEL_PLANE_DEFAULTS, type Reserve, type SandboxConfig } from "../../../config/sandbox-config.js";
import { infrastructureCapacity, reserveOf } from "../infrastructure/sandbox/capacity.js";
import { fitted, neverAdmitted, roomFor, type Demand, type HostRoom } from "../domain/admission.js";
import { neverOwn } from "../domain/own-work.js";
import type { RuntimeHostProbe } from "../infrastructure/sandbox/runtime-security-wire.js";
import { systemContext } from "../../../modules/auth/principal.js";
import { AuditService } from "../../../modules/governance/audit.service.js";
import { SANDBOX_PROVIDER, type HostCapabilities, type SandboxIds, type SandboxProvider } from "./sandbox.port.js";

const sandboxConfigOrNull = (env: AppConfig["sourceEnv"]): SandboxConfig | null => {
  try {
    return loadSandboxConfig(env);
  } catch {
    return null;
  }
};

export const SYSTEM_ACCOUNT = "00000000-0000-4000-8000-000000000001";

const MiB = 1024 * 1024;
// A running attempt's last sample counts as "observed now" for this long (heartbeats sample far more often).
const OBSERVED_FRESH_MS = 2 * 60_000;

interface Amounts3 {
  cpuMillis: number;
  memoryMiB: number;
  storageMiB: number;
}

// At a start, how often (and how far apart) the sandbox provider is asked before the capacity is left as it was: the
// allocator starts beside Orbit Web.
const START_TRIES = 10;
const START_PAUSE_MS = 3_000;

// What the usable capacity authorizes an account by default: all of it -- and per employee, half the storage for a desk
// and half for scratch (at least 256 MiB each), a quarter for a cache.
export function authorizationFrom(c: Pick<InfrastructureCapacity, "usable">): BudgetAuthorization {
  const perEmployee: PerEmployeeCeiling = {
    cpuMillis: c.usable.cpuMillis,
    memoryMiB: c.usable.memoryMiB,
    deskStorageMiB: Math.max(256, Math.floor(c.usable.storageMiB / 2)),
    scratchStorageMiB: Math.max(256, Math.floor(c.usable.storageMiB / 2)),
    cacheStorageMiB: Math.max(0, Math.floor(c.usable.storageMiB / 4)),
  };
  return { cpuMillis: c.usable.cpuMillis, memoryMiB: c.usable.memoryMiB, storageMiB: c.usable.storageMiB, maxConcurrent: Math.max(1, Math.floor(c.usable.cpuMillis / 1000)), perEmployee, source: "capacity" };
}

export type BudgetLimits = Omit<BudgetAuthorization, "source">;

const CEILING_KEYS = ["cpuMillis", "memoryMiB", "deskStorageMiB", "scratchStorageMiB", "cacheStorageMiB"] as const satisfies readonly (keyof PerEmployeeCeiling)[];

// Whether two authorizations allow the same (where each came from aside).
export function sameLimits(a: BudgetLimits, b: BudgetLimits): boolean {
  const top = a.cpuMillis === b.cpuMillis && a.memoryMiB === b.memoryMiB && a.storageMiB === b.storageMiB && a.maxConcurrent === b.maxConcurrent;
  return top && CEILING_KEYS.every((k) => a.perEmployee[k] === b.perEmployee[k]);
}

// An account's budget under a new authorization: a value that stood AT the old authorization follows it (up or down);
// one the owner had lowered stays as it is, never above the new authorization.
export function followAuthorization(before: Pick<AccountResourceBudget, "cpuMillis" | "memoryMiB" | "storageMiB" | "maxConcurrent" | "perEmployee" | "authorized">, next: BudgetLimits): BudgetLimits {
  const follow = (value: number, old: number, now: number): number => (value === old ? now : Math.min(value, now));
  const perEmployee = Object.fromEntries(CEILING_KEYS.map((k) => [k, follow(before.perEmployee[k], before.authorized.perEmployee[k], next.perEmployee[k])])) as unknown as PerEmployeeCeiling;
  return {
    cpuMillis: follow(before.cpuMillis, before.authorized.cpuMillis, next.cpuMillis),
    memoryMiB: follow(before.memoryMiB, before.authorized.memoryMiB, next.memoryMiB),
    storageMiB: follow(before.storageMiB, before.authorized.storageMiB, next.storageMiB),
    maxConcurrent: follow(before.maxConcurrent, before.authorized.maxConcurrent, next.maxConcurrent),
    perEmployee,
  };
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms).unref());

const budgetOf = (r: Row): AccountResourceBudget => ({
  cpuMillis: Number(r.cpu_millis),
  memoryMiB: Number(r.memory_mib),
  storageMiB: Number(r.storage_mib),
  maxConcurrent: Number(r.max_concurrent),
  perEmployee: r.per_employee as PerEmployeeCeiling,
  authorized: r.authorized as AccountResourceBudget["authorized"],
  version: Number(r.version),
  updatedAt: String(r.updated_at),
});

export interface Reserved {
  cpuMillis: number;
  memoryMiB: number;
  scratchMiB: number;
  running: number;
}

@Injectable()
export class ResourcesService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger("Resources");
  private closing = false;
  private rechecking: Promise<{ capacity: InfrastructureCapacity; moved: number }> | null = null;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(Db) private readonly db: Db,
    @Optional() @Inject(SANDBOX_PROVIDER) private readonly provider: SandboxProvider | null = null,
    @Optional() @Inject(AuditService) private readonly audit: AuditService | null = null,
  ) {}

  private planes: Record<RuntimeKind, { cpuMillis: number; memoryMiB: number }> | null = null;

  // What a run without tools takes at most, whichever AI it is of: the most demanding model plane.
  get answer(): { cpuMillis: number; memoryMiB: number } {
    const planes = RUNTIME_KINDS.map((r) => this.modelPlane(r));
    return { cpuMillis: Math.max(...planes.map((p) => p.cpuMillis)), memoryMiB: Math.max(...planes.map((p) => p.memoryMiB)) };
  }

  // The presets this account is offered, each one's CPU and memory fitted to what one attempt can be given here on any
  // runtime (beside the most demanding model plane): a suggestion is never one that cannot start.
  async presets(orbitId: string): Promise<ResourcePreset[]> {
    const room = await this.roomOf(orbitId, this.answer);
    return DEFAULT_PRESETS.map((p) => ({ ...p, profile: fitted(p.profile, room) }));
  }

  // Resources Orbit chooses itself (an assistant's), fitted to what one attempt can be given here on that runtime.
  async fit(orbitId: string, profile: ResourceProfile, runtime: string): Promise<ResourceProfile> {
    return fitted(profile, await this.roomOf(orbitId, this.modelPlane(runtime)));
  }

  // Capacity-aware default profile for the built-in Software Factory Engineer when the caller omits explicit
  // `resources`: fits BOTH compute (minus model plane) and storage (per-employee ceilings + joint remaining storage)
  // so default setup never fails with a 422 on smaller workforce pools (e.g. 20 GiB XFS pool).
  async fitFactoryDefault(orbitId: string, runtime: string): Promise<ResourceProfile> {
    const b = await this.budget(orbitId, false);
    const committed = await this.committedStorage(orbitId);
    const room = await this.roomOf(orbitId, this.modelPlane(runtime));
    return fitFactoryResourceProfile({
      perEmployee: b.perEmployee,
      storageBudgetMiB: b.storageMiB,
      committedStorageMiB: committed,
      cpuRoomMillis: room.cpuMillis,
      memoryRoomMiB: room.memoryMiB,
    }).profile;
  }

  // What an employee's own limits may ask for its attempts ever to start here: admission's room (the least of the
  // account's budget and the host's usable capacity, less the model plane), within the per-employee ceilings.
  private async roomOf(orbitId: string, plane: { cpuMillis: number; memoryMiB: number }): Promise<{ cpuMillis: number; memoryMiB: number }> {
    const b = await this.budget(orbitId);
    const c = await this.capacity();
    const room = roomFor(plane, b, { usableCpu: c.usable.cpuMillis, usableMemory: c.usable.memoryMiB });
    return { cpuMillis: Math.min(room.cpuMillis, b.perEmployee.cpuMillis), memoryMiB: Math.min(room.memoryMiB, b.perEmployee.memoryMiB) };
  }

  // Whether an attempt of this profile, on this runtime, could ever start here: admission's own rule, on its own numbers.
  async neverStarts(orbitId: string, profile: ResourceProfile, runtime: string, budget?: AccountResourceBudget): Promise<{ reason: string; code: string } | null> {
    const b = budget ?? (await this.budget(orbitId));
    return neverAdmitted(this.demandOf(profile, runtime), b, await this.hostRoom());
  }

  // Nor ever by itself (0.9.1): beside what its company keeps for a person, too. (One that is given the most there is takes what
  // that leaves, whatever it is.)
  async neverStartsByItself(orbitId: string, profile: ResourceProfile, runtime: string, kept: Record<KeptFor, number>): Promise<{ reason: string; code: string } | null> {
    if (profile.strategy === "MAX_AUTHORIZED") return null;
    const b = await this.budget(orbitId);
    return (await this.neverStarts(orbitId, profile, runtime, b)) ?? neverOwn(this.demandOf(profile, runtime), b, await this.hostRoom(), { kept, answer: this.answer });
  }

  private demandOf(profile: ResourceProfile, runtime: string): Demand {
    const plane = this.modelPlane(runtime);
    return { cpuMillis: profile.cpuMillis + plane.cpuMillis, memoryMiB: profile.memoryMiB + plane.memoryMiB, scratchMiB: profile.scratchStorageMiB };
  }

  private async hostRoom(): Promise<HostRoom> {
    const { usable } = await this.capacity();
    return { usableCpu: usable.cpuMillis, usableMemory: usable.memoryMiB };
  }

  // Refused when an attempt of this profile, on this runtime, could never start here -- said in admission's words.
  async mustStart(orbitId: string, profile: ResourceProfile, runtime: string, budget?: AccountResourceBudget): Promise<void> {
    const never = await this.neverStarts(orbitId, profile, runtime, budget);
    if (never !== null) throw unprocessable("resources_never_start", `This employee's attempts could never start here: ${never.reason} The presets offered here fit; lower its CPU or memory, or raise what the account or this host can give.`, { reason: never.code });
  }

  // What one attempt's model plane reserves beside the employee's own limits: the sandbox configuration's amounts
  // (ORBIT_WEB_MODEL_PLANE_<RUNTIME>_CPU / _MEMORY, read in its units: "0.5", "768m", "2g"), the ONE reading of them --
  // what admission counts is what the container is given.
  modelPlane(runtime: string): { cpuMillis: number; memoryMiB: number } {
    this.planes ??= sandboxConfigOrNull(this.config.sourceEnv)?.modelPlane ?? MODEL_PLANE_DEFAULTS;
    const amount = Object.hasOwn(this.planes, runtime) ? this.planes[runtime as RuntimeKind] : MODEL_PLANE_DEFAULTS.claude;
    return { cpuMillis: amount.cpuMillis, memoryMiB: amount.memoryMiB };
  }

  onApplicationBootstrap(): void {
    void this.atStart().catch((err: unknown) => this.logger.warn(`the host's capacity was not read again at start: ${err instanceof Error ? err.message : String(err)}`));
  }

  onModuleDestroy(): void {
    this.closing = true;
  }

  // AT A START: the host read again and every authorization that comes from the capacity following it -- once there is
  // a capacity to read again (before that, the first look makes it). A sandbox provider that never answers leaves the
  // capacity as it was: it is never replaced by this process's own view of its host.
  private async atStart(): Promise<void> {
    if ((await this.storedCapacity()) === null) return;
    const capacity = await this.remeasure();
    if (capacity !== null && !this.closing) await this.followCapacity(capacity);
  }

  private async remeasure(): Promise<InfrastructureCapacity | null> {
    for (let attempt = 1; attempt <= START_TRIES && !this.closing; attempt += 1) {
      const probe = await this.probe();
      if (probe !== null || this.provider === null) return this.keepCapacity(this.measure(probe), probe);
      await pause(START_PAUSE_MS);
    }
    if (!this.closing) this.logger.warn("the sandbox provider did not answer at start: the host's capacity stays as it was last read");
    return null;
  }

  // Every account whose authorization comes from the capacity, moved to what `capacity` authorizes (followAuthorization).
  // Returns how many moved.
  async followCapacity(capacity: Pick<InfrastructureCapacity, "usable">): Promise<number> {
    const next = authorizationFrom(capacity);
    let moved = 0;
    for (const r of await this.db.query("SELECT account_id FROM workforce.budgets ORDER BY account_id")) {
      const changed = await this.db.tx(async () => {
        const b = await this.budget(String(r.account_id), true);
        if (b.authorized.source === "operator" || sameLimits(b.authorized, next)) return false;
        await this.reauthorize(String(r.account_id), next);
        return true;
      });
      if (changed) moved += 1;
    }
    if (moved > 0) this.logger.log(`the host's usable capacity is ${next.cpuMillis / 1000} vCPU, ${next.memoryMiB} MiB, ${next.storageMiB} MiB of storage: ${moved} account budget(s) follow it`);
    return moved;
  }

  // A person's RE-CHECK (Settings → Compute & storage): the host read again now -- the sandbox provider's probe -- and
  // every authorization that follows the capacity following it, as at a start. Two at once are one. A provider that does
  // not answer changes nothing, and says so.
  recheckCapacity(): Promise<{ capacity: InfrastructureCapacity; moved: number }> {
    this.rechecking ??= this.recheck().finally(() => (this.rechecking = null));
    return this.rechecking;
  }

  private async recheck(): Promise<{ capacity: InfrastructureCapacity; moved: number }> {
    const probe = await this.probe();
    if (probe === null && this.provider !== null) throw unprocessable("capacity_unreadable", "The sandbox provider (the allocator) did not answer: the host's capacity is left as it was last read. Try again in a moment.");
    const capacity = await this.keepCapacity(this.measure(probe), probe);
    return { capacity, moved: await this.followCapacity(capacity) };
  }

  // The capacity as last read, or null when it was never read (nothing is made).
  async storedCapacity(): Promise<InfrastructureCapacity | null> {
    const row = await this.db.one("SELECT 1 AS x FROM workforce.capacity WHERE account_id = $1", [SYSTEM_ACCOUNT]);
    return row === null ? null : this.capacity();
  }

  // The capacity, read again from the host (provider probe, or this process's host) and kept as the system row.
  async refreshCapacity(): Promise<InfrastructureCapacity> {
    const probe = await this.probe();
    return this.keepCapacity(this.measure(probe), probe);
  }

  // What the host gives employees, from a probe (null: this process's own host) and the operator's settings -- read in
  // their ONE reading (sandbox-config.ts: "1.5" vCPUs or "500m", "8g", "10%"), whichever way the host is measured.
  private measure(probe: HostCapabilities | null): InfrastructureCapacity {
    const env = this.config.sourceEnv;
    const sandbox = sandboxConfigOrNull(env);
    if (probe !== null && sandbox !== null) return infrastructureCapacity(probe, sandbox);
    const configured = sandbox?.capacity ?? { cpuMillis: null, memoryMiB: null, storageMiB: null };
    const anyConfigured = configured.cpuMillis !== null || configured.memoryMiB !== null || configured.storageMiB !== null;
    const detected = this.detected(probe);
    const total: Amounts3 = {
      cpuMillis: configured.cpuMillis ?? detected.cpuMillis,
      memoryMiB: configured.memoryMiB ?? detected.memoryMiB,
      storageMiB: configured.storageMiB ?? detected.storageMiB,
    };
    // A reserve the operator named, as named; none named: a larger one than a probed host's (nothing here knows the
    // control plane's own limits).
    const reserve = (name: string, r: Reserve | undefined, of: number, otherwise: number): number => (env[name]?.trim() && r !== undefined ? reserveOf(r, of) : otherwise);
    const named = sandbox?.headroom.reserve;
    const headroom: Amounts3 = {
      cpuMillis: reserve("ORBIT_WEB_CAPACITY_RESERVE_CPU", named?.cpu, total.cpuMillis, Math.max(1000, Math.round(total.cpuMillis * 0.2))),
      memoryMiB: reserve("ORBIT_WEB_CAPACITY_RESERVE_MEMORY", named?.memory, total.memoryMiB, Math.max(2048, Math.round(total.memoryMiB * 0.25))),
      storageMiB: reserve("ORBIT_WEB_CAPACITY_RESERVE_STORAGE", named?.storage, total.storageMiB, Math.max(10 * 1024, Math.round(total.storageMiB * 0.1))),
    };
    const usable: Amounts3 = { cpuMillis: Math.max(0, total.cpuMillis - headroom.cpuMillis), memoryMiB: Math.max(0, total.memoryMiB - headroom.memoryMiB), storageMiB: Math.max(0, total.storageMiB - headroom.storageMiB) };
    const storage = probe?.storage ?? { mechanism: "measured" as const, perArea: "SOFT_MONITORED" as const, hostProtection: "UNSUPPORTED" as const, evidence: "No container sandbox provider is configured: storage is measured, never enforced by the kernel.", probedAt: new Date().toISOString() };
    return { source: anyConfigured ? "configured" : probe !== null || detected.cpuMillis > 0 ? "detected" : "unknown", total, headroom, usable, storage, checkedAt: new Date().toISOString() };
  }

  // The host's runtime security probe (ADR 0063) is kept beside its capacity: the same reading, never a second discovery.
  private async keepCapacity(capacity: InfrastructureCapacity, probe: HostCapabilities | null = null): Promise<InfrastructureCapacity> {
    const { total, headroom, usable, storage } = capacity;
    const before = probe?.runtimeSecurity === undefined ? undefined : ((await this.db.one("SELECT runtime_security FROM workforce.capacity WHERE account_id = $1", [SYSTEM_ACCOUNT]))?.runtime_security ?? null);
    await this.db.query(
      `INSERT INTO workforce.capacity (account_id, source, total, headroom, usable, storage, checked_at, runtime_security) VALUES ($1, $2, $3::jsonb, $4::jsonb, $5::jsonb, $6::jsonb, $7, $8::jsonb)
       ON CONFLICT (account_id) DO UPDATE SET source = excluded.source, total = excluded.total, headroom = excluded.headroom, usable = excluded.usable, storage = excluded.storage, checked_at = excluded.checked_at, runtime_security = COALESCE(excluded.runtime_security, workforce.capacity.runtime_security), version = workforce.capacity.version + 1`,
      [SYSTEM_ACCOUNT, capacity.source, jsonParam(total), jsonParam(headroom), jsonParam(usable), jsonParam(storage), capacity.checkedAt ?? new Date().toISOString(), probe?.runtimeSecurity === undefined ? null : jsonParam(probe.runtimeSecurity)],
    );
    if (probe?.runtimeSecurity !== undefined) await this.probed(before as RuntimeHostProbe | null, probe.runtimeSecurity);
    return capacity;
  }

  // What this host's runtime security can do, as a probe decided it, recorded on the deployment's chain when the answer
  // changed (a backend, its version, or a capability's word) -- never each probe.
  private async probed(before: RuntimeHostProbe | null, now: RuntimeHostProbe): Promise<void> {
    const words = (p: RuntimeHostProbe | null): Record<string, string> => Object.fromEntries((p?.capabilities ?? []).map((c) => [c.capability, c.state]));
    const same = before !== null && before.backend === now.backend && before.backendVersion === now.backendVersion && JSON.stringify(words(before)) === JSON.stringify(words(now));
    if (same || this.audit === null) return;
    const w = words(now);
    await this.audit.record(systemContext("runtime-security", null), { type: "runtime_security.capability.probed", outcome: (w["prevent.exec"] ?? "unknown").toLowerCase(), accountId: null, data: { backend: now.backend, version: now.backendVersion, observation: w["observe.process"] ?? null, prevention: w["prevent.exec"] ?? null, scope: w["scope.workload"] ?? null, hostKind: now.hostKind } });
  }

  // The admission fence (0.8.2): the capacity row FOR SHARE, which the admission pass holds FOR UPDATE for its whole
  // transaction. Taken first by a transaction that makes a review ready (RunRequests.fence), so a pass and that change
  // never interleave: the pass sees it wholly, or not at all.
  async admissionFence(): Promise<void> {
    await this.db.query("SELECT 1 FROM workforce.capacity WHERE account_id = $1 FOR SHARE", [SYSTEM_ACCOUNT]);
  }

  async capacity(lock = false): Promise<InfrastructureCapacity> {
    const row = await this.db.one(`SELECT * FROM workforce.capacity WHERE account_id = $1${lock ? " FOR UPDATE" : ""}`, [SYSTEM_ACCOUNT]);
    if (row === null) {
      await this.refreshCapacity();
      return this.capacity(lock);
    }
    return { source: String(row.source) as InfrastructureCapacity["source"], total: row.total as Amounts3, headroom: row.headroom as Amounts3, usable: row.usable as Amounts3, storage: row.storage as InfrastructureCapacity["storage"], checkedAt: row.checked_at === null ? null : String(row.checked_at) };
  }

  // The account's budget, made from the capacity the first time it is asked for (inside the caller's transaction).
  async budget(orbitId: string, lock = false): Promise<AccountResourceBudget> {
    const row = await this.db.one(`SELECT * FROM workforce.budgets WHERE account_id = $1${lock ? " FOR UPDATE" : ""}`, [orbitId]);
    if (row !== null) return budgetOf(row);
    const authorized = authorizationFrom(await this.capacity());
    await this.db.query(
      `INSERT INTO workforce.budgets (account_id, cpu_millis, memory_mib, storage_mib, max_concurrent, per_employee, authorized, updated_at) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8) ON CONFLICT (account_id) DO NOTHING`,
      [orbitId, authorized.cpuMillis, authorized.memoryMiB, authorized.storageMiB, authorized.maxConcurrent, jsonParam(authorized.perEmployee), jsonParam(authorized), new Date().toISOString()],
    );
    return this.budget(orbitId, lock);
  }

  // What the account's admitted attempts hold now: CPU and memory from the budget's counters (moved under its lock), and
  // scratch from the attempts' own reservations still held -- the one record of it (no second counter to drift).
  async reserved(orbitId: string): Promise<Reserved> {
    const row = await this.db.one(
      "SELECT b.reserved_cpu_millis, b.reserved_memory_mib, b.running, (SELECT COALESCE(SUM(scratch_mib), 0) FROM workforce.compute_reservations c WHERE c.account_id = b.account_id AND c.released_at IS NULL) AS scratch FROM workforce.budgets b WHERE b.account_id = $1",
      [orbitId],
    );
    return row === null ? { cpuMillis: 0, memoryMiB: 0, scratchMiB: 0, running: 0 } : { cpuMillis: Number(row.reserved_cpu_millis), memoryMiB: Number(row.reserved_memory_mib), scratchMiB: Number(row.scratch), running: Number(row.running) };
  }

  // What the account's running attempts were last MEASURED using (their containers' cgroups, sampled at each heartbeat):
  // never a reservation. Null fields: nothing running, or nothing sampled lately.
  async observed(orbitId: string): Promise<ResourceSummary["observed"]> {
    const rows = await this.db.query("SELECT usage FROM workforce.runs WHERE account_id = $1 AND state IN ('starting', 'running') AND usage IS NOT NULL", [orbitId]);
    const fresh = rows.map((r) => r.usage as UsageView).filter((u) => u.sampledAt !== null && Date.now() - Date.parse(u.sampledAt) < OBSERVED_FRESH_MS);
    const sum = (k: "cpuSeconds" | "memoryCurrentMiB" | "memoryPeakMiB"): number | null => (fresh.some((u) => u[k] !== null) ? fresh.reduce((n, u) => n + (u[k] ?? 0), 0) : null);
    const sampledAt = fresh.reduce<string | null>((latest, u) => (u.sampledAt !== null && (latest === null || u.sampledAt > latest) ? u.sampledAt : latest), null);
    return { runs: fresh.length, memoryCurrentMiB: sum("memoryCurrentMiB"), memoryPeakMiB: sum("memoryPeakMiB"), cpuSeconds: sum("cpuSeconds"), sampledAt };
  }

  // The owner lowers (or restores up to the authorization) the account's budget. A budget below what running attempts
  // hold kills nothing: new admissions wait until they fit.
  async updateBudget(orbitId: string, req: UpdateBudgetRequest, expectedVersion: number): Promise<{ before: AccountResourceBudget; after: AccountResourceBudget }> {
    const before = await this.budget(orbitId, true);
    if (before.version !== expectedVersion) throw stale("The account's budget changed since it was read: read it again.");
    const a = before.authorized;
    const next = {
      cpuMillis: req.cpuMillis ?? before.cpuMillis,
      memoryMiB: req.memoryMiB ?? before.memoryMiB,
      storageMiB: req.storageMiB ?? before.storageMiB,
      maxConcurrent: req.maxConcurrent ?? before.maxConcurrent,
      perEmployee: { ...before.perEmployee, ...(req.perEmployee ?? {}) } as PerEmployeeCeiling,
    };
    const above: string[] = [];
    if (next.cpuMillis > a.cpuMillis) above.push(`CPU (authorized ${a.cpuMillis / 1000} vCPU)`);
    if (next.memoryMiB > a.memoryMiB) above.push(`memory (authorized ${a.memoryMiB} MiB)`);
    if (next.storageMiB > a.storageMiB) above.push(`storage (authorized ${a.storageMiB} MiB)`);
    if (next.maxConcurrent > a.maxConcurrent) above.push(`concurrent attempts (authorized ${a.maxConcurrent})`);
    for (const k of Object.keys(next.perEmployee) as (keyof PerEmployeeCeiling)[]) if (next.perEmployee[k] > a.perEmployee[k]) above.push(`per-employee ${k} (authorized ${a.perEmployee[k]})`);
    if (above.length > 0) throw refused("above_authorization", `The budget cannot be raised above what the operator authorized: ${above.join(", ")}.`, { above });
    const row = await this.db.one(
      "UPDATE workforce.budgets SET cpu_millis = $2, memory_mib = $3, storage_mib = $4, max_concurrent = $5, per_employee = $6::jsonb, updated_at = $7, version = version + 1 WHERE account_id = $1 RETURNING *",
      [orbitId, next.cpuMillis, next.memoryMiB, next.storageMiB, next.maxConcurrent, jsonParam(next.perEmployee), new Date().toISOString()],
    );
    return { before, after: budgetOf(row as Row) };
  }

  // A new authorization -- the operator's (`governance.js budget set`) or the capacity's (followCapacity) -- and the
  // budget under it (followAuthorization). Inside the caller's transaction: the row is locked.
  async reauthorize(orbitId: string, next: BudgetAuthorization): Promise<{ before: AccountResourceBudget; after: AccountResourceBudget }> {
    const before = await this.budget(orbitId, true);
    const v = followAuthorization(before, next);
    const row = await this.db.one(
      "UPDATE workforce.budgets SET authorized = $2::jsonb, cpu_millis = $3, memory_mib = $4, storage_mib = $5, max_concurrent = $6, per_employee = $7::jsonb, updated_at = $8, version = version + 1 WHERE account_id = $1 RETURNING *",
      [orbitId, jsonParam(next), v.cpuMillis, v.memoryMiB, v.storageMiB, v.maxConcurrent, jsonParam(v.perEmployee), new Date().toISOString()],
    );
    return { before, after: budgetOf(row as Row) };
  }

  // A hire (or an edit of an employee's resources): refused above a per-employee ceiling, when its attempts on its runtime
  // could never start here (admission's rule), and -- for the persistent areas it commits -- above the account's storage
  // budget. `already` is what this employee committed before (an edit).
  async checkProfile(orbitId: string, profile: ResourceProfile, runtime: string, already: { deskMiB: number; cacheMiB: number } = { deskMiB: 0, cacheMiB: 0 }): Promise<void> {
    const b = await this.budget(orbitId, true);
    const problems = ceilingProblems(profile, b.perEmployee);
    if (problems.length > 0) throw unprocessable("resource_limit_exceeded", `This employee's resources are above the account's per-employee limits: ${problems.join("; ")}.`, { problems });
    await this.mustStart(orbitId, profile, runtime, b);
    const committed = await this.committedStorage(orbitId);
    const extra = profile.deskStorageMiB + profile.cacheStorageMiB - already.deskMiB - already.cacheMiB;
    if (extra > 0 && committed + extra > b.storageMiB) {
      throw unprocessable("storage_budget_exceeded", `The account's storage budget is ${b.storageMiB} MiB, ${committed} MiB of it is committed; this needs ${extra} MiB more. Lower the desk or cache, or archive an employee.`, { budgetMiB: b.storageMiB, committedMiB: committed, neededMiB: extra });
    }
  }

  // How many hires of this profile, on this runtime, the account can take now: none above a per-employee limit or whose
  // attempts could never start here (and why: `never` says which); else as many as the storage budget's room holds, each
  // committing its desk and cache. What a batch of hires is bounded by.
  async hiresThatFit(orbitId: string, profile: ResourceProfile, runtime: string): Promise<{ fit: number; why: string | null; never?: true }> {
    const b = await this.budget(orbitId, false);
    const problems = ceilingProblems(profile, b.perEmployee);
    if (problems.length > 0) return { fit: 0, why: `the resources are above the account's per-employee limits: ${problems.join("; ")}` };
    const never = await this.neverStarts(orbitId, profile, runtime, b);
    if (never !== null) return { fit: 0, why: `a hire's attempts could never start here: ${never.reason.replace(/\.$/, "")}`, never: true };
    const committed = await this.committedStorage(orbitId);
    const each = profile.deskStorageMiB + profile.cacheStorageMiB;
    const fit = each <= 0 ? Number.MAX_SAFE_INTEGER : Math.max(0, Math.floor((b.storageMiB - committed) / each));
    return { fit, why: fit > 0 ? null : `the account's storage budget is ${b.storageMiB} MiB, ${committed} MiB of it committed; one hire needs ${each} MiB` };
  }

  // Joint storage accounting (ADR 0065 §8): committed desk, caches, team rooms, scratch, plus measured repositories,
  // logs, research, and artifacts (never double counting rows that also appear in storage_usage).
  async committedStorage(orbitId: string): Promise<number> {
    const row = await this.db.one(
      `SELECT COALESCE((SELECT SUM(committed_mib) FROM workforce.storage_usage WHERE account_id = $1), 0)
            + COALESCE((SELECT SUM(used_mib) FROM workforce.storage_usage WHERE account_id = $1 AND category IN ('logs', 'repositories')), 0)
            + GREATEST(
                COALESCE((SELECT SUM(used_mib) FROM workforce.storage_usage WHERE account_id = $1 AND category = 'artifacts'), 0),
                CEIL(COALESCE((SELECT SUM(size) FROM workforce.blobs WHERE account_id = $1), 0)::numeric / 1048576.0)
              )
            + GREATEST(
                COALESCE((SELECT SUM(used_mib) FROM workforce.storage_usage WHERE account_id = $1 AND category = 'research'), 0),
                CEIL(COALESCE((SELECT SUM(byte_size) FROM research.research_source_revisions WHERE account_id = $1), 0)::numeric / 1048576.0)
              ) AS n`,
      [orbitId],
    );
    return Number(row?.n ?? 0);
  }

  async commit(orbitId: string, category: StorageCategory, ownerRef: string, committedMiB: number): Promise<void> {
    await this.db.query(
      `INSERT INTO workforce.storage_usage (account_id, category, owner_ref, committed_mib) VALUES ($1, $2, $3, $4)
       ON CONFLICT (account_id, category, owner_ref) DO UPDATE SET committed_mib = excluded.committed_mib`,
      [orbitId, category, ownerRef, committedMiB],
    );
  }

  async measured(orbitId: string, category: StorageCategory, ownerRef: string, usedMiB: number | null, level: string | null, evidence: string | null): Promise<void> {
    await this.db.query(
      `INSERT INTO workforce.storage_usage (account_id, category, owner_ref, committed_mib, used_mib, level, evidence, measured_at) VALUES ($1, $2, $3, 0, $4, $5, $6, $7)
       ON CONFLICT (account_id, category, owner_ref) DO UPDATE SET used_mib = excluded.used_mib, level = excluded.level, evidence = excluded.evidence, measured_at = excluded.measured_at`,
      [orbitId, category, ownerRef, usedMiB, level, evidence, new Date().toISOString()],
    );
  }

  // What an employee's desk and cache hold now, as the provider measures them, kept beside what they commit (Governance
  // → Employee desks shows it): after a publish or a provisioning, when the desk is opened, after a clean-up. Rounded up
  // to a MiB. A measurement that fails is logged, never its caller's failure.
  async measureEmployee(ids: SandboxIds): Promise<void> {
    if (this.provider === null) return;
    try {
      for (const a of await this.provider.measure(ids)) {
        if (a.area !== "desk" && a.area !== "cache") continue;
        await this.measured(ids.orbitId, a.area, ids.employeeId, a.usedMiB === null ? null : Math.ceil(a.usedMiB), a.level, a.evidence);
      }
    } catch (err) {
      this.logger.warn(`Measuring the sandbox of employee ${ids.employeeId} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async summary(orbitId: string): Promise<ResourceSummary> {
    const capacity = await this.capacity();
    const budget = await this.budget(orbitId);
    const reserved = await this.reserved(orbitId);
    const rows = await this.db.query("SELECT category, SUM(committed_mib) AS c, SUM(COALESCE(used_mib, 0)) AS u, MAX(measured_at) AS m FROM workforce.storage_usage WHERE account_id = $1 GROUP BY category", [orbitId]);
    const artifacts = Number((await this.db.one("SELECT COALESCE(SUM(size), 0) AS n FROM workforce.blobs WHERE account_id = $1", [orbitId]))?.n ?? 0);
    const research = Number((await this.db.one("SELECT COALESCE(SUM(byte_size), 0) AS n FROM research.research_source_revisions WHERE account_id = $1", [orbitId]))?.n ?? 0);
    const byCategory = Object.fromEntries(STORAGE_CATEGORIES.map((c) => [c, { committedMiB: 0, usedMiB: 0 }])) as ResourceSummary["storage"]["byCategory"];
    let measuredAt: string | null = null;
    for (const r of rows) {
      const c = String(r.category) as StorageCategory;
      byCategory[c] = { committedMiB: Number(r.c), usedMiB: Number(r.u) };
      if (r.m !== null && (measuredAt === null || String(r.m) > measuredAt)) measuredAt = String(r.m);
    }
    byCategory.artifacts = { committedMiB: 0, usedMiB: Math.ceil(artifacts / MiB) };
    byCategory.research = { committedMiB: 0, usedMiB: Math.ceil(research / MiB) };
    const counts = await this.db.one(
      "SELECT count(*) FILTER (WHERE state IN ('starting', 'running')) AS running, count(*) FILTER (WHERE state IN ('requested', 'waiting_for_resources')) AS waiting, count(*) FILTER (WHERE state = 'unschedulable') AS unschedulable FROM workforce.runs WHERE account_id = $1",
      [orbitId],
    );
    const talks = await this.db.one(
      "SELECT count(*) FILTER (WHERE state IN ('starting', 'running')) AS running, count(*) FILTER (WHERE state IN ('requested', 'waiting')) AS waiting FROM workforce.conversation_runs WHERE account_id = $1 AND state IN ('requested', 'waiting', 'starting', 'running')",
      [orbitId],
    );
    const committedMiB = Object.values(byCategory).reduce((n, c) => n + c.committedMiB, 0);
    const usedMiB = Object.values(byCategory).reduce((n, c) => n + c.usedMiB, 0);
    return {
      capacity,
      budget,
      reserved: { cpuMillis: reserved.cpuMillis, memoryMiB: reserved.memoryMiB, scratchMiB: reserved.scratchMiB },
      available: { cpuMillis: Math.max(0, budget.cpuMillis - reserved.cpuMillis), memoryMiB: Math.max(0, budget.memoryMiB - reserved.memoryMiB) },
      storage: { budgetMiB: budget.storageMiB, committedMiB, usedMiB, byCategory, measuredAt },
      running: Number(counts?.running ?? 0),
      waiting: Number(counts?.waiting ?? 0),
      unschedulable: Number(counts?.unschedulable ?? 0),
      conversations: { running: Number(talks?.running ?? 0), waiting: Number(talks?.waiting ?? 0) },
      modelPlane: RUNTIME_KINDS.map((runtime) => ({ runtime, ...this.modelPlane(runtime) })),
      observed: await this.observed(orbitId),
      asOf: new Date().toISOString(),
    };
  }

  private async probe(): Promise<HostCapabilities | null> {
    if (this.provider === null) return null;
    try {
      return await this.provider.probe();
    } catch (err) {
      this.logger.warn(`the sandbox provider could not be probed: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  private detected(probe: HostCapabilities | null): Amounts3 {
    const cpu = probe?.host.cpuMillis ?? cpus().length * 1000;
    const memory = probe?.host.memoryMiB ?? Math.floor(totalmem() / MiB);
    return { cpuMillis: cpu, memoryMiB: memory, storageMiB: probe?.host.storageMiB ?? this.freeStorage() };
  }

  private freeStorage(): number {
    try {
      const s = statfsSync(this.config.data.root);
      return Math.floor((Number(s.bavail) * Number(s.bsize)) / MiB);
    } catch {
      return 0;
    }
  }
}
