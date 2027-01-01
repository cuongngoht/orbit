import assert from "node:assert/strict";
import { test } from "node:test";
import { DomainError } from "../../shared/domain.js";
import { Assignment, type Pinned } from "./assignment.js";

const AT = "2026-11-21T12:00:00.000Z";
const pinned: Pinned = { profileRevision: 1, departmentId: null, departmentName: null, execution: { runtime: "claude", connectionId: null, model: "sonnet", effort: "medium", webSearch: false, orbitPlugin: false } };

const fresh = (): Assignment =>
  Assignment.queued({
    id: "a1",
    orbitId: "o1",
    missionId: "m1",
    parentId: null,
    unitKey: "root",
    employeeId: "e1",
    brief: { goal: "Write the report", deliverables: [{ name: "report.md", required: true } as never], acceptanceCriteria: ["Has totals"], revisions: [], answers: [] },
    execution: null,
    priority: 5,
    eligibleAt: AT,
    deadline: null,
    createdBy: "owner",
    createdAt: AT,
  });

const refusedWith = (code: string) => (err: unknown) => err instanceof DomainError && err.code === code;

test("a claim holds the employee and moves the fence; a run of that fence starts it", () => {
  const a = fresh();
  assert.equal(a.state, "QUEUED");
  a.claim(pinned, AT);
  assert.equal(a.state, "ASSIGNED");
  assert.equal(a.data.fence, 1);
  assert.ok(a.holding);
  assert.throws(() => a.runStarted(0, AT), refusedWith("stale_fence"));
  a.runStarted(1, AT);
  assert.equal(a.state, "RUNNING");
  assert.deepEqual(a.pullEvents().map((e) => e.type), ["AssignmentQueued", "AssignmentClaimed", "RunStarted"]);
});

test("a handoff of the current attempt waits for review; one of a replaced attempt is refused", () => {
  const a = fresh();
  a.claim(pinned, AT);
  a.runStarted(1, AT);
  assert.throws(() => a.handoffSubmitted(1, "d1", 0, AT), refusedWith("stale_fence"));
  assert.throws(() => a.handoffSubmitted(2, "d1", 1, AT), refusedWith("handoff_revision"));
  a.handoffSubmitted(1, "d1", 1, AT);
  assert.equal(a.state, "AWAITING_ACCEPTANCE");
});

test("a revision keeps the employee, records what to change, and starts a new attempt under a new fence", () => {
  const a = fresh();
  a.claim(pinned, AT);
  a.runStarted(1, AT);
  a.handoffSubmitted(1, "d1", 1, AT);
  const fence = a.requestRevision("Add the VAT column", "owner", AT);
  assert.equal(fence, 2);
  assert.equal(a.state, "ASSIGNED");
  assert.equal(a.data.employeeId, "e1");
  assert.equal(a.data.reworkCount, 1);
  assert.deepEqual(a.data.brief.revisions.map((r) => r.criteria), ["Add the VAT column"]);
  assert.ok(a.holding);
});

test("an acceptance completes it once and releases the employee; nothing else can be accepted", () => {
  const a = fresh();
  assert.throws(() => a.accept(1, "owner", AT), refusedWith("invalid_transition"));
  a.claim(pinned, AT);
  a.runStarted(1, AT);
  a.handoffSubmitted(1, "d1", 1, AT);
  assert.throws(() => a.accept(0, "owner", AT), refusedWith("stale_handoff"));
  a.pullEvents();
  a.accept(1, "owner", AT);
  assert.equal(a.state, "COMPLETED");
  assert.equal(a.holding, false);
  assert.deepEqual(a.pullEvents().map((e) => e.type), ["AssignmentAccepted", "ReservationReleased"]);
  assert.throws(() => a.accept(1, "owner", AT), refusedWith("invalid_transition"));
});

