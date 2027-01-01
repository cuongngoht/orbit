// What an employee is doing now, from records only: held work is never "working" without a live run, a lead reviewing
// its team is executing only while its review runs, a CEO answering in CEO Chat is executing, every wait says why and
// for whom, and readiness says it in the claim path's words.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { AssignmentState, RunState } from "@orbit-web/contracts";
import { notReadyReasonOf, operationalStatusOf, type AttemptFacts, type HeldFacts, type OperationalFacts, type ReadinessFacts } from "./operational-status.js";

const AT = "2026-12-03T08:00:00.000Z";
const NOW = Date.parse("2026-12-03T09:00:00.000Z");
const ready: ReadinessFacts = { name: "Minh", employment: "active", expiresAt: null, sandbox: { state: "READY", reason: null }, unresolved: [], connection: { ready: true, reason: null } };
const LEAD = { employeeId: "e-lead", name: "Mai" };

const held = (state: AssignmentState, o: Partial<HeldFacts> = {}): HeldFacts => ({ assignmentId: "as-1", missionId: "m-1", state, waitingOn: null, reason: null, part: false, lead: null, openParts: [], decisionId: null, updatedAt: AT, ...o });
const attempt = (state: RunState, o: Partial<AttemptFacts> = {}): AttemptFacts => ({ id: "run-1", state, waitingCode: null, waitingReason: null, waitingSince: null, requestedAt: AT, startedAt: null, ...o });
const facts = (o: Partial<OperationalFacts> = {}): OperationalFacts => ({ readiness: ready, held: null, attempt: null, conversation: null, queue: { claimable: 0, gated: 0 }, ...o });
const status = (o: Partial<OperationalFacts> = {}) => operationalStatusOf(facts(o), NOW);

