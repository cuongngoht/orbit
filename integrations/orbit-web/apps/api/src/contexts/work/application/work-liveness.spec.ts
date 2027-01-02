// WORK LIVENESS & RECOVERY UNIT TESTS: verifies every state-machine invariant guaranteeing assigned work never gets
// stuck silently in Waiting (REVIEWING/ANSWERING recovery, pre-start bounded auto-retry, already-stuck row self-healing,
// orphan CANCELLING settlement, missing run intent recovery, RunRepository SQL state names, and WorkLivenessService).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AssignmentState, RunPurpose } from "@orbit-web/contracts";
import { ACTIVE_OR_PENDING_RUN_STATES, RunRepository } from "../../execution/infrastructure/runs.repository.js";
import { systemActor } from "../../shared/application/commands.js";
import { Assignment, type AssignmentData, type Pinned } from "../domain/assignment.js";
import { MissionsService } from "./missions.service.js";
import { WorkLivenessService } from "./work-liveness.service.js";

const AT = "2026-12-17T08:24:00.000Z";
const ORBIT = "00000000-0000-4000-8000-000000000001";
const PINNED: Pinned = {
  profileRevision: 1,
  departmentId: "dept-1",
  departmentName: "Engineering",
  execution: { runtime: "agy", connectionId: "conn-1", model: "gemini-4-neon-xhigh", effort: "high", webSearch: false, orbitPlugin: false },
};

function makeAssignment(over: Partial<AssignmentData> = {}): Assignment {
  return Assignment.restore({
    id: "as-lead",
    orbitId: ORBIT,
    missionId: "msn-1",
    parentId: "as-ceo",
    unitKey: "publish",
    employeeId: "emp-lead",
    state: "REVIEWING",
    reason: null,
    waitingOn: null,
    brief: { goal: "Review and integrate", deliverables: [], acceptanceCriteria: [], revisions: [], answers: [] },
    execution: null,
    handoffRevision: 0,
    reworkCount: 0,
    planCount: 1,
    questionCount: 0,
    pausedFrom: null,
    pausedReason: null,
    pausedWaitingOn: null,
    blockedFrom: null,
    recoveredFrom: null,
    letGo: false,
    apart: false,
    target: null,
    pinned: PINNED,
    priority: 0,
    eligibleAt: AT,
    deadline: null,
    fence: 2,
    claimedAt: AT,
    finishedAt: null,
    createdBy: "owner",
    createdAt: AT,
    updatedAt: AT,
    version: 3,
    ...over,
  });
}

interface HarnessState {
  assignment: Assignment;
  units: { key: string; assignmentId: string; employeeId: string; employeeName: string; state: AssignmentState; dependsOn: string[]; handoff: null }[];
  openQuestions: { id: string }[];
  consecutivePreStart: number;
  // The work is kept apart from its employees' own (a mission's `confined`).
  confined: boolean;
  liveRuns: number;
  pendingRuns: number;
  existingFenceRun: boolean;
  requestedRuns: { purpose: RunPurpose; fence: number; wake?: string }[];
  openedDecisions: { kind: string; dedupKey: string; reason: string }[];
  closedDecisions: { dedupKey: string; state: string }[];
  closedAllFor: string[];
  touchedCount: number;
  outboxEvents: { type: string }[];
}