test("work kept apart lets go of its employee when it hands in: what its owner decides holds nobody, and sent back it waits its turn", () => {
  const handedIn = (): Assignment => {
    const a = fresh();
    a.claim(pinned, AT);
    a.runStarted(1, AT);
    a.pullEvents();
    a.handoffSubmitted(1, "d1", 1, AT, true);
    return a;
  };
  const taken = handedIn();
  assert.deepEqual([taken.state, taken.holding], ["AWAITING_ACCEPTANCE", false]);
  assert.deepEqual(taken.pullEvents().map((e) => [e.type, e.payload.outcome]), [["HandoffSubmitted", undefined], ["ReservationReleased", "handed_in"]]);
  // They are let go once.
  taken.accept(1, "owner", AT);
  assert.deepEqual(taken.pullEvents().map((e) => e.type), ["AssignmentAccepted"]);
  const cancelled = handedIn();
  cancelled.pullEvents();
  cancelled.cancel(false, "not needed", AT);
  assert.deepEqual(cancelled.pullEvents().map((e) => e.type), ["AssignmentCancelled"]);
  // Paused while it waits, it holds nobody either, and waits again.
  const paused = handedIn();
  paused.pause("", AT);
  assert.equal(paused.holding, false);
  assert.equal(paused.resume(AT), null);
  assert.deepEqual([paused.state, paused.holding], ["AWAITING_ACCEPTANCE", false]);
  // Sent back: its employee may be at something else by now.
  const back = handedIn();
  back.pullEvents();
  assert.equal(back.requestRevision("Say which test", "owner", AT), null);
  assert.deepEqual([back.state, back.holding, back.data.fence, back.data.brief.revisions.map((r) => r.criteria)], ["QUEUED", false, 1, ["Say which test"]]);
  assert.deepEqual(back.pullEvents().map((e) => e.type), ["RevisionRequested", "AssignmentQueued"]);
  back.claim(pinned, AT);
  assert.deepEqual([back.state, back.holding, back.data.fence], ["ASSIGNED", true, 2]);
  assert.throws(() => back.handoffSubmitted(2, "d2", 1, AT), refusedWith("stale_fence"));
});

test("what its employee began by itself is theirs without holding them: claimed, revised, paused and cancelled like any work, and letting go of nobody", () => {
  const own = (): Assignment => Assignment.queued({ ...fresh().data, apart: true });
  const claimed = (): Assignment => {
    const a = own();
    a.claim(pinned, AT);
    a.pullEvents();
    return a;
  };
  const a = claimed();
  assert.deepEqual([a.state, a.claimed, a.holding, a.data.fence], ["ASSIGNED", true, false, 1]);
  a.runStarted(1, AT);
  // An attempt that came to nothing is followed by another, as of any work.
  a.recovering("worker gone", AT);
  assert.deepEqual([a.recovered(AT), a.state], [2, "ASSIGNED"]);
  a.runStarted(2, AT);
  a.pullEvents();
  a.handoffSubmitted(1, "d1", 2, AT, true);
  assert.deepEqual([a.state, a.claimed, a.holding], ["AWAITING_ACCEPTANCE", false, false]);
  assert.deepEqual(a.pullEvents().map((e) => e.type), ["HandoffSubmitted"], "nobody was held, so nobody is let go");
  assert.equal(a.requestRevision("Say which test", "owner", AT), null);
  assert.deepEqual([a.state, a.data.apart], ["QUEUED", true]);
  a.claim(pinned, AT);
  a.runStarted(3, AT);
  a.handoffSubmitted(2, "d2", 3, AT, true);
  a.pullEvents();
  a.accept(2, "owner", AT);
  assert.deepEqual(a.pullEvents().map((e) => e.type), ["AssignmentAccepted"]);
  const stopped = claimed();
  stopped.runStarted(1, AT);
  stopped.pause("They are away", AT);
  assert.deepEqual([stopped.state, stopped.claimed, stopped.holding], ["PAUSED", true, false]);
  stopped.pullEvents();
  stopped.cancel(false, "not needed", AT);
  assert.deepEqual(stopped.pullEvents().map((e) => e.type), ["AssignmentCancelled"]);
});

test("a person who hands over what somebody began by themselves gives it to the next one: it is ordinary work from then on, and holds them", () => {
  const a = Assignment.queued({ ...fresh().data, apart: true });
  a.claim(pinned, AT);
  a.runStarted(1, AT);
  a.block("It cannot reach the repository", "owner", AT);
  a.pullEvents();
  assert.equal(a.handOver({ employeeId: "e2", pinned }, AT), "e1");
  assert.deepEqual([a.data.employeeId, a.data.apart, a.holding, a.data.fence], ["e2", false, true, 2]);
  assert.deepEqual(a.pullEvents().map((e) => e.type), ["AssignmentHandedOver"], "its former holder was not held");
});

test("cancelling a running assignment waits for its run to stop; a queued one ends at once", () => {
  const running = fresh();
  running.claim(pinned, AT);
  running.runStarted(1, AT);
  running.cancel(true, "no longer needed", AT);
  assert.equal(running.state, "CANCELLING");
  assert.ok(running.holding);
  running.cancelled(AT);
  assert.equal(running.state, "CANCELLED");
  const queued = fresh();
  queued.cancel(false, "", AT);
  assert.equal(queued.state, "CANCELLED");
  assert.equal(queued.pullEvents().some((e) => e.type === "ReservationReleased"), false);
});

