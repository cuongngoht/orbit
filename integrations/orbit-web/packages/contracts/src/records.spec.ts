import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { checkRecordQuery, checkUpdateRecord, INBOX_KINDS, OFFICE_AREAS, RECORD_ACCEPTORS, RECORD_SCOPES } from "./index.js";

const ID = "6f1c3d2e-8a4b-4c5d-9e6f-0a1b2c3d4e5f";

describe("records contract", () => {
  test("the scopes, the acceptors, the Needs me kind and the office area are named", () => {
    assert.deepEqual([...RECORD_SCOPES], ["company", "department"]);
    assert.deepEqual([...RECORD_ACCEPTORS], ["owner", "ceo", "manager"]);
    assert.ok((INBOX_KINDS as readonly string[]).includes("record_publication"));
    assert.ok((OFFICE_AREAS as readonly string[]).includes("records"));
  });

  test("a list's filters: each in its shape, empty ones absent", () => {
    const r = checkRecordQuery({ scope: "department", departmentId: ID, origin: "schedule", publication: "failed", from: "2026-01-01", q: "  quarterly  report ", missionId: "" });
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.deepEqual(r.value, { scope: "department", departmentId: ID, missionId: null, origin: "schedule", publication: "failed", from: "2026-01-01T00:00:00.000Z", to: null, q: "quarterly  report" });
    assert.deepEqual(checkRecordQuery({}), { ok: true, value: { scope: null, departmentId: null, missionId: null, origin: null, publication: null, from: null, to: null, q: null } });
  });

  test("a filter in no shape it takes is refused, with every reason", () => {
    const r = checkRecordQuery({ scope: "private", departmentId: "x", origin: "rumour", publication: "maybe", to: "yesterday", q: "x".repeat(201) });
    assert.equal(r.ok, false);
    if (r.ok) return;
    assert.equal(r.errors.length, 6);
  });

  test("a person changes a record's classification or retention, never anything else", () => {
    assert.deepEqual(checkUpdateRecord({ classification: "restricted" }), { ok: true, value: { classification: "restricted" } });
    assert.deepEqual(checkUpdateRecord({ retention: { kind: "until", until: "2030-06-30" } }), { ok: true, value: { retention: { kind: "until", until: "2030-06-30T00:00:00.000Z" } } });
    assert.deepEqual(checkUpdateRecord({ retention: { kind: "permanent" } }), { ok: true, value: { retention: { kind: "permanent", until: null } } });
    assert.equal(checkUpdateRecord({ title: "x" }).ok, false);
    assert.equal(checkUpdateRecord({ classification: "secret" }).ok, false);
    assert.equal(checkUpdateRecord({ retention: { kind: "until" } }).ok, false);
    assert.equal(checkUpdateRecord({ retention: { kind: "permanent", until: "2030-01-01" } }).ok, false);
    assert.equal(checkUpdateRecord({}).ok, false);
    assert.equal(checkUpdateRecord([]).ok, false);
  });
});
