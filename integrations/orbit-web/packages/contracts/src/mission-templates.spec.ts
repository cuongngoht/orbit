// A MISSION TEMPLATE'S DOCUMENT, THE INPUT SCHEMA IT DECLARES, AND AN INPUT HELD TO IT (0.8.2): the schema is a closed
// subset of JSON Schema (scalar fields, bounded, nothing that nests, references or matches a pattern); an input is held
// to it field by field, and what is answered names fields, never a value someone sent.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { Checked } from "./validate.js";
import { checkCreateMissionTemplate, checkMissionTemplateDocument, checkTemplateInput, checkTemplateInputSchema, checkUpdateMissionTemplate, TEMPLATE_LIMITS, type TemplateInputSchema } from "./workforce.js";

const ok = <T>(c: Checked<T>): T => {
  assert.equal(c.ok, true, c.ok ? "" : c.errors.join("; "));
  return (c as { ok: true; value: T }).value;
};
const refused = <T>(c: Checked<T>, ...words: RegExp[]): string[] => {
  assert.equal(c.ok, false, "it was accepted");
  const errors = (c as { ok: false; errors: string[] }).errors;
  for (const w of words) assert.ok(errors.some((e) => w.test(e)), `no error says ${w}: ${errors.join("; ")}`);
  return errors;
};

const schema = (): TemplateInputSchema =>
  ok(
    checkTemplateInputSchema({
      type: "object",
      properties: {
        customer: { type: "string", description: "The customer's name, as the request gives it.", maxLength: 80 },
        tier: { type: "string", enum: ["standard", "priority"] },
        amount: { type: "number", minimum: 0, maximum: 1_000_000 },
        seats: { type: "integer", minimum: 1, maximum: 500 },
        urgent: { type: "boolean" },
      },
      required: ["customer", "amount"],
      additionalProperties: false,
    }),
  );

test("an input schema is an object of named scalar fields, bounded and closed -- said whole when it is", () => {
  const s = schema();
  assert.deepEqual(Object.keys(s.properties), ["customer", "tier", "amount", "seats", "urgent"]);
  assert.deepEqual(s.required, ["customer", "amount"]);
  assert.equal(s.additionalProperties, false);
  assert.deepEqual(ok(checkTemplateInputSchema({ type: "object" })), { type: "object", properties: {}, required: [], additionalProperties: false }, "no fields: an input of nothing");
});

