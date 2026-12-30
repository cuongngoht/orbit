// WHAT A GOVERNED READ MAY ASK OF A POSTGRESQL DATABASE (ADR 0065 §11.1). It is decided on the statement as PostgreSQL reads
// it, word by word (sql-tokens.ts), and never on how its text looks:
//   - one statement, and that a SELECT (or an EXPLAIN of one, which is not run);
//   - no word of a command that writes, locks or changes a session, wherever it stands;
//   - no function but the approved ones, however it is called, and no type that tells what the catalogs hold;
//   - EVERY relation it reads, wherever that stands (a list after FROM, a join in parentheses, a CTE's own body), is one of
//     allowedSchemas and of allowedTables/allowedViews, and none of a system catalog's. Where each stands is said
//     (`reads`), for the broker to put what may be shown of it in its place;
//   - as many parameters ($1..$N) as it was given.
// What only the database can tell is left to be asked of it, and is said here as such: which table a name without its schema
// is, and whether a function of its own goes by a name that was let through (`called`, `fields`).
import { smallLetters, sqlTokens, type SqlRefusal, type SqlToken } from "./sql-tokens.js";

export interface SqlAllowlistPolicy {
  readonly allowedSchemas: readonly string[];
  readonly allowedTables: readonly string[];
  readonly allowedViews: readonly string[];
  readonly allowedFunctions: readonly string[];
  readonly allowExplain?: boolean;
  readonly maxSqlBytes?: number;
}

export interface ReadStatement {
  readonly ok: true;
  readonly kind: "select" | "explain";
  // The SELECT alone: no EXPLAIN before it, no semicolon and no comment after it.
  readonly normalizedSql: string;
  readonly relations: readonly { schema: string; name: string }[];
  readonly reads: readonly RelationRead[];
  readonly maxParamIndex: number;
  // The names it calls something by without saying of which schema, and those it takes out of something (`q.total`), by
  // which PostgreSQL calls a function, too.
  readonly called: readonly string[];
  readonly fields: readonly string[];
  // It calls a function the owner approved, which reads what it reads.
  readonly approvedCall: boolean;
  // A table's own name with its schema before it, where it stands before a column's (`app.quotes.total`).
  readonly qualified: readonly { schema: string; name: string; at: number; end: number }[];
  // Every word that may name a column it reads, and whether it reads more than it names (`*`, a whole row, NATURAL).
  readonly names: ReadonlySet<string>;
  readonly everything: boolean;
}

export type SqlValidationResult = ReadStatement | SqlRefusal;

// One relation a statement reads, and where it stands in it (`at` to `end` of `normalizedSql`).
export interface RelationRead {
  readonly schema: string | null;
  readonly name: string;
  // As PostgreSQL reads it: each part quoted, with its schema when it was written with one.
  readonly relation: string;
  readonly only: boolean;
  readonly at: number;
  readonly end: number;
  // The statement gives it no name of its own: its columns go by its table's.
  readonly unnamed: boolean;
}

// Words of commands: none stands anywhere in a read (a CTE may write, too).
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
  "FETCH", // (but for `FETCH FIRST 5 ROWS ONLY`)
  "DECLARE",
  "CLOSE",
  "SHOW",
  "INTO", // blocks SELECT ... INTO new_table
  "TABLE", // `TABLE name` reads one without a FROM
]);

// What ends the list of what a statement reads from.
const CLAUSES = new Set(["WHERE", "GROUP", "HAVING", "WINDOW", "UNION", "INTERSECT", "EXCEPT", "ORDER", "LIMIT", "OFFSET", "FETCH", "FOR"]);
// What may stand after a relation that has no name of its own.
const AFTER_A_RELATION = new Set([...CLAUSES, "JOIN", "INNER", "LEFT", "RIGHT", "FULL", "CROSS", "NATURAL", "ON", "USING", "TABLESAMPLE"]);

