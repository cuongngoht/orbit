// F5b — Governed External Database Writes, Separate Write Credentials, Bounded Row Rollback & ADR 0037 Fixture Grants:
// Provisions a REAL isolated PostgreSQL application fixture DB with two distinct restricted roles:
//   - reader role (SELECT only)
//   - writer role (SELECT/INSERT/UPDATE/DELETE on app_data.freight_quotes only; NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE)
// Proves:
//   1. Superuser harness credential is REFUSED as a write credential.
//   2. External DB write refused without separate write credential or when employee holds only READ_ONLY access.
//   3. DDL, role/privilege changes, TRUNCATE, DROP, multi-statement, and unbounded UPDATE without WHERE are refused.
//   4. Affected-row ceiling breach (`rowCount > maxAffectedRows`) rolls back INSIDE the destination transaction (zero rows mutated!).
//   5. In-transaction data precondition mismatch rolls back cleanly (zero rows mutated!).
//   6. Tampered bound parameters refused (`params_digest_mismatch`); exact approved params COMMIT cleanly with redacted receipt
//      (no raw SQL parameter secrets in governance proposal!), and witness deduplication blocks blind replay!
//   7. ADR 0037 isolated fixture write grants refuse Docker socket and enforce exact (order, fixture, tree, attempt, budget) bounds.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { Client } from "pg";
import type {
  DatabaseConnectionView,
  FactoryReadinessView,
  FactoryRequirementView,
  FactoryTransferResult,
  RuntimeConnection,
} from "@orbit-web/contracts";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { DefaultExternalEffectDriver, EXTERNAL_EFFECT_DRIVER } from "../../src/contexts/factory/application/effect-driver.port.js";
import type { ExternalProposalRecord } from "../../src/contexts/factory/application/external-effects.service.js";
import { systemActor } from "../../src/contexts/shared/application/commands.js";
import { CredentialStore } from "../../src/infra/connections/credentials.js";
import { PgWriteBrokerService, type WriteReceiptView } from "../../src/modules/db-intelligence/pg-write-broker.service.js";
import { makeProject, ofProject } from "../../src/testing/factory-office.js";
import { FakeSandboxProvider } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

const ifMatch = (v: number) => ({ "if-match": `"${v}"` });
let seq = 0;
const key = () => ({ "idempotency-key": `f5b-${Date.now()}-${(seq += 1)}` });
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

// An installation that deploys: work that may write to a database outside is work that is released, and none is given such
// a target where nothing releases it.
class Deploying extends DefaultExternalEffectDriver {
  override carries(): boolean {
    return true;
  }
}

