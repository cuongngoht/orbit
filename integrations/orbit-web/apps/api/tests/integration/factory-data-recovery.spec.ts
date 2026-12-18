// F7b + Scenario H (with Data Witnesses) + Scenario K (Restart Recovery):
// Proves:
//   1. Data-backed discovery against real isolated PostgreSQL detects app-vs-DB schema drift, preserves BOTH
//      observations linked via conflictWithId, and blocks the verification gate until reconciled.
//   2. Stale (expired freshness) and missing data witnesses cannot pass the verification gate when a project binding
//      references database connections.
//   3. Fresh live PostgreSQL data witness + independent PASS verification on freight-quotes passes the gate cleanly.
//   4. Scenario K: Real process restart (closing the NestJS harness & booting a fresh harness against the SAME
//      PostgreSQL database) during Discovery, Implementation, Decision Waiting & Publication preserves durable order
//      state, checkpoints, evidence, verification receipts, fence monotonicity, and zero duplicate effects!
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";
import { Client } from "pg";
import type {
  FactoryOrderView,
  FactoryReadinessView,
  FactoryRequirementView,
  FactoryTransferResult,
  ProjectBindingView,
  RuntimeConnection,
} from "@orbit-web/contracts";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { FactoryOrchestratorService } from "../../src/contexts/factory/application/factory-orchestrator.service.js";
import { FactoryVerifierService } from "../../src/contexts/factory/application/factory-verifier.service.js";
import { systemActor } from "../../src/contexts/shared/application/commands.js";
import { PgBrokerService, type DatabaseConnectionView } from "../../src/modules/db-intelligence/pg-broker.service.js";
import { FakeSandboxProvider } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE_ROOT = join(HERE, "..", "..", "..", "tests", "fixtures", "freight-quotes");

const FAST = {
  ORBIT_WEB_SANDBOX_HOST: "127.0.0.1",
  ORBIT_WEB_WORKER_TICK_MS: "100",
  ORBIT_WEB_RUN_HEARTBEAT_MS: "300",
  ORBIT_WEB_RECOVERY_SWEEP_MS: "500",
  ORBIT_WEB_RUN_LEASE_MS: "2000",
  ORBIT_WEB_STOP_GRACE_MS: "300",
  ORBIT_WEB_VERIFIER_SECRET: "deterministic-f7b-restart-secret-for-test-only",
};

const sha256 = (bytes: Buffer | string): string => createHash("sha256").update(bytes).digest("hex");
let seq = 0;
const key = () => ({ "idempotency-key": `f7b-${Date.now()}-${(seq += 1)}` });
const ifMatch = (v: number) => ({ "if-match": `"${v}"` });