// Built-in functions that see what they are given and nothing else (plus the connection's allowedFunctions). None that makes
// a large thing of a small one: lpad, rpad and repeat are the owner's to allow.
const BUILTIN_SAFE_FUNCTIONS = new Set(
  `count sum avg min max every bool_and bool_or array_agg string_agg json_agg jsonb_agg json_object_agg jsonb_object_agg
   stddev stddev_pop stddev_samp variance var_pop var_samp corr covar_pop covar_samp percentile_cont percentile_disc mode grouping
   row_number rank dense_rank percent_rank cume_dist ntile lag lead first_value last_value nth_value
   coalesce nullif greatest least round floor ceil ceiling trunc abs sign mod div power sqrt exp ln log width_bucket
   lower upper initcap length char_length character_length octet_length substr substring trim btrim ltrim rtrim left right replace
   translate reverse concat concat_ws split_part position strpos starts_with regexp_replace regexp_match regexp_matches md5
   now current_timestamp current_date date date_trunc date_part date_bin extract age to_char to_date to_timestamp make_date timestamptz
   generate_series array_length cardinality array_position array_to_string string_to_array unnest
   json_build_object jsonb_build_object json_build_array jsonb_build_array to_json to_jsonb row_to_json json_typeof jsonb_typeof
   json_array_length jsonb_array_length json_array_elements jsonb_array_elements json_array_elements_text jsonb_array_elements_text
   json_extract_path_text jsonb_extract_path_text`.split(/\s+/),
);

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

// Types whose values are what a catalog holds: `16400::regclass` is the name of a table, whoever may know of it.
const CATALOG_TYPES = new Set("regclass regcollation regconfig regdatabase regdictionary regnamespace regoper regoperator regproc regprocedure regrole regtype".split(" "));

// Words of SQL's own that may have a parenthesis after them, and that no function goes by (without quotation marks)...
const BEFORE_PARENS = new Set(
  `IN NOT AND OR WHERE HAVING ON USING VALUES SELECT FROM ONLY LATERAL AS CASE WHEN THEN ELSE EXISTS ANY ALL SOME UNION INTERSECT EXCEPT
   WITH DISTINCT GROUP ORDER BETWEEN TO LIMIT OFFSET CAST EXTRACT INTERVAL ARRAY ROW NUMERIC DECIMAL DEC FLOAT BIT VARCHAR CHAR CHARACTER
   NCHAR TIMESTAMP TIME`.split(/\s+/),
);
// ...and those that one might. Which it is there need not be known: the database is asked whether it has one.
const SYNTAX_OR_CALL = new Set(["BY", "CUBE", "FILTER", "ILIKE", "JOIN", "LIKE", "OVER", "OVERLAPS", "ROLLUP", "SETS", "VARYING"]);

const refusal = (code: string, message: string): SqlRefusal => ({ ok: false, code, message });