function createMissionsHarness(initial: Partial<HarnessState> = {}): { service: MissionsService; state: HarnessState } {
  const state: HarnessState = {
    assignment: makeAssignment(),
    units: [{ key: "part-1", assignmentId: "as-part", employeeId: "emp-part", employeeName: "Mai", state: "AWAITING_ACCEPTANCE", dependsOn: [], handoff: null }],
    openQuestions: [],
    consecutivePreStart: 1,
    confined: false,
    liveRuns: 0,
    pendingRuns: 0,
    existingFenceRun: false,
    requestedRuns: [],
    openedDecisions: [],
    closedDecisions: [],
    closedAllFor: [],
    touchedCount: 0,
    outboxEvents: [],
    ...initial,
  };

  const db = {
    tx: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
    one: async (sql: string) => {
      if (sql.includes("count(*)::int AS n") && sql.includes("state = 'interrupted'")) return { n: state.consecutivePreStart };
      if (sql.includes("state IN ('requested', 'waiting_for_resources', 'unschedulable')") && !sql.includes("fence = $3")) return state.pendingRuns > 0 ? { one: 1 } : null;
      if (sql.includes("fence = $3")) return state.existingFenceRun || state.liveRuns > 0 || state.pendingRuns > 0 ? { one: 1 } : null;
      return null;
    },
    query: async () => [],
  };

  const assignments = {
    get: async (_orbitId: string, id: string) => (id === state.assignment.id ? state.assignment : null),
    save: async (a: Assignment) => {
      state.assignment = a;
      return a.nextVersion;
    },
  };

  const missions = {
    get: async () => (state.confined ? { data: { origin: { kind: "automation" }, confined: { commands: false, run: { cpuMillis: 1000, memoryMiB: 1024, timeoutMinutes: 30 } } } } : null),
    save: async () => 1,
  };

  const decisions = {
    open: async (d: { kind: string; dedupKey: string; reason: string }) => {
      state.openedDecisions.push({ kind: d.kind, dedupKey: d.dedupKey, reason: d.reason });
    },
    close: async (_orbitId: string, dedupKey: string, resolutionState: string) => {
      state.closedDecisions.push({ dedupKey, state: resolutionState });
    },
    closeAllFor: async (_orbitId: string, assignmentId: string) => {
      state.closedAllFor.push(assignmentId);
    },
  };

  const runs = {
    fence: async () => undefined,
    started: async () => (state.liveRuns > 0 ? { id: "run-live" } : null),
    request: async (o: { purpose: RunPurpose; fence: number; wake?: string }) => {
      state.requestedRuns.push({ purpose: o.purpose, fence: o.fence, wake: o.wake });
      return { type: "RunRequested" as const, aggregateType: "run" as const, aggregateId: "run-new", aggregateVersion: 1, payload: { purpose: o.purpose, fence: o.fence } };
    },
  };

  const outbox = {
    append: async (_cmd: unknown, events: { type: string }[]) => {
      state.outboxEvents.push(...events);
    },
    touched: async () => {
      state.touchedCount += 1;
      return state.touchedCount;
    },
  };

  const team = {
    units: async () => state.units,
    openQuestions: async () => state.openQuestions,
    next: async () => [],
    freezeRooms: async () => undefined,
  };

  const service = new MissionsService(
    db as never,
    missions as never,
    assignments as never,
    {} as never,
    decisions as never,
    {} as never,
    {} as never,
    runs as never,
    {} as never,
    outbox as never,
    {} as never,
    {} as never,
    {} as never,
    team as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { sourceEnv: {} } as never,
  );

  return { service, state };
}

test("REVIEWING enters RECOVERING when allocator is unreachable and auto-resumes as REVIEWING with purpose 'review' once reconciled", async () => {
  const { service, state } = createMissionsHarness();
  const actor = systemActor(ORBIT, "execution-worker", "recover:run-2");

  // Pass 1: allocator unreachable on restart -> REVIEWING transitions to RECOVERING (preserving recoveredFrom='REVIEWING').
  await service.recovering(actor, state.assignment.id, 2, "Allocator unavailable on restart.");
  assert.equal(state.assignment.state, "RECOVERING");
  assert.equal(state.assignment.data.recoveredFrom, "REVIEWING");
  assert.equal(state.openedDecisions[0]?.kind, "reconciliation");

  // Pass 2: allocator confirms sandbox gone before attempt started -> closes reconciliation, restores REVIEWING, requests 'review'.
  await service.ended(actor, state.assignment.id, 2, {
    state: "interrupted",
    detail: "Orbit Web stopped while this attempt ran.",
    stoppedFor: "reconciled",
    startedAt: null,
  });
  assert.equal(state.assignment.state, "REVIEWING");
  assert.equal(state.assignment.data.recoveredFrom, null);
  assert.equal(state.assignment.data.fence, 3);
  assert.deepEqual(state.closedDecisions, [{ dedupKey: "reconciliation:as-lead", state: "resolved" }]);
  assert.deepEqual(state.requestedRuns, [{ purpose: "review", fence: 3, wake: "reconciled after temporary sandbox interruption" }]);
});

