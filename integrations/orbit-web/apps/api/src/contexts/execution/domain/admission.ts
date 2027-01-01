// RESOURCE ADMISSION, decided (pure): which waiting attempts may start now, which wait, and which can NEVER start as
// things are configured. An attempt's demand is its employee's tool-plane limits (the resource revision current at the
// pass) plus its runtime's model-plane overhead, and its assignment's scratch if not committed yet.
//
//   unschedulable  above the account's budget (CPU, memory, a concurrency of 0, scratch above the storage budget) or
//                  above the host's usable capacity: nothing will free enough -- a person changes something.
//   wait           it could fit, but the account's budget, its concurrency, its storage or the host is in use now.
//   admit          it fits: its demand is added to what the account and the host hold.
//
// FAIRNESS, in one pass:
//   - across accounts: dominant-resource fairness -- the account whose largest share of its budget (CPU or memory) is the
//     smallest goes next, so a busy account never starves a quiet one;
//   - within an account: its SCHEDULING CLASS first (contracts/scheduling.ts: recovery, a critical incident, reviews, what
//     unblocks work, integration, work under way, new work, background), then aged priority (priority + waited /
//     agingMinutes), then the time it started waiting, then its id -- so a review never queues behind new work, whatever
//     path that work came by; and work nobody waited for that has waited for a day is new work like any other (0.9.1), so
//     an account that always has something new to do gets to it all the same;
//   - backfill with a guard: a smaller attempt may pass a larger one that does not fit, but once the larger has waited
//     `guardMinutes`, what is freed in its account (and on the host, when it is the host that is short) is held for it --
//     from attempts of its class and after, never from a more urgent one (a review is never held for older new work).
//
// REVIEWS HOLD THEIR CAPACITY (0.8.2): every review of an account that could start and is not running -- its run waiting,
// or not asked for yet because its lead is about to be woken -- holds back what it needs. NEW work and BACKGROUND work
// may use only what is left of the account's budget, its concurrency and (for that account's own new work) the host:
// else it waits, `reserved_for_reviews`, naming them. A review that cannot start (no capacity would ever fit it, a person
// must act first, its employee is busy with another run whose capacity it takes over) holds nothing, so nothing is held
// for what cannot come; and nothing a review waits for is ever held for it, so a reservation can never wait on itself.
//
// WHAT NOBODY GAVE (0.9.1) has a share of its own beside all this, and leaves the last room for a person (own-work.ts). Where it
// is short of room, what frees is held for what of it waited longest against its own kind only: it never holds back work that
// somebody gave.
//
// UNSCHEDULABLE IS ONE RULE (neverAdmitted), asked of a hire and of a change of resources or runtime too, so nothing is
// accepted that admission would then hold forever; and what Orbit chooses itself (a preset it offers, an assistant's
// resources) is FITTED to the room that rule leaves, never what a person typed. Admission never resizes an attempt.
import { HELD_FOR_REVIEWS, RESOURCE_BOUNDS, schedulingRank, type Amounts, type ResourceProfile, type RunCeiling, type SchedulingClass } from "@orbit-web/contracts";
import { neverOwn, ownRoom, takeOwn, type OwnHeld, type OwnRun, type OwnTerms, type OwnWait } from "./own-work.js";

export interface Demand {
  cpuMillis: number;
  memoryMiB: number;
  // Scratch this attempt would newly commit (0 when its assignment's workspace already holds it).
  scratchMiB: number;
}

export interface Candidate {
  runId: string;
  orbitId: string;
  priority: number;
  waitingSince: string;
  demand: Demand;
  // Whose run it is: one pass admits at most one run of an employee (an attempt and a conversation run take turns).
  employeeId?: string;
  // Why it runs, as a class (contracts/scheduling.ts): its account's queue is ordered by it first.
  schedulingClass: SchedulingClass;
  // Optional pre-admission impossibility (e.g. MAX_AUTHORIZED target fell below viable minimum): never clamped upward.
  impossible?: { code: string; reason: string } | null;
  // (0.9.1) The AI connection it runs on, and what it is as work nobody gave (null: somebody gave it).
  connectionId?: string | null;
  own?: OwnRun | null;
}

