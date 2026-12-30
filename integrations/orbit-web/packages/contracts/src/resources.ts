// RESOURCES (Orbit Web 0.8.0, ADR 0061): what an employee may use when it works, and what the account and the machine
// can give. A hierarchy, each level never above the one before it:
//
//   infrastructure capacity  what this host can give employee containers (detected or configured), minus what Orbit
//                            itself, PostgreSQL, the proxy, the allocator and the OS keep (headroom)
//   account budget           the most an account's employees may use at once (CPU, memory, concurrency) and keep
//                            (storage); its AUTHORIZED ceiling is the operator's
//   employee profile         the limits of ONE employee's attempt (a versioned revision, pinned at admission)
//   attempt                  two containers -- the model plane (the CLI) and the tool plane (the sandbox) -- whose
//                            limits are applied by the container runtime and read back as evidence
//
// An idle employee holds NO CPU or memory: compute is reserved when an attempt is admitted and released once its
// containers are verified gone. Persistent storage (desk, cache) is COMMITTED at hire.
import type { Checked } from "./validate.js";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const unknownFields = (body: Record<string, unknown>, allowed: readonly string[]): string[] =>
  Object.keys(body).filter((k) => !allowed.includes(k)).map((k) => `${k} is not a field of this request`);
const checked = <T>(errors: string[], value: () => T): Checked<T> => (errors.length > 0 ? { ok: false, errors } : { ok: true, value: value() });
const NOT_OBJECT: Checked<never> = { ok: false, errors: ["the body must be a JSON object"] };

// What enforces a limit: the kernel refuses past it (HARD), Orbit measures and acts (SOFT -- never shown as isolation),
// or nothing does (UNSUPPORTED).
export const ENFORCEMENT_LEVELS = ["HARD_ENFORCED", "SOFT_MONITORED", "UNSUPPORTED"] as const;
export type EnforcementLevel = (typeof ENFORCEMENT_LEVELS)[number];

// (0.8.2) repositories: an employee's managed repositories, kept across its missions (its own quota).
export const STORAGE_AREAS = ["desk", "cache", "scratch", "team", "tmp", "repositories"] as const;
export type StorageArea = (typeof STORAGE_AREAS)[number];

export const STORAGE_MECHANISMS = ["xfs-project", "xfs-loop-pool", "btrfs-qgroup", "loop-per-volume", "measured", "none"] as const;
export type StorageMechanism = (typeof STORAGE_MECHANISMS)[number];

export const RESOURCE_ALLOCATION_STRATEGIES = ["FIXED", "MAX_AUTHORIZED"] as const;
export type ResourceAllocationStrategy = (typeof RESOURCE_ALLOCATION_STRATEGIES)[number];

export interface ResourceProfile {
  presetId: string | null;
  // Allocation strategy: FIXED (default) uses cpuMillis/memoryMiB directly; MAX_AUTHORIZED computes the maximum
  // authorized tool-plane target per admission pass without shrinking opportunistically or clamping impossible ceilings.
  strategy?: ResourceAllocationStrategy;
  // Millicores (1000 = one vCPU).
  cpuMillis: number;
  memoryMiB: number;
  // The employee's persistent desk (and toolbox), committed at hire.
  deskStorageMiB: number;
  // One attempt's disk-backed scratch (`/work`, `/output`), reserved at admission.
  scratchStorageMiB: number;
  // An optional dependency cache (pip, npm ...), evictable; 0 for none.
  cacheStorageMiB: number;
  pidsLimit: number;
  timeoutMinutes: number;
}

export interface ResourcePreset {
  id: string;
  name: string;
  description: string;
  profile: ResourceProfile;
}

const GiB = 1024;

