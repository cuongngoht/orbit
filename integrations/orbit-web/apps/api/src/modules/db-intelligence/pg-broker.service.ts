// GOVERNED POSTGRESQL DATABASE INTELLIGENCE BROKER (ADR 0065 §11.1):
// Reference governed database read broker with:
//   - Zero default grant: resolved live through EffectiveAccessService (workforce.access_rules hierarchy).
//   - Protected credentials kept exclusively in CredentialStore (never in DB, sandbox, prompts, logs or receipts).
//   - Live role/TLS attestation (rejects superuser, bypassrls, DB/schema owner, write privileges).
//   - Isolated per-(accountId, connectionId, credentialVersion, role) pg.Pool instances.
//   - Live revocation listener on AccessHooks: cancels in-flight queries via pg_cancel_backend, withholds late results,
//     and drains/destroys pools immediately.
//   - Dialect-aware single-statement SQL allow-list, READ ONLY transaction, trusted search_path, statement/lock timeout,
//     concurrency semaphore, row & byte bounds, tenant row filtering, column masking, and broker-read vs provider-export separation.
//   - An answer is the same whatever is in what may not be shown: another's rows, a masked value, a table nobody approved.
//     (tests/integration/database-answers.spec.ts asks two databases that differ in nothing else.)
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import type { DatabaseConnectionView, DatabaseEngine, DatabaseEnvironment, DatabaseRegistration, DatabaseTlsMode, PgAttestationReport } from "@orbit-web/contracts";
import { createHash, randomUUID } from "node:crypto";
import { Pool, types, type CustomTypesConfig, type PoolClient } from "pg";
import { redactSecrets } from "../../infra/security/redact.js";
import { CredentialStore } from "../../infra/connections/credentials.js";
import { Db, jsonParam, pgCode, UNIQUE_VIOLATION, type Row } from "../../infra/db/db.js";
import type { GovernanceContext } from "../auth/principal.js";
import { EffectiveAccessService, readable } from "../employee-access/effective-access.service.js";
import { AccessHooks } from "../governance/access-hooks.js";
import { AuditService } from "../governance/audit.service.js";
import { OfficeGovernance, type Actor } from "../../contexts/shared/application/commands.js";
import { conflictWith, invalid, missing, refused, unprocessable } from "../../contexts/shared/domain.js";
import type { ConnectorTools, RunToolScope } from "../../contexts/execution/application/connector-tools.port.js";
import type { ToolAnswer, ToolSpec } from "../../contexts/execution/application/tools.service.js";
import type { CompanyFiles } from "../../contexts/workforce/application/company-files.port.js";
import { FactoryRepository } from "../../contexts/factory/infrastructure/factory.repository.js";
import { DATABASES_GIVEN, type DatabasesGiven } from "./databases-given.port.js";
import { attestPostgresReadRole, pgSslConfig } from "./pg-attestation.js";
import { functionsAllowed, relationsAllowed, validateReadOnlySql, type ReadStatement, type SqlAllowlistPolicy } from "./sql-allowlist.js";

interface StoredDbConnection extends Omit<DatabaseConnectionView, "lastAttestation"> {
  orbitId: string;
  credentialRef: string;
  archivedAt: string | null;
}

export interface BoundedReadResult {
  receiptId: string;
  connectionId: string;
  operationKind: string;
  columns: string[];
  rows: Record<string, unknown>[];
  rowCount: number;
  truncated: boolean;
  maskedFields: string[];
  // What a query that goes by a masked column has to know.
  maskNote: string | null;
  providerExported: boolean;
  exportNote: string | null;
}

// What a database is made of, as far as this connection shows it.
export interface DiscoveredSchema {
  tables: Row[];
  relations: Row[];
  indexes: Row[];
  constraints: Row[];
  stats: Row[];
  // What of it is not told here, and how to have it.
  notes: string[];
  receiptId: string;
}

interface PoolEntry {
  key: string;
  accountId: string;
  connectionId: string;
  pool: Pool;
  active: Map<string, { pid: number | null; employeeId: string | null; cancelled: boolean }>;
}

const DB_DISCOVER_TOOL = "db_discover_schema";
const DB_QUERY_TOOL = "db_query_read";
const DB_EXPLAIN_TOOL = "db_explain_safe";
const OWNED_DB_TOOLS = new Set([DB_DISCOVER_TOOL, DB_QUERY_TOOL, DB_EXPLAIN_TOOL]);

// How many columns a look at a schema tells at once: whole tables, and which others there are.
const DISCOVERED_COLUMNS = 500;

// Dates and times stay as the database writes them. A date is no moment (read as one, it is the day before wherever the
// clock is ahead of Greenwich), and a time without a zone is of none.
const [TEXTS, DATES, LISTS_OF_DATES] = [1009, new Set([1082, 1083, 1114, 1184, 1186, 1266]), new Set([1182, 1183, 1115, 1185, 1187, 1270])];
const AS_WRITTEN = {
  getTypeParser: (oid: number, format?: "text" | "binary") => (DATES.has(oid) ? String : (types.getTypeParser as (o: number, f?: string) => (v: string) => unknown)(LISTS_OF_DATES.has(oid) ? TEXTS : oid, format)),
} as unknown as CustomTypesConfig;

const SAFE_IDENT = /^[a-z_][a-z0-9_]{0,62}$/i;
const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");
const str = (v: unknown): string => String(v);
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const quoteName = (name: string): string => `"${name.replaceAll('"', '""')}"`;

function quotePgIdent(ident: string): string {
  if (!SAFE_IDENT.test(ident)) throw invalid("invalid_identifier", `Unsafe PostgreSQL identifier "${ident}".`);
  return `"${ident.replace(/"/g, '""')}"`;
}

// (Where there is no value, there is none to hide.)
function maskValue(raw: unknown, style: string): string | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw);
  if (isMasked(s, style)) return s;
  if (style === "hash") return `sha256:${sha256(s).slice(0, 12)}`;
  if (style === "last4") return s.length <= 4 ? "****" : `****${s.slice(-4)}`;
  return "[masked]";
}

// The same, said to PostgreSQL, of a column (its name as it stands between quotation marks).
function maskedColumn(column: string, style: string): string {
  const text = `(${column})::text`;
  const shown =
    style === "hash" ? `'sha256:' || left(encode(sha256(convert_to(${text}, 'UTF8')), 'hex'), 12)` : style === "last4" ? `'****' || CASE WHEN length(${text}) > 4 THEN right(${text}, 4) ELSE '' END` : "'[masked]'";
  return `CASE WHEN ${column} IS NOT NULL THEN ${shown} END AS ${column}`;
}

// (What was masked where it was read is not masked again.)
const isMasked = (s: string, style: string): boolean => (style === "hash" ? /^sha256:[0-9a-f]{12}$/.test(s) : style === "last4" ? /^\*{4}(?:.{4})?$/su.test(s) : s === "[masked]");

