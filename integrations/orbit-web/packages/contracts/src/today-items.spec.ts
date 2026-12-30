import assert from "node:assert/strict";
import { test } from "node:test";
import { checkTodayNamed, checkTodayQuery, checkTodaySeen, NO_TODAY_FILTER, TODAY_GROUPS, TODAY_LIST_LIMITS, TODAY_NEEDS_YOU } from "./today-items.js";

const A = "11111111-1111-4111-8111-111111111111";
const errorsOf = (c: { ok: boolean; errors?: string[] }): string[] => (c.ok ? [] : (c.errors as string[]));

test("a look that names nothing is at everything, the first of each", () => {
  const all = { ok: true, value: { group: null, filter: NO_TODAY_FILTER, cursor: null, limit: TODAY_LIST_LIMITS.first } };
  assert.deepEqual(checkTodayQuery({}), all);
  assert.deepEqual(checkTodayQuery({ group: "", origin: "", source: "", kind: "", state: "", cursor: "", limit: "" }), all);
});

test("a look says which group, which filter and where it goes on", () => {
  assert.deepEqual(checkTodayQuery({ group: "today", origin: "azure_devops", source: A, kind: "work_item", state: "Doing", cursor: "abc", limit: "50" }), {
    ok: true,
    value: { group: "today", filter: { origin: "azure_devops", source: A, kind: "work_item", state: "Doing" }, cursor: "abc", limit: 50 },
  });
  assert.equal(checkTodayQuery({ origin: "orbit", kind: "approval" }).ok, true);
});

test("what is not one is said, name by name", () => {
  assert.deepEqual(errorsOf(checkTodayQuery({ group: "later" })), [`group must be one of ${TODAY_GROUPS.join(", ")}`]);
  assert.deepEqual(errorsOf(checkTodayQuery({ group: ["today", "done"] })), [`group must be one of ${TODAY_GROUPS.join(", ")}`]);
  assert.match(errorsOf(checkTodayQuery({ origin: "gitlab" }))[0] ?? "", /^origin must be one of github, azure_devops, microsoft_teams, orbit$/);
  assert.match(errorsOf(checkTodayQuery({ kind: "secret" }))[0] ?? "", /^kind must be one of issue, pull_request, work_item, conversation, decision, approval, review, email, message$/);
  assert.deepEqual(errorsOf(checkTodayQuery({ source: "acme/app" })), ["source must be a source's id"]);
  for (const limit of ["0", "101", "1.5", "ten"]) assert.deepEqual(errorsOf(checkTodayQuery({ limit })), ["limit must be 1-100"], limit);
  assert.deepEqual(errorsOf(checkTodayQuery({ state: "x".repeat(81), cursor: "x".repeat(601) })), ["state must be at most 80 characters", "cursor must be at most 600 characters"]);
});

test("what a person saw of an item is said by the last of its history, and nothing else", () => {
  assert.deepEqual(checkTodaySeen({ upTo: 12 }), { ok: true, value: { upTo: 12 } });
  for (const body of [undefined, {}, { upTo: -1 }, { upTo: 1.5 }, { upTo: "12" }, { upTo: 1, account: A }, [12]]) assert.equal(checkTodaySeen(body).ok, false, JSON.stringify(body));
});

test("a page asks for things by their keys: each once, a bounded number, and nothing that is no key", () => {
  assert.deepEqual(checkTodayNamed({ keys: `item:${A},orbit:decision:${A},item:${A}` }), { ok: true, value: { keys: [`item:${A}`, `orbit:decision:${A}`] } });
  const many = Array.from({ length: TODAY_LIST_LIMITS.named + 1 }, (_, i) => `orbit:decision:d-${i}`).join(",");
  for (const keys of [undefined, "", ",", "https://github.com/octo/one", `item:${A},`, many, [`item:${A}`]]) assert.equal(checkTodayNamed({ keys }).ok, false, String(keys).slice(0, 40));
});

test("the two groups that are the person's own to do come first", () => assert.deepEqual(TODAY_NEEDS_YOU, TODAY_GROUPS.slice(0, 2)));
