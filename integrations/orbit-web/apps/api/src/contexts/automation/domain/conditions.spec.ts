// A rule's conditions over an event's projected fields: a finite vocabulary, evaluated the same way by the dispatcher and
// by a simulation. Each condition is traced. A field the event does not have holds for nothing but `exists: false`.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConditionGroup, EventProjection, FieldCondition } from "@orbit-web/contracts";
import { evaluateConditions } from "./conditions.js";

const event: EventProjection = {
  action: "opened",
  "issue.number": 42,
  "issue.title": "Login fails on Safari",
  "issue.draft": false,
  "issue.closed_at": null,
  "issue.labels.name": ["bug", "p1"],
  "issue.score": 7.5,
  "issue.code": "42",
};

const one = (c: FieldCondition): boolean => evaluateConditions({ all: [c] }, event).holds;

test("each operator asks what it says of one value", () => {
  assert.equal(one({ field: "action", op: "eq", value: "opened" }), true);
  assert.equal(one({ field: "action", op: "eq", value: "closed" }), false);
  assert.equal(one({ field: "action", op: "neq", value: "closed" }), true);
  assert.equal(one({ field: "action", op: "neq", value: "opened" }), false);
  assert.equal(one({ field: "action", op: "in", value: ["edited", "opened"] }), true);
  assert.equal(one({ field: "action", op: "in", value: ["edited", "closed"] }), false);
  assert.equal(one({ field: "issue.title", op: "contains", value: "Safari" }), true);
  assert.equal(one({ field: "issue.title", op: "contains", value: "Chrome" }), false);
  assert.equal(one({ field: "issue.title", op: "startsWith", value: "Login" }), true);
  assert.equal(one({ field: "issue.title", op: "startsWith", value: "Safari" }), false);
  assert.equal(one({ field: "issue.number", op: "gt", value: 41 }), true);
  assert.equal(one({ field: "issue.number", op: "gt", value: 42 }), false);
  assert.equal(one({ field: "issue.score", op: "lt", value: 7.6 }), true);
  assert.equal(one({ field: "issue.score", op: "lt", value: 7.5 }), false);
  assert.equal(one({ field: "issue.draft", op: "eq", value: false }), true);
  assert.equal(one({ field: "issue.draft", op: "eq", value: true }), false);
});

test("a field the event lacks, or holds null for, holds for nothing but exists: false -- neq included", () => {
  for (const field of ["issue.missing", "issue.closed_at"]) {
    assert.equal(one({ field, op: "exists", value: false }), true, `${field}: exists false`);
    assert.equal(one({ field, op: "exists", value: true }), false, `${field}: exists true`);
    assert.equal(one({ field, op: "neq", value: "opened" }), false, `${field}: neq`);
    assert.equal(one({ field, op: "eq", value: "opened" }), false, `${field}: eq`);
    assert.equal(one({ field, op: "in", value: ["opened"] }), false, `${field}: in`);
    assert.equal(one({ field, op: "contains", value: "o" }), false, `${field}: contains`);
    assert.equal(one({ field, op: "lt", value: 1_000 }), false, `${field}: lt`);
  }
  assert.equal(one({ field: "action", op: "exists", value: true }), true);
  assert.equal(one({ field: "issue.labels.name", op: "exists", value: true }), true, "a list is there");
});

test("a list is asked about with contains; the conditions about one value do not hold of it", () => {
  assert.equal(one({ field: "issue.labels.name", op: "contains", value: "bug" }), true);
  assert.equal(one({ field: "issue.labels.name", op: "contains", value: "bu" }), false, "a list holds whole values, not parts of them");
  assert.equal(one({ field: "issue.labels.name", op: "eq", value: "bug" }), false);
  assert.equal(one({ field: "issue.labels.name", op: "neq", value: "docs" }), false);
  assert.equal(one({ field: "issue.labels.name", op: "in", value: ["bug"] }), false);
  assert.equal(one({ field: "issue.labels.name", op: "startsWith", value: "b" }), false);
});

test("values are compared as they are: a text is not a number, and case counts", () => {
  assert.equal(one({ field: "issue.code", op: "eq", value: 42 }), false);
  assert.equal(one({ field: "issue.number", op: "eq", value: "42" }), false);
  assert.equal(one({ field: "issue.code", op: "gt", value: 41 }), false, "a text is never above a number");
  assert.equal(one({ field: "issue.number", op: "contains", value: "4" }), false, "a number holds no text");
  assert.equal(one({ field: "action", op: "eq", value: "Opened" }), false);
});

test("all holds when every condition does, any when one does; empty all holds, empty any does not; groups nest", () => {
  assert.equal(evaluateConditions({ all: [] }, event).holds, true);
  assert.equal(evaluateConditions({ any: [] }, event).holds, false);
  const g: ConditionGroup = {
    all: [
      { field: "action", op: "eq", value: "opened" },
      { any: [{ field: "issue.labels.name", op: "contains", value: "docs" }, { all: [{ field: "issue.number", op: "gt", value: 40 }, { field: "issue.draft", op: "eq", value: false }] }] },
    ],
  };
  assert.equal(evaluateConditions(g, event).holds, true);
  assert.equal(evaluateConditions(g, { ...event, "issue.draft": true }).holds, false);
  assert.equal(evaluateConditions(g, { ...event, "issue.draft": true, "issue.labels.name": ["docs"] }).holds, true);
});

test("every condition is traced, in order, whatever an earlier one decided -- with what the event said", () => {
  const { holds, trace } = evaluateConditions(
    {
      any: [
        { field: "action", op: "eq", value: "opened" },
        { field: "issue.closed_at", op: "exists", value: false },
        { field: "issue.missing", op: "eq", value: 1 },
      ],
    },
    event,
  );
  assert.equal(holds, true);
  assert.deepEqual(trace, [
    { field: "action", op: "eq", value: "opened", actual: "opened", present: true, holds: true },
    { field: "issue.closed_at", op: "exists", value: false, actual: null, present: true, holds: true },
    { field: "issue.missing", op: "eq", value: 1, actual: null, present: false, holds: false },
  ]);
});

test("a field is the event's own: an object's machinery is no field", () => {
  for (const field of ["toString", "constructor", "hasOwnProperty"]) assert.equal(one({ field, op: "exists", value: true }), false, field);
});
