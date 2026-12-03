// What a grant lets automation start: its scope covers the source, the template and the department, never work for no
// department; and the first of its limits that what it started has reached.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AutomationGrantScope } from "@orbit-web/contracts";
import { gapWords, grantGaps, limitReached, limitWords } from "./grant-scope.js";

const scope: AutomationGrantScope = { sourceIds: ["s1"], templateIds: ["t1", "t2"], departmentIds: ["d1"], limits: { missionsPerHour: 2, missionsPerDay: 5, openMissions: 3 } };

test("a scope covers what it names, and work for no department is never covered", () => {
  assert.deepEqual(grantGaps(scope, { sourceId: "s1", templateId: "t2", departmentId: "d1" }), []);
  assert.deepEqual(grantGaps(scope, { sourceId: "s2", templateId: "t3", departmentId: "d2" }), ["source", "template", "department"]);
  assert.deepEqual(grantGaps(scope, { sourceId: "s1", templateId: "t1", departmentId: null }), ["department"]);
  assert.equal(gapWords(["source", "department"]), "its event source, the department its mission would be started in");
});

test("the first limit reached is named; none reached lets one more start; no limit is none", () => {
  assert.equal(limitReached(scope.limits, { lastHour: 1, lastDay: 4, open: 2 }), null);
  assert.equal(limitReached(scope.limits, { lastHour: 2, lastDay: 2, open: 0 }), "missionsPerHour");
  assert.equal(limitReached(scope.limits, { lastHour: 0, lastDay: 5, open: 0 }), "missionsPerDay");
  assert.equal(limitReached(scope.limits, { lastHour: 0, lastDay: 0, open: 3 }), "openMissions");
  assert.equal(limitReached({ missionsPerHour: null, missionsPerDay: null, openMissions: null }, { lastHour: 10_000, lastDay: 10_000, open: 10_000 }), null);
  assert.equal(limitWords("openMissions", scope.limits), "the grant's 3 missions are open at once");
  assert.equal(limitWords("missionsPerHour", scope.limits), "the grant's 2 missions an hour have started");
  const one = { missionsPerHour: 1, missionsPerDay: 1, openMissions: 1 };
  assert.deepEqual(["missionsPerHour", "missionsPerDay", "openMissions"].map((l) => limitWords(l as keyof typeof one, one)), ["the grant's 1 mission an hour has started", "the grant's 1 mission a day has started", "the grant's 1 mission is open at once"]);
});
