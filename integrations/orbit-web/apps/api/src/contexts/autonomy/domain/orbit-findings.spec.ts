import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { usualAutonomySettings, type StandingCondition } from "@orbit-web/contracts";
import {
  approvalsToDo, happened, heardAs, HEARD_TYPES, objectivesToDo, onlyOf, ORBIT_TYPES, overNumber, questionsToDo, requirementsToDo, standingWork, TOLD_BY, workToDo,
  type ApprovalFact, type Happening, type Known, type ObjectiveFact, type QuestionFact, type RequirementFact, type WorkFact,
} from "./orbit-findings.js";

const NOW = Date.parse("2027-01-04T02:00:00Z");
const HOUR = 3_600_000;
const at = (hours: number): string => new Date(NOW + hours * HOUR).toISOString();
const WORKS = usualAutonomySettings("Asia/Ho_Chi_Minh");
const FOR = { id: "me", employeeId: "tam", kind: "investigate" as const, now: NOW };
const NOBODY: WorkFact["origin"] = { kind: null, ref: null, employeeId: null, work: null, workers: [] };
const of = (ref: string, employeeId = "mai", work = "investigate"): WorkFact["origin"] => ({ kind: "responsibility", ref, employeeId, work, workers: [employeeId] });

const work = (over: Partial<WorkFact> = {}): WorkFact => ({
  assignmentId: "a1", root: true, state: "RUNNING", waitingOn: null, reason: null, missionId: "m1", title: "Compare two suppliers", missionState: "open", priority: 5, deadline: null, employee: "Tam", department: "Engineering",
  origin: NOBODY, causalDepth: 0, correlationId: null, handedIn: null, movedAt: at(-1), ...over,
});
const waiting = (over: Partial<WorkFact> = {}): WorkFact => work({ state: "AWAITING_ACCEPTANCE", handedIn: { revision: 2, at: at(-5) }, ...over });
const question: QuestionFact = { id: "q1", question: "Which\n  of the two?", askedAt: at(-3), open: true, missionId: "m1", mission: "Compare two suppliers", employee: "Tam", department: null, origin: NOBODY, causalDepth: 1, correlationId: null };
const objective: ObjectiveFact = { id: "o1", title: "Ship on time", state: "active", status: "at_risk", targetAt: at(72), employee: "Mai", department: "Engineering" };
const requirement: RequirementFact = { id: "11111111-0000-4000-8000-000000000000", revision: 3, objective: "Refunds round up", acceptedAt: at(-2) };
const approval: ApprovalFact = { id: "apr-abcdefghij", action: "email.send", summary: "Send a mail", state: "granted", requestedAt: at(-1), employee: null };
const known = (over: Partial<Record<keyof Known, unknown[]>> = {}): Known => ({
  work: new Map(((over.work ?? []) as WorkFact[]).map((w) => [w.assignmentId, w])), missions: new Map(((over.missions ?? []) as WorkFact[]).map((w) => [w.missionId, w])), questions: new Map([[question.id, question]]),
  objectives: new Map([[objective.id, objective]]), requirements: new Map([[requirement.id, requirement]]), approvals: new Map([[approval.id, approval]]),
});
const line = (type: string, aggregateId: string, over: Partial<Happening> = {}): Happening => ({ seq: "7", type, aggregateId, aggregateVersion: 4, correlationId: "c", missionId: null, payload: {}, at: at(0), ...over });
const names = (lines: Happening[], k = known()): string[] => happened(lines, k, FOR).map((f) => `${f.what} ${f.subject} ${f.round}`);

