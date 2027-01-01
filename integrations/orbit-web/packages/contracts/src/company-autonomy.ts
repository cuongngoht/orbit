// WHAT A COMPANY LEAVES ITS EMPLOYEES' OWN WORK (Orbit Web 0.9.1, ADR 0069): how much of what everything here runs on -- the
// company's CPU, memory and places, its AI connections, the minutes of a day -- may go to what employees began by themselves.
// It switches nobody on. What an employee may begin is its own profile's (autonomy.ts) and its responsibilities' to say: this
// is over all of them together, and whichever says less holds.
//
//   KEPT        what own work leaves alone, in percent: for people (an answer in CEO Chat, work they give), for reviews of
//               what was handed in, and for the Software Factory. What is left is all that own work has, together -- of the
//               company's CPU, its memory, its places and the storage of its work. Work somebody gave is not held to any
//               of it.
//   CONNECTIONS how many runs an AI connection has at once, whoever's they are, before own work waits for one to end.
//   LIMITS      how much of it there is at once and in a day, for the company and for each of its departments.
//
// Nobody reserves anything: what is used is read from the work itself, and what ended uses nothing any more.
import type { Amounts } from "./resources.js";
import type { Checked } from "./validate.js";
import { isWorkforceId } from "./workforce.js";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const unknownFields = (v: Record<string, unknown>, allowed: readonly string[], of: string): string[] => Object.keys(v).filter((k) => !allowed.includes(k)).map((k) => `${k} is not a field of ${of}`);
const isWhole = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

export const COMPANY_AUTONOMY_BOUNDS = {
  // Percent, all three together: own work that may begin is always left something to begin with.
  keptMost: 90,
  perConnection: { min: 1, usual: 3, max: 50 },
  concurrentRuns: { min: 1, max: 1_000 },
  dailyRuns: { min: 1, max: 100_000 },
  dailyMinutes: { min: 10, max: 1_000_000 },
  departments: 200,
} as const;

// What is kept for whom.
export const KEPT_FOR = ["people", "reviews", "factory"] as const;
export type KeptFor = (typeof KEPT_FOR)[number];

export const OWN_WORK_CEILINGS = ["concurrentRuns", "dailyRuns", "dailyMinutes"] as const;
export type OwnWorkCeilingName = (typeof OWN_WORK_CEILINGS)[number];
// The most there may be of it (null: no more is said here than each employee's own limits say).
export type OwnWorkCeiling = Record<OwnWorkCeilingName, number | null>;

export interface DepartmentCeiling extends OwnWorkCeiling {
  departmentId: string;
}

export interface CompanyAutonomySettings {
  kept: Record<KeptFor, number>;
  // A Software Factory that may take everything there is leaves what is kept for people and for reviews alone too. (Without
  // it, as before 0.9.1: it takes all that its owner lets it.)
  factoryLeavesKept: boolean;
  // Null: as many as there is room for.
  perConnection: number | null;
  limits: OwnWorkCeiling;
  departments: DepartmentCeiling[];
}

const NO_CEILING: OwnWorkCeiling = { concurrentRuns: null, dailyRuns: null, dailyMinutes: null };

// What holds while nobody said anything: half of everything is left alone.
export const usualCompanyAutonomy = (): CompanyAutonomySettings => ({
  kept: { people: 25, reviews: 25, factory: 0 },
  factoryLeavesKept: false,
  perConnection: COMPANY_AUTONOMY_BOUNDS.perConnection.usual,
  limits: { ...NO_CEILING },
  departments: [],
});

// ---- what is used ----------------------------------------------------------------------------------------------------

// Of own work: what goes on now, and what there was of it today.
export interface OwnWorkUse {
  atWork: number;
  startedToday: number;
  minutesToday: number;
}

export interface OwnWorkAmounts extends Amounts {
  // What its workspaces may fill, until what was done in them is settled.
  storageMiB: number;
  // Runs at once.
  runs: number;
}

// An AI connection as own work finds it.
export interface ConnectionLoadView {
  connectionId: string;
  label: string;
  // How many runs it has now, whoever's, and how many of them are own work's.
  running: number;
  own: number;
  // Until when its provider said there is no more (null: it did not), and its words.
  limited: { until: string; words: string } | null;
}

// WHAT IT COST, AS FAR AS ANYBODY SAID: the sum of what AI CLIs reported of their own runs. A run whose CLI reported nothing
// is counted as one nobody knows the cost of -- never as one that cost nothing, and never estimated. (What a CLI reports is
// what its provider's prices would make of it: what a subscription is charged, it does not know.)
export interface ReportedCost {
  // Null: nobody reported anything.
  usd: number | null;
  reported: number;
  unknown: number;
}

