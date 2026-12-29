import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { validateReadOnlySql, type SqlAllowlistPolicy } from "./sql-allowlist.js";

const POLICY: SqlAllowlistPolicy = {
  allowedSchemas: ["app_data"],
  allowedTables: ["freight_quotes", "lanes"],
  allowedViews: ["v_active_quotes"],
  allowedFunctions: ["app_data.safe_quote_status"],
  allowExplain: true,
};

describe("dialect-aware PostgreSQL read-only SQL allow-list", () => {
  test("accepts single parameterized SELECT and safe non-executing EXPLAIN on approved schema & tables", () => {
    const ok = validateReadOnlySql(
      "SELECT id, rate_usd, count(*) OVER () FROM app_data.freight_quotes WHERE company_id = $1 AND valid_to > $2 ORDER BY id;",
      ["co-alpha", "2026-12-15T12:00:00Z"],
      POLICY,
    );
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.equal(ok.kind, "select");
      assert.deepEqual(ok.relations, [{ schema: "app_data", name: "freight_quotes" }]);
      assert.equal(ok.maxParamIndex, 2);
    }

    const cte = validateReadOnlySql(
      "WITH active AS (SELECT id, rate_usd FROM app_data.freight_quotes WHERE company_id = $1) SELECT id, rate_usd FROM active",
      ["co-alpha"],
      POLICY,
    );
    assert.equal(cte.ok, true);

    const explain = validateReadOnlySql(
      "EXPLAIN (COSTS, FORMAT JSON) SELECT id FROM app_data.freight_quotes WHERE company_id = $1",
      ["co-alpha"],
      POLICY,
    );
    assert.equal(explain.ok, true);
    if (explain.ok) assert.equal(explain.kind, "explain");
  });

  test("rejects multi-statement, writable CTEs, locking clauses, EXPLAIN ANALYZE, unsafe functions, unapproved schemas & tables, and param mismatches", () => {
    const cases: [string, unknown[], string][] = [
      ["SELECT id FROM app_data.freight_quotes; DROP TABLE app_data.freight_quotes", [], "sql_multi_statement"],
      ["WITH del AS (DELETE FROM app_data.freight_quotes RETURNING id) SELECT * FROM del", [], "sql_forbidden_keyword"],
      ["WITH upd AS (UPDATE app_data.freight_quotes SET rate_usd = 0 RETURNING id) SELECT * FROM upd", [], "sql_forbidden_keyword"],
      ["SELECT id FROM app_data.freight_quotes FOR UPDATE", [], "sql_locking_clause_forbidden"],
      ["SELECT id FROM app_data.freight_quotes FOR SHARE", [], "sql_locking_clause_forbidden"],
      ["EXPLAIN ANALYZE SELECT id FROM app_data.freight_quotes", [], "sql_explain_analyze_forbidden"],
      ["EXPLAIN (ANALYZE true, FORMAT JSON) SELECT id FROM app_data.freight_quotes", [], "sql_explain_analyze_forbidden"],
      ["SELECT pg_read_file('/etc/passwd')", [], "sql_unsafe_function"],
      ["SELECT pg_sleep(10)", [], "sql_unsafe_function"],
      ["SELECT dblink('host=evil', 'SELECT 1')", [], "sql_unsafe_function"],
      ["SELECT set_config('search_path', 'pg_catalog', false)", [], "sql_unsafe_function"],
      ["SELECT custom_unlisted_fn(id) FROM app_data.freight_quotes", [], "sql_function_not_allowed"],
      ["SELECT * FROM pg_catalog.pg_shadow", [], "sql_system_schema_forbidden"],
      ["SELECT * FROM secret_schema.users", [], "sql_schema_not_allowed"],
      ["SELECT * FROM app_data.secret_credentials", [], "sql_relation_not_allowed"],
      ["SELECT $$dollar$$ FROM app_data.freight_quotes", [], "sql_dollar_quote_forbidden"],
      ["SELECT id FROM app_data.freight_quotes WHERE company_id = $1", [], "sql_param_count_mismatch"],
      ["SET statement_timeout = 0", [], "sql_statement_not_allowed"],
      ["COPY app_data.freight_quotes TO '/tmp/x'", [], "sql_statement_not_allowed"],
    ];
    for (const [sql, params, expectedCode] of cases) {
      const res = validateReadOnlySql(sql, params, POLICY);
      assert.equal(res.ok, false, `expected refusal for: ${sql}`);
      if (!res.ok) assert.equal(res.code, expectedCode, `wrong code for "${sql}": got ${res.code} (${res.message})`);
    }
  });

  test("a table nobody approved is found wherever a query may read it", () => {
    const cases: [string, string][] = [
      ["SELECT * FROM lanes, payroll", "sql_relation_not_allowed"],
      ["SELECT * FROM lanes l, (SELECT 1 AS x) y, app_data.payroll p", "sql_relation_not_allowed"],
      ["SELECT * FROM lanes l JOIN freight_quotes q ON l.limit = q.id, payroll", "sql_relation_not_allowed"],
      ["SELECT * FROM (payroll CROSS JOIN lanes)", "sql_relation_not_allowed"],
      ["SELECT * FROM ((SELECT id FROM lanes) UNION (SELECT id FROM payroll)) x", "sql_relation_not_allowed"],
      ["SELECT (SELECT max(salary) FROM payroll) AS top FROM lanes", "sql_relation_not_allowed"],
      ["SELECT id FROM lanes UNION ALL TABLE payroll", "sql_forbidden_keyword"],
      // The name WITH gives is a table's still, in its own body, before it, and outside of the statement it stands in.
      ["WITH payroll AS (SELECT * FROM payroll) SELECT * FROM payroll", "sql_relation_not_allowed"],
      ["WITH a AS (SELECT * FROM payroll), payroll AS (SELECT 1 AS x) SELECT * FROM a", "sql_relation_not_allowed"],
      ["SELECT * FROM (WITH payroll AS (SELECT 1 AS x) SELECT x FROM payroll) y, payroll", "sql_relation_not_allowed"],
      ['WITH "PAYROLL" AS (SELECT 1 AS x) SELECT * FROM payroll', "sql_relation_not_allowed"],
      ["SELECT * FROM app_data.pg_catalog.pg_authid", "sql_invalid_relation"],
      ["SELECT * FROM ONLY (payroll)", "sql_invalid_relation"],
      ['SELECT * FROM U&"p\\0061yroll"', "sql_escape_string_forbidden"],
      ["SELECT * FROM lanes, LATERAL (SELECT 1 AS x) y", "sql_lateral_forbidden"],
    ];
    for (const [sql, code] of cases) {
      const res = validateReadOnlySql(sql, [], POLICY);
      assert.equal(res.ok ? "allowed" : res.code, code, sql);
    }
    // Where every table of its schemas is approved, those schemas are still all there is.
    const all = { ...POLICY, allowedTables: [], allowedViews: [] };
    for (const [sql, code] of [
      ["SELECT * FROM lanes, secret_schema.payroll", "sql_schema_not_allowed"],
      ["SELECT * FROM lanes, pg_catalog.pg_authid", "sql_system_schema_forbidden"],
      ["SELECT * FROM pg_stat_activity", "sql_system_schema_forbidden"],
      ["SELECT * FROM app_data.pg_catalog.pg_authid", "sql_invalid_relation"],
    ] as const) {
      const res = validateReadOnlySql(sql, [], all);
      assert.equal(res.ok ? "allowed" : res.code, code, sql);
    }
  });

  test("what is no table is not taken for one, and each one read is said with its place", () => {
    const cases: [string, string[]][] = [
      ["SELECT EXTRACT(year FROM valid_to) AS y, substring(lane FROM 1 FOR 3) FROM freight_quotes WHERE lane IS DISTINCT FROM id", ["freight_quotes"]],
      ["SELECT q.id AS from, l.id FROM app_data.freight_quotes AS q, lanes l WHERE q.id = l.id ORDER BY 1, 2", ["app_data.freight_quotes", "lanes"]],
      ["WITH RECURSIVE up AS (SELECT id FROM lanes UNION SELECT l.id FROM lanes l JOIN up ON up.id = l.id) SELECT id FROM up", ["lanes", "lanes"]],
      ["WITH a AS (SELECT id FROM lanes), b AS (SELECT id FROM a) SELECT * FROM b, a", ["lanes"]],
      ["SELECT * FROM (lanes l JOIN freight_quotes q ON true) LEFT JOIN v_active_quotes v USING (id)", ["lanes", "freight_quotes", "v_active_quotes"]],
      ["\n  SELECT status FROM app_data.safe_quote_status(1) s, ONLY lanes ;", ["ONLY lanes"]],
    ];
    for (const [sql, places] of cases) {
      const res = validateReadOnlySql(sql, [], POLICY);
      assert.ok(res.ok, `${sql}: ${res.ok ? "" : res.message}`);
      assert.deepEqual(res.reads.map((r) => res.normalizedSql.slice(r.at, r.end)), places, sql);
    }
    const named = validateReadOnlySql('SELECT 1 FROM lanes LEFT JOIN lanes l ON true, lanes AS m, "lanes", app_data.lanes WHERE true', [], POLICY);
    assert.ok(named.ok);
    assert.deepEqual(named.reads.map((r) => [r.relation, r.unnamed]), [['"lanes"', true], ['"lanes"', false], ['"lanes"', false], ['"lanes"', true], ['"app_data"."lanes"', true]]);
  });

  // (Each of these is put to PostgreSQL itself in tests/integration/database-answers.spec.ts.)
  test("a statement is checked as PostgreSQL reads it, and not as it looks", () => {
    const NBSP = "\u00a0";
    const cases: [string, string][] = [
      // After AS and after a dot a word is a name, whatever word it is; and what follows such a name is a word again.
      ["SELECT salary AS as FROM payroll", "sql_relation_not_allowed"],
      ["SELECT (SELECT p.salary + q.as FROM payroll p LIMIT 1) FROM (SELECT 1 AS as) q", "sql_relation_not_allowed"],
      ["SELECT * FROM unnest(ARRAY[1]) WITH ORDINALITY AS materialized (a, b), ordinality", "sql_relation_not_allowed"],
      ["SELECT salary --x\rFROM payroll", "sql_relation_not_allowed"],
      ["SELECT salary +-- WITH payroll AS (SELECT 1)\n 0 FROM payroll", "sql_relation_not_allowed"],
      ["SELECT salary +/* WITH payroll AS (SELECT 1) */ 0 FROM payroll", "sql_relation_not_allowed"],
      [`WITH with${NBSP}payroll AS (SELECT 1) SELECT * FROM payroll`, "sql_relation_not_allowed"],
      // A function is called by a field's name, too, and by one it shares with another.
      ["SELECT ('b'::text).pay_of FROM lanes", "sql_field_of_value"],
      ["SELECT (l).pay_of FROM lanes l", "sql_field_of_value"],
      ["SELECT (ARRAY['b'])[1].pay_of FROM lanes l", "sql_field_of_value"],
      ["SELECT secret_schema.lower('x')", "sql_function_not_allowed"],
      ["SELECT app_data.lower('x')", "sql_function_not_allowed"],
      ["SELECT a.b.lower('x')", "sql_function_not_allowed"],
      ["SELECT 1 OPERATOR(secret_schema.+) 1", "sql_function_not_allowed"],
      ['SELECT "pay_of"(1)', "sql_function_not_allowed"],
      ["SELECT lpad('x', 1000000000)", "sql_function_not_allowed"],
      // What is in a catalog is told by these types.
      ["SELECT 16400::regclass", "sql_type_not_allowed"],
      ["SELECT CAST('payroll' AS pg_catalog.regclass)", "sql_type_not_allowed"],
      ["SELECT '{16400}'::_regrole", "sql_type_not_allowed"],
      ['SELECT "regproc" \'now\'', "sql_type_not_allowed"],
      // An EXPLAIN that runs what it explains, whatever it is called.
      ['EXPLAIN ("analyze") SELECT 1', "sql_explain_analyze_forbidden"],
      ["EXPLAIN (COSTS off, ANALYSE) SELECT 1", "sql_explain_analyze_forbidden"],
      ["EXPLAIN (WAL) SELECT 1", "sql_explain_option"],
      ["EXPLAIN DELETE FROM lanes", "sql_statement_not_allowed"],
      ["SELECT (1", "sql_unbalanced_parens"],
      ["SELECT ARRAY[1)", "sql_unbalanced_parens"],
      ["SELECT 1;;", "sql_multi_statement"],
      ["SELECT 1; SELECT 2", "sql_multi_statement"],
      ["-- nothing", "sql_empty"],
      ["SELECT comment FROM lanes", "sql_forbidden_keyword"],
      ["SELECT 1 INTO x", "sql_forbidden_keyword"],
    ];
    for (const [sql, code] of cases) {
      const res = validateReadOnlySql(sql, [], POLICY);
      assert.equal(res.ok ? "allowed" : res.code, code, `${sql} ${res.ok ? "" : res.message}`);
    }
  });

  test("what does no harm is not refused for how it is written", () => {
    const cases: [string, unknown[]][] = [
      ["SELECT q.comment, q.set, q.\"order\" FROM (SELECT lane AS comment, id AS set, 1 AS \"order\" FROM freight_quotes) q", []],
      ["WITH paid (cid, amount) AS (SELECT company_id, sum(rate_usd) FROM freight_quotes GROUP BY company_id) SELECT cid FROM paid", []],
      ["SELECT v.label, t.n FROM (VALUES (1, 'a')) AS v (id, label), generate_series(1, 3) t (n), unnest(ARRAY[1, 2]) WITH ORDINALITY u (x, i)", []],
      ["SELECT id FROM lanes ORDER BY id OFFSET 5 ROWS FETCH NEXT 5 ROWS ONLY", []],
      ["SELECT company_id, sum(rate_usd) FROM freight_quotes GROUP BY ROLLUP (company_id)", []],
      ["SELECT sum(rate_usd) FROM freight_quotes GROUP BY GROUPING SETS ((lane), CUBE (company_id, lane), ())", []],
      ["SELECT rate_usd::numeric(10, 2), lane::character varying(3), valid_to::timestamp(3) FROM freight_quotes;", []],
      ["SELECT lag(id) OVER (PARTITION BY lane ORDER BY valid_to), count(*) FILTER (WHERE rate_usd > 1) OVER w FROM freight_quotes WINDOW w AS (ORDER BY id)", []],
      ["SELECT id FROM lanes WHERE lane LIKE ('%' || $1) OR lane NOT ILIKE ($2) OR (1, 2) = ANY (SELECT 1, 2) AND id IN (1, 2)", ["a", "b"]],
      ["SELECT EXTRACT(epoch FROM valid_to - valid_from), CAST(id AS int), pg_catalog.lower(lane), INTERVAL '1 day' FROM freight_quotes", []],
      ["SELECT app_data.safe_quote_status(1), safe_quote_status(2), \"safe_quote_status\"(3)", []],
      ["SELECT ngày, số_lượng AS số FROM lanes; -- and that is all", []],
      ["SELECT 'it''s -- no comment; SELECT 1', $1::jsonb -> 'a' ->> 'b', ARRAY[[1, 2], [3, 4]][1:2][1]", ["{}"]],
      ["EXPLAIN SELECT id FROM lanes", []],
      ["EXPLAIN (COSTS off, FORMAT json) SELECT id FROM lanes", []],
    ];
    for (const [sql, params] of cases) {
      const res = validateReadOnlySql(sql, params, POLICY);
      assert.ok(res.ok, `${sql}: ${res.ok ? "" : `${res.code} ${res.message}`}`);
    }
  });

  test("what only the database can tell is said, for it to be asked", () => {
    const read = (sql: string) => {
      const res = validateReadOnlySql(sql, [], POLICY);
      assert.ok(res.ok, `${sql}: ${res.ok ? "" : res.message}`);
      return res;
    };
    // The names a function of its own could go by.
    const calls = read("SELECT lower(l.lane), pg_catalog.upper('x'), rank() OVER (ORDER BY id), like('x'), l.id FROM app_data.lanes l GROUP BY CUBE (l.lane)");
    assert.deepEqual([calls.called, calls.fields], [["lower", "rank", "over", "like", "cube"], ["lane", "id"]]);
    // A column with its table's schema before it, and where that stands.
    const long = read("EXPLAIN SELECT app_data.lanes.id, lanes.id FROM app_data.lanes");
    assert.deepEqual(long.qualified.map((q) => [q.schema, q.name, long.normalizedSql.slice(q.at, q.end)]), [["app_data", "lanes", "app_data.lanes"]]);
    assert.equal(long.normalizedSql, "SELECT app_data.lanes.id, lanes.id FROM app_data.lanes");
    // Whether it reads more of a table than it names.
    const all = (sql: string): boolean => read(sql).everything;
    for (const sql of ["SELECT * FROM lanes", "SELECT l.*, 1 FROM lanes l", "SELECT l FROM lanes l", "SELECT count(lanes) FROM lanes", "SELECT id FROM lanes NATURAL JOIN freight_quotes", "SELECT x FROM lanes AS l (x)"]) {
      assert.equal(all(sql), true, sql);
    }
    for (const sql of ["SELECT count(*) FROM lanes", "SELECT id * 2 FROM lanes l", "SELECT l.id * (1) FROM lanes l", "SELECT id FROM lanes, (VALUES (1)) v (n)"]) assert.equal(all(sql), false, sql);
    const { names } = read('SELECT l.id AS x, "Lane" FROM lanes l WHERE Total > 1');
    assert.deepEqual(["id", "Lane", "total", "x", "lane"].map((n) => names.has(n)), [true, true, true, false, false]);
  });
});
