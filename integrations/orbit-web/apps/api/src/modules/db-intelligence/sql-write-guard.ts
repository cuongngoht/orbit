// BOUNDED EXTERNAL DATABASE WRITE SQL GUARD (ADR 0065 §11.2):
// Strictly validates single-statement parameterized DML (`INSERT`, `UPDATE`, `DELETE`) within allowed schemas.
// Refuses DDL, role/identity/privilege/policy changes, multi-statement input, destructive TRUNCATE/DROP,
// writable CTEs, unsafe system functions, and unbounded UPDATE/DELETE without a WHERE clause.

const FORBIDDEN_WRITE_KEYWORDS = [
  /\b(drop|truncate|alter|create|grant|revoke|vacuum|analyze|reindex|cluster|comment|copy|call|do|listen|notify|prepare|execute|deallocate|discard|reset|lock|checkpoint|load)\b/i,
  /^\s*set\b/i,
  /\bset\s+(?:local\s+|session\s+)?(?:role|session|authorization|search_path|transaction|config|constraints)\b/i,
  /\b(pg_catalog|information_schema|pg_authid|pg_roles|pg_shadow|pg_read_file|pg_write_file|lo_import|lo_export|dblink|pg_terminate_backend|pg_cancel_backend)\b/i,
  /\bsecurity\s+definer\b/i,
];

const SAFE_IDENT = /^[a-z_][a-z0-9_]{0,62}$/i;

function stripCommentsAndStrings(sql: string): string {
  // Reject dollar-quoted blocks outright for bounded DML templates.
  let out = "";
  let inSingle = false;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i]!;
    const next = sql[i + 1] ?? "";
    if (!inSingle && ch === "-" && next === "-") {
      while (i < sql.length && sql[i] !== "\n") i += 1;
      out += " ";
      continue;
    }
    if (!inSingle && ch === "/" && next === "*") {
      i += 2;
      while (i < sql.length && !(sql[i] === "*" && sql[i + 1] === "/")) i += 1;
      i += 1;
      out += " ";
      continue;
    }
    if (ch === "'") {
      if (inSingle && next === "'") {
        i += 1;
        continue;
      }
      inSingle = !inSingle;
      out += " '' ";
      continue;
    }
    if (!inSingle) out += ch;
  }
  return out;
}

export interface BoundedDmlValidation {
  readonly ok: boolean;
  readonly kind: "insert" | "update" | "delete" | null;
  readonly targetSchema: string | null;
  readonly targetTable: string | null;
  readonly normalizedSql: string;
  readonly errors: string[];
}

