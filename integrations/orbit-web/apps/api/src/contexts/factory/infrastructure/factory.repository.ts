// SOFTWARE FACTORY REPOSITORY (Factory context, infrastructure; ADR 0065):
// Account-scoped reads and writes for factory.positions, project_bindings, requirements,
// requirement_revisions, transfer_decisions, and orders.
import { Inject, Injectable } from "@nestjs/common";
import type {
  AcceptanceCriterionSpec,
  Deliverable,
  DeliveryTarget,
  EvidenceClassification,
  FactoryCheckpointView,
  FactoryEffectView,
  FactoryEngineReceiptView,
  FactoryEvidenceRecordView,
  FactoryOrderView,
  FactoryRepairsView,
  FactoryRequirementRevisionView,
  FactoryRequirementView,
  FactoryStage,
  FactoryVerificationReceiptView,
  ProjectBindingConfig,
  ProjectBindingView,
  RequirementSourceKind,
  RequirementState,
  ResourceStrategy,
  VerificationVerdict,
} from "@orbit-web/contracts";
import { Db, jsonParam, pgCode, UNIQUE_VIOLATION, type Row } from "../../../infra/db/db.js";
import { conflictWith, stale } from "../../shared/domain.js";
import { buildFactoryDeliveryReview, type AcceptedDelivery } from "../domain/delivery-review.js";
import type { ReleaseFact } from "../domain/delivery-way.js";
import { MAY_STAND, type DispatchIntentRecord } from "../domain/external-effects.js";
import { overOf, standsAs, wasAccepted } from "../domain/order-end.js";
import type { ProposedPullRequest } from "../domain/pull-request-standing.js";
import { repairsOf } from "../domain/repairs.js";
import { followedDeliveries, requiredOf } from "./delivery-checks.repository.js";
import { GOES_ON, ORDERS_AND_WORK } from "./orders.sql.js";

const str = (v: unknown): string => String(v);
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const isoOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : String(v));

export interface FactoryPositionRecord {
  id: string;
  orbitId: string;
  departmentId: string;
  positionKind: "SOFTWARE_FACTORY_ENGINEER";
  employeeId: string | null;
  resourceStrategy: ResourceStrategy;
  consentGrantedAt: string | null;
  consentBy: string | null;
  suspendedAt: string | null;
  suspendedReason: string | null;
  // How often it was suspended so far, this time included.
  suspendedCount: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

const positionOf = (r: Row): FactoryPositionRecord => ({
  id: str(r.id),
  orbitId: str(r.account_id),
  departmentId: str(r.department_id),
  positionKind: "SOFTWARE_FACTORY_ENGINEER",
  employeeId: strOrNull(r.employee_id),
  resourceStrategy: str(r.resource_strategy) as ResourceStrategy,
  consentGrantedAt: isoOrNull(r.consent_granted_at),
  consentBy: strOrNull(r.consent_by),
  suspendedAt: isoOrNull(r.suspended_at),
  suspendedReason: strOrNull(r.suspended_reason),
  suspendedCount: Number(r.suspended_count),
  createdBy: str(r.created_by),
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
  version: Number(r.version),
});

const bindingOf = (r: Row): ProjectBindingView => ({
  id: str(r.id),
  name: str(r.name),
  revision: Number(r.revision),
  digest: str(r.digest),
  config: r.config as ProjectBindingConfig,
  archived: r.archived_at !== null,
  version: Number(r.version),
  createdBy: str(r.created_by),
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
});

const revisionOf = (r: Row): FactoryRequirementRevisionView => ({
  id: str(r.id),
  requirementId: str(r.requirement_id),
  revisionNo: Number(r.revision_no),
  formatRevision: Number(r.format_revision),
  digest: str(r.digest),
  state: str(r.state) as RequirementState,
  sourceKind: str(r.source_kind) as RequirementSourceKind,
  conversationId: strOrNull(r.conversation_id),
  proposalId: strOrNull(r.proposal_id),
  sourceMissionIds: (r.source_mission_ids as string[]) ?? [],
  sourceRecordIds: (r.source_record_ids as string[]) ?? [],
  handoffHashes: (r.handoff_hashes as string[]) ?? [],
  fileHashes: (r.file_hashes as string[]) ?? [],
  objective: str(r.objective),
  functionalRequirements: (r.functional_requirements as string[]) ?? [],
  nonFunctionalRequirements: (r.non_functional_requirements as string[]) ?? [],
  acceptanceCriteria: (r.acceptance_criteria as AcceptanceCriterionSpec[]) ?? [],
  constraints: (r.constraints as string[]) ?? [],
  exclusions: (r.exclusions as string[]) ?? [],
  risks: (r.risks as string[]) ?? [],
  deliverables: (r.deliverables as Deliverable[]) ?? [],
  projectBindingId: strOrNull(r.project_binding_id),
  acceptedBy: strOrNull(r.accepted_by),
  acceptedAt: isoOrNull(r.accepted_at),
  createdBy: str(r.created_by),
  createdAt: iso(r.created_at),
});

export interface InsertRequirementRevisionParams {
  id: string;
  orbitId: string;
  requirementId: string;
  revisionNo: number;
  formatRevision: number;
  digest: string;
  sourceKind: RequirementSourceKind;
  conversationId: string | null;
  proposalId: string | null;
  sourceMissionIds: string[];
  sourceRecordIds: string[];
  handoffHashes: string[];
  fileHashes: string[];
  objective: string;
  functionalRequirements: string[];
  nonFunctionalRequirements: string[];
  acceptanceCriteria: AcceptanceCriterionSpec[];
  constraints: string[];
  exclusions: string[];
  risks: string[];
  deliverables: Deliverable[];
  projectBindingId: string | null;
  createdBy: string;
  createdAt: string;
}

export interface InsertTransferDecisionParams {
  id: string;
  orbitId: string;
  requirementId: string;
  sourceRevisionId: string;
  requirementDigest: string;
  transferDigest: string;
  projectBindingId: string | null;
  bindingRevision: number | null;
  bindingDigest: string | null;
  deliveryTarget: DeliveryTarget;
  mandatoryChecks: readonly string[];
  excludedStages: readonly { stage: FactoryStage; reason: string }[];
  departmentId: string;
  employeeId: string;
  appointmentId: string;
  appointmentRevision: number;
  ownerActor: string;
  confirmedAt: string;
  note: string;
}

export interface InsertOrderParams {
  id: string;
  orbitId: string;
  requirementId: string;
  sourceRevisionId: string;
  transferDecisionId: string;
  missionId: string;
  rootAssignmentId: string;
  departmentId: string;
  employeeId: string;
  projectBindingId: string | null;
  bindingRevision: number | null;
  deliveryTarget: DeliveryTarget;
  requirementDigest: string;
  transferDigest: string;
  mandatoryChecks: readonly string[];
  excludedStages: readonly { stage: FactoryStage; reason: string }[];
  workOrderCpuCeilingMillis: number | null;
  workOrderMemoryCeilingMiB: number | null;
  createdBy: string;
  at: string;
}

export interface EngineConsentRecord {
  orbitId: string;
  artifactKind: "orbit_engine_subset";
  approvedDigest: string;
  engineVersion: string | null;
  approved: boolean;
  decidedBy: string;
  decidedAt: string;
  revokedAt: string | null;
  revokedBy: string | null;
  reason: string;
}

export interface InsertEngineReceiptParams {
  id: string;
  orbitId: string;
  orderId: string;
  runId: string;
  assignmentId: string;
  fence: number;
  commandId: string;
  commandVersion: string;
  engineDigest: string;
  runtime: string;
  argsDigest: string;
  exitCode: number | null;
  outcome: "ok" | "error" | "refused";
  outputDigest: string;
  outputBytes: number;
  truncated: boolean;
  at: string;
}

export interface InsertCheckpointParams {
  id: string;
  orbitId: string;
  orderId: string;
  assignmentId: string;
  fence: number;
  orderDigest: string;
  requirementDigest: string;
  stage: FactoryStage;
  completedStep: string;
  nextPrecondition: string | null;
  candidateRef: string | null;
  baseCommit: string | null;
  candidateCommit: string | null;
  candidateTree: string | null;
  inputPins: Record<string, string>;
  engineDigest: string | null;
  adapterDigests: Record<string, string>;
  receiptRefs: string[];
  consumedBudgets: Record<string, number>;
  currentRuntime: string | null;
  waitingReason: string | null;
  pendingDecisionKey: string | null;
  externalOpRef: string | null;
  repairCount: number;
  at: string;
}

export interface InsertEvidenceParams {
  id: string;
  orbitId: string;
  orderId: string;
  criterionKey: string | null;
  classification: EvidenceClassification;
  sourceKind: string;
  environment: string;
  revision: string;
  observedAt: string;
  freshnessSeconds: number;
  redactedRef: string;
  summary: string;
  conflictWithId: string | null;
  recordedBy: string;
  at: string;
}

export interface InsertVerificationReceiptParams {
  id: string;
  orbitId: string;
  orderId: string;
  criterionKey: string;
  requirementDigest: string;
  transferDigest: string;
  sourceCommit: string;
  candidateTree: string;
  suiteKey: string;
  suiteVersion: string;
  fixtureRevision: string;
  environment: string;
  runtime: string;
  runnerKey: string;
  expectedTests: string[];
  executedTests: string[];
  passedCount: number;
  failedCount: number;
  skippedCount: number;
  verdict: VerificationVerdict;
  invalidationReason: string | null;
  artifactHash: string;
  verifierSignature: string;
  verifiedAt: string;
}

// A work order as whoever acts for it asks of it: whose it is, what it is to deliver, and whether its work goes on.
export interface FactoryOrderStanding {
  readonly id: string;
  readonly missionId: string;
  readonly rootAssignmentId: string;
  readonly employeeId: string;
  readonly departmentId: string;
  readonly stage: FactoryStage;
  readonly state: string;
  readonly missionState: string;
  readonly assignmentState: string;
  // Why nothing more is begun for it (null: its work goes on, or was accepted). Work that is being cancelled is over from the
  // moment its owner said so, not only once its attempt has stopped.
  readonly over: string | null;
  readonly deliveryTarget: DeliveryTarget;
  readonly projectBindingId: string | null;
  readonly transferDigest: string;
}

@Injectable()
export class FactoryRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // ---- positions ---------------------------------------------------------------------------------------------------

