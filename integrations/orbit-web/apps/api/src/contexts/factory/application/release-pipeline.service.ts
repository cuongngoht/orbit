// GOVERNED RELEASE PIPELINE SERVICE (Factory context, application; ADR 0065 §§16.2–16.4):
// Manages registered deployment pipelines (GitHub Actions reference, Azure DevOps compatible),
// staging deployments (F9a), production deployments & migrations (F9b), target-level release serialization,
// post-release verification (serving revision, artifact digest, health, smoke, migration state),
// and controlled rollback to known-good verified revisions with DB-compatibility enforcement.
import { Inject, Injectable } from "@nestjs/common";
import { canonicalJson } from "@orbit-web/governance-core";
import { createHash, randomUUID } from "node:crypto";
import { Db, jsonParam, pgCode, UNIQUE_VIOLATION, type Row } from "../../../infra/db/db.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, invalid, missing, refused } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import {
  evaluatePostReleaseVerification,
  validateReleaseBinding,
  type PostReleaseVerdict,
} from "../domain/release-binding.js";
import { FactoryRepository } from "../infrastructure/factory.repository.js";
import {
  ExternalEffectsService,
  type ExternalProposalRecord,
} from "./external-effects.service.js";

export interface PipelineRecord {
  readonly id: string;
  readonly orbitId: string;
  readonly name: string;
  readonly provider: "github_actions" | "azure_devops" | "custom_test";
  readonly repositoryRef: string;
  readonly workflowKey: string;
  readonly workflowRevision: string;
  readonly environment: "staging" | "production";
  readonly targetKey: string;
  readonly verifiesPinnedInput: boolean;
  readonly rollbackPolicy: Record<string, unknown>;
  readonly lastVerifiedRevision: string | null;
  readonly lastVerifiedArtifactDigest: string | null;
  readonly lastVerifiedAt: string | null;
  readonly archivedAt: string | null;
  readonly version: number;
}

export interface ReleaseRecordView {
  readonly id: string;
  readonly orderId: string;
  readonly pipelineId: string;
  readonly proposalId: string | null;
  readonly environment: "staging" | "production";
  readonly targetKey: string;
  readonly releaseKind: "deploy" | "rollback" | "migrate";
  readonly revision: string;
  readonly artifactDigest: string;
  readonly inputDigest: string;
  readonly dependencyPins: Record<string, string>;
  readonly migrationDigest: string | null;
  readonly rollbackPlan: Record<string, unknown>;
  readonly rollbackFromReleaseId: string | null;
  readonly state: "proposed" | "in_progress" | "verifying" | "verified" | "unverified" | "failed" | "rolled_back" | "superseded";
  readonly servingRevision: string | null;
  readonly servingArtifactDigest: string | null;
  readonly healthOk: boolean | null;
  readonly smokeOk: boolean | null;
  readonly migrationState: string | null;
  readonly verificationProblems: string[];
  readonly verifiedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface RegisterPipelineInput {
  readonly name: string;
  readonly provider: "github_actions" | "azure_devops" | "custom_test";
  readonly repositoryRef: string;
  readonly workflowKey: string;
  readonly workflowRevision: string;
  readonly environment: "staging" | "production";
  readonly targetKey: string;
  readonly verifiesPinnedInput?: boolean;
  readonly rollbackPolicy?: Record<string, unknown>;
  readonly lastVerifiedRevision?: string | null;
  readonly lastVerifiedArtifactDigest?: string | null;
}

export interface ProposeReleaseInput {
  readonly pipelineId: string;
  readonly revision: string;
  readonly artifactDigest: string;
  readonly dependencyPins?: Record<string, string>;
  readonly inputs?: Record<string, unknown>;
  readonly migrationDigest?: string | null;
  readonly migrationPlan?: Record<string, unknown> | null;
  readonly recoveryReadinessVerified?: boolean;
  readonly rollbackPlan: {
    targetRevision?: string;
    targetArtifactDigest?: string;
    dbCompatible?: boolean;
    notes: string;
  };
  readonly summary?: string;
}

export interface ProposeRollbackInput {
  readonly pipelineId: string;
  readonly fromReleaseId?: string | null;
  readonly targetRevision: string;
  readonly targetArtifactDigest: string;
  readonly dbCompatibilityChecked: boolean;
  readonly dbCompatibilityNote?: string;
  readonly summary?: string;
}

export interface VerifyReleaseInput {
  readonly servingRevision: string | null;
  readonly servingArtifactDigest: string | null;
  readonly healthOk: boolean;
  readonly smokeOk: boolean;
  readonly migrationState?: "applied" | "pending" | "failed" | "not_applicable";
}

const str = (v: unknown): string => String(v);
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const isoOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : String(v));