export function validateBoundedDmlSql(
  rawSql: string,
  allowedSchemas: readonly string[],
): BoundedDmlValidation {
  const errors: string[] = [];
  const trimmed = rawSql.trim().replace(/;+\s*$/, "");
  if (!trimmed) {
    return { ok: false, kind: null, targetSchema: null, targetTable: null, normalizedSql: "", errors: ["SQL statement must be non-empty."] };
  }
  if (trimmed.includes("$$") || /\$[a-z_][a-z0-9_]*\$/i.test(trimmed)) {
    return { ok: false, kind: null, targetSchema: null, targetTable: null, normalizedSql: "", errors: ["Dollar-quoted SQL blocks are forbidden in bounded external writes."] };
  }

  const stripped = stripCommentsAndStrings(trimmed);
  if (stripped.includes(";")) {
    errors.push("Multi-statement SQL is strictly forbidden.");
  }
  for (const rx of FORBIDDEN_WRITE_KEYWORDS) {
    const m = rx.exec(stripped);
    if (m) errors.push(`Forbidden SQL construct "${m[0]}" in external database write (identity, privilege, DDL & destructive ops are refused).`);
  }
  if (/^\s*with\b/i.test(stripped)) {
    errors.push("Writable CTEs (`WITH ...`) are forbidden in bounded external writes.");
  }

  let kind: "insert" | "update" | "delete" | null = null;
  let targetSchema: string | null = null;
  let targetTable: string | null = null;

  const insertMatch = /^\s*insert\s+into\s+(?:([a-z_][a-z0-9_]*)\.)?([a-z_][a-z0-9_]*)\b/i.exec(stripped);
  const updateMatch = /^\s*update\s+(?:only\s+)?(?:([a-z_][a-z0-9_]*)\.)?([a-z_][a-z0-9_]*)\b/i.exec(stripped);
  const deleteMatch = /^\s*delete\s+from\s+(?:only\s+)?(?:([a-z_][a-z0-9_]*)\.)?([a-z_][a-z0-9_]*)\b/i.exec(stripped);

  if (insertMatch) {
    kind = "insert";
    targetSchema = (insertMatch[1] ?? allowedSchemas[0] ?? "public").toLowerCase();
    targetTable = (insertMatch[2] ?? "").toLowerCase();
  } else if (updateMatch) {
    kind = "update";
    targetSchema = (updateMatch[1] ?? allowedSchemas[0] ?? "public").toLowerCase();
    targetTable = (updateMatch[2] ?? "").toLowerCase();
    if (!/\bwhere\b/i.test(stripped)) {
      errors.push("Bounded UPDATE must include an explicit WHERE clause.");
    }
  } else if (deleteMatch) {
    kind = "delete";
    targetSchema = (deleteMatch[1] ?? allowedSchemas[0] ?? "public").toLowerCase();
    targetTable = (deleteMatch[2] ?? "").toLowerCase();
    if (!/\bwhere\b/i.test(stripped)) {
      errors.push("Bounded DELETE must include an explicit WHERE clause.");
    }
  } else {
    errors.push("Statement must be a single parameterized INSERT, UPDATE, or DELETE.");
  }

  const allowedSet = new Set(allowedSchemas.map((s) => s.toLowerCase()));
  if (targetSchema && (!SAFE_IDENT.test(targetSchema) || !allowedSet.has(targetSchema))) {
    errors.push(`Target schema "${targetSchema}" is not in allowed schemas (${[...allowedSet].join(", ")}).`);
  }
  if (targetTable && !SAFE_IDENT.test(targetTable)) {
    errors.push(`Target table "${targetTable}" is invalid.`);
  }

  return {
    ok: errors.length === 0,
    kind,
    targetSchema,
    targetTable,
    normalizedSql: trimmed,
    errors,
  };
}

export function validatePreconditionCountSql(rawSql: string, allowedSchemas: readonly string[]): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  const trimmed = rawSql.trim().replace(/;+\s*$/, "");
  const stripped = stripCommentsAndStrings(trimmed);
  if (stripped.includes(";")) errors.push("Precondition SQL must be a single statement.");
  if (!/^\s*select\s+count\s*\(\s*\*\s*\)\s+as\s+c\s+from\s+(?:([a-z_][a-z0-9_]*)\.)?([a-z_][a-z0-9_]*)\b/i.test(stripped)) {
    errors.push('Precondition SQL must have the form "SELECT COUNT(*) AS c FROM [schema.]table [WHERE ...]".');
  } else {
    const m = /^\s*select\s+count\s*\(\s*\*\s*\)\s+as\s+c\s+from\s+(?:([a-z_][a-z0-9_]*)\.)?([a-z_][a-z0-9_]*)\b/i.exec(stripped)!;
    const schema = (m[1] ?? allowedSchemas[0] ?? "public").toLowerCase();
    if (!allowedSchemas.map((s) => s.toLowerCase()).includes(schema)) {
      errors.push(`Precondition schema "${schema}" is not allowed.`);
    }
  }
  for (const rx of FORBIDDEN_WRITE_KEYWORDS) {
    if (rx.test(stripped)) errors.push("Precondition SQL contains forbidden construct.");
  }
  return { ok: errors.length === 0, errors };
}