// Suggestions that fill the form: not tied to a role, every employee may use custom values.
export const DEFAULT_PRESETS: readonly ResourcePreset[] = [
  // The default of every hire (and of an assistant): 500 MB of the account's storage held per employee -- 400 MB of desk
  // and 100 MB of cache -- and 500 MB of scratch per attempt, enough for writing and light analysis.
  { id: "lightweight", name: "Lightweight", description: "Writing, light analysis, small scripts: 500 MB of storage.", profile: { presetId: "lightweight", cpuMillis: 1000, memoryMiB: 2 * GiB, deskStorageMiB: 400, scratchStorageMiB: 500, cacheStorageMiB: 100, pidsLimit: 256, timeoutMinutes: 60 } },
  { id: "research", name: "Research", description: "Reading sources, downloading documents, data notebooks.", profile: { presetId: "research", cpuMillis: 1000, memoryMiB: 2 * GiB, deskStorageMiB: 10 * GiB, scratchStorageMiB: 5 * GiB, cacheStorageMiB: 2 * GiB, pidsLimit: 256, timeoutMinutes: 120 } },
  { id: "developer", name: "Developer", description: "Code, dependencies, unit tests.", profile: { presetId: "developer", cpuMillis: 2000, memoryMiB: 4 * GiB, deskStorageMiB: 20 * GiB, scratchStorageMiB: 10 * GiB, cacheStorageMiB: 5 * GiB, pidsLimit: 1024, timeoutMinutes: 240 } },
  { id: "build-test", name: "Build / Test", description: "Builds and test suites that use several cores.", profile: { presetId: "build-test", cpuMillis: 4000, memoryMiB: 8 * GiB, deskStorageMiB: 30 * GiB, scratchStorageMiB: 20 * GiB, cacheStorageMiB: 10 * GiB, pidsLimit: 2048, timeoutMinutes: 480 } },
];

// The most one attempt may use of a computer, whatever its employee's profile allows: what a person sets for work a rule of
// theirs starts (0.9.0). The smaller of the two holds.
export type RunCeiling = Pick<ResourceProfile, "cpuMillis" | "memoryMiB" | "timeoutMinutes">;

export const RESOURCE_BOUNDS = {
  cpuMillis: { min: 250, max: 64_000 },
  memoryMiB: { min: 512, max: 256 * GiB },
  deskStorageMiB: { min: 256, max: 2048 * GiB },
  scratchStorageMiB: { min: 256, max: 1024 * GiB },
  cacheStorageMiB: { min: 0, max: 512 * GiB },
  pidsLimit: { min: 64, max: 32_768 },
  timeoutMinutes: { min: 5, max: 7 * 24 * 60 },
} as const;

export interface Amounts {
  cpuMillis: number;
  memoryMiB: number;
}

// What the host can give employee containers.
export interface InfrastructureCapacity {
  // `detected`: read from the container runtime (CPUs, memory) and the workforce volume's free space; `configured`: the
  // operator's ORBIT_WEB_CAPACITY_* values.
  source: "detected" | "configured" | "unknown";
  total: Amounts & { storageMiB: number };
  // Kept for Orbit itself, PostgreSQL, the proxy, the allocator and the OS.
  headroom: Amounts & { storageMiB: number };
  usable: Amounts & { storageMiB: number };
  storage: StorageCapability;
  checkedAt: string | null;
}

export interface StorageCapability {
  mechanism: StorageMechanism;
  // Per sandbox area: the kernel refuses a write past the quota (HARD), or Orbit measures it (SOFT), or nothing.
  perArea: EnforcementLevel;
  // Whether exhausting the workforce areas could fill the host's own disk.
  hostProtection: EnforcementLevel;
  evidence: string;
  probedAt: string | null;
}

export interface PerEmployeeCeiling {
  cpuMillis: number;
  memoryMiB: number;
  deskStorageMiB: number;
  scratchStorageMiB: number;
  cacheStorageMiB: number;
}

// Where an account's authorization comes from: the host's usable capacity -- which it follows when the host is read
// again at a start (a resized host, another pool, ORBIT_WEB_CAPACITY_* changed) -- or the operator's own numbers
// (`governance.js budget set`), which it keeps until the operator says otherwise. Absent: the capacity (as first made).
export type AuthorizationSource = "capacity" | "operator";

export interface BudgetAuthorization {
  cpuMillis: number;
  memoryMiB: number;
  storageMiB: number;
  maxConcurrent: number;
  perEmployee: PerEmployeeCeiling;
  source?: AuthorizationSource;
}

export interface AccountResourceBudget {
  cpuMillis: number;
  memoryMiB: number;
  storageMiB: number;
  maxConcurrent: number;
  perEmployee: PerEmployeeCeiling;
  // The operator's authorization: the owner may lower the budget, never raise it above this.
  authorized: BudgetAuthorization;
  version: number;
  updatedAt: string;
}