// GET /api/autonomy/company
export interface CompanyAutonomyView {
  settings: CompanyAutonomySettings;
  // Why what is kept cannot be read (none: it can). Until it is set anew, own work has the least there is.
  problems: string[];
  // The most of the company's capacity own work may hold together, and what it holds now.
  capacity: { most: OwnWorkAmounts; held: OwnWorkAmounts };
  // (Today: the company's own day, in its account's time zone.)
  use: OwnWorkUse;
  cost: ReportedCost;
  departments: (OwnWorkUse & { departmentId: string; name: string })[];
  connections: ConnectionLoadView[];
  dayEnds: string;
  // 0: nobody set anything, and the usual holds.
  version: number;
  updatedAt: string | null;
  updatedBy: string | null;
}

// PUT /api/autonomy/company (If-Match, "0" while nothing is kept): all of it. It switches nobody on.
export type SaveCompanyAutonomyRequest = CompanyAutonomySettings;

// ---- checks ------------------------------------------------------------------------------------------------------------

function ceilingErrors(v: Record<string, unknown>, at: string): string[] {
  return OWN_WORK_CEILINGS.flatMap((n) => {
    const { min, max } = COMPANY_AUTONOMY_BOUNDS[n];
    return v[n] === null || isWhole(v[n], min, max) ? [] : [`${at}.${n} must be a whole number from ${min} to ${max}, or null for no limit`];
  });
}

const ceilingOf = (v: Record<string, unknown>): OwnWorkCeiling => Object.fromEntries(OWN_WORK_CEILINGS.map((n) => [n, v[n] ?? null])) as OwnWorkCeiling;

function keptErrors(v: unknown): string[] {
  const { keptMost } = COMPANY_AUTONOMY_BOUNDS;
  if (!isRecord(v)) return ["kept must be { people, reviews, factory }, each in percent"];
  const errors = [...unknownFields(v, KEPT_FOR, "kept"), ...KEPT_FOR.filter((k) => !isWhole(v[k], 0, keptMost)).map((k) => `kept.${k} must be a whole number of percent from 0 to ${keptMost}`)];
  if (errors.length === 0 && KEPT_FOR.reduce((n, k) => n + (v[k] as number), 0) > keptMost) errors.push(`kept leaves too little: all of it together is at most ${keptMost} percent`);
  return errors;
}

function departmentErrors(v: unknown): string[] {
  const { departments } = COMPANY_AUTONOMY_BOUNDS;
  if (!Array.isArray(v) || v.length > departments) return [`departments must be at most ${departments} departments with their limits`];
  const errors = v.flatMap((d: unknown, i) => {
    const at = `departments[${i}]`;
    if (!isRecord(d)) return [`${at} must be a department with its limits`];
    return [...unknownFields(d, ["departmentId", ...OWN_WORK_CEILINGS], at), ...(isWorkforceId(d.departmentId) ? [] : [`${at}.departmentId must name a department`]), ...ceilingErrors(d, at)];
  });
  if (errors.length === 0 && new Set(v.map((d: { departmentId: string }) => d.departmentId)).size !== v.length) errors.push("departments names one of them twice");
  return errors;
}

// The settings, whole and in one form: every field is named, and a field nobody knows is refused. (A department that is said
// nothing of is not kept.)
export function checkCompanyAutonomy(body: unknown): Checked<CompanyAutonomySettings> {
  if (!isRecord(body)) return { ok: false, errors: ["the body must be a JSON object"] };
  const { perConnection } = COMPANY_AUTONOMY_BOUNDS;
  const errors = [...unknownFields(body, ["kept", "factoryLeavesKept", "perConnection", "limits", "departments"], "this request"), ...keptErrors(body.kept)];
  if (typeof body.factoryLeavesKept !== "boolean") errors.push("factoryLeavesKept must be true or false");
  if (body.perConnection !== null && !isWhole(body.perConnection, perConnection.min, perConnection.max)) errors.push(`perConnection must be a whole number from ${perConnection.min} to ${perConnection.max}, or null for no limit`);
  errors.push(...(isRecord(body.limits) ? [...unknownFields(body.limits, OWN_WORK_CEILINGS, "limits"), ...ceilingErrors(body.limits, "limits")] : ["limits must be a JSON object"]), ...departmentErrors(body.departments));
  if (errors.length > 0) return { ok: false, errors };
  const kept = body.kept as Record<KeptFor, number>;
  return {
    ok: true,
    value: {
      kept: { people: kept.people, reviews: kept.reviews, factory: kept.factory },
      factoryLeavesKept: body.factoryLeavesKept as boolean,
      perConnection: body.perConnection as number | null,
      limits: ceilingOf(body.limits as Record<string, unknown>),
      departments: (body.departments as Record<string, unknown>[]).map((d) => ({ departmentId: d.departmentId as string, ...ceilingOf(d) })).filter((d) => OWN_WORK_CEILINGS.some((n) => d[n] !== null)).sort((a, b) => (a.departmentId < b.departmentId ? -1 : 1)),
    },
  };
}
