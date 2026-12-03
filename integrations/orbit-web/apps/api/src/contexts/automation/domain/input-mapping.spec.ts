// A rule's input from an event: each field of the template revision's input from one field of the event, or a value the
// owner wrote. Each field is taken as the template names its type. What does not fit is named by its fields, never by a
// value the event sent.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { EventProjection, TemplateInputSchema } from "@orbit-web/contracts";
import { mapInput } from "./input-mapping.js";

const schema: TemplateInputSchema = {
  type: "object",
  properties: {
    title: { type: "string" },
    number: { type: "integer" },
    score: { type: "number" },
    urgent: { type: "boolean" },
    note: { type: "string" },
  },
  required: ["title"],
  additionalProperties: false,
};

const event: EventProjection = {
  "issue.title": "Login fails",
  "issue.number": 42,
  "issue.score": 7.5,
  "issue.urgent": true,
  "issue.closed_at": null,
  "issue.labels.name": ["bug", "p1"],
  "issue.code": "SECRET-VALUE-9",
};

test("each field is taken from the event as its type names it, or from the value the owner wrote", () => {
  assert.deepEqual(
    mapInput(schema, { title: { from: "issue.title" }, number: { from: "issue.number" }, score: { from: "issue.score" }, urgent: { from: "issue.urgent" }, note: { value: "From GitHub" } }, event),
    { ok: true, value: { title: "Login fails", number: 42, score: 7.5, urgent: true, note: "From GitHub" } },
  );
});

test("a text is taken from a number or true/false written out; nothing else is converted", () => {
  assert.deepEqual(mapInput(schema, { title: { from: "issue.number" }, note: { from: "issue.urgent" } }, event), { ok: true, value: { title: "42", note: "true" } });
  assert.deepEqual(mapInput(schema, { score: { from: "issue.number" } }, event), { ok: true, value: { score: 42 } }, "a whole number is a number");
  const wrong = mapInput(schema, { number: { from: "issue.score" }, score: { from: "issue.code" }, urgent: { from: "issue.title" } }, event);
  assert.equal(wrong.ok, false);
  assert.deepEqual((wrong as { errors: string[] }).errors, [
    "the event's issue.score is not a whole number, which number takes",
    "the event's issue.code is not a number, which score takes",
    "the event's issue.title is not true or false, which urgent takes",
  ]);
});

test("a missing field or null maps to nothing (the schema then names a required one); a list maps to no field", () => {
  assert.deepEqual(mapInput(schema, { title: { from: "issue.missing" }, note: { from: "issue.closed_at" } }, event), { ok: true, value: {} });
  const list = mapInput(schema, { title: { from: "issue.labels.name" } }, event);
  assert.deepEqual(list, { ok: false, errors: ["the event's issue.labels.name is a list: title takes one value"] });
});

test("an error never repeats what the event sent", () => {
  const r = mapInput(schema, { number: { from: "issue.code" } }, event);
  assert.equal(r.ok, false);
  assert.ok(!JSON.stringify(r).includes("SECRET-VALUE-9"), "the event's value is not in the answer");
});

test("a field the template revision does not take is named", () => {
  assert.deepEqual(mapInput(schema, { other: { from: "issue.title" } }, event), { ok: false, errors: ["other is not a field of the template revision's input"] });
  assert.deepEqual(mapInput(schema, { toString: { value: "x" } }, event), { ok: false, errors: ["toString is not a field of the template revision's input"] }, "an object's machinery is no field");
});