test("an already-stuck REVIEWING assignment (production state before upgrade) self-heals immediately on unsettled replay", async () => {
  const { service, state } = createMissionsHarness({ assignment: makeAssignment({ state: "REVIEWING", fence: 2 }) });
  const actor = systemActor(ORBIT, "execution-worker", "settle-unsettled:run-2");

  await service.ended(actor, state.assignment.id, 2, {
    state: "interrupted",
    detail: "Orbit Web stopped while this attempt ran.",
    stoppedFor: "reconciled",
    startedAt: null,
  });
  assert.equal(state.assignment.state, "REVIEWING");
  assert.equal(state.assignment.data.fence, 3);
  assert.equal(state.requestedRuns.length, 1);
  assert.equal(state.requestedRuns[0]?.purpose, "review");
});

test("reconciled REVIEWING requests 'integration' when all parts already ended, or returns to WAITING_FOR_SUBORDINATES when nothing awaits review", async () => {
  const doneHarness = createMissionsHarness({
    units: [{ key: "part-1", assignmentId: "as-part", employeeId: "emp-part", employeeName: "Mai", state: "COMPLETED", dependsOn: [], handoff: null }],
  });
  await doneHarness.service.ended(systemActor(ORBIT, "execution-worker", "r1"), "as-lead", 2, { state: "interrupted", detail: "restarted", stoppedFor: "reconciled", startedAt: null });
  assert.equal(doneHarness.state.assignment.state, "REVIEWING");
  assert.equal(doneHarness.state.requestedRuns[0]?.purpose, "integration");

  const workingHarness = createMissionsHarness({
    units: [{ key: "part-1", assignmentId: "as-part", employeeId: "emp-part", employeeName: "Mai", state: "RUNNING", dependsOn: [], handoff: null }],
  });
  await workingHarness.service.ended(systemActor(ORBIT, "execution-worker", "r2"), "as-lead", 2, { state: "interrupted", detail: "restarted", stoppedFor: "reconciled", startedAt: null });
  assert.equal(workingHarness.state.assignment.state, "WAITING_FOR_SUBORDINATES");
  assert.equal(workingHarness.state.requestedRuns.length, 0);
});

test("ANSWERING enters RECOVERING and auto-resumes with purpose 'answer' (or waits if question was settled)", async () => {
  const openHarness = createMissionsHarness({
    assignment: makeAssignment({ state: "ANSWERING", fence: 4 }),
    openQuestions: [{ id: "q-1" }],
  });
  const actor = systemActor(ORBIT, "execution-worker", "ans-1");
  await openHarness.service.recovering(actor, "as-lead", 4, "Worker restarted.");
  assert.deepEqual([openHarness.state.assignment.state, openHarness.state.assignment.data.recoveredFrom], ["RECOVERING", "ANSWERING"]);
  await openHarness.service.ended(actor, "as-lead", 4, { state: "interrupted", detail: "restarted", stoppedFor: "reconciled", startedAt: null });
  assert.equal(openHarness.state.assignment.state, "ANSWERING");
  assert.equal(openHarness.state.requestedRuns[0]?.purpose, "answer");

  const settledHarness = createMissionsHarness({
    assignment: makeAssignment({ state: "RECOVERING", recoveredFrom: "ANSWERING", fence: 4 }),
    openQuestions: [],
  });
  await settledHarness.service.ended(actor, "as-lead", 4, { state: "interrupted", detail: "restarted", stoppedFor: "reconciled", startedAt: null });
  assert.equal(settledHarness.state.assignment.state, "WAITING_FOR_SUBORDINATES");
  assert.equal(settledHarness.state.requestedRuns.length, 0);
});

