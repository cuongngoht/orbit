import assert from "node:assert/strict";
import { test } from "node:test";
import { schedulingClassOf } from "@orbit-web/contracts";
import { retryPurpose, runPurposeIn } from "./run-purpose.js";

test("work brought back does what its assignment was doing: a lead back in its review reviews, back in its answers answers", () => {
  assert.equal(runPurposeIn("REVIEWING", "resume"), "review");
  assert.equal(runPurposeIn("REVIEWING", "retry"), "review");
  assert.equal(runPurposeIn("REVIEWING", "information"), "review");
  assert.equal(runPurposeIn("ANSWERING", "resume"), "answer");
  assert.equal(runPurposeIn("ASSIGNED", "resume"), "resume");
  assert.equal(runPurposeIn("ASSIGNED", "information"), "information");
  // What is asked for as itself stays itself.
  assert.equal(runPurposeIn("REVIEWING", "integration"), "integration");
  assert.equal(runPurposeIn("ASSIGNED", "revision"), "revision");
  assert.equal(runPurposeIn("ASSIGNED", "work"), "work");
  // So a retried review is scheduled as a review -- before new work -- never as work under way.
  assert.equal(schedulingClassOf({ purpose: runPurposeIn("REVIEWING", "retry"), attemptNo: 3 }), "REVIEW");
});

test("a person's Retry is recovery after reconciliation or a security stop; otherwise what the work goes back to", () => {
  assert.equal(retryPurpose(true, null, "ASSIGNED"), "recovery");
  assert.equal(retryPurpose(false, "security", "ASSIGNED"), "recovery");
  assert.equal(retryPurpose(false, "security", "REVIEWING"), "recovery", "a security stop is recovered first, whatever it was doing");
  assert.equal(retryPurpose(false, "paused", "ASSIGNED"), "retry");
  assert.equal(retryPurpose(false, null, "REVIEWING"), "review");
  assert.equal(schedulingClassOf({ purpose: retryPurpose(true, null, "ASSIGNED"), attemptNo: 2 }), "SECURITY_RECOVERY");
});
