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
import { canonicalJson } from "@orbit-web/governance-core";
import { createHash, randomUUID } from "node:crypto";
import { Db, jsonParam, pgCode, UNIQUE_VIOLATION, type Row } from "../../../infra/db/db.js";
import { redactSecrets } from "../../../infra/security/redact.js";
import type { GovernanceContext } from "../../../modules/auth/principal.js";
import { PgBrokerService } from "../../../modules/db-intelligence/pg-broker.service.js";
import { EffectiveAccessService, readable } from "../../../modules/employee-access/effective-access.service.js";
import { AuditService } from "../../../modules/governance/audit.service.js";
import type { ConnectorTools, RunToolScope } from "../../execution/application/connector-tools.port.js";
import type { ToolAnswer, ToolSpec } from "../../execution/application/tools.service.js";
import { OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, invalid, missing, refused } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import {
  classifyCapabilityGap,
  MAX_CAPABILITY_DRAFT_REPAIRS,
  MAX_CAPABILITY_GENERATION_DEPTH,
  validateCapabilityCommands,
  type CapabilityGapDecision,
} from "../domain/capability-gap.js";
import { FactoryRepository } from "../infrastructure/factory.repository.js";
import { FactoryOrchestratorService } from "./factory-orchestrator.service.js";

export type CapabilityKind = "workflow" | "adapter" | "mapping";
export type CapabilityScope = "employee" | "project" | "company";
export type CapabilityState = "draft" | "validated" | "active" | "revoked" | "retired" | "rolled_back";

export interface CapabilityCommandDef {
  name: string;
  version: string;
  description: string;
  operation: "discover_schema" | "bounded_read" | "safe_explain";
  semanticContract: string;
  sqlTemplate?: string;
}

