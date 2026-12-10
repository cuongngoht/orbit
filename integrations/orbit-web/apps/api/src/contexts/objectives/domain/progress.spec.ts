import assert from "node:assert/strict";
import { test } from "node:test";
import type { PerformanceMetrics } from "@orbit-web/contracts";
import {
  evaluationSummary,
  extractMetricValue,
  keyResultProgress,
  nextEvaluationAt,
  objectiveProgress,
  objectiveStatus,
} from "./progress.js";

test("keyResultProgress computes increase and decrease progress clamped to 0..100", () => {
  assert.equal(keyResultProgress("increase", 0, 100, null), null);
  assert.equal(keyResultProgress("increase", 0, 100, 0), 0);
  assert.equal(keyResultProgress("increase", 0, 100, 75), 75);
  assert.equal(keyResultProgress("increase", 0, 100, 140), 100);
  assert.equal(keyResultProgress("increase", 20, 100, 10), 0);
  assert.equal(keyResultProgress("decrease", 100, 20, 60), 50);
  assert.equal(keyResultProgress("decrease", 100, 20, 10), 100);
  assert.equal(keyResultProgress("decrease", 100, 20, 120), 0);
});

test("objectiveProgress computes weighted mean and ignores unmeasured KRs", () => {
  assert.equal(objectiveProgress([]), null);
  assert.equal(objectiveProgress([{ progressPct: null, weight: 2 }]), null);
  assert.equal(
    objectiveProgress([
      { progressPct: 100, weight: 3 },
      { progressPct: 0, weight: 1 },
      { progressPct: null, weight: 5 },
    ]),
    75,
  );
});

test("objectiveStatus evaluates schedule pace, achieved, overdue, and unmeasured cases", () => {
  const now = new Date("2026-12-15T00:00:00Z");
  assert.equal(objectiveStatus({ progressPct: null, measuredCount: 0, totalCount: 2, createdAt: "2026-12-01T00:00:00Z", targetAt: "2026-12-31T00:00:00Z", now }), "not_measured");
  assert.equal(objectiveStatus({ progressPct: 100, measuredCount: 2, totalCount: 2, createdAt: "2026-12-01T00:00:00Z", targetAt: "2026-12-31T00:00:00Z", now }), "achieved");
  // Halfway through December (~47% elapsed): 45% is on_track, 20% is at_risk, 5% is off_track.
  assert.equal(objectiveStatus({ progressPct: 45, measuredCount: 1, totalCount: 1, createdAt: "2026-12-01T00:00:00Z", targetAt: "2026-12-31T00:00:00Z", now }), "on_track");
  assert.equal(objectiveStatus({ progressPct: 20, measuredCount: 1, totalCount: 1, createdAt: "2026-12-01T00:00:00Z", targetAt: "2026-12-31T00:00:00Z", now }), "at_risk");
  assert.equal(objectiveStatus({ progressPct: 5, measuredCount: 1, totalCount: 1, createdAt: "2026-12-01T00:00:00Z", targetAt: "2026-12-31T00:00:00Z", now }), "off_track");
  // Past targetAt without 100% → off_track.
  assert.equal(objectiveStatus({ progressPct: 90, measuredCount: 1, totalCount: 1, createdAt: "2026-11-01T00:00:00Z", targetAt: "2026-12-01T00:00:00Z", now }), "off_track");
});

test("nextEvaluationAt and extractMetricValue map cadences and performance metrics accurately", () => {
  const base = new Date("2026-12-01T00:00:00.000Z");
  assert.equal(nextEvaluationAt("manual", "active", base), null);
  assert.equal(nextEvaluationAt("daily", "draft", base), null);
  assert.equal(nextEvaluationAt("daily", "active", base), "2026-12-02T00:00:00.000Z");
  assert.equal(nextEvaluationAt("weekly", "active", base), "2026-12-08T00:00:00.000Z");

  const metrics: PerformanceMetrics = {
    assignments: { total: 5, completed: 4, inProgress: 0, queued: 0, blocked: 0, failed: 0, cancelled: 1 },
    resolvedCount: 5,
    completionRate: 0.8,
    firstPassAcceptanceRate: 0.75,
    revisionsPerCompleted: 1.25,
    onTimeCount: 3,
    withDeadlineCount: 4,
    onTimeRate: 0.75,
    medianTurnaroundMs: 60_000,
    runs: { total: 5, succeeded: 5, failed: 0, interrupted: 0, totalDurationMs: 120_000 },
    clarifications: { asked: 0, answered: 0 },
    experiences: { taken: 2, active: 3, quarantined: 0, invalid: 0 },
    basis: "Based on 5 resolved assignments (4 completed).",
  };
  assert.equal(extractMetricValue("missions_completed", metrics), 4);
  assert.equal(extractMetricValue("completion_rate", metrics), 80);
  assert.equal(extractMetricValue("first_pass_rate", metrics), 75);
  assert.equal(extractMetricValue("on_time_rate", metrics), 75);
  assert.equal(extractMetricValue("active_experiences", metrics), 3);
  assert.equal(extractMetricValue("manual", metrics), null);
  assert.match(evaluationSummary("on_track", 75, 2, 2), /75% overall \(on track\)/);
});
