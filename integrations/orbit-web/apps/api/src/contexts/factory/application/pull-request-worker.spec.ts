// WHAT STOPS ONE THAT WAS LET GO: whoever has the say is asked again before each write, one that went without a person needs
// what let it go without them to stand as well, and what was let go before the Factory was suspended is a person's again.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Standing } from "./pull-request-rights.js";
import { refusalOf } from "./pull-request-worker.js";

const stands = (asks: string | null, suspendedCount = 0, lastAsked: number | null = null): Standing =>
  ({ ok: true, order: {}, binding: {}, decisionId: null, asks, suspendedCount, lastAsked: lastAsked === null ? null : { project: "Tools", revision: lastAsked } }) as unknown as Standing;
const letGo = (automatic: boolean, suspendedCount = 0, bindingRevision = 4): Parameters<typeof refusalOf>[0] => ({ proposal: { automatic }, intent: { suspendedCount, bindingRevision } });

test("one a person approved goes on whatever a new one would need; one nobody approved does not outlive what let it go", () => {
  const asks = "the account's policy asks a person to approve it";
  assert.equal(refusalOf(letGo(false), stands(null)), null);
  assert.equal(refusalOf(letGo(false), stands(asks)), null, "a person did approve it");
  assert.equal(refusalOf(letGo(true), stands(null)), null);
  assert.deepEqual(refusalOf(letGo(true), stands(asks)), { then: "failed", why: `it was let go without a person's approval, and ${asks} now` });
});

test("what was let go before the Factory was suspended does not go on by itself, whoever let it go; what may not be at all is no question", () => {
  for (const automatic of [true, false]) {
    assert.equal(refusalOf(letGo(automatic, 2), stands(null, 2)), null, "let go since");
    const asked = refusalOf(letGo(automatic, 1), stands(null, 2));
    assert.equal(asked?.then, "a_person");
    assert.match(asked?.why ?? "", /^the Software Factory was suspended after this was let go/);
  }
  assert.equal(refusalOf(letGo(true, 1), stands("this installation opens none without a person's approval", 2))?.then, "failed");
  assert.equal(refusalOf(letGo(false, 1), { ok: false, then: "superseded", why: "the work order has another candidate now" })?.then, "superseded");
});

test("one that went without a person's approval needs its project's word from then on without a break; one a person approved does not", () => {
  assert.equal(refusalOf(letGo(true), stands(null, 0, 3)), null, "what the project said before it was let go is over");
  for (const revision of [4, 5]) {
    assert.deepEqual(refusalOf(letGo(true), stands(null, 0, revision)), { then: "failed", why: "it was let go without a person's approval, and the project Tools let none go without one for a while since" });
    assert.equal(refusalOf(letGo(false), stands(null, 0, revision)), null);
  }
  assert.match(refusalOf(letGo(true), stands("the project Tools does not let one go without a person's approval", 0, 5))?.why ?? "", /does not let one go without a person's approval now$/, "what it says now goes first");
});

test("what may not be, may not be for either, and what becomes of it is as whoever refused it said", () => {
  for (const then of ["cancelled", "superseded", "failed", "waits"] as const) {
    const no: Standing = { ok: false, then, why: "it may not be" };
    for (const automatic of [true, false]) assert.equal(refusalOf(letGo(automatic), no), no);
  }
});