// A name as PostgreSQL reads it: as it is between quotation marks, in small letters without.
const fold = (t: SqlToken): string => (t.kind === "quoted_ident" ? t.value : smallLetters(t.value));
const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`;
const isName = (t: SqlToken | undefined): t is SqlToken => t?.kind === "word" || t?.kind === "quoted_ident";
const isPunct = (t: SqlToken | undefined, value: string): boolean => t?.kind === "punct" && t.value === value;
// What an owner approved by its name: as they wrote it, and as PostgreSQL would read it.
const approved = (names: readonly string[]): ReadonlySet<string> => new Set(names.flatMap((n) => [n, smallLetters(n)]));

// Whether a relation is one the connection shows: where it names some, those alone.
export function relationsAllowed(policy: SqlAllowlistPolicy): (schema: string, name: string) => boolean {
  const [schemas, relations] = [approved(policy.allowedSchemas), approved([...policy.allowedTables, ...policy.allowedViews])];
  return (schema, name) => schemas.has(schema) && (relations.size === 0 || relations.has(name) || relations.has(`${schema}.${name}`));
}

// Whether a function is one the owner approved. (Called without its schema, it is looked for in all of them.)
export function functionsAllowed(policy: SqlAllowlistPolicy): (schema: string | null, name: string) => boolean {
  const [schemas, functions] = [approved(policy.allowedSchemas), approved(policy.allowedFunctions)];
  return (schema, name) => ((schema === null || schemas.has(schema)) && functions.has(name)) || (schema === null ? [...schemas] : [schema]).some((s) => functions.has(`${s}.${name}`));
}

// A statement's words, and which of them stand as SQL's own: after a dot, and after AS, a word is a name whatever else it
// might be. (`SELECT salary AS as FROM payroll` reads from payroll: the second AS is a name, so what follows it is not.)
interface Text {
  readonly tokens: readonly SqlToken[];
  readonly keywords: readonly (string | null)[];
}

function textOf(tokens: readonly SqlToken[]): Text {
  const keywords: (string | null)[] = [];
  for (const [k, t] of tokens.entries()) keywords.push(t.kind === "word" && !isPunct(tokens[k - 1], ".") && keywords[k - 1] !== "AS" ? t.upper : null);
  return { tokens, keywords };
}

// The names WITH gives, each with where it may be read: in what comes after its own body, to the end of the statement it
// stands in, and with RECURSIVE in every body of its list. Anywhere else the same name is a table's.
interface CommonTable {
  readonly name: string;
  readonly at: number;
  readonly bodyEnd: number;
  readonly from: number;
  readonly to: number;
  readonly recursive: boolean;
}

function commonTablesOf({ tokens, keywords }: Text): CommonTable[] {
  const closes = new Map<number, number>();
  const open: number[] = [];
  tokens.forEach((t, k) => {
    if (isPunct(t, "(")) open.push(k);
    if (isPunct(t, ")")) closes.set(open.pop() ?? -1, k);
  });
  const found: CommonTable[] = [];
  const within: number[] = [];
  for (let k = 0; k < tokens.length; k += 1) {
    if (isPunct(tokens[k], "(")) within.push(k);
    if (isPunct(tokens[k], ")")) within.pop();
    // (It begins a statement. Elsewhere it is another word: `WITH ORDINALITY`, `WITH TIME ZONE`.)
    if (keywords[k] !== "WITH" || (k > 0 && !isPunct(tokens[k - 1], "("))) continue;
    const to = within.length === 0 ? tokens.length : (closes.get(within[within.length - 1] as number) ?? tokens.length);
    const recursive = keywords[k + 1] === "RECURSIVE";
    let r = k + (recursive ? 2 : 1);
    for (;;) {
      const name = tokens[r];
      // (It may name its columns: `paid(id, total) AS (...)`.)
      const named = isPunct(tokens[r + 1], "(") ? closes.get(r + 1) : r;
      if (!isName(name) || named === undefined || keywords[named + 1] !== "AS") break;
      let body = named + 2;
      while (tokens[body]?.upper === "NOT" || tokens[body]?.upper === "MATERIALIZED") body += 1;
      const bodyEnd = isPunct(tokens[body], "(") ? closes.get(body) : undefined;
      if (bodyEnd === undefined) break;
      found.push({ name: fold(name), at: r, bodyEnd, from: k, to, recursive });
      if (!isPunct(tokens[bodyEnd + 1], ",")) break;
      r = bodyEnd + 2;
    }
  }
  return found;
}

const UNBALANCED = refusal("sql_unbalanced_parens", "Unbalanced parentheses in SQL.");
const MALFORMED = refusal("sql_invalid_relation", "Malformed relation reference: name a table as it is, or with its schema before it.");

// Between one parenthesis and its other: whether a SELECT stands there, whether what it reads from is being listed, whether
// the next thing is one of that list, and whether the next name is what the one before it is called (and that a table).
interface Level {
  readonly closes: string;
  readonly isRead: boolean;
  select: boolean;
  from: boolean;
  next: boolean;
  alias: "table" | "other" | null;
}

interface Structure {
  readonly ok: true;
  readonly reads: RelationRead[];
  // Which words name something that is read from, or give it a name; and by which names the tables of them go.
  readonly naming: ReadonlySet<number>;
  readonly visible: ReadonlySet<string>;
  // Whether a table's columns are given other names (`lanes AS l (a, b)`).
  readonly renamed: boolean;
}

// EVERY relation a statement reads: after FROM and JOIN, after each comma between them, and in a join's own parentheses. A
// function that stands there is held to the list of functions instead. (0.8.2 saw the first of each FROM only, and took any
// name that WITH gives for that table everywhere: `FROM quotes, secrets` and `WITH secrets AS (SELECT * FROM secrets)`.)
function structureOf(text: Text): Structure | SqlRefusal {
  const { tokens, keywords } = text;
  const common = commonTablesOf(text);
  const reads: RelationRead[] = [];
  const naming = new Set<number>(common.map((c) => c.at));
  const visible = new Set<string>();
  const levels: Level[] = [{ closes: "", isRead: false, select: false, from: false, next: false, alias: null }];
  let called = false;
  let renamed = false;
  for (let k = 0; k < tokens.length; k += 1) {
    const t = tokens[k] as SqlToken;
    const word = keywords[k] ?? null;
    const level = levels[levels.length - 1] as Level;
    if (isPunct(t, "(") || isPunct(t, "[")) {
      const listed = level.next && t.value === "(";
      const query = ["SELECT", "WITH"].includes(keywords[k + 1] ?? "") || (keywords[k + 1] === "VALUES" && isPunct(tokens[k + 2], "("));
      const joined = listed && !query;
      levels.push({ closes: t.value === "(" ? ")" : "]", isRead: listed || called, select: joined, from: joined, next: joined, alias: null });
      called = level.next = false;
      level.alias = null;
      continue;
    }
    if (isPunct(t, ")") || isPunct(t, "]")) {
      const closed = levels.pop();
      const around = levels[levels.length - 1];
      if (closed?.closes !== t.value || around === undefined) return UNBALANCED;
      around.alias = closed.isRead ? "other" : null;
      continue;
    }
    if (isPunct(t, ",")) {
      level.next = level.from;
      level.alias = null;
      continue;
    }
    if (level.alias !== null) {
      if (word === "AS") continue;
      if (word === "WITH" && tokens[k + 1]?.upper === "ORDINALITY") {
        k += 1;
        continue;
      }
      const of = level.alias;
      level.alias = null;
      if (isName(t) && !AFTER_A_RELATION.has(word ?? "")) {
        naming.add(k);
        renamed ||= of === "table" && isPunct(tokens[k + 1], "(");
        continue;
      }
    }
    if (word === "SELECT" || CLAUSES.has(word ?? "")) {
      level.select ||= word === "SELECT";
      level.from = level.next = false;
      continue;
    }
    // (`EXTRACT(year FROM day)` and `a IS DISTINCT FROM b` read from nothing.)
    const compares = keywords[k - 1] === "DISTINCT" && ["IS", "NOT"].includes(keywords[k - 2] ?? "");
    if (word === "JOIN" || (word === "FROM" && level.select && !compares)) {
      level.from = level.next = true;
      continue;
    }
    if (!level.next) continue;
    level.next = false;
    if (word === "LATERAL") return refusal("sql_lateral_forbidden", "LATERAL joins are not allowed in governed read queries.");
    if (word === "ONLY") k += 1;
    const parts: SqlToken[] = [];
    for (;;) {
      const part = tokens[k];
      if (!isName(part)) return MALFORMED;
      parts.push(part);
      if (!isPunct(tokens[k + 1], ".")) break;
      k += 2;
    }
    if (isPunct(tokens[k + 1], "(")) {
      called = true;
      continue;
    }
    if (parts.length > 2) return MALFORMED;
    level.alias = "table";
    naming.add(k);
    if (parts.length === 2) naming.add(k - 2);
    const names = parts.map(fold);
    const name = names[names.length - 1] as string;
    const schema = names.length === 2 ? (names[0] as string) : null;
    if (schema === null && common.some((c) => c.name === name && c.from < k && k < c.to && (c.recursive || c.bodyEnd < k))) continue;
    const after = keywords[k + 1] === "AS" ? tokens[k + 2] : tokens[k + 1];
    const unnamed = !isName(after) || AFTER_A_RELATION.has(after.upper);
    visible.add(unnamed ? name : fold(after));
    reads.push({ schema, name, relation: names.map(quoted).join("."), only: word === "ONLY", at: t.at, end: (tokens[k] as SqlToken).end, unnamed });
  }
  return levels.length === 1 ? { ok: true, reads, naming, visible, renamed } : UNBALANCED;
}

// Each thing a statement calls: its name, the schema that stands before it, and whether it may be a word of SQL's own there.
interface Call {
  readonly name: string;
  readonly schema: string | null;
  readonly syntax: boolean;
}

function callsOf({ tokens, keywords }: Text, naming: ReadonlySet<number>): Call[] | SqlRefusal {
  const calls: Call[] = [];
  for (const [k, t] of tokens.entries()) {
    const before = tokens[k - 1];
    // Out of a value PostgreSQL takes a field by calling a function of that name, if there is one.
    if (isPunct(t, ".") && (isPunct(before, ")") || isPunct(before, "]") || before?.kind === "param") && isName(tokens[k + 1])) {
      return refusal("sql_field_of_value", `"(...).${tokens[k + 1]?.value}" could call a function of that name, and is not allowed. Take a column from a table by the table's name.`);
    }
    if (!isName(t) || !isPunct(tokens[k + 1], "(") || naming.has(k)) continue;
    // A word of SQL's own, a type with its length, or a name with its columns.
    const word = keywords[k] ?? "";
    if (BEFORE_PARENS.has(word) || keywords[k - 1] === "AS" || isPunct(before, "::")) continue;
    const schema = isPunct(before, ".") ? tokens[k - 2] : undefined;
    if (schema !== undefined && (!isName(schema) || isPunct(tokens[k - 3], "."))) return refusal("sql_function_not_allowed", `Name the function "${t.value}" as it is, or with its schema before it.`);
    calls.push({ name: fold(t), schema: schema === undefined ? null : fold(schema), syntax: SYNTAX_OR_CALL.has(word) });
  }
  return calls;
}