// A review of a lead's team that could start and is not running: the capacity it needs is held back from what is new in
// its account. `runId`: its run in this pass, if asked for (null: its lead is about to be woken for it).
export interface ReviewHold {
  orbitId: string;
  leadAssignmentId: string;
  runId: string | null;
  // Whose review it is (the lead's employee), as a person reads it.
  name: string;
  demand: Demand;
}

export interface AccountState {
  cpuMillis: number;
  memoryMiB: number;
  storageMiB: number;
  maxConcurrent: number;
  reservedCpu: number;
  reservedMemory: number;
  running: number;
  committedStorage: number;
}

export interface HostState {
  usableCpu: number;
  usableMemory: number;
  reservedCpu: number;
  reservedMemory: number;
  // (0.9.1) What own work of every account holds of it.
  own?: OwnHeld;
}

// (`minutes`: how long an attempt of own work may take at most, as its budgets have it.)
export type Verdict = { runId: string; orbitId: string; kind: "admit"; minutes?: number } | { runId: string; orbitId: string; kind: "wait" | "unschedulable"; reason: string; code: string };

export interface Policy {
  now: number;
  agingMinutes: number;
  guardMinutes: number;
}

const vcpu = (m: number): string => `${(m / 1000).toFixed(m % 1000 === 0 ? 0 : 2)} vCPU`;

export type AccountLimits = Pick<AccountState, "cpuMillis" | "memoryMiB" | "storageMiB" | "maxConcurrent">;
export type HostRoom = Pick<HostState, "usableCpu" | "usableMemory">;

// Whether an attempt of this demand could EVER start as the account and the host are configured: null when it could,
// else why not -- what nothing freed would change, so a person must.
export function neverAdmitted(d: Demand, a: AccountLimits, h: HostRoom): { reason: string; code: string } | null {
  if (a.maxConcurrent === 0) return { code: "no_concurrency", reason: "The account's budget allows no attempt to run at once (max concurrent is 0)." };
  if (d.cpuMillis > a.cpuMillis) return { code: "above_budget_cpu", reason: `Needs ${vcpu(d.cpuMillis)} (employee + model plane); the account's budget is ${vcpu(a.cpuMillis)}.` };
  if (d.memoryMiB > a.memoryMiB) return { code: "above_budget_memory", reason: `Needs ${d.memoryMiB} MiB of memory (employee + model plane); the account's budget is ${a.memoryMiB} MiB.` };
  if (d.scratchMiB > a.storageMiB) return { code: "above_budget_storage", reason: `Needs ${d.scratchMiB} MiB of scratch; the account's storage budget is ${a.storageMiB} MiB.` };
  if (d.cpuMillis > h.usableCpu) return { code: "above_capacity_cpu", reason: `Needs ${vcpu(d.cpuMillis)}; this host can give employees ${vcpu(h.usableCpu)} in all.` };
  if (d.memoryMiB > h.usableMemory) return { code: "above_capacity_memory", reason: `Needs ${d.memoryMiB} MiB of memory; this host can give employees ${h.usableMemory} MiB in all.` };
  return null;
}

// The most an employee's OWN limits may ask on a runtime for its attempts ever to start: the least of the account's
// budget and the host's usable capacity, less that runtime's model plane (0 when nothing is left).
export function roomFor(plane: Amounts, a: Pick<AccountLimits, "cpuMillis" | "memoryMiB">, h: HostRoom): Amounts {
  return { cpuMillis: Math.max(0, Math.min(a.cpuMillis, h.usableCpu) - plane.cpuMillis), memoryMiB: Math.max(0, Math.min(a.memoryMiB, h.usableMemory) - plane.memoryMiB) };
}

// What an attempt may have at most: its employee's own resources, and never more than its work allows (null: it says
// nothing of it).
export const within = (p: ResourceProfile, c: Partial<RunCeiling> | null): ResourceProfile =>
  c === null ? p : { ...p, cpuMillis: Math.min(p.cpuMillis, c.cpuMillis ?? p.cpuMillis), memoryMiB: Math.min(p.memoryMiB, c.memoryMiB ?? p.memoryMiB), timeoutMinutes: Math.min(p.timeoutMinutes, c.timeoutMinutes ?? p.timeoutMinutes) };