  async position(orbitId: string, lock = false): Promise<FactoryPositionRecord | null> {
    const row = await this.db.one(
      `SELECT * FROM factory.positions WHERE account_id = $1 AND position_kind = 'SOFTWARE_FACTORY_ENGINEER'${lock ? " FOR UPDATE" : ""}`,
      [orbitId],
    );
    return row === null ? null : positionOf(row);
  }

  async attachEngineer(
    orbitId: string,
    positionId: string,
    employeeId: string,
    resourceStrategy: ResourceStrategy,
    consentBy: string,
    at: string,
    expectedVersion: number,
  ): Promise<number> {
    const row = await this.db.one(
      `UPDATE factory.positions
          SET employee_id = $3,
              resource_strategy = $4,
              consent_granted_at = $5,
              consent_by = $6,
              suspended_at = NULL,
              suspended_reason = NULL,
              updated_at = $5,
              version = version + 1
        WHERE account_id = $1 AND id = $2 AND version = $7
        RETURNING version`,
      [orbitId, positionId, employeeId, resourceStrategy, at, consentBy, expectedVersion],
    );
    if (row === null) throw stale("The Software Factory position changed since it was read.");
    return Number(row.version);
  }

  async setResourceStrategy(orbitId: string, positionId: string, resourceStrategy: ResourceStrategy, at: string, expectedVersion: number): Promise<number> {
    const row = await this.db.one(
      `UPDATE factory.positions
          SET resource_strategy = $3, updated_at = $4, version = version + 1
        WHERE account_id = $1 AND id = $2 AND version = $5
        RETURNING version`,
      [orbitId, positionId, resourceStrategy, at, expectedVersion],
    );
    if (row === null) throw stale("The Software Factory position changed since it was read.");
    return Number(row.version);
  }

  async setSuspended(orbitId: string, positionId: string, suspendedAt: string | null, reason: string | null, at: string, expectedVersion: number): Promise<number> {
    const row = await this.db.one(
      `UPDATE factory.positions
          SET suspended_at = $3, suspended_reason = $4, updated_at = $5, version = version + 1,
              suspended_count = suspended_count + CASE WHEN suspended_at IS NULL AND $3::timestamptz IS NOT NULL THEN 1 ELSE 0 END
        WHERE account_id = $1 AND id = $2 AND version = $6
        RETURNING version`,
      [orbitId, positionId, suspendedAt, reason, at, expectedVersion],
    );
    if (row === null) throw stale("The Software Factory position changed since it was read.");
    return Number(row.version);
  }

  async detachEngineer(orbitId: string, positionId: string, at: string, expectedVersion: number): Promise<number> {
    const row = await this.db.one(
      `UPDATE factory.positions
          SET employee_id = NULL,
              consent_granted_at = NULL,
              consent_by = NULL,
              suspended_at = NULL,
              suspended_reason = NULL,
              updated_at = $3,
              version = version + 1
        WHERE account_id = $1 AND id = $2 AND version = $4
        RETURNING version`,
      [orbitId, positionId, at, expectedVersion],
    );
    if (row === null) throw stale("The Software Factory position changed since it was read.");
    return Number(row.version);
  }

  // Those whose work goes on: it was neither accepted nor called off, and did not fail (domain/order-end.ts).
  async countOpenOrders(orbitId: string): Promise<number> {
    const row = await this.db.one(`SELECT count(*)::int AS n FROM ${ORDERS_AND_WORK} WHERE o.account_id = $1 AND ${GOES_ON}`, [orbitId]);
    return Number(row?.n ?? 0);
  }

  // ---- project bindings --------------------------------------------------------------------------------------------

  async listBindings(orbitId: string): Promise<ProjectBindingView[]> {
    const rows = await this.db.query("SELECT * FROM factory.project_bindings WHERE account_id = $1 AND archived_at IS NULL ORDER BY lower(name), id", [orbitId]);
    return rows.map(bindingOf);
  }