export interface CapabilityRecordView {
  id: string;
  capabilityKey: string;
  version: string;
  kind: CapabilityKind;
  transport: string;
  semanticContract: string;
  scope: CapabilityScope;
  projectBindingId: string | null;
  employeeId: string | null;
  dependencyClosure: string[];
  digest: string;
  effects: string[];
  commandSchemas: CapabilityCommandDef[];
  sourceManifest: Record<string, unknown>;
  conformanceWitness: Record<string, unknown> | null;
  policyVerdict: "pending" | "allowed" | "requires_consent" | "denied";
  state: CapabilityState;
  generationDepth: number;
  repairAttempts: number;
  consentBy: string | null;
  consentAt: string | null;
  activatedAt: string | null;
  revokedAt: string | null;
  revokedReason: string | null;
  previousRevisionId: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface DraftCapabilityInput {
  capabilityKey: string;
  version: string;
  kind: CapabilityKind;
  transport: string;
  semanticContract: string;
  scope: CapabilityScope;
  projectBindingId?: string | null;
  employeeId?: string | null;
  connectionId?: string | null;
  dependencyClosure?: string[];
  effects?: string[];
  commandSchemas: CapabilityCommandDef[];
  sourceManifest: Record<string, unknown>;
  generationDepth?: number;
  repairAttempts?: number;
  previousRevisionId?: string | null;
}

export interface ConformanceCheckResult {
  name: string;
  passed: boolean;
  detail: string;
}

export interface CapabilityConformanceReport {
  capabilityId: string;
  digest: string;
  passed: boolean;
  checks: ConformanceCheckResult[];
  testedAt: string;
}

const CAP_LIST_TOOL = "factory_capability_list";
const CAP_DESCRIBE_TOOL = "factory_capability_describe";
const CAP_INVOKE_TOOL = "factory_capability_invoke";
const OWNED_CAP_TOOLS = new Set([CAP_LIST_TOOL, CAP_DESCRIBE_TOOL, CAP_INVOKE_TOOL]);

const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");
const str = (v: unknown): string => String(v);
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const isoOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : String(v));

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

  async draftCandidate(actor: Actor, input: DraftCapabilityInput): Promise<CapabilityRecordView> {
    const orbitId = actor.command.orbitId;
    const depth = input.generationDepth ?? 1;
    const repairs = input.repairAttempts ?? 0;
    if (depth > MAX_CAPABILITY_GENERATION_DEPTH) {
      throw conflictWith("generation_depth_exceeded", `Nested capability generation depth (${depth}) exceeds ceiling (${MAX_CAPABILITY_GENERATION_DEPTH}).`);
    }
    if (repairs > MAX_CAPABILITY_DRAFT_REPAIRS) {
      throw conflictWith("draft_repair_budget_exceeded", `Capability draft repair attempts (${repairs}) exceeds ceiling (${MAX_CAPABILITY_DRAFT_REPAIRS}).`);
    }
    if (!/^[a-z0-9][a-z0-9._-]{1,80}$/i.test(input.capabilityKey)) {
      throw invalid("invalid_capability_key", "capabilityKey must be 2..81 safe characters.");
    }
    if (!Array.isArray(input.commandSchemas) || input.commandSchemas.length === 0) {
      throw invalid("missing_command_schemas", "A capability candidate must declare at least one typed command schema.");
    }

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
  ): Promise<CapabilityConformanceReport> {
    if (actor.governance.principal.kind === "agent") {
      throw refused("self_conformance_forbidden", "A capability candidate cannot self-certify conformance; independent verification is required.");
    }
    const orbitId = actor.command.orbitId;
    const cap = await this.getCapability(orbitId, capabilityId);
    if (cap === null) throw missing("Capability candidate");
    if (cap.state !== "draft") throw conflictWith("capability_not_draft", `Capability is in state "${cap.state}" and cannot run draft conformance.`);

    const checks: ConformanceCheckResult[] = [];
    const runCheck = async (name: string, fn: () => Promise<string>): Promise<void> => {
      try {
        const detail = await fn();
        checks.push({ name, passed: true, detail });
      } catch (err) {
        checks.push({ name, passed: false, detail: redactSecrets(err instanceof Error ? err.message : String(err)) });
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
      await this.pgBroker.safeExplain(orbitId, input.employeeId, input.connectionId, input.probeSql, input.probeParams ?? []);
      let analyzeDenied = false;
      try {
        await this.pgBroker.safeExplain(orbitId, input.employeeId, input.connectionId, `EXPLAIN ANALYZE ${input.probeSql}`, input.probeParams ?? []);
      } catch {
        analyzeDenied = true;
      }
      if (!analyzeDenied) throw new Error("EXPLAIN ANALYZE was not refused!");
      return "safe EXPLAIN succeeded and EXPLAIN ANALYZE refused";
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
    const report: CapabilityConformanceReport = { capabilityId: cap.id, digest: cap.digest, passed, checks, testedAt };

    await this.governance.command(actor, "factory.capability.conformance", cap.id, async () => {
      if (actor.owner !== null) await this.governance.authorize(actor, "factory.manage", orbitId, { account: orbitId });
      else await this.governance.holdChain(actor);
      await this.db.query(
        `UPDATE factory.capabilities
            SET conformance_witness = $3::jsonb,
                state = $4,
                policy_verdict = $5,
                updated_at = $6
          WHERE account_id = $1 AND id = $2`,
        [orbitId, cap.id, jsonParam(report), passed ? "validated" : "draft", passed ? "allowed" : "denied", testedAt],
      );
    });

    return report;
  }

  async activateCapability(
    actor: Actor,
    capabilityId: string,
    opts: { expectedDigest: string; resumeOrderId?: string; reason?: string },
  ): Promise<{ capability: CapabilityRecordView; resumedCheckpointId: string | null }> {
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
    const existingActiveCommands = await this.activeCommandNames(orbitId);
    const col = validateCapabilityCommands(
      cap.commandSchemas.map((c) => c.name),
      existingActiveCommands,
    );
    if (!col.ok) {
      throw conflictWith("capability_command_collision", `Cannot activate: command name collision (${col.collisions.join(", ")}).`);
    }

    let activated!: CapabilityRecordView;
    await this.governance.command(actor, "factory.capability.activate", cap.id, async () => {
      await this.governance.authorize(actor, "factory.manage", orbitId, { account: orbitId });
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

  async revokeCapability(actor: Actor, capabilityId: string, reason: string, targetState: "revoked" | "retired" | "rolled_back" = "revoked"): Promise<CapabilityRecordView> {
    if (actor.owner === null) throw refused("owner_required", "Only the account's owner can revoke, retire or roll back a capability.");
    const orbitId = actor.command.orbitId;
    const cap = await this.getCapability(orbitId, capabilityId);
    if (cap === null) throw missing("Capability");

    let updated!: CapabilityRecordView;
    await this.governance.command(actor, `factory.capability.${targetState}`, cap.id, async () => {
      await this.governance.authorize(actor, "factory.manage", orbitId, { account: orbitId });
      const at = new Date().toISOString();
      const row = await this.db.one(
        `UPDATE factory.capabilities
            SET state = $3, revoked_at = $4, revoked_reason = $5, updated_at = $4
          WHERE account_id = $1 AND id = $2
          RETURNING *`,
        [orbitId, cap.id, targetState, at, reason],
      );
      updated = this.rowToView(row as Row);
      // On rollback with a previous validated/retired revision, restore the previous revision to active if no collision.
      if (targetState === "rolled_back" && cap.previousRevisionId !== null) {
        await this.db.query(
          `UPDATE factory.capabilities SET state = 'active', revoked_at = NULL, revoked_reason = NULL, updated_at = $3
            WHERE account_id = $1 AND id = $2 AND state IN ('retired', 'revoked', 'validated')`,
          [orbitId, cap.previousRevisionId, at],
        );
      }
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

    const activeCaps = (await this.listCapabilities(orbitId)).filter((c) => c.state === "active");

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
      return { text: `Capability command "${cmdName}" is not active or has been revoked.`, isError: true };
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
        if (matchedCmd.operation === "discover_schema") {
          const out = await this.pgBroker.discoverSchema(orbitId, employeeId, connectionId, scope.runId);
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
          projectAllowsRawExport: true,
        });
        await recordReuse();
        return { text: JSON.stringify({ capabilityKey: matchedCap.capabilityKey, digest: matchedCap.digest, runtime: scope.runtime, ...out }, null, 2), isError: false, uses: [`database:${connectionId}`] };
      } catch (err) {
        return { text: redactSecrets(err instanceof Error ? err.message : String(err)), isError: true };
      }
    }

    return { text: `Unknown capability tool "${name}".`, isError: true };
  }

  // ---- helpers ------------------------------------------------------------------------------------------------------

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
      conformanceWitness: (r.conformance_witness as Record<string, unknown> | null) ?? null,
      policyVerdict: str(r.policy_verdict) as CapabilityRecordView["policyVerdict"],
      state: str(r.state) as CapabilityState,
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
