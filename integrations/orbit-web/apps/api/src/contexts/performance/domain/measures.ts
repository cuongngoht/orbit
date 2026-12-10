// PERFORMANCE MEASURE COMPUTATION (0.8.2, P7): pure TypeScript over real workforce and intelligence records.
// No synthetic scores, no fabricated defaults: every ratio with a zero denominator returns null, and every summary
// reports the sample size it rests on.
import { PERFORMANCE_WINDOW_TEXT, type PerformanceMetrics, type PerformanceWindow } from "@orbit-web/contracts";

const DAY_MS = 86_400_000;

export interface RawAssignmentRow {
  employeeId: string;
  state: string;
  handoffRevision: number;
  reworkCount: number;
  deadline: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface RawRunRow {
  employeeId: string;
  state: string;
  durationMs: number | null;
}

export interface RawClarificationRow {
  employeeId: string;
  state: string;
}

export interface RawExperienceRow {
  employeeId: string;
  state: string;
  inWindow: boolean;
}

export interface RawPerformanceSlice {
  assignments: readonly RawAssignmentRow[];
  runs: readonly RawRunRow[];
  clarifications: readonly RawClarificationRow[];
  experiences: readonly RawExperienceRow[];
}

export function windowStartOf(window: PerformanceWindow, now: Date): Date | null {
  if (window === "7d") return new Date(now.getTime() - 7 * DAY_MS);
  if (window === "30d") return new Date(now.getTime() - 30 * DAY_MS);
  if (window === "90d") return new Date(now.getTime() - 90 * DAY_MS);
  return null;
}

export function ratioOf(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return Math.round((numerator / denominator) * 10_000) / 10_000;
}

export function medianOf(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return Math.round(sorted[mid] as number);
  return Math.round(((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2);
}

const IN_PROGRESS = new Set(["ASSIGNED", "RUNNING", "WAITING_FOR_SUBORDINATES", "ANSWERING", "PAUSED", "RECOVERING", "REVIEWING", "AWAITING_ACCEPTANCE", "CANCELLING"]);

export function computeMetrics(raw: RawPerformanceSlice, window: PerformanceWindow): PerformanceMetrics {
  let completed = 0;
  let inProgress = 0;
  let queued = 0;
  let blocked = 0;
  let failed = 0;
  let cancelled = 0;
  let firstPass = 0;
  let revisionSum = 0;
  let withDeadlineCount = 0;
  let onTimeCount = 0;
  const turnarounds: number[] = [];

  for (const a of raw.assignments) {
    if (a.state === "COMPLETED") {
      completed += 1;
      if (a.reworkCount === 0 && a.handoffRevision <= 1) firstPass += 1;
      revisionSum += Math.max(1, a.handoffRevision);
      const startMs = Date.parse(a.createdAt);
      const endMs = a.finishedAt !== null ? Date.parse(a.finishedAt) : NaN;
      if (!Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs >= startMs) turnarounds.push(endMs - startMs);
      if (a.deadline !== null && a.finishedAt !== null) {
        const dlMs = Date.parse(a.deadline);
        if (!Number.isNaN(dlMs) && !Number.isNaN(endMs)) {
          withDeadlineCount += 1;
          if (endMs <= dlMs) onTimeCount += 1;
        }
      }
    } else if (a.state === "QUEUED") {
      queued += 1;
    } else if (a.state === "BLOCKED") {
      blocked += 1;
    } else if (a.state === "FAILED_FINAL") {
      failed += 1;
    } else if (a.state === "CANCELLED") {
      cancelled += 1;
    } else if (IN_PROGRESS.has(a.state)) {
      inProgress += 1;
    }
  }

  let runSucceeded = 0;
  let runFailed = 0;
  let runInterrupted = 0;
  let totalDurationMs = 0;
  for (const r of raw.runs) {
    if (r.state === "succeeded") runSucceeded += 1;
    else if (r.state === "failed") runFailed += 1;
    else if (r.state === "interrupted" || r.state === "unknown") runInterrupted += 1;
    if (r.durationMs !== null && r.durationMs > 0) totalDurationMs += r.durationMs;
  }

  let clarAnswered = 0;
  for (const c of raw.clarifications) if (c.state === "answered") clarAnswered += 1;

  let xpTaken = 0;
  let xpActive = 0;
  let xpQuarantined = 0;
  let xpInvalid = 0;
  for (const x of raw.experiences) {
    if (x.inWindow) xpTaken += 1;
    if (x.state === "active") xpActive += 1;
    else if (x.state === "quarantined") xpQuarantined += 1;
    else if (x.state === "invalid" && x.inWindow) xpInvalid += 1;
  }

  const resolvedCount = completed + failed + cancelled;
  const label = PERFORMANCE_WINDOW_TEXT[window].toLowerCase();
  const basis =
    resolvedCount === 0
      ? `No resolved assignments in ${label}.`
      : `Based on ${resolvedCount} resolved assignment${resolvedCount === 1 ? "" : "s"} in ${label}.`;

  return {
    assignments: { total: raw.assignments.length, completed, inProgress, queued, blocked, failed, cancelled },
    resolvedCount,
    completionRate: ratioOf(completed, resolvedCount),
    firstPassAcceptanceRate: ratioOf(firstPass, completed),
    revisionsPerCompleted: completed === 0 ? null : Math.round((revisionSum / completed) * 100) / 100,
    onTimeCount,
    withDeadlineCount,
    onTimeRate: ratioOf(onTimeCount, withDeadlineCount),
    medianTurnaroundMs: medianOf(turnarounds),
    runs: { total: raw.runs.length, succeeded: runSucceeded, failed: runFailed, interrupted: runInterrupted, totalDurationMs: Math.round(totalDurationMs) },
    clarifications: { asked: raw.clarifications.length, answered: clarAnswered },
    experiences: { taken: xpTaken, active: xpActive, quarantined: xpQuarantined, invalid: xpInvalid },
    basis,
  };
}