  async getBinding(orbitId: string, id: string, lock = false): Promise<ProjectBindingView | null> {
    const row = await this.db.one(`SELECT * FROM factory.project_bindings WHERE account_id = $1 AND id = $2${lock ? " FOR UPDATE" : ""}`, [orbitId, id]);
    return row === null ? null : bindingOf(row);
  }

  // A binding as it is at one of its revisions is kept beside it: what was decided under it stays readable.
  private async keepRevision(orbitId: string, b: ProjectBindingView, by: string, at: string): Promise<ProjectBindingView> {
    await this.db.run(
      `INSERT INTO factory.project_binding_revisions (account_id, binding_id, revision, name, digest, config, created_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)`,
      [orbitId, b.id, b.revision, b.name, b.digest, jsonParam(b.config), by, at],
    );
    return b;
  }

  // The last revision of a project's rules under which no pull request went without a person's approval (null: each let them).
  async lastThatAsked(orbitId: string, bindingId: string): Promise<number | null> {
    const row = await this.db.one("SELECT max(revision) AS n FROM factory.project_binding_revisions WHERE account_id = $1 AND binding_id = $2 AND config -> 'automaticPullRequests' IS DISTINCT FROM 'true'::jsonb", [orbitId, bindingId]);
    return row === null || row.n === null ? null : Number(row.n);
  }

  async insertBinding(orbitId: string, id: string, name: string, digest: string, config: ProjectBindingConfig, by: string, at: string): Promise<ProjectBindingView> {
    try {
      const row = await this.db.one(
        `INSERT INTO factory.project_bindings (id, account_id, name, revision, digest, config, created_by, created_at, updated_at)
         VALUES ($1, $2, $3, 1, $4, $5::jsonb, $6, $7, $7) RETURNING *`,
        [id, orbitId, name, digest, jsonParam(config), by, at],
      );
      return await this.keepRevision(orbitId, bindingOf(row as Row), by, at);
    } catch (err) {
      if (pgCode(err) === UNIQUE_VIOLATION) throw conflictWith("project_binding_name_taken", `A project binding named "${name}" already exists.`);
      throw err;
    }
  }

  async updateBinding(orbitId: string, id: string, name: string, digest: string, config: ProjectBindingConfig, by: string, at: string, expectedVersion: number): Promise<ProjectBindingView> {
    try {
      const row = await this.db.one(
        `UPDATE factory.project_bindings
            SET name = $3, revision = revision + 1, digest = $4, config = $5::jsonb, updated_at = $6, version = version + 1
          WHERE account_id = $1 AND id = $2 AND version = $7 AND archived_at IS NULL
          RETURNING *`,
        [orbitId, id, name, digest, jsonParam(config), at, expectedVersion],
      );
      if (row === null) throw stale("This project binding changed since it was read.");
      return await this.keepRevision(orbitId, bindingOf(row), by, at);
    } catch (err) {
      if (pgCode(err) === UNIQUE_VIOLATION) throw conflictWith("project_binding_name_taken", `A project binding named "${name}" already exists.`);
      throw err;
    }
  }

  // ---- requirements & immutable revisions --------------------------------------------------------------------------

  async insertRequirement(orbitId: string, id: string, revision: InsertRequirementRevisionParams): Promise<FactoryRequirementView> {
    await this.db.query(
      `INSERT INTO factory.requirements (id, account_id, state, current_revision_id, current_revision_no, created_by, created_at, updated_at, version)
       VALUES ($1, $2, 'draft', $3, $4, $5, $6, $6, 1)`,
      [id, orbitId, revision.id, revision.revisionNo, revision.createdBy, revision.createdAt],
    );
    await this.insertRevision(revision);
    return (await this.getRequirement(orbitId, id)) as FactoryRequirementView;
  }

  async insertRevision(r: InsertRequirementRevisionParams): Promise<FactoryRequirementRevisionView> {
    const row = await this.db.one(
      `INSERT INTO factory.requirement_revisions (
         id, account_id, requirement_id, revision_no, format_revision, digest, state, source_kind,
         conversation_id, proposal_id, source_mission_ids, source_record_ids, handoff_hashes, file_hashes,
         objective, functional_requirements, non_functional_requirements, acceptance_criteria,
         constraints, exclusions, risks, deliverables, project_binding_id, created_by, created_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6, 'draft', $7,
         $8, $9, $10::jsonb, $11::jsonb, $12::jsonb, $13::jsonb,
         $14, $15::jsonb, $16::jsonb, $17::jsonb,
         $18::jsonb, $19::jsonb, $20::jsonb, $21::jsonb, $22, $23, $24
       ) RETURNING *`,
      [
        r.id,
        r.orbitId,
        r.requirementId,
        r.revisionNo,
        r.formatRevision,
        r.digest,
        r.sourceKind,
        r.conversationId,
        r.proposalId,
        jsonParam(r.sourceMissionIds),
        jsonParam(r.sourceRecordIds),
        jsonParam(r.handoffHashes),
        jsonParam(r.fileHashes),
        r.objective,
        jsonParam(r.functionalRequirements),
        jsonParam(r.nonFunctionalRequirements),
        jsonParam(r.acceptanceCriteria),
        jsonParam(r.constraints),
        jsonParam(r.exclusions),
        jsonParam(r.risks),
        jsonParam(r.deliverables),
        r.projectBindingId,
        r.createdBy,
        r.createdAt,
      ],
    );
    return revisionOf(row as Row);
  }

  async supersedeRevisions(orbitId: string, requirementId: string): Promise<void> {
    await this.db.query(
      "UPDATE factory.requirement_revisions SET state = 'superseded' WHERE account_id = $1 AND requirement_id = $2 AND state IN ('draft', 'accepted')",
      [orbitId, requirementId],
    );
  }

  async advanceRequirementRevision(orbitId: string, requirementId: string, revisionId: string, revisionNo: number, at: string, expectedVersion: number): Promise<number> {
    const row = await this.db.one(
      `UPDATE factory.requirements
          SET state = 'draft', current_revision_id = $3, current_revision_no = $4, updated_at = $5, version = version + 1
        WHERE account_id = $1 AND id = $2 AND version = $6
        RETURNING version`,
      [orbitId, requirementId, revisionId, revisionNo, at, expectedVersion],
    );
    if (row === null) throw stale("This requirement changed since it was read.");
    return Number(row.version);
  }

  async acceptRequirementRevision(orbitId: string, requirementId: string, revisionId: string, by: string, note: string, at: string, expectedVersion: number): Promise<number> {
    const rev = await this.db.one(
      `UPDATE factory.requirement_revisions
          SET state = 'accepted', accepted_by = $4, accepted_at = $5, accepted_note = $6
        WHERE account_id = $1 AND requirement_id = $2 AND id = $3 AND state = 'draft'
        RETURNING id`,
      [orbitId, requirementId, revisionId, by, at, note],
    );
    if (rev === null) throw conflictWith("requirement_not_draft", "This requirement revision is not in draft state.");
    const row = await this.db.one(
      `UPDATE factory.requirements
          SET state = 'accepted', updated_at = $3, version = version + 1
        WHERE account_id = $1 AND id = $2 AND version = $4
        RETURNING version`,
      [orbitId, requirementId, at, expectedVersion],
    );
    if (row === null) throw stale("This requirement changed since it was read.");
    return Number(row.version);
  }