test("bounded pre-start auto-retry: 3rd consecutive interruption or any started run moves cleanly to BLOCKED (preserving REVIEWING) and opens Needs me", async () => {
  const loopHarness = createMissionsHarness({ consecutivePreStart: 3, assignment: makeAssignment({ state: "RECOVERING", recoveredFrom: "REVIEWING", fence: 2 }) });
  const actor = systemActor(ORBIT, "execution-worker", "loop-1");
  await loopHarness.service.ended(actor, "as-lead", 2, { state: "interrupted", detail: "Repeated crash before start.", stoppedFor: "reconciled", startedAt: null });
  assert.equal(loopHarness.state.assignment.state, "BLOCKED");
  assert.equal(loopHarness.state.assignment.data.blockedFrom, "REVIEWING");
  assert.equal(loopHarness.state.requestedRuns.length, 0);
  assert.equal(loopHarness.state.openedDecisions[0]?.kind, "blocked");

  const startedHarness = createMissionsHarness({ consecutivePreStart: 1, assignment: makeAssignment({ state: "RECOVERING", recoveredFrom: "REVIEWING", fence: 2 }) });
  await startedHarness.service.ended(actor, "as-lead", 2, { state: "interrupted", detail: "Died mid-run.", stoppedFor: "reconciled", startedAt: AT });
  assert.equal(startedHarness.state.assignment.state, "BLOCKED");
  assert.equal(startedHarness.state.assignment.data.blockedFrom, "REVIEWING");
  assert.equal(startedHarness.state.requestedRuns.length, 0);
  assert.equal(startedHarness.state.openedDecisions[0]?.kind, "blocked");
});

test("work kept apart that was stopped from outside goes on by itself, whether its attempt ran or not: twice in a row, then a person decides", async () => {
  const actor = systemActor(ORBIT, "execution-worker", "apart-1");
  // The server was stopped while it ran, or its worker died and what it had started was found and removed.
  for (const stoppedFor of [null, "reconciled"] as const) {
    const h = createMissionsHarness({ confined: true, consecutivePreStart: 2, assignment: makeAssignment({ state: "RUNNING", fence: 2 }) });
    await h.service.ended(actor, "as-lead", 2, { state: "interrupted", detail: "stopped", stoppedFor, startedAt: AT });
    assert.deepEqual([h.state.assignment.state, h.state.assignment.data.fence, h.state.requestedRuns.map((r) => r.purpose), h.state.openedDecisions], ["ASSIGNED", 3, ["recovery"], []]);
  }
  const third = createMissionsHarness({ confined: true, consecutivePreStart: 3, assignment: makeAssignment({ state: "RUNNING", fence: 2 }) });
  await third.service.ended(actor, "as-lead", 2, { state: "interrupted", detail: "stopped again", stoppedFor: null, startedAt: AT });
  assert.deepEqual([third.state.assignment.state, third.state.requestedRuns.length, third.state.openedDecisions[0]?.kind], ["BLOCKED", 0, "blocked"]);
  // What it ran into itself is not an interruption.
  const failed = createMissionsHarness({ confined: true, assignment: makeAssignment({ state: "RUNNING", fence: 2 }) });
  await failed.service.ended(actor, "as-lead", 2, { state: "failed", detail: "Out of memory", stoppedFor: null, startedAt: AT });
  assert.equal(failed.state.assignment.state, "BLOCKED");
  // Any other work that ran waits for a person, as it always did.
  const other = createMissionsHarness({ assignment: makeAssignment({ state: "RUNNING", fence: 2 }) });
  await other.service.ended(actor, "as-lead", 2, { state: "interrupted", detail: "stopped", stoppedFor: null, startedAt: AT });
  assert.deepEqual([other.state.assignment.state, other.state.requestedRuns.length], ["BLOCKED", 0]);
});