export const STORAGE_CATEGORIES = ["desk", "cache", "team", "scratch", "artifacts", "research", "logs", "repositories"] as const;
export type StorageCategory = (typeof STORAGE_CATEGORIES)[number];

export interface StorageAccount {
  budgetMiB: number;
  // Quotas promised (desks, caches, team rooms) + scratch held by admitted attempts.
  committedMiB: number;
  // Measured (artifacts, research snapshots, logs; and the real use of the quota'd areas).
  usedMiB: number;
  byCategory: Record<StorageCategory, { committedMiB: number; usedMiB: number }>;
  measuredAt: string | null;
}

export interface ResourceSummary {
  capacity: InfrastructureCapacity;
  budget: AccountResourceBudget;
  reserved: Amounts & { scratchMiB: number };
  available: Amounts;
  storage: StorageAccount;
  // Attempts of the account.
  running: number;
  waiting: number;
  unschedulable: number;
  // Answers in CEO Chat of the account (0.8.2): starting or running, and waiting to be admitted. They hold the account's
  // concurrency like attempts do: `running + conversations.running` runs at once.
  conversations?: { running: number; waiting: number };
  // The model-plane overhead each runtime's attempt reserves beside the employee's own limits.
  modelPlane: { runtime: string; cpuMillis: number; memoryMiB: number }[];
  // What the running attempts were last MEASURED using -- never what they reserved. Null: nothing sampled lately.
  observed: { runs: number; memoryCurrentMiB: number | null; memoryPeakMiB: number | null; cpuSeconds: number | null; sampledAt: string | null };
  asOf: string;
}

export interface UpdateBudgetRequest {
  cpuMillis?: number;
  memoryMiB?: number;
  storageMiB?: number;
  maxConcurrent?: number;
  perEmployee?: Partial<PerEmployeeCeiling>;
}

// One attempt's resources, three records never merged: what the profile asked, what the container runtime was given (read
// back), and what the container itself shows (its cgroup files and behaviour tests).
export interface ResourceEvidence {
  requested: ResourceProfile & { modelPlane: Amounts };
  applied: { cpuMillis: number | null; memoryMiB: number | null; pidsLimit: number | null; readBackAt: string } | null;
  observed: { cpuQuota: string | null; memoryLimit: string | null; pidsMax: string | null; storage: { area: StorageArea; level: EnforcementLevel; evidence: string }[]; at: string } | null;
}

export interface UsageView {
  cpuSeconds: number | null;
  memoryCurrentMiB: number | null;
  memoryPeakMiB: number | null;
  oomKilled: boolean;
  pidsPeak: number | null;
  diskUsedMiB: number | null;
  networkBytesIn: number | null;
  networkBytesOut: number | null;
  sampledAt: string | null;
}

// DELETING: an archived employee's desk being removed (tried again until the allocator reads it back gone); DELETED: gone.
export const SANDBOX_STATES = ["PROVISIONING", "READY", "FAILED", "ARCHIVED", "DELETING", "DELETED"] as const;
export type SandboxState = (typeof SANDBOX_STATES)[number];

export interface SandboxAreaView {
  area: StorageArea;
  quotaMiB: number;
  usedMiB: number | null;
  level: EnforcementLevel;
  evidence: string;
}

export interface SandboxView {
  id: string;
  state: SandboxState;
  reason: string | null;
  provider: "container" | "process";
  areas: SandboxAreaView[];
  resourceRevision: number;
  resources: ResourceProfile;
  version: number;
}

export interface ResourceRevisionView {
  revision: number;
  profile: ResourceProfile;
  note: string;
  createdBy: string;
  createdAt: string;
}

const int = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);

// What holds the account's concurrency now, and what waits for it: its attempts and its CEO Chat answers alike, as
// admission charges them (0.8.2). Every page that says "N of M at once" says this.
export function concurrencyOf(s: Pick<ResourceSummary, "running" | "waiting" | "conversations">): { running: number; waiting: number } {
  return { running: s.running + (s.conversations?.running ?? 0), waiting: s.waiting + (s.conversations?.waiting ?? 0) };
}

