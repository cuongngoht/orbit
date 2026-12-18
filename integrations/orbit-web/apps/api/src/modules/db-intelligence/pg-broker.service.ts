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
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import { redactSecrets } from "../../infra/security/redact.js";
import { CredentialStore } from "../../infra/connections/credentials.js";
import { Db, jsonParam, pgCode, UNIQUE_VIOLATION, type Row } from "../../infra/db/db.js";
import type { GovernanceContext } from "../auth/principal.js";
import { EffectiveAccessService, readable } from "../employee-access/effective-access.service.js";
import { AccessHooks } from "../governance/access-hooks.js";
import { AuditService } from "../governance/audit.service.js";
import { OfficeGovernance, type Actor } from "../../contexts/shared/application/commands.js";
import { conflictWith, invalid, missing, refused } from "../../contexts/shared/domain.js";
import type { ConnectorTools, RunToolScope } from "../../contexts/execution/application/connector-tools.port.js";
import type { ToolAnswer, ToolSpec } from "../../contexts/execution/application/tools.service.js";
import { FactoryRepository } from "../../contexts/factory/infrastructure/factory.repository.js";
import { attestPostgresReadRole, pgSslConfig, type PgAttestationReport } from "./pg-attestation.js";
import { validateReadOnlySql } from "./sql-allowlist.js";

export type DbEngineKind = "postgresql" | "mssql" | "mysql";
export type DbEnvironmentKind = "local" | "dev" | "staging" | "production";
export type DbTlsMode = "require" | "verify-ca" | "verify-full" | "disable-dev-only";

export interface DatabaseConnectionView {
  id: string;
  name: string;
  engine: DbEngineKind;
  environment: DbEnvironmentKind;
  host: string;
  port: number;
  databaseName: string;
  tlsMode: DbTlsMode;
  credentialVersion: number;
  allowedSchemas: string[];
  allowedTables: string[];
  allowedViews: string[];
  allowedFunctions: string[];
  maskedColumns: Record<string, string>;
  tenantFilterColumn: string | null;
  tenantFilterValue: string | null;
  allowProviderExport: boolean;
  maxRows: number;
  maxBytes: number;
  statementTimeoutMs: number;
  lockTimeoutMs: number;
  maxConcurrency: number;
  lastAttestation: PgAttestationReport | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

interface StoredDbConnection extends Omit<DatabaseConnectionView, "lastAttestation"> {
  orbitId: string;
  credentialRef: string;
  archivedAt: string | null;
}

export interface RegisterDatabaseRequest {
  name: string;
  engine: DbEngineKind;
  environment: DbEnvironmentKind;
  host: string;
  port: number;
  databaseName: string;
  tlsMode: DbTlsMode;
  user: string;
  password: string;
  allowedSchemas?: string[];
  allowedTables?: string[];
  allowedViews?: string[];
  allowedFunctions?: string[];
  maskedColumns?: Record<string, string>;
  tenantFilterColumn?: string | null;
  tenantFilterValue?: string | null;
  allowProviderExport?: boolean;
  maxRows?: number;
  maxBytes?: number;
  statementTimeoutMs?: number;
  lockTimeoutMs?: number;
  maxConcurrency?: number;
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
  providerExported: boolean;
  exportNote: string | null;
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

const SAFE_IDENT = /^[a-z_][a-z0-9_]{0,62}$/i;
const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");
const str = (v: unknown): string => String(v);
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function quotePgIdent(ident: string): string {
  if (!SAFE_IDENT.test(ident)) throw invalid("invalid_identifier", `Unsafe PostgreSQL identifier "${ident}".`);
  return `"${ident.replace(/"/g, '""')}"`;
}

function maskValue(raw: unknown, style: string): string {
  if (raw === null || raw === undefined) return "[redacted]";
  const s = String(raw);
  if (style === "hash") return `sha256:${sha256(s).slice(0, 12)}`;
  if (style === "last4") return s.length <= 4 ? "****" : `****${s.slice(-4)}`;
  return "[masked]";
}

@Injectable()
export class PgBrokerService implements OnModuleInit, OnModuleDestroy, ConnectorTools {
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

  async registerConnection(actor: Actor, raw: unknown): Promise<DatabaseConnectionView> {
    const req = this.validateRegister(raw);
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
    await this.governance.command(actor, "factory.database.archive", conn.id, async () => {
      if (actor.owner === null) throw refused("owner_required", "Only the account's owner can archive a database connection.");
      await this.governance.authorize(actor, "factory.manage", orbitId, { account: orbitId });
      const at = new Date().toISOString();
      await this.db.query(
        "UPDATE db_intelligence.connections SET archived_at = $3, updated_at = $3, version = version + 1 WHERE account_id = $1 AND id = $2",
        [orbitId, conn.id, at],
      );
    });
    await this.evictConnection(orbitId, conn.id);
    this.credentials.remove(conn.credentialRef);
    this.accessHooks.changed(orbitId, { cause: `database:${conn.id}:archived` });
  }