// What it names of what it reads: whole tables, their columns, and the columns with their table's schema before them.
function namesOf({ tokens, keywords }: Text, { naming, visible, renamed }: Structure, from: number): Pick<ReadStatement, "fields" | "qualified" | "names" | "everything"> {
  const fields = new Set<string>();
  const names = new Set<string>();
  const qualified: { schema: string; name: string; at: number; end: number }[] = [];
  let everything = renamed || keywords.includes("NATURAL");
  for (const [k, t] of tokens.entries()) {
    const [before, after] = [tokens[k - 1], tokens[k + 1]];
    if (t.kind === "op" && t.value === "*" && !isPunct(before, "(")) {
      const next = keywords[k + 1] ?? "";
      everything ||= after === undefined || isPunct(after, ",") || isPunct(after, ")") || next === "FROM" || CLAUSES.has(next);
    }
    if (!isName(t) || naming.has(k) || isPunct(after, "(") || keywords[k - 1] === "AS") continue;
    const name = fold(t);
    names.add(name);
    if (isPunct(before, ".")) fields.add(name);
    else if (isPunct(after, ".")) {
      const [table, dot] = [tokens[k + 2], tokens[k + 3]];
      if (isName(table) && isPunct(dot, ".")) qualified.push({ schema: name, name: fold(table), at: t.at - from, end: table.end - from });
    } else everything ||= visible.has(name);
  }
  return { fields: [...fields], qualified, names, everything };
}

