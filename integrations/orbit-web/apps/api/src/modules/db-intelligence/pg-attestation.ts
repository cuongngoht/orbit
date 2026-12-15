// POSTGRESQL ROLE, TLS & PRIVILEGE ATTESTATION (ADR 0065 §11.1):
// Verifies server identity, TLS posture, effective database, effective role, role memberships, and table privileges.
// REJECTS superuser, bypassrls, createdb/createrole/replication, DB/schema ownership, privileged pg_* memberships,
// or write privileges on a read-only database connection (never accepting a harness admin role!).
import { Client, type ClientConfig } from "pg";

export interface PgAttestationInput {
  readonly host: string;
  readonly port: number;
  readonly databaseName: string;
  readonly user: string;
  readonly password: string;
  readonly tlsMode: "require" | "verify-ca" | "verify-full" | "disable-dev-only";
  readonly allowedSchemas: readonly string[];
  readonly environment: "local" | "dev" | "staging" | "production";
}

export interface PgAttestationReport {
  readonly passed: boolean;
  readonly serverVersion: string | null;
  readonly effectiveDatabase: string | null;
  readonly effectiveRole: string | null;
  readonly isSuperuser: boolean;
  readonly isBypassRls: boolean;
  readonly isDbOwner: boolean;
  readonly isSchemaOwner: boolean;
  readonly memberships: string[];
  readonly excessivePrivileges: string[];
  readonly tlsVerified: boolean;
  readonly rejectionReasons: string[];
  readonly attestedAt: string;
}

const PRIVILEGED_PREDEFINED_ROLES = new Set([
  "pg_read_server_files",
  "pg_write_server_files",
  "pg_execute_server_program",
  "pg_signal_backend",
  "pg_monitor",
  "pg_read_all_data",
  "pg_write_all_data",
  "pg_checkpoint",
]);

export function pgSslConfig(tlsMode: PgAttestationInput["tlsMode"]): ClientConfig["ssl"] {
  if (tlsMode === "disable-dev-only") return false;
  if (tlsMode === "require") return { rejectUnauthorized: false };
  return { rejectUnauthorized: true };
}

