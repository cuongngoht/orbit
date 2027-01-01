import assert from "node:assert/strict";
import { test } from "node:test";
import { checkPrioritizeAssignment, checkPrioritizeOccurrence, checkPutOffOccurrence, checkReassignOccurrence, PUT_OFF_DAYS_MAX, WORK_STEP_TEXT, WORK_STEPS } from "./precedence.js";

const NOW = Date.parse("2027-01-04T02:00:00.000Z");
const DAY = 86_400_000;

test("what an employee has in hand comes before what it finds, and a critical incident before both", () => {
  assert.deepEqual([...WORK_STEPS], ["critical", "review", "revision", "unblock", "under_way", "given", "scheduled", "found", "maintenance"]);
  for (const s of WORK_STEPS) assert.ok(WORK_STEP_TEXT[s].length > 0);
});

test("a place is a whole number from 0 to 9; a finding may have its responsibility's own again, work that was given may not", () => {
  for (const priority of [0, 5, 9]) {
    assert.deepEqual(checkPrioritizeOccurrence({ priority }), { ok: true, value: { priority } });
    assert.deepEqual(checkPrioritizeAssignment({ priority }), { ok: true, value: { priority } });
  }
  assert.deepEqual(checkPrioritizeOccurrence({ priority: null }), { ok: true, value: { priority: null } });
  assert.equal(checkPrioritizeAssignment({ priority: null }).ok, false);
  for (const priority of [-1, 10, 1.5, "5", undefined]) {
    assert.equal(checkPrioritizeOccurrence({ priority }).ok, false, String(priority));
    assert.equal(checkPrioritizeAssignment({ priority }).ok, false, String(priority));
  }
});

test("something is put off until a time to come, or until a person says otherwise -- and saying nothing of it is neither", () => {
  const until = new Date(NOW + DAY).toISOString();
  assert.deepEqual(checkPutOffOccurrence({ until }, NOW), { ok: true, value: { until } });
  assert.deepEqual(checkPutOffOccurrence({ until: null }, NOW), { ok: true, value: { until: null } });
  for (const bad of [new Date(NOW).toISOString(), new Date(NOW - 1000).toISOString(), new Date(NOW + (PUT_OFF_DAYS_MAX + 1) * DAY).toISOString(), "tomorrow", "2027-01-05", 5, undefined]) assert.equal(checkPutOffOccurrence({ until: bad }, NOW).ok, false, String(bad));
});

test("somebody else is named by their id, and a field nobody knows is refused everywhere", () => {
  const employeeId = "11111111-1111-4111-8111-111111111111";
  assert.deepEqual(checkReassignOccurrence({ employeeId }), { ok: true, value: { employeeId } });
  for (const bad of ["Linh", "", null, undefined]) assert.equal(checkReassignOccurrence({ employeeId: bad }).ok, false, String(bad));
  const more = { begin: true };
  for (const c of [checkPrioritizeOccurrence({ priority: 1, ...more }), checkPutOffOccurrence({ until: null, ...more }, NOW), checkReassignOccurrence({ employeeId, ...more }), checkPrioritizeAssignment({ priority: 1, ...more })]) {
    assert.ok(!c.ok && c.errors.some((e) => e.startsWith("begin is not a field")));
  }
  for (const body of [null, [], "x"]) for (const check of [checkPrioritizeOccurrence, checkReassignOccurrence, checkPrioritizeAssignment, (b: unknown) => checkPutOffOccurrence(b, NOW)]) assert.equal(check(body).ok, false);
});
