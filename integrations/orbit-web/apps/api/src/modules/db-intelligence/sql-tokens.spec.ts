// The words of a statement, as PostgreSQL's own scanner tells them apart (sql-tokens.ts).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { smallLetters, sqlTokens } from "./sql-tokens.js";

const wordsOf = (sql: string): string => {
  const read = sqlTokens(sql);
  return read.ok ? read.tokens.map((t) => t.value).join(" · ") : read.code;
};

describe("SQL taken apart as PostgreSQL takes it apart", () => {
  test("words, names, strings, numbers and signs", () => {
    const cases: [string, string][] = [
      ['SELECT a.b, "C d" FROM t', "SELECT · a · . · b · , · C d · FROM · t"],
      ["số$1 + with\u00a0payroll", "số$1 · + · with\u00a0payroll"],
      ["'a''b' 'c\\' \"d\"\"e\"", "a'b · c\\ · d\"e"],
      ["N'x' b'01' x'1F'", "N · x · b · 01 · x · 1F"],
      ["1 1.5e3 .5 1. 2E-1 $1 $12", "1 · 1.5e3 · .5 · 1. · 2E-1 · $1 · $12"],
      ["a::int[] := (b)[1] .. ;", "a · :: · int · [ · ] · := · ( · b · ) · [ · 1 · ] · .. · ;"],
      // A sign at the end of one made of SQL's own signs is a sign of its own.
      ["a*-1 a->>'b' a@-1 a<=-1 a||'b'", "a · * · - · 1 · a · ->> · b · a · @- · 1 · a · <= · - · 1 · a · || · b"],
    ];
    for (const [sql, words] of cases) assert.equal(wordsOf(sql), words, sql);
  });

  test("where a comment begins and ends", () => {
    const cases: [string, string][] = [
      ["a -- b\nc", "a · c"],
      ["a -- b\rc", "a · c"],
      ["a --b", "a"],
      ["a /* b /* c */ d */ e", "a · e"],
      ["a /*/ b */ c /***/ d /**/e", "a · c · d · e"],
      ["a +-- b\nc", "a · + · c"],
      ["a +/* b */ c", "a · + · c"],
      ["'-- a' \"/* b\"", "-- a · /* b"],
      ["a /* b", "sql_unterminated_comment"],
      ["a /* /* b */", "sql_unterminated_comment"],
    ];
    for (const [sql, words] of cases) assert.equal(wordsOf(sql), words, sql);
  });

  test("what is read otherwise by one version or another, or not at all, is refused", () => {
    const cases: [string, string][] = [
      ["SELECT 1e5FROM t", "sql_number_joined"],
      ["1_000", "sql_number_joined"],
      ["0x1F", "sql_number_joined"],
      ["1..2", "sql_number_joined"],
      ["$1a", "sql_number_joined"],
      ["$$a$$", "sql_dollar_quote_forbidden"],
      ["$t$a$t$", "sql_dollar_quote_forbidden"],
      ["E'a\\'b'", "sql_escape_string_forbidden"],
      ["e'a'", "sql_escape_string_forbidden"],
      ["U&'a'", "sql_escape_string_forbidden"],
      ['u&"a"', "sql_escape_string_forbidden"],
      ["'a", "sql_unterminated_string"],
      ["'a''", "sql_unterminated_string"],
      ['"a', "sql_unterminated_ident"],
      ['""', "sql_unterminated_ident"],
      ["a \\ b", "sql_unsupported_char"],
      ["{a}", "sql_unsupported_char"],
      ["a\0b", "sql_nul_byte"],
    ];
    for (const [sql, code] of cases) assert.equal(wordsOf(sql), code, sql);
  });

  test("each says where it stands, and only the letters of ASCII are small or capital", () => {
    const sql = "SELECT /* a */ 'b''c' AS \"D\" -- e\n FROM t.u";
    const read = sqlTokens(sql);
    assert.ok(read.ok);
    assert.deepEqual(read.tokens.map((t) => sql.slice(t.at, t.end)), ["SELECT", "'b''c'", "AS", '"D"', "FROM", "t", ".", "u"]);
    assert.deepEqual(read.tokens.map((t) => t.kind), ["word", "string", "word", "quoted_ident", "word", "word", "punct", "word"]);
    assert.equal(smallLetters("Ngày_GỬI"), "ngày_gỬi");
    // (An S that is none: `ſelect` is a name there, and no word of SQL's.)
    assert.deepEqual(sqlTokens("ſelect").ok && sqlTokens("ſelect"), { ok: true, tokens: [{ kind: "word", value: "ſelect", upper: "ſELECT", at: 0, end: 6 }] });
  });
});
