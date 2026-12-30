// GOVERNED EXTERNAL DATABASE WRITE BROKER & ISOLATED FIXTURE GRANTS (ADR 0065 §11.2, ADR 0037):
// - Fixture writes: minted ONLY as bounded grants pinned to owned isolated fixture, operation, candidate tree, order,
//   attempt, operation budget, and independent oracle (never exposing a Docker socket).
// - External DB writes: require a SEPARATE write credential stored solely in CredentialStore, live READ_WRITE grant,
//   single-statement bounded DML (no DDL/roles/grants/DROP/TRUNCATE), exact protected approval (`database.external.write`),
//   in-transaction schema & data precondition recheck, `rowCount <= maxAffectedRows` verification BEFORE COMMIT (ROLLBACK on mismatch),
//   permanent witness-key deduplication (never blindly replaying after timeout), and redacted write receipts.
import { Inject, Injectable } from "@nestjs/common";
import type { DatabaseTlsMode, DatabaseWriteCredentialRequest, DatabaseWriteProposalRequest, DatabaseWriteValues } from "@orbit-web/contracts";
import { canonicalJson } from "@orbit-web/governance-core";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { CredentialStore } from "../../infra/connections/credentials.js";
import { Db, type Row } from "../../infra/db/db.js";
import { redactSecrets } from "../../infra/security/redact.js";
import { EffectiveAccessService } from "../employee-access/effective-access.service.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../contexts/shared/application/commands.js";
import { conflictWith, invalid, missing, refused, unprocessable } from "../../contexts/shared/domain.js";
import {
  ExternalEffectsService,
  type ExternalProposalRecord,
} from "../../contexts/factory/application/external-effects.service.js";
import { pgSslConfig } from "./pg-attestation.js";
import { alone, databaseWords } from "./pg-broker.service.js";
import { validateBoundedDmlSql, validatePreconditionCountSql } from "./sql-write-guard.js";

export interface WriteReceiptView {
  readonly id: string;
  readonly connectionId: string;
  readonly proposalId: string | null;
  readonly witnessKey: string;
  readonly statementDigest: string;
  readonly paramsDigest: string;
  readonly maxAffectedRows: number;
  readonly actualAffectedRows: number;
  readonly outcome: "committed" | "rolled_back" | "refused" | "unknown";
  readonly reason: string | null;
  readonly executedAt: string;
}

export interface FixtureWriteGrantInput {
  readonly orderId: string;
  readonly fixtureRef: string;
  readonly operationKind: string;
  readonly candidateTree: string;
  readonly attemptNo: number;
  readonly maxOperations: number;
  readonly independentOracleRef: string;
  readonly ttlSeconds?: number;
}

export interface FixtureWriteGrantView {
  readonly id: string;
  readonly orderId: string;
  readonly fixtureRef: string;
  readonly operationKind: string;
  readonly candidateTree: string;
  readonly attemptNo: number;
  readonly maxOperations: number;
  readonly usedOperations: number;
  readonly independentOracleRef: string;
  readonly expiresAt: string;
  readonly revokedAt: string | null;
}

const str = (v: unknown): string => String(v);
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const isoOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : String(v));
const SAFE_IDENT = /^[a-z_][a-z0-9_]{0,62}$/i;

function keyedParamsDigest(accountId: string, connectionId: string, params: readonly unknown[]): string {
  return createHmac("sha256", `orbit-db-write-params-v1:${accountId}:${connectionId}`)
    .update(canonicalJson(params))
    .digest("hex");
}

const receiptOf = (r: Row): WriteReceiptView => ({
  id: str(r.id),
  connectionId: str(r.connection_id),
  proposalId: strOrNull(r.proposal_id),
  witnessKey: str(r.witness_key),
  statementDigest: str(r.statement_digest),
  paramsDigest: str(r.params_digest),
  maxAffectedRows: Number(r.max_affected_rows),
  actualAffectedRows: Number(r.actual_affected_rows),
  outcome: str(r.outcome) as WriteReceiptView["outcome"],
  reason: strOrNull(r.reason),
  executedAt: iso(r.executed_at),
});

