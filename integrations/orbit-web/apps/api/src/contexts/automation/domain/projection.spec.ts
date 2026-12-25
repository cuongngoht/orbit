// An event's fields as rules read them: a flat projection of its JSON, deterministic, bounded whatever the body is --
// in UTF-8 bytes, as the database keeps it -- and holding nothing that could not be kept as it was sent.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fieldOf, PROJECTION_LIMITS, projectPayload } from "./projection.js";

const bytesOf = (v: unknown): number => Buffer.byteLength(JSON.stringify(v), "utf8");

test("an object's scalars are read under dotted paths, a list's values as one list, the same key across a list's objects as one list", () => {
  const p = projectPayload({
    action: "opened",
    issue: { number: 42, title: "Login fails", draft: false, closed_at: null, labels: [{ name: "bug" }, { name: "p1" }], assignees: ["mai", "lan"] },
    ratio: 0.25,
  });
  assert.deepEqual(p, {
    action: "opened",
    "issue.number": 42,
    "issue.title": "Login fails",
    "issue.draft": false,
    "issue.closed_at": null,
    "issue.labels.name": ["bug", "p1"],
    "issue.assignees": ["mai", "lan"],
    ratio: 0.25,
  });
  assert.equal(fieldOf(p as NonNullable<typeof p>, "issue.number"), 42);
  assert.equal(fieldOf(p as NonNullable<typeof p>, "issue.missing"), undefined);
  assert.equal(fieldOf(p as NonNullable<typeof p>, "toString"), undefined);
});

test("only a JSON object is an event", () => {
  for (const body of [null, [], [{ a: 1 }], "text", 42, true]) assert.equal(projectPayload(body), null, JSON.stringify(body));
  assert.deepEqual(projectPayload({}), {});
});

test("a key that cannot be part of a path is passed over, and nothing reaches a prototype through one", () => {
  const body = JSON.parse('{"__proto__": {"polluted": 1}, "constructor": {"x": 1}, "prototype": 2, "a.b": 1, "has space": 1, "tab\\tkey": 1, "ok": 1}') as unknown;
  const p = projectPayload(body);
  assert.deepEqual(p, { ok: 1 });
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  assert.equal(projectPayload({ ["k".repeat(65)]: 1, ["k".repeat(64)]: 2 })?.["k".repeat(64)], 2);
  assert.equal(Object.keys(projectPayload({ ["k".repeat(65)]: 1 }) ?? {}).length, 0);
});

test("a value deeper than the bound, or within more lists than the bound, is left out -- never guessed at", () => {
  const deep = (n: number): unknown => (n === 0 ? "leaf" : { k: deep(n - 1) });
  const at = (n: number): string => Array.from({ length: n }, () => "k").join(".");
  assert.equal(projectPayload(deep(PROJECTION_LIMITS.depth) as object)?.[at(PROJECTION_LIMITS.depth)], "leaf");
  assert.deepEqual(projectPayload(deep(PROJECTION_LIMITS.depth + 1) as object), {});
  const lists = (n: number): unknown => (n === 0 ? "leaf" : [lists(n - 1)]);
  assert.deepEqual(projectPayload({ v: lists(PROJECTION_LIMITS.nesting - 1) }), { v: ["leaf"] });
  assert.deepEqual(projectPayload({ v: lists(PROJECTION_LIMITS.nesting + 5) }), {});
});

test("at most so many paths, values a list and characters a text: what falls past a bound is left out, a text is cut", () => {
  const many = Object.fromEntries(Array.from({ length: PROJECTION_LIMITS.fields + 50 }, (_, i) => [`f${i}`, i]));
  assert.equal(Object.keys(projectPayload(many) ?? {}).length, PROJECTION_LIMITS.fields);
  const list = projectPayload({ xs: Array.from({ length: PROJECTION_LIMITS.values + 10 }, (_, i) => i) })?.xs;
  assert.ok(Array.isArray(list) && list.length === PROJECTION_LIMITS.values);
  const text = projectPayload({ t: "a".repeat(PROJECTION_LIMITS.text + 100) })?.t;
  assert.equal(typeof text === "string" ? text.length : -1, PROJECTION_LIMITS.text);
});

test("a text is cut between two characters, never inside one: half of a pair is not left behind", () => {
  // Each 😀 is two UTF-16 units: cut at an odd unit, the cut would split one.
  const emoji = `x${"😀".repeat(PROJECTION_LIMITS.text)}`;
  const t = projectPayload({ t: emoji })?.t as string;
  assert.ok(t.length <= PROJECTION_LIMITS.text && t.length >= PROJECTION_LIMITS.text - 1, String(t.length));
  assert.doesNotMatch(t, /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
});

test("the projection is bounded in UTF-8 bytes as JSON, whatever its characters are", () => {
  // Two-byte and three-byte characters: counted as characters, the bound would be passed two or three times over.
  for (const ch of ["é", "ệ", "語", "😀"]) {
    const body = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`field${i}`, ch.repeat(Math.floor(3000 / ch.length))]));
    const p = projectPayload(body);
    assert.ok(p !== null && Object.keys(p).length > 0);
    assert.ok(bytesOf(p) <= PROJECTION_LIMITS.bytes, `${ch}: ${bytesOf(p)} bytes`);
  }
  const lists = { xs: Array.from({ length: 40 }, (_, i) => ({ name: `語${"é".repeat(800)}${i}` })) };
  assert.ok(bytesOf(projectPayload(lists)) <= PROJECTION_LIMITS.bytes);
});

test("a number written with an exponent is left out (as the database keeps it, its digits would pass any bound); an ordinary one is kept", () => {
  const p = projectPayload({ big: 1e300, small: 1e-7, edge: 1e21, plain: 123456789012345680000, neg: -0.5, zero: 0 });
  assert.deepEqual(p, { plain: 123456789012345680000, neg: -0.5, zero: 0 });
  const many = Object.fromEntries(Array.from({ length: PROJECTION_LIMITS.fields }, (_, i) => [`n${i}`, Array.from({ length: PROJECTION_LIMITS.values }, () => 1.5e300)]));
  assert.deepEqual(projectPayload(many), {});
});

test("a text that cannot be kept as it was sent -- a NUL, half of a surrogate pair -- is left out; a whole pair is kept", () => {
  const body = JSON.parse('{"nul": "a\\u0000b", "high": "a\\ud83db", "low": "\\ude00c", "pair": "\\ud83d\\ude00", "list": ["ok", "\\ud800", "fine"]}') as unknown;
  assert.deepEqual(projectPayload(body), { pair: "😀", list: ["ok", "fine"] });
});

test("the same body is read the same way every time", () => {
  const body = { b: [3, 1, 2], a: { z: "x", y: [{ k: 1 }, { k: 2 }] } };
  assert.deepEqual(projectPayload(body), projectPayload(structuredClone(body)));
  assert.deepEqual(Object.keys(projectPayload(body) ?? {}), ["b", "a.z", "a.y.k"]);
});
