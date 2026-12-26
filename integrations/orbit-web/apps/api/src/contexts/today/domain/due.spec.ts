import assert from "node:assert/strict";
import { test } from "node:test";
import { dueAtProvider, dueInOrbit } from "./due.js";

const HCM = "Asia/Ho_Chi_Minh";
const NY = "America/New_York";

test("a milestone's day is GitHub's own, wherever its reader is", () => {
  // GitHub writes 27 December as 08:00 UTC, or as midnight UTC: it is the 27th in New York too, where it is still the 26th.
  for (const at of ["2026-12-27T08:00:00Z", "2026-12-27T00:00:00Z"]) for (const zone of [HCM, NY, "UTC"]) assert.deepEqual(dueAtProvider("github", at, "Release 1", zone), { day: "2026-12-27", at: null, from: "Release 1" });
});

test("a work item's day is the one that was picked: the midnight it began at, where its reader is", () => {
  assert.equal(dueAtProvider("azure_devops", "2026-12-26T17:00:00Z", "Due Date", HCM)?.day, "2026-12-27");
  assert.equal(dueAtProvider("azure_devops", "2026-12-27T05:00:00Z", "Due Date", NY)?.day, "2026-12-27");
});

test("what waits inside Orbit is due at a moment, on the day that moment is there; and what has no date gets none", () => {
  assert.deepEqual(dueInOrbit("2026-12-26T18:30:00.000Z", HCM), { day: "2026-12-27", at: "2026-12-26T18:30:00.000Z", from: null });
  assert.equal(dueInOrbit(null, HCM), null);
  assert.equal(dueAtProvider("github", null, null, HCM), null);
});
