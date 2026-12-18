// DIALECT-AWARE POSTGRESQL SINGLE-STATEMENT READ-ONLY ALLOW-LIST VALIDATOR (ADR 0065 §11.1):
// Never a text prefix or naive keyword check. Tokenizes PostgreSQL SQL lexically (handling single/double quotes,
// line/block comments, dollar quotes, placeholders, identifiers, operators) and structurally validates:
//   - Exactly one statement (no multi-statement `;` injection).
//   - Only read-only SELECT (or non-executing EXPLAIN (COSTS, FORMAT JSON) SELECT).
//   - Rejects ALL mutating/DDL/DCL/TCL/locking/session/extension tokens anywhere (including inside WITH CTEs).
//   - Rejects ALL unsafe / admin / file / network / sleep functions and enforces explicit function allow-list.
//   - Resolves EVERY FROM / JOIN relation against explicit allowedSchemas and allowedTables/allowedViews.
//   - Rejects system catalogs (pg_catalog, information_schema, pg_toast) in free-form queries.
//   - Validates bound parameter placeholders ($1..$N) strictly against supplied params length.

export interface SqlAllowlistPolicy {
  readonly allowedSchemas: readonly string[];
  readonly allowedTables: readonly string[];
  readonly allowedViews: readonly string[];
  readonly allowedFunctions: readonly string[];
  readonly allowExplain?: boolean;
  readonly maxSqlBytes?: number;
}

export type SqlValidationResult =
  | {
      ok: true;
      kind: "select" | "explain";
      normalizedSql: string;
      relations: { schema: string; name: string }[];
      functions: string[];
      maxParamIndex: number;
    }
  | { ok: false; code: string; message: string };

interface Token {
  kind: "word" | "quoted_ident" | "string" | "number" | "param" | "punct" | "op";
  value: string;
  upper: string;
}

// Disallowed keywords anywhere in a read-only statement (including writable CTEs, locking clauses, session/DDL/DCL).
const FORBIDDEN_KEYWORDS = new Set([
  "INSERT",
  "UPDATE",
  "DELETE",
  "MERGE",
  "CREATE",
  "ALTER",
  "DROP",
  "TRUNCATE",
  "GRANT",
  "REVOKE",
  "COPY",
  "DO",
  "CALL",
  "SET",
  "RESET",
  "LISTEN",
  "NOTIFY",
  "UNLISTEN",
  "PREPARE",
  "EXECUTE",
  "DEALLOCATE",
  "LOCK",
  "VACUUM",
  "ANALYZE",
  "ANALYSE",
  "CLUSTER",
  "REINDEX",
  "SECURITY",
  "DISCARD",
  "BEGIN",
  "COMMIT",
  "ROLLBACK",
  "SAVEPOINT",
  "CHECKPOINT",
  "LOAD",
  "IMPORT",
  "REFRESH",
  "COMMENT",
  "MOVE",
  "FETCH",
  "DECLARE",
  "CLOSE",
  "SHOW",
  "INTO", // blocks SELECT ... INTO new_table
]);

// Safe built-in pure scalar/aggregate functions permitted in read-only queries (plus connection allowedFunctions).
const BUILTIN_SAFE_FUNCTIONS = new Set([
  "count",
  "sum",
  "avg",
  "min",
  "max",
  "coalesce",
  "nullif",
  "greatest",
  "least",
  "lower",
  "upper",
  "length",
  "char_length",
  "substr",
  "substring",
  "trim",
  "btrim",
  "ltrim",
  "rtrim",
  "left",
  "right",
  "replace",
  "round",
  "floor",
  "ceil",
  "ceiling",
  "abs",
  "date_trunc",
  "extract",
  "to_char",
  "cast",
  "now",
  "current_timestamp",
  "current_date",
  "json_agg",
  "jsonb_agg",
  "json_build_object",
  "jsonb_build_object",
  "array_agg",
  "string_agg",
  "bool_and",
  "bool_or",
  "row_number",
  "rank",
  "dense_rank",
]);