const pipelineOf = (r: Row): PipelineRecord => ({
  id: str(r.id),
  orbitId: str(r.account_id),
  name: str(r.name),
  provider: str(r.provider) as PipelineRecord["provider"],
  repositoryRef: str(r.repository_ref),
  workflowKey: str(r.workflow_key),
  workflowRevision: str(r.workflow_revision),
  environment: str(r.environment) as PipelineRecord["environment"],
  targetKey: str(r.target_key),
  verifiesPinnedInput: Boolean(r.verifies_pinned_input),
  rollbackPolicy: (r.rollback_policy as Record<string, unknown>) ?? {},
  lastVerifiedRevision: strOrNull(r.last_verified_revision),
  lastVerifiedArtifactDigest: strOrNull(r.last_verified_artifact_digest),
  lastVerifiedAt: isoOrNull(r.last_verified_at),
  archivedAt: isoOrNull(r.archived_at),
  version: Number(r.version),
});

const releaseOf = (r: Row): ReleaseRecordView => ({
  id: str(r.id),
  orderId: str(r.order_id),
  pipelineId: str(r.pipeline_id),
  proposalId: strOrNull(r.proposal_id),
  environment: str(r.environment) as ReleaseRecordView["environment"],
  targetKey: str(r.target_key),
  releaseKind: str(r.release_kind) as ReleaseRecordView["releaseKind"],
  revision: str(r.revision),
  artifactDigest: str(r.artifact_digest),
  inputDigest: str(r.input_digest),
  dependencyPins: (r.dependency_pins as Record<string, string>) ?? {},
  migrationDigest: strOrNull(r.migration_digest),
  rollbackPlan: (r.rollback_plan as Record<string, unknown>) ?? {},
  rollbackFromReleaseId: strOrNull(r.rollback_from_release_id),
  state: str(r.state) as ReleaseRecordView["state"],
  servingRevision: strOrNull(r.serving_revision),
  servingArtifactDigest: strOrNull(r.serving_artifact_digest),
  healthOk: r.health_ok === null ? null : Boolean(r.health_ok),
  smokeOk: r.smoke_ok === null ? null : Boolean(r.smoke_ok),
  migrationState: strOrNull(r.migration_state),
  verificationProblems: (r.verification_problems as string[]) ?? [],
  verifiedAt: isoOrNull(r.verified_at),
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
});

