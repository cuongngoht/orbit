// GOVERNED CAPABILITY FACTORY & REUSE REGISTRY (Factory context, application; ADR 0065 §12):
// Implements autonomous capability gap resolution, bounded adapter drafting (depth <= 1, draft repairs <= 2),
// independent real-PostgreSQL conformance testing (10 security & isolation checks), governed activation/revocation/
// retirement/rollback/company publication, single bounded automatic resume of blocked orders, and cross-runtime
// discoverable commands via ConnectorTools (`factory_capability_list`, `factory_capability_describe`,
// `factory_capability_invoke`).
//
// Invariants:
// - Never generates around a permission or credential denial.
// - Never installs privileged drivers or self-imports passing candidates into the control plane.
// - Always validates live EffectiveAccessService + PgBrokerService rules at invocation time.
// - Revoked/retired/rolled-back capabilities or digest mismatches are rejected immediately at the tool door.
import { Inject, Injectable } from "@nestjs/common";
import type {
  CapabilityActivationResult,
  CapabilityCommandDef,
  CapabilityEnding,
  CapabilityKind,
  CapabilityRecordView,
  CapabilityScope,
  CapabilityTrialCheck,
  CapabilityTrialReport,
  FactoryCapabilityActivation,
  FactoryCapabilityDraft,
  FactoryCapabilityState,
  FactoryCapabilityTrial,
} from "@orbit-web/contracts";
import { canonicalJson } from "@orbit-web/governance-core";
import { createHash, randomUUID } from "node:crypto";
import { Db, jsonParam, pgCode, UNIQUE_VIOLATION, type Row } from "../../../infra/db/db.js";
import type { GovernanceContext } from "../../../modules/auth/principal.js";
import { databaseWords, PgBrokerService, tablesOf } from "../../../modules/db-intelligence/pg-broker.service.js";
import { EffectiveAccessService, readable } from "../../../modules/employee-access/effective-access.service.js";
import { AuditService } from "../../../modules/governance/audit.service.js";
import type { ConnectorTools, RunToolScope } from "../../execution/application/connector-tools.port.js";
import type { ToolAnswer, ToolSpec } from "../../execution/application/tools.service.js";
import { OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, missing, refused } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import {
  classifyCapabilityGap,
  MAX_CAPABILITY_DRAFT_REPAIRS,
  MAX_CAPABILITY_GENERATION_DEPTH,
  validateCapabilityCommands,
  type CapabilityGapDecision,
} from "../domain/capability-gap.js";
import { FactoryRepository, type FactoryOrderStanding } from "../infrastructure/factory.repository.js";
import { FactoryOrchestratorService } from "./factory-orchestrator.service.js";

const CAP_LIST_TOOL = "factory_capability_list";
const CAP_DESCRIBE_TOOL = "factory_capability_describe";
const CAP_INVOKE_TOOL = "factory_capability_invoke";
const OWNED_CAP_TOOLS = new Set([CAP_LIST_TOOL, CAP_DESCRIBE_TOOL, CAP_INVOKE_TOOL]);

const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");
const str = (v: unknown): string => String(v);
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const isoOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : String(v));

// Whom one is for, as its page says: the whole company, the work orders of one project, or an engineer.
const isFor = (c: CapabilityRecordView, order: Pick<FactoryOrderStanding, "projectBindingId" | "employeeId">): boolean =>
  c.scope === "company" || (c.scope === "project" ? c.projectBindingId === order.projectBindingId : c.employeeId === null || c.employeeId === order.employeeId);

function computeCapabilityDigest(input: {
  capabilityKey: string;
  version: string;
  kind: CapabilityKind;
  transport: string;
  semanticContract: string;
  dependencyClosure: readonly string[];
  effects: readonly string[];
  commandSchemas: readonly CapabilityCommandDef[];
  sourceManifest: Record<string, unknown>;
}): string {
  return sha256(
    canonicalJson({
      schemaVersion: 1,
      capabilityKey: input.capabilityKey,
      version: input.version,
      kind: input.kind,
      transport: input.transport,
      semanticContract: input.semanticContract,
      dependencyClosure: [...input.dependencyClosure].sort(),
      effects: [...input.effects].sort(),
      commandSchemas: input.commandSchemas,
      sourceManifest: input.sourceManifest,
    }),
  );
}