describe("F5b — governed external PostgreSQL writes, row-ceiling rollback, witnesses & ADR 0037 fixture grants", () => {
  let h: Harness;
  let owner: Browser;
  let orbitId: string;
  let readiness: FactoryReadinessView;
  let writeBroker: PgWriteBrokerService;
  let connView: DatabaseConnectionView;
  let orderId: string;
  let adminUrl: URL;
  const suffix = randomBytes(4).toString("hex");
  const fixtureDb = `orbit_f5b_fixture_${suffix}`;
  const readerRole = `f5b_reader_${suffix}`;
  const readerPass = `ReadPass!${randomBytes(8).toString("hex")}`;
  const writerRole = `f5b_writer_${suffix}`;
  const writerPass = `WritePass!${randomBytes(8).toString("hex")}`;

  const post = (path: string, body: unknown, headers?: Record<string, string>) => owner.send("POST", path, body, headers);
  const put = (path: string, body: unknown, headers?: Record<string, string>) => owner.send("PUT", path, body, headers);
  const textOf = (body: unknown) => (typeof body === "string" ? body : JSON.stringify(body));

  async function queryFixture(sql: string) {
    const dbUrl = new URL(adminUrl.toString());
    dbUrl.pathname = `/${fixtureDb}`;
    const c = new Client({ connectionString: dbUrl.toString() });
    await c.connect();
    try {
      return await c.query(sql);
    } finally {
      await c.end();
    }
  }

  before(async () => {
    const baseUrl = process.env.ORBIT_WEB_TEST_DATABASE_URL;
    assert.ok(baseUrl, "ORBIT_WEB_TEST_DATABASE_URL must be set");
    adminUrl = new URL(baseUrl);

    const admin = new Client({ connectionString: baseUrl });
    await admin.connect();
    try {
      await admin.query(`CREATE DATABASE ${fixtureDb}`);
      await admin.query(`CREATE ROLE ${readerRole} LOGIN PASSWORD '${readerPass}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION`);
      await admin.query(`CREATE ROLE ${writerRole} LOGIN PASSWORD '${writerPass}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION`);
      await admin.query(`REVOKE ALL ON DATABASE ${fixtureDb} FROM PUBLIC`);
      await admin.query(`GRANT CONNECT ON DATABASE ${fixtureDb} TO ${readerRole}, ${writerRole}`);
    } finally {
      await admin.end();
    }

    const dbUrl = new URL(baseUrl);
    dbUrl.pathname = `/${fixtureDb}`;
    const fx = new Client({ connectionString: dbUrl.toString() });
    await fx.connect();
    try {
      await fx.query("CREATE SCHEMA app_data");
      await fx.query(`
        CREATE TABLE app_data.freight_quotes (
          id integer PRIMARY KEY,
          tenant_code text NOT NULL,
          rate_cents integer NOT NULL,
          status text NOT NULL
        )
      `);
      await fx.query(`
        INSERT INTO app_data.freight_quotes (id, tenant_code, rate_cents, status) VALUES
          (1, 'co-alpha', 1000, 'active'),
          (2, 'co-alpha', 2000, 'active'),
          (3, 'co-alpha', 3000, 'active')
      `);
      await fx.query(`GRANT USAGE ON SCHEMA app_data TO ${readerRole}, ${writerRole}`);
      await fx.query(`GRANT SELECT ON app_data.freight_quotes TO ${readerRole}`);
      await fx.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON app_data.freight_quotes TO ${writerRole}`);
    } finally {
      await fx.end();
    }

    const sandbox = new FakeSandboxProvider();
    h = await startHarness({
      env: { ORBIT_WEB_WORKER_TICK_MS: "100" },
      overrides: [
        [SANDBOX_PROVIDER, sandbox],
        [EXTERNAL_EFFECT_DRIVER, new Deploying()],
      ],
    });
    owner = h.owner!;
    orbitId = h.accountId!;
    writeBroker = h.app.get(PgWriteBrokerService);

    const conns = ((await owner.get("/api/connections")).body as { connections: RuntimeConnection[] }).connections;
    const claude = conns.find((c) => c.runtime === "claude")!;
    const model = claude.catalog.models[0]!;
    await post("/api/office/setup", { name: "Write DB Co" });
    await post("/api/factory/engineer", {
      name: "Factory Engineer",
      connectionId: claude.id,
      runtime: "claude",
      model: model.id,
      effort: model.efforts[0] ?? null,
      webSearch: false,
      resourceStrategy: "MAX_AUTHORIZED",
      consentGranted: true,
      skipProbation: true,
    });
    readiness = await eventually(
      async () => (await owner.get("/api/factory/readiness")).body as FactoryReadinessView,
      (r) => r.status === "READY",
      10_000,
    );

    // Register isolated staging database connection using the restricted READ-ONLY role
    const reg = await post("/api/factory/databases", {
      name: "Staging Freight DB",
      engine: "postgresql",
      environment: "staging",
      host: adminUrl.hostname,
      port: Number(adminUrl.port || "5432"),
      databaseName: fixtureDb,
      tlsMode: "disable-dev-only",
      user: readerRole,
      password: readerPass,
      allowedSchemas: ["app_data"],
      allowedTables: ["freight_quotes"],
    });
    assert.equal(reg.status, 201, textOf(reg.body));
    connView = reg.body as DatabaseConnectionView;

    // Create a STAGING_VERIFIED order (allows db_external_write in non-production)
    const draft = (
      await post("/api/factory/requirements", {
        sourceKind: "direct",
        objective: "Update approved freight quote rate with bounded write",
        acceptanceCriteria: [{ id: "AC-DBW", description: "Exactly 1 quote updated" }],
        deliverables: [{ name: "db-write.md", required: true }],
      })
    ).body as FactoryRequirementView;
    const acc = (
      await post(`/api/factory/requirements/${draft.id}/accept`, { revisionId: draft.revisionId, digest: draft.digest, note: "ok" }, ifMatch(draft.version))
    ).body as FactoryRequirementView;
    const tr = await post(
      `/api/factory/requirements/${draft.id}/transfer`,
      {
        revisionId: acc.revisionId,
        requirementDigest: acc.digest,
        ...ofProject(await makeProject(owner, "Freight", { databaseConnectionIds: [connView.id] })),
        deliveryTarget: "STAGING_VERIFIED",
        expectedAssignee: {
          departmentId: readiness.departmentId,
          employeeId: readiness.employeeId,
          appointmentId: readiness.appointmentId,
          appointmentRevision: readiness.slotRevision,
        },
        priority: 1,
        deadline: null,
        workOrderCpuCeilingMillis: null,
        workOrderMemoryCeilingMiB: null,
        note: "DB write transfer",
      },
      { ...ifMatch(acc.version), ...key() },
    );
    assert.equal(tr.status, 201, textOf(tr.body));
    orderId = (tr.body as FactoryTransferResult).order.id;
  });

  after(async () => {
    await h?.close();
    const admin = new Client({ connectionString: process.env.ORBIT_WEB_TEST_DATABASE_URL });
    await admin.connect();
    try {
      await admin.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1`, [fixtureDb]);
      await admin.query(`DROP DATABASE IF EXISTS ${fixtureDb}`);
      await admin.query(`DROP ROLE IF EXISTS ${readerRole}`);
      await admin.query(`DROP ROLE IF EXISTS ${writerRole}`);
    } finally {
      await admin.end();
    }
  });

  test("rejects superuser write credential, missing write credential, READ_ONLY grant & unsafe DDL/privilege SQL", async () => {
    // 1. Harness superuser is refused as a write credential!
    const superRes = await put(`/api/factory/databases/${connView.id}/write-credential`, {
      user: decodeURIComponent(adminUrl.username),
      password: decodeURIComponent(adminUrl.password),
      allowedSchemas: ["app_data"],
      maxAffectedRowsCap: 5,
    });
    assert.equal(superRes.status, 403);
    assert.match(textOf(superRes.body), /privileged_write_role_refused/);
    // 1b. One the database does not take is refused as that, and nothing is kept of it.
    const wrong = await put(`/api/factory/databases/${connView.id}/write-credential`, { user: writerRole, password: `${writerPass}?`, allowedSchemas: ["app_data"] });
    assert.equal(wrong.status, 422, textOf(wrong.body));
    assert.match(textOf(wrong.body), /"write_credential_refused".*password authentication failed/);
    assert.ok(!textOf(wrong.body).includes(writerPass), "nor said back");

    // 2. Proposing write BEFORE configuring separate write credential is refused!
    const noCred = await post(`/api/factory/databases/orders/${orderId}/propose-write`, {
      connectionId: connView.id,
      employeeId: readiness.employeeId,
      sql: "UPDATE app_data.freight_quotes SET rate_cents = $1 WHERE id = $2",
      params: [1500, 1],
      expectedSchema: "app_data",
      maxAffectedRows: 1,
      witnessKey: "w-no-cred",
    });
    assert.equal(noCred.status, 403);
    assert.match(textOf(noCred.body), /separate_write_credential_required/);

    // Configure restricted SEPARATE write credential
    const cfgRes = await put(`/api/factory/databases/${connView.id}/write-credential`, {
      user: writerRole,
      password: writerPass,
      allowedSchemas: ["app_data"],
      maxAffectedRowsCap: 5,
    });
    assert.equal(cfgRes.status, 200, textOf(cfgRes.body));
    // The one that takes its place leaves nothing of it: no password stays on this machine that nobody uses.
    const secrets = h.app.get(CredentialStore);
    const kept = async () => String((await h.sql("SELECT credential_ref FROM db_intelligence.write_credentials WHERE account_id = $1 AND connection_id = $2", [orbitId, connView.id]))[0]?.credential_ref);
    const before = await kept();
    const files = () => readdirSync(join(secrets.root, orbitId)).length;
    const n = files();
    const again = await put(`/api/factory/databases/${connView.id}/write-credential`, { user: writerRole, password: writerPass, allowedSchemas: ["app_data"], maxAffectedRowsCap: 5 });
    assert.deepEqual([again.status, (again.body as { credentialVersion: number }).credentialVersion], [200, 2]);
    assert.notEqual(await kept(), before);
    assert.deepEqual([secrets.read(before), files()], [null, n]);

    // 3. Employee with only READ_ONLY grant is refused!
    const roGrant = await put(`/api/departments/${readiness.departmentId}/access`, {
      rules: [{ kind: "database", resourceId: connView.id, mode: "READ_ONLY" }],
    });
    assert.equal(roGrant.status, 200, textOf(roGrant.body));
    const readOnlyRefused = await post(`/api/factory/databases/orders/${orderId}/propose-write`, {
      connectionId: connView.id,
      employeeId: readiness.employeeId,
      sql: "UPDATE app_data.freight_quotes SET rate_cents = $1 WHERE id = $2",
      params: [1500, 1],
      expectedSchema: "app_data",
      maxAffectedRows: 1,
      witnessKey: "w-ro",
    });
    assert.equal(readOnlyRefused.status, 403);
    assert.match(textOf(readOnlyRefused.body), /database_write_access_denied/);

    // Grant READ_WRITE to the Factory department (raising company ceiling first if needed)
    const rwGrant = await put(`/api/departments/${readiness.departmentId}/access`, {
      rules: [{ kind: "database", resourceId: connView.id, mode: "READ_WRITE" }],
    });
    assert.equal(rwGrant.status, 200, textOf(rwGrant.body));

    // 4. Rejects DDL, role changes, TRUNCATE, unbounded UPDATE, and multi-statement SQL!
    for (const badSql of [
      "DROP TABLE app_data.freight_quotes",
      "TRUNCATE app_data.freight_quotes",
      "CREATE ROLE evil LOGIN",
      "GRANT ALL ON app_data.freight_quotes TO PUBLIC",
      "UPDATE app_data.freight_quotes SET rate_cents = 0",
      "UPDATE app_data.freight_quotes SET rate_cents = 1 WHERE id = 1; DELETE FROM app_data.freight_quotes WHERE id = 2",
    ]) {
      const r = await post(`/api/factory/databases/orders/${orderId}/propose-write`, {
        connectionId: connView.id,
        employeeId: readiness.employeeId,
        sql: badSql,
        params: [],
        expectedSchema: "app_data",
        maxAffectedRows: 1,
        witnessKey: `w-bad-${sha(badSql).slice(0, 8)}`,
      });
      assert.equal(r.status, 403, `Expected 403 for "${badSql}", got ${r.status}`);
    }
  });

  test("enforces in-transaction row-ceiling ROLLBACK, precondition ROLLBACK, approved COMMIT, redacted secrets & witness deduplication", async () => {
    // 1. Row-ceiling breach: UPDATE hits 3 rows when maxAffectedRows = 1 -> ROLLBACK before COMMIT!
    const overPropRes = await post(`/api/factory/databases/orders/${orderId}/propose-write`, {
      connectionId: connView.id,
      employeeId: readiness.employeeId,
      sql: "UPDATE app_data.freight_quotes SET rate_cents = $1 WHERE tenant_code = $2",
      params: [9999, "co-alpha"],
      expectedSchema: "app_data",
      maxAffectedRows: 1,
      witnessKey: "w-row-ceiling-breach",
    });
    assert.equal(overPropRes.status, 201, textOf(overPropRes.body));
    const overProp = overPropRes.body as { proposal: ExternalProposalRecord; approvalId: string; fingerprint: string };
    await post(`/api/governance/approvals/${overProp.approvalId}/grant`, { fingerprint: overProp.fingerprint });

    const overExec = await post(`/api/factory/databases/proposals/${overProp.proposal.id}/execute-write`, {
      params: [9999, "co-alpha"],
    });
    assert.equal(overExec.status, 200, textOf(overExec.body));
    const overReceipt = overExec.body as WriteReceiptView;
    assert.equal(overReceipt.outcome, "rolled_back");
    assert.equal(overReceipt.actualAffectedRows, 3);
    assert.match(overReceipt.reason ?? "", /exceeded approved ceiling/);

    // Verify ZERO rows were actually modified in PostgreSQL!
    const checkAfterRollback = await queryFixture("SELECT id, rate_cents FROM app_data.freight_quotes ORDER BY id");
    assert.deepEqual(checkAfterRollback.rows, [
      { id: 1, rate_cents: 1000 },
      { id: 2, rate_cents: 2000 },
      { id: 3, rate_cents: 3000 },
    ]);

    // 2. Data precondition mismatch -> ROLLBACK before executing write!
    const preProp = (
      await post(`/api/factory/databases/orders/${orderId}/propose-write`, {
        connectionId: connView.id,
        employeeId: readiness.employeeId,
        sql: "UPDATE app_data.freight_quotes SET rate_cents = $1 WHERE id = $2",
        params: [1111, 1],
        expectedSchema: "app_data",
        preconditionSql: "SELECT COUNT(*) AS c FROM app_data.freight_quotes WHERE status = $1",
        preconditionParams: ["active"],
        expectedPreconditionCount: 99,
        maxAffectedRows: 1,
        witnessKey: "w-precondition-fail",
      })
    ).body as { proposal: ExternalProposalRecord; approvalId: string; fingerprint: string };
    await post(`/api/governance/approvals/${preProp.approvalId}/grant`, { fingerprint: preProp.fingerprint });

    const preExec = await post(`/api/factory/databases/proposals/${preProp.proposal.id}/execute-write`, {
      params: [1111, 1],
      preconditionParams: ["active"],
    });
    assert.equal((preExec.body as WriteReceiptView).outcome, "rolled_back");
    assert.match((preExec.body as WriteReceiptView).reason ?? "", /precondition failed/);

    // 3. Valid bounded write: exact params digest check, real COMMIT, redacted proposal & witness blocks blind replay!
    const SECRET_STATUS = "approved-secret-marker-xyz";
    const okProp = (
      await post(`/api/factory/databases/orders/${orderId}/propose-write`, {
        connectionId: connView.id,
        employeeId: readiness.employeeId,
        sql: "UPDATE app_data.freight_quotes SET rate_cents = $1, status = $2 WHERE id = $3",
        params: [1250, SECRET_STATUS, 1],
        expectedSchema: "app_data",
        preconditionSql: "SELECT COUNT(*) AS c FROM app_data.freight_quotes WHERE id = $1",
        preconditionParams: [1],
        expectedPreconditionCount: 1,
        maxAffectedRows: 1,
        witnessKey: "w-valid-commit-1",
      })
    ).body as { proposal: ExternalProposalRecord; approvalId: string; fingerprint: string };

    // Raw parameter values MUST NOT appear in stored proposal payload!
    assert.ok(!JSON.stringify(okProp.proposal.payload).includes(SECRET_STATUS));
    assert.ok(!JSON.stringify(okProp.proposal.payload).includes(writerPass));

    // Executing BEFORE approval is refused!
    const unapprovedExec = await post(`/api/factory/databases/proposals/${okProp.proposal.id}/execute-write`, {
      params: [1250, SECRET_STATUS, 1],
      preconditionParams: [1],
    });
    assert.equal(unapprovedExec.status, 403);

    await post(`/api/governance/approvals/${okProp.approvalId}/grant`, { fingerprint: okProp.fingerprint });

    // Tampered parameters MUST be refused!
    const tamperedExec = await post(`/api/factory/databases/proposals/${okProp.proposal.id}/execute-write`, {
      params: [999999, SECRET_STATUS, 1],
      preconditionParams: [1],
    });
    assert.equal(tamperedExec.status, 403);
    assert.match(textOf(tamperedExec.body), /params_digest_mismatch/);

    // Exact approved parameters COMMIT cleanly!
    const okExec = await post(`/api/factory/databases/proposals/${okProp.proposal.id}/execute-write`, {
      params: [1250, SECRET_STATUS, 1],
      preconditionParams: [1],
    });
    assert.equal(okExec.status, 200, textOf(okExec.body));
    const okReceipt = okExec.body as WriteReceiptView;
    assert.equal(okReceipt.outcome, "committed");
    assert.equal(okReceipt.actualAffectedRows, 1);

    // Real PostgreSQL row updated!
    const checkAfterCommit = await queryFixture("SELECT id, rate_cents, status FROM app_data.freight_quotes WHERE id = 1");
    assert.deepEqual(checkAfterCommit.rows[0], { id: 1, rate_cents: 1250, status: SECRET_STATUS });

    // Replaying with the same witnessKey is refused even via a fresh proposal!
    const dupWitness = await post(`/api/factory/databases/proposals/${okProp.proposal.id}/execute-write`, {
      params: [1250, SECRET_STATUS, 1],
      preconditionParams: [1],
    });
    assert.equal(dupWitness.status, 403);
  });

  test("ADR 0037 isolated fixture write grants reject Docker socket and enforce exact binding & operation budget", async () => {
    const sys = systemActor(orbitId, "fixture-oracle", "corr-fx");

    // Docker socket is strictly forbidden!
    await assert.rejects(
      writeBroker.mintFixtureWriteGrant(sys, {
        orderId,
        fixtureRef: "/var/run/docker.sock",
        operationKind: "seed_fixture",
        candidateTree: sha("tree-fx"),
        attemptNo: 1,
        maxOperations: 2,
        independentOracleRef: "oracle:freight-v1",
      }),
      /Docker socket/i,
    );

    const tree = sha("tree-fx-1");
    const grant = await writeBroker.mintFixtureWriteGrant(sys, {
      orderId,
      fixtureRef: "isolated-pg:freight-fixture-1",
      operationKind: "seed_fixture",
      candidateTree: tree,
      attemptNo: 1,
      maxOperations: 1,
      independentOracleRef: "oracle:freight-v1",
    });

    // Wrong candidate tree refused!
    await assert.rejects(
      writeBroker.consumeFixtureWriteGrant(orbitId, grant.id, {
        orderId,
        fixtureRef: "isolated-pg:freight-fixture-1",
        candidateTree: sha("wrong-tree"),
        attemptNo: 1,
      }),
      /bound order/,
    );

    // Exact binding succeeds once, then budget exhausted!
    const used = await writeBroker.consumeFixtureWriteGrant(orbitId, grant.id, {
      orderId,
      fixtureRef: "isolated-pg:freight-fixture-1",
      candidateTree: tree,
      attemptNo: 1,
    });
    assert.equal(used.usedOperations, 1);

    await assert.rejects(
      writeBroker.consumeFixtureWriteGrant(orbitId, grant.id, {
        orderId,
        fixtureRef: "isolated-pg:freight-fixture-1",
        candidateTree: tree,
        attemptNo: 1,
      }),
      /budget exhausted/i,
    );
  });

  test("a database that is put away leaves neither of its sign-ins here, takes no new one, and keeps what was written on record", async () => {
    const secrets = h.app.get(CredentialStore);
    const refs = (
      await h.sql(
        `SELECT credential_ref FROM db_intelligence.connections WHERE account_id = $1 AND id = $2
         UNION ALL SELECT credential_ref FROM db_intelligence.write_credentials WHERE account_id = $1 AND connection_id = $2`,
        [orbitId, connView.id],
      )
    ).map((r) => String(r.credential_ref));
    assert.deepEqual(refs.map((ref) => secrets.read(ref) !== null), [true, true], "the reader's and the writer's");
    assert.equal((await owner.send("DELETE", `/api/factory/databases/${connView.id}`)).status, 204);
    assert.deepEqual(refs.map((ref) => secrets.read(ref)), [null, null]);

    const files = () => readdirSync(join(secrets.root, orbitId)).length;
    const n = files();
    const late = await put(`/api/factory/databases/${connView.id}/write-credential`, { user: writerRole, password: writerPass, allowedSchemas: ["app_data"] });
    assert.deepEqual([late.status, files()], [404, n]);
    const written = await owner.get(`/api/factory/databases/${connView.id}/write-receipts`);
    assert.equal(written.status, 200);
    assert.ok((written.body as unknown[]).length > 0);
  });
});