@Injectable()
export class ReleasePipelineService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(FactoryRepository) private readonly factory: FactoryRepository,
    @Inject(ExternalEffectsService) private readonly externalEffects: ExternalEffectsService,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
  ) {}

  // ---- Pipeline catalog (owner-only registration) ------------------------------------------------------------------

  async registerPipeline(actor: Actor, input: RegisterPipelineInput): Promise<PipelineRecord> {
    assertPerson(actor, "register a deployment pipeline");
    const orbitId = actor.command.orbitId;
    if (!input.name?.trim() || !input.repositoryRef?.trim() || !input.workflowKey?.trim() || !input.workflowRevision?.trim() || !input.targetKey?.trim()) {
      throw invalid("invalid_pipeline", "name, repositoryRef, workflowKey, workflowRevision, and targetKey are required.");
    }
    const id = randomUUID();
    const at = new Date().toISOString();
    let created!: PipelineRecord;
    await this.governance.command(actor, "factory.pipeline.register", id, async () => {
      await this.governance.authorize(actor, "factory.manage", id, { account: orbitId });
      try {
        const row = await this.db.one(
          `INSERT INTO factory.pipelines (
             id, account_id, name, provider, repository_ref, workflow_key, workflow_revision,
             environment, target_key, verifies_pinned_input, rollback_policy,
             last_verified_revision, last_verified_artifact_digest, last_verified_at,
             created_by, created_at, updated_at
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7,
             $8, $9, $10, $11::jsonb,
             $12, $13, $14,
             $15, $16, $16
           ) RETURNING *`,
          [
            id,
            orbitId,
            input.name.trim(),
            input.provider,
            input.repositoryRef.trim(),
            input.workflowKey.trim(),
            input.workflowRevision.trim(),
            input.environment,
            input.targetKey.trim(),
            input.verifiesPinnedInput ?? true,
            jsonParam(input.rollbackPolicy ?? {}),
            input.lastVerifiedRevision ?? null,
            input.lastVerifiedArtifactDigest ?? null,
            input.lastVerifiedRevision ? at : null,
            actor.command.actor,
            at,
          ],
        );
        created = pipelineOf(row as Row);
      } catch (err) {
        if (pgCode(err) === UNIQUE_VIOLATION) {
          throw conflictWith("pipeline_name_taken", `A pipeline named "${input.name}" already exists.`);
        }
        throw err;
      }
    });
    return created;
  }

  async listPipelines(orbitId: string): Promise<PipelineRecord[]> {
    const rows = await this.db.query("SELECT * FROM factory.pipelines WHERE account_id = $1 AND archived_at IS NULL ORDER BY created_at DESC", [orbitId]);
    return rows.map(pipelineOf);
  }

  async getPipeline(orbitId: string, pipelineId: string): Promise<PipelineRecord | null> {
    const row = await this.db.one("SELECT * FROM factory.pipelines WHERE account_id = $1 AND id = $2", [orbitId, pipelineId]);
    return row === null ? null : pipelineOf(row);
  }

  // ---- Staging deployment (F9a) & Production deployment/migration (F9b) -------------------------------------------

  async proposeRelease(
    actor: Actor,
    orderId: string,
    kind: "staging_deploy" | "production_deploy" | "production_migrate",
    input: ProposeReleaseInput,
  ): Promise<{ release: ReleaseRecordView; proposal: ExternalProposalRecord; approvalId: string; fingerprint: string }> {
    const orbitId = actor.command.orbitId;
    const order = await this.factory.getOrder(orbitId, orderId);
    if (order === null) throw missing("Software Work Order");

    const pipeline = await this.getPipeline(orbitId, input.pipelineId);
    if (pipeline === null || pipeline.archivedAt !== null) throw missing("Deployment pipeline");

    const expectedEnv = kind === "staging_deploy" ? "staging" : "production";
    if (pipeline.environment !== expectedEnv) {
      throw refused(
        "pipeline_environment_mismatch",
        `Pipeline "${pipeline.name}" targets "${pipeline.environment}", not "${expectedEnv}".`,
      );
    }

    // Validate pinned workflow revision, pinned input verification, artifact digest & rollback plan!
    const check = validateReleaseBinding({
      workflowKey: pipeline.workflowKey,
      workflowRevision: pipeline.workflowRevision,
      verifiesPinnedInput: pipeline.verifiesPinnedInput,
      revision: input.revision,
      artifactDigest: input.artifactDigest,
      dependencyPins: input.dependencyPins ?? {},
      rollbackPlan: input.rollbackPlan,
      environment: expectedEnv,
      migrationDigest: input.migrationDigest ?? null,
      recoveryReadinessVerified: input.recoveryReadinessVerified,
    });
    if (!check.ok) {
      throw invalid("invalid_release_binding", check.errors.join(" "));
    }
    if (kind === "production_migrate" && !input.migrationDigest) {
      throw invalid("migration_digest_required", "Production database migration requires a pinned SHA-256 migrationDigest.");
    }

    // Target serialization check: reject conflicting active release to the same target!
    const activeTarget = await this.db.one(
      `SELECT id, order_id, state FROM factory.release_records
        WHERE account_id = $1 AND target_key = $2 AND state IN ('in_progress', 'verifying') LIMIT 1`,
      [orbitId, pipeline.targetKey],
    );
    if (activeTarget !== null) {
      throw conflictWith(
        "release_target_busy",
        `Target "${pipeline.targetKey}" already has an active release (${String(activeTarget.id)}) in state "${String(activeTarget.state)}".`,
      );
    }

    const inputDigest = createHash("sha256")
      .update(
        canonicalJson({
          pipelineId: pipeline.id,
          workflowKey: pipeline.workflowKey,
          workflowRevision: pipeline.workflowRevision,
          revision: input.revision,
          artifactDigest: input.artifactDigest,
          dependencyPins: input.dependencyPins ?? {},
          inputs: input.inputs ?? {},
          migrationDigest: input.migrationDigest ?? null,
        }),
      )
      .digest("hex");

    // Supersede any earlier proposed (un-started) release for this order & target so late approvals cannot land!
    await this.supersedeOlderProposedReleases(orbitId, order.id, pipeline.targetKey);

    const proposed = await this.externalEffects.propose(actor, order.id, {
      operationKind: kind,
      environment: expectedEnv,
      providerTarget: `${pipeline.provider}:${pipeline.repositoryRef}:${pipeline.workflowKey}`,
      payload: {
        pipelineId: pipeline.id,
        targetKey: pipeline.targetKey,
        workflowKey: pipeline.workflowKey,
        workflowRevision: pipeline.workflowRevision,
        revision: input.revision,
        artifactDigest: input.artifactDigest,
        inputDigest,
        dependencyPins: input.dependencyPins ?? {},
        migrationDigest: input.migrationDigest ?? null,
        migrationPlan: input.migrationPlan ?? null,
        rollbackPlan: input.rollbackPlan,
      },
      preconditions: {
        pipelineVersion: pipeline.version,
        workflowRevision: pipeline.workflowRevision,
        targetKey: pipeline.targetKey,
      },
      summary:
        input.summary ??
        `Release ${kind} to ${pipeline.targetKey} (${expectedEnv}) rev ${input.revision.slice(0, 12)} artifact ${input.artifactDigest.slice(0, 12)}`,
    });

    const releaseId = randomUUID();
    const at = new Date().toISOString();
    const row = await this.db.one(
      `INSERT INTO factory.release_records (
         id, account_id, order_id, pipeline_id, proposal_id, environment, target_key,
         release_kind, revision, artifact_digest, input_digest, dependency_pins,
         migration_digest, rollback_plan, state, created_by, created_at, updated_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7,
         $8, $9, $10, $11, $12::jsonb,
         $13, $14::jsonb, 'proposed', $15, $16, $16
       ) RETURNING *`,
      [
        releaseId,
        orbitId,
        order.id,
        pipeline.id,
        proposed.proposal.id,
        expectedEnv,
        pipeline.targetKey,
        kind === "production_migrate" ? "migrate" : "deploy",
        input.revision,
        input.artifactDigest,
        inputDigest,
        jsonParam(input.dependencyPins ?? {}),
        input.migrationDigest ?? null,
        jsonParam(input.rollbackPlan),
        actor.command.actor,
        at,
      ],
    );

    return { release: releaseOf(row as Row), ...proposed };
  }

  // Marks a release `in_progress` atomically (acquiring DB partial unique target serialization lock!).
  async markReleaseInProgress(actor: Actor, releaseId: string): Promise<ReleaseRecordView> {
    const orbitId = actor.command.orbitId;
    const at = new Date().toISOString();
    try {
      const row = await this.db.one(
        `UPDATE factory.release_records
            SET state = 'in_progress', updated_at = $3
          WHERE account_id = $1 AND id = $2 AND state = 'proposed'
          RETURNING *`,
        [orbitId, releaseId, at],
      );
      if (row === null) throw conflictWith("release_not_proposed", `Release ${releaseId} is not in proposed state.`);
      return releaseOf(row);
    } catch (err) {
      if (pgCode(err) === UNIQUE_VIOLATION) {
        throw conflictWith("release_target_busy", "Another release is currently in progress for this target.");
      }
      throw err;
    }
  }

  // Post-release verification (Sections 16.2 & 16.4): checks serving revision, artifact digest, health, smoke & migration state.
  async verifyRelease(
    actor: Actor,
    releaseId: string,
    obs: VerifyReleaseInput,
  ): Promise<{ release: ReleaseRecordView; verdict: PostReleaseVerdict }> {
    const orbitId = actor.command.orbitId;
    const existingRow = await this.db.one("SELECT * FROM factory.release_records WHERE account_id = $1 AND id = $2", [orbitId, releaseId]);
    if (existingRow === null) throw missing("Release record");
    const existing = releaseOf(existingRow);
    const pipeline = await this.getPipeline(orbitId, existing.pipelineId);
    if (pipeline === null) throw missing("Deployment pipeline");

    const verdict = evaluatePostReleaseVerification({
      expectedRevision: existing.revision,
      expectedArtifactDigest: existing.artifactDigest,
      servingRevision: obs.servingRevision,
      servingArtifactDigest: obs.servingArtifactDigest,
      healthOk: obs.healthOk,
      smokeOk: obs.smokeOk,
      migrationExpected: existing.migrationDigest !== null || existing.releaseKind === "migrate",
      migrationState: obs.migrationState ?? (existing.migrationDigest ? "pending" : "not_applicable"),
      knownGoodRevision: pipeline.lastVerifiedRevision,
      knownGoodArtifactDigest: pipeline.lastVerifiedArtifactDigest,
    });

    const at = new Date().toISOString();
    let updated!: ReleaseRecordView;
    await this.governance.command(actor, "factory.release.verify", existing.id, async () => {
      if (actor.owner !== null) await this.governance.authorize(actor, "factory.manage", existing.id, { account: orbitId });
      else await this.governance.holdChain(actor);

      const row = await this.db.one(
        `UPDATE factory.release_records
            SET state = $3,
                serving_revision = $4,
                serving_artifact_digest = $5,
                health_ok = $6,
                smoke_ok = $7,
                migration_state = $8,
                verification_problems = $9::jsonb,
                verified_at = $10,
                updated_at = $11
          WHERE account_id = $1 AND id = $2
          RETURNING *`,
        [
          orbitId,
          existing.id,
          verdict.state,
          obs.servingRevision,
          obs.servingArtifactDigest,
          obs.healthOk,
          obs.smokeOk,
          obs.migrationState ?? null,
          jsonParam(verdict.problems),
          verdict.state === "verified" ? at : null,
          at,
        ],
      );
      updated = releaseOf(row as Row);

      // Update known-good verified baseline ONLY when post-release verification fully passes!
      if (verdict.state === "verified" && existing.releaseKind !== "migrate") {
        await this.db.query(
          `UPDATE factory.pipelines
              SET last_verified_revision = $3, last_verified_artifact_digest = $4, last_verified_at = $5, updated_at = $5
            WHERE account_id = $1 AND id = $2`,
          [orbitId, pipeline.id, existing.revision, existing.artifactDigest, at],
        );
      }

      await this.outbox.append(actor.command, [
        {
          type: "FactoryExternalEffectSettled",
          aggregateType: "factory_effect",
          aggregateId: existing.id,
          aggregateVersion: 2,
          payload: {
            phase: "release_verified",
            releaseId: existing.id,
            orderId: existing.orderId,
            environment: existing.environment,
            state: verdict.state,
            rollbackRecommended: verdict.rollbackRecommended,
            requiresDbCompatibilityCheck: verdict.requiresDbCompatibilityCheck,
          },
        },
      ]);
    });

    return { release: updated, verdict };
  }

  // Controlled rollback to a known-good verified revision (never assumes app rollback undoes DB changes!).
  async proposeRollback(
    actor: Actor,
    orderId: string,
    input: ProposeRollbackInput,
  ): Promise<{ release: ReleaseRecordView; proposal: ExternalProposalRecord; approvalId: string; fingerprint: string }> {
    const orbitId = actor.command.orbitId;
    const order = await this.factory.getOrder(orbitId, orderId);
    if (order === null) throw missing("Software Work Order");
    const pipeline = await this.getPipeline(orbitId, input.pipelineId);
    if (pipeline === null) throw missing("Deployment pipeline");

    // Require rollback target to match a known-good verified artifact!
    if (
      !pipeline.lastVerifiedRevision ||
      !pipeline.lastVerifiedArtifactDigest ||
      pipeline.lastVerifiedRevision !== input.targetRevision ||
      pipeline.lastVerifiedArtifactDigest !== input.targetArtifactDigest
    ) {
      throw refused(
        "unverified_rollback_target",
        `Rollback target (${input.targetRevision} / ${input.targetArtifactDigest.slice(0, 12)}) does not match the pipeline's last known-good verified release.`,
      );
    }

    // If rolling back from a release that included DB migrations, require explicit DB compatibility confirmation!
    if (input.fromReleaseId) {
      const fromRow = await this.db.one("SELECT migration_digest, migration_state FROM factory.release_records WHERE account_id = $1 AND id = $2", [orbitId, input.fromReleaseId]);
      const hadMigration = fromRow !== null && (fromRow.migration_digest !== null || fromRow.migration_state === "applied");
      if (hadMigration && !input.dbCompatibilityChecked) {
        throw refused(
          "db_rollback_compatibility_required",
          "Application rollback never undoes database schema/data changes automatically: explicitly verify DB compatibility (dbCompatibilityChecked: true) before proposing rollback.",
        );
      }
    }

    const inputDigest = createHash("sha256")
      .update(
        canonicalJson({
          pipelineId: pipeline.id,
          targetRevision: input.targetRevision,
          targetArtifactDigest: input.targetArtifactDigest,
          fromReleaseId: input.fromReleaseId ?? null,
          dbCompatibilityChecked: input.dbCompatibilityChecked,
        }),
      )
      .digest("hex");

    const proposed = await this.externalEffects.propose(actor, order.id, {
      operationKind: "rollback",
      environment: pipeline.environment,
      providerTarget: `${pipeline.provider}:${pipeline.repositoryRef}:${pipeline.workflowKey}`,
      payload: {
        pipelineId: pipeline.id,
        targetKey: pipeline.targetKey,
        targetRevision: input.targetRevision,
        artifactDigest: input.targetArtifactDigest,
        fromReleaseId: input.fromReleaseId ?? null,
        dbCompatibilityChecked: input.dbCompatibilityChecked,
        dbCompatibilityNote: input.dbCompatibilityNote ?? "",
      },
      summary:
        input.summary ??
        `Rollback ${pipeline.targetKey} (${pipeline.environment}) to verified ${input.targetRevision.slice(0, 12)}`,
    });

    const releaseId = randomUUID();
    const at = new Date().toISOString();
    const row = await this.db.one(
      `INSERT INTO factory.release_records (
         id, account_id, order_id, pipeline_id, proposal_id, environment, target_key,
         release_kind, revision, artifact_digest, input_digest, dependency_pins,
         rollback_plan, rollback_from_release_id, state, created_by, created_at, updated_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7,
         'rollback', $8, $9, $10, '{}'::jsonb,
         $11::jsonb, $12, 'proposed', $13, $14, $14
       ) RETURNING *`,
      [
        releaseId,
        orbitId,
        order.id,
        pipeline.id,
        proposed.proposal.id,
        pipeline.environment,
        pipeline.targetKey,
        input.targetRevision,
        input.targetArtifactDigest,
        inputDigest,
        jsonParam({ dbCompatibilityChecked: input.dbCompatibilityChecked, note: input.dbCompatibilityNote ?? "" }),
        input.fromReleaseId ?? null,
        actor.command.actor,
        at,
      ],
    );

    return { release: releaseOf(row as Row), ...proposed };
  }

  async listOrderReleases(orbitId: string, orderId: string): Promise<ReleaseRecordView[]> {
    const rows = await this.db.query("SELECT * FROM factory.release_records WHERE account_id = $1 AND order_id = $2 ORDER BY created_at DESC", [orbitId, orderId]);
    return rows.map(releaseOf);
  }

  // Marks older un-started proposed releases & their proposals as `superseded` so late approvals for superseded
  // candidates are rejected during approval revalidation!
  private async supersedeOlderProposedReleases(orbitId: string, orderId: string, targetKey: string): Promise<void> {
    const at = new Date().toISOString();
    const older = await this.db.query(
      `UPDATE factory.release_records
          SET state = 'superseded', updated_at = $4
        WHERE account_id = $1 AND order_id = $2 AND target_key = $3 AND state = 'proposed'
        RETURNING proposal_id`,
      [orbitId, orderId, targetKey, at],
    );
    for (const row of older) {
      if (row.proposal_id) {
        await this.db.query(
          `UPDATE factory.external_proposals SET state = 'superseded', updated_at = $3 WHERE account_id = $1 AND id = $2 AND state IN ('proposed', 'approval_requested')`,
          [orbitId, String(row.proposal_id), at],
        );
      }
    }
  }
}