  // ---- governed read operations -------------------------------------------------------------------------------------

  async discoverSchema(
    orbitId: string,
    employeeId: string,
    connectionId: string,
    runId: string | null = null,
  ): Promise<{ tables: unknown[]; relations: unknown[]; indexes: unknown[]; constraints: unknown[]; stats: unknown[]; receiptId: string }> {
    const { conn, entry } = await this.authorizeAndPool(orbitId, employeeId, connectionId, "discover_schema", runId);
    const queryId = randomUUID();
    const stmtDigest = sha256(`discover_schema:${conn.allowedSchemas.join(",")}`);

    return this.runIsolatedRead(conn, entry, queryId, employeeId, async (client) => {
      const tables = await client.query(
        `SELECT table_schema, table_name, column_name, data_type, is_nullable
           FROM information_schema.columns
          WHERE table_schema = ANY($1::text[])
          ORDER BY table_schema, table_name, ordinal_position
          LIMIT 500`,
        [conn.allowedSchemas],
      );
      const relations = await client.query(
        `SELECT tc.table_schema, tc.table_name, kcu.column_name, ccu.table_schema AS foreign_schema, ccu.table_name AS foreign_table, ccu.column_name AS foreign_column
           FROM information_schema.table_constraints tc
           JOIN information_schema.key_column_usage kcu ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
           JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
          WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = ANY($1::text[])
          LIMIT 200`,
        [conn.allowedSchemas],
      );
      const indexes = await client.query(
        `SELECT schemaname, tablename, indexname FROM pg_indexes WHERE schemaname = ANY($1::text[]) ORDER BY 1, 2, 3 LIMIT 200`,
        [conn.allowedSchemas],
      );
      const constraints = await client.query(
        `SELECT table_schema, table_name, constraint_name, constraint_type FROM information_schema.table_constraints WHERE table_schema = ANY($1::text[]) ORDER BY 1, 2, 3 LIMIT 200`,
        [conn.allowedSchemas],
      );
      const stats = await client.query(
        `SELECT schemaname, relname, n_live_tup FROM pg_stat_user_tables WHERE schemaname = ANY($1::text[]) ORDER BY 1, 2 LIMIT 100`,
        [conn.allowedSchemas],
      );

      const receiptId = await this.recordReceipt({
        orbitId,
        connectionId: conn.id,
        employeeId,
        runId,
        operationKind: "discover_schema",
        statementDigest: stmtDigest,
        outcome: "ok",
        rowCount: tables.rows.length,
        byteCount: Buffer.byteLength(JSON.stringify(tables.rows)),
        maskedFields: [],
        providerExported: true,
        refusalCode: null,
      });

      return {
        tables: tables.rows,
        relations: relations.rows,
        indexes: indexes.rows,
        constraints: constraints.rows,
        stats: stats.rows,
        receiptId,
      };
    });
  }