export function checkResourceProfile(v: unknown): Checked<ResourceProfile> {
  if (!isRecord(v)) return { ok: false, errors: ["resources must be an object"] };
  const keys = Object.keys(RESOURCE_BOUNDS) as (keyof typeof RESOURCE_BOUNDS)[];
  const errors = unknownFields(v, ["presetId", "strategy", ...keys]).map((e) => `resources.${e}`);
  if (v.presetId !== undefined && v.presetId !== null && (typeof v.presetId !== "string" || !/^[a-z0-9-]{1,40}$/.test(v.presetId))) errors.push("resources.presetId must be a preset's id or null");
  if (v.strategy !== undefined && (typeof v.strategy !== "string" || !(RESOURCE_ALLOCATION_STRATEGIES as readonly string[]).includes(v.strategy))) {
    errors.push(`resources.strategy must be one of ${RESOURCE_ALLOCATION_STRATEGIES.join(", ")}`);
  }
  for (const k of keys) {
    const b = RESOURCE_BOUNDS[k];
    if (!int(v[k]) || (v[k] as number) < b.min || (v[k] as number) > b.max) errors.push(`resources.${k} must be a whole number from ${b.min} to ${b.max}`);
  }
  return checked(errors, () => ({
    presetId: (v.presetId as string | null | undefined) ?? null,
    ...(v.strategy !== undefined ? { strategy: v.strategy as ResourceAllocationStrategy } : {}),
    cpuMillis: v.cpuMillis as number,
    memoryMiB: v.memoryMiB as number,
    deskStorageMiB: v.deskStorageMiB as number,
    scratchStorageMiB: v.scratchStorageMiB as number,
    cacheStorageMiB: v.cacheStorageMiB as number,
    pidsLimit: v.pidsLimit as number,
    timeoutMinutes: v.timeoutMinutes as number,
  }));
}

// The problems of a profile against an account's per-employee ceiling (empty: within it).
export function ceilingProblems(p: ResourceProfile, c: PerEmployeeCeiling): string[] {
  const out: string[] = [];
  if (p.cpuMillis > c.cpuMillis) out.push(`CPU ${p.cpuMillis / 1000} vCPU is above the per-employee limit of ${c.cpuMillis / 1000} vCPU`);
  if (p.memoryMiB > c.memoryMiB) out.push(`memory ${p.memoryMiB} MiB is above the per-employee limit of ${c.memoryMiB} MiB`);
  if (p.deskStorageMiB > c.deskStorageMiB) out.push(`desk storage ${p.deskStorageMiB} MiB is above the per-employee limit of ${c.deskStorageMiB} MiB`);
  if (p.scratchStorageMiB > c.scratchStorageMiB) out.push(`scratch storage ${p.scratchStorageMiB} MiB is above the per-employee limit of ${c.scratchStorageMiB} MiB`);
  if (p.cacheStorageMiB > c.cacheStorageMiB) out.push(`cache ${p.cacheStorageMiB} MiB is above the per-employee limit of ${c.cacheStorageMiB} MiB`);
  return out;
}

export interface FactoryResourceFitInput {
  perEmployee: PerEmployeeCeiling;
  storageBudgetMiB: number;
  committedStorageMiB: number;
  /** Persistent desk + cache already committed by this employee when editing (0 at initial setup). */
  alreadyCommittedMiB?: number;
  /** Optional compute room after subtracting model-plane overhead. */
  cpuRoomMillis?: number;
  memoryRoomMiB?: number;
}

export interface FactoryResourceFitResult {
  profile: ResourceProfile;
  /** True when the full standard Developer preset fits without storage reduction. */
  isFullDeveloper: boolean;
  /** True when the host only fits Lightweight or smaller storage. */
  isLightweightOrSmaller: boolean;
  /** True when the profile satisfies per-employee ceilings and joint committed + scratch storage room. */
  fits: boolean;
}

export interface PresetEligibility {
  fits: boolean;
  reason: string | null;
  profile: ResourceProfile;
}

const fmtMiB = (mib: number): string => (mib >= GiB ? `${(mib / GiB).toFixed(mib % GiB === 0 ? 0 : 1)} GiB` : `${mib} MiB`);

const snapStorageMiB = (value: number, min: number): number => {
  const clamped = Math.max(min, Math.floor(value));
  if (clamped >= 2 * GiB) return Math.max(min, Math.floor(clamped / GiB) * GiB);
  if (clamped >= 512) return Math.max(min, Math.floor(clamped / 256) * 256);
  return clamped;
};