// Explicitly dangerous functions ALWAYS denied even if misconfigured in allowedFunctions.
const ALWAYS_DENIED_FUNCTIONS = new Set([
  "pg_read_file",
  "pg_read_binary_file",
  "pg_ls_dir",
  "pg_stat_file",
  "pg_execute_server_program",
  "pg_terminate_backend",
  "pg_cancel_backend",
  "pg_reload_conf",
  "pg_rotate_logfile",
  "pg_sleep",
  "pg_sleep_for",
  "pg_sleep_until",
  "pg_advisory_lock",
  "pg_advisory_xact_lock",
  "pg_try_advisory_lock",
  "lo_import",
  "lo_export",
  "lo_get",
  "lo_put",
  "lo_create",
  "lo_unlink",
  "dblink",
  "dblink_exec",
  "dblink_connect",
  "dblink_connect_u",
  "query_to_xml",
  "query_to_xml_and_xmlschema",
  "table_to_xml",
  "database_to_xml",
  "set_config",
  "current_setting",
  "txid_current",
  "pg_export_snapshot",
  "pg_logical_slot_get_changes",
  "pg_create_logical_replication_slot",
]);

const FORBIDDEN_SCHEMAS = new Set(["pg_catalog", "information_schema", "pg_toast", "pg_temp"]);

const SQL_CLAUSE_WORDS_BEFORE_PAREN = new Set([
  "IN",
  "NOT",
  "AND",
  "OR",
  "WHERE",
  "HAVING",
  "ON",
  "USING",
  "VALUES",
  "SELECT",
  "FROM",
  "JOIN",
  "AS",
  "OVER",
  "FILTER",
  "WITHIN",
  "CASE",
  "WHEN",
  "THEN",
  "ELSE",
  "EXISTS",
  "ANY",
  "ALL",
  "SOME",
  "UNION",
  "INTERSECT",
  "EXCEPT",
  "WITH",
  "EXPLAIN",
  "DISTINCT",
  "GROUP",
  "ORDER",
  "PARTITION",
  "BY",
  "BETWEEN",
  "IS",
  "LIKE",
  "ILIKE",
  "SIMILAR",
  "TO",
  "RETURNING",
  "LIMIT",
  "OFFSET",
  "CAST",
  "EXTRACT",
  "INTERVAL",
  "ARRAY",
  "ROW",
  "NUMERIC",
  "DECIMAL",
  "VARCHAR",
  "CHAR",
  "CHARACTER",
  "TIMESTAMP",
  "TIMESTAMPTZ",
  "TIME",
]);

