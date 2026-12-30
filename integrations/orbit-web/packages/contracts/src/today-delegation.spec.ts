// What a person may ask for when they hand work over: the shape of it is held here, before anything is read or decided.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkConfirmTodayLink, checkDelegateTodayItem, checkLinkTodayItem, checkTodayDelegation, TODAY_BASIS_PARTS, TODAY_DELEGATION_LIMITS } from "./today-delegation.js";

const DEPARTMENT = "0f8fad5b-d9cb-469f-a165-70867728950e";
const TEMPLATE = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const work = { departmentId: DEPARTMENT, title: "Look into it", goal: "Say what causes it.", deliverables: [{ name: "analysis.md", required: true }], acceptanceCriteria: ["Names the cause"], due: { day: "2026-11-25", time: "17:00" } };
const basis = Object.fromEntries(TODAY_BASIS_PARTS.map((p, i) => [p, String(i).repeat(64)]));

const errorsOf = (r: { ok: boolean; errors?: readonly string[] }): string => (r.ok ? "" : (r.errors ?? []).join(" | "));

test("the work is said in the person's own words, and what is left out is the least that can be given", () => {
  const r = checkTodayDelegation({ work });
  assert.deepEqual(r, { ok: true, value: { work, template: null, share: true, messages: [], copy: false } });
  const bare = checkTodayDelegation({ work: { departmentId: DEPARTMENT, title: "Look into it", goal: "Say what causes it." } });
  assert.deepEqual(bare.ok && bare.value.work, { ...work, deliverables: [], acceptanceCriteria: [], due: null });
});

test("or by a template and its fields: one of the two, never both and never neither", () => {
  const template = { id: TEMPLATE, revision: 2, input: { urgency: "high", hours: 4, public: false } };
  const r = checkTodayDelegation({ template, share: false });
  assert.deepEqual(r, { ok: true, value: { work: null, template, share: false, messages: [], copy: false } });
  assert.match(errorsOf(checkTodayDelegation({ work, template })), /one of the two/);
  assert.match(errorsOf(checkTodayDelegation({})), /one of the two/);
  assert.match(errorsOf(checkTodayDelegation({ template: { id: TEMPLATE, revision: 0, input: {} } })), /template must be/);
  assert.match(errorsOf(checkTodayDelegation({ template: { id: TEMPLATE, revision: 1, input: { nested: { a: 1 } } } })), /template must be/);
  assert.match(errorsOf(checkTodayDelegation({ template, copy: true })), /brings? no repository/);
});

test("the words are held to what every mission's are, and a day is a day", () => {
  assert.match(errorsOf(checkTodayDelegation({ work: { ...work, goal: " " } })), /work: goal/);
  assert.match(errorsOf(checkTodayDelegation({ work: { ...work, title: "" } })), /work: title/);
  assert.match(errorsOf(checkTodayDelegation({ work: { ...work, title: "x".repeat(200) } })), /work: title/);
  assert.match(errorsOf(checkTodayDelegation({ work: { ...work, departmentId: "engineering" } })), /departmentId/);
  assert.match(errorsOf(checkTodayDelegation({ work: { ...work, due: { day: "2026-02-31", time: "17:00" } } })), /due must be/);
  assert.match(errorsOf(checkTodayDelegation({ work: { ...work, due: "tomorrow" } })), /due must be/);
  assert.match(errorsOf(checkTodayDelegation({ work: { ...work, priority: 9 } })), /priority is not a field/);
});

test("a request never says who asks, whose account it is or what may be read", () => {
  for (const field of ["accountId", "receiver", "employeeId", "shared", "permission"]) assert.match(errorsOf(checkTodayDelegation({ work, [field]: "x" })), new RegExp(`${field} is not a field`));
});

test("of a conversation, messages are named by their ids: each once, and not without end", () => {
  const r = checkTodayDelegation({ work, messages: ["1700000000001", "1700000000002", "1700000000001"] });
  assert.deepEqual(r.ok && r.value.messages, ["1700000000001", "1700000000002"]);
  assert.match(errorsOf(checkTodayDelegation({ work, messages: Array.from({ length: TODAY_DELEGATION_LIMITS.messages + 1 }, (_, i) => String(i + 1)) })), /messages must be/);
  assert.match(errorsOf(checkTodayDelegation({ work, messages: ["../other"] })), /messages must be/);
});

test("a confirmation names the whole preview it confirms", () => {
  const r = checkDelegateTodayItem({ work, basis });
  assert.deepEqual(r.ok && r.value.basis, basis);
  assert.match(errorsOf(checkDelegateTodayItem({ work })), /basis must be/);
  assert.match(errorsOf(checkDelegateTodayItem({ work, basis: { ...basis, access: "changed" } })), /basis must be/);
  assert.match(errorsOf(checkDelegateTodayItem({ work, basis: { ...basis, more: "0".repeat(64) } })), /basis must be/);
  const { limits: _limits, ...short } = basis;
  assert.match(errorsOf(checkDelegateTodayItem({ work, basis: short })), /basis must be/);
});

test("a link names a mission; a confirmation of it, the last change that was shown", () => {
  assert.deepEqual(checkLinkTodayItem({ missionId: TEMPLATE }), { ok: true, value: { missionId: TEMPLATE } });
  assert.equal(checkLinkTodayItem({ missionId: "m1" }).ok, false);
  assert.equal(checkLinkTodayItem({ missionId: TEMPLATE, state: "completed" }).ok, false);
  assert.deepEqual(checkConfirmTodayLink({ upTo: 0 }), { ok: true, value: { upTo: 0 } });
  assert.deepEqual(checkConfirmTodayLink({ upTo: "2026-11-20T16:30:00+07:00" }), { ok: true, value: { upTo: "2026-11-20T09:30:00.000Z" } }, "of a conversation");
  for (const bad of [{}, { upTo: -1 }, { upTo: 1.5 }, { upTo: "9" }, { upTo: "2026-11-20" }, { upTo: null }, null]) assert.equal(checkConfirmTodayLink(bad).ok, false);
});