test("a question blocks it on information; the answer is added to the brief and a new attempt runs", () => {
  const a = fresh();
  a.claim(pinned, AT);
  a.runStarted(1, AT);
  a.block("Which quarter?", "information", AT);
  assert.equal(a.state, "BLOCKED");
  const fence = a.unblock(AT, { question: "Which quarter?", answer: "Q3" });
  assert.equal(fence, 2);
  assert.deepEqual(a.data.brief.answers.map((x) => x.answer), ["Q3"]);
});

test("pausing moves the fence (the running attempt's result is refused); resuming starts a new attempt", () => {
  const a = fresh();
  a.claim(pinned, AT);
  a.runStarted(1, AT);
  a.pause("lunch", AT);
  assert.equal(a.state, "PAUSED");
  assert.throws(() => a.handoffSubmitted(1, "d", 1, AT), refusedWith("invalid_transition"));
  assert.equal(a.resume(AT), 3);
  assert.equal(a.state, "ASSIGNED");
});

test("a lead: delegating ends its attempt (it waits for its team, its tools closed), at most replanLimit plans; woken to review or to answer, then waiting again", () => {
  const a = fresh();
  a.claim(pinned, AT);
  a.runStarted(1, AT);
  assert.equal(a.acting(1), true);
  a.delegated(1, 2, AT);
  assert.equal(a.state, "WAITING_FOR_SUBORDINATES");
  assert.equal(a.acting(1), false, "an attempt that delegated has ended its work");
  const answering = a.answering(AT);
  assert.equal(a.state, "ANSWERING");
  assert.equal(a.acting(answering), true);
  a.waitForTeam(AT);
  a.reviewing(AT);
  a.delegated(a.data.fence, 1, AT);
  a.reviewing(AT);
  a.delegated(a.data.fence, 1, AT);
  assert.equal(a.data.planCount, 3);
  a.reviewing(AT);
  assert.throws(() => a.delegated(a.data.fence, 1, AT), refusedWith("replan_limit"));
});

test("a question blocks the asker (its attempt ends), at most questionLimit of them; the answer resumes it once, to the state it left", () => {
  const a = fresh();
  a.claim(pinned, AT);
  a.runStarted(1, AT);
  a.asked("Global or Southeast Asia?", "lead", 1, AT);
  assert.equal(a.state, "BLOCKED");
  assert.equal(a.acting(1), false);
  assert.throws(() => a.asked("Again?", "lead", 1, AT), refusedWith("stale_fence"));
  const fence = a.unblock(AT, { question: "Global or Southeast Asia?", answer: "Southeast Asia" });
  assert.equal(a.state, "ASSIGNED");
  assert.equal(a.data.brief.answers.length, 1);
  assert.throws(() => a.unblock(AT, null), refusedWith("invalid_transition"), "resumed once");
  a.runStarted(fence, AT);
  a.asked("Q2?", "lead", fence, AT);
  a.unblock(AT, { question: "Q2?", answer: "A2" });
  a.runStarted(a.data.fence, AT);
  a.asked("Q3?", "lead", a.data.fence, AT);
  a.unblock(AT, { question: "Q3?", answer: "A3" });
  a.runStarted(a.data.fence, AT);
  assert.throws(() => a.asked("Q4?", "lead", a.data.fence, AT), refusedWith("question_limit"));
});

test("a pause returns to the state it left: a lead waiting for its team waits again, with nothing to run", () => {
  const a = fresh();
  a.claim(pinned, AT);
  a.runStarted(1, AT);
  a.delegated(1, 1, AT);
  a.pause("a person looks", AT);
  assert.equal(a.state, "PAUSED");
  assert.equal(a.resume(AT), null);
  assert.equal(a.state, "WAITING_FOR_SUBORDINATES");
  // It says again why it waits and for whom -- not the pause's words.
  assert.deepEqual([a.data.reason, a.data.waitingOn], ["1 part(s) given to the team", "team"]);
});