// A profile Orbit chose, fitted to a room: its CPU and memory lowered to it, never raised, never below the least an
// employee may ask; its storage, processes and time as they were. What still cannot start is refused, not fitted further.
export function fitted(p: ResourceProfile, room: Amounts): ResourceProfile {
  const lowered = (asked: number, most: number, least: number): number => Math.max(least, Math.min(asked, most));
  return { ...p, cpuMillis: lowered(p.cpuMillis, room.cpuMillis, RESOURCE_BOUNDS.cpuMillis.min), memoryMiB: lowered(p.memoryMiB, room.memoryMiB, RESOURCE_BOUNDS.memoryMiB.min) };
}

// Optional cap on either the tool container alone (`tool`) or the combined attempt (`total`, normalized by subtracting
// the model plane once before taking component-wise minima).
export interface CeilingSpec {
  cpuMillis: number | null;
  memoryMiB: number | null;
  scope: "tool" | "total";
}

export interface MaxAuthorizedInput {
  modelPlane: Amounts;
  effectiveAccountBudget: Pick<AccountLimits, "cpuMillis" | "memoryMiB">;
  usableHost: HostRoom;
  profileBounds?: Amounts;
  employeeCeiling: Amounts;
  departmentCeiling?: CeilingSpec | null;
  workOrderCeiling?: CeilingSpec | null;
}

export type MaxAuthorizedResolution =
  | { ok: true; tool: Amounts; modelPlane: Amounts; total: Amounts }
  | { ok: false; code: "below_minimum_cpu" | "below_minimum_memory"; reason: string; tool: Amounts };

function normalizeCap(spec: CeilingSpec | null | undefined, plane: Amounts): { cpuMillis: number; memoryMiB: number } {
  if (spec === null || spec === undefined) return { cpuMillis: Number.POSITIVE_INFINITY, memoryMiB: Number.POSITIVE_INFINITY };
  const cpu =
    spec.cpuMillis === null
      ? Number.POSITIVE_INFINITY
      : spec.scope === "total"
        ? Math.max(0, spec.cpuMillis - plane.cpuMillis)
        : Math.max(0, spec.cpuMillis);
  const mem =
    spec.memoryMiB === null
      ? Number.POSITIVE_INFINITY
      : spec.scope === "total"
        ? Math.max(0, spec.memoryMiB - plane.memoryMiB)
        : Math.max(0, spec.memoryMiB);
  return { cpuMillis: cpu, memoryMiB: mem };
}

// MAXIMUM AUTHORIZED RESOURCES (ADR 0065 §8):
//   toolTarget = min(
//     roomFor(modelPlane, effectiveAccountBudget, usableHost),
//     profileBounds,
//     employeeCeiling,
//     applicableDepartmentCeiling,
//     workOrderCeiling
//   )
// Component-wise minima; model plane overhead is added ONCE to toolTarget to derive total attempt demand.
// Never clamps an impossible target upward into an admitted request.
export function resolveMaxAuthorized(input: MaxAuthorizedInput): MaxAuthorizedResolution {
  const room = roomFor(input.modelPlane, input.effectiveAccountBudget, input.usableHost);
  const bounds = input.profileBounds ?? { cpuMillis: RESOURCE_BOUNDS.cpuMillis.max, memoryMiB: RESOURCE_BOUNDS.memoryMiB.max };
  const dept = normalizeCap(input.departmentCeiling, input.modelPlane);
  const order = normalizeCap(input.workOrderCeiling, input.modelPlane);

  const toolCpu = Math.floor(Math.min(room.cpuMillis, bounds.cpuMillis, input.employeeCeiling.cpuMillis, dept.cpuMillis, order.cpuMillis));
  const toolMemory = Math.floor(Math.min(room.memoryMiB, bounds.memoryMiB, input.employeeCeiling.memoryMiB, dept.memoryMiB, order.memoryMiB));
  const tool: Amounts = { cpuMillis: Math.max(0, toolCpu), memoryMiB: Math.max(0, toolMemory) };

  if (tool.cpuMillis < RESOURCE_BOUNDS.cpuMillis.min) {
    return {
      ok: false,
      code: "below_minimum_cpu",
      reason: `MAX_AUTHORIZED tool CPU target (${vcpu(tool.cpuMillis)}) is below the viable minimum (${vcpu(RESOURCE_BOUNDS.cpuMillis.min)}) after subtracting model plane overhead (${vcpu(input.modelPlane.cpuMillis)}).`,
      tool,
    };
  }
  if (tool.memoryMiB < RESOURCE_BOUNDS.memoryMiB.min) {
    return {
      ok: false,
      code: "below_minimum_memory",
      reason: `MAX_AUTHORIZED tool memory target (${tool.memoryMiB} MiB) is below the viable minimum (${RESOURCE_BOUNDS.memoryMiB.min} MiB) after subtracting model plane overhead (${input.modelPlane.memoryMiB} MiB).`,
      tool,
    };
  }
  return {
    ok: true,
    tool,
    modelPlane: input.modelPlane,
    total: {
      cpuMillis: tool.cpuMillis + input.modelPlane.cpuMillis,
      memoryMiB: tool.memoryMiB + input.modelPlane.memoryMiB,
    },
  };
}