describe("the operational state", () => {
  test("held work is executing only while an attempt of it is live, whatever the assignment's state says", () => {
    for (const s of ["starting", "running", "unknown"] as const) {
      const r = status({ held: held("RUNNING"), attempt: attempt(s) });
      assert.equal(r.state, "executing", s);
      assert.deepEqual(r.activity, { kind: "work", runId: "run-1", since: AT });
      assert.equal(r.label, "working");
    }
    for (const s of ["ASSIGNED", "RUNNING"] as const) {
      const requested = status({ held: held(s), attempt: attempt("requested") });
      assert.equal(requested.state, "waiting", `${s} with its attempt only requested is not working`);
      assert.equal(requested.waiting?.reason, "queued_admission");
      assert.notEqual(requested.label, "working");
      const ended = status({ held: held(s), attempt: attempt("succeeded") });
      assert.deepEqual([ended.state, ended.waiting?.reason, ended.waiting?.responsible], ["waiting", "between_attempts", { kind: "orbit" }]);
      const none = status({ held: held(s) });
      assert.equal(none.waiting?.reason, "between_attempts");
    }
  });

  test("execution is counted from the attempt's start, never from when it was asked for", () => {
    const r = status({ held: held("RUNNING"), attempt: attempt("running", { startedAt: "2026-12-03T08:57:00.000Z" }) });
    assert.equal(r.activity?.since, "2026-12-03T08:57:00.000Z");
  });

  test("an attempt waiting for resources says its admission code and words, and who decides an unschedulable one", () => {
    const w = status({ held: held("ASSIGNED"), attempt: attempt("waiting_for_resources", { waitingCode: "host_cpu", waitingReason: "The host's employee CPU is in use.", waitingSince: "2026-12-03T08:30:00.000Z" }) });
    assert.deepEqual(w.waiting, { reason: "queued_admission", responsible: { kind: "capacity", code: "host_cpu" }, since: "2026-12-03T08:30:00.000Z", detail: "The host's employee CPU is in use." });
    const behind = status({ held: held("ASSIGNED"), attempt: attempt("waiting_for_resources", { waitingCode: "employee_running" }) });
    assert.equal(behind.waiting?.reason, "employee_running");
    // A new attempt asked for while the assignment's previous one is still stopping waits for that one (0.8.2).
    const previous = status({ held: held("ASSIGNED"), attempt: attempt("waiting_for_resources", { waitingCode: "previous_attempt" }) });
    assert.deepEqual([previous.state, previous.waiting?.reason, previous.waiting?.responsible, previous.label], ["waiting", "previous_attempt", { kind: "orbit" }, "waiting_resources"]);
    // Its employee's accepted work has not reached the desk (0.8.2): kept for the owner, who answers in Needs me, or
    // still being published, which Orbit does.
    const kept = status({ held: held("ASSIGNED"), attempt: attempt("waiting_for_resources", { waitingCode: "desk_kept" }), deskDecisionId: "d-desk" });
    assert.deepEqual([kept.state, kept.waiting?.reason, kept.waiting?.responsible, kept.label], ["waiting", "desk_publication", { kind: "owner", decisionId: "d-desk" }, "waiting_resources"]);
    const publishing = status({ held: held("ASSIGNED"), attempt: attempt("waiting_for_resources", { waitingCode: "desk_publishing" }) });
    assert.deepEqual([publishing.waiting?.reason, publishing.waiting?.responsible], ["desk_publication", { kind: "orbit" }]);
    const never = status({ held: held("ASSIGNED", { decisionId: "d-9" }), attempt: attempt("unschedulable", { waitingReason: "Needs 9 vCPU." }) });
    assert.deepEqual([never.waiting?.reason, never.waiting?.responsible], ["unschedulable", { kind: "owner", decisionId: "d-9" }]);
  });

  test("a lead reviewing or answering its team executes only while that attempt runs; otherwise it waits for one", () => {
    const reviewing = status({ held: held("REVIEWING"), attempt: attempt("running") });
    assert.deepEqual([reviewing.state, reviewing.activity?.kind], ["executing", "review"]);
    const answering = status({ held: held("ANSWERING"), attempt: attempt("starting") });
    assert.equal(answering.activity?.kind, "answer");
    const queued = status({ held: held("REVIEWING"), attempt: attempt("waiting_for_resources", { waitingCode: "concurrency" }) });
    assert.deepEqual([queued.state, queued.waiting?.reason, queued.label], ["waiting", "queued_admission", "waiting_resources"]);
  });

  test("a part handed in waits for its LEAD, a root for the owner; a lead with parts open waits for its team", () => {
    const part = status({ held: held("AWAITING_ACCEPTANCE", { part: true, lead: LEAD }) });
    assert.deepEqual(part.waiting?.responsible, { kind: "employee", employeeId: "e-lead", name: "Mai" });
    assert.equal(part.waiting?.reason, "manager_review");
    const root = status({ held: held("AWAITING_ACCEPTANCE", { decisionId: "d-1" }) });
    assert.deepEqual([root.waiting?.reason, root.waiting?.responsible], ["owner_acceptance", { kind: "owner", decisionId: "d-1" }]);
    const team = status({ held: held("WAITING_FOR_SUBORDINATES", { openParts: [{ employeeId: "e-2", name: "Oanh" }] }) });
    assert.deepEqual([team.waiting?.reason, team.waiting?.responsible], ["subordinates", { kind: "team", employees: [{ employeeId: "e-2", name: "Oanh" }] }]);
    assert.equal(team.label, "waiting_team");
    const handedIn = status({ held: held("WAITING_FOR_SUBORDINATES", { openParts: [] }) });
    assert.deepEqual([handedIn.waiting?.reason, handedIn.waiting?.responsible], ["between_attempts", { kind: "orbit" }], "a team that has handed in is not waited for: Orbit wakes its lead");
  });

  test("a block says whom it waits for: its lead's answer, the owner's answer, or the owner's decision on a failed attempt", () => {
    const toLead = status({ held: held("BLOCKED", { waitingOn: "lead", part: true, lead: LEAD, reason: "Which quarter?" }) });
    assert.deepEqual([toLead.waiting?.reason, toLead.waiting?.responsible, toLead.waiting?.detail], ["information_lead", { kind: "employee", ...LEAD }, "Which quarter?"]);
    const toOwner = status({ held: held("BLOCKED", { waitingOn: "information", decisionId: "d-2" }) });
    assert.deepEqual([toOwner.waiting?.reason, toOwner.waiting?.responsible], ["information_owner", { kind: "owner", decisionId: "d-2" }]);
    const failed = status({ held: held("BLOCKED", { waitingOn: "owner", decisionId: "d-3" }) });
    assert.deepEqual([failed.waiting?.reason, failed.label], ["failed_attempt", "waiting_info"]);
  });

  test("a pause, a recovery or a cancellation with its attempt still alive is a wait, never execution", () => {
    assert.deepEqual([status({ held: held("PAUSED"), attempt: attempt("running") }).waiting?.reason, status({ held: held("PAUSED"), attempt: attempt("running") }).state], ["paused", "waiting"]);
    assert.equal(status({ held: held("RECOVERING"), attempt: attempt("unknown") }).waiting?.reason, "recovering");
    assert.equal(status({ held: held("CANCELLING"), attempt: attempt("running") }).waiting?.reason, "cancelling");
  });

  test("a suspension shows before the held work it stops", () => {
    const r = status({ readiness: { ...ready, employment: "suspended" }, held: held("RUNNING"), attempt: attempt("requested") });
    assert.deepEqual([r.state, r.waiting?.reason, r.waiting?.responsible], ["waiting", "suspended", { kind: "owner", decisionId: null }]);
  });

  test("an answer in CEO Chat is execution; one waiting to be admitted is a wait, with nothing held", () => {
    const answering = status({ conversation: { id: "cr-1", state: "running", since: AT, waitingReason: null } });
    assert.deepEqual([answering.state, answering.activity], ["executing", { kind: "conversation", runId: "cr-1", since: AT }]);
    const pending = status({ conversation: { id: "cr-1", state: "waiting", since: AT, waitingReason: "The account already runs 1 of its 1 concurrent attempts." } });
    assert.deepEqual([pending.state, pending.waiting?.reason], ["waiting", "queued_admission"]);
    const both = status({ held: held("ASSIGNED"), attempt: attempt("requested"), conversation: { id: "cr-1", state: "starting", since: AT, waitingReason: null } });
    assert.equal(both.activity?.kind, "conversation");
    // (0.9.1) What its AI is asked about something one of its responsibilities found is no answer in CEO Chat.
    const reading = status({ conversation: { id: "cr-2", state: "running", since: AT, waitingReason: null, reading: true } });
    assert.deepEqual([reading.state, reading.activity, reading.availability], ["executing", { kind: "reading", runId: "cr-2", since: AT }, "available"]);
  });

  test("an employee answering in CEO Chat whose claim path would refuse work is never called available", () => {
    const signedOut = { ...ready, connection: { ready: false, reason: "it is signed out" } };
    for (const state of ["running", "waiting"] as const) {
      const r = status({ readiness: signedOut, conversation: { id: "cr-1", state, since: AT, waitingReason: null } });
      assert.deepEqual([r.availability, r.notReadyReason], ["ineligible", notReadyReasonOf(signedOut, NOW)], state);
    }
    assert.equal(status({ conversation: { id: "cr-1", state: "running", since: AT, waitingReason: null } }).availability, "available");
  });

  test("nothing held: available, or not ready in the claim path's words", () => {
    assert.deepEqual([status().state, status().label, status().availability], ["available", "ready", "available"]);
    const cases: [Partial<ReadinessFacts>, RegExp][] = [
      [{ employment: "candidate" }, /hired but not started/],
      [{ employment: "suspended" }, /is suspended: only an employee on trial or active takes work/],
      [{ expiresAt: "2026-12-03T08:59:00.000Z" }, /engagement as an assistant ended/],
      [{ sandbox: null }, /being prepared\.$/],
      [{ sandbox: { state: "PROVISIONING", reason: "Applying new storage quotas." } }, /being prepared: Applying new storage quotas\.$/],
      [{ sandbox: { state: "FAILED", reason: "disk full" } }, /could not be prepared: disk full/],
      [{ unresolved: ["model"] }, /leaves its model to its department or company/],
      [{ connection: { ready: false, reason: "it is signed out" } }, /AI connection cannot run work now: it is signed out/],
    ];
    for (const [change, says] of cases) {
      const r = status({ readiness: { ...ready, ...change } });
      assert.equal(r.state, "not_ready");
      assert.match(r.notReadyReason ?? "", says);
      assert.equal(notReadyReasonOf({ ...ready, ...change }, NOW), r.notReadyReason);
    }
  });

  test("a connection that cannot run is a warning beside held work, never instead of its state", () => {
    const r = status({ readiness: { ...ready, connection: { ready: false, reason: "it is signed out" } }, held: held("RUNNING"), attempt: attempt("running") });
    assert.equal(r.state, "executing");
    assert.match(r.connectionWarning ?? "", /signed out/);
  });

  test("the queue and whether the held work is a part travel with the state", () => {
    const r = status({ held: held("RUNNING", { part: true, lead: LEAD }), attempt: attempt("running"), queue: { claimable: 2, gated: 1 } });
    assert.deepEqual([r.part, r.queue], [true, { claimable: 2, gated: 1 }]);
  });
});