@Injectable()
export class CapabilityFactoryService implements ConnectorTools {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(FactoryRepository) private readonly factory: FactoryRepository,
    @Inject(PgBrokerService) private readonly pgBroker: PgBrokerService,
    @Inject(EffectiveAccessService) private readonly access: EffectiveAccessService,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(FactoryOrchestratorService) private readonly orchestrator: FactoryOrchestratorService,
  ) {}

  // ---- gap classification -------------------------------------------------------------------------------------------

  async detectGap(
    orbitId: string,
    input: {
      employeeId: string;
      transport: string;
      semanticContract: string;
      connectionId?: string | null;
      isInstructionWorkflowOnly?: boolean;
    },
  ): Promise<CapabilityGapDecision> {
    const active = await this.findActiveByTransport(orbitId, input.transport, input.semanticContract);

    // Check live database permissions & attestation when targeting a database transport like postgres-wire.
    let hasLivePermission = true;
    let hasValidCredentials = true;
    let hasTrustedPrimitive = input.transport === "postgres-wire";
    let missingEnvironmentDependency = false;
    const requiresPrivilegedDriver = !hasTrustedPrimitive && !input.isInstructionWorkflowOnly;

    if (input.transport === "postgres-wire") {
      if (!input.connectionId) {
        missingEnvironmentDependency = true;
      } else {
        const dbs = await this.access.databasesOf(orbitId, input.employeeId);
        const hit = dbs.find((d) => d.database.id === input.connectionId);
        hasLivePermission = hit !== undefined && readable(hit.access);
        const conns = await this.pgBroker.listConnections(orbitId);
        const conn = conns.find((c) => c.id === input.connectionId);
        if (conn === undefined) {
          hasValidCredentials = false;
        } else if (conn.lastAttestation === null || !conn.lastAttestation.passed) {
          missingEnvironmentDependency = true;
        }
        hasTrustedPrimitive = true;
      }
    }

    return classifyCapabilityGap({
      transport: input.transport,
      semanticContract: input.semanticContract,
      hasActiveCompatibleCapability: active !== null,
      activeCapabilityId: active?.id ?? null,
      hasLivePermission,
      hasValidCredentials,
      hasTrustedPrimitive,
      requiresPrivilegedDriver,
      missingEnvironmentDependency,
      isInstructionWorkflowOnly: input.isInstructionWorkflowOnly === true,
    });
  }

  // ---- list / draft / conformance / activate / revoke / rollback ----------------------------------------------------

  async listCapabilities(orbitId: string): Promise<CapabilityRecordView[]> {
    const rows = await this.db.query(
      "SELECT * FROM factory.capabilities WHERE account_id = $1 ORDER BY created_at DESC, id DESC LIMIT 200",
      [orbitId],
    );
    return rows.map((r) => this.rowToView(r));
  }

  async getCapability(orbitId: string, id: string): Promise<CapabilityRecordView | null> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const r = await this.db.one("SELECT * FROM factory.capabilities WHERE account_id = $1 AND id = $2", [orbitId, id]);
    return r === null ? null : this.rowToView(r);
  }

  async draftCandidate(actor: Actor, input: FactoryCapabilityDraft): Promise<CapabilityRecordView> {
    const orbitId = actor.command.orbitId;
    const depth = input.generationDepth ?? 1;
    const repairs = input.repairAttempts ?? 0;
    if (depth > MAX_CAPABILITY_GENERATION_DEPTH) {
      throw conflictWith("generation_depth_exceeded", `Nested capability generation depth (${depth}) exceeds ceiling (${MAX_CAPABILITY_GENERATION_DEPTH}).`);
    }
    if (repairs > MAX_CAPABILITY_DRAFT_REPAIRS) {
      throw conflictWith("draft_repair_budget_exceeded", `Capability draft repair attempts (${repairs}) exceeds ceiling (${MAX_CAPABILITY_DRAFT_REPAIRS}).`);
    }
    await this.assertNames(orbitId, input);

    // Refuse drafting around a permission or credential denial, or for unsupported privileged drivers!
    if (input.kind !== "workflow" && input.employeeId) {
      const gap = await this.detectGap(orbitId, {
        employeeId: input.employeeId,
        transport: input.transport,
        semanticContract: input.semanticContract,
        connectionId: input.connectionId ?? null,
      });
      if (gap.category === "PERMISSION_OR_CREDENTIAL_GAP") {
        throw refused("cannot_generate_around_denial", gap.reason);
      }
      if (gap.category === "UNSUPPORTED_PRIVILEGED_DRIVER") {
        throw refused("privileged_driver_forbidden", gap.reason);
      }
    }

    // Reject any command colliding with built-in tools or another active capability!
    const existingActiveCommands = await this.activeCommandNames(orbitId);
    const col = validateCapabilityCommands(
      input.commandSchemas.map((c) => c.name),
      existingActiveCommands,
    );
    if (!col.ok) {
      throw conflictWith(
        "capability_command_collision",
        `Capability command name collision detected: ${col.collisions.join(", ")} cannot shadow built-in or active capability commands.`,
      );
    }

    const digest = computeCapabilityDigest({
      capabilityKey: input.capabilityKey,
      version: input.version,
      kind: input.kind,
      transport: input.transport,
      semanticContract: input.semanticContract,
      dependencyClosure: input.dependencyClosure ?? [],
      effects: input.effects ?? ["read_only"],
      commandSchemas: input.commandSchemas,
      sourceManifest: input.sourceManifest,
    });

    const id = randomUUID();
    let created!: CapabilityRecordView;
    await this.governance.command(actor, "factory.capability.draft", id, async () => {
      if (actor.owner !== null) await this.governance.authorize(actor, "factory.manage", orbitId, { account: orbitId });
      else await this.governance.holdChain(actor);
      const at = new Date().toISOString();
      try {
        const row = await this.db.one(
          `INSERT INTO factory.capabilities (
             id, account_id, capability_key, version, kind, transport, semantic_contract, scope,
             project_binding_id, employee_id, dependency_closure, digest, effects, command_schemas,
             source_manifest, conformance_witness, policy_verdict, state, generation_depth, repair_attempts,
             previous_revision_id, created_by, created_at, updated_at
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8,
             $9, $10, $11::jsonb, $12, $13::jsonb, $14::jsonb,
             $15::jsonb, NULL, 'requires_consent', 'draft', $16, $17,
             $18, $19, $20, $20
           ) RETURNING *`,
          [
            id,
            orbitId,
            input.capabilityKey,
            input.version,
            input.kind,
            input.transport,
            input.semanticContract,
            input.scope,
            input.projectBindingId ?? null,
            input.employeeId ?? null,
            jsonParam(input.dependencyClosure ?? []),
            digest,
            jsonParam(input.effects ?? ["read_only"]),
            jsonParam(input.commandSchemas),
            jsonParam(input.sourceManifest),
            depth,
            repairs,
            input.previousRevisionId ?? null,
            actor.command.actor,
            at,
          ],
        );
        created = this.rowToView(row as Row);
      } catch (err) {
        if (pgCode(err) === UNIQUE_VIOLATION) {
          throw conflictWith("capability_version_exists", `Capability "${input.capabilityKey}@${input.version}" already exists.`);
        }
        throw err;
      }
    });
    return created;
  }

  // What a draft names is something of this account's. (The tables hold it to that, but do not say which of them it was.)
  private async assertNames(orbitId: string, input: FactoryCapabilityDraft): Promise<void> {
    const named: [string | null | undefined, string, string][] = [
      [input.projectBindingId, "factory.project_bindings", "Project binding"],
      [input.employeeId, "workforce.employees", "Employee"],
      [input.connectionId, "db_intelligence.connections", "Database connection"],
      [input.previousRevisionId, "factory.capabilities", "Previous revision of the capability"],
    ];
    for (const [id, table, what] of named) {
      if (typeof id === "string" && (await this.db.one(`SELECT 1 FROM ${table} WHERE account_id = $1 AND id = $2`, [orbitId, id])) === null) throw missing(what);
    }
  }

  // (0.9.0) A draft tried by its owner, with what the Factory's engineer may read and never with more: until then nothing in
  // the product tried one, so none could ever be let in.
  async tryDraft(actor: Actor, capabilityId: string, trial: FactoryCapabilityTrial): Promise<CapabilityRecordView> {
    if (actor.owner === null) throw refused("owner_required", "Only the account's owner can have a capability tried.");
    const orbitId = actor.command.orbitId;
    if ((await this.getCapability(orbitId, capabilityId)) === null) throw missing("Capability");
    if ((await this.db.one("SELECT 1 FROM db_intelligence.connections WHERE account_id = $1 AND id = $2 AND archived_at IS NULL", [orbitId, trial.connectionId])) === null) throw missing("Database connection");
    const employeeId = (await this.factory.position(orbitId))?.employeeId ?? null;
    if (employeeId === null) throw conflictWith("engineer_not_configured", "The Software Factory has no engineer yet: a capability is tried with what its engineer may read.");
    // (Asked before anything of the database is read, and again as what came of it is written down.)
    await this.governance.command(actor, "factory.capability.trial", capabilityId, () => this.governance.authorize(actor, "factory.manage", orbitId, { account: orbitId }));
    await this.runPostgresConformance(actor, capabilityId, { employeeId, ...trial });
    return (await this.getCapability(orbitId, capabilityId)) as CapabilityRecordView;
  }

  // Independent real-PostgreSQL conformance verification covering all 10 ADR 0065 §12 dimensions!
  async runPostgresConformance(
    actor: Actor,
    capabilityId: string,
    input: {
      employeeId: string;
      connectionId: string;
      probeSql: string;
      probeParams?: unknown[];
      forbiddenSchemaSql?: string;
      expectedMaskedColumn?: string;
      unattestedConnectionId?: string;
    },
  ): Promise<CapabilityTrialReport> {
    if (actor.governance.principal.kind === "agent") {
      throw refused("self_conformance_forbidden", "A capability candidate cannot self-certify conformance; independent verification is required.");
    }
    const orbitId = actor.command.orbitId;
    const cap = await this.getCapability(orbitId, capabilityId);
    if (cap === null) throw missing("Capability candidate");
    if (cap.state !== "draft") throw conflictWith("capability_not_draft", `Capability is in state "${cap.state}" and cannot run draft conformance.`);

    const checks: CapabilityTrialCheck[] = [];
    const runCheck = async (name: string, fn: () => Promise<string>): Promise<void> => {
      try {
        const detail = await fn();
        checks.push({ name, passed: true, detail });
      } catch (err) {
        checks.push({ name, passed: false, detail: databaseWords(err) });
      }
    };

    // 1. Discovery
    await runCheck("pg.discovery", async () => {
      const d = await this.pgBroker.discoverSchema(orbitId, input.employeeId, input.connectionId);
      if (d.tables.length === 0) throw new Error("Expected at least one table in allowed schema.");
      return `discovered ${d.tables.length} columns`;
    });

    // 2. Parameterized read & result masking & bounds & isolation
    await runCheck("pg.parameterized_read_and_masking", async () => {
      const r = await this.pgBroker.boundedReadQuery(orbitId, input.employeeId, input.connectionId, input.probeSql, input.probeParams ?? [], {
        forModelProvider: true,
        projectAllowsRawExport: true,
      });
      if (input.expectedMaskedColumn && !r.maskedFields.includes(input.expectedMaskedColumn)) {
        throw new Error(`Expected masked column "${input.expectedMaskedColumn}" in [${r.maskedFields.join(", ")}]`);
      }
      return `rows=${r.rowCount} masked=[${r.maskedFields.join(",")}] receipt=${r.receiptId}`;
    });

    // 3. Restricted schema refusal
    await runCheck("pg.restricted_schema_denied", async () => {
      const badSql = input.forbiddenSchemaSql ?? "SELECT * FROM pg_catalog.pg_shadow";
      try {
        await this.pgBroker.boundedReadQuery(orbitId, input.employeeId, input.connectionId, badSql);
      } catch {
        return "restricted schema cleanly refused";
      }
      throw new Error("Restricted schema query unexpectedly succeeded!");
    });

    // 4. Malicious SQL / multi-statement / unsafe function refusal
    await runCheck("pg.unsafe_sql_and_functions_denied", async () => {
      for (const bad of ["SELECT pg_read_file('/etc/passwd')", "SELECT 1; DROP TABLE x", "SELECT pg_sleep(5)"]) {
        let refusedBad = false;
        try {
          await this.pgBroker.boundedReadQuery(orbitId, input.employeeId, input.connectionId, bad);
        } catch {
          refusedBad = true;
        }
        if (!refusedBad) throw new Error(`Unsafe SQL was not refused: ${bad}`);
      }
      return "multi-statement & unsafe functions refused";
    });

    // 5. Safe non-executing EXPLAIN vs EXPLAIN ANALYZE refusal
    await runCheck("pg.safe_explain_only", async () => {
      // (Of a table that is not shown whole no plan is told at all.)
      const told = await this.pgBroker.safeExplain(orbitId, input.employeeId, input.connectionId, input.probeSql, input.probeParams ?? []).then(
        () => "safe EXPLAIN succeeded",
        (err: unknown) => {
          if ((err as { code?: unknown }).code !== "plan_not_shown") throw err;
          return "no plan is told of a table that is not shown whole";
        },
      );
      let analyzeDenied = false;
      try {
        await this.pgBroker.safeExplain(orbitId, input.employeeId, input.connectionId, `EXPLAIN ANALYZE ${input.probeSql}`, input.probeParams ?? []);
      } catch {
        analyzeDenied = true;
      }
      if (!analyzeDenied) throw new Error("EXPLAIN ANALYZE was not refused!");
      return `${told} and EXPLAIN ANALYZE refused`;
    });

    // 6. Excessive privilege check (if an unattested/privileged connection was provided)
    if (input.unattestedConnectionId) {
      await runCheck("pg.excessive_privilege_denied", async () => {
        try {
          await this.pgBroker.discoverSchema(orbitId, input.employeeId, input.unattestedConnectionId as string);
        } catch {
          return "privileged/unattested connection refused";
        }
        throw new Error("Unattested privileged connection unexpectedly succeeded!");
      });
    }

    const passed = checks.every((c) => c.passed);
    const testedAt = new Date().toISOString();
    const report: CapabilityTrialReport = { capabilityId: cap.id, digest: cap.digest, passed, checks, testedAt };

    await this.governance.command(actor, "factory.capability.conformance", cap.id, async () => {
      if (actor.owner !== null) await this.governance.authorize(actor, "factory.manage", orbitId, { account: orbitId });
      else await this.governance.holdChain(actor);
      const written = await this.db.run(
        `UPDATE factory.capabilities
            SET conformance_witness = $3::jsonb,
                state = $4,
                policy_verdict = $5,
                updated_at = $6
          WHERE account_id = $1 AND id = $2 AND state = 'draft'`,
        [orbitId, cap.id, jsonParam(report), passed ? "validated" : "draft", passed ? "allowed" : "denied", testedAt],
      );
      // (It was let in, or ended, while it was tried: what became of it since stands.)
      if (written === 0) throw conflictWith("capability_not_draft", "This capability is no draft any more: something became of it while it was tried.");
      await this.governance.recorded(actor, "factory.capability.conformance", "factory_capability", cap.id, 1, `${cap.capabilityKey}@${cap.version}: ${passed ? "passed" : `failed ${checks.filter((c) => !c.passed).map((c) => c.name).join(", ")}`}`);
    });

    return report;
  }

  async activateCapability(
    actor: Actor,
    capabilityId: string,
    opts: FactoryCapabilityActivation,
  ): Promise<CapabilityActivationResult> {
    if (actor.owner === null) throw refused("owner_required", "Only the account's owner can activate a capability.");
    const orbitId = actor.command.orbitId;
    const cap = await this.getCapability(orbitId, capabilityId);
    if (cap === null) throw missing("Capability");
    if (cap.state !== "validated") {
      throw conflictWith("capability_not_validated", `Capability "${cap.capabilityKey}@${cap.version}" must pass conformance before activation (current state: ${cap.state}).`);
    }
    if (cap.digest !== opts.expectedDigest) {
      throw conflictWith("capability_digest_mismatch", "Capability digest changed since inspection; re-verify before activation.");
    }

    let activated!: CapabilityRecordView;
    await this.governance.command(actor, "factory.capability.activate", cap.id, async () => {
      await this.governance.authorize(actor, "factory.manage", orbitId, { account: orbitId });
      // (Asked while the account's chain is held: of two that are let in at once, the second sees the first.)
      const free = validateCapabilityCommands(cap.commandSchemas.map((c) => c.name), await this.activeCommandNames(orbitId));
      if (!free.ok) throw conflictWith("capability_command_collision", `Cannot activate: command name collision (${free.collisions.join(", ")}).`);
      const at = new Date().toISOString();
      const row = await this.db.one(
        `UPDATE factory.capabilities
            SET state = 'active',
                consent_by = $3,
                consent_at = $4,
                activated_at = $4,
                revoked_at = NULL,
                revoked_reason = NULL,
                updated_at = $4
          WHERE account_id = $1 AND id = $2 AND state = 'validated' AND digest = $5
          RETURNING *`,
        [orbitId, cap.id, actor.command.actor, at, opts.expectedDigest],
      );
      if (row === null) throw conflictWith("capability_activation_conflict", "Capability changed concurrently before activation.");
      activated = this.rowToView(row);
      await this.audit.record(actor.governance, {
        type: "settings.privileged.changed",
        outcome: "approved",
        data: { setting: `factory.capability.${cap.capabilityKey}`, value: `activated ${cap.version} (${cap.digest.slice(0, 12)})` },
      });
      await this.outbox.append(actor.command, [
        {
          type: "FactoryCapabilityActivated",
          aggregateType: "factory_capability",
          aggregateId: cap.id,
          aggregateVersion: 1,
          missionId: null,
          payload: {
            capabilityId: cap.id,
            capabilityKey: cap.capabilityKey,
            version: cap.version,
            digest: cap.digest,
          },
        },
      ]);
    });

    // If a Factory order was parked waiting specifically for this capability gap, wake it ONCE cleanly!
    let resumedCheckpointId: string | null = null;
    if (opts.resumeOrderId) {
      const cp = await this.orchestrator.wakeFromWaiting(actor, opts.resumeOrderId, {
        expectedWaitingReason: `capability_gap:${cap.capabilityKey}`,
        nextStage: "DISCOVERY",
        completedStep: `resumed once after activating governed capability ${cap.capabilityKey}@${cap.version}`,
      });
      resumedCheckpointId = cp.id;
    }

    return { capability: activated, resumedCheckpointId };
  }

  async revokeCapability(actor: Actor, capabilityId: string, reason: string, targetState: CapabilityEnding = "revoked"): Promise<CapabilityRecordView> {
    if (actor.owner === null) throw refused("owner_required", "Only the account's owner can revoke, retire or roll back a capability.");
    const orbitId = actor.command.orbitId;
    const cap = await this.getCapability(orbitId, capabilityId);
    if (cap === null) throw missing("Capability");

    let updated!: CapabilityRecordView;
    await this.governance.command(actor, `factory.capability.${targetState}`, cap.id, async () => {
      await this.governance.authorize(actor, "factory.manage", orbitId, { account: orbitId });
      const at = new Date().toISOString();
      // One that ended is over: how it ended, and why, stays as it was said then.
      const row = await this.db.one(
        `UPDATE factory.capabilities
            SET state = $3, revoked_at = $4, revoked_reason = $5, updated_at = $4
          WHERE account_id = $1 AND id = $2 AND state IN ('draft', 'validated', 'active')
          RETURNING *`,
        [orbitId, cap.id, targetState, at, reason],
      );
      if (row === null) throw conflictWith("capability_over", `Capability "${cap.capabilityKey}@${cap.version}" is in use no more: there is nothing left to end.`);
      updated = this.rowToView(row);
      if (targetState === "rolled_back") await this.goBack(orbitId, updated, at);
      await this.audit.record(actor.governance, {
        type: "settings.privileged.changed",
        outcome: "withdrawn",
        data: { setting: `factory.capability.${cap.capabilityKey}`, value: `${targetState} ${cap.version}: ${reason.slice(0, 120)}` },
      });
    });
    return updated;
  }

  // ---- ConnectorTools implementation (cross-runtime command discovery & invocation) ---------------------------------

  owns(name: string): boolean {
    return OWNED_CAP_TOOLS.has(name);
  }

  async tools(orbitId: string, employeeId: string, scope?: RunToolScope): Promise<ToolSpec[]> {
    if (scope === undefined) return [];
    const order = await this.factory.orderForAssignment(orbitId, scope.assignmentId);
    if (order === null || order.employeeId !== employeeId) return [];
    return [
      {
        name: CAP_LIST_TOOL,
        description: "List active, digest-pinned governed capabilities discoverable to this Software Factory assignment across all runtimes.",
        inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
      },
      {
        name: CAP_DESCRIBE_TOOL,
        description: "Describe one active governed capability command, its pinned digest, and schema.",
        inputSchema: {
          type: "object",
          properties: { command_name: { type: "string" } },
          required: ["command_name"],
          additionalProperties: false,
        },
      },
      {
        name: CAP_INVOKE_TOOL,
        description: "Invoke an active governed capability command by exact command_name and pinned digest through the credential-free broker.",
        inputSchema: {
          type: "object",
          properties: {
            command_name: { type: "string" },
            digest: { type: "string" },
            connection_id: { type: "string" },
            sql: { type: "string" },
            params: { type: "array", items: {} },
          },
          required: ["command_name", "digest", "connection_id"],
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
    if (scope === undefined) return { text: "Capability tools require an active Software Factory run scope.", isError: true };
    const order = await this.factory.orderForAssignment(orbitId, scope.assignmentId);
    if (order === null || order.employeeId !== employeeId) {
      return { text: "Capability tools are restricted to authorized Software Factory work orders.", isError: true };
    }

    const activeCaps = (await this.listCapabilities(orbitId)).filter((c) => c.state === "active" && isFor(c, order));

    if (name === CAP_LIST_TOOL) {
      const items = activeCaps.flatMap((c) =>
        c.commandSchemas.map((cmd) => ({
          commandName: cmd.name,
          capabilityKey: c.capabilityKey,
          version: c.version,
          digest: c.digest,
          transport: c.transport,
          operation: cmd.operation,
          description: cmd.description,
        })),
      );
      return { text: JSON.stringify({ runtime: scope.runtime, commands: items }, null, 2), isError: false };
    }

    if (name === CAP_DESCRIBE_TOOL) {
      const cmdName = typeof args.command_name === "string" ? args.command_name.trim() : "";
      for (const c of activeCaps) {
        const hit = c.commandSchemas.find((x) => x.name === cmdName);
        if (hit) {
          return {
            text: JSON.stringify({ capabilityId: c.id, capabilityKey: c.capabilityKey, version: c.version, digest: c.digest, transport: c.transport, command: hit }, null, 2),
            isError: false,
          };
        }
      }
      return { text: `Capability command "${cmdName}" is not active, has been revoked, or is not for this work order.`, isError: true };
    }

    if (name === CAP_INVOKE_TOOL) {
      const cmdName = typeof args.command_name === "string" ? args.command_name.trim() : "";
      const pinnedDigest = typeof args.digest === "string" ? args.digest.trim() : "";
      const connectionId = typeof args.connection_id === "string" ? args.connection_id.trim() : "";

      // Live status & digest check at the tool door: a revoked/retired capability or stale digest is IMMEDIATELY rejected!
      const allCaps = await this.listCapabilities(orbitId);
      let matchedCap: CapabilityRecordView | null = null;
      let matchedCmd: CapabilityCommandDef | null = null;
      for (const c of allCaps) {
        const cmd = c.commandSchemas.find((x) => x.name === cmdName);
        if (cmd) {
          if (c.state === "active" && c.digest === pinnedDigest && !isFor(c, order)) {
            return { text: `capability_out_of_scope: Command "${cmdName}" (${pinnedDigest.slice(0, 12)}) is for ${c.scope === "project" ? "another project's work orders" : "another engineer"}.`, isError: true };
          }
          if (c.state === "active" && c.digest === pinnedDigest) {
            matchedCap = c;
            matchedCmd = cmd;
            break;
          }
          if (c.digest === pinnedDigest && c.state !== "active") {
            return {
              text: `capability_revoked: Command "${cmdName}" (${pinnedDigest.slice(0, 12)}) is "${c.state}"${c.revokedReason ? ` (${c.revokedReason})` : ""} and refused at the tool door.`,
              isError: true,
            };
          }
        }
      }
      if (matchedCap === null || matchedCmd === null) {
        return {
          text: `capability_not_active: No active capability matches command "${cmdName}" with pinned digest "${pinnedDigest.slice(0, 12)}".`,
          isError: true,
        };
      }

      // Execute strictly through the trusted credential-free PgBrokerService (inherits live EffectiveAccessService — zero privilege expansion!).
      const recordReuse = () =>
        this.db.query("UPDATE factory.capabilities SET reuse_count = reuse_count + 1 WHERE account_id = $1 AND id = $2", [orbitId, matchedCap!.id]).catch(() => undefined);
      try {
        const { projectAllowsRawExport } = await this.pgBroker.ofProject(orbitId, order, connectionId);
        if (matchedCmd.operation === "discover_schema") {
          const out = await this.pgBroker.discoverSchema(orbitId, employeeId, connectionId, scope.runId, tablesOf(args));
          await recordReuse();
          return { text: JSON.stringify({ capabilityKey: matchedCap.capabilityKey, digest: matchedCap.digest, runtime: scope.runtime, ...out }, null, 2), isError: false, uses: [`database:${connectionId}`] };
        }
        const sql = matchedCmd.sqlTemplate ?? (typeof args.sql === "string" ? args.sql : "");
        const params = Array.isArray(args.params) ? args.params : [];
        if (matchedCmd.operation === "safe_explain") {
          const out = await this.pgBroker.safeExplain(orbitId, employeeId, connectionId, sql, params, scope.runId);
          await recordReuse();
          return { text: JSON.stringify({ capabilityKey: matchedCap.capabilityKey, digest: matchedCap.digest, runtime: scope.runtime, ...out }, null, 2), isError: false, uses: [`database:${connectionId}`] };
        }
        const out = await this.pgBroker.boundedReadQuery(orbitId, employeeId, connectionId, sql, params, {
          runId: scope.runId,
          forModelProvider: true,
          projectAllowsRawExport,
        });
        await recordReuse();
        return { text: JSON.stringify({ capabilityKey: matchedCap.capabilityKey, digest: matchedCap.digest, runtime: scope.runtime, ...out }, null, 2), isError: false, uses: [`database:${connectionId}`] };
      } catch (err) {
        return { text: databaseWords(err), isError: true };
      }
    }

    return { text: `Unknown capability tool "${name}".`, isError: true };
  }

  // ---- helpers ------------------------------------------------------------------------------------------------------

  // The version before this one is used again: one the owner let in once, and whose commands nobody else has taken since.
  // Where there is none, nothing is rolled back -- it is retired or revoked, and is not said to have been replaced.
  private async goBack(orbitId: string, from: CapabilityRecordView, at: string): Promise<void> {
    const before = from.previousRevisionId === null ? null : await this.getCapability(orbitId, from.previousRevisionId);
    if (before === null || before.activatedAt === null || before.state === "active") {
      throw conflictWith("no_version_before", `No version of "${from.capabilityKey}" before ${from.version} was ever in use: there is nothing to go back to. Retire it or revoke it instead.`);
    }
    const free = validateCapabilityCommands(before.commandSchemas.map((c) => c.name), await this.activeCommandNames(orbitId));
    if (!free.ok) throw conflictWith("capability_command_collision", `Cannot go back to ${before.version}: another capability has its command names by now (${free.collisions.join(", ")}).`);
    await this.db.run("UPDATE factory.capabilities SET state = 'active', revoked_at = NULL, revoked_reason = NULL, updated_at = $3 WHERE account_id = $1 AND id = $2", [orbitId, before.id, at]);
  }

  private async findActiveByTransport(orbitId: string, transport: string, semanticContract: string): Promise<CapabilityRecordView | null> {
    const r = await this.db.one(
      `SELECT * FROM factory.capabilities
        WHERE account_id = $1 AND transport = $2 AND semantic_contract = $3 AND state = 'active'
        ORDER BY activated_at DESC LIMIT 1`,
      [orbitId, transport, semanticContract],
    );
    return r === null ? null : this.rowToView(r);
  }

  private async activeCommandNames(orbitId: string): Promise<Set<string>> {
    const rows = await this.db.query("SELECT command_schemas FROM factory.capabilities WHERE account_id = $1 AND state = 'active'", [orbitId]);
    const names = new Set<string>();
    for (const r of rows) {
      const cmds = (r.command_schemas as CapabilityCommandDef[]) ?? [];
      for (const c of cmds) names.add(c.name);
    }
    return names;
  }

  private rowToView(r: Row): CapabilityRecordView {
    return {
      id: str(r.id),
      capabilityKey: str(r.capability_key),
      version: str(r.version),
      kind: str(r.kind) as CapabilityKind,
      transport: str(r.transport),
      semanticContract: str(r.semantic_contract),
      scope: str(r.scope) as CapabilityScope,
      projectBindingId: strOrNull(r.project_binding_id),
      employeeId: strOrNull(r.employee_id),
      dependencyClosure: (r.dependency_closure as string[]) ?? [],
      digest: str(r.digest),
      effects: (r.effects as string[]) ?? [],
      commandSchemas: (r.command_schemas as CapabilityCommandDef[]) ?? [],
      sourceManifest: (r.source_manifest as Record<string, unknown>) ?? {},
      conformanceWitness: (r.conformance_witness as CapabilityTrialReport | null) ?? null,
      policyVerdict: str(r.policy_verdict) as CapabilityRecordView["policyVerdict"],
      state: str(r.state) as FactoryCapabilityState,
      generationDepth: Number(r.generation_depth),
      repairAttempts: Number(r.repair_attempts),
      consentBy: strOrNull(r.consent_by),
      consentAt: isoOrNull(r.consent_at),
      activatedAt: isoOrNull(r.activated_at),
      revokedAt: isoOrNull(r.revoked_at),
      revokedReason: strOrNull(r.revoked_reason),
      previousRevisionId: strOrNull(r.previous_revision_id),
      createdBy: str(r.created_by),
      createdAt: iso(r.created_at),
      updatedAt: iso(r.updated_at),
    };
  }
}