// Checks whether a resource profile (with compute fitted to runtime room) fits this account's per-employee ceilings
// and remaining storage budget (including joint committed + scratch room so attempts can actually be admitted).
export function presetEligibility(base: ResourceProfile, input: FactoryResourceFitInput): PresetEligibility {
  const remaining = Math.max(0, input.storageBudgetMiB - Math.max(0, input.committedStorageMiB - (input.alreadyCommittedMiB ?? 0)));
  const cpuMax = Math.min(input.perEmployee.cpuMillis, input.cpuRoomMillis ?? input.perEmployee.cpuMillis);
  const memMax = Math.min(input.perEmployee.memoryMiB, input.memoryRoomMiB ?? input.perEmployee.memoryMiB);
  const profile: ResourceProfile = {
    ...base,
    cpuMillis: Math.max(RESOURCE_BOUNDS.cpuMillis.min, Math.min(base.cpuMillis, cpuMax)),
    memoryMiB: Math.max(RESOURCE_BOUNDS.memoryMiB.min, Math.min(base.memoryMiB, memMax)),
  };
  if (cpuMax < RESOURCE_BOUNDS.cpuMillis.min) {
    return { fits: false, reason: `Needs ≥ ${RESOURCE_BOUNDS.cpuMillis.min / 1000} vCPU compute room`, profile };
  }
  if (memMax < RESOURCE_BOUNDS.memoryMiB.min) {
    return { fits: false, reason: `Needs ≥ ${fmtMiB(RESOURCE_BOUNDS.memoryMiB.min)} RAM room`, profile };
  }
  if (profile.deskStorageMiB > input.perEmployee.deskStorageMiB) {
    return { fits: false, reason: `Needs ${fmtMiB(profile.deskStorageMiB)} desk (limit ${fmtMiB(input.perEmployee.deskStorageMiB)})`, profile };
  }
  if (profile.scratchStorageMiB > input.perEmployee.scratchStorageMiB) {
    return { fits: false, reason: `Needs ${fmtMiB(profile.scratchStorageMiB)} scratch (limit ${fmtMiB(input.perEmployee.scratchStorageMiB)})`, profile };
  }
  if (profile.cacheStorageMiB > input.perEmployee.cacheStorageMiB) {
    return { fits: false, reason: `Needs ${fmtMiB(profile.cacheStorageMiB)} cache (limit ${fmtMiB(input.perEmployee.cacheStorageMiB)})`, profile };
  }
  if (profile.scratchStorageMiB > input.storageBudgetMiB) {
    return { fits: false, reason: `Needs ${fmtMiB(profile.scratchStorageMiB)} scratch (budget ${fmtMiB(input.storageBudgetMiB)})`, profile };
  }
  const committedNeed = profile.deskStorageMiB + profile.cacheStorageMiB;
  if (committedNeed > remaining) {
    return { fits: false, reason: `Needs ${fmtMiB(committedNeed)} storage (${fmtMiB(remaining)} available)`, profile };
  }
  const jointNeed = committedNeed + profile.scratchStorageMiB;
  if (jointNeed > remaining) {
    return { fits: false, reason: `Needs ${fmtMiB(jointNeed)} total disk with scratch (${fmtMiB(remaining)} available)`, profile };
  }
  return { fits: true, reason: null, profile };
}