  async getRequirement(orbitId: string, id: string, lock = false): Promise<FactoryRequirementView | null> {
    const req = await this.db.one(`SELECT * FROM factory.requirements WHERE account_id = $1 AND id = $2${lock ? " FOR UPDATE" : ""}`, [orbitId, id]);
    if (req === null || req.current_revision_id === null) return null;
    const rev = await this.db.one("SELECT * FROM factory.requirement_revisions WHERE account_id = $1 AND id = $2", [orbitId, str(req.current_revision_id)]);
    if (rev === null) return null;
    const current = revisionOf(rev);
    return {
      id: str(req.id),
      state: str(req.state) as RequirementState,
      version: Number(req.version),
      revisionId: current.id,
      revisionNo: current.revisionNo,
      digest: current.digest,
      current,
      createdAt: iso(req.created_at),
      updatedAt: iso(req.updated_at),
    };
  }

  async lockRevision(orbitId: string, requirementId: string, revisionId: string): Promise<FactoryRequirementRevisionView | null> {
    const row = await this.db.one(
      "SELECT * FROM factory.requirement_revisions WHERE account_id = $1 AND requirement_id = $2 AND id = $3 FOR UPDATE",
      [orbitId, requirementId, revisionId],
    );
    return row === null ? null : revisionOf(row);
  }

  async listRequirements(orbitId: string): Promise<FactoryRequirementView[]> {
    const rows = await this.db.query("SELECT id FROM factory.requirements WHERE account_id = $1 ORDER BY updated_at DESC, id DESC LIMIT 100", [orbitId]);
    const out: FactoryRequirementView[] = [];
    for (const r of rows) {
      const v = await this.getRequirement(orbitId, str(r.id));
      if (v !== null) out.push(v);
    }
    return out;
  }

  // ---- transfer decisions & orders ---------------------------------------------------------------------------------

  async orderForRevision(orbitId: string, revisionId: string): Promise<string | null> {
    const row = await this.db.one("SELECT id FROM factory.orders WHERE account_id = $1 AND source_revision_id = $2", [orbitId, revisionId]);
    return row === null ? null : str(row.id);
  }

  async orderForMission(orbitId: string, missionId: string): Promise<string | null> {
    const row = await this.db.one("SELECT id FROM factory.orders WHERE account_id = $1 AND mission_id = $2", [orbitId, missionId]);
    return row === null ? null : str(row.id);
  }

  // The work order an assignment is the root of (null: it is no Factory order's), or one by its id.
  orderForAssignment(orbitId: string, assignmentId: string): Promise<FactoryOrderStanding | null> {
    return this.orderStanding("o.root_assignment_id", orbitId, assignmentId);
  }

  orderById(orbitId: string, orderId: string): Promise<FactoryOrderStanding | null> {
    return this.orderStanding("o.id", orbitId, orderId);
  }

  // Of these assignments, those that are work orders of the Factory's.
  async ordersOf(orbitId: string, assignmentIds: readonly string[]): Promise<{ orderId: string; assignmentId: string }[]> {
    if (assignmentIds.length === 0) return [];
    const rows = await this.db.query("SELECT id, root_assignment_id FROM factory.orders WHERE account_id = $1 AND root_assignment_id = ANY($2::uuid[]) ORDER BY id", [orbitId, assignmentIds]);
    return rows.map((r) => ({ orderId: str(r.id), assignmentId: str(r.root_assignment_id) }));
  }

  private async orderStanding(by: "o.id" | "o.root_assignment_id", orbitId: string, id: string): Promise<FactoryOrderStanding | null> {
    const row = await this.db.one(
      `SELECT o.id, o.mission_id, o.root_assignment_id, o.employee_id, o.department_id, o.stage, o.state, o.delivery_target, o.project_binding_id, o.transfer_digest, m.state AS mission_state, a.state AS assignment_state
         FROM factory.orders o
         JOIN workforce.missions m ON m.account_id = o.account_id AND m.id = o.mission_id
         JOIN workforce.assignments a ON a.account_id = o.account_id AND a.id = o.root_assignment_id
        WHERE o.account_id = $1 AND ${by} = $2`,
      [orbitId, id],
    );
    if (row === null) return null;
    const [missionState, assignmentState] = [str(row.mission_state), str(row.assignment_state)];
    const state = standsAs({ state: str(row.state), missionState, assignmentState });
    return {
      id: str(row.id),
      missionId: str(row.mission_id),
      rootAssignmentId: str(row.root_assignment_id),
      employeeId: str(row.employee_id),
      departmentId: str(row.department_id),
      stage: str(row.stage) as FactoryStage,
      state,
      missionState,
      assignmentState,
      over: overOf(state, missionState, assignmentState),
      deliveryTarget: str(row.delivery_target) as DeliveryTarget,
      projectBindingId: strOrNull(row.project_binding_id),
      transferDigest: str(row.transfer_digest),
    };
  }

  // ---- engine subset consent & bounded receipts --------------------------------------------------------------------

  async getEngineConsent(orbitId: string): Promise<EngineConsentRecord | null> {
    const row = await this.db.one(
      "SELECT * FROM factory.engine_consents WHERE account_id = $1 AND artifact_kind = 'orbit_engine_subset'",
      [orbitId],
    );
    if (row === null) return null;
    return {
      orbitId: str(row.account_id),
      artifactKind: "orbit_engine_subset",
      approvedDigest: str(row.approved_digest),
      engineVersion: strOrNull(row.engine_version),
      approved: Boolean(row.approved),
      decidedBy: str(row.decided_by),
      decidedAt: iso(row.decided_at),
      revokedAt: isoOrNull(row.revoked_at),
      revokedBy: strOrNull(row.revoked_by),
      reason: str(row.reason),
    };
  }

  async upsertEngineConsent(params: {
    orbitId: string;
    digest: string;
    engineVersion: string | null;
    approved: boolean;
    decidedBy: string;
    at: string;
    reason: string;
  }): Promise<EngineConsentRecord> {
    const revokedAt = params.approved ? null : params.at;
    const revokedBy = params.approved ? null : params.decidedBy;
    const row = await this.db.one(
      `INSERT INTO factory.engine_consents (
         account_id, artifact_kind, approved_digest, engine_version, approved, decided_by, decided_at, revoked_at, revoked_by, reason
       ) VALUES ($1, 'orbit_engine_subset', $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (account_id, artifact_kind) DO UPDATE SET
         approved_digest = EXCLUDED.approved_digest,
         engine_version = EXCLUDED.engine_version,
         approved = EXCLUDED.approved,
         decided_by = EXCLUDED.decided_by,
         decided_at = EXCLUDED.decided_at,
         revoked_at = EXCLUDED.revoked_at,
         revoked_by = EXCLUDED.revoked_by,
         reason = EXCLUDED.reason
       RETURNING *`,
      [params.orbitId, params.digest, params.engineVersion, params.approved, params.decidedBy, params.at, revokedAt, revokedBy, params.reason],
    );
    return {
      orbitId: str(row?.account_id),
      artifactKind: "orbit_engine_subset",
      approvedDigest: str(row?.approved_digest),
      engineVersion: strOrNull(row?.engine_version),
      approved: Boolean(row?.approved),
      decidedBy: str(row?.decided_by),
      decidedAt: iso(row?.decided_at),
      revokedAt: isoOrNull(row?.revoked_at),
      revokedBy: strOrNull(row?.revoked_by),
      reason: str(row?.reason),
    };
  }