function tokenizeSql(sql: string): { ok: true; tokens: Token[] } | { ok: false; code: string; message: string } {
  if (sql.includes("\0")) return { ok: false, code: "sql_nul_byte", message: "SQL must not contain NUL bytes." };
  const tokens: Token[] = [];
  let i = 0;
  const n = sql.length;

  while (i < n) {
    const ch = sql[i] as string;
    // Whitespace
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    // Line comment --
    if (ch === "-" && sql[i + 1] === "-") {
      i += 2;
      while (i < n && sql[i] !== "\n") i += 1;
      continue;
    }
    // Block comment /* ... */ (supports nesting in PostgreSQL)
    if (ch === "/" && sql[i + 1] === "*") {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (sql[i] === "/" && sql[i + 1] === "*") {
          depth += 1;
          i += 2;
        } else if (sql[i] === "*" && sql[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      if (depth !== 0) return { ok: false, code: "sql_unterminated_comment", message: "Unterminated SQL block comment." };
      continue;
    }
    // Reject dollar-quoted strings ($tag$...$tag$ or $$...$$) to eliminate PL/pgSQL / ambiguous parsing vectors.
    if (ch === "$" && (sql[i + 1] === "$" || /[A-Za-z_]/.test(sql[i + 1] ?? ""))) {
      return { ok: false, code: "sql_dollar_quote_forbidden", message: "Dollar-quoted SQL strings are forbidden in governed read queries." };
    }
    // Parameter placeholder $1, $2 ...
    if (ch === "$" && /[0-9]/.test(sql[i + 1] ?? "")) {
      let j = i + 1;
      while (j < n && /[0-9]/.test(sql[j] ?? "")) j += 1;
      const val = sql.slice(i, j);
      tokens.push({ kind: "param", value: val, upper: val });
      i = j;
      continue;
    }
    // Single-quoted string literal (handle escaped '')
    if (ch === "'") {
      let j = i + 1;
      let out = "";
      let closed = false;
      while (j < n) {
        if (sql[j] === "'") {
          if (sql[j + 1] === "'") {
            out += "'";
            j += 2;
            continue;
          }
          closed = true;
          j += 1;
          break;
        }
        out += sql[j];
        j += 1;
      }
      if (!closed) return { ok: false, code: "sql_unterminated_string", message: "Unterminated SQL string literal." };
      tokens.push({ kind: "string", value: out, upper: out });
      i = j;
      continue;
    }
    // Double-quoted identifier
    if (ch === '"') {
      let j = i + 1;
      let out = "";
      let closed = false;
      while (j < n) {
        if (sql[j] === '"') {
          if (sql[j + 1] === '"') {
            out += '"';
            j += 2;
            continue;
          }
          closed = true;
          j += 1;
          break;
        }
        out += sql[j];
        j += 1;
      }
      if (!closed || out.length === 0) return { ok: false, code: "sql_unterminated_ident", message: "Unterminated or empty quoted SQL identifier." };
      tokens.push({ kind: "quoted_ident", value: out, upper: out.toUpperCase() });
      i = j;
      continue;
    }
    // Number
    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[0-9._]/.test(sql[j] ?? "")) j += 1;
      const val = sql.slice(i, j);
      tokens.push({ kind: "number", value: val, upper: val });
      i = j;
      continue;
    }
    // Word / identifier / keyword (also reject escape string E'...' or U&'...')
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$]/.test(sql[j] ?? "")) j += 1;
      const val = sql.slice(i, j);
      if ((val === "E" || val === "e" || val === "U" || val === "u") && (sql[j] === "'" || (sql[j] === "&" && sql[j + 1] === "'"))) {
        return { ok: false, code: "sql_escape_string_forbidden", message: "Escape/Unicode SQL string literals (E'...', U&'...') are forbidden; use bound parameters." };
      }
      tokens.push({ kind: "word", value: val, upper: val.toUpperCase() });
      i = j;
      continue;
    }
    // Punctuation
    if ("(),.;:".includes(ch)) {
      if (ch === ":" && sql[i + 1] === ":") {
        tokens.push({ kind: "op", value: "::", upper: "::" });
        i += 2;
        continue;
      }
      tokens.push({ kind: "punct", value: ch, upper: ch });
      i += 1;
      continue;
    }
    // Operators
    if ("=<>!+-*/%|&^~@#?".includes(ch)) {
      let j = i + 1;
      while (j < n && "=<>!|&+-*/".includes(sql[j] ?? "") && j - i < 3) j += 1;
      const val = sql.slice(i, j);
      tokens.push({ kind: "op", value: val, upper: val });
      i = j;
      continue;
    }
    return { ok: false, code: "sql_unsupported_char", message: `Unsupported character "${ch}" in SQL.` };
  }
  return { ok: true, tokens };
}