// Each column by a name of its own: `SELECT sum(total), sum(discount)` has two called "sum", and a row is told by names.
function ownNames(names: readonly string[]): string[] {
  const taken = new Set(names);
  const seen = new Set<string>();
  return names.map((name) => {
    let own = name;
    for (let n = 2; seen.has(own) || (own !== name && taken.has(own)); n += 1) own = `${name}_${n}`;
    seen.add(own);
    return own;
  });
}

// PostgreSQL could not find a function or an operator for what it was given (SQLSTATE 42883, 42804, 42846).
const ofTypes = (err: unknown): err is Error => err instanceof Error && ["42883", "42804", "42846"].includes(String((err as { code?: unknown }).code));

const policyOf = (conn: StoredDbConnection, allowExplain = false): SqlAllowlistPolicy => ({
  allowedSchemas: conn.allowedSchemas,
  allowedTables: conn.allowedTables,
  allowedViews: conn.allowedViews,
  allowedFunctions: conn.allowedFunctions,
  allowExplain,
});

// What a database says of a VALUE it could not read as the query asks (SQLSTATE class 22) quotes that value: the row it is
// of may be one that nobody may be shown.
export const databaseWords = (err: unknown): string => {
  const { code } = err as { code?: unknown };
  return typeof code === "string" && /^22[0-9A-Z]{3}$/.test(code) ? `The database could not read a value as this query asks (SQLSTATE ${code}).` : redactSecrets(err instanceof Error ? err.message : String(err));
};

// One statement, and by PostgreSQL's own word no more than one: what is sent with its values apart may hold no second. (The
// driver sends one without values as plain text otherwise, which may.)
export const alone = (text: string, values: unknown[]): { text: string; values: unknown[] } => {
  const config = { text, values, queryMode: "extended" };
  return config;
};

// The tables a tool was asked for by name.
export const tablesOf = (args: Record<string, unknown>): string[] => (Array.isArray(args.tables) ? args.tables.filter((t): t is string => typeof t === "string") : []);

