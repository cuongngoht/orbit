import assert from "node:assert/strict";
import { test } from "node:test";
import { requestStanding, type RequestFacts } from "./review-request.js";

const facts = (over: Partial<RequestFacts> = {}): RequestFacts => ({ status: "open", ending: null, emptied: false, proven: true, ...over });

test("a review waits only while it is asked and the right to know of it is proven", () => {
  assert.equal(requestStanding(facts()), "waits");
  assert.equal(requestStanding(facts({ proven: false })), "hidden");
  assert.equal(requestStanding(facts({ status: "unknown" })), "hidden", "its provider did not say how it is");
});

test("what ended is over however it ended, and what may come back is told from what will not", () => {
  for (const ending of ["closed", "reviewed", "request_withdrawn", "moved"] as const) assert.equal(requestStanding(facts({ status: ending, ending, proven: false })), "over", ending);
  assert.equal(requestStanding(facts({ status: "access_lost" })), "barred");
  assert.equal(requestStanding(facts({ status: "closed", ending: "connection_ended" })), "gone");
  assert.equal(requestStanding(facts({ emptied: true })), "gone", "its place is not watched any more");
});
