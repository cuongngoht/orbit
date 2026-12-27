// WHAT STOPS ONE THAT WAS LET GO: whoever has the say is asked again before each write, and one that went without a person
// needs what let it go without them to stand as well.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Standing } from "./pull-request-rights.js";
import { refusalOf } from "./pull-request-worker.js";

const stands = (asks: string | null): Standing => ({ ok: true, order: {}, binding: {}, decisionId: null, asks }) as unknown as Standing;

test("one a person approved goes on whatever a new one would need; one nobody approved does not outlive what let it go", () => {
  const asks = "the account's policy asks a person to approve it";
  assert.equal(refusalOf({ automatic: false }, stands(null)), null);
  assert.equal(refusalOf({ automatic: false }, stands(asks)), null, "a person did approve it");
  assert.equal(refusalOf({ automatic: true }, stands(null)), null);
  assert.deepEqual(refusalOf({ automatic: true }, stands(asks)), { ok: false, then: "failed", why: `it was let go without a person's approval, and ${asks} now` });
});

test("what may not be, may not be for either, and what becomes of it is as whoever refused it said", () => {
  for (const then of ["cancelled", "superseded", "failed", "waits"] as const) {
    const no: Standing = { ok: false, then, why: "it may not be" };
    for (const automatic of [true, false]) assert.equal(refusalOf({ automatic }, no), no);
  }
});
