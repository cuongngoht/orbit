// Where a mission came from, what its completion says, and what a template's revision makes of a mission -- pure.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { MissionTemplateDocument } from "@orbit-web/contracts";
import { Mission } from "./mission.js";
import { BY_A_PERSON, isAutomated, originRecord, originView, storedOrigin } from "./origin.js";
import { instantiate } from "./template.js";

const S = "11111111-1111-4111-8111-111111111111";
const O = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const T = "44444444-4444-4444-8444-444444444444";

const stored = (o: Partial<Parameters<typeof storedOrigin>[0]>) => storedOrigin({ kind: null, ref: null, externalRef: null, causalDepth: 0, templateId: null, templateRevision: null, scheduleId: null, occurrenceId: null, ...o });

test("an origin names what made the mission: nobody for a person, its schedule and occurrence, its conversation -- and the template revision it was made from", () => {
  assert.deepEqual(originRecord(BY_A_PERSON), { kind: "person", ref: null, externalRef: null, causalDepth: 0, template: null, scheduleId: null, occurrenceId: null });
  assert.deepEqual(originRecord({ kind: "schedule", scheduleId: S, occurrenceId: O }), { kind: "schedule", ref: S, externalRef: null, causalDepth: 0, template: null, scheduleId: S, occurrenceId: O });
  assert.deepEqual(originRecord({ kind: "ceo_chat", conversationId: C }, { id: T, revision: 3 }), { kind: "ceo_chat", ref: C, externalRef: null, causalDepth: 0, template: { id: T, revision: 3 }, scheduleId: null, occurrenceId: null });
  // What an employee began by itself: the responsibility, and what it found -- nobody gave it in person.
  const own = { kind: "responsibility", responsibilityId: S, occurrenceId: O, causalDepth: 2 } as const;
  assert.deepEqual(originRecord(own), { kind: "responsibility", ref: S, externalRef: O, causalDepth: 2, template: null, scheduleId: null, occurrenceId: null });
  assert.deepEqual([isAutomated(own), isAutomated(BY_A_PERSON)], [true, false]);
  assert.deepEqual(originView(originRecord(BY_A_PERSON, { id: T, revision: 1 })), { kind: "person", ref: null, externalRef: null, template: { id: T, revision: 1 }, causalDepth: 0 });
});

test("a mission stored before 0.8.2 (no origin kind) reads as a schedule's when a schedule made it, else as a person's; one stored after reads as stored", () => {
  assert.deepEqual([stored({ scheduleId: S, occurrenceId: O }).kind, stored({ scheduleId: S, occurrenceId: O }).ref], ["schedule", S]);
  assert.deepEqual([stored({}).kind, stored({}).ref], ["person", null]);
  const now = stored({ kind: "ceo_chat", ref: C, externalRef: "ext-1", causalDepth: 2, templateId: T, templateRevision: 4 });
  assert.deepEqual([now.kind, now.ref, now.externalRef, now.causalDepth, now.template], ["ceo_chat", C, "ext-1", 2, { id: T, revision: 4 }]);
  assert.equal(stored({ templateId: T }).template, null, "a template without its revision pins nothing");
});

test("a mission is completed once, by its root's accepted hand-in: MissionCompleted names that hand-in, who accepted it, and where the mission came from", () => {
  const m = Mission.create({ id: "m-1", orbitId: "acct", title: "T", goal: "G", createdBy: "owner:1", acceptanceMode: "owner_review", acceptanceCriteria: [], deliverables: [], researchWorkspaceId: null, sourceRevisionIds: [], deadline: null, priority: 5, origin: originRecord({ kind: "schedule", scheduleId: S, occurrenceId: O }, { id: T, revision: 2 }), createdAt: "2026-12-01T00:00:00.000Z" });
  const [created] = m.pullEvents();
  assert.deepEqual([created?.type, created?.payload.originKind, created?.payload.templateId, created?.payload.templateRevision, created?.payload.scheduleId], ["MissionCreated", "schedule", T, 2, S]);
  const done = Mission.restore({ ...m.data, version: 1 });
  done.complete({ assignmentId: "a-1", handoffId: "h-1", revision: 3, digest: "d".repeat(64), acceptedBy: "owner:1" }, "2026-12-02T00:00:00.000Z");
  const [completed, ...more] = done.pullEvents();
  assert.equal(more.length, 0);
  assert.deepEqual(completed, {
    type: "MissionCompleted",
    aggregateType: "mission",
    aggregateId: "m-1",
    aggregateVersion: 2,
    missionId: "m-1",
    payload: { rootAssignmentId: "a-1", handoffId: "h-1", handoffRevision: 3, handoffDigest: "d".repeat(64), acceptedBy: "owner:1", originKind: "schedule", originRef: S, externalRef: null, causalDepth: 0, templateId: T, templateRevision: 2, scheduleId: S, occurrenceId: O },
  });
  assert.deepEqual([done.data.state, done.data.updatedAt], ["completed", "2026-12-02T00:00:00.000Z"]);
  assert.throws(() => done.complete({ assignmentId: "a-1", handoffId: "h-1", revision: 3, digest: "d".repeat(64), acceptedBy: "owner:1" }, "2026-12-03T00:00:00.000Z"), /This mission is completed/);
  const cancelled = Mission.restore({ ...m.data, state: "cancelled" });
  assert.throws(() => cancelled.complete({ assignmentId: "a-1", handoffId: "h-1", revision: 1, digest: "d".repeat(64), acceptedBy: "owner:1" }, "2026-12-03T00:00:00.000Z"), /This mission is cancelled/);
  assert.deepEqual(cancelled.pullEvents(), []);
});

test("a template revision makes its mission from its own words, accepted by the owner, queued when its employee is busy, due its hours after it is made", () => {
  const doc: MissionTemplateDocument = { title: "Answer a request", goal: "Read /input/request.json and answer it.", target: { kind: "department", departmentId: S }, deliverables: [{ name: "answer.md", required: true }], acceptanceCriteria: ["Answers it"], priority: 3, deadlineHours: 48, workspaceId: null, sourceRevisionIds: [], inputSchema: { type: "object", properties: { customer: { type: "string" } }, required: ["customer"], additionalProperties: false }, destinationIds: [] };
  const body = instantiate(doc, "2026-12-01T10:00:00.000Z");
  assert.deepEqual(body, { title: "Answer a request", goal: "Read /input/request.json and answer it.", target: { kind: "department", departmentId: S }, whenBusy: "enqueue", workspaceId: null, sourceRevisionIds: [], deliverables: [{ name: "answer.md", required: true }], acceptanceCriteria: ["Answers it"], acceptanceMode: "owner_review", deadline: "2026-12-03T10:00:00.000Z", priority: 3 });
  assert.equal(instantiate({ ...doc, deadlineHours: null }, "2026-12-01T10:00:00.000Z").deadline, null);
  // What it makes is its own: changing it changes nothing of the revision.
  body.deliverables.push({ name: "extra.md", required: false });
  assert.equal(doc.deliverables.length, 1);
});
