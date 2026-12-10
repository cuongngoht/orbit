import assert from "node:assert/strict";
import { test } from "node:test";
import { HELD_NEW_WORK_LIMIT, isReviewStatusCode, PENDING_REVIEWS_LIMIT, REVIEW_STATUS_CODES } from "./reviews.js";

test("a pending review stands where the first fact that holds says, in the order the release names", () => {
  assert.deepEqual([...REVIEW_STATUS_CODES], ["owner_review", "lead_unavailable", "lead_ended", "lead_paused", "lead_blocked", "unschedulable", "reviewing", "lead_working", "waiting_for_resources", "requested", "lead_busy", "not_requested"]);
  for (const c of REVIEW_STATUS_CODES) assert.equal(isReviewStatusCode(c), true);
  for (const v of ["OWNER_REVIEW", "waiting", "", null, 1]) assert.equal(isReviewStatusCode(v), false);
});

test("the lists are bounded", () => {
  assert.equal(PENDING_REVIEWS_LIMIT, 200);
  assert.equal(HELD_NEW_WORK_LIMIT, 100);
});
