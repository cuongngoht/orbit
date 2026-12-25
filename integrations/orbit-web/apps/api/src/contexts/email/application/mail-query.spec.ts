// A SEARCH OF A MAILBOX (0.8.2), as an employee asks one: words, a sender, and days -- each held to what neither
// provider's search syntax reads as an operator, words lower case, days of the calendar, and at least one of the four.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isQueryAddress, isSafeQuery, mailQueryOf, queryDay, queryWords } from "./mail-query.js";

test("a search's words are letters and digits (marks only inside a word), lower case, at most twenty", () => {
  assert.deepEqual(queryWords("  Invoice  MARCH 2026 "), ["invoice", "march", "2026"]);
  assert.deepEqual(queryWords("O'Brien e-mail ada@contoso.example v1.2 Ünïcödé 請求書"), ["o'brien", "e-mail", "ada@contoso.example", "v1.2", "ünïcödé", "請求書"]);
  assert.deepEqual(queryWords("a OR b AND NOT c"), ["a", "or", "b", "and", "not", "c"], "an operator is a word");
  for (const bad of ['"quoted"', "back\\slash", "from:ada", "subject:(x)", "wild*", "-excluded", "'leading", ".dot", "a\u0000b", "", "   ", "\u202eevil", Array.from({ length: 21 }, (_, i) => `w${i}`).join(" ")]) {
    assert.equal(queryWords(bad), null, JSON.stringify(bad));
  }
});

test("a sender is a plain address, and a day is one of the calendar's since 1970", () => {
  assert.ok(isQueryAddress("ada.lovelace+news@contoso.example"));
  for (const bad of ["ada", "ada@", "@contoso.example", "a b@x.example", 'ada"@x.example', "ada@x..example", "a:b@x.example", `${"a".repeat(65)}@x.example`, "ada@(x).example"]) assert.equal(isQueryAddress(bad), false, bad);
  assert.deepEqual(queryDay("2026-02-28"), [2026, 2, 28]);
  for (const bad of ["2026-02-30", "2026-13-01", "1969-12-31", "2026-2-1", "26-02-01", "2026-02-01T00:00", ""]) assert.equal(queryDay(bad), null, bad);
});

test("an employee's search names at least one of the four, each as the rules say", () => {
  const errors: string[] = [];
  assert.deepEqual(mailQueryOf({ text: " Invoice ", from: "ada@contoso.example", after: "2026-01-01", before: "2026-02-01" }, errors), { text: "Invoice", from: "ada@contoso.example", after: "2026-01-01", before: "2026-02-01" });
  assert.deepEqual(errors, []);
  assert.deepEqual(mailQueryOf({ text: "invoice", from: null, after: "" }, errors), { text: "invoice", from: null, after: null, before: null });
  assert.deepEqual(errors, []);

  const refused: string[] = [];
  mailQueryOf({}, refused);
  assert.deepEqual(refused, ["name text, from, after or before to search for"]);
  const all: string[] = [];
  mailQueryOf({ text: "from:x", from: "nobody", after: "yesterday", before: 7 }, all);
  assert.equal(all.length, 4, all.join("; "));
  const long: string[] = [];
  mailQueryOf({ text: "a".repeat(201) }, long);
  assert.equal(long.length, 1);
});

test("what an adapter writes is checked again: an unsafe query is never one it writes", () => {
  assert.ok(isSafeQuery({ text: "invoice", from: "ada@contoso.example", after: "2026-01-01", before: null }));
  assert.ok(!isSafeQuery({ text: '" OR from:boss', from: null, after: null, before: null }));
  assert.ok(!isSafeQuery({ text: null, from: 'x" OR "y', after: null, before: null }));
  assert.ok(!isSafeQuery({ text: null, from: null, after: "2026-01-01 OR", before: null }));
});