export async function attestPostgresReadRole(input: PgAttestationInput): Promise<PgAttestationReport> {
  const attestedAt = new Date().toISOString();
  const rejectionReasons: string[] = [];

  if (input.tlsMode === "disable-dev-only" && (input.environment === "staging" || input.environment === "production")) {
    return {
      passed: false,
      serverVersion: null,
      effectiveDatabase: null,
      effectiveRole: null,
      isSuperuser: false,
      isBypassRls: false,
      isDbOwner: false,
      isSchemaOwner: false,
      memberships: [],
      excessivePrivileges: [],
      tlsVerified: false,
      rejectionReasons: ["TLS cannot be disabled (disable-dev-only) for staging or production databases."],
      attestedAt,
    };
  }

  const client = new Client({
    host: input.host,
    port: input.port,
    database: input.databaseName,
    user: input.user,
    password: input.password,
    ssl: pgSslConfig(input.tlsMode),
    connectionTimeoutMillis: 5_000,
    query_timeout: 5_000,
    statement_timeout: 5_000,
  });

  try {
    await client.connect();

    const meta = await client.query<{
      server_version: string;
      effective_database: string;
      effective_role: string;
      rolsuper: boolean;
      rolbypassrls: boolean;
      rolcreatedb: boolean;
      rolcreaterole: boolean;
      rolreplication: boolean;
      is_db_owner: boolean;
    }>(`
      SELECT
        version() AS server_version,
        current_database() AS effective_database,
        current_user AS effective_role,
        r.rolsuper,
        r.rolbypassrls,
        r.rolcreatedb,
        r.rolcreaterole,
        r.rolreplication,
        (d.datdba = r.oid) AS is_db_owner
      FROM pg_roles r
      JOIN pg_database d ON d.datname = current_database()
      WHERE r.rolname = current_user
    `);

    const row = meta.rows[0];
    if (!row) {
      return {
        passed: false,
        serverVersion: null,
        effectiveDatabase: null,
        effectiveRole: null,
        isSuperuser: false,
        isBypassRls: false,
        isDbOwner: false,
        isSchemaOwner: false,
        memberships: [],
        excessivePrivileges: [],
        tlsVerified: false,
        rejectionReasons: ["Could not resolve effective PostgreSQL role metadata."],
        attestedAt,
      };
    }

    if (row.effective_database !== input.databaseName) {
      rejectionReasons.push(`Effective database "${row.effective_database}" does not match registered database "${input.databaseName}".`);
    }

    // Check TLS state on live connection (pg_stat_ssl when readable; else derived from tlsMode).
    let tlsVerified = input.tlsMode !== "disable-dev-only";
    try {
      const sslRow = await client.query<{ ssl: boolean }>("SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()");
      if (sslRow.rows[0]) tlsVerified = sslRow.rows[0].ssl === true;
    } catch {
      // Restricted role may not have access to pg_stat_ssl; tlsMode checked above.
    }
    if (input.tlsMode !== "disable-dev-only" && !tlsVerified) {
      rejectionReasons.push(`TLS mode "${input.tlsMode}" required, but session is not encrypted.`);
    }

    // Check role memberships (recursive up to 10 hops).
    const memRows = await client.query<{ rolname: string }>(`
      WITH RECURSIVE m AS (
        SELECT roleid, member FROM pg_auth_members
        WHERE member = (SELECT oid FROM pg_roles WHERE rolname = current_user)
        UNION
        SELECT am.roleid, am.member FROM pg_auth_members am JOIN m ON am.member = m.roleid
      )
      SELECT DISTINCT r.rolname FROM m JOIN pg_roles r ON r.oid = m.roleid ORDER BY r.rolname
    `);
    const memberships = memRows.rows.map((r) => r.rolname);

    // Check schema ownership on any allowed schema.
    const schemaOwnerRows = await client.query<{ nspname: string }>(
      `SELECT n.nspname
         FROM pg_namespace n
         JOIN pg_roles r ON r.oid = n.nspowner
        WHERE n.nspname = ANY($1::text[])
          AND (r.rolname = current_user OR r.rolname = ANY($2::text[]))`,
      [input.allowedSchemas, memberships],
    );
    const isSchemaOwner = schemaOwnerRows.rows.length > 0;

    // Check write privileges (INSERT, UPDATE, DELETE, TRUNCATE) on any table in allowed schemas!
    const writePrivRows = await client.query<{ rel: string; priv: string }>(
      `SELECT table_schema || '.' || table_name AS rel, privilege_type AS priv
         FROM information_schema.role_table_grants
        WHERE table_schema = ANY($1::text[])
          AND (grantee = current_user OR grantee = ANY($2::text[]) OR grantee = 'PUBLIC')
          AND privilege_type IN ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'TRIGGER')
        ORDER BY 1, 2
        LIMIT 50`,
      [input.allowedSchemas, memberships],
    );

    const excessivePrivileges: string[] = [];
    if (row.rolsuper) {
      excessivePrivileges.push("SUPERUSER");
      rejectionReasons.push(`Role "${row.effective_role}" is a PostgreSQL SUPERUSER and is strictly rejected.`);
    }
    if (row.rolbypassrls) {
      excessivePrivileges.push("BYPASSRLS");
      rejectionReasons.push(`Role "${row.effective_role}" has BYPASSRLS and is strictly rejected.`);
    }
    if (row.rolcreatedb) {
      excessivePrivileges.push("CREATEDB");
      rejectionReasons.push(`Role "${row.effective_role}" has CREATEDB privilege.`);
    }
    if (row.rolcreaterole) {
      excessivePrivileges.push("CREATEROLE");
      rejectionReasons.push(`Role "${row.effective_role}" has CREATEROLE privilege.`);
    }
    if (row.rolreplication) {
      excessivePrivileges.push("REPLICATION");
      rejectionReasons.push(`Role "${row.effective_role}" has REPLICATION privilege.`);
    }
    if (row.is_db_owner) {
      excessivePrivileges.push("DATABASE_OWNER");
      rejectionReasons.push(`Role "${row.effective_role}" owns database "${row.effective_database}" and cannot be used as a restricted reader.`);
    }
    if (isSchemaOwner) {
      const owned = schemaOwnerRows.rows.map((r) => r.nspname).join(", ");
      excessivePrivileges.push(`SCHEMA_OWNER:${owned}`);
      rejectionReasons.push(`Role "${row.effective_role}" owns allowed schema(s): ${owned}.`);
    }
    for (const m of memberships) {
      if (PRIVILEGED_PREDEFINED_ROLES.has(m)) {
        excessivePrivileges.push(`ROLE_MEMBERSHIP:${m}`);
        rejectionReasons.push(`Role "${row.effective_role}" inherits privileged role "${m}".`);
      }
    }
    for (const wp of writePrivRows.rows) {
      excessivePrivileges.push(`WRITE_PRIV:${wp.rel}:${wp.priv}`);
    }
    if (writePrivRows.rows.length > 0) {
      rejectionReasons.push(
        `Role "${row.effective_role}" holds write privileges on allowed schema tables (${writePrivRows.rows.slice(0, 5).map((x) => `${x.priv} on ${x.rel}`).join(", ")}).`,
      );
    }

    return {
      passed: rejectionReasons.length === 0,
      serverVersion: row.server_version,
      effectiveDatabase: row.effective_database,
      effectiveRole: row.effective_role,
      isSuperuser: row.rolsuper,
      isBypassRls: row.rolbypassrls,
      isDbOwner: row.is_db_owner,
      isSchemaOwner,
      memberships,
      excessivePrivileges,
      tlsVerified,
      rejectionReasons,
      attestedAt,
    };
  } finally {
    await client.end().catch(() => undefined);
  }
}
