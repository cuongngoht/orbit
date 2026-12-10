import assert from "node:assert/strict";
import { test } from "node:test";
import { computeMetrics, medianOf, ratioOf, windowStartOf } from "./measures.js";

test("ratioOf and medianOf handle empty and edge inputs without NaN", () => {
  assert.equal(ratioOf(0, 0), null);
  assert.equal(ratioOf(2, 3), 0.6667);
  assert.equal(medianOf([]), null);
  assert.equal(medianOf([100]), 100);
  assert.equal(medianOf([100, 300]), 200);
  assert.equal(medianOf([500, 100, 300]), 300);
});

test("windowStartOf computes exact boundaries and null for all", () => {
  const now = new Date("2026-12-09T12:00:00.000Z");
  assert.equal(windowStartOf("7d", now)?.toISOString(), "2026-12-02T12:00:00.000Z");
  assert.equal(windowStartOf("30d", now)?.toISOString(), "2026-11-09T12:00:00.000Z");
  assert.equal(windowStartOf("90d", now)?.toISOString(), "2026-09-10T12:00:00.000Z");
  assert.equal(windowStartOf("all", now), null);
});

test("computeMetrics produces honest nulls when no work is resolved", () => {
  const m = computeMetrics({ assignments: [], runs: [], clarifications: [], experiences: [] }, "30d");
  assert.equal(m.resolvedCount, 0);
  assert.equal(m.completionRate, null);
  assert.equal(m.firstPassAcceptanceRate, null);
  assert.equal(m.revisionsPerCompleted, null);
  assert.equal(m.onTimeRate, null);
  assert.equal(m.medianTurnaroundMs, null);
  assert.match(m.basis, /No resolved assignments/);
});

test("computeMetrics computes completion, first-pass, revisions, on-time, turnaround, runs and experiences accurately", () => {
  const m = computeMetrics(
    {
      assignments: [
        { employeeId: "e1", state: "COMPLETED", handoffRevision: 1, reworkCount: 0, deadline: "2026-12-01T12:00:00.000Z", createdAt: "2026-12-01T10:00:00.000Z", finishedAt: "2026-12-01T11:00:00.000Z" },
        { employeeId: "e1", state: "COMPLETED", handoffRevision: 2, reworkCount: 1, deadline: "2026-12-02T11:00:00.000Z", createdAt: "2026-12-02T10:00:00.000Z", finishedAt: "2026-12-02T13:00:00.000Z" },
        { employeeId: "e1", state: "FAILED_FINAL", handoffRevision: 0, reworkCount: 0, deadline: null, createdAt: "2026-12-03T10:00:00.000Z", finishedAt: "2026-12-03T10:30:00.000Z" },
        { employeeId: "e1", state: "RUNNING", handoffRevision: 0, reworkCount: 0, deadline: null, createdAt: "2026-12-04T10:00:00.000Z", finishedAt: null },
      ],
      runs: [
        { employeeId: "e1", state: "succeeded", durationMs: 45_000 },
        { employeeId: "e1", state: "failed", durationMs: 15_000 },
      ],
      clarifications: [
        { employeeId: "e1", state: "answered" },
        { employeeId: "e1", state: "open" },
      ],
      experiences: [
        { employeeId: "e1", state: "active", inWindow: true },
        { employeeId: "e1", state: "quarantined", inWindow: false },
      ],
    },
    "30d",
  );
  assert.equal(m.assignments.total, 4);
  assert.equal(m.assignments.completed, 2);
  assert.equal(m.assignments.inProgress, 1);
  assert.equal(m.assignments.failed, 1);
  assert.equal(m.resolvedCount, 3);
  assert.equal(m.completionRate, 0.6667);
  assert.equal(m.firstPassAcceptanceRate, 0.5);
  assert.equal(m.revisionsPerCompleted, 1.5);
  assert.equal(m.withDeadlineCount, 2);
  assert.equal(m.onTimeCount, 1);
  assert.equal(m.onTimeRate, 0.5);
  assert.equal(m.medianTurnaroundMs, 7_200_000); // median of 1h and 3h = 2h
  assert.deepEqual(m.runs, { total: 2, succeeded: 1, failed: 1, interrupted: 0, totalDurationMs: 60_000 });
  assert.deepEqual(m.clarifications, { asked: 2, answered: 1 });
  assert.deepEqual(m.experiences, { taken: 1, active: 1, quarantined: 1, invalid: 0 });
  assert.equal(m.basis, "Based on 3 resolved assignments in last 30 days.");
});