describe("what happened in the office, as something found", () => {
  test("each kind of it is one thing by its own id, and a round of it", () => {
    assert.deepEqual(names([line("MissionCompleted", "m1")], known({ missions: [work({ missionState: "completed", state: "COMPLETED" })] })), ["orbit.mission_completed orbit:mission:m1 completed"]);
    assert.deepEqual(names([line("HandoffSubmitted", "a1", { payload: { revision: 2 } })], known({ work: [waiting()] })), ["orbit.result_submitted orbit:assignment:a1 hand-in-2"]);
    assert.deepEqual(names([line("ClarificationRequested", "q1")]), ["orbit.question_asked orbit:question:q1 1"]);
    assert.deepEqual(names([line("ClarificationRequested", "q1"), line("ClarificationEscalated", "q1", { seq: "9" })]), ["orbit.question_asked orbit:question:q1 1"], "one that moved up is the same one");
    assert.deepEqual(names([line("AssignmentBlocked", "a1")], known({ work: [work({ state: "BLOCKED", waitingOn: "reconciliation" })] })), ["orbit.work_blocked orbit:assignment:a1 blocked-4"]);
    assert.deepEqual(names([line("FactoryVerificationSettled", "x", { missionId: "m1", payload: { orderId: "o9", candidateTree: "abc", verdict: "FAIL" } })], known({ missions: [work()] })), ["orbit.verification_failed orbit:order:o9 abc"]);
    assert.deepEqual(names([line("ApprovalGranted", "x", { payload: { approvalId: approval.id } })]), [`orbit.approval_granted orbit:approval:${approval.id} 1`]);
    assert.deepEqual(names([line("FactoryRequirementAccepted", requirement.id)]), [`orbit.requirement_accepted orbit:requirement:${requirement.id} revision-3`]);
    assert.deepEqual(names([line("ObjectiveChanged", "o1", { seq: "31" })]), ["orbit.objective_changed orbit:objective:o1 31"]);
  });

  test("what is not so any more, or is nobody's to know here, is not found", () => {
    assert.deepEqual(names([line("HandoffSubmitted", "a1", { payload: { revision: 1 } })], known({ work: [waiting()] })), [], "a later hand-in waits");
    assert.deepEqual(names([line("HandoffSubmitted", "a1", { payload: { revision: 2 } })], known({ work: [work({ state: "COMPLETED", handedIn: { revision: 2, at: at(-5) } })] })), [], "it was accepted");
    assert.deepEqual(names([line("AssignmentBlocked", "a1")], known({ work: [work({ state: "BLOCKED", waitingOn: "lead" })] })), [], "a question is found as a question");
    assert.deepEqual(names([line("AssignmentBlocked", "a1")], known({ work: [work()] })), []);
    assert.deepEqual(names([line("FactoryVerificationSettled", "x", { missionId: "m1", payload: { orderId: "o9", candidateTree: "abc", verdict: "PASS" } })], known({ missions: [work()] })), []);
    assert.deepEqual(names([line("MissionCompleted", "other"), line("SomethingElse", "m1")]), []);
  });

  test("the newest round of a thing only, and how far it is from a person", () => {
    const lines = [line("AssignmentBlocked", "a1", { seq: "1", aggregateVersion: 3 }), line("ObjectiveChanged", "o1", { seq: "2" }), line("AssignmentBlocked", "a1", { seq: "3", aggregateVersion: 7, correlationId: "later" })];
    const found = happened(lines, known({ work: [work({ state: "BLOCKED", causalDepth: 2 })] }), FOR);
    assert.deepEqual(found.map((f) => [f.subject, f.round, f.entry, f.correlationId, f.causalDepth]), [["orbit:objective:o1", "2", "2", "c", 1], ["orbit:assignment:a1", "blocked-7", "3", "later", 3]]);
  });

  test("had it been watched: each round of it, with when it was told, also where that is over by now", () => {
    const replay = { ...FOR, replay: true as const };
    const every = (lines: Happening[], k: Known): unknown[] => happened(lines, k, replay).map((f) => [f.subject, f.round, f.toldAt]);
    const lines = [line("AssignmentBlocked", "a1", { seq: "1", aggregateVersion: 3, at: at(-3) }), line("AssignmentBlocked", "a1", { seq: "3", aggregateVersion: 7, at: at(-1) })];
    assert.deepEqual(every(lines, known({ work: [work({ state: "RUNNING" })] })), [["orbit:assignment:a1", "blocked-3", at(-3)], ["orbit:assignment:a1", "blocked-7", at(-1)]], "it goes on again");
    assert.deepEqual(names(lines, known({ work: [work({ state: "RUNNING" })] })), []);
    const handed = [1, 2].map((revision) => line("HandoffSubmitted", "a1", { payload: { revision }, at: at(-revision) }));
    assert.deepEqual(every(handed, known({ work: [work({ state: "COMPLETED", handedIn: { revision: 2, at: at(-2) } })] })), [["orbit:assignment:a1", "hand-in-1", at(-1)], ["orbit:assignment:a1", "hand-in-2", at(-2)]]);
    assert.deepEqual(every([line("HandoffSubmitted", "gone", { payload: { revision: 1 } })], known()), [], "and what nobody knows here is not there either");
  });

  test("its own work says so, and what its work is called is the mission's name and no more", () => {
    const [own] = happened([line("MissionCompleted", "m1")], known({ missions: [work({ missionState: "completed", origin: of("me") })] }), FOR);
    assert.deepEqual([own?.facts.ownWork, own?.facts.state, own?.reference], [true, "completed", "Compare two suppliers"]);
    const [others] = happened([line("MissionCompleted", "m1")], known({ missions: [work({ missionState: "completed", origin: of("another") })] }), FOR);
    assert.equal(others?.facts.ownWork, undefined);
    const [samekind] = happened([line("MissionCompleted", "m1")], known({ missions: [work({ missionState: "completed", origin: of("another", "tam") })] }), FOR);
    assert.equal(samekind?.facts.ownWork, true, "what its employee's other responsibility of the same kind did is its own as well");
    const [asked] = happened([line("ClarificationRequested", "q1")], known(), FOR);
    assert.deepEqual([asked?.title, asked?.reference, asked?.facts], ["Which of the two?", "Compare two suppliers", { state: "open", employee: "Tam", hours: 3, mission: "m1" }]);
  });

  test("what came of work that began by itself goes by what that came of", () => {
    const [chained] = happened([line("MissionCompleted", "m1")], known({ missions: [work({ missionState: "completed", origin: of("another"), causalDepth: 1, correlationId: "the-issue" })] }), FOR);
    assert.deepEqual([chained?.correlationId, chained?.causalDepth], ["the-issue", 2]);
    const waits: StandingCondition = { kind: "review_waiting", hours: 5 };
    assert.deepEqual([waiting({ correlationId: "the-issue" }), waiting()].map((w) => standingWork(waits as never, [w], WORKS, FOR)[0]?.correlationId), ["the-issue", "mission:m1"]);
  });

  test("whoever listens to one of them is named by what is written down", () => {
    assert.deepEqual(heardAs("ClarificationEscalated"), ["orbit.question_asked"]);
    assert.deepEqual(heardAs("MissionCreated"), []);
    assert.ok(Object.values(TOLD_BY).flat().every((t) => HEARD_TYPES.includes(t) && heardAs(t).length > 0));
  });
});