function short(c: Candidate, a: AccountState, h: HostState): { reason: string; code: string; host: boolean } | null {
  const d = c.demand;
  if (a.running >= a.maxConcurrent) return { code: "concurrency", host: false, reason: `The account already runs ${a.running} of its ${a.maxConcurrent} concurrent attempts.` };
  if (a.reservedCpu + d.cpuMillis > a.cpuMillis) return { code: "budget_cpu", host: false, reason: `The account's attempts hold ${vcpu(a.reservedCpu)} of ${vcpu(a.cpuMillis)}; this needs ${vcpu(d.cpuMillis)}.` };
  if (a.reservedMemory + d.memoryMiB > a.memoryMiB) return { code: "budget_memory", host: false, reason: `The account's attempts hold ${a.reservedMemory} of ${a.memoryMiB} MiB of memory; this needs ${d.memoryMiB} MiB.` };
  if (a.committedStorage + d.scratchMiB > a.storageMiB) return { code: "budget_storage", host: false, reason: `The account's storage is ${a.committedStorage} of ${a.storageMiB} MiB committed; this needs ${d.scratchMiB} MiB of scratch.` };
  if (h.reservedCpu + d.cpuMillis > h.usableCpu) return { code: "host_cpu", host: true, reason: `The host's employee CPU is in use (${vcpu(h.reservedCpu)} of ${vcpu(h.usableCpu)}).` };
  if (h.reservedMemory + d.memoryMiB > h.usableMemory) return { code: "host_memory", host: true, reason: `The host's employee memory is in use (${h.reservedMemory} of ${h.usableMemory} MiB).` };
  return null;
}

// What the guard holds in an account for an attempt that waited past it: only what that attempt is short of. Every
// attempt takes a slot, CPU and memory, so a hold on compute holds every attempt of its class and after; storage is
// taken only by an attempt that commits new scratch, so a hold on storage holds only those (never a review or re-run
// whose workspace is already committed and can free storage).
type Held = "compute" | "storage";
const heldOf = (code: string): Held => (code === "budget_storage" ? "storage" : "compute");
const HELD_REASON: Record<Held | "share", string> = {
  compute: "Capacity freed now is held for an attempt that has waited longer.",
  storage: "Storage freed now is held for an attempt that has waited longer.",
  share: "What is freed of what employees' own work may have is held for one that has waited longer.",
};

const share = (a: AccountState): number => Math.max(a.cpuMillis === 0 ? 1 : a.reservedCpu / a.cpuMillis, a.memoryMiB === 0 ? 1 : a.reservedMemory / a.memoryMiB);

export function agedPriority(c: Candidate, p: Policy): number {
  const waited = Math.max(0, p.now - Date.parse(c.waitingSince)) / 60_000;
  return c.priority + Math.floor(waited / Math.max(1, p.agingMinutes));
}

// The class of an attempt as the queue takes it now: whatever nobody waits for waits no longer than this behind new work.
export const WAITED_LONG_HOURS = 24;
export const classNow = (c: SchedulingClass, waitingSince: string, now: number): SchedulingClass => (c === "BACKGROUND" && now - Date.parse(waitingSince) >= WAITED_LONG_HOURS * 3_600_000 ? "NEW_WORK" : c);