// Where the SELECT of an EXPLAIN begins. How a plan is given is not asked here: always as JSON, and never by running it.
function explained(tokens: readonly SqlToken[], policy: SqlAllowlistPolicy): number | SqlRefusal {
  if (policy.allowExplain !== true) return refusal("sql_explain_not_permitted", "EXPLAIN is not enabled for this operation; use safe explain endpoint.");
  const close = isPunct(tokens[1], "(") ? tokens.findIndex((t) => isPunct(t, ")")) : 0;
  if (close < 0) return refusal("sql_unbalanced_parens", "Unbalanced parentheses in EXPLAIN options.");
  const options = close === 0 ? tokens.slice(1, 2) : tokens.slice(2, close);
  if (options.some((t) => ["analyze", "analyse"].includes(smallLetters(t.value)))) return refusal("sql_explain_analyze_forbidden", "Executing EXPLAIN ANALYZE is forbidden; only non-executing EXPLAIN is allowed.");
  const other = close === 0 ? undefined : options.find((t) => !isPunct(t, ",") && !["COSTS", "FORMAT", "JSON", "TRUE", "FALSE", "ON", "OFF"].includes(t.upper));
  return other === undefined ? close + 1 : refusal("sql_explain_option", `EXPLAIN is not asked for ${other.value} here: a plan is given as JSON, for the SELECT that follows.`);
}

