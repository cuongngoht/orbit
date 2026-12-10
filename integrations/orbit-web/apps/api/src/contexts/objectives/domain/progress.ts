// OBJECTIVES PROGRESS & STATUS RULES (0.8.2, P8): pure TypeScript over key results, live performance metrics,
// target dates, and evaluation cadences. No framework, database, or I/O imports.
import type {
  KeyResultDirection,
  KeyResultMetricKind,
  ObjectiveCadence,
  ObjectiveState,
  ObjectiveStatus,
  PerformanceMetrics,
} from "@orbit-web/contracts";

const DAY_MS = 86_400_000;

export interface WeightedProgress {
  progressPct: number | null;
  weight: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const round2 = (v: number): number => Math.round(v * 100) / 100;

// Computes a single key result's completion percentage [0, 100] rounded to 2 decimals, or null when unmeasured.
export function keyResultProgress(
  direction: KeyResultDirection,
  startValue: number,
  targetValue: number,
  currentValue: number | null,
): number | null {
  if (currentValue === null || !Number.isFinite(currentValue)) return null;
  const span = direction === "increase" ? targetValue - startValue : startValue - targetValue;
  if (span <= 0) return null;
  const moved = direction === "increase" ? currentValue - startValue : startValue - currentValue;
  return round2(clamp((moved / span) * 100, 0, 100));
}

// Weighted mean across all measured key results (progressPct !== null), or null when none are measured.
export function objectiveProgress(krs: readonly WeightedProgress[]): number | null {
  let num = 0;
  let den = 0;
  for (const kr of krs) {
    if (kr.progressPct === null || !Number.isFinite(kr.progressPct)) continue;
    const w = Math.max(1, kr.weight);
    num += kr.progressPct * w;
    den += w;
  }
  if (den <= 0) return null;
  return round2(clamp(num / den, 0, 100));
}

// Classifies an objective's status from its weighted progress and (when set) elapsed time toward its target date.
export function objectiveStatus(input: {
  progressPct: number | null;
  measuredCount: number;
  totalCount: number;
  createdAt: string;
  targetAt: string | null;
  now: Date;
}): ObjectiveStatus {
  if (input.totalCount === 0 || input.measuredCount === 0 || input.progressPct === null) return "not_measured";
  if (input.progressPct >= 100) return "achieved";
  if (input.targetAt !== null) {
    const startMs = Date.parse(input.createdAt);
    const targetMs = Date.parse(input.targetAt);
    const nowMs = input.now.getTime();
    if (!Number.isNaN(targetMs)) {
      if (nowMs >= targetMs) return "off_track";
      const span = Math.max(1, targetMs - (Number.isNaN(startMs) ? nowMs : startMs));
      const elapsed = clamp((nowMs - (Number.isNaN(startMs) ? nowMs : startMs)) / span, 0, 1);
      const expected = elapsed * 100;
      const gap = expected - input.progressPct;
      if (gap <= 15) return "on_track";
      if (gap <= 35) return "at_risk";
      return "off_track";
    }
  }
  if (input.progressPct >= 70) return "on_track";
  if (input.progressPct >= 35) return "at_risk";
  return "off_track";
}

// Computes the next scheduled evaluation timestamp (ISO) for active periodic objectives, else null.
export function nextEvaluationAt(cadence: ObjectiveCadence, state: ObjectiveState, from: Date): string | null {
  if (state !== "active" || cadence === "manual") return null;
  const stepMs = cadence === "daily" ? DAY_MS : 7 * DAY_MS;
  return new Date(from.getTime() + stepMs).toISOString();
}

// Extracts an automatic key result's live value from PerformanceMetrics. Rates are expressed as 0..100 percentages.
export function extractMetricValue(kind: KeyResultMetricKind, metrics: PerformanceMetrics): number | null {
  if (kind === "missions_completed") return metrics.assignments.completed;
  if (kind === "completion_rate") return metrics.completionRate === null ? null : round2(metrics.completionRate * 100);
  if (kind === "first_pass_rate") return metrics.firstPassAcceptanceRate === null ? null : round2(metrics.firstPassAcceptanceRate * 100);
  if (kind === "on_time_rate") return metrics.onTimeRate === null ? null : round2(metrics.onTimeRate * 100);
  if (kind === "active_experiences") return metrics.experiences.active;
  return null;
}

// Produces a concise, plain-English summary line stored with an immutable evaluation record.
export function evaluationSummary(status: ObjectiveStatus, progressPct: number | null, measuredCount: number, totalCount: number): string {
  if (totalCount === 0) return "No key results defined yet.";
  if (measuredCount === 0 || progressPct === null) return `0 of ${totalCount} key results measured.`;
  const label = status.replace("_", " ");
  return `${Math.round(progressPct)}% overall (${label}) across ${measuredCount} of ${totalCount} key results.`;
}