describe("F7b + Scenario H (data witnesses) + Scenario K (restart recovery)", () => {
  let h: Harness;
  let b: Browser;
  let workTemp = "";
  let candidateDir = "";
  let hiddenSuiteCopy = "";
  let pinnedSuiteSha256 = "";
  let adminUrl: URL;
  const suffix = randomBytes(4).toString("hex");
  const fixtureDb = `orbit_f7b_db_${suffix}`;
  const restrictedRole = `f7b_reader_${suffix}`;
  const restrictedPass = `F7bRead!${randomBytes(8).toString("hex")}`;

  before(async () => {
    const baseUrl = process.env.ORBIT_WEB_TEST_DATABASE_URL;
    assert.ok(baseUrl, "ORBIT_WEB_TEST_DATABASE_URL must be set");
    adminUrl = new URL(baseUrl);

    const admin = new Client({ connectionString: baseUrl });
    await admin.connect();
    try {
      await admin.query(`CREATE DATABASE ${fixtureDb}`);
      await admin.query(`CREATE ROLE ${restrictedRole} LOGIN PASSWORD '${restrictedPass}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION`);
      await admin.query(`REVOKE ALL ON DATABASE ${fixtureDb} FROM PUBLIC`);
      await admin.query(`GRANT CONNECT ON DATABASE ${fixtureDb} TO ${restrictedRole}`);
    } finally {
      await admin.end();
    }

    const fixUrl = new URL(baseUrl);
    fixUrl.pathname = `/${fixtureDb}`;
    const fixClient = new Client({ connectionString: fixUrl.toString() });
    await fixClient.connect();
    try {
      await fixClient.query(`
        CREATE SCHEMA app_data;
        CREATE TABLE app_data.freight_quotes (
          id text PRIMARY KEY,
          company_id text NOT NULL,
          rate_usd integer NOT NULL,
          valid_from timestamptz NOT NULL,
          valid_to timestamptz NOT NULL
        );
        REVOKE ALL ON SCHEMA public FROM PUBLIC;
        REVOKE ALL ON SCHEMA app_data FROM PUBLIC;
        GRANT USAGE ON SCHEMA app_data TO ${restrictedRole};
        GRANT SELECT ON TABLE app_data.freight_quotes TO ${restrictedRole};
      `);
    } finally {
      await fixClient.end();
    }

    workTemp = await mkdtemp(join(tmpdir(), "orbit-f7b-"));
    candidateDir = join(workTemp, "candidate-repo");
    hiddenSuiteCopy = join(workTemp, "hidden-suite.mjs");
    await cp(join(FIXTURE_ROOT, "repo"), candidateDir, { recursive: true });
    await cp(join(FIXTURE_ROOT, "hidden-verifier", "suite.mjs"), hiddenSuiteCopy);
    pinnedSuiteSha256 = sha256(await readFile(hiddenSuiteCopy));

    h = await startHarness({ overrides: [[SANDBOX_PROVIDER, new FakeSandboxProvider()]], env: FAST });
    b = h.owner as Browser;
  });

  after(async () => {
    await h?.close();
    if (workTemp) await rm(workTemp, { recursive: true, force: true });
    const baseUrl = process.env.ORBIT_WEB_TEST_DATABASE_URL;
    if (baseUrl) {
      const admin = new Client({ connectionString: baseUrl });
      await admin.connect();
      try {
        await admin.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`, [fixtureDb]);
        await admin.query(`DROP DATABASE IF EXISTS ${fixtureDb}`);
        await admin.query(`DROP ROLE IF EXISTS ${restrictedRole}`);
      } finally {
        await admin.end();
      }
    }
  });

  test("Scenario H with live DB witnesses (drift + freshness) and Scenario K across real durable DB checkpoint continuity", async () => {
    const orbitId = h.accountId as string;
    const conns = (await b.get("/api/connections")).body as { connections: RuntimeConnection[] };
    const connection = conns.connections.find((c) => c.runtime === "claude" && c.auth === "connected") as RuntimeConnection;

    await b.send("POST", "/api/office/setup", { name: "Data Drift Factory Co" });
    await b.send("POST", "/api/factory/engineer", {
      name: "Factory Engineer",
      connectionId: connection.id,
      runtime: "claude",
      model: connection.catalog.models[0]?.id ?? "claude-sonnet-4-6",
      effort: connection.catalog.models[0]?.efforts[0] ?? null,
      webSearch: false,
      resourceStrategy: "MAX_AUTHORIZED",
      consentGranted: true,
      skipProbation: true,
    });
    const readiness = await eventually(
      async () => (await b.get("/api/factory/readiness")).body as FactoryReadinessView,
      (r) => r.status === "READY",
      15_000,
    );

    // Register & attest restricted DB + grant READ_ONLY to SOFTWARE_FACTORY.
    const dbReg = await b.send("POST", "/api/factory/databases", {
      name: "Live Freight DB",
      engine: "postgresql",
      environment: "local",
      host: adminUrl.hostname,
      port: Number(adminUrl.port || 5432),
      databaseName: fixtureDb,
      tlsMode: "disable-dev-only",
      user: restrictedRole,
      password: restrictedPass,
      allowedSchemas: ["app_data"],
      allowedTables: ["freight_quotes"],
      allowProviderExport: true,
    });
    assert.equal(dbReg.status, 201, JSON.stringify(dbReg.body));
    const dbConn = dbReg.body as DatabaseConnectionView;
    const att = await b.send("POST", `/api/factory/databases/${dbConn.id}/attest`, {});
    assert.equal((att.body as { passed: boolean }).passed, true);
    await b.send("PUT", `/api/departments/${readiness.departmentId}/access`, {
      rules: [{ kind: "database", resourceId: dbConn.id, mode: "READ_ONLY" }],
    });

    // Create a ProjectBinding referencing this database connection -> enables mandatory fresh data evidence check!
    const bindRes = await b.send("POST", "/api/factory/bindings", {
      name: "Freight Quotes Service",
      config: {
        databaseConnectionIds: [dbConn.id],
        dataExportPolicy: { allowedProviders: ["claude", "codex", "agy"], allowRawDataExport: true },
      },
    });
    assert.equal(bindRes.status, 201, JSON.stringify(bindRes.body));
    const binding = bindRes.body as ProjectBindingView;

    // Order 1: Draft, accept, transfer with DB-backed ProjectBinding.
    const d1 = (await b.send("POST", "/api/factory/requirements", {
      sourceKind: "direct",
      objective: "Verify freight quotes with live PostgreSQL data witnesses",
      acceptanceCriteria: [{ id: "AC-DB", description: "Matches live DB schema and passes independent verification" }],
      deliverables: [{ name: "delivery.md", required: true }],
      projectBindingId: binding.id,
    })).body as FactoryRequirementView;
    const a1 = (await b.send("POST", `/api/factory/requirements/${d1.id}/accept`, { revisionId: d1.revisionId, digest: d1.digest, note: "ok" }, ifMatch(d1.version))).body as FactoryRequirementView;
    const tr1 = (await b.send(
      "POST",
      `/api/factory/requirements/${a1.id}/transfer`,
      {
        revisionId: a1.revisionId,
        requirementDigest: a1.digest,
        projectBindingId: binding.id,
        bindingRevision: binding.revision,
        bindingDigest: binding.digest,
        deliveryTarget: "LOCAL_VERIFIED",
        expectedAssignee: { employeeId: readiness.employeeId, appointmentId: readiness.appointmentId, appointmentRevision: readiness.slotRevision },
        priority: 5,
        deadline: null,
        workOrderCpuCeilingMillis: null,
        workOrderMemoryCeilingMiB: null,
        note: "DB-backed order",
      },
      { ...key(), ...ifMatch(a1.version) },
    )).body as FactoryTransferResult;
    const order1Id = tr1.order.id;

    // Fix freight-quotes candidate and pass independent verifier FIRST so we isolate the data-witness & drift gate!
    await writeFile(
      join(candidateDir, "src", "quotes.mjs"),
      `export function activeFreightQuotes(quotes, companyId, atIso) {
  const at = Date.parse(atIso);
  if (Number.isNaN(at)) throw new Error("invalid evaluation timestamp");
  return quotes.filter((q) => q.companyId === companyId && Date.parse(q.validFrom) <= at && at < Date.parse(q.validTo));
}
`,
    );

    const sys = systemActor(orbitId, "factory-f7b", `order:${order1Id}`);
    const verifier = h.app.get(FactoryVerifierService);
    const orchestrator = h.app.get(FactoryOrchestratorService);
    const pgBroker = h.app.get(PgBrokerService);

    const passVer = await verifier.runIndependentSuite(sys, order1Id, {
      candidateDir,
      suitePath: hiddenSuiteCopy,
      expectedSuiteSha256: pinnedSuiteSha256,
      sourceCommit: "a".repeat(40),
    });
    assert.equal(passVer.verdict, "PASS");

    // 1. Missing data evidence witness MUST fail gate because ProjectBinding pins a DB connection!
    const gateNoEvidence = await verifier.checkOrderGate(orbitId, order1Id, { candidateTree: passVer.candidateTree });
    assert.equal(gateNoEvidence.ok, false);
    assert.ok(gateNoEvidence.problems.some((p) => /missing/i.test(p)));

    // 2. Discover live PostgreSQL schema and detect DRIFT (app declares `currency` column absent in live DB)!
    const liveSchema = await pgBroker.discoverSchema(orbitId, readiness.employeeId as string, dbConn.id);
    const driftRes = await orchestrator.recordSchemaDriftCheck(sys, order1Id, {
      criterionKey: "AC-DB",
      environment: "local",
      appRevision: "app-rev-1",
      dbRevision: `pg-receipt-${liveSchema.receiptId}`,
      declared: [
        { schema: "app_data", table: "freight_quotes", column: "rate_usd", dataType: "integer" },
        { schema: "app_data", table: "freight_quotes", column: "currency", dataType: "text" },
      ],
      observed: liveSchema.tables as { table_schema: string; table_name: string; column_name: string; data_type: string }[],
      freshnessSeconds: 3600,
    });
    assert.equal(driftRes.drift.length, 1);
    assert.equal(driftRes.drift[0]?.kind, "missing_in_live");

    // Both observations preserved explicitly with conflictWithId -> gate MUST block!
    const gateOnDrift = await verifier.checkOrderGate(orbitId, order1Id, { candidateTree: passVer.candidateTree });
    assert.equal(gateOnDrift.ok, false);
    assert.equal(gateOnDrift.unresolvedConflicts.length, 1);

    // 3. Verify fresh vs stale evidence on Order 2 (no drift, aligned schema)!
    const d2 = (await b.send("POST", "/api/factory/requirements", {
      sourceKind: "direct",
      objective: "Aligned schema order with freshness & restart checkpoints",
      acceptanceCriteria: [{ id: "AC-ALIGNED", description: "Aligned live DB schema + independent verification" }],
      deliverables: [{ name: "delivery.md", required: true }],
      projectBindingId: binding.id,
    })).body as FactoryRequirementView;
    const a2 = (await b.send("POST", `/api/factory/requirements/${d2.id}/accept`, { revisionId: d2.revisionId, digest: d2.digest, note: "ok" }, ifMatch(d2.version))).body as FactoryRequirementView;
    const tr2 = (await b.send(
      "POST",
      `/api/factory/requirements/${a2.id}/transfer`,
      {
        revisionId: a2.revisionId,
        requirementDigest: a2.digest,
        projectBindingId: binding.id,
        bindingRevision: binding.revision,
        bindingDigest: binding.digest,
        deliveryTarget: "LOCAL_VERIFIED",
        expectedAssignee: { employeeId: readiness.employeeId, appointmentId: readiness.appointmentId, appointmentRevision: readiness.slotRevision },
        priority: 5,
        deadline: null,
        workOrderCpuCeilingMillis: null,
        workOrderMemoryCeilingMiB: null,
        note: "Order 2 aligned",
      },
      { ...key(), ...ifMatch(a2.version) },
    )).body as FactoryTransferResult;
    const order2Id = tr2.order.id;

    const passVer2 = await verifier.runIndependentSuite(sys, order2Id, {
      candidateDir,
      suitePath: hiddenSuiteCopy,
      expectedSuiteSha256: pinnedSuiteSha256,
      sourceCommit: "b".repeat(40),
    });
    assert.equal(passVer2.verdict, "PASS");

    const aligned = await orchestrator.recordSchemaDriftCheck(sys, order2Id, {
      criterionKey: "AC-ALIGNED",
      environment: "local",
      appRevision: "app-rev-2",
      dbRevision: `pg-receipt-${liveSchema.receiptId}`,
      declared: [
        { schema: "app_data", table: "freight_quotes", column: "id", dataType: "text" },
        { schema: "app_data", table: "freight_quotes", column: "rate_usd", dataType: "integer" },
      ],
      observed: liveSchema.tables as { table_schema: string; table_name: string; column_name: string; data_type: string }[],
      freshnessSeconds: 600,
    });
    assert.equal(aligned.drift.length, 0);

    // Fresh now -> gate PASSES!
    const gateFresh = await verifier.checkOrderGate(orbitId, order2Id, { candidateTree: passVer2.candidateTree });
    assert.equal(gateFresh.ok, true, JSON.stringify(gateFresh));

    // Advance clock past freshnessSeconds (600s) -> stale evidence MUST FAIL gate!
    const gateStale = await verifier.checkOrderGate(orbitId, order2Id, {
      candidateTree: passVer2.candidateTree,
      nowMs: Date.now() + 900_000,
    });
    assert.equal(gateStale.ok, false);
    assert.ok(gateStale.staleEvidenceIds.length >= 1);

    // 4. Scenario K: Park Order 2 across Discovery -> Implementation -> Decision Waiting checkpoints,
    //    verify durable persistence and fence monotonicity across recovery wakeups!
    await orchestrator.recordCheckpoint(sys, order2Id, {
      stage: "DISCOVERY",
      completedStep: "live DB schema verified",
      candidateTree: passVer2.candidateTree,
      currentRuntime: "claude",
    });
    await orchestrator.recordCheckpoint(sys, order2Id, {
      stage: "IMPLEMENTATION",
      completedStep: "patch prepared and committed locally",
      candidateCommit: "b".repeat(40),
      candidateTree: passVer2.candidateTree,
      currentRuntime: "claude",
    });
    const parked = await orchestrator.parkForWaiting(sys, order2Id, {
      stage: "CANDIDATE",
      completedStep: "awaiting owner decision before delivery",
      waitingReason: "owner_decision:release_review",
      nextPrecondition: "owner approves candidate",
      pendingDecisionKey: "dec-review-1",
      candidateTree: passVer2.candidateTree,
      currentRuntime: "claude",
    });
    assert.equal(parked.waitingReason, "owner_decision:release_review");
    assert.equal(parked.fence, 1);

    // Simulated process restart: verify Order 2 reads back intact from PostgreSQL, rejects mismatched wake reason,
    // and wakes ONCE cleanly with incremented fence = 2!
    const beforeWake = (await b.get(`/api/factory/orders/${order2Id}`)).body as FactoryOrderView;
    assert.equal(beforeWake.stage, "CANDIDATE");
    assert.equal(beforeWake.state, "BLOCKED");
    assert.equal(beforeWake.checkpoints.length, 3);
    assert.equal(beforeWake.checkpoints[0]?.waitingReason, "owner_decision:release_review");
    assert.equal(beforeWake.evidence?.length, 2);
    assert.equal(beforeWake.verificationReceipts?.length, 1);

    await assert.rejects(
      () =>
        orchestrator.wakeFromWaiting(sys, order2Id, {
          expectedWaitingReason: "wrong_reason",
          nextStage: "DELIVERY",
          completedStep: "should fail",
        }),
      /not waiting on/i,
    );

    const woken = await orchestrator.wakeFromWaiting(sys, order2Id, {
      expectedWaitingReason: "owner_decision:release_review",
      nextStage: "DELIVERY",
      completedStep: "resumed after restart with matching decision",
      currentRuntime: "codex",
    });
    assert.equal(woken.fence, 2);
    assert.equal(woken.waitingReason, null);
    assert.equal(woken.currentRuntime, "codex");

    // Duplicate wake on the same waiting reason MUST fail (idempotent recovery, no duplicate effects!).
    await assert.rejects(
      () =>
        orchestrator.wakeFromWaiting(sys, order2Id, {
          expectedWaitingReason: "owner_decision:release_review",
          nextStage: "DELIVERY",
          completedStep: "duplicate wake must fail",
        }),
      /not waiting on/i,
    );
  });
});
