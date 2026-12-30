import assert from "node:assert/strict";
import { test } from "node:test";
import { endOf, standsAs, wasAccepted } from "./order-end.js";

const at = (state: string, missionState = "open", assignmentState = "WORKING"): { state: string; missionState: string; assignmentState: string } => ({ state, missionState, assignmentState });

test("work goes on until it was accepted, called off or failed, whichever of the three says so first", () => {
  for (const state of ["AUTHORIZED", "EXECUTING", "BLOCKED", "DELIVERED"]) assert.deepEqual([endOf(at(state)), standsAs(at(state))], [null, state]);
  assert.equal(endOf(at("DELIVERED", "open", "AWAITING_ACCEPTANCE")), null, "handed in, it waits for its owner");
});

test("an order whose work was called off, or failed, says so though its own record does not", () => {
  // Its attempt is still being stopped; it was; its mission was ended; and what its own record would say.
  for (const o of [at("EXECUTING", "open", "CANCELLING"), at("BLOCKED", "open", "CANCELLED"), at("AUTHORIZED", "cancelled", "CANCELLED"), at("CANCELLED")]) {
    assert.deepEqual([endOf(o), standsAs(o)], ["the work it is of was cancelled", "CANCELLED"], JSON.stringify(o));
  }
  for (const o of [at("EXECUTING", "open", "FAILED_FINAL"), at("DELIVERED", "failed", "FAILED_FINAL"), at("FAILED")]) {
    assert.deepEqual([endOf(o), standsAs(o)], ["the work it is of failed", "FAILED"], JSON.stringify(o));
  }
});

test("what was accepted stays accepted", () => {
  assert.deepEqual([wasAccepted("ACCEPTED", "completed"), endOf(at("ACCEPTED", "completed", "COMPLETED")), standsAs(at("ACCEPTED", "completed", "COMPLETED"))], [true, "its result was accepted", "ACCEPTED"]);
  assert.equal(endOf(at("DELIVERED", "completed", "COMPLETED")), "its result was accepted");
});