describe("what has become so", () => {
  const so = (c: StandingCondition, w: WorkFact, now = NOW): string[] => standingWork(c as never, [w], WORKS, { ...FOR, now }).map((f) => `${f.subject} ${f.round}`);

  test("a result that waited so many hours, by its hand-in", () => {
    const c: StandingCondition = { kind: "review_waiting", hours: 5 };
    assert.deepEqual(so(c, waiting()), ["orbit:assignment:a1 hand-in-2"]);
    assert.deepEqual(so({ kind: "review_waiting", hours: 6 }, waiting()), []);
    assert.deepEqual(so(c, waiting({ root: false })), [], "a part of one waits for whoever gave it");
    assert.deepEqual(so(c, work()), []);
  });

  test("work that stood still for so many working days: a weekend is none", () => {
    // Moved on Thursday at 09:00: Friday and Monday are its second working day.
    const c: StandingCondition = { kind: "no_progress", workingDays: 2 };
    const thursday = work({ movedAt: "2026-12-31T02:00:00.000Z" });
    assert.deepEqual(so(c, thursday), ["orbit:mission:m1 still-2026-12-31T02:00:00.000Z"]);
    assert.deepEqual(so(c, thursday, NOW - 60_000), []);
    assert.deepEqual(so(c, work({ movedAt: "2027-01-01T02:00:00.000Z" })), [], "since Friday it is one");
    assert.deepEqual(so(c, waiting({ movedAt: at(-900) })), [], "it waits for its owner, and stands still for that");
  });

  test("due within so many working days, and past its day with nothing handed in", () => {
    const soon: StandingCondition = { kind: "due_soon", workingDays: 1 };
    assert.deepEqual(so(soon, work({ deadline: at(20) })), [`orbit:mission:m1 due-${at(20)}`]);
    assert.deepEqual(so(soon, work({ deadline: at(30) })), []);
    assert.deepEqual(so(soon, work({ deadline: at(-1) })), [], "it is late, not soon");
    assert.deepEqual(so({ kind: "deliverable_missing" }, work({ deadline: at(-1) })), [`orbit:mission:m1 due-${at(-1)}`]);
    assert.deepEqual(so({ kind: "deliverable_missing" }, waiting({ deadline: at(-1) })), [], "it was handed in");
    assert.deepEqual(so({ kind: "deliverable_missing" }, work({ deadline: at(-1), missionState: "cancelled" })), []);
  });

  test("what is asked of the database leaves out nothing that is so", () => {
    const wants: [StandingCondition, WorkFact][] = [
      [{ kind: "review_waiting", hours: 5 }, waiting()], [{ kind: "no_progress", workingDays: 2 }, work({ movedAt: "2026-12-31T02:00:00.000Z" })], [{ kind: "due_soon", workingDays: 1 }, work({ deadline: at(20) })], [{ kind: "deliverable_missing" }, work({ deadline: at(-1) })],
    ];
    for (const [c, w] of wants) {
      const only = onlyOf(c as never, WORKS, NOW);
      const within = (x: string | null, until: string | null, after: string | null): boolean => (until === null || (x !== null && Date.parse(x) <= Date.parse(until))) && (after === null || (x !== null && Date.parse(x) > Date.parse(after)));
      assert.equal(only.waiting, w.state === "AWAITING_ACCEPTANCE", c.kind);
      assert.ok(within(w.handedIn?.at ?? null, only.handedInBy, null) && within(w.movedAt, only.movedBy, null) && within(w.deadline, only.dueBy, only.dueAfter), c.kind);
    }
  });

  test("a count over its number is one thing, from then on until it is not", () => {
    const f = overNumber({ kind: "threshold", measure: "results_waiting", above: 5 }, "company", 7, at(-2));
    assert.deepEqual([f.subject, f.round, f.title, f.facts, f.workType], ["orbit:count:results_waiting:company", at(-2), "7 results wait for the owner: more than 5", { times: 7 }, null]);
  });
});