test("an input schema takes nothing that nests, references, matches a pattern or opens it to other fields", () => {
  refused(checkTemplateInputSchema({ type: "object", properties: { a: { type: "string", pattern: "^(a+)+$" } } }), /takes only type, description, minLength, maxLength, enum \(not pattern\)/);
  refused(checkTemplateInputSchema({ type: "object", properties: { a: { type: "string", format: "email" } } }), /not format/);
  refused(checkTemplateInputSchema({ type: "object", properties: { a: { $ref: "#/x" } } }), /must be \{ type:/);
  refused(checkTemplateInputSchema({ type: "object", properties: { a: { type: "object", properties: {} } } }), /must be \{ type:/);
  refused(checkTemplateInputSchema({ type: "object", properties: { a: { type: "array" } } }), /must be \{ type:/);
  refused(checkTemplateInputSchema({ type: "object", additionalProperties: true }), /additionalProperties must be false/);
  refused(checkTemplateInputSchema({ type: "object", $defs: {} }), /\$defs is not a field/);
  refused(checkTemplateInputSchema({ type: "array" }), /type must be object/);
  refused(checkTemplateInputSchema({ type: "object", properties: { "1st": { type: "string" } } }), /a field's name is a letter/);
  refused(checkTemplateInputSchema({ type: "object", properties: { a: { type: "boolean", minimum: 1 } } }), /takes only type, description \(not minimum\)/);
  refused(checkTemplateInputSchema({ type: "object", properties: { a: { type: "number", maxLength: 3 } } }), /not maxLength/);
  const many = Object.fromEntries(Array.from({ length: TEMPLATE_LIMITS.fields + 1 }, (_, i) => [`f${i}`, { type: "boolean" }]));
  refused(checkTemplateInputSchema({ type: "object", properties: many }), /at most 30 fields/);
});

test("an input schema's bounds and lists hold together", () => {
  refused(checkTemplateInputSchema({ type: "object", properties: { a: { type: "string", minLength: 5, maxLength: 2 } } }), /minLength is more than its maxLength/);
  refused(checkTemplateInputSchema({ type: "object", properties: { a: { type: "string", maxLength: 0 } } }), /maxLength must be a whole number 1-/);
  refused(checkTemplateInputSchema({ type: "object", properties: { a: { type: "string", maxLength: TEMPLATE_LIMITS.stringLength + 1 } } }), /maxLength/);
  refused(checkTemplateInputSchema({ type: "object", properties: { a: { type: "string", enum: ["x", "x"] } } }), /enum must be 1-100 different values/);
  refused(checkTemplateInputSchema({ type: "object", properties: { a: { type: "string", enum: [] } } }), /enum/);
  refused(checkTemplateInputSchema({ type: "object", properties: { a: { type: "string", enum: [" padded"] } } }), /enum/);
  refused(checkTemplateInputSchema({ type: "object", properties: { a: { type: "number", minimum: 3, maximum: 1 } } }), /minimum is more than its maximum/);
  refused(checkTemplateInputSchema({ type: "object", properties: { a: { type: "integer", minimum: 0.5 } } }), /minimum must be a whole number/);
  refused(checkTemplateInputSchema({ type: "object", properties: { a: { type: "number", maximum: "10" } } }), /maximum must be a number/);
  refused(checkTemplateInputSchema({ type: "object", properties: { a: { type: "string" } }, required: ["b"] }), /required must name fields of its properties/);
  refused(checkTemplateInputSchema({ type: "object", properties: { a: { type: "string" } }, required: ["a", "a"] }), /each once/);
  refused(checkTemplateInputSchema({ type: "object", properties: { a: { type: "string", description: "" } } }), /description must be 1-500/);
});

test("an input is held to its schema field by field: types, bounds, values, the required ones, nothing else", () => {
  const s = schema();
  assert.deepEqual(ok(checkTemplateInput(s, { customer: "Acme Ltd", amount: 120.5, seats: 3, tier: "priority", urgent: false })), { customer: "Acme Ltd", amount: 120.5, seats: 3, tier: "priority", urgent: false });
  assert.deepEqual(ok(checkTemplateInput(s, { customer: "Acme\nLtd\t(line two)", amount: 0, tier: null })), { customer: "Acme\nLtd\t(line two)", amount: 0 }, "null is not given; a newline or a tab is text");
  refused(checkTemplateInput(s, { amount: 1 }), /^customer is required$/);
  refused(checkTemplateInput(s, { customer: "A", amount: -1 }), /^amount must be at least 0$/);
  refused(checkTemplateInput(s, { customer: "A", amount: "12" }), /^amount must be a number$/);
  refused(checkTemplateInput(s, { customer: "A", amount: 1, seats: 2.5 }), /^seats must be a whole number$/);
  refused(checkTemplateInput(s, { customer: "A", amount: 1, seats: 501 }), /^seats must be at most 500$/);
  refused(checkTemplateInput(s, { customer: "A", amount: 1, urgent: "yes" }), /^urgent must be true or false$/);
  refused(checkTemplateInput(s, { customer: "A", amount: 1, tier: "gold" }), /^tier must be one of the template's values \(standard, priority\)$/);
  refused(checkTemplateInput(s, { customer: "x".repeat(81), amount: 1 }), /^customer must be 0-80 characters$/);
  refused(checkTemplateInput(s, { customer: "A\u0007", amount: 1 }), /without control characters/);
  // An unpaired surrogate is not text.
  refused(checkTemplateInput(s, { customer: "A\ud800", amount: 1 }), /without control characters/);
  refused(checkTemplateInput(s, { customer: "A", amount: 1, note: "hi" }), /has no note \(it takes customer, tier, amount, seats, urgent\)/);
  refused(checkTemplateInput(s, []), /must be a JSON object/);
  refused(checkTemplateInput(s, "customer=A"), /must be a JSON object/);
});

test("what an input is refused with names fields, never a value that was sent -- nor a field name that is not one", () => {
  const s = schema();
  const secret = "sk-live-0123456789abcdef";
  const errors = refused(checkTemplateInput(s, { customer: `${secret}${"x".repeat(80)}`, amount: secret, tier: secret, [`${secret} <script>`]: 1 }));
  assert.ok(errors.every((e) => !e.includes(secret)), errors.join("; "));
  assert.ok(errors.some((e) => /has no such fields/.test(e)));
  const proto = refused(checkTemplateInput(s, JSON.parse('{"customer":"A","amount":1,"__proto__":{"admin":true}}')), /has no such fields/);
  assert.ok(proto.every((e) => !e.includes("admin")));
});

test("an input is at most 32 KB as JSON", () => {
  const wide = ok(checkTemplateInputSchema({ type: "object", properties: Object.fromEntries(Array.from({ length: 4 }, (_, i) => [`part${i}`, { type: "string" }])) }));
  assert.equal(checkTemplateInput(wide, { part0: "x".repeat(8_000), part1: "x".repeat(8_000) }).ok, true);
  refused(checkTemplateInput(wide, { part0: "é".repeat(9_000), part1: "é".repeat(9_000) }), /larger than 32768 bytes as JSON/);
});

test("a template's document: the owner's words, a target, what is handed in, and its input schema -- every default said", () => {
  const employeeId = randomUUID();
  const doc = ok(checkMissionTemplateDocument({ title: "Answer a customer request", goal: "Read /input/request.json and draft the answer.", target: { kind: "employee", employeeId }, deliverables: [{ name: "answer.md", required: true }] }));
  assert.deepEqual(doc, { title: "Answer a customer request", goal: "Read /input/request.json and draft the answer.", target: { kind: "employee", employeeId }, deliverables: [{ name: "answer.md", required: true }], acceptanceCriteria: [], priority: 5, deadlineHours: null, workspaceId: null, sourceRevisionIds: [], inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false }, destinationIds: [] });
  const department = ok(checkMissionTemplateDocument({ title: "T", goal: "G", target: { kind: "department", departmentId: employeeId }, priority: 2, deadlineHours: 48, inputSchema: { type: "object", properties: { ref: { type: "string" } }, required: ["ref"] } }));
  assert.deepEqual([department.priority, department.deadlineHours, department.inputSchema.required], [2, 48, ["ref"]]);
  refused(checkMissionTemplateDocument({ title: "T", goal: "G" }), /target must name who the mission is given to/);
  refused(checkMissionTemplateDocument({ title: "T", goal: "G", target: { kind: "ceo" }, deadlineHours: 0 }), /deadlineHours must be 1-8760 hours/);
  refused(checkMissionTemplateDocument({ title: "T", goal: "G", target: { kind: "ceo" }, sourceRevisionIds: [randomUUID()] }), /needs the workspaceId/);
  // A template's missions are always accepted by the owner.
  refused(checkMissionTemplateDocument({ title: "T", goal: "G", target: { kind: "ceo" }, acceptanceMode: "manager_review" }), /acceptanceMode is not a field/);
  refused(checkMissionTemplateDocument({ title: "T", goal: "G", target: { kind: "ceo" }, inputSchema: { type: "object", properties: { a: { type: "string", pattern: "x" } } } }), /not pattern/);
});

test("a template names where its missions' accepted results are delivered: at most 10 destinations, each once", () => {
  const ids = Array.from({ length: TEMPLATE_LIMITS.destinations }, () => randomUUID());
  assert.deepEqual(ok(checkMissionTemplateDocument({ title: "T", goal: "G", target: { kind: "ceo" }, destinationIds: ids })).destinationIds, ids);
  refused(checkMissionTemplateDocument({ title: "T", goal: "G", target: { kind: "ceo" }, destinationIds: [...ids, randomUUID()] }), /destinationIds must be at most 10 destination ids/);
  refused(checkMissionTemplateDocument({ title: "T", goal: "G", target: { kind: "ceo" }, destinationIds: [ids[0], ids[0]] }), /names a destination twice/);
  refused(checkMissionTemplateDocument({ title: "T", goal: "G", target: { kind: "ceo" }, destinationIds: ["https://example.com/hook"] }), /destinationIds must be at most 10 destination ids/);
  refused(checkMissionTemplateDocument({ title: "T", goal: "G", target: { kind: "ceo" }, destinationIds: "all" }), /destinationIds must be/);
});

test("a template's whole document is at most 64 KB as JSON: refused as such, never left for the database to refuse", () => {
  const values = (f: number) => Array.from({ length: TEMPLATE_LIMITS.enumValues }, (_, i) => `${f}-${i}-${"v".repeat(TEMPLATE_LIMITS.enumLength - 12)}`);
  const properties = Object.fromEntries(Array.from({ length: 4 }, (_, f) => [`choice${f}`, { type: "string", enum: values(f) }]));
  // Each field is within its own bounds; together they are more than a template keeps.
  refused(checkMissionTemplateDocument({ title: "T", goal: "G", target: { kind: "ceo" }, inputSchema: { type: "object", properties } }), /document is larger than 65536 bytes as JSON/);
  const one = Object.fromEntries(Object.entries(properties).slice(0, 1));
  ok(checkMissionTemplateDocument({ title: "T", goal: "G", target: { kind: "ceo" }, inputSchema: { type: "object", properties: one } }));
});

test("a template is created with a name and a document, and changed by a name, a document or its state", () => {
  const document = { title: "T", goal: "G", target: { kind: "ceo" } };
  assert.equal(ok(checkCreateMissionTemplate({ name: "Customer request", document })).name, "Customer request");
  refused(checkCreateMissionTemplate({ name: "", document }), /name must be 1-80/);
  refused(checkCreateMissionTemplate({ name: "N" }), /document must be a JSON object/);
  assert.deepEqual(ok(checkUpdateMissionTemplate({ state: "retired" })), { state: "retired" });
  assert.equal(ok(checkUpdateMissionTemplate({ document })).document?.title, "T");
  refused(checkUpdateMissionTemplate({}), /send a name, a document or a state/);
  refused(checkUpdateMissionTemplate({ state: "deleted" }), /state must be one of active, retired/);
});