// The order of an account's queue: class, then aged priority, then the time it started waiting, then its id.
export function queueOrder(p: Policy): (x: Candidate, y: Candidate) => number {
  return (x, y) =>
    schedulingRank(x.schedulingClass) - schedulingRank(y.schedulingClass) ||
    agedPriority(y, p) - agedPriority(x, p) ||
    Date.parse(x.waitingSince) - Date.parse(y.waitingSince) ||
    x.runId.localeCompare(y.runId);
}

const sum = (holds: readonly ReviewHold[]): Demand =>
  holds.reduce((t, r) => ({ cpuMillis: t.cpuMillis + r.demand.cpuMillis, memoryMiB: t.memoryMiB + r.demand.memoryMiB, scratchMiB: t.scratchMiB + r.demand.scratchMiB }), { cpuMillis: 0, memoryMiB: 0, scratchMiB: 0 });

const namesOf = (holds: readonly ReviewHold[]): string => {
  const names = [...new Set(holds.map((r) => r.name))];
  return names.length <= 3 ? names.join(", ") : `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`;
};

// Whether this candidate -- new work or background -- would leave too little for the reviews of its account that could
// start: what they need is counted as held (budget, concurrency, storage, and the host for this account's own work).
// Null: it fits beside them, or it is not of a class reviews go before.
export function heldForReviews(c: Candidate, a: AccountState, h: HostState, holds: readonly ReviewHold[]): { code: string; reason: string; host: boolean } | null {
  if (!HELD_FOR_REVIEWS.includes(c.schedulingClass) || holds.length === 0) return null;
  const d = sum(holds);
  const after: AccountState = { ...a, reservedCpu: a.reservedCpu + d.cpuMillis, reservedMemory: a.reservedMemory + d.memoryMiB, running: a.running + holds.length, committedStorage: a.committedStorage + d.scratchMiB };
  const missing = short(c, after, { ...h, reservedCpu: h.reservedCpu + d.cpuMillis, reservedMemory: h.reservedMemory + d.memoryMiB });
  if (missing === null) return null;
  const n = holds.length;
  return { code: "reserved_for_reviews", host: missing.host, reason: `Capacity is held for ${n} review${n === 1 ? "" : "s"} of handed-in work that can start (${namesOf(holds)}): new work starts once ${n === 1 ? "it has" : "they have"}.` };
}