export function validateReadOnlySql(sql: string, params: readonly unknown[], policy: SqlAllowlistPolicy): SqlValidationResult {
  if (typeof sql !== "string" || sql.trim().length === 0) return refusal("sql_empty", "SQL query must be non-empty.");
  const maxBytes = policy.maxSqlBytes ?? 16_384;
  if (Buffer.byteLength(sql) > maxBytes) return refusal("sql_too_large", `SQL query exceeds ${maxBytes} bytes.`);

  const lexed = sqlTokens(sql);
  if (!lexed.ok) return lexed;
  // One semicolon may end it, and none may stand anywhere else.
  const all = isPunct(lexed.tokens.at(-1), ";") ? lexed.tokens.slice(0, -1) : lexed.tokens;
  if (all.some((t) => isPunct(t, ";"))) return refusal("sql_multi_statement", "Multi-statement SQL input is strictly forbidden.");
  if (all.length === 0) return refusal("sql_empty", "SQL query contains no statement.");

  const kind = all[0]?.upper === "EXPLAIN" ? "explain" : "select";
  const start = kind === "explain" ? explained(all, policy) : 0;
  if (typeof start !== "number") return start;
  const text = textOf(all.slice(start));
  const { tokens, keywords } = text;
  const [first, last] = [tokens[0], tokens[tokens.length - 1]];
  if (first === undefined || last === undefined || (keywords[0] !== "SELECT" && keywords[0] !== "WITH")) {
    return refusal("sql_statement_not_allowed", `Only single read-only SELECT statements are permitted (found "${first?.value ?? "none"}").`);
  }

  let maxParamIndex = 0;
  for (const [k, t] of tokens.entries()) {
    const word = keywords[k] ?? null;
    const next = tokens[k + 1]?.upper;
    if (word !== null && FORBIDDEN_KEYWORDS.has(word) && !(word === "FETCH" && (next === "FIRST" || next === "NEXT"))) {
      return refusal("sql_forbidden_keyword", `SQL keyword "${word}" is forbidden in read-only queries. (Where it is the name of a column, write it between quotation marks.)`);
    }
    // FOR UPDATE, FOR SHARE, FOR NO KEY UPDATE, FOR KEY SHARE.
    if (word === "FOR" && ["UPDATE", "SHARE", "NO", "KEY"].includes(next ?? "")) {
      return refusal("sql_locking_clause_forbidden", "Row-locking clauses (FOR UPDATE / FOR SHARE) are forbidden in read-only queries.");
    }
    if (t.kind === "param") {
      const n = Number(t.value.slice(1));
      if (n < 1 || n > 100) return refusal("sql_invalid_param", `Invalid SQL parameter placeholder ${t.value}.`);
      maxParamIndex = Math.max(maxParamIndex, n);
    }
    // (A list of them goes by the same name with a line before it.)
    if (isName(t) && CATALOG_TYPES.has(fold(t).replace(/^_/, ""))) return refusal("sql_type_not_allowed", `"${t.value}" tells what the database's own catalogs hold, and is not allowed in governed read queries.`);
  }
  if (!keywords.includes("SELECT")) return refusal("sql_missing_select", "Read-only query must contain a SELECT clause.");

  const structure = structureOf(text);
  if (structure === UNBALANCED) return UNBALANCED;
  if (maxParamIndex !== params.length) {
    return refusal("sql_param_count_mismatch", `Bound parameter count mismatch: query references up to $${maxParamIndex} but received ${params.length} parameter(s).`);
  }

  // Every function is an approved one (and some are nobody's to approve).
  const functionAllowed = functionsAllowed(policy);
  const calls = callsOf(text, structure.ok ? structure.naming : new Set());
  if (!Array.isArray(calls)) return calls;
  let approvedCall = false;
  for (const { name, schema, syntax } of calls) {
    if (syntax) continue;
    const said = schema === null ? name : `${schema}.${name}`;
    if (ALWAYS_DENIED_FUNCTIONS.has(name) || ["pg_", "lo_", "dblink"].some((x) => name.startsWith(x))) {
      return refusal("sql_unsafe_function", `Function "${said}" is forbidden in governed read-only queries.`);
    }
    const builtin = (schema === null || schema === "pg_catalog") && BUILTIN_SAFE_FUNCTIONS.has(name);
    const own = functionAllowed(schema, name);
    if (!builtin && !own) return refusal("sql_function_not_allowed", `Function "${said}" is not in the approved function allow-list for this connection.`);
    approvedCall ||= own;
  }

  if (!structure.ok) return structure;
  const allowedSchemas = approved(policy.allowedSchemas);
  const allowed = relationsAllowed(policy);
  // (PostgreSQL looks for a bare name among its own catalogs first, and all of those begin like this.)
  const catalog = structure.reads.find((r) => r.schema === null && r.name.startsWith("pg_"));
  if (catalog !== undefined) {
    return refusal("sql_system_schema_forbidden", `Direct access to the system catalog "${catalog.name}" is forbidden in free-form queries; a table of that name must be named with its schema.`);
  }
  const relations = structure.reads.map((r) => ({ schema: r.schema ?? policy.allowedSchemas[0] ?? "public", name: r.name }));
  for (const { schema, name } of relations) {
    if (FORBIDDEN_SCHEMAS.has(schema)) return refusal("sql_system_schema_forbidden", `Direct access to system schema "${schema}" is forbidden in free-form queries; use typed metadata operations.`);
    if (!allowedSchemas.has(schema)) return refusal("sql_schema_not_allowed", `Schema "${schema}" is not permitted for this database connection.`);
    if (!allowed(schema, name)) return refusal("sql_relation_not_allowed", `Relation "${schema}.${name}" is not in the approved tables/views list for this connection.`);
  }

  // (Where each stands, in the text that is sent.)
  const reads = structure.reads.map((r) => ({ ...r, at: r.at - first.at, end: r.end - first.at }));
  const called = [...new Set(calls.filter((c) => c.schema === null).map((c) => c.name))];
  return { ok: true, kind, normalizedSql: sql.slice(first.at, last.end), relations, reads, maxParamIndex, called, approvedCall, ...namesOf(text, structure, first.at) };
}