  async safeExplain(
    orbitId: string,
    employeeId: string,
    connectionId: string,
    sql: string,
    params: readonly unknown[] = [],
    runId: string | null = null,
  ): Promise<{ plan: unknown; receiptId: string }> {
    const { conn, entry } = await this.authorizeAndPool(orbitId, employeeId, connectionId, "safe_explain", runId);
    const trimmed = sql.trim();
    const explainSql = /^EXPLAIN\b/i.test(trimmed) ? trimmed : `EXPLAIN (COSTS, FORMAT JSON) ${trimmed}`;
    const validated = validateReadOnlySql(explainSql, params, {
      allowedSchemas: conn.allowedSchemas,
      allowedTables: conn.allowedTables,
      allowedViews: conn.allowedViews,
      allowedFunctions: conn.allowedFunctions,
      allowExplain: true,
    });
    if (!validated.ok) {
      await this.recordReceipt({
        orbitId,
        connectionId: conn.id,
        employeeId,
        runId,
        operationKind: "safe_explain",
        statementDigest: sha256(explainSql),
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
      const res = await client.query(validated.normalizedSql, [...params]);
      const plan = res.rows[0]?.["QUERY PLAN"] ?? res.rows;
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

    const validated = validateReadOnlySql(sql, params, {
      allowedSchemas: conn.allowedSchemas,
      allowedTables: conn.allowedTables,
      allowedViews: conn.allowedViews,
      allowedFunctions: conn.allowedFunctions,
      allowExplain: false,
    });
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
      // Wrap in bounded subquery to enforce hard maxRows + 1 cap at SQL execution level too.
      const wrappedSql = `SELECT * FROM (${validated.normalizedSql}) AS _orbit_bounded LIMIT ${conn.maxRows + 1}`;
      const res = await client.query(wrappedSql, [...params]);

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

      const rawRows = res.rows as Record<string, unknown>[];
      // Enforce broker-side tenant row policy before data leaves the trusted boundary!
      const tenantFiltered =
        conn.tenantFilterColumn !== null && conn.tenantFilterValue !== null
          ? rawRows.filter((row) => {
              const col = conn.tenantFilterColumn as string;
              if (!(col in row)) return true;
              return String(row[col]) === conn.tenantFilterValue;
            })
          : rawRows;

      let truncated = tenantFiltered.length > conn.maxRows;
      const sliced = tenantFiltered.slice(0, conn.maxRows);

      // Apply column masking & secret redaction before leaving the trusted broker boundary!
      const maskedFieldsSet = new Set<string>();
      const maskMap = new Map<string, string>(Object.entries(conn.maskedColumns).map(([k, v]) => [k.toLowerCase(), v]));
      const columns = res.fields.map((f) => f.name);
      const canExportToProvider =
        opts.forModelProvider !== true || (conn.allowProviderExport && opts.projectAllowsRawExport !== false);

      const safeRows: Record<string, unknown>[] = [];
      let totalBytes = 0;

      for (const row of sliced) {
        const clean: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(row)) {
          const style = maskMap.get(k.toLowerCase());
          if (style !== undefined) {
            maskedFieldsSet.add(k);
            clean[k] = maskValue(v, style);
          } else if (!canExportToProvider) {
            maskedFieldsSet.add(k);
            clean[k] = v === null ? null : `[broker-only:${typeof v}]`;
          } else if (typeof v === "string") {
            clean[k] = redactSecrets(v);
          } else {
            clean[k] = v;
          }
        }
        const rowBytes = Buffer.byteLength(JSON.stringify(clean));
        if (totalBytes + rowBytes > conn.maxBytes) {
          truncated = true;
          break;
        }
        totalBytes += rowBytes;
        safeRows.push(clean);
      }

      const maskedFields = [...maskedFieldsSet].sort();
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
        providerExported: canExportToProvider,
        exportNote: canExportToProvider
          ? null
          : "Raw cell values are withheld from model provider export by connection/project data-export policy; only schema/masked summaries were returned.",
      };
    });
  }

  // ---- ConnectorTools implementation (Factory read-only DB tools over the broker) -----------------------------------

  owns(name: string): boolean {
    return OWNED_DB_TOOLS.has(name);
  }

