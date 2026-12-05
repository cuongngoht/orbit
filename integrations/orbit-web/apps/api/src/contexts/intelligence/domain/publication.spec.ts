// WHETHER A NOTE A PERSON ACCEPTED MAY BE KEPT (0.8.2): its employee still employed and its desk able to take it, no
// note of the same name accepted after it kept, everything it rests on still granted, and the policy's allow -- checked in
// that order, each failure saying why.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gaveUp, promotion, refusedBy, scopesText, standingOf, type PublicationFacts } from "./publication.js";

const facts = (f: Partial<PublicationFacts> = {}): PublicationFacts => ({ employment: "active", sandbox: "READY", newerKept: null, ungranted: [], ...f });

test("a note whose employee is employed, whose desk is READY, that nothing newer replaced and whose grants stand goes", () => {
  assert.deepEqual(standingOf(facts()), { kind: "go" });
  // A suspended employee, or one on probation, is still employed: its note is kept.
  assert.deepEqual(standingOf(facts({ employment: "suspended" })), { kind: "go" });
  assert.deepEqual(standingOf(facts({ employment: "probation" })), { kind: "go" });
});

test("an employee who left, or a desk frozen or deleted, retires the note -- checked before anything else", () => {
  for (const employment of ["archived", "deleted", null]) {
    const s = standingOf(facts({ employment, sandbox: "ARCHIVED", newerKept: "x", ungranted: ["share:1"] }));
    assert.deepEqual(s, { kind: "end", state: "retired", reason: "Its employee left before it was kept." }, String(employment));
  }
  for (const sandbox of ["DELETING", "DELETED", null]) assert.deepEqual(standingOf(facts({ sandbox })), { kind: "end", state: "retired", reason: "Its employee's desk was deleted before it was kept." });
  assert.deepEqual(standingOf(facts({ sandbox: "ARCHIVED" })), { kind: "end", state: "retired", reason: "Its employee's desk is frozen: it was not kept." });
  // Once written, the same: its employee or its desk gone ends it.
  assert.equal(standingOf(facts({ employment: "archived" }), true).kind, "end");
  assert.equal(standingOf(facts({ sandbox: "ARCHIVED" }), true).kind, "end");
});

test("a desk that cannot take a note now makes it wait -- unless the note was already written into it", () => {
  for (const sandbox of ["PROVISIONING", "FAILED"]) {
    assert.deepEqual(standingOf(facts({ sandbox, newerKept: "x" })), { kind: "wait", why: `its employee's sandbox is ${sandbox}` });
    assert.deepEqual(standingOf(facts({ sandbox }), true), { kind: "go" });
  }
});

test("a note of the same name accepted after it and kept retires it; a grant no longer standing quarantines it, naming what", () => {
  assert.deepEqual(standingOf(facts({ newerKept: "e2", ungranted: ["share:1"] })), { kind: "end", state: "retired", reason: "A note of the same name accepted after it (e2) is kept instead." });
  assert.deepEqual(standingOf(facts({ ungranted: ["connector:github", "knowledge:abc"] })), { kind: "end", state: "quarantined", reason: "It rests on what its employee is no longer let use: connector:github, knowledge:abc." });
  assert.deepEqual(standingOf(facts({ newerKept: "e2" }), true).kind, "end");
  assert.deepEqual(standingOf(facts({ ungranted: ["share:1"] }), true).kind, "end");
});

test("a reason names as many scopes as it holds, then how many more; the whole stays within a reason's length", () => {
  const many = Array.from({ length: 500 }, (_, i) => `share:00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
  const s = standingOf(facts({ ungranted: many }));
  assert.equal(s.kind, "end");
  const reason = s.kind === "end" ? s.reason : "";
  assert.ok(reason.length <= 2000, String(reason.length));
  assert.match(reason, /\(and \d+ more\)\.$/);
  assert.equal(scopesText(["a", "b"]), "a, b");
  assert.equal(scopesText(["aaaa", "bbbb", "cccc"], 12), "aaaa, bbbb (and 1 more)");
});

test("the policy: allow goes; deny and an approval nothing asks for retire it, naming the decision", () => {
  assert.deepEqual(promotion("allow", [], "dec-1"), { kind: "go" });
  assert.deepEqual(promotion("deny", ["RULE_DENIED"], "dec-2"), { kind: "end", state: "retired", reason: "The account's policy in effect does not let it become what its employee recalls (RULE_DENIED; decision dec-2)." });
  assert.deepEqual(promotion("deny", [], "dec-3"), { kind: "end", state: "retired", reason: "The account's policy in effect does not let it become what its employee recalls (deny; decision dec-3)." });
  const asked = promotion("require_approval", ["APPROVAL_REQUIRED"], "dec-4");
  assert.equal(asked.kind === "end" ? asked.state : null, "retired");
  assert.match(asked.kind === "end" ? asked.reason : "", /approval_unsupported; decision dec-4/);
});

test("a desk that answered without taking it, and a write given up on, say why", () => {
  assert.equal(refusedBy("quota"), "Its employee's desk had no room for it: it was not kept.");
  assert.equal(refusedBy("frozen"), "Its employee's desk is frozen (its employee was archived): it was not kept.");
  assert.equal(gaveUp("the allocator cannot be reached"), "Orbit Web could not write it into its employee's desk: the allocator cannot be reached");
  assert.equal(gaveUp("x".repeat(5000)).length, 2000);
});
