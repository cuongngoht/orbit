import assert from "node:assert/strict";
import { test } from "node:test";
import { AUTOMATION_LIMITS } from "@orbit-web/contracts";
import { internalEventOf, type InternalFact } from "./internal-event.js";

const completed = (payload: InternalFact["payload"], over: Partial<InternalFact> = {}): InternalFact => ({
  id: "0d6c7a4e-6f1b-4c1e-9a55-3f3c2b1a0e01",
  type: "MissionCompleted",
  occurredAt: "2026-12-03T10:00:00.000Z",
  correlationId: "corr-1",
  aggregateType: "mission",
  aggregateId: "4b1f2c3d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
  payload,
  ...over,
});

const PAYLOAD = {
  rootAssignmentId: "a-1",
  handoffId: "h-1",
  handoffRevision: 2,
  handoffDigest: "d".repeat(64),
  acceptedBy: "user:u-1",
  originKind: "enterprise",
  originRef: "sa-1",
  externalRef: "PO-7",
  causalDepth: 0,
  templateId: "t-1",
  templateRevision: 3,
  scheduleId: null,
  occurrenceId: null,
};

test("a completed mission is an event under the fact's own id: what it says of the mission, one step deeper than the mission", () => {
  const e = internalEventOf(completed(PAYLOAD));
  assert.ok(e !== null);
  assert.equal(e.eventType, "MissionCompleted");
  assert.equal(e.externalEventId, "0d6c7a4e-6f1b-4c1e-9a55-3f3c2b1a0e01");
  assert.equal(e.occurredAt, "2026-12-03T10:00:00.000Z");
  assert.equal(e.correlationId, "corr-1");
  assert.equal(e.causalDepth, 1);
  // In a fixed order (its digest is taken over it), and nothing of who accepted it or of the occurrence.
  assert.deepEqual(e.fields, {
    missionId: "4b1f2c3d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
    rootAssignmentId: "a-1",
    handoffId: "h-1",
    handoffRevision: 2,
    handoffDigest: "d".repeat(64),
    originKind: "enterprise",
    originRef: "sa-1",
    externalRef: "PO-7",
    templateId: "t-1",
    templateRevision: 3,
    scheduleId: null,
  });
  assert.deepEqual(Object.keys(e.fields), ["missionId", "rootAssignmentId", "handoffId", "handoffRevision", "handoffDigest", "originKind", "originRef", "externalRef", "templateId", "templateRevision", "scheduleId"]);
});

test("a fact that is not a completed mission is no internal event", () => {
  assert.equal(internalEventOf(completed(PAYLOAD, { type: "AssignmentAccepted" })), null);
  assert.equal(internalEventOf(completed(PAYLOAD, { aggregateType: "assignment" })), null);
});

test("a chain is one step deeper at each completion; a depth the fact does not state is past the limit", () => {
  for (const d of [0, 1, 2, 3]) assert.equal(internalEventOf(completed({ ...PAYLOAD, causalDepth: d }))?.causalDepth, d + 1);
  const past = AUTOMATION_LIMITS.maxCausalDepth + 1;
  for (const d of [null, -1, 1.5, "2", true, Number.NaN]) assert.equal(internalEventOf(completed({ ...PAYLOAD, causalDepth: d as never }))?.causalDepth, past, String(d));
  const { causalDepth: _gone, ...without } = PAYLOAD;
  assert.equal(internalEventOf(completed(without))?.causalDepth, past);
  // Never past what the column keeps.
  assert.equal(internalEventOf(completed({ ...PAYLOAD, causalDepth: 5000 }))?.causalDepth, 100);
});

test("a field the fact does not state is null; a correlation id too long to keep is none", () => {
  const e = internalEventOf(completed({ causalDepth: 0 }, { correlationId: "x".repeat(201) }));
  assert.ok(e !== null);
  assert.equal(e.correlationId, null);
  assert.equal(e.fields.templateId, null);
  assert.equal(e.fields.missionId, "4b1f2c3d-5e6f-4a7b-8c9d-0e1f2a3b4c5d");
  assert.equal(internalEventOf(completed(PAYLOAD, { correlationId: "" }))?.correlationId, null);
});