  async tools(orbitId: string, employeeId: string, scope?: RunToolScope): Promise<ToolSpec[]> {
    if (scope === undefined) return [];
    const order = await this.factory.orderForAssignment(orbitId, scope.assignmentId);
    if (order === null || order.employeeId !== employeeId) return [];
    const dbs = (await this.access.databasesOf(orbitId, employeeId)).filter((d) => readable(d.access));
    if (dbs.length === 0) return [];
    return [
      {
        name: DB_DISCOVER_TOOL,
        description: "Discover authorized PostgreSQL schemas, tables, columns, relations, indexes and statistics through the governed broker.",
        inputSchema: { type: "object", properties: { connection_id: { type: "string" } }, required: ["connection_id"], additionalProperties: false },
      },
      {
        name: DB_QUERY_TOOL,
        description: "Execute one bounded, allow-listed, read-only parameterized SELECT query through the governed database broker (never exposes credentials).",
        inputSchema: {
          type: "object",
          properties: {
            connection_id: { type: "string" },
            sql: { type: "string" },
            params: { type: "array", items: {} },
          },
          required: ["connection_id", "sql"],
          additionalProperties: false,
        },
      },
      {
        name: DB_EXPLAIN_TOOL,
        description: "Inspect a non-executing PostgreSQL query plan (EXPLAIN COSTS FORMAT JSON) through the governed broker.",
        inputSchema: {
          type: "object",
          properties: {
            connection_id: { type: "string" },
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
    const order = await this.factory.orderForAssignment(orbitId, scope.assignmentId);
    if (order === null || order.employeeId !== employeeId) {
      return { text: "Database intelligence tools are restricted to authorized Software Factory work orders.", isError: true };
    }
    const connectionId = typeof args.connection_id === "string" ? args.connection_id.trim() : "";
    if (!connectionId) return { text: "connection_id is required.", isError: true };

    // Project binding narrowing: if order is pinned to a projectBinding with databaseConnectionIds, narrow to that list!
    let projectAllowsRawExport = true;
    if (order.projectBindingId !== null) {
      const binding = await this.factory.getBinding(orbitId, order.projectBindingId);
      if (binding !== null) {
        if (binding.config.databaseConnectionIds.length > 0 && !binding.config.databaseConnectionIds.includes(connectionId)) {
          return { text: `Database connection ${connectionId} is outside this work order's pinned project binding.`, isError: true };
        }
        projectAllowsRawExport = binding.config.dataExportPolicy.allowRawDataExport;
      }
    }

    try {
      if (name === DB_DISCOVER_TOOL) {
        const res = await this.discoverSchema(orbitId, employeeId, connectionId, scope.runId);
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
      return { text: redactSecrets(err instanceof Error ? err.message : String(err)), isError: true };
    }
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
      engine: str(r.engine) as DbEngineKind,
      environment: str(r.environment) as DbEnvironmentKind,
      host: str(r.host),
      port: Number(r.port),
      databaseName: str(r.database_name),
      tlsMode: str(r.tls_mode) as DbTlsMode,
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

  private validateRegister(raw: unknown): RegisterDatabaseRequest {
    if (!isRecord(raw)) throw invalid("invalid_request", "Body must be a JSON object.");
    const name = typeof raw.name === "string" ? raw.name.trim() : "";
    if (name.length === 0 || name.length > 100) throw invalid("invalid_request", "name must be 1..100 characters.");
    const engine = raw.engine === "postgresql" || raw.engine === "mssql" || raw.engine === "mysql" ? raw.engine : null;
    if (engine === null) throw invalid("invalid_request", "engine must be postgresql, mssql or mysql.");
    const environment =
      raw.environment === "local" || raw.environment === "dev" || raw.environment === "staging" || raw.environment === "production"
        ? raw.environment
        : null;
    if (environment === null) throw invalid("invalid_request", "environment must be local, dev, staging or production.");
    const host = typeof raw.host === "string" ? raw.host.trim() : "";
    if (host.length === 0 || host.length > 255) throw invalid("invalid_request", "host is required.");
    const port = typeof raw.port === "number" && Number.isInteger(raw.port) && raw.port >= 1 && raw.port <= 65535 ? raw.port : null;
    if (port === null) throw invalid("invalid_request", "port must be 1..65535.");
    const databaseName = typeof raw.databaseName === "string" ? raw.databaseName.trim() : "";
    if (databaseName.length === 0 || databaseName.length > 128) throw invalid("invalid_request", "databaseName is required.");
    const tlsMode =
      raw.tlsMode === "require" || raw.tlsMode === "verify-ca" || raw.tlsMode === "verify-full" || raw.tlsMode === "disable-dev-only"
        ? raw.tlsMode
        : null;
    if (tlsMode === null) throw invalid("invalid_request", "tlsMode must be require, verify-ca, verify-full or disable-dev-only.");
    const user = typeof raw.user === "string" ? raw.user.trim() : "";
    const password = typeof raw.password === "string" ? raw.password : "";
    if (user.length === 0 || password.length === 0) throw invalid("invalid_request", "user and password are required.");
    const allowedSchemas = Array.isArray(raw.allowedSchemas) && raw.allowedSchemas.every((s) => typeof s === "string" && SAFE_IDENT.test(s))
      ? (raw.allowedSchemas as string[])
      : ["public"];
    const strArr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter(Boolean) : []);
    const maskedColumns: Record<string, string> = {};
    if (isRecord(raw.maskedColumns)) {
      for (const [k, v] of Object.entries(raw.maskedColumns)) {
        if (typeof v === "string") maskedColumns[k] = v;
      }
    }
    return {
      name,
      engine,
      environment,
      host,
      port,
      databaseName,
      tlsMode,
      user,
      password,
      allowedSchemas,
      allowedTables: strArr(raw.allowedTables),
      allowedViews: strArr(raw.allowedViews),
      allowedFunctions: strArr(raw.allowedFunctions),
      maskedColumns,
      tenantFilterColumn: typeof raw.tenantFilterColumn === "string" && SAFE_IDENT.test(raw.tenantFilterColumn) ? raw.tenantFilterColumn : null,
      tenantFilterValue: typeof raw.tenantFilterValue === "string" && raw.tenantFilterValue.length > 0 ? raw.tenantFilterValue : null,
      allowProviderExport: raw.allowProviderExport === true,
      maxRows: typeof raw.maxRows === "number" ? Math.min(1000, Math.max(1, Math.floor(raw.maxRows))) : 100,
      maxBytes: typeof raw.maxBytes === "number" ? Math.min(1_048_576, Math.max(512, Math.floor(raw.maxBytes))) : 65_536,
      statementTimeoutMs: typeof raw.statementTimeoutMs === "number" ? Math.min(30_000, Math.max(100, Math.floor(raw.statementTimeoutMs))) : 5_000,
      lockTimeoutMs: typeof raw.lockTimeoutMs === "number" ? Math.min(10_000, Math.max(50, Math.floor(raw.lockTimeoutMs))) : 1_000,
      maxConcurrency: typeof raw.maxConcurrency === "number" ? Math.min(10, Math.max(1, Math.floor(raw.maxConcurrency))) : 2,
    };
  }
}