const grantOf = (r: Row): FixtureWriteGrantView => ({
  id: str(r.id),
  orderId: str(r.order_id),
  fixtureRef: str(r.fixture_ref),
  operationKind: str(r.operation_kind),
  candidateTree: str(r.candidate_tree),
  attemptNo: Number(r.attempt_no),
  maxOperations: Number(r.max_operations),
  usedOperations: Number(r.used_operations),
  independentOracleRef: str(r.independent_oracle_ref),
  expiresAt: iso(r.expires_at),
  revokedAt: isoOrNull(r.revoked_at),
});

@Injectable()
export class PgWriteBrokerService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(CredentialStore) private readonly credentials: CredentialStore,
    @Inject(EffectiveAccessService) private readonly access: EffectiveAccessService,
    @Inject(ExternalEffectsService) private readonly externalEffects: ExternalEffectsService,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
  ) {}

  // ---- Separate write credential configuration (owner-only, rejects superuser/bypassrls roles!) --------------------

  async configureWriteCredential(
    actor: Actor,
    connectionId: string,
    input: DatabaseWriteCredentialRequest,
  ): Promise<{ connectionId: string; credentialVersion: number; allowedSchemas: string[]; maxAffectedRowsCap: number }> {
    assertPerson(actor, "configure a database write credential");
    const orbitId = actor.command.orbitId;
    const connRow = await this.db.one(
      "SELECT * FROM db_intelligence.connections WHERE account_id = $1 AND id = $2 AND archived_at IS NULL",
      [orbitId, connectionId],
    );
    if (connRow === null) throw missing("Database connection");

    // Verify the write credential is NOT a superuser or bypassrls role before accepting it!
    const pool = new Pool({
      host: str(connRow.host),
      port: Number(connRow.port),
      database: str(connRow.database_name),
      user: input.user,
      // (What refuses it says so of its user, never of its password.)
      password: input.password,
      ssl: pgSslConfig(str(connRow.tls_mode) as DatabaseTlsMode),
      max: 1,
      connectionTimeoutMillis: 5_000,
    });
    try {
      const check = await pool.query("SELECT current_user AS u, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user").catch((err: unknown) => {
        throw unprocessable("write_credential_refused", `The database did not take this sign-in, so nothing was kept of it: ${databaseWords(err)}`);
      });
      const r = check.rows[0] as { u?: string; rolsuper?: boolean; rolbypassrls?: boolean } | undefined;
      if (r?.rolsuper || r?.rolbypassrls) {
        throw refused(
          "privileged_write_role_refused",
          `Database write role "${r.u ?? input.user}" holds superuser or bypassrls privileges and is forbidden.`,
        );
      }
    } finally {
      await pool.end().catch(() => undefined);
    }

    const existing = await this.db.one(
      "SELECT id, credential_ref, credential_version FROM db_intelligence.write_credentials WHERE account_id = $1 AND connection_id = $2",
      [orbitId, connectionId],
    );
    const nextVersion = existing ? Number(existing.credential_version) + 1 : 1;
    const writeCredId = randomUUID();
    const credRef = this.credentials.refOf(orbitId, writeCredId);
    const allowedSchemas = input.allowedSchemas?.length ? input.allowedSchemas : ((connRow.allowed_schemas as string[]) ?? ["public"]);
    const maxAffectedRowsCap = input.maxAffectedRowsCap ?? 100;

    this.credentials.write(credRef, JSON.stringify({ user: input.user, password: input.password }));

    const at = new Date().toISOString();
    await this.governance.command(actor, "db.write_credential.configure", connectionId, async () => {
      await this.governance.authorize(actor, "factory.manage", connectionId, { account: orbitId });
      // (It may have been put away while its sign-in was tried: nothing is kept for one that is.)
      const there = await this.db.one("SELECT id FROM db_intelligence.connections WHERE account_id = $1 AND id = $2 AND archived_at IS NULL FOR SHARE", [orbitId, connectionId]);
      if (there === null) throw missing("Database connection");
      await this.db.query(
        `INSERT INTO db_intelligence.write_credentials (
           id, account_id, connection_id, credential_ref, credential_version,
           allowed_schemas, max_affected_rows_cap, set_by, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)
         ON CONFLICT (account_id, connection_id) DO UPDATE
           SET credential_ref = excluded.credential_ref,
               credential_version = excluded.credential_version,
               allowed_schemas = excluded.allowed_schemas,
               max_affected_rows_cap = excluded.max_affected_rows_cap,
               set_by = excluded.set_by,
               updated_at = excluded.updated_at`,
        [writeCredId, orbitId, connectionId, credRef, nextVersion, allowedSchemas, maxAffectedRowsCap, actor.command.actor, at],
      );
    }).catch((err: unknown) => {
      this.credentials.remove(credRef);
      throw err;
    });
    // (The one it takes the place of is of no use to anybody any more.)
    if (existing !== null) this.credentials.remove(str(existing.credential_ref));

    return { connectionId, credentialVersion: nextVersion, allowedSchemas, maxAffectedRowsCap };
  }

  // ---- ADR 0037: Isolated Fixture Write Grants (bound to fixture, op, tree, order, attempt, budget, oracle) --------

  async mintFixtureWriteGrant(actor: Actor, input: FixtureWriteGrantInput): Promise<FixtureWriteGrantView> {
    const orbitId = actor.command.orbitId;
    if (!input.fixtureRef.trim() || !input.candidateTree.trim() || !input.independentOracleRef.trim()) {
      throw invalid("invalid_fixture_grant", "fixtureRef, candidateTree, and independentOracleRef are required.");
    }
    if (input.fixtureRef.includes("docker.sock") || input.fixtureRef.includes("/var/run/docker")) {
      throw refused("docker_socket_forbidden", "Docker socket access is strictly forbidden for fixture write grants.");
    }
    const id = randomUUID();
    const now = new Date();
    const at = now.toISOString();
    const expiresAt = new Date(now.getTime() + Math.max(30, Math.min(input.ttlSeconds ?? 900, 3600)) * 1000).toISOString();

    let created!: FixtureWriteGrantView;
    await this.governance.command(actor, "db.fixture_grant.mint", id, async () => {
      if (actor.owner !== null) await this.governance.authorize(actor, "factory.manage", id, { account: orbitId });
      else await this.governance.holdChain(actor);
      const row = await this.db.one(
        `INSERT INTO db_intelligence.fixture_grants (
           id, account_id, order_id, fixture_ref, operation_kind, candidate_tree,
           attempt_no, max_operations, used_operations, independent_oracle_ref, expires_at, minted_by, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, $9, $10, $11, $12)
         RETURNING *`,
        [id, orbitId, input.orderId, input.fixtureRef, input.operationKind, input.candidateTree, input.attemptNo, input.maxOperations, input.independentOracleRef, expiresAt, actor.command.actor, at],
      );
      created = grantOf(row as Row);
    });
    return created;
  }

  async consumeFixtureWriteGrant(
    orbitId: string,
    grantId: string,
    ctx: { orderId: string; fixtureRef: string; candidateTree: string; attemptNo: number },
  ): Promise<FixtureWriteGrantView> {
    const row = await this.db.one("SELECT * FROM db_intelligence.fixture_grants WHERE account_id = $1 AND id = $2", [orbitId, grantId]);
    if (row === null) throw missing("Fixture write grant");
    const g = grantOf(row);
    if (g.revokedAt !== null) throw refused("fixture_grant_revoked", "Fixture write grant has been revoked.");
    if (Date.parse(g.expiresAt) <= Date.now()) throw refused("fixture_grant_expired", "Fixture write grant has expired.");
    if (g.orderId !== ctx.orderId || g.fixtureRef !== ctx.fixtureRef || g.candidateTree !== ctx.candidateTree || g.attemptNo !== ctx.attemptNo) {
      throw refused("fixture_grant_binding_mismatch", "Fixture write grant does not match the bound order, fixture, candidate tree, or attempt.");
    }
    if (g.usedOperations >= g.maxOperations) {
      throw refused("fixture_grant_budget_exhausted", `Fixture write grant budget exhausted (${g.usedOperations}/${g.maxOperations}).`);
    }
    const updated = await this.db.one(
      `UPDATE db_intelligence.fixture_grants SET used_operations = used_operations + 1
        WHERE account_id = $1 AND id = $2 AND used_operations < max_operations AND revoked_at IS NULL
        RETURNING *`,
      [orbitId, grantId],
    );
    if (updated === null) throw refused("fixture_grant_budget_exhausted", "Fixture write grant budget exhausted.");
    return grantOf(updated);
  }

  // ---- Step 1: Propose governed external DB write (`database.external.write`) --------------------------------------

  async proposeExternalWrite(
    actor: Actor,
    orderId: string,
    input: DatabaseWriteProposalRequest,
  ): Promise<{ proposal: ExternalProposalRecord; approvalId: string; fingerprint: string; statementDigest: string; paramsDigest: string }> {
    const orbitId = actor.command.orbitId;
    const connRow = await this.db.one(
      "SELECT * FROM db_intelligence.connections WHERE account_id = $1 AND id = $2 AND archived_at IS NULL",
      [orbitId, input.connectionId],
    );
    if (connRow === null) throw missing("Database connection");

    // Require separate write credential!
    const writeCredRow = await this.db.one(
      "SELECT * FROM db_intelligence.write_credentials WHERE account_id = $1 AND connection_id = $2",
      [orbitId, input.connectionId],
    );
    if (writeCredRow === null) {
      throw refused(
        "separate_write_credential_required",
        "External database writes require a separately configured, restricted write credential.",
      );
    }

    // Require live READ_WRITE access for the employee!
    const held = await this.access.ofEmployee(orbitId, input.employeeId);
    const dbGrant = held?.map.databases?.find((d) => d.database.id === input.connectionId);
    if (held === null || !held.holder.active || !dbGrant || dbGrant.access.mode !== "READ_WRITE") {
      throw refused(
        "database_write_access_denied",
        `Employee does not hold live READ_WRITE access to database "${str(connRow.name)}" (current: ${dbGrant?.access.mode ?? "NO_ACCESS"}).`,
      );
    }

    const allowedSchemas = (writeCredRow.allowed_schemas as string[]) ?? ["public"];
    const dml = validateBoundedDmlSql(input.sql, allowedSchemas);
    if (!dml.ok) {
      throw refused("unsafe_write_sql", dml.errors.join(" "));
    }
    if (!SAFE_IDENT.test(input.expectedSchema) || !allowedSchemas.map((s) => s.toLowerCase()).includes(input.expectedSchema.toLowerCase())) {
      throw refused("schema_not_allowed", `Expected schema "${input.expectedSchema}" is not permitted for writes.`);
    }
    if (input.preconditionSql) {
      const preCheck = validatePreconditionCountSql(input.preconditionSql, allowedSchemas);
      if (!preCheck.ok) throw refused("unsafe_precondition_sql", preCheck.errors.join(" "));
    }

    const cap = Number(writeCredRow.max_affected_rows_cap);
    if (input.maxAffectedRows > cap) {
      throw invalid("invalid_max_affected_rows", `maxAffectedRows must be between 1 and ${cap}.`);
    }

    const statementDigest = createHash("sha256").update(dml.normalizedSql).digest("hex");
    const paramsDigest = keyedParamsDigest(orbitId, input.connectionId, input.params ?? []);
    const preconditionParamsDigest = keyedParamsDigest(orbitId, input.connectionId, input.preconditionParams ?? []);

    // Note: Raw parameter values are NEVER stored in the governance proposal/audit payload (only keyed digests)!
    const proposed = await this.externalEffects.propose(actor, orderId, {
      operationKind: "db_external_write",
      environment: str(connRow.environment) === "dev" ? "development" : str(connRow.environment),
      providerTarget: `db:${input.connectionId}:${str(connRow.name)}`,
      payload: {
        connectionId: input.connectionId,
        employeeId: input.employeeId,
        credentialVersion: Number(writeCredRow.credential_version),
        normalizedSql: dml.normalizedSql,
        statementDigest,
        paramsDigest,
        expectedSchema: input.expectedSchema,
        preconditionSql: input.preconditionSql ?? null,
        preconditionParamsDigest,
        expectedPreconditionCount: input.expectedPreconditionCount ?? null,
        maxAffectedRows: input.maxAffectedRows,
        witnessKey: input.witnessKey,
      },
      summary:
        input.summary ??
        `Bounded ${dml.kind?.toUpperCase()} on ${str(connRow.name)} (${input.expectedSchema}.${dml.targetTable ?? "?"}, max ${input.maxAffectedRows} rows)`,
    });

    return { ...proposed, statementDigest, paramsDigest };
  }

  // ---- Step 4: Execute approved bounded write on real PostgreSQL with in-tx precondition & rowCount ROLLBACK -------

  async executeApprovedWrite(
    actor: Actor,
    proposalId: string,
    rawInput: DatabaseWriteValues = {},
  ): Promise<WriteReceiptView> {
    const orbitId = actor.command.orbitId;
    const proposal = await this.externalEffects.getProposal(orbitId, proposalId);
    if (proposal === null || proposal.operationKind !== "db_external_write") {
      throw missing("Database write proposal");
    }

    // Must have an approved durable dispatch intent (proves owner approval was consumed!).
    const intent = await this.externalEffects.getIntentByProposal(orbitId, proposal.id);
    if (intent === null || intent.state !== "pending") {
      throw refused(
        "approval_required_before_write",
        `External database write requires a consumed approval with a pending dispatch intent (current: ${intent?.state ?? "unapproved"}).`,
      );
    }

    const connectionId = str(proposal.payload.connectionId);
    const employeeId = str(proposal.payload.employeeId);
    const normalizedSql = str(proposal.payload.normalizedSql);
    const expectedSchema = str(proposal.payload.expectedSchema);
    const expectedStatementDigest = str(proposal.payload.statementDigest);
    const expectedParamsDigest = str(proposal.payload.paramsDigest);
    const maxAffectedRows = Number(proposal.payload.maxAffectedRows);
    const witnessKey = str(proposal.payload.witnessKey);
    const preconditionSql = strOrNull(proposal.payload.preconditionSql);
    const expectedPreconditionCount = proposal.payload.expectedPreconditionCount === null || proposal.payload.expectedPreconditionCount === undefined
      ? null
      : Number(proposal.payload.expectedPreconditionCount);

    // Verify caller's bound parameters match the exact approved keyed paramsDigest!
    const actualParamsDigest = keyedParamsDigest(orbitId, connectionId, rawInput.params ?? []);
    if (actualParamsDigest !== expectedParamsDigest) {
      throw refused("params_digest_mismatch", "Bound write parameters do not match the approved paramsDigest.");
    }

    // Check permanent witness deduplication (NEVER replay an ambiguous/completed write!).
    const existingWitness = await this.db.one(
      "SELECT * FROM db_intelligence.write_receipts WHERE account_id = $1 AND connection_id = $2 AND witness_key = $3",
      [orbitId, connectionId, witnessKey],
    );
    if (existingWitness !== null) {
      throw conflictWith(
        "witness_already_recorded",
        `External write witness "${witnessKey}" was already recorded (${str(existingWitness.outcome)}); blind replay is forbidden.`,
      );
    }

    // Revalidate live READ_WRITE access right before touching destination DB!
    const held = await this.access.ofEmployee(orbitId, employeeId);
    const dbGrant = held?.map.databases?.find((d) => d.database.id === connectionId);
    if (held === null || !held.holder.active || !dbGrant || dbGrant.access.mode !== "READ_WRITE") {
      throw refused("database_write_access_revoked", "Employee no longer holds live READ_WRITE access to this database.");
    }

    const connRow = await this.db.one("SELECT * FROM db_intelligence.connections WHERE account_id = $1 AND id = $2 AND archived_at IS NULL", [orbitId, connectionId]);
    const writeCredRow = await this.db.one("SELECT * FROM db_intelligence.write_credentials WHERE account_id = $1 AND connection_id = $2", [orbitId, connectionId]);
    if (connRow === null || writeCredRow === null) throw missing("Database write configuration");
    if (Number(writeCredRow.credential_version) !== Number(proposal.payload.credentialVersion)) {
      throw conflictWith("write_credential_rotated", "Database write credential rotated since approval; re-propose.");
    }

    const secretJson = this.credentials.read(str(writeCredRow.credential_ref));
    if (secretJson === null) throw missing("Database write secret");
    const secret = JSON.parse(secretJson) as { user: string; password: string };

    const pool = new Pool({
      host: str(connRow.host),
      port: Number(connRow.port),
      database: str(connRow.database_name),
      user: secret.user,
      password: secret.password,
      ssl: pgSslConfig(str(connRow.tls_mode) as DatabaseTlsMode),
      max: 1,
      connectionTimeoutMillis: 5_000,
    });

    let outcome: WriteReceiptView["outcome"] = "rolled_back";
    let actualAffectedRows = 0;
    let reason: string | null = null;

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // (What was checked is what runs: strings are read as sql-tokens.ts reads them, whatever the database is set to.)
      await client.query("SET LOCAL standard_conforming_strings = on");
      await client.query(`SET LOCAL search_path TO "${expectedSchema}"`);
      await client.query(`SET LOCAL statement_timeout TO ${Number(connRow.statement_timeout_ms)}`);
      await client.query(`SET LOCAL lock_timeout TO ${Number(connRow.lock_timeout_ms)}`);

      // Verify expected schema exists inside destination transaction
      const schemaCheck = await client.query("SELECT 1 FROM information_schema.schemata WHERE schema_name = $1", [expectedSchema]);
      if (schemaCheck.rowCount === 0) {
        await client.query("ROLLBACK");
        outcome = "rolled_back";
        reason = `Expected schema "${expectedSchema}" does not exist on destination.`;
      } else {
        let preOk = true;
        if (preconditionSql && expectedPreconditionCount !== null) {
          const preRes = await client.query(alone(preconditionSql, [...(rawInput.preconditionParams ?? [])]));
          const actualCount = Number((preRes.rows[0] as { c?: unknown } | undefined)?.c ?? -1);
          if (actualCount !== expectedPreconditionCount) {
            await client.query("ROLLBACK");
            preOk = false;
            outcome = "rolled_back";
            reason = `In-transaction data precondition failed: expected count ${expectedPreconditionCount}, observed ${actualCount}.`;
          }
        }
        if (preOk) {
          const execRes = await client.query(alone(normalizedSql, [...(rawInput.params ?? [])]));
          actualAffectedRows = execRes.rowCount ?? 0;
          if (actualAffectedRows > maxAffectedRows) {
            await client.query("ROLLBACK");
            outcome = "rolled_back";
            reason = `Affected row count (${actualAffectedRows}) exceeded approved ceiling (${maxAffectedRows}); rolled back cleanly.`;
          } else {
            await client.query("COMMIT");
            outcome = "committed";
            reason = `Committed ${actualAffectedRows} row(s) within ceiling ${maxAffectedRows}.`;
          }
        }
      }
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      outcome = "rolled_back";
      reason = redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 400);
    } finally {
      client.release();
      await pool.end().catch(() => undefined);
    }

    const at = new Date().toISOString();
    const receiptRow = await this.db.one(
      `INSERT INTO db_intelligence.write_receipts (
         id, account_id, connection_id, proposal_id, witness_key,
         statement_digest, params_digest, max_affected_rows, actual_affected_rows,
         outcome, reason, executed_by, executed_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       RETURNING *`,
      [
        randomUUID(),
        orbitId,
        connectionId,
        proposal.id,
        witnessKey,
        expectedStatementDigest,
        expectedParamsDigest,
        maxAffectedRows,
        actualAffectedRows,
        outcome,
        reason,
        actor.command.actor,
        at,
      ],
    );

    // Settle the durable dispatch intent to reflect the real DB commit/rollback outcome!
    await this.db.query(
      `UPDATE factory.dispatch_intents
          SET state = $3, result_summary = $4::jsonb, error_detail = $5, updated_at = $6
        WHERE account_id = $1 AND id = $2`,
      [
        orbitId,
        intent.id,
        outcome === "committed" ? "completed" : "failed",
        JSON.stringify({ witnessKey, outcome, actualAffectedRows, maxAffectedRows }),
        outcome === "committed" ? null : reason,
        at,
      ],
    );
    await this.db.query(
      `UPDATE factory.external_proposals SET state = $3, updated_at = $4 WHERE account_id = $1 AND id = $2`,
      [orbitId, proposal.id, outcome === "committed" ? "completed" : "failed", at],
    );

    return receiptOf(receiptRow as Row);
  }

  // What was written into a database is read as long as its registration is there, archived or not.
  async listWriteReceipts(orbitId: string, connectionId: string): Promise<WriteReceiptView[]> {
    if ((await this.db.one("SELECT id FROM db_intelligence.connections WHERE account_id = $1 AND id = $2", [orbitId, connectionId])) === null) throw missing("Database connection");
    const rows = await this.db.query(
      "SELECT * FROM db_intelligence.write_receipts WHERE account_id = $1 AND connection_id = $2 ORDER BY executed_at DESC LIMIT 100",
      [orbitId, connectionId],
    );
    return rows.map(receiptOf);
  }
}