export function validateReadOnlySql(
  sql: string,
  params: readonly unknown[],
  policy: SqlAllowlistPolicy,
): SqlValidationResult {
  if (typeof sql !== "string" || sql.trim().length === 0) {
    return { ok: false, code: "sql_empty", message: "SQL query must be non-empty." };
  }
  const maxBytes = policy.maxSqlBytes ?? 16_384;
  if (Buffer.byteLength(sql) > maxBytes) {
    return { ok: false, code: "sql_too_large", message: `SQL query exceeds ${maxBytes} bytes.` };
  }

  const lexed = tokenizeSql(sql);
  if (!lexed.ok) return lexed;
  const tokens = [...lexed.tokens];
  if (tokens.length === 0) return { ok: false, code: "sql_empty", message: "SQL query contains no tokens." };

  // Strip at most ONE trailing semicolon; reject ANY other semicolon (multi-statement injection!).
  if (tokens[tokens.length - 1]?.kind === "punct" && tokens[tokens.length - 1]?.value === ";") {
    tokens.pop();
  }
  if (tokens.some((t) => t.kind === "punct" && t.value === ";")) {
    return { ok: false, code: "sql_multi_statement", message: "Multi-statement SQL input is strictly forbidden." };
  }
  if (tokens.length === 0) return { ok: false, code: "sql_empty", message: "SQL query contains no statement." };

  // Determine statement root: SELECT, WITH ... SELECT, or safe EXPLAIN (COSTS, FORMAT JSON) SELECT.
  let idx = 0;
  let kind: "select" | "explain" = "select";
  if (tokens[0]?.kind === "word" && tokens[0].upper === "EXPLAIN") {
    if (policy.allowExplain !== true) {
      return { ok: false, code: "sql_explain_not_permitted", message: "EXPLAIN is not enabled for this operation; use safe explain endpoint." };
    }
    kind = "explain";
    idx = 1;
    // Parse optional EXPLAIN (...) options and forbid ANALYZE / EXEC / BUFFERS / TIMING / SUMMARY.
    if (tokens[idx]?.kind === "punct" && tokens[idx]?.value === "(") {
      let depth = 1;
      idx += 1;
      while (idx < tokens.length && depth > 0) {
        const tk = tokens[idx] as Token;
        if (tk.kind === "punct" && tk.value === "(") depth += 1;
        else if (tk.kind === "punct" && tk.value === ")") depth -= 1;
        else if (tk.kind === "word" && (tk.upper === "ANALYZE" || tk.upper === "ANALYSE")) {
          return { ok: false, code: "sql_explain_analyze_forbidden", message: "Executing EXPLAIN ANALYZE is forbidden; only non-executing EXPLAIN is allowed." };
        }
        idx += 1;
      }
      if (depth !== 0) return { ok: false, code: "sql_unbalanced_parens", message: "Unbalanced parentheses in EXPLAIN options." };
    } else if (tokens[idx]?.kind === "word" && (tokens[idx]?.upper === "ANALYZE" || tokens[idx]?.upper === "ANALYSE")) {
      return { ok: false, code: "sql_explain_analyze_forbidden", message: "Executing EXPLAIN ANALYZE is forbidden." };
    }
  }

  const rootWord = tokens[idx];
  if (rootWord === undefined || rootWord.kind !== "word" || (rootWord.upper !== "SELECT" && rootWord.upper !== "WITH")) {
    return { ok: false, code: "sql_statement_not_allowed", message: `Only single read-only SELECT statements are permitted (found "${rootWord?.value ?? "none"}").` };
  }

  // Track balanced parens, forbidden keywords, locking clauses (FOR UPDATE / FOR SHARE), CTE names, parameters,
  // function calls, and FROM/JOIN relations.
  let parenDepth = 0;
  let maxParamIndex = 0;
  const cteNames = new Set<string>();
  const relations: { schema: string; name: string }[] = [];
  const functions: string[] = [];

  // Collect CTE names declared in top-level WITH clauses so `FROM <cte_name>` is recognized as local CTE, not external table.
  if (rootWord.upper === "WITH") {
    let j = idx + 1;
    if (tokens[j]?.kind === "word" && tokens[j]?.upper === "RECURSIVE") j += 1;
    while (j < tokens.length) {
      const nameTok = tokens[j];
      if (nameTok !== undefined && (nameTok.kind === "word" || nameTok.kind === "quoted_ident") && tokens[j + 1]?.kind === "word" && tokens[j + 1]?.upper === "AS") {
        cteNames.add(nameTok.value.toLowerCase());
        j += 2;
        // Skip optional MATERIALIZED / NOT MATERIALIZED
        if (tokens[j]?.kind === "word" && tokens[j]?.upper === "NOT") j += 1;
        if (tokens[j]?.kind === "word" && tokens[j]?.upper === "MATERIALIZED") j += 1;
        if (tokens[j]?.kind === "punct" && tokens[j]?.value === "(") {
          let d = 1;
          j += 1;
          while (j < tokens.length && d > 0) {
            if (tokens[j]?.kind === "punct" && tokens[j]?.value === "(") d += 1;
            else if (tokens[j]?.kind === "punct" && tokens[j]?.value === ")") d -= 1;
            j += 1;
          }
          if (tokens[j]?.kind === "punct" && tokens[j]?.value === ",") {
            j += 1;
            continue;
          }
        }
      }
      break;
    }
  }

  let hasSelect = false;
  for (let k = idx; k < tokens.length; k += 1) {
    const t = tokens[k] as Token;
    if (t.kind === "punct" && t.value === "(") parenDepth += 1;
    if (t.kind === "punct" && t.value === ")") {
      parenDepth -= 1;
      if (parenDepth < 0) return { ok: false, code: "sql_unbalanced_parens", message: "Unbalanced closing parenthesis in SQL." };
    }
    if (t.kind === "word") {
      if (t.upper === "SELECT") hasSelect = true;
      if (FORBIDDEN_KEYWORDS.has(t.upper)) {
        return { ok: false, code: "sql_forbidden_keyword", message: `SQL keyword "${t.upper}" is forbidden in read-only queries.` };
      }
      // Reject locking clauses: FOR UPDATE, FOR SHARE, FOR NO KEY UPDATE, FOR KEY SHARE.
      if (t.upper === "FOR") {
        const next1 = tokens[k + 1]?.upper;
        const next2 = tokens[k + 2]?.upper;
        if (next1 === "UPDATE" || next1 === "SHARE" || (next1 === "NO" && next2 === "KEY") || (next1 === "KEY" && next2 === "SHARE")) {
          return { ok: false, code: "sql_locking_clause_forbidden", message: "Row-locking clauses (FOR UPDATE / FOR SHARE) are forbidden in read-only queries." };
        }
      }
    }
    if (t.kind === "param") {
      const num = Number.parseInt(t.value.slice(1), 10);
      if (!Number.isInteger(num) || num < 1 || num > 100) {
        return { ok: false, code: "sql_invalid_param", message: `Invalid SQL parameter placeholder ${t.value}.` };
      }
      if (num > maxParamIndex) maxParamIndex = num;
    }

    // Detect function calls: word/quoted_ident (optionally schema.fn) immediately followed by '('
    if ((t.kind === "word" || t.kind === "quoted_ident") && tokens[k + 1]?.kind === "punct" && tokens[k + 1]?.value === "(") {
      if (t.kind === "word" && SQL_CLAUSE_WORDS_BEFORE_PAREN.has(t.upper)) {
        // Not a function call (e.g., IN (...), EXISTS (...), CAST(...))
      } else {
        const prevIsDot = tokens[k - 1]?.kind === "punct" && tokens[k - 1]?.value === ".";
        const prevSchema = prevIsDot ? tokens[k - 2]?.value.toLowerCase() ?? null : null;
        const fnName = t.value.toLowerCase();
        const qualified = prevSchema !== null ? `${prevSchema}.${fnName}` : fnName;
        functions.push(qualified);
      }
    }

    // Detect relations after FROM or JOIN (ignore subquery `FROM (` and CTE names).
    if (t.kind === "word" && (t.upper === "FROM" || t.upper === "JOIN")) {
      let r = k + 1;
      if (tokens[r]?.kind === "word" && tokens[r]?.upper === "ONLY") r += 1;
      if (tokens[r]?.kind === "word" && tokens[r]?.upper === "LATERAL") {
        return { ok: false, code: "sql_lateral_forbidden", message: "LATERAL joins are not allowed in governed read queries." };
      }
      const first = tokens[r];
      if (first === undefined) continue;
      if (first.kind === "punct" && first.value === "(") continue; // subquery
      if (first.kind !== "word" && first.kind !== "quoted_ident") continue;
      // Reject function-in-FROM (table-valued functions like pg_ls_dir(), generate_series() unless allow-listed; handled via function check too).
      if (tokens[r + 1]?.kind === "punct" && tokens[r + 1]?.value === "(") continue;
      if (tokens[r + 1]?.kind === "punct" && tokens[r + 1]?.value === ".") {
        const second = tokens[r + 2];
        if (second === undefined || (second.kind !== "word" && second.kind !== "quoted_ident")) {
          return { ok: false, code: "sql_invalid_relation", message: "Malformed schema-qualified relation reference." };
        }
        relations.push({ schema: first.value.toLowerCase(), name: second.value.toLowerCase() });
      } else {
        const name = first.value.toLowerCase();
        if (!cteNames.has(name)) {
          relations.push({ schema: (policy.allowedSchemas[0] ?? "public").toLowerCase(), name });
        }
      }
    }
  }

  if (parenDepth !== 0) return { ok: false, code: "sql_unbalanced_parens", message: "Unbalanced parentheses in SQL." };
  if (!hasSelect) return { ok: false, code: "sql_missing_select", message: "Read-only query must contain a SELECT clause." };
  if (maxParamIndex !== params.length) {
    return {
      ok: false,
      code: "sql_param_count_mismatch",
      message: `Bound parameter count mismatch: query references up to $${maxParamIndex} but received ${params.length} parameter(s).`,
    };
  }

  // Validate all called functions against explicit allow-list (never allowing ALWAYS_DENIED_FUNCTIONS).
  const allowedFnSet = new Set([...BUILTIN_SAFE_FUNCTIONS, ...policy.allowedFunctions.map((f) => f.toLowerCase())]);
  for (const fn of functions) {
    const bare = fn.includes(".") ? (fn.split(".").pop() as string) : fn;
    if (ALWAYS_DENIED_FUNCTIONS.has(bare) || ALWAYS_DENIED_FUNCTIONS.has(fn) || bare.startsWith("pg_") || bare.startsWith("lo_") || bare.startsWith("dblink")) {
      return { ok: false, code: "sql_unsafe_function", message: `Function "${fn}" is forbidden in governed read-only queries.` };
    }
    if (!allowedFnSet.has(fn) && !allowedFnSet.has(bare)) {
      return { ok: false, code: "sql_function_not_allowed", message: `Function "${fn}" is not in the approved function allow-list for this connection.` };
    }
  }

  // Validate all referenced schemas, tables, and views against connection policy.
  const allowedSchemas = new Set(policy.allowedSchemas.map((s) => s.toLowerCase()));
  const allowedRelations = new Set([...policy.allowedTables, ...policy.allowedViews].map((x) => x.toLowerCase()));
  for (const rel of relations) {
    if (FORBIDDEN_SCHEMAS.has(rel.schema)) {
      return { ok: false, code: "sql_system_schema_forbidden", message: `Direct access to system schema "${rel.schema}" is forbidden in free-form queries; use typed metadata operations.` };
    }
    if (!allowedSchemas.has(rel.schema)) {
      return { ok: false, code: "sql_schema_not_allowed", message: `Schema "${rel.schema}" is not permitted for this database connection.` };
    }
    if (allowedRelations.size > 0 && !allowedRelations.has(rel.name) && !allowedRelations.has(`${rel.schema}.${rel.name}`)) {
      return { ok: false, code: "sql_relation_not_allowed", message: `Relation "${rel.schema}.${rel.name}" is not in the approved tables/views list for this connection.` };
    }
  }

  return { ok: true, kind, normalizedSql: sql.trim().replace(/;\s*$/, ""), relations, functions, maxParamIndex };
}