// Computes the best capacity-aware Software Factory default profile for the current host & account budget:
//   1. Full Developer preset when ceilings and remaining storage allow it (leaving room for scratch at runtime);
//   2. Host-fitted engineering profile (75% of remaining storage split ~35% desk / 45% scratch / 20% cache, snapped to
//      clean GiB/256 MiB boundaries) when the host sits between Lightweight and Developer (e.g. 20 GiB XFS pool);
//   3. Lightweight preset when the host is tight;
//   4. Minimum RESOURCE_BOUNDS (256 MiB desk + 256 MiB scratch) when ultra-tight — or `fits: false` when impossible.
export function fitFactoryResourceProfile(input: FactoryResourceFitInput): FactoryResourceFitResult {
  const dev = (DEFAULT_PRESETS.find((p) => p.id === "developer") ?? DEFAULT_PRESETS[0])!.profile;
  const light = (DEFAULT_PRESETS.find((p) => p.id === "lightweight") ?? DEFAULT_PRESETS[0])!.profile;

  const devCheck = presetEligibility(dev, input);
  if (devCheck.fits) {
    return { profile: { ...devCheck.profile, presetId: "developer" }, isFullDeveloper: true, isLightweightOrSmaller: false, fits: true };
  }

  const remaining = Math.max(0, input.storageBudgetMiB - Math.max(0, input.committedStorageMiB - (input.alreadyCommittedMiB ?? 0)));
  const pool = Math.min(dev.deskStorageMiB + dev.scratchStorageMiB + dev.cacheStorageMiB, Math.floor(remaining * 0.75));
  let scratch = snapStorageMiB(Math.min(dev.scratchStorageMiB, input.perEmployee.scratchStorageMiB, input.storageBudgetMiB, Math.floor(pool * 0.45)), RESOURCE_BOUNDS.scratchStorageMiB.min);
  let desk = snapStorageMiB(Math.min(dev.deskStorageMiB, input.perEmployee.deskStorageMiB, Math.floor(pool * 0.35)), RESOURCE_BOUNDS.deskStorageMiB.min);
  let cache = snapStorageMiB(Math.min(dev.cacheStorageMiB, input.perEmployee.cacheStorageMiB, Math.floor(pool * 0.2)), 0);

  // Enforce joint committed + scratch <= remaining by trimming cache -> desk -> scratch down to minimums.
  let over = desk + cache + scratch - remaining;
  if (over > 0 && cache > 0) {
    const cut = Math.min(cache, over);
    cache -= cut;
    over -= cut;
  }
  if (over > 0 && desk > RESOURCE_BOUNDS.deskStorageMiB.min) {
    const cut = Math.min(desk - RESOURCE_BOUNDS.deskStorageMiB.min, over);
    desk -= cut;
    over -= cut;
  }
  if (over > 0 && scratch > RESOURCE_BOUNDS.scratchStorageMiB.min) {
    const cut = Math.min(scratch - RESOURCE_BOUNDS.scratchStorageMiB.min, over);
    scratch -= cut;
  }

  const lightTotal = light.deskStorageMiB + light.scratchStorageMiB + light.cacheStorageMiB;
  if (desk + cache + scratch > lightTotal) {
    const fittedCandidate: ResourceProfile = {
      ...devCheck.profile,
      presetId: null,
      deskStorageMiB: desk,
      scratchStorageMiB: scratch,
      cacheStorageMiB: cache,
    };
    const fittedCheck = presetEligibility(fittedCandidate, input);
    if (fittedCheck.fits) {
      return { profile: fittedCheck.profile, isFullDeveloper: false, isLightweightOrSmaller: false, fits: true };
    }
  }

  const lightCheck = presetEligibility(light, input);
  if (lightCheck.fits) {
    return { profile: { ...lightCheck.profile, presetId: "lightweight" }, isFullDeveloper: false, isLightweightOrSmaller: true, fits: true };
  }

  const minimalCandidate: ResourceProfile = {
    ...lightCheck.profile,
    presetId: null,
    deskStorageMiB: RESOURCE_BOUNDS.deskStorageMiB.min,
    scratchStorageMiB: RESOURCE_BOUNDS.scratchStorageMiB.min,
    cacheStorageMiB: 0,
  };
  const minimalCheck = presetEligibility(minimalCandidate, input);
  return { profile: minimalCheck.profile, isFullDeveloper: false, isLightweightOrSmaller: true, fits: minimalCheck.fits };
}

export function checkUpdateBudget(body: unknown): Checked<UpdateBudgetRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["cpuMillis", "memoryMiB", "storageMiB", "maxConcurrent", "perEmployee"]);
  for (const k of ["cpuMillis", "memoryMiB", "storageMiB", "maxConcurrent"] as const) if (body[k] !== undefined && (!int(body[k]) || (body[k] as number) < (k === "maxConcurrent" ? 0 : 0))) errors.push(`${k} must be a whole number of at least 0`);
  if (body.perEmployee !== undefined) {
    if (!isRecord(body.perEmployee)) errors.push("perEmployee must be an object");
    else for (const [k, v] of Object.entries(body.perEmployee)) if (!["cpuMillis", "memoryMiB", "deskStorageMiB", "scratchStorageMiB", "cacheStorageMiB"].includes(k) || !int(v) || (v as number) < 0) errors.push(`perEmployee.${k} must be a known limit and a whole number`);
  }
  if (Object.keys(body).length === 0) errors.push("nothing to change");
  return checked(errors, () => body as UpdateBudgetRequest);
}
