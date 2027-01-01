// WHAT A COMPANY LEAVES ITS EMPLOYEES' OWN WORK is said whole, each part within its bounds, and never so that own work which
// may begin has nothing to begin with; what nobody said holds as the usual.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkCompanyAutonomy, COMPANY_AUTONOMY_BOUNDS, usualCompanyAutonomy } from "./company-autonomy.js";

const DEPARTMENT = "3f2f6f3e-8a5b-4c1d-9e2f-0a1b2c3d4e5f";
const OTHER = "0b9c7f2a-1111-4c1d-9e2f-0a1b2c3d4e5f";
const errorsOf = (body: unknown): readonly string[] => {
  const c = checkCompanyAutonomy(body);
  return c.ok ? [] : c.errors;
};

test("what is usual is a settings of its own, says no limit of its own, and keeps half of everything for others", () => {
  const usual = usualCompanyAutonomy();
  assert.deepEqual(checkCompanyAutonomy(usual), { ok: true, value: usual });
  assert.equal(usual.kept.people + usual.kept.reviews + usual.kept.factory, 50);
  assert.equal(usual.factoryLeavesKept, false, "a Software Factory takes what it took before");
  assert.deepEqual([usual.limits, usual.departments], [{ concurrentRuns: null, dailyRuns: null, dailyMinutes: null }, []]);
  usual.kept.people = 1;
  assert.equal(usualCompanyAutonomy().kept.people, 25, "each is asked for afresh");
});

test("own work is always left something: all that is kept is at most ninety percent", () => {
  const usual = usualCompanyAutonomy();
  assert.ok(checkCompanyAutonomy({ ...usual, kept: { people: 30, reviews: 30, factory: 30 } }).ok);
  assert.match(errorsOf({ ...usual, kept: { people: 40, reviews: 30, factory: 30 } }).join("; "), /at most 90 percent/);
  for (const people of [-1, 91, 2.5, "25", null, undefined]) assert.match(errorsOf({ ...usual, kept: { people, reviews: 0, factory: 0 } }).join("; "), /kept\.people must be a whole number of percent from 0 to 90/, String(people));
  assert.ok(checkCompanyAutonomy({ ...usual, kept: { people: 0, reviews: 0, factory: 0 } }).ok, "nothing may be kept at all");
});

test("every limit is a number within its bounds, or none; a department that is said nothing of is not kept", () => {
  const usual = usualCompanyAutonomy();
  const said = checkCompanyAutonomy({
    ...usual, perConnection: null, limits: { concurrentRuns: 4, dailyRuns: null, dailyMinutes: 600 },
    departments: [{ departmentId: DEPARTMENT, concurrentRuns: 2, dailyRuns: null, dailyMinutes: null }, { departmentId: OTHER, concurrentRuns: null, dailyRuns: null, dailyMinutes: null }],
  });
  assert.ok(said.ok);
  assert.deepEqual([said.value.perConnection, said.value.limits, said.value.departments], [null, { concurrentRuns: 4, dailyRuns: null, dailyMinutes: 600 }, [{ departmentId: DEPARTMENT, concurrentRuns: 2, dailyRuns: null, dailyMinutes: null }]]);
  const { dailyMinutes } = COMPANY_AUTONOMY_BOUNDS;
  assert.match(errorsOf({ ...usual, limits: { ...usual.limits, dailyMinutes: dailyMinutes.min - 1 } }).join("; "), /limits\.dailyMinutes must be a whole number from 10 to 1000000, or null for no limit/);
  assert.match(errorsOf({ ...usual, perConnection: 0 }).join("; "), /perConnection must be a whole number from 1 to 50, or null for no limit/);
});

test("a field nobody knows, one that is missing, a department that is none and one named twice are all said, each by its place", () => {
  const usual = usualCompanyAutonomy();
  const none = { concurrentRuns: null, dailyRuns: null, dailyMinutes: null };
  assert.deepEqual(errorsOf({ ...usual, enabled: true }), ["enabled is not a field of this request"]);
  assert.deepEqual(errorsOf({ ...usual, kept: { ...usual.kept, chat: 5 } }), ["chat is not a field of kept"]);
  assert.match(errorsOf({ ...usual, limits: undefined }).join("; "), /limits must be a JSON object/);
  assert.match(errorsOf({ ...usual, factoryLeavesKept: "yes" }).join("; "), /factoryLeavesKept must be true or false/);
  assert.match(errorsOf({ ...usual, departments: [{ departmentId: "sales", ...none }] }).join("; "), /departments\[0\]\.departmentId must name a department/);
  assert.match(errorsOf({ ...usual, departments: [{ departmentId: DEPARTMENT, ...none, mode: "internal" }] }).join("; "), /mode is not a field of departments\[0\]/);
  assert.match(errorsOf({ ...usual, departments: [{ departmentId: DEPARTMENT, ...none }, { departmentId: DEPARTMENT, ...none }] }).join("; "), /names one of them twice/);
  for (const body of [null, undefined, [], "x"]) assert.deepEqual(errorsOf(body), ["the body must be a JSON object"]);
});
