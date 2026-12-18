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
});