test("a part paused while it waits for its lead's answer waits for its lead again once resumed -- never for the owner", () => {
  const a = fresh();
  a.claim(pinned, AT);
  a.runStarted(1, AT);
  a.asked("Which quarter?", "lead", 1, AT);
  a.pause("a person looks", AT);
  assert.deepEqual([a.data.reason, a.data.waitingOn], ["a person looks", "owner"]);
  assert.equal(a.resume(AT), null);
  assert.deepEqual([a.state, a.data.reason, a.data.waitingOn, a.data.pausedReason, a.data.pausedWaitingOn], ["BLOCKED", "Which quarter?", "lead", null, null]);
  const fence = a.unblock(AT, { question: "Which quarter?", answer: "The third." });
  assert.deepEqual([a.state, fence], ["ASSIGNED", a.data.fence]);
});

test("rework is bounded: the sixth revision of one hand-in is refused", () => {
  const a = fresh();
  a.claim(pinned, AT);
  for (let i = 1; i <= 5; i += 1) {
    a.runStarted(a.data.fence, AT);
    a.handoffSubmitted(i, `d${i}`, a.data.fence, AT);
    a.requestRevision(`change ${i}`, "owner", AT);
  }
  a.runStarted(a.data.fence, AT);
  a.handoffSubmitted(6, "d6", a.data.fence, AT);
  assert.throws(() => a.requestRevision("again", "owner", AT), refusedWith("rework_limit"));
});

test("recovery preserves REVIEWING and ANSWERING across RECOVERING, BLOCKED, PAUSED, runStarted and reattempt", () => {
  // REVIEWING -> RECOVERING -> recovered -> REVIEWING
  const rev = fresh();
  rev.claim(pinned, AT);
  rev.runStarted(1, AT);
  rev.delegated(1, 1, AT);
  const f1 = rev.reviewing(AT);
  assert.equal(rev.state, "REVIEWING");
  rev.recovering("allocator unreachable", AT);
  assert.deepEqual([rev.state, rev.data.recoveredFrom, rev.data.waitingOn], ["RECOVERING", "REVIEWING", "reconciliation"]);
  const f2 = rev.recovered(AT);
  assert.deepEqual([rev.state, rev.data.recoveredFrom, f2], ["REVIEWING", null, f1 + 1]);

  // REVIEWING -> RECOVERING -> BLOCKED -> unblock -> REVIEWING (never collapsed to ASSIGNED)
  rev.recovering("allocator unreachable again", AT);
  rev.block("interrupted after 3 tries", "owner", AT);
  assert.deepEqual([rev.state, rev.data.blockedFrom, rev.data.recoveredFrom], ["BLOCKED", "REVIEWING", null]);
  rev.unblock(AT, null);
  assert.equal(rev.state, "REVIEWING");

  // ANSWERING -> RECOVERING -> pause -> resume -> ANSWERING
  const ans = fresh();
  ans.claim(pinned, AT);
  ans.runStarted(1, AT);
  ans.delegated(1, 1, AT);
  ans.answering(AT);
  ans.recovering("worker gone", AT);
  assert.deepEqual([ans.state, ans.data.recoveredFrom], ["RECOVERING", "ANSWERING"]);
  ans.pause("owner pause", AT);
  assert.deepEqual([ans.state, ans.data.pausedFrom, ans.data.recoveredFrom], ["PAUSED", "ANSWERING", null]);
  ans.resume(AT);
  assert.equal(ans.state, "ANSWERING");

  // ANSWERING -> RECOVERING -> waitForTeam -> WAITING_FOR_SUBORDINATES
  ans.recovering("worker gone", AT);
  ans.waitForTeam(AT);
  assert.deepEqual([ans.state, ans.data.recoveredFrom], ["WAITING_FOR_SUBORDINATES", null]);

  // REVIEWING -> RECOVERING -> runStarted -> stays REVIEWING (never overwritten to RUNNING)
  const lateStart = fresh();
  lateStart.claim(pinned, AT);
  lateStart.runStarted(1, AT);
  lateStart.delegated(1, 1, AT);
  const rf = lateStart.reviewing(AT);
  lateStart.recovering("transient", AT);
  lateStart.runStarted(rf, AT);
  assert.deepEqual([lateStart.state, lateStart.data.recoveredFrom], ["REVIEWING", null]);

  // reattempt works from RUNNING (→ ASSIGNED), REVIEWING (→ REVIEWING), ANSWERING (→ ANSWERING), RECOVERING
  const work = fresh();
  work.claim(pinned, AT);
  work.runStarted(1, AT);
  const wf = work.reattempt(AT);
  assert.deepEqual([work.state, wf], ["ASSIGNED", 2]);
  const lf = lateStart.reattempt(AT);
  assert.deepEqual([lateStart.state, lf], ["REVIEWING", rf + 1]);
});