describe("what there is to do", () => {
  test("each piece of work as the first thing it is that is asked for", () => {
    const rows = [waiting(), work({ assignmentId: "a2", missionId: "m2", state: "BLOCKED" }), work({ assignmentId: "a3", missionId: "m3" }), work({ assignmentId: "a4", missionId: "m3", root: false }), work({ assignmentId: "a5", missionId: "m5", missionState: "completed", state: "COMPLETED", movedAt: at(-2) })];
    const kinds = (wants: typeof ORBIT_TYPES): string[] => workToDo(rows, wants, FOR).map((t) => `${t.item.workType} ${t.item.subject}${t.newsAt === null ? "" : " news"}`);
    assert.deepEqual(kinds(ORBIT_TYPES), ["result orbit:assignment:a1", "problem orbit:assignment:a2", "mission orbit:mission:m3", "mission orbit:mission:m5 news"]);
    assert.deepEqual(kinds(["mission"]), ["mission orbit:mission:m1", "mission orbit:mission:m2", "mission orbit:mission:m3", "mission orbit:mission:m5 news"]);
    assert.deepEqual(kinds(["problem"]), ["problem orbit:assignment:a2"]);
  });

  test("questions, objectives and approvals are there; a requirement that was accepted is news", () => {
    assert.deepEqual(questionsToDo([question], FOR).map((t) => [t.item.subject, t.item.workType, t.newsAt]), [["orbit:question:q1", "question", null]]);
    assert.deepEqual(objectivesToDo([objective], FOR).map((t) => [t.item.round, t.item.facts, t.newsAt]), [["at_risk", { state: "at_risk", employee: "Mai", department: "Engineering", dueInDays: 3 }, null]]);
    assert.deepEqual(approvalsToDo([{ ...approval, state: "pending" }], FOR).map((t) => [t.item.reference, t.item.facts.action, t.newsAt]), [["approval abcdefgh", "email.send", null]]);
    assert.deepEqual(requirementsToDo([requirement], FOR).map((t) => [t.item.reference, t.newsAt]), [["requirement 11111111", requirement.acceptedAt]]);
  });
});