@Injectable()
export class PgBrokerService implements OnModuleInit, OnModuleDestroy, ConnectorTools, CompanyFiles {
  readonly companyFiles = "the sign-ins of its databases";
  private readonly logger = new Logger("PgBroker");
  private readonly pools = new Map<string, PoolEntry>();

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(CredentialStore) private readonly credentials: CredentialStore,
    @Inject(EffectiveAccessService) private readonly access: EffectiveAccessService,
    @Inject(AccessHooks) private readonly accessHooks: AccessHooks,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(FactoryRepository) private readonly factory: FactoryRepository,
    @Inject(DATABASES_GIVEN) private readonly given: DatabasesGiven,
  ) {}

  onModuleInit(): void {
    // Live revocation: whenever access rules change, immediately cancel active queries & evict pools for affected account!
    this.accessHooks.on(async (accountId, change) => {
      await this.evictForAccount(accountId, change.employeeId);
    });
  }

  async onModuleDestroy(): Promise<void> {
    const entries = [...this.pools.values()];
    this.pools.clear();
    await Promise.all(entries.map((e) => e.pool.end().catch(() => undefined)));
  }

  // ---- owner registration, attestation & lifecycle ------------------------------------------------------------------

  async listConnections(orbitId: string): Promise<DatabaseConnectionView[]> {
    const rows = await this.db.query(
      "SELECT * FROM db_intelligence.connections WHERE account_id = $1 AND archived_at IS NULL ORDER BY lower(name), id",
      [orbitId],
    );
    const out: DatabaseConnectionView[] = [];
    for (const r of rows) {
      const conn = this.rowToConn(r);
      const att = await this.latestAttestation(orbitId, conn.id, conn.credentialVersion);
      out.push(this.toView(conn, att));
    }
    return out;
  }

  async registerConnection(actor: Actor, req: DatabaseRegistration): Promise<DatabaseConnectionView> {
    const orbitId = actor.command.orbitId;
    const id = randomUUID();
    const credentialRef = this.credentials.refOf(orbitId, id);

    // Store credentials strictly in mode-0600 CredentialStore (never in DB, audit, or sandbox!).
    this.credentials.write(credentialRef, JSON.stringify({ user: req.user, password: req.password }));

    try {
      let created!: StoredDbConnection;
      await this.governance.command(actor, "factory.database.register", id, async () => {
        if (actor.owner === null) throw refused("owner_required", "Only the account's owner can register database connections.");
        await this.governance.authorize(actor, "factory.manage", orbitId, { account: orbitId });
        const at = new Date().toISOString();
        try {
          const row = await this.db.one(
            `INSERT INTO db_intelligence.connections (
               id, account_id, name, engine, environment, host, port, database_name, tls_mode,
               credential_ref, credential_version, allowed_schemas, allowed_tables, allowed_views, allowed_functions,
               masked_columns, tenant_filter_column, tenant_filter_value, allow_provider_export,
               max_rows, max_bytes, statement_timeout_ms, lock_timeout_ms, max_concurrency,
               created_by, created_at, updated_at
             ) VALUES (
               $1, $2, $3, $4, $5, $6, $7, $8, $9,
               $10, 1, $11::text[], $12::text[], $13::text[], $14::text[],
               $15::jsonb, $16, $17, $18,
               $19, $20, $21, $22, $23,
               $24, $25, $25
             ) RETURNING *`,
            [
              id,
              orbitId,
              req.name,
              req.engine,
              req.environment,
              req.host,
              req.port,
              req.databaseName,
              req.tlsMode,
              credentialRef,
              req.allowedSchemas ?? ["public"],
              req.allowedTables ?? [],
              req.allowedViews ?? [],
              req.allowedFunctions ?? [],
              jsonParam(req.maskedColumns ?? {}),
              req.tenantFilterColumn ?? null,
              req.tenantFilterValue ?? null,
              req.allowProviderExport === true,
              req.maxRows ?? 100,
              req.maxBytes ?? 65_536,
              req.statementTimeoutMs ?? 5_000,
              req.lockTimeoutMs ?? 1_000,
              req.maxConcurrency ?? 2,
              actor.command.actor,
              at,
            ],
          );
          created = this.rowToConn(row as Row);
        } catch (err) {
          if (pgCode(err) === UNIQUE_VIOLATION) {
            throw conflictWith("database_name_taken", `A database connection named "${req.name}" already exists.`);
          }
          throw err;
        }
        await this.audit.record(actor.governance, {
          type: "settings.privileged.changed",
          outcome: "done",
          data: { setting: "db_intelligence.connection", value: `registered ${req.engine} "${req.name}" (${req.environment})` },
        });
      });
      return this.toView(created, null);
    } catch (err) {
      this.credentials.remove(credentialRef);
      throw err;
    }
  }

  async attestConnection(actor: Actor, connectionId: string): Promise<PgAttestationReport> {
    const orbitId = actor.command.orbitId;
    const conn = await this.getConn(orbitId, connectionId);
    if (conn === null || conn.archivedAt !== null) throw missing("Database connection");
    if (conn.engine !== "postgresql") {
      throw conflictWith(
        "unsupported_db_engine",
        `Built-in broker attestation supports PostgreSQL; engine "${conn.engine}" requires a configured attested adapter (capability gap).`,
      );
    }
    const creds = this.readCreds(conn.credentialRef);
    if (creds === null) throw conflictWith("credential_missing", "Protected database credentials are missing from the control-plane store.");

    // Perform network probe OUTSIDE database lock/transaction!
    const report = await attestPostgresReadRole({
      host: conn.host,
      port: conn.port,
      databaseName: conn.databaseName,
      user: creds.user,
      password: creds.password,
      tlsMode: conn.tlsMode,
      allowedSchemas: conn.allowedSchemas,
      environment: conn.environment,
    });

    await this.governance.command(actor, "factory.database.attest", conn.id, async () => {
      if (actor.owner !== null) await this.governance.authorize(actor, "factory.manage", orbitId, { account: orbitId });
      else await this.governance.holdChain(actor);
      await this.db.query(
        `INSERT INTO db_intelligence.attestations (
           id, account_id, connection_id, credential_version, passed, server_version, effective_database,
           effective_role, is_superuser, is_bypass_rls, is_db_owner, is_schema_owner, memberships,
           excessive_privileges, tls_verified, rejection_reasons, attested_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14::jsonb, $15, $16::jsonb, $17)`,
        [
          randomUUID(),
          orbitId,
          conn.id,
          conn.credentialVersion,
          report.passed,
          report.serverVersion,
          report.effectiveDatabase,
          report.effectiveRole,
          report.isSuperuser,
          report.isBypassRls,
          report.isDbOwner,
          report.isSchemaOwner,
          jsonParam(report.memberships),
          jsonParam(report.excessivePrivileges),
          report.tlsVerified,
          jsonParam(report.rejectionReasons),
          report.attestedAt,
        ],
      );
    });

    if (!report.passed) await this.evictConnection(orbitId, conn.id);
    return report;
  }

  async archiveConnection(actor: Actor, connectionId: string): Promise<void> {
    const orbitId = actor.command.orbitId;
    const conn = await this.getConn(orbitId, connectionId);
    if (conn === null || conn.archivedAt !== null) throw missing("Database connection");
    const writers = await this.governance.command(actor, "factory.database.archive", conn.id, async () => {
      if (actor.owner === null) throw refused("owner_required", "Only the account's owner can archive a database connection.");
      await this.governance.authorize(actor, "factory.manage", orbitId, { account: orbitId });
      const at = new Date().toISOString();
      await this.db.query(
        "UPDATE db_intelligence.connections SET archived_at = $3, updated_at = $3, version = version + 1 WHERE account_id = $1 AND id = $2",
        [orbitId, conn.id, at],
      );
      return this.db.query("SELECT credential_ref FROM db_intelligence.write_credentials WHERE account_id = $1 AND connection_id = $2", [orbitId, conn.id]);
    });
    await this.evictConnection(orbitId, conn.id);
    // Neither sign-in is of use to anybody any more: the reader's, nor the writer's where it was given one.
    for (const ref of [conn.credentialRef, ...writers.map((w) => String(w.credential_ref))]) this.credentials.remove(ref);
    this.accessHooks.changed(orbitId, { cause: `database:${conn.id}:archived` });
  }

  // (0.9.1) The sign-ins of every database the company was ever let read, and of those it may write to: gone before the
  // rows that name them are.
  async removeCompanys(orbitId: string): Promise<void> {
    await this.evictForAccount(orbitId);
    const named = await this.db.query("SELECT credential_ref FROM db_intelligence.connections WHERE account_id = $1 UNION SELECT credential_ref FROM db_intelligence.write_credentials WHERE account_id = $1", [orbitId]);
    for (const r of named) this.credentials.remove(str(r.credential_ref));
  }

  // ---- governed read operations -------------------------------------------------------------------------------------

  // The tables this connection shows, and what is known of them: whole tables, as many as one look tells, and the names of
  // the others. (0.8.2 stopped at the 500th column without a word, and knew of no key and no reference between tables: it
  // asked where only a table's owner sees them, and an owner is never let read.)
  async discoverSchema(orbitId: string, employeeId: string, connectionId: string, runId: string | null = null, only: readonly string[] = []): Promise<DiscoveredSchema> {
    const { conn, entry } = await this.authorizeAndPool(orbitId, employeeId, connectionId, "discover_schema", runId);
    const queryId = randomUUID();
    const stmtDigest = sha256(`discover_schema:${conn.allowedSchemas.join(",")}${only.length === 0 ? "" : `:${only.join(",")}`}`);
    const allowed = relationsAllowed(policyOf(conn));

    return this.runIsolatedRead(conn, entry, queryId, employeeId, async (client) => {
      const every = await client.query<{ schema: string; name: string; columns: number }>(
        "SELECT table_schema::text AS schema, table_name::text AS name, count(*)::int AS columns FROM information_schema.columns WHERE table_schema = ANY($1::text[]) GROUP BY 1, 2 ORDER BY 1, 2",
        [conn.allowedSchemas],
      );
      const known = every.rows.filter((t) => allowed(t.schema, t.name));
      const unknown = only.filter((o) => !known.some((t) => o === t.name || o === `${t.schema}.${t.name}`));
      if (unknown.length > 0) throw unprocessable("database_table_unknown", `This connection shows no table ${unknown.join(", ")}.`);
      const asked = known.filter((t) => only.length === 0 || only.includes(t.name) || only.includes(`${t.schema}.${t.name}`));
      let columns = 0;
      const shown = asked.filter((t, i) => (columns += t.columns) <= DISCOVERED_COLUMNS || i === 0);
      const others = asked.slice(shown.length).map((t) => `${t.schema}.${t.name}`);
      const of = [shown.map((t) => t.schema), shown.map((t) => t.name)];
      const rowsOf = async (sql: string): Promise<Row[]> => (await client.query<Row>(sql, of)).rows;
      const SHOWN = `unnest($1::text[], $2::text[]) AS s (schema, name)
           JOIN pg_catalog.pg_namespace n ON n.nspname = s.schema
           JOIN pg_catalog.pg_class c ON c.relnamespace = n.oid AND c.relname = s.name`;

      const tables = await rowsOf(
        `SELECT table_schema, table_name, column_name, data_type, is_nullable
           FROM information_schema.columns
          WHERE (table_schema::text, table_name::text) IN (SELECT * FROM unnest($1::text[], $2::text[]))
          ORDER BY table_schema, table_name, ordinal_position`,
      );
      const references = await rowsOf(
        `SELECT s.schema AS table_schema, s.name AS table_name, a.attname::text AS column_name, fn.nspname::text AS foreign_schema, f.relname::text AS foreign_table, fa.attname::text AS foreign_column
           FROM ${SHOWN}
           JOIN pg_catalog.pg_constraint k ON k.conrelid = c.oid AND k.contype = 'f'
           JOIN pg_catalog.pg_class f ON f.oid = k.confrelid
           JOIN pg_catalog.pg_namespace fn ON fn.oid = f.relnamespace
          CROSS JOIN LATERAL unnest(k.conkey, k.confkey) WITH ORDINALITY AS p (here, there, n)
           JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum = p.here
           JOIN pg_catalog.pg_attribute fa ON fa.attrelid = f.oid AND fa.attnum = p.there
          ORDER BY s.schema, s.name, k.conname, p.n`,
      );
      const indexes = await rowsOf(
        "SELECT schemaname, tablename, indexname FROM pg_catalog.pg_indexes WHERE (schemaname::text, tablename::text) IN (SELECT * FROM unnest($1::text[], $2::text[])) ORDER BY 1, 2, 3",
      );
      const constraints = await rowsOf(
        `SELECT s.schema AS table_schema, s.name AS table_name, k.conname::text AS constraint_name,
                CASE k.contype WHEN 'p' THEN 'PRIMARY KEY' WHEN 'u' THEN 'UNIQUE' WHEN 'f' THEN 'FOREIGN KEY' WHEN 'c' THEN 'CHECK' ELSE 'EXCLUDE' END AS constraint_type
           FROM ${SHOWN}
           JOIN pg_catalog.pg_constraint k ON k.conrelid = c.oid AND k.contype IN ('p', 'u', 'f', 'c', 'x')
          ORDER BY 1, 2, 3`,
      );
      const filter = conn.tenantFilterColumn;
      const stats =
        filter === null
          ? await rowsOf("SELECT schemaname, relname, n_live_tup FROM pg_catalog.pg_stat_user_tables WHERE (schemaname::text, relname::text) IN (SELECT * FROM unnest($1::text[], $2::text[])) ORDER BY 1, 2")
          : [];

      const receiptId = await this.recordReceipt({
        orbitId,
        connectionId: conn.id,
        employeeId,
        runId,
        operationKind: "discover_schema",
        statementDigest: stmtDigest,
        outcome: "ok",
        rowCount: tables.length,
        byteCount: Buffer.byteLength(JSON.stringify(tables)),
        maskedFields: [],
        providerExported: true,
        refusalCode: null,
      });
      return {
        tables,
        relations: references.filter((r) => allowed(str(r.foreign_schema), str(r.foreign_table))),
        indexes,
        constraints,
        stats,
        notes: [
          ...(others.length === 0 ? [] : [`${shown.length} of ${asked.length} tables are told here. Ask for the others by name (tables): ${others.join(", ")}`]),
          ...(filter === null ? [] : [`Only the rows of one ${filter} are shown: how many there are in all is not told.`]),
        ],
        receiptId,
      };
    });
  }

  // How PostgreSQL would run a query. That goes by every row of a table and by the values in it: with a condition that is
  // guessed at, the way it takes tells of rows that are not shown. So it is told of tables that are shown as they are, and
  // of no other. (0.8.2 told it of all, with what it expects to find in each.)
  async safeExplain(
    orbitId: string,
    employeeId: string,
    connectionId: string,
    sql: string,
    params: readonly unknown[] = [],
    runId: string | null = null,
  ): Promise<{ plan: unknown; receiptId: string }> {
    const { conn, entry } = await this.authorizeAndPool(orbitId, employeeId, connectionId, "safe_explain", runId);
    const validated = validateReadOnlySql(sql, params, policyOf(conn, true));
    if (!validated.ok) {
      await this.recordReceipt({
        orbitId,
        connectionId: conn.id,
        employeeId,
        runId,
        operationKind: "safe_explain",
        statementDigest: sha256(sql),
        outcome: "refused",
        rowCount: 0,
        byteCount: 0,
        maskedFields: [],
        providerExported: false,
        refusalCode: validated.code,
      });
      throw refused(validated.code, validated.message);
    }

    const queryId = randomUUID();
    return this.runIsolatedRead(conn, entry, queryId, employeeId, async (client) => {
      const asked = await this.narrowed(client, conn, validated, params, { employeeId, runId, operationKind: "safe_explain" });
      const res = await client.query<{ "QUERY PLAN": unknown }>(alone(`EXPLAIN (FORMAT JSON) ${asked.sql}`, asked.params));
      const plan = res.rows[0]?.["QUERY PLAN"] ?? null;
      const receiptId = await this.recordReceipt({
        orbitId,
        connectionId: conn.id,
        employeeId,
        runId,
        operationKind: "safe_explain",
        statementDigest: sha256(validated.normalizedSql),
        outcome: "ok",
        rowCount: res.rows.length,
        byteCount: Buffer.byteLength(JSON.stringify(plan)),
        maskedFields: [],
        providerExported: true,
        refusalCode: null,
      });
      return { plan, receiptId };
    });
  }

  async boundedReadQuery(
    orbitId: string,
    employeeId: string,
    connectionId: string,
    sql: string,
    params: readonly unknown[] = [],
    opts: { runId?: string | null; forModelProvider?: boolean; projectAllowsRawExport?: boolean } = {},
  ): Promise<BoundedReadResult> {
    const runId = opts.runId ?? null;
    const { conn, entry } = await this.authorizeAndPool(orbitId, employeeId, connectionId, "bounded_read", runId);

    const validated = validateReadOnlySql(sql, params, policyOf(conn));
    if (!validated.ok) {
      await this.recordReceipt({
        orbitId,
        connectionId: conn.id,
        employeeId,
        runId,
        operationKind: "bounded_read",
        statementDigest: sha256(sql),
        outcome: "refused",
        rowCount: 0,
        byteCount: 0,
        maskedFields: [],
        providerExported: false,
        refusalCode: validated.code,
      });
      throw refused(validated.code, validated.message);
    }

    const queryId = randomUUID();
    const stmtDigest = sha256(validated.normalizedSql);

    return this.runIsolatedRead(conn, entry, queryId, employeeId, async (client) => {
      const asked = await this.narrowed(client, conn, validated, params, { employeeId, runId, operationKind: "bounded_read" });
      // Wrap in bounded subquery to enforce hard maxRows + 1 cap at SQL execution level too.
      const wrappedSql = `SELECT * FROM (${asked.sql}\n) AS _orbit_bounded LIMIT ${conn.maxRows + 1}`;
      const res = await client.query<unknown[]>({ ...alone(wrappedSql, asked.params), rowMode: "array", types: AS_WRITTEN }).catch((err: unknown) => {
        if (ofTypes(err) && asked.masked.length > 0) err.message += ` (What is masked is text, whatever its column was: ${asked.masked.join(", ")}.)`;
        throw err;
      });

      // Re-verify access hasn't been revoked while query was executing (withhold late results!).
      const track = entry.active.get(queryId);
      if (track?.cancelled === true || !(await this.stillAuthorized(orbitId, employeeId, conn.id))) {
        await this.recordReceipt({
          orbitId,
          connectionId: conn.id,
          employeeId,
          runId,
          operationKind: "bounded_read",
          statementDigest: stmtDigest,
          outcome: "cancelled",
          rowCount: 0,
          byteCount: 0,
          maskedFields: [],
          providerExported: false,
          refusalCode: "access_revoked_mid_query",
        });
        throw refused("access_revoked_mid_query", "Database access was revoked while this query was in flight; late results were withheld.");
      }

      let truncated = res.rows.length > conn.maxRows;

      // Apply column masking (of what an approved function returns, too) & secret redaction before leaving the trusted
      // broker boundary!
      const maskedFieldsSet = new Set<string>(asked.masked);
      const maskMap = new Map<string, string>(Object.entries(conn.maskedColumns).map(([k, v]) => [k.toLowerCase(), v]));
      const columns = ownNames(res.fields.map((f) => f.name));
      const canExportToProvider =
        opts.forModelProvider !== true || (conn.allowProviderExport && opts.projectAllowsRawExport !== false);
      const shown = (v: unknown, i: number): unknown => {
        const style = maskMap.get(res.fields[i]?.name.toLowerCase() ?? "");
        if (style !== undefined || !canExportToProvider) maskedFieldsSet.add(style === undefined ? (columns[i] as string) : (res.fields[i]?.name as string));
        if (style !== undefined) return maskValue(v, style);
        if (!canExportToProvider) return v === null ? null : `[broker-only:${typeof v}]`;
        return typeof v === "string" ? redactSecrets(v) : v;
      };

      const safeRows: Record<string, unknown>[] = [];
      let totalBytes = 0;

      for (const row of res.rows.slice(0, conn.maxRows)) {
        const clean = Object.fromEntries(row.map((v, i) => [columns[i] as string, shown(v, i)]));
        const rowBytes = Buffer.byteLength(JSON.stringify(clean));
        if (totalBytes + rowBytes > conn.maxBytes) {
          truncated = true;
          break;
        }
        totalBytes += rowBytes;
        safeRows.push(clean);
      }

      const maskedFields = [...maskedFieldsSet].sort();
      const alike = asked.masked.filter((c) => maskMap.get(c.toLowerCase()) !== "hash").sort();
      const receiptId = await this.recordReceipt({
        orbitId,
        connectionId: conn.id,
        employeeId,
        runId,
        operationKind: "bounded_read",
        statementDigest: stmtDigest,
        outcome: "ok",
        rowCount: safeRows.length,
        byteCount: totalBytes,
        maskedFields,
        providerExported: canExportToProvider,
        refusalCode: null,
      });

      return {
        receiptId,
        connectionId: conn.id,
        operationKind: "bounded_read",
        columns,
        rows: safeRows,
        rowCount: safeRows.length,
        truncated,
        maskedFields,
        maskNote:
          alike.length === 0
            ? null
            : `${alike.join(", ")}: this query was given masks, not values, and two values may have the same one. What it compares, joins, groups or counts by them says nothing of the values.`,
        providerExported: canExportToProvider,
        exportNote: canExportToProvider
          ? null
          : "Raw cell values are withheld from model provider export by connection/project data-export policy; only schema/masked summaries were returned.",
      };
    });
  }

  // WHAT MAY BE SHOWN OF A TABLE IS DECIDED WHERE IT IS READ (0.9.0). In place of each one a query names stands the very table
  // that was found by that name and is on the list, and of that what this connection may show: the rows its filter lets
  // through, and its masked columns as their masks. 0.8.2 looked at the RESULT, by the names a query itself gives to its
  // columns: rows without the filter's column were shown whoever's they were, and `email AS e` was shown as it is.
  // (OFFSET 0: PostgreSQL then asks the query's own conditions of these rows alone. An error in one of them, which quotes
  // the value it failed at, could otherwise speak of a row that is not there.)
  private async narrowed(
    client: PoolClient,
    conn: StoredDbConnection,
    query: ReadStatement,
    params: readonly unknown[],
    asked: { employeeId: string; runId: string | null; operationKind: "bounded_read" | "safe_explain" },
  ): Promise<{ sql: string; params: unknown[]; masked: string[] }> {
    const refusal = async (code: string, message: string): Promise<Error> => {
      const nothing = { rowCount: 0, byteCount: 0, maskedFields: [], providerExported: false };
      await this.recordReceipt({ orbitId: conn.orbitId, connectionId: conn.id, ...asked, statementDigest: sha256(query.normalizedSql), outcome: "refused", ...nothing, refusalCode: code });
      return refused(code, message);
    };
    const own = await this.functionNobodyApproved(client, conn, query);
    if (own !== null) throw await refusal("sql_function_not_allowed", own);

    const tables = await client.query<{ n: number; schema: string; name: string; view: boolean; columns: string[] }>(
      `SELECT r.n::int AS n, s.nspname::text AS schema, c.relname::text AS name, c.relkind = 'v' AS view,
              ARRAY(SELECT a.attname::text FROM pg_catalog.pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum) AS columns
         FROM unnest($1::text[]) WITH ORDINALITY AS r (relation, n)
         JOIN pg_catalog.pg_class c ON c.oid = to_regclass(r.relation)
         JOIN pg_catalog.pg_namespace s ON s.oid = c.relnamespace`,
      [query.reads.map((r) => r.relation)],
    );
    const allowed = relationsAllowed(policyOf(conn));
    const masks = new Map(Object.entries(conn.maskedColumns).map(([column, style]) => [column.toLowerCase(), style]));
    const filter = conn.tenantFilterColumn;
    const out = [...params];
    const masked = new Set<string>();
    const partly = new Set<string>();
    const changes: { at: number; end: number; to: string }[] = [];
    for (const [i, read] of query.reads.entries()) {
      const table = tables.rows.find((t) => t.n === i + 1);
      if (table === undefined) throw await refusal("sql_relation_unknown", `There is no ${read.relation} in this database.`);
      const { schema, name, view, columns } = table;
      if (!allowed(schema, name)) throw await refusal("sql_relation_not_allowed", `Relation "${schema}.${name}" is not in the approved tables/views list for this connection.`);
      const relation = `${read.only ? "ONLY " : ""}${quoteName(schema)}.${quoteName(name)}`;
      const by = filter === null ? null : (columns.find((c) => c === filter) ?? columns.find((c) => c.toLowerCase() === filter.toLowerCase()));
      if (by === undefined) {
        throw await refusal("row_filter_not_provable", `Of this database only the rows of one ${String(filter)} are shown, and ${read.relation} has no such column: whose its rows are cannot be known. Read what you need without it.`);
      }
      const whole = by === null && !columns.some((c) => masks.has(c.toLowerCase()));
      if (!whole || view) partly.add(`${schema}.${name}`);
      if (whole) {
        changes.push({ at: read.at, end: read.end, to: relation });
        continue;
      }
      const shown = columns.map((c) => {
        const style = masks.get(c.toLowerCase());
        if (style !== undefined && (query.everything || query.names.has(c))) masked.add(c);
        return style === undefined ? quoteName(c) : maskedColumn(quoteName(c), style);
      });
      if (by !== null) out.push(conn.tenantFilterValue);
      const where = by === null ? "" : ` WHERE ${quoteName(by)} = $${out.length} OFFSET 0`;
      changes.push({ at: read.at, end: read.end, to: `(SELECT ${shown.join(", ")} FROM ${relation}${where})${read.unnamed ? ` AS ${quoteName(name)}` : ""}` });
      // (That goes by the table's name alone: `app.quotes.total` is `quotes.total` now.)
      if (read.unnamed) changes.push(...query.qualified.filter((q) => q.schema === schema && q.name === name).map((q) => ({ at: q.at, end: q.end, to: quoteName(name) })));
    }
    const parts: string[] = [];
    let from = 0;
    for (const c of changes.sort((a, b) => a.at - b.at)) {
      // (Two that read one table may have found one name of it.)
      if (c.at < from) continue;
      parts.push(query.normalizedSql.slice(from, c.at), c.to);
      from = c.end;
    }
    // (A view and a function are shown as they are, but what they are made of is not.)
    if (asked.operationKind === "safe_explain" && (partly.size > 0 || query.approvedCall)) {
      const of = [...partly, ...(query.approvedCall ? ["the functions it calls"] : [])].join(", ");
      throw await refusal("plan_not_shown", `How a query would be run tells of everything it goes through, and this connection does not show everything of ${of}. A plan is told of tables that have no row filter and no masked column.`);
    }
    return { sql: parts.join("") + query.normalizedSql.slice(from), params: out, masked: [...masked] };
  }

  // PostgreSQL looks for a function that is called without its schema in those this connection shows, too, and calls one by
  // `q.name` where it takes a row of q's and q has no column of that name. Why a statement may not run that could call one
  // of the database's own so, which nobody approved. (What an extension brought sees what it is given, and nothing else.)
  private async functionNobodyApproved(client: PoolClient, conn: StoredDbConnection, { called, fields }: ReadStatement): Promise<string | null> {
    if (called.length + fields.length === 0) return null;
    const found = await client.query<{ schema: string; name: string }>(
      `SELECT DISTINCT n.nspname::text AS schema, p.proname::text AS name
         FROM pg_catalog.pg_proc p
         JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname::text = ANY($1::text[])
          AND (p.proname::text = ANY($2::text[])
               OR p.proname::text = ANY($3::text[]) AND p.pronargs - p.pronargdefaults <= 1 AND EXISTS (
                    SELECT 1 FROM pg_catalog.pg_type t
                     WHERE t.oid = p.proargtypes[0] AND t.typtype IN ('c', 'd', 'p')
                       AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid = t.typrelid AND a.attname = p.proname AND a.attnum > 0 AND NOT a.attisdropped)))
          AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
        ORDER BY 1, 2`,
      [conn.allowedSchemas, called, fields],
    );
    const allowed = functionsAllowed(policyOf(conn));
    const own = found.rows.find((f) => !allowed(f.schema, f.name));
    if (own === undefined) return null;
    const what = `This database has a function of its own called "${own.schema}.${own.name}", which is not in the approved function allow-list for this connection`;
    return called.includes(own.name) ? `${what}. PostgreSQL's own is pg_catalog.${own.name}(...).` : `${what}, and PostgreSQL may call it by ".${own.name}". Write the name of the column without its table's before it.`;
  }

  // ---- ConnectorTools implementation (read-only DB tools over the broker, for the Factory's orders and for work that was
  // given a database to read) -----------------------------------------------------------------------------------------

  owns(name: string): boolean {
    return OWNED_DB_TOOLS.has(name);
  }

  async tools(orbitId: string, employeeId: string, scope?: RunToolScope): Promise<ToolSpec[]> {
    const asks = scope === undefined ? null : await this.mayAsk(orbitId, employeeId, scope);
    if (asks === null) return [];
    const dbs = (await this.access.databasesOf(orbitId, employeeId)).filter((d) => readable(d.access) && (asks.only === null || asks.only.includes(d.database.id)));
    if (dbs.length === 0) return [];
    // (An order says which databases are its project's; whoever was given some by name is told here what they are.)
    const connection = { type: "string", ...(asks.only === null ? {} : { description: `One of: ${dbs.map((d) => `${d.database.id} (${d.database.name})`).join(", ")}.` }) };
    return [
      {
        name: DB_DISCOVER_TOOL,
        description: "Discover authorized PostgreSQL schemas, tables, columns, relations, indexes and statistics through the governed broker. Of a large database it tells some tables and names the others; name those you want in `tables`.",
        inputSchema: {
          type: "object",
          properties: { connection_id: connection, tables: { type: "array", items: { type: "string" }, description: "Only these: a table's name, or schema.name." } },
          required: ["connection_id"],
          additionalProperties: false,
        },
      },
      {
        name: DB_QUERY_TOOL,
        description: "Execute one bounded, allow-listed, read-only parameterized SELECT query through the governed database broker (never exposes credentials).",
        inputSchema: {
          type: "object",
          properties: {
            connection_id: connection,
            sql: { type: "string" },
            params: { type: "array", items: {} },
          },
          required: ["connection_id", "sql"],
          additionalProperties: false,
        },
      },
      {
        name: DB_EXPLAIN_TOOL,
        description: "Inspect a non-executing PostgreSQL query plan (EXPLAIN FORMAT JSON) through the governed broker. It is told of tables this connection shows whole: without a row filter, a masked column, a view.",
        inputSchema: {
          type: "object",
          properties: {
            connection_id: connection,
            sql: { type: "string" },
            params: { type: "array", items: {} },
          },
          required: ["connection_id", "sql"],
          additionalProperties: false,
        },
      },
    ];
  }

  async call(
    _ctx: GovernanceContext,
    orbitId: string,
    employeeId: string,
    name: string,
    args: Record<string, unknown>,
    scope?: RunToolScope,
  ): Promise<ToolAnswer> {
    if (scope === undefined) return { text: "Database broker tools require a live Software Factory run scope.", isError: true };
    const asks = await this.mayAsk(orbitId, employeeId, scope);
    if (asks === null) {
      return { text: "Database intelligence tools are restricted to authorized Software Factory work orders, and to work that was given a database to read.", isError: true };
    }
    const connectionId = typeof args.connection_id === "string" ? args.connection_id.trim() : "";
    if (!connectionId) return { text: "connection_id is required.", isError: true };
    if (asks.only !== null && !asks.only.includes(connectionId)) return { text: "This work was not given that database to read.", isError: true };

    try {
      const { projectAllowsRawExport } = await this.ofProject(orbitId, asks, connectionId);
      if (name === DB_DISCOVER_TOOL) {
        const res = await this.discoverSchema(orbitId, employeeId, connectionId, scope.runId, tablesOf(args));
        return { text: JSON.stringify(res, null, 2), isError: false, uses: [`database:${connectionId}`] };
      }
      if (name === DB_EXPLAIN_TOOL) {
        const sql = typeof args.sql === "string" ? args.sql : "";
        const params = Array.isArray(args.params) ? args.params : [];
        const res = await this.safeExplain(orbitId, employeeId, connectionId, sql, params, scope.runId);
        return { text: JSON.stringify(res, null, 2), isError: false, uses: [`database:${connectionId}`] };
      }
      if (name === DB_QUERY_TOOL) {
        const sql = typeof args.sql === "string" ? args.sql : "";
        const params = Array.isArray(args.params) ? args.params : [];
        const res = await this.boundedReadQuery(orbitId, employeeId, connectionId, sql, params, {
          runId: scope.runId,
          forModelProvider: true,
          projectAllowsRawExport,
        });
        return { text: JSON.stringify(res, null, 2), isError: false, uses: [`database:${connectionId}`] };
      }
      return { text: `Unknown database tool "${name}".`, isError: true };
    } catch (err) {
      return { text: databaseWords(err), isError: true };
    }
  }

  // Which databases this attempt may ask, of those its employee holds: a work order's (`only` null: its project says which),
  // or those its work was given by name. Null: any other work asks none.
  private async mayAsk(orbitId: string, employeeId: string, scope: RunToolScope): Promise<{ projectBindingId: string | null; only: readonly string[] | null } | null> {
    const order = await this.factory.orderForAssignment(orbitId, scope.assignmentId);
    if (order !== null) return order.employeeId === employeeId ? { projectBindingId: order.projectBindingId, only: null } : null;
    const only = await this.given.databasesOf(orbitId, scope);
    return only.length === 0 ? null : { projectBindingId: null, only };
  }

  // What the project of a work order adds to that: which databases are its own, and whether a model may be shown their
  // values. (0.8.2 asked it of these tools only: a capability's command read through the same broker without it.)
  async ofProject(orbitId: string, order: { projectBindingId: string | null }, connectionId: string): Promise<{ projectAllowsRawExport: boolean }> {
    const binding = order.projectBindingId === null ? null : await this.factory.getBinding(orbitId, order.projectBindingId);
    if (binding === null) return { projectAllowsRawExport: true };
    if (binding.config.databaseConnectionIds.length > 0 && !binding.config.databaseConnectionIds.includes(connectionId)) {
      throw refused("database_outside_project", `Database connection ${connectionId} is outside this work order's pinned project binding.`);
    }
    return { projectAllowsRawExport: binding.config.dataExportPolicy.allowRawDataExport };
  }

  // ---- pool isolation, cancellation & eviction ----------------------------------------------------------------------

  async evictConnection(orbitId: string, connectionId: string): Promise<void> {
    const victims = [...this.pools.values()].filter((e) => e.accountId === orbitId && e.connectionId === connectionId);
    for (const entry of victims) {
      this.pools.delete(entry.key);
      await this.cancelAndDrain(entry);
    }
  }

  async evictForAccount(orbitId: string, employeeId?: string): Promise<void> {
    const victims = [...this.pools.values()].filter((e) => e.accountId === orbitId);
    for (const entry of victims) {
      if (employeeId !== undefined) {
        const hasEmployee = [...entry.active.values()].some((a) => a.employeeId === employeeId);
        if (!hasEmployee) {
          // Still check whether employee lost access; evict stale idle pool cleanly on revocation.
          this.pools.delete(entry.key);
          await this.cancelAndDrain(entry);
          continue;
        }
      }
      this.pools.delete(entry.key);
      await this.cancelAndDrain(entry);
    }
  }

  private async cancelAndDrain(entry: PoolEntry): Promise<void> {
    for (const active of entry.active.values()) {
      active.cancelled = true;
      if (active.pid !== null) {
        await entry.pool.query("SELECT pg_cancel_backend($1)", [active.pid]).catch(() => undefined);
      }
    }
    await entry.pool.end().catch(() => undefined);
  }

  private async stillAuthorized(orbitId: string, employeeId: string, connectionId: string): Promise<boolean> {
    const dbs = await this.access.databasesOf(orbitId, employeeId);
    const hit = dbs.find((d) => d.database.id === connectionId);
    return hit !== undefined && readable(hit.access);
  }

  private async authorizeAndPool(
    orbitId: string,
    employeeId: string,
    connectionId: string,
    opKind: string,
    runId: string | null,
  ): Promise<{ conn: StoredDbConnection; entry: PoolEntry }> {
    const conn = await this.getConn(orbitId, connectionId);
    if (conn === null || conn.archivedAt !== null) throw missing("Database connection");
    if (conn.engine !== "postgresql") {
      throw conflictWith("unsupported_db_engine", `Database engine "${conn.engine}" has no built-in broker driver; resolve via capability adapter.`);
    }
    const allowed = await this.stillAuthorized(orbitId, employeeId, conn.id);
    if (!allowed) {
      await this.recordReceipt({
        orbitId,
        connectionId: conn.id,
        employeeId,
        runId,
        operationKind: opKind,
        statementDigest: sha256(`${opKind}:denied`),
        outcome: "refused",
        rowCount: 0,
        byteCount: 0,
        maskedFields: [],
        providerExported: false,
        refusalCode: "database_access_denied",
      });
      throw refused("database_access_denied", `Employee does not hold live read access to database "${conn.name}".`);
    }

    const att = await this.latestAttestation(orbitId, conn.id, conn.credentialVersion);
    if (att === null || !att.passed) {
      throw refused(
        "database_not_attested",
        `Database "${conn.name}" has not passed read-only role security attestation${att ? `: ${att.rejectionReasons.join("; ")}` : "."}`,
      );
    }

    const creds = this.readCreds(conn.credentialRef);
    if (creds === null) throw conflictWith("credential_missing", "Protected database credentials are missing.");

    const poolKey = `${orbitId}:${conn.id}:v${conn.credentialVersion}:${creds.user}`;
    let entry = this.pools.get(poolKey);
    if (entry === undefined) {
      const pool = new Pool({
        host: conn.host,
        port: conn.port,
        database: conn.databaseName,
        user: creds.user,
        password: creds.password,
        ssl: pgSslConfig(conn.tlsMode),
        max: conn.maxConcurrency,
        idleTimeoutMillis: 15_000,
        connectionTimeoutMillis: 5_000,
      });
      pool.on("error", (err) => this.logger.warn(`Isolated pool ${conn.id} error: ${redactSecrets(err.message)}`));
      entry = { key: poolKey, accountId: orbitId, connectionId: conn.id, pool, active: new Map() };
      this.pools.set(poolKey, entry);
    }

    if (entry.active.size >= conn.maxConcurrency) {
      throw conflictWith("database_concurrency_exceeded", `Database "${conn.name}" reached its maximum concurrency bound (${conn.maxConcurrency}).`);
    }

    return { conn, entry };
  }

  private async runIsolatedRead<T>(
    conn: StoredDbConnection,
    entry: PoolEntry,
    queryId: string,
    employeeId: string,
    fn: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const tracker = { pid: null as number | null, employeeId, cancelled: false };
    entry.active.set(queryId, tracker);
    let client: PoolClient | null = null;
    let discard = false;
    try {
      client = await entry.pool.connect();
      const pidRow = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      tracker.pid = pidRow.rows[0]?.pid ?? null;

      await client.query("BEGIN TRANSACTION READ ONLY");
      // A statement is read here as sql-tokens.ts reads it, whatever its database is set to, and dates are written one way.
      await client.query("SET LOCAL standard_conforming_strings = on");
      await client.query("SET LOCAL datestyle = 'ISO'");
      const searchPath = conn.allowedSchemas.map(quotePgIdent).join(", ");
      await client.query(`SET LOCAL search_path = ${searchPath}`);
      await client.query(`SET LOCAL statement_timeout = ${conn.statementTimeoutMs}`);
      await client.query(`SET LOCAL lock_timeout = ${conn.lockTimeoutMs}`);
      const result = await fn(client);
      await client.query("ROLLBACK");
      return result;
    } catch (err) {
      discard = true;
      if (client !== null) await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      entry.active.delete(queryId);
      if (client !== null) client.release(discard);
    }
  }

  private async recordReceipt(r: {
    orbitId: string;
    connectionId: string;
    employeeId: string | null;
    runId: string | null;
    operationKind: string;
    statementDigest: string;
    outcome: "ok" | "refused" | "cancelled" | "error";
    rowCount: number;
    byteCount: number;
    maskedFields: string[];
    providerExported: boolean;
    refusalCode: string | null;
  }): Promise<string> {
    const id = randomUUID();
    await this.db.query(
      `INSERT INTO db_intelligence.query_receipts (
         id, account_id, connection_id, employee_id, run_id, operation_kind, statement_digest,
         outcome, row_count, byte_count, masked_fields, provider_exported, refusal_code, executed_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13, now())`,
      [
        id,
        r.orbitId,
        r.connectionId,
        r.employeeId,
        r.runId,
        r.operationKind,
        r.statementDigest,
        r.outcome,
        r.rowCount,
        r.byteCount,
        jsonParam(r.maskedFields),
        r.providerExported,
        r.refusalCode,
      ],
    );
    return id;
  }

  private async getConn(orbitId: string, connectionId: string): Promise<StoredDbConnection | null> {
    if (!/^[0-9a-f-]{36}$/i.test(connectionId)) return null;
    const r = await this.db.one("SELECT * FROM db_intelligence.connections WHERE account_id = $1 AND id = $2", [orbitId, connectionId]);
    return r === null ? null : this.rowToConn(r);
  }

  private async latestAttestation(orbitId: string, connectionId: string, credVersion: number): Promise<PgAttestationReport | null> {
    const r = await this.db.one(
      `SELECT * FROM db_intelligence.attestations
        WHERE account_id = $1 AND connection_id = $2 AND credential_version = $3
        ORDER BY attested_at DESC LIMIT 1`,
      [orbitId, connectionId, credVersion],
    );
    if (r === null) return null;
    return {
      passed: Boolean(r.passed),
      serverVersion: strOrNull(r.server_version),
      effectiveDatabase: strOrNull(r.effective_database),
      effectiveRole: strOrNull(r.effective_role),
      isSuperuser: Boolean(r.is_superuser),
      isBypassRls: Boolean(r.is_bypass_rls),
      isDbOwner: Boolean(r.is_db_owner),
      isSchemaOwner: Boolean(r.is_schema_owner),
      memberships: (r.memberships as string[]) ?? [],
      excessivePrivileges: (r.excessive_privileges as string[]) ?? [],
      tlsVerified: Boolean(r.tls_verified),
      rejectionReasons: (r.rejection_reasons as string[]) ?? [],
      attestedAt: iso(r.attested_at),
    };
  }

  private readCreds(ref: string): { user: string; password: string } | null {
    const raw = this.credentials.read(ref);
    if (raw === null) return null;
    try {
      const parsed = JSON.parse(raw) as { user?: unknown; password?: unknown };
      if (typeof parsed.user !== "string" || typeof parsed.password !== "string") return null;
      return { user: parsed.user, password: parsed.password };
    } catch {
      return null;
    }
  }

  private rowToConn(r: Row): StoredDbConnection {
    return {
      id: str(r.id),
      orbitId: str(r.account_id),
      name: str(r.name),
      engine: str(r.engine) as DatabaseEngine,
      environment: str(r.environment) as DatabaseEnvironment,
      host: str(r.host),
      port: Number(r.port),
      databaseName: str(r.database_name),
      tlsMode: str(r.tls_mode) as DatabaseTlsMode,
      credentialRef: str(r.credential_ref),
      credentialVersion: Number(r.credential_version),
      allowedSchemas: (r.allowed_schemas as string[]) ?? ["public"],
      allowedTables: (r.allowed_tables as string[]) ?? [],
      allowedViews: (r.allowed_views as string[]) ?? [],
      allowedFunctions: (r.allowed_functions as string[]) ?? [],
      maskedColumns: (r.masked_columns as Record<string, string>) ?? {},
      tenantFilterColumn: strOrNull(r.tenant_filter_column),
      tenantFilterValue: strOrNull(r.tenant_filter_value),
      allowProviderExport: Boolean(r.allow_provider_export),
      maxRows: Number(r.max_rows),
      maxBytes: Number(r.max_bytes),
      statementTimeoutMs: Number(r.statement_timeout_ms),
      lockTimeoutMs: Number(r.lock_timeout_ms),
      maxConcurrency: Number(r.max_concurrency),
      archivedAt: r.archived_at === null ? null : iso(r.archived_at),
      createdBy: str(r.created_by),
      createdAt: iso(r.created_at),
      updatedAt: iso(r.updated_at),
      version: Number(r.version),
    };
  }

  private toView(c: StoredDbConnection, lastAttestation: PgAttestationReport | null): DatabaseConnectionView {
    const { orbitId: _o, credentialRef: _cr, archivedAt: _ar, ...pub } = c;
    return { ...pub, lastAttestation };
  }
}