  async insertEngineReceipt(r: InsertEngineReceiptParams): Promise<void> {
    await this.db.query(
      `INSERT INTO factory.engine_receipts (
         id, account_id, order_id, run_id, assignment_id, fence, command_key, command_version,
         engine_digest, runtime, args_digest, exit_code, outcome, output_digest, output_bytes, truncated, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
      [
        r.id,
        r.orbitId,
        r.orderId,
        r.runId,
        r.assignmentId,
        r.fence,
        r.commandId,
        r.commandVersion,
        r.engineDigest,
        r.runtime,
        r.argsDigest,
        r.exitCode,
        r.outcome,
        r.outputDigest,
        r.outputBytes,
        r.truncated,
        r.at,
      ],
    );
  }

  async listEngineReceipts(orbitId: string, orderId: string): Promise<FactoryEngineReceiptView[]> {
    const rows = await this.db.query(
      "SELECT * FROM factory.engine_receipts WHERE account_id = $1 AND order_id = $2 ORDER BY created_at DESC, id DESC LIMIT 100",
      [orbitId, orderId],
    );
    return rows.map((r) => ({
      id: str(r.id),
      orderId: str(r.order_id),
      runId: str(r.run_id),
      assignmentId: str(r.assignment_id),
      fence: Number(r.fence),
      commandId: str(r.command_key),
      commandVersion: str(r.command_version),
      engineDigest: str(r.engine_digest),
      runtime: str(r.runtime),
      argsDigest: str(r.args_digest),
      exitCode: r.exit_code === null ? null : Number(r.exit_code),
      outcome: str(r.outcome) as "ok" | "error" | "refused",
      outputDigest: str(r.output_digest),
      outputBytes: Number(r.output_bytes),
      truncated: Boolean(r.truncated),
      createdAt: iso(r.created_at),
    }));
  }

  // ---- checkpoints, evidence & verification receipts (F7a) ---------------------------------------------------------

  async insertCheckpoint(c: InsertCheckpointParams): Promise<FactoryCheckpointView> {
    const row = await this.db.one(
      `INSERT INTO factory.checkpoints (
         id, account_id, order_id, assignment_id, fence, order_digest, requirement_digest, stage,
         completed_step, next_precondition, candidate_ref, base_commit, candidate_commit, candidate_tree,
         input_pins, engine_digest, adapter_digests, receipt_refs, consumed_budgets, current_runtime,
         waiting_reason, pending_decision_key, external_op_ref, repair_count, created_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8,
         $9, $10, $11, $12, $13, $14,
         $15::jsonb, $16, $17::jsonb, $18::jsonb, $19::jsonb, $20,
         $21, $22, $23, $24, $25
       ) RETURNING *`,
      [
        c.id,
        c.orbitId,
        c.orderId,
        c.assignmentId,
        c.fence,
        c.orderDigest,
        c.requirementDigest,
        c.stage,
        c.completedStep,
        c.nextPrecondition,
        c.candidateRef,
        c.baseCommit,
        c.candidateCommit,
        c.candidateTree,
        jsonParam(c.inputPins),
        c.engineDigest,
        jsonParam(c.adapterDigests),
        jsonParam(c.receiptRefs),
        jsonParam(c.consumedBudgets),
        c.currentRuntime,
        c.waitingReason,
        c.pendingDecisionKey,
        c.externalOpRef,
        c.repairCount,
        c.at,
      ],
    );
    return this.checkpointOf(row as Row);
  }

  async listCheckpoints(orbitId: string, orderId: string): Promise<FactoryCheckpointView[]> {
    const rows = await this.db.query(
      "SELECT * FROM factory.checkpoints WHERE account_id = $1 AND order_id = $2 ORDER BY created_at DESC, id DESC LIMIT 100",
      [orbitId, orderId],
    );
    return rows.map((r) => this.checkpointOf(r));
  }

  async latestCheckpoint(orbitId: string, orderId: string): Promise<FactoryCheckpointView | null> {
    const row = await this.db.one(
      "SELECT * FROM factory.checkpoints WHERE account_id = $1 AND order_id = $2 ORDER BY created_at DESC, id DESC LIMIT 1",
      [orbitId, orderId],
    );
    return row === null ? null : this.checkpointOf(row);
  }

  async updateOrderProgress(orbitId: string, orderId: string, stage: FactoryStage, state: string, at: string): Promise<void> {
    await this.db.query(
      `UPDATE factory.orders
          SET stage = $3, state = $4, updated_at = $5, version = version + 1
        WHERE account_id = $1 AND id = $2`,
      [orbitId, orderId, stage, state, at],
    );
  }

  // Its owner accepted it: the delivery is kept with it as it was judged, once and for good.
  async acceptOrder(orbitId: string, orderId: string, delivery: AcceptedDelivery): Promise<void> {
    await this.db.run("UPDATE factory.orders SET stage = 'DELIVERY', state = 'ACCEPTED', accepted_delivery = $3::jsonb, updated_at = $4, version = version + 1 WHERE account_id = $1 AND id = $2", [orbitId, orderId, jsonParam(delivery), delivery.at]);
  }

  async insertEvidence(e: InsertEvidenceParams): Promise<FactoryEvidenceRecordView> {
    const row = await this.db.one(
      `INSERT INTO factory.evidence_records (
         id, account_id, order_id, criterion_key, classification, source_kind, environment, revision,
         observed_at, freshness_seconds, redacted_ref, summary, conflict_with_id, recorded_by, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       RETURNING *`,
      [
        e.id,
        e.orbitId,
        e.orderId,
        e.criterionKey,
        e.classification,
        e.sourceKind,
        e.environment,
        e.revision,
        e.observedAt,
        e.freshnessSeconds,
        e.redactedRef,
        e.summary,
        e.conflictWithId,
        e.recordedBy,
        e.at,
      ],
    );
    return this.evidenceOf(row as Row);
  }

  // The last that was recorded -- and whatever holds the work up, or was seen by the control plane itself, however much was
  // recorded since: nobody's notes push those out of sight.
  async listEvidence(orbitId: string, orderId: string): Promise<FactoryEvidenceRecordView[]> {
    const rows = await this.db.query(
      `SELECT * FROM factory.evidence_records
        WHERE account_id = $1 AND order_id = $2
          AND (classification = 'BLOCKED' OR conflict_with_id IS NOT NULL OR recorded_by NOT LIKE 'system:factory-workflow-tools%'
               OR id IN (SELECT id FROM factory.evidence_records WHERE account_id = $1 AND order_id = $2 ORDER BY observed_at DESC, id DESC LIMIT 200))
        ORDER BY observed_at DESC, id DESC`,
      [orbitId, orderId],
    );
    return rows.map((r) => this.evidenceOf(r));
  }

  async insertVerificationReceipt(r: InsertVerificationReceiptParams): Promise<FactoryVerificationReceiptView> {
    const row = await this.db.one(
      `INSERT INTO factory.verification_receipts (
         id, account_id, order_id, criterion_key, requirement_digest, transfer_digest,
         source_commit, candidate_tree, suite_key, suite_version, fixture_revision, environment,
         runtime, runner_key, expected_tests, executed_tests, passed_count, failed_count,
         skipped_count, verdict, invalidation_reason, artifact_hash, verifier_signature, verified_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6,
         $7, $8, $9, $10, $11, $12,
         $13, $14, $15::jsonb, $16::jsonb, $17, $18,
         $19, $20, $21, $22, $23, $24
       ) RETURNING *`,
      [
        r.id,
        r.orbitId,
        r.orderId,
        r.criterionKey,
        r.requirementDigest,
        r.transferDigest,
        r.sourceCommit,
        r.candidateTree,
        r.suiteKey,
        r.suiteVersion,
        r.fixtureRevision,
        r.environment,
        r.runtime,
        r.runnerKey,
        jsonParam(r.expectedTests),
        jsonParam(r.executedTests),
        r.passedCount,
        r.failedCount,
        r.skippedCount,
        r.verdict,
        r.invalidationReason,
        r.artifactHash,
        r.verifierSignature,
        r.verifiedAt,
      ],
    );
    return this.verificationReceiptOf(row as Row);
  }

  async listVerificationReceipts(orbitId: string, orderId: string): Promise<FactoryVerificationReceiptView[]> {
    const rows = await this.db.query(
      "SELECT * FROM factory.verification_receipts WHERE account_id = $1 AND order_id = $2 ORDER BY verified_at DESC, id DESC LIMIT 200",
      [orbitId, orderId],
    );
    return rows.map((r) => this.verificationReceiptOf(r));
  }

  async invalidatePassReceiptsForOtherTrees(orbitId: string, orderId: string, currentTree: string, reason: string): Promise<number> {
    const rows = await this.db.query(
      `UPDATE factory.verification_receipts
          SET verdict = 'INVALIDATED', invalidation_reason = $4
        WHERE account_id = $1 AND order_id = $2 AND verdict = 'PASS' AND candidate_tree <> $3
        RETURNING id`,
      [orbitId, orderId, currentTree, reason],
    );
    return rows.length;
  }

  async invalidateSupersededPassReceipts(
    orbitId: string,
    orderId: string,
    criterionKeys: readonly string[],
    reason: string,
  ): Promise<number> {
    if (criterionKeys.length === 0) return 0;
    const rows = await this.db.query(
      `UPDATE factory.verification_receipts
          SET verdict = 'INVALIDATED', invalidation_reason = $4
        WHERE account_id = $1 AND order_id = $2 AND verdict = 'PASS' AND criterion_key = ANY($3::text[])
        RETURNING id`,
      [orbitId, orderId, [...criterionKeys], reason],
    );
    return rows.length;
  }

  // The branch an attempt's clone was made of, by the clone's folder (null: no copy of Orbit Web's own).
  async branchCloned(orbitId: string, assignmentId: string, leaf: string): Promise<string | null> {
    const row = await this.db.one("SELECT branch FROM workforce.assignment_repositories WHERE account_id = $1 AND assignment_id = $2 AND leaf = $3", [orbitId, assignmentId, leaf]);
    return row === null ? null : str(row.branch);
  }

  async revisionCriteria(orbitId: string, revisionId: string): Promise<AcceptanceCriterionSpec[]> {
    const row = await this.db.one(
      "SELECT acceptance_criteria FROM factory.requirement_revisions WHERE account_id = $1 AND id = $2",
      [orbitId, revisionId],
    );
    return (row?.acceptance_criteria as AcceptanceCriterionSpec[]) ?? [];
  }

  private checkpointOf(r: Row): FactoryCheckpointView {
    return {
      id: str(r.id),
      orderId: str(r.order_id),
      assignmentId: str(r.assignment_id),
      fence: Number(r.fence),
      orderDigest: str(r.order_digest),
      requirementDigest: str(r.requirement_digest),
      stage: str(r.stage) as FactoryStage,
      completedStep: str(r.completed_step),
      nextPrecondition: strOrNull(r.next_precondition),
      candidateRef: strOrNull(r.candidate_ref),
      baseCommit: strOrNull(r.base_commit),
      candidateCommit: strOrNull(r.candidate_commit),
      candidateTree: strOrNull(r.candidate_tree),
      inputPins: (r.input_pins as Record<string, string>) ?? {},
      engineDigest: strOrNull(r.engine_digest),
      adapterDigests: (r.adapter_digests as Record<string, string>) ?? {},
      receiptRefs: (r.receipt_refs as string[]) ?? [],
      consumedBudgets: (r.consumed_budgets as Record<string, number>) ?? {},
      currentRuntime: strOrNull(r.current_runtime),
      waitingReason: strOrNull(r.waiting_reason),
      pendingDecisionKey: strOrNull(r.pending_decision_key),
      externalOpRef: strOrNull(r.external_op_ref),
      repairCount: Number(r.repair_count),
      createdAt: iso(r.created_at),
    };
  }

  private evidenceOf(r: Row): FactoryEvidenceRecordView {
    return {
      id: str(r.id),
      orderId: str(r.order_id),
      criterionKey: strOrNull(r.criterion_key),
      classification: str(r.classification) as EvidenceClassification,
      sourceKind: str(r.source_kind),
      environment: str(r.environment),
      revision: str(r.revision),
      observedAt: iso(r.observed_at),
      freshnessSeconds: Number(r.freshness_seconds),
      redactedRef: str(r.redacted_ref),
      summary: str(r.summary),
      conflictWithId: strOrNull(r.conflict_with_id),
      recordedBy: str(r.recorded_by),
      createdAt: iso(r.created_at),
    };
  }

  private verificationReceiptOf(r: Row): FactoryVerificationReceiptView {
    return {
      id: str(r.id),
      orderId: str(r.order_id),
      criterionKey: str(r.criterion_key),
      requirementDigest: str(r.requirement_digest),
      transferDigest: str(r.transfer_digest),
      sourceCommit: str(r.source_commit),
      candidateTree: str(r.candidate_tree),
      suiteKey: str(r.suite_key),
      suiteVersion: str(r.suite_version),
      fixtureRevision: str(r.fixture_revision),
      environment: str(r.environment),
      runtime: str(r.runtime),
      runnerKey: str(r.runner_key),
      expectedTests: (r.expected_tests as string[]) ?? [],
      executedTests: (r.executed_tests as string[]) ?? [],
      passedCount: Number(r.passed_count),
      failedCount: Number(r.failed_count),
      skippedCount: Number(r.skipped_count),
      verdict: str(r.verdict) as VerificationVerdict,
      invalidationReason: strOrNull(r.invalidation_reason),
      artifactHash: str(r.artifact_hash),
      verifierSignature: str(r.verifier_signature),
      verifiedAt: iso(r.verified_at),
    };
  }

  async insertTransferDecision(d: InsertTransferDecisionParams): Promise<void> {
    try {
      await this.db.query(
        `INSERT INTO factory.transfer_decisions (
           id, account_id, requirement_id, source_revision_id, requirement_digest, transfer_digest,
           project_binding_id, binding_revision, binding_digest, delivery_target, mandatory_checks,
           excluded_stages, department_id, employee_id, appointment_id, appointment_revision,
           owner_actor, confirmed_at, note
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9, $10, $11::jsonb,
           $12::jsonb, $13, $14, $15, $16,
           $17, $18, $19
         )`,
        [
          d.id,
          d.orbitId,
          d.requirementId,
          d.sourceRevisionId,
          d.requirementDigest,
          d.transferDigest,
          d.projectBindingId,
          d.bindingRevision,
          d.bindingDigest,
          d.deliveryTarget,
          jsonParam(d.mandatoryChecks),
          jsonParam(d.excludedStages),
          d.departmentId,
          d.employeeId,
          d.appointmentId,
          d.appointmentRevision,
          d.ownerActor,
          d.confirmedAt,
          d.note,
        ],
      );
    } catch (err) {
      if (pgCode(err) === UNIQUE_VIOLATION) {
        throw conflictWith("already_transferred", "This accepted requirement revision has already been transferred to Software Factory.");
      }
      throw err;
    }
  }

  async insertOrder(o: InsertOrderParams): Promise<void> {
    try {
      await this.db.query(
        `INSERT INTO factory.orders (
           id, account_id, requirement_id, source_revision_id, transfer_decision_id,
           mission_id, root_assignment_id, department_id, employee_id, project_binding_id, binding_revision,
           delivery_target, requirement_digest, transfer_digest, mandatory_checks, excluded_stages,
           work_order_cpu_ceiling_millis, work_order_memory_ceiling_mib, stage, state, created_by, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $9, $10, $11,
           $12, $13, $14, $15::jsonb, $16::jsonb,
           $17, $18, 'INTAKE', 'AUTHORIZED', $19, $20, $20
         )`,
        [
          o.id,
          o.orbitId,
          o.requirementId,
          o.sourceRevisionId,
          o.transferDecisionId,
          o.missionId,
          o.rootAssignmentId,
          o.departmentId,
          o.employeeId,
          o.projectBindingId,
          o.bindingRevision,
          o.deliveryTarget,
          o.requirementDigest,
          o.transferDigest,
          jsonParam(o.mandatoryChecks),
          jsonParam(o.excludedStages),
          o.workOrderCpuCeilingMillis,
          o.workOrderMemoryCeilingMiB,
          o.createdBy,
          o.at,
        ],
      );
    } catch (err) {
      if (pgCode(err) === UNIQUE_VIOLATION) {
        throw conflictWith("already_transferred", "This accepted requirement revision or mission already has a Software Factory order.");
      }
      throw err;
    }
  }

  async getOrder(orbitId: string, orderId: string): Promise<FactoryOrderView | null> {
    const row = await this.db.one(
      `SELECT o.*, m.state AS mission_state, a.state AS assignment_state, b.config AS project_config,
              (SELECT r.publication FROM records.documents r WHERE r.account_id = o.account_id AND r.mission_id = o.mission_id AND r.scope = 'company' ORDER BY r.accepted_at DESC LIMIT 1) AS publication_state
         FROM factory.orders o
         JOIN workforce.missions m ON m.account_id = o.account_id AND m.id = o.mission_id
         JOIN workforce.assignments a ON a.account_id = o.account_id AND a.id = o.root_assignment_id
         LEFT JOIN factory.project_bindings b ON b.account_id = o.account_id AND b.id = o.project_binding_id
        WHERE o.account_id = $1 AND o.id = $2`,
      [orbitId, orderId],
    );
    if (row === null) return null;
    const [checkpoints, receipts, verificationReceipts, evidence, actions, proposed, followed, releases] = await Promise.all([
      this.listCheckpoints(orbitId, orderId),
      this.listEngineReceipts(orbitId, orderId),
      this.listVerificationReceipts(orbitId, orderId),
      this.listEvidence(orbitId, orderId),
      this.listOrderActions(orbitId, orderId),
      this.listProposedPullRequests(orbitId, orderId),
      followedDeliveries(this.db, orbitId, orderId),
      this.listReleases(orbitId, orderId),
    ]);
    const deliveryTarget = str(row.delivery_target) as DeliveryTarget;
    const stage = str(row.stage) as FactoryStage;
    const [missionState, assignmentState] = [str(row.mission_state), str(row.assignment_state)];
    const state = standsAs({ state: str(row.state), missionState, assignmentState });
    return {
      id: str(row.id),
      requirementId: str(row.requirement_id),
      sourceRevisionId: str(row.source_revision_id),
      transferDecisionId: str(row.transfer_decision_id),
      missionId: str(row.mission_id),
      rootAssignmentId: str(row.root_assignment_id),
      employeeId: str(row.employee_id),
      departmentId: str(row.department_id),
      deliveryTarget,
      requirementDigest: str(row.requirement_digest),
      transferDigest: str(row.transfer_digest),
      projectBindingId: strOrNull(row.project_binding_id),
      bindingRevision: row.binding_revision === null ? null : Number(row.binding_revision),
      mandatoryChecks: (row.mandatory_checks as string[]) ?? [],
      excludedStages: (row.excluded_stages as { stage: FactoryStage; reason: string }[]) ?? [],
      stage,
      state,
      assignmentState,
      missionState,
      checkpoints,
      receipts,
      verificationReceipts,
      evidence,
      actions,
      deliveryReview: buildFactoryDeliveryReview({
        id: str(row.id),
        deliveryTarget,
        stage,
        state,
        checkpoints,
        verificationReceipts,
        evidence,
        active: !wasAccepted(state, missionState) && overOf(state, missionState, assignmentState) === null,
        proposed,
        followed,
        required: requiredOf(row.project_config),
        releases,
        handedIn: assignmentState === "AWAITING_ACCEPTANCE",
        accepted: (row.accepted_delivery ?? null) as AcceptedDelivery | null,
        publication: strOrNull(row.publication_state),
      }),
      publicationState: strOrNull(row.publication_state),
      createdBy: str(row.created_by),
      createdAt: iso(row.created_at),
      updatedAt: iso(row.updated_at),
    };
  }

  // How often an order was mended by itself for the checks of one repository (repairs.ts; null: nothing of it is to be mended).
  async repairs(orbitId: string, orderId: string, repositoryId: string): Promise<FactoryRepairsView | null> {
    const project = await this.db.one("SELECT b.config FROM factory.orders o JOIN factory.project_bindings b ON b.account_id = o.account_id AND b.id = o.project_binding_id WHERE o.account_id = $1 AND o.id = $2", [orbitId, orderId]);
    return repairsOf(await followedDeliveries(this.db, orbitId, orderId), requiredOf(project?.config), repositoryId);
  }

  // What was sent into an environment for an order, the last first: by what was let go and sent, whether or not a release was
  // written down for it. (One that never went out, or certainly came to nothing, is not among them; a migration puts nothing
  // there.) Whether other work was sent after it goes by the place: the target its pipeline names -- or, of something that
  // names none, the repository, since nobody can tell that it went elsewhere.
  private async listReleases(orbitId: string, orderId: string): Promise<ReleaseFact[]> {
    const rows = await this.db.query(
      `WITH sent AS NOT MATERIALIZED (
         SELECT p.order_id, p.seq, r.state, r.target_key, l.repository_ref, COALESCE(r.target_key, p.payload->>'targetKey', p.provider_target) AS place,
                CASE p.operation_kind WHEN 'staging_deploy' THEN 'staging' WHEN 'production_deploy' THEN 'production' ELSE COALESCE(r.environment, lower(p.environment)) END AS environment,
                COALESCE(r.revision, p.payload->>'revision', p.payload->>'targetRevision') AS revision,
                (SELECT max(t.started_at) FROM factory.external_attempts t WHERE t.account_id = i.account_id AND t.intent_id = i.id) AS sent_at
           FROM factory.external_proposals p
           JOIN factory.dispatch_intents i ON i.account_id = p.account_id AND i.proposal_id = p.id AND i.state = ANY($3)
           LEFT JOIN factory.release_records r ON r.account_id = p.account_id AND r.proposal_id = p.id
           LEFT JOIN factory.pipelines l ON l.account_id = r.account_id AND l.id = r.pipeline_id
          WHERE p.account_id = $1 AND p.operation_kind IN ('staging_deploy', 'production_deploy', 'rollback')
       )
       SELECT s.environment, s.revision, s.state,
              EXISTS (SELECT 1 FROM sent o WHERE o.order_id <> s.order_id AND o.environment = s.environment AND o.place IN (s.target_key, s.repository_ref) AND (o.sent_at, o.seq) > (s.sent_at, s.seq)) AS replaced
         FROM sent s
        WHERE s.order_id = $2 AND s.environment IN ('staging', 'production')
        ORDER BY s.sent_at DESC NULLS LAST, s.seq DESC`,
      [orbitId, orderId, [...MAY_STAND]],
    );
    return rows.map((r) => ({ environment: str(r.environment) as ReleaseFact["environment"], revision: strOrNull(r.revision), state: strOrNull(r.state), replaced: r.replaced === true }));
  }

  // What was proposed to be done outside Orbit Web for an order, and what became of it: the last first, and never the change
  // itself.
  async listOrderActions(orbitId: string, orderId: string): Promise<FactoryEffectView[]> {
    const rows = await this.db.query(
      `SELECT p.id AS proposal_id, p.action_kind, p.operation_kind, p.environment, p.provider_target, p.automatic, p.ended_reason, p.decision_key,
              p.operation_digest, p.approval_key, p.fingerprint, p.state AS proposal_state, p.created_at, p.updated_at,
              i.id AS intent_id, i.state AS intent_state, i.step, i.due_at, i.result_summary, i.error_detail, i.updated_at AS intent_updated_at
         FROM factory.external_proposals p
         LEFT JOIN factory.dispatch_intents i ON i.account_id = p.account_id AND i.proposal_id = p.id
        WHERE p.account_id = $1 AND p.order_id = $2
        ORDER BY p.seq DESC LIMIT 100`,
      [orbitId, orderId],
    );
    return rows.map((r) => ({
      proposalId: str(r.proposal_id),
      actionKind: str(r.action_kind),
      operationKind: str(r.operation_kind),
      environment: str(r.environment),
      providerTarget: str(r.provider_target),
      operationDigest: str(r.operation_digest),
      fingerprint: str(r.fingerprint),
      proposalState: str(r.proposal_state),
      automatic: r.automatic === true,
      approvalKey: strOrNull(r.approval_key) ?? strOrNull(r.decision_key),
      endedReason: strOrNull(r.ended_reason),
      intentId: strOrNull(r.intent_id),
      intentState: strOrNull(r.intent_state),
      step: strOrNull(r.step),
      nextAt: isoOrNull(r.due_at),
      resultSummary: (r.result_summary as Record<string, unknown> | null) ?? null,
      errorDetail: strOrNull(r.error_detail),
      createdAt: iso(r.created_at),
      updatedAt: [iso(r.updated_at), isoOrNull(r.intent_updated_at) ?? ""].sort().at(-1) as string,
    }));
  }

  // Every pull request that was proposed for an order, the last first, as pull-request-standing.ts reads them.
  async listProposedPullRequests(orbitId: string, orderId: string): Promise<ProposedPullRequest[]> {
    const rows = await this.db.query(
      `SELECT p.id, p.provider_target, p.state, p.approval_key, p.automatic, p.ended_reason, p.cancelled_at, p.head_branch, p.head_commit,
              p.payload->>'title' AS title, p.payload->>'baseBranch' AS base_branch, p.payload->>'baseCommit' AS base_commit, p.payload->>'candidateTree' AS tree, p.payload->'draft' = 'true'::jsonb AS draft,
              i.id AS intent_id, i.state AS intent_state, i.branch_at, i.due_at, i.error_detail,
              r.number, r.url, r.state AS pull_state, r.draft AS pull_draft
         FROM factory.external_proposals p
         LEFT JOIN factory.dispatch_intents i ON i.account_id = p.account_id AND i.proposal_id = p.id
         LEFT JOIN factory.pull_requests r ON r.account_id = p.account_id AND r.proposal_id = p.id
        WHERE p.account_id = $1 AND p.order_id = $2 AND p.operation_kind = 'pull_request'
        ORDER BY p.seq DESC LIMIT 50`,
      [orbitId, orderId],
    );
    return rows.map((r) => ({
      proposal: {
        id: str(r.id),
        providerTarget: str(r.provider_target),
        state: str(r.state) as ProposedPullRequest["proposal"]["state"],
        approvalKey: strOrNull(r.approval_key),
        automatic: r.automatic === true,
        endedReason: strOrNull(r.ended_reason),
        cancelledAt: isoOrNull(r.cancelled_at),
      },
      title: str(r.title),
      headBranch: str(r.head_branch),
      headCommit: str(r.head_commit),
      baseBranch: str(r.base_branch),
      baseCommit: str(r.base_commit),
      tree: str(r.tree),
      draft: r.draft === true,
      intent: r.intent_id === null ? null : { id: str(r.intent_id), state: str(r.intent_state) as DispatchIntentRecord["state"], branchAt: isoOrNull(r.branch_at), dueAt: isoOrNull(r.due_at), errorDetail: strOrNull(r.error_detail) },
      pull: r.number === null ? null : { number: Number(r.number), url: str(r.url), state: str(r.pull_state) as "open" | "merged" | "closed", draft: r.pull_draft === true },
    }));
  }

  // The newest hundred, or the one of a mission.
  async listOrders(orbitId: string, missionId: string | null = null): Promise<FactoryOrderView[]> {
    const rows = await this.db.query("SELECT id FROM factory.orders WHERE account_id = $1 AND ($2::uuid IS NULL OR mission_id = $2::uuid) ORDER BY created_at DESC, id DESC LIMIT 100", [orbitId, missionId]);
    const out: FactoryOrderView[] = [];
    for (const r of rows) {
      const v = await this.getOrder(orbitId, str(r.id));
      if (v !== null) out.push(v);
    }
    return out;
  }
}