// The verdicts, in the order the pass made them. `accounts` and `host` are updated as attempts are admitted. `reviews`:
// the reviews that could start and are not running (the caller leaves out those that cannot) -- what each needs is held
// back from new work of its account until its run is admitted. `own`: what each account's own work may have, and holds now.
export function decideAdmissions(candidates: readonly Candidate[], accounts: Map<string, AccountState>, host: HostState, p: Policy, reviews: readonly ReviewHold[] = [], own: ReadonlyMap<string, OwnTerms> = new Map()): Verdict[] {
  const queues = new Map<string, Candidate[]>();
  for (const c of candidates) queues.set(c.orbitId, [...(queues.get(c.orbitId) ?? []), c]);
  for (const q of queues.values()) q.sort(queueOrder(p));
  const verdicts: Verdict[] = [];
  // The guard, by what is short (`compute` vs `storage`) and the class of what it holds for: an attempt of that class
  // or after waits only when it needs that same scarce resource; a more urgent class never waits for older lower work.
  const heldCompute = new Map<string, number>();
  const heldStorage = new Map<string, number>();
  const heldShare = new Map<string, number>();
  const admittedEmployees = new Set<string>();
  const admittedRuns = new Set<string>();
  let hostHeldRank = Number.POSITIVE_INFINITY;
  const outstanding = (orbitId: string): ReviewHold[] => reviews.filter((r) => r.orbitId === orbitId && (r.runId === null || !admittedRuns.has(r.runId)));
  const waitedLong = (c: Candidate): boolean => (p.now - Date.parse(c.waitingSince)) / 60_000 >= p.guardMinutes;
  const holdIn = (map: Map<string, number>, c: Candidate): void => void map.set(c.orbitId, Math.min(map.get(c.orbitId) ?? Number.POSITIVE_INFINITY, schedulingRank(c.schedulingClass)));
  const guard = (c: Candidate, missing: { code: string; host: boolean }): void => {
    if (!waitedLong(c)) return;
    const what = heldOf(missing.code);
    if (c.own && own.has(c.orbitId)) {
      if (what === "compute") holdIn(heldShare, c);
      return;
    }
    holdIn(what === "storage" ? heldStorage : heldCompute, c);
    if (missing.host) hostHeldRank = Math.min(hostHeldRank, schedulingRank(c.schedulingClass));
  };
  // What own work is held to beside everything else: why it waits, or how long it may take (absent: as long as it asks).
  const ofOwn = (c: Candidate, a: AccountState): { waits: OwnWait } | { minutes?: number } => {
    const terms = own.get(c.orbitId);
    if (!c.own || terms === undefined) return {};
    if ((heldShare.get(c.orbitId) ?? Number.POSITIVE_INFINITY) <= schedulingRank(c.schedulingClass)) return { waits: { code: "held_for_older", reason: HELD_REASON.share } };
    const room = ownRoom({ demand: c.demand, connectionId: c.connectionId ?? null, own: c.own }, a, host, terms);
    if ("waits" in room && room.waits.ofShare === true && waitedLong(c)) holdIn(heldShare, c);
    return room;
  };
  const taken = (c: Candidate, minutes: number): void => {
    const terms = own.get(c.orbitId);
    const ai = typeof c.connectionId === "string" ? terms?.connections.get(c.connectionId) : undefined;
    if (ai !== undefined) ai.running += 1;
    if (c.own && terms !== undefined) takeOwn({ demand: c.demand, connectionId: c.connectionId ?? null, own: c.own }, host, terms, minutes);
  };
  for (;;) {
    const ready = [...queues.entries()].filter(([, q]) => q.length > 0);
    if (ready.length === 0) return verdicts;
    ready.sort(([x], [y]) => share(accounts.get(x) as AccountState) - share(accounts.get(y) as AccountState) || x.localeCompare(y));
    const [orbitId, q] = ready[0] as [string, Candidate[]];
    const c = q.shift() as Candidate;
    const a = accounts.get(orbitId) as AccountState;
    const rank = schedulingRank(c.schedulingClass);
    const terms = c.own ? own.get(orbitId) : undefined;
    const impossible = c.impossible ?? neverAdmitted(c.demand, a, host) ?? (terms === undefined ? null : neverOwn(c.demand, a, host, terms));
    if (impossible !== null) {
      verdicts.push({ runId: c.runId, orbitId, kind: "unschedulable", ...impossible });
      continue;
    }
    if (c.employeeId !== undefined && admittedEmployees.has(c.employeeId)) {
      verdicts.push({ runId: c.runId, orbitId, kind: "wait", code: "employee_running", reason: "Another run of this employee starts first: one run of an employee at a time." });
      continue;
    }
    const computeBlocked = (heldCompute.get(orbitId) ?? Number.POSITIVE_INFINITY) <= rank || hostHeldRank <= rank;
    const storageBlocked = c.demand.scratchMiB > 0 && (heldStorage.get(orbitId) ?? Number.POSITIVE_INFINITY) <= rank;
    if (computeBlocked || storageBlocked) {
      verdicts.push({ runId: c.runId, orbitId, kind: "wait", code: "held_for_older", reason: HELD_REASON[computeBlocked ? "compute" : "storage"] });
      continue;
    }
    const missingNow = short(c, a, host) ?? heldForReviews(c, a, host, outstanding(orbitId));
    const room = missingNow === null ? ofOwn(c, a) : {};
    if ("waits" in room) {
      verdicts.push({ runId: c.runId, orbitId, kind: "wait", code: room.waits.code, reason: room.waits.reason });
      continue;
    }
    if (missingNow === null) {
      a.reservedCpu += c.demand.cpuMillis;
      a.reservedMemory += c.demand.memoryMiB;
      a.running += 1;
      a.committedStorage += c.demand.scratchMiB;
      host.reservedCpu += c.demand.cpuMillis;
      host.reservedMemory += c.demand.memoryMiB;
      if (c.employeeId !== undefined) admittedEmployees.add(c.employeeId);
      admittedRuns.add(c.runId);
      taken(c, room.minutes ?? 0);
      verdicts.push({ runId: c.runId, orbitId, kind: "admit", ...(room.minutes === undefined ? {} : { minutes: room.minutes }) });
      continue;
    }
    verdicts.push({ runId: c.runId, orbitId, kind: "wait", code: missingNow.code, reason: missingNow.reason });
    guard(c, missingNow);
  }
}