test("settleOrphaned settles CANCELLING with no active/pending run and re-requests missing runs for acting assignments", async () => {
  const cancelling = createMissionsHarness({ assignment: makeAssignment({ state: "CANCELLING", fence: 5 }), liveRuns: 0, pendingRuns: 0 });
  await cancelling.service.settleOrphaned(systemActor(ORBIT, "liveness", "cancel-1"), "as-lead", 5);
  assert.equal(cancelling.state.assignment.state, "CANCELLED");
  assert.ok(cancelling.state.outboxEvents.some((e) => e.type === "ReservationReleased"));

  const missingRun = createMissionsHarness({ assignment: makeAssignment({ state: "REVIEWING", fence: 2 }), existingFenceRun: false });
  await missingRun.service.settleOrphaned(systemActor(ORBIT, "execution-worker", "missing-1"), "as-lead", 2);
  assert.equal(missingRun.state.assignment.state, "REVIEWING");
  assert.equal(missingRun.state.assignment.data.fence, 3);
  assert.equal(missingRun.state.requestedRuns[0]?.purpose, "review");

  const stillLive = createMissionsHarness({ assignment: makeAssignment({ state: "CANCELLING", fence: 5 }), liveRuns: 1 });
  await stillLive.service.settleOrphaned(systemActor(ORBIT, "liveness", "cancel-live"), "as-lead", 5);
  assert.equal(stillLive.state.assignment.state, "CANCELLING", "never cancels prematurely while a live run exists");
});

test("RunRepository.unsettledEndedRuns queries all acting states and uses ACTIVE_OR_PENDING_RUN_STATES ('requested', never 'pending')", async () => {
  const seen: { sql: string; params: unknown[] }[] = [];
  const repo = new RunRepository({
    query: async (sql: string, params: unknown[]) => {
      seen.push({ sql, params });
      return [];
    },
  } as never);
  await repo.unsettledEndedRuns(10);
  await repo.missingRunOrphans(15, 10);
  await repo.orphanedCancelling(10);
  assert.equal(seen.length, 3);
  assert.match(seen[0]!.sql, /'ASSIGNED', 'RUNNING', 'REVIEWING', 'ANSWERING', 'RECOVERING'/);
  assert.doesNotMatch(seen[0]!.sql, /'pending'/);
  assert.deepEqual(seen[0]!.params[1], [...ACTIVE_OR_PENDING_RUN_STATES]);
  assert.ok(ACTIVE_OR_PENDING_RUN_STATES.includes("requested"));
});

test("WorkLivenessService.sweep reconciles orphaned CANCELLING, dependent QUEUED parts, and idle QUEUED employees in one pass", async () => {
  const calls: string[] = [];
  const db = {
    query: async (sql: string) => {
      if (sql.includes("a.state = 'CANCELLING'")) return [{ account_id: ORBIT, id: "as-cancel", fence: 3 }];
      if (sql.includes("a.eligible_at > now()")) {
        return [
          { account_id: ORBIT, id: "as-dep-ready" },
          { account_id: ORBIT, id: "as-dep-failed" },
        ];
      }
      if (sql.includes("NOT EXISTS") && sql.includes("workforce.reservations")) return [{ account_id: ORBIT, employee_id: "emp-idle" }];
      return [];
    },
  };
  const missions = {
    settleOrphaned: async (_actor: unknown, id: string, fence: number) => {
      calls.push(`settle:${id}:${fence}`);
    },
    reconcileQueuedPart: async (_orbit: string, id: string) => {
      calls.push(`part:${id}`);
      return id === "as-dep-ready" ? "released" : "cancelled";
    },
    claimNext: async (_orbit: string, empId: string) => {
      calls.push(`claim:${empId}`);
      return "as-claimed";
    },
  };
  const liveness = new WorkLivenessService({ sourceEnv: {} } as never, db as never, missions as never);
  const res = await liveness.sweep();
  assert.deepEqual(res, { releasedParts: 1, cancelledBlockedParts: 1, claimedEmployees: 1, settledCancelling: 1 });
  assert.deepEqual(calls, ["settle:as-cancel:3", "part:as-dep-ready", "part:as-dep-failed", "claim:emp-idle"]);
});
