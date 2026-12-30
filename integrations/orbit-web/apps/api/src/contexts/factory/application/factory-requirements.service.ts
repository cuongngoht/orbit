// FROZEN REQUIREMENTS, PROJECT BINDINGS & EXACTLY-ONCE TRANSFER (Factory context, ADR 0065 §6-§7):
// - Versioned project bindings narrowing authority over registered repos, branches, environments, export policy & bounds.
// - Immutable requirement revisions with canonical SHA-256 digests and provenance pins (direct or CEO research).
// - Explicit acceptance of an exact revision (creates zero orders, missions, runs, or compute reservations).
// - 5-step transactional owner-authorized transfer creating at most one order, one mission, and one root assignment
//   per accepted revision (even across concurrent tabs, different idempotency keys, TTL expiry, and mid-tx crashes).
import { Inject, Injectable, Optional } from "@nestjs/common";
import {
  checkCreateProjectBinding,
  checkFactoryAcceptRequirement,
  checkFactoryRequirementDraft,
  checkFactoryTransfer,
  checkUpdateProjectBinding,
  FACTORY_CHECK_PROVIDER_OF,
  FACTORY_DIGEST_FORMAT_VERSION,
  FACTORY_SYSTEM_KIND,
  isIdempotencyKey,
  isWorkforceId,
  type FactoryOrderView,
  type FactoryRequirementView,
  type FactoryTransferRequest,
  type FactoryTransferResult,
  type MissionAccepted,
  type MissionRepositoryRequest,
  type ProjectBindingConfig,
  type ProjectBindingView,
} from "@orbit-web/contracts";
import { createHash, randomUUID } from "node:crypto";
import { accepted } from "../../../common/errors.js";
import { Db } from "../../../infra/db/db.js";
import { AccessStore } from "../../../modules/employee-access/access.store.js";
import { EffectiveAccessService, readable } from "../../../modules/employee-access/effective-access.service.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { idFilter } from "../../shared/application/paging.js";
import { conflictWith, invalid, missing, refused, stale } from "../../shared/domain.js";
import { Idempotency, type IdempotencyScope, type StoredAnswer } from "../../shared/infrastructure/idempotency.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { runWithFactoryTransfer } from "../../work/application/factory-transfer-context.js";
import { MissionsService } from "../../work/application/missions.service.js";
import type { MissionOrigin } from "../../work/domain/origin.js";
import { EmployeeEligibility } from "../../workforce/application/eligibility.js";
import { AppointmentRepository } from "../../workforce/infrastructure/appointments.repository.js";
import { DepartmentRepository, SandboxRepository } from "../../workforce/infrastructure/repositories.js";
import { computeBindingDigest, computeRequirementDigest, computeTransferDigest } from "../domain/digests.js";
import { targetSpecification } from "../domain/targets.js";
import {
  composeFactoryMissionGoal,
  normalizeTransferredRecordIds,
  selectUniqueTransferredRecords,
  type TransferredRecordSummary,
} from "../domain/transferred-records.js";
import { FactoryRepository } from "../infrastructure/factory.repository.js";
import { DeliveryStanding } from "./delivery-standing.js";
import { FactoryProvisioningService } from "./factory-provisioning.service.js";
import { PullRequestRecord } from "./pull-request-record.js";

const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

// Optional test-only failure injector (never bound in production) used by Scenario Q to prove atomic rollback
// if a crash occurs after MissionsService.create and before factory.orders link / outbox.
export const FACTORY_TRANSFER_FAULT = Symbol("FACTORY_TRANSFER_FAULT");
export interface FactoryTransferFault {
  beforeOrderLink?: () => void;
}

@Injectable()
export class FactoryRequirementsService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(FactoryRepository) private readonly repo: FactoryRepository,
    @Inject(DepartmentRepository) private readonly departments: DepartmentRepository,
    @Inject(AppointmentRepository) private readonly appointments: AppointmentRepository,
    @Inject(SandboxRepository) private readonly sandboxes: SandboxRepository,
    @Inject(EmployeeEligibility) private readonly eligibility: EmployeeEligibility,
    @Inject(AccessStore) private readonly accessStore: AccessStore,
    @Inject(EffectiveAccessService) private readonly effectiveAccess: EffectiveAccessService,
    @Inject(MissionsService) private readonly missions: MissionsService,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Idempotency) private readonly idempotency: Idempotency,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(DeliveryStanding) private readonly standing: DeliveryStanding,
    @Inject(PullRequestRecord) private readonly pullRequests: PullRequestRecord,
    @Optional() @Inject(FactoryProvisioningService) private readonly provisioning: FactoryProvisioningService | null = null,
    @Optional() @Inject(FACTORY_TRANSFER_FAULT) private readonly fault: FactoryTransferFault | null = null,
  ) {}

  // ---- project bindings --------------------------------------------------------------------------------------------

  listBindings(orbitId: string): Promise<ProjectBindingView[]> {
    return this.repo.listBindings(orbitId);
  }

  async getBinding(orbitId: string, id: string): Promise<ProjectBindingView> {
    const b = isWorkforceId(id) ? await this.repo.getBinding(orbitId, id) : null;
    if (b === null) throw missing("Project binding");
    return b;
  }

  async createBinding(actor: Actor, body: unknown): Promise<ProjectBindingView> {
    assertPerson(actor, "creates a Software Factory project binding");
    const req = accepted(checkCreateProjectBinding(body));
    const orbitId = actor.command.orbitId;
    const id = randomUUID();
    return this.governance.command(actor, "factory.binding.create", id, async () => {
      await this.governance.authorize(actor, "factory.manage", orbitId, { account: orbitId });
      await this.assertRepositoriesRegistered(orbitId, req.config);
      const digest = computeBindingDigest(req.config, sha256);
      const created = await this.repo.insertBinding(orbitId, id, req.name, digest, req.config, actor.command.actor, new Date().toISOString());
      await this.outbox.touched(orbitId, ["roster"]);
      await this.governance.recorded(actor, "factory.binding.create", "project_binding", id, 1, `${req.name} (${digest.slice(0, 12)})`);
      return created;
    });
  }

  async updateBinding(actor: Actor, id: string, body: unknown, expectedVersion: number): Promise<ProjectBindingView> {
    assertPerson(actor, "updates a Software Factory project binding");
    const req = accepted(checkUpdateProjectBinding(body));
    const orbitId = actor.command.orbitId;
    return this.governance.command(actor, "factory.binding.update", id, async () => {
      await this.governance.authorize(actor, "factory.manage", orbitId, { account: orbitId });
      const current = isWorkforceId(id) ? await this.repo.getBinding(orbitId, id, true) : null;
      if (current === null || current.archived) throw missing("Project binding");
      if (current.version !== expectedVersion) throw stale("This project binding changed since it was read.");
      const nextConfig = req.config ?? current.config;
      await this.assertRepositoriesRegistered(orbitId, nextConfig);
      const nextName = req.name ?? current.name;
      const digest = computeBindingDigest(nextConfig, sha256);
      const updated = await this.repo.updateBinding(orbitId, id, nextName, digest, nextConfig, actor.command.actor, new Date().toISOString(), expectedVersion);
      await this.standing.projectChanged(orbitId, id);
      // What waits to be begun is held to the project as it is now, at once: what it lets go no longer ends here, and does not
      // come back when it is let go again.
      if (digest !== current.digest) await this.pullRequests.lookAgain(orbitId);
      await this.outbox.touched(orbitId, ["roster", "missions", "inbox"]);
      await this.governance.recorded(actor, "factory.binding.update", "project_binding", id, updated.version, `${nextName} rev ${updated.revision} (${digest.slice(0, 12)})`);
      return updated;
    });
  }

  // ---- requirements & immutable revisions --------------------------------------------------------------------------

  listRequirements(orbitId: string): Promise<FactoryRequirementView[]> {
    return this.repo.listRequirements(orbitId);
  }

  async getRequirement(orbitId: string, id: string): Promise<FactoryRequirementView> {
    const r = isWorkforceId(id) ? await this.repo.getRequirement(orbitId, id) : null;
    if (r === null) throw missing("Requirement");
    return r;
  }

  async draftRequirement(actor: Actor, body: unknown): Promise<FactoryRequirementView> {
    assertPerson(actor, "drafts a Software Factory requirement");
    const req = accepted(checkFactoryRequirementDraft(body));
    const orbitId = actor.command.orbitId;
    const reqId = randomUUID();
    const revId = randomUUID();
    return this.governance.command(actor, "factory.requirement.draft", reqId, async () => {
      await this.governance.authorize(actor, "factory.manage", orbitId, { account: orbitId });
      await this.assertDraftReferences(orbitId, req);
      const digest = computeRequirementDigest({ formatRevision: FACTORY_DIGEST_FORMAT_VERSION, ...req }, sha256);
      const at = new Date().toISOString();
      const created = await this.repo.insertRequirement(orbitId, reqId, {
        id: revId,
        orbitId,
        requirementId: reqId,
        revisionNo: 1,
        formatRevision: FACTORY_DIGEST_FORMAT_VERSION,
        digest,
        ...req,
        createdBy: actor.command.actor,
        createdAt: at,
      });
      await this.governance.recorded(actor, "factory.requirement.draft", "factory_requirement", reqId, 1, `rev 1 (${digest.slice(0, 12)})`);
      return created;
    });
  }

  async addRevision(actor: Actor, requirementId: string, body: unknown, expectedVersion: number): Promise<FactoryRequirementView> {
    assertPerson(actor, "revises a Software Factory requirement");
    const req = accepted(checkFactoryRequirementDraft(body));
    const orbitId = actor.command.orbitId;
    const revId = randomUUID();
    return this.governance.command(actor, "factory.requirement.revise", requirementId, async () => {
      await this.governance.authorize(actor, "factory.manage", orbitId, { account: orbitId });
      const current = isWorkforceId(requirementId) ? await this.repo.getRequirement(orbitId, requirementId, true) : null;
      if (current === null) throw missing("Requirement");
      if (current.version !== expectedVersion) throw stale("This requirement changed since it was read.");
      await this.assertDraftReferences(orbitId, req);
      const nextRevNo = current.revisionNo + 1;
      const digest = computeRequirementDigest({ formatRevision: FACTORY_DIGEST_FORMAT_VERSION, ...req }, sha256);
      const at = new Date().toISOString();
      await this.repo.supersedeRevisions(orbitId, requirementId);
      await this.repo.insertRevision({
        id: revId,
        orbitId,
        requirementId,
        revisionNo: nextRevNo,
        formatRevision: FACTORY_DIGEST_FORMAT_VERSION,
        digest,
        ...req,
        createdBy: actor.command.actor,
        createdAt: at,
      });
      const v = await this.repo.advanceRequirementRevision(orbitId, requirementId, revId, nextRevNo, at, expectedVersion);
      await this.governance.recorded(actor, "factory.requirement.revise", "factory_requirement", requirementId, v, `rev ${nextRevNo} (${digest.slice(0, 12)})`);
      return (await this.repo.getRequirement(orbitId, requirementId)) as FactoryRequirementView;
    });
  }

  // POST /api/factory/requirements/:id/accept — confirms an exact revision; creates ZERO orders, missions, or runs.
  async acceptRequirement(actor: Actor, requirementId: string, body: unknown, expectedVersion: number): Promise<FactoryRequirementView> {
    assertPerson(actor, "accepts a Software Factory requirement");
    const req = accepted(checkFactoryAcceptRequirement(body));
    const orbitId = actor.command.orbitId;
    return this.governance.command(actor, "factory.requirement.accept", requirementId, async () => {
      await this.governance.authorize(actor, "factory.manage", orbitId, { account: orbitId });
      const current = isWorkforceId(requirementId) ? await this.repo.getRequirement(orbitId, requirementId, true) : null;
      if (current === null) throw missing("Requirement");
      if (current.version !== expectedVersion) throw stale("This requirement changed since it was read.");
      if (current.revisionId !== req.revisionId || current.digest !== req.digest) {
        throw conflictWith("stale_requirement_digest", "The requirement revision or digest changed since you reviewed it: load the latest revision.");
      }
      await this.assertEvidenceAccessible(orbitId, current.current.sourceRecordIds, false);
      const at = new Date().toISOString();
      const v = await this.repo.acceptRequirementRevision(orbitId, requirementId, req.revisionId, actor.command.actor, req.note, at, expectedVersion);
      await this.outbox.append(actor.command, [
        { type: "FactoryRequirementAccepted", aggregateType: "factory_requirement", aggregateId: requirementId, aggregateVersion: v, payload: { revisionId: req.revisionId, digest: req.digest } },
      ]);
      await this.governance.recorded(actor, "factory.requirement.accept", "factory_requirement", requirementId, v, `accepted rev ${current.revisionNo} (${req.digest.slice(0, 12)})`);
      return (await this.repo.getRequirement(orbitId, requirementId)) as FactoryRequirementView;
    });
  }

  // ---- exactly-once transactional transfer (ADR 0065 §6) -----------------------------------------------------------

  async transfer(actor: Actor, requirementId: string, body: unknown, key: unknown, expectedVersion: number): Promise<StoredAnswer> {
    assertPerson(actor, "authorizes a Software Factory transfer");
    if (!isIdempotencyKey(key)) {
      throw invalid("idempotency_key_required", "Send an Idempotency-Key header (8-128 safe characters) with every Software Factory transfer.");
    }
    const req = accepted(checkFactoryTransfer(body));
    const orbitId = actor.command.orbitId;
    const scope: IdempotencyScope = { orbitId, actor: actor.command.actor, operation: "factory.transfer", key };
    const canonicalRequest = { requirementId, expectedVersion, ...req };
    // What its project's connectors say of the repositories is asked before the transfer holds anything.
    const against = await this.missions.connectorRefusals(scope, await this.boundRepositories(orbitId, requirementId, req));

    return this.governance.command(actor, "factory.transfer", requirementId, async () => {
      // 1. Current authorization & account visibility BEFORE returning any stored idempotent answer.
      if (actor.owner === null) throw refused("owner_required", "Only the account's owner can authorize a Software Factory transfer.");
      await this.governance.authorize(actor, "factory.transfer", requirementId, {
        requirement: requirementId,
        revision: req.revisionId,
        transferDigest: req.requirementDigest,
      });

      const prior = await this.idempotency.begin(scope, canonicalRequest);
      if (prior !== null) return prior;

      // 2. Serialize competing transfers on the immutable source revision row.
      const requirement = isWorkforceId(requirementId) ? await this.repo.getRequirement(orbitId, requirementId, true) : null;
      if (requirement === null) throw missing("Requirement");
      const revision = await this.repo.lockRevision(orbitId, requirementId, req.revisionId);
      if (revision === null) throw missing("Requirement revision");
      if (requirement.version !== expectedVersion) {
        throw stale("This requirement changed since it was read: reload the latest version before transferring.");
      }
      if (revision.state !== "accepted") {
        throw conflictWith("requirement_not_accepted", "Accept this exact requirement revision before transferring it to Software Factory.");
      }
      if (revision.digest !== req.requirementDigest) {
        throw conflictWith("stale_requirement_digest", "The requirement digest does not match the accepted revision.");
      }
      const existingOrder = await this.repo.orderForRevision(orbitId, revision.id);
      if (existingOrder !== null) {
        throw conflictWith("already_transferred", "This accepted requirement revision has already been transferred to Software Factory.", { orderId: existingOrder });
      }

      // 3. A target that cannot be reached is refused now, and never lowered: nothing here carries out what it asks for, or
      //    the account's live policy denies its production deployment.
      const targets = await this.provisioning?.targetsFor(orbitId);
      const shut = targets?.closed.find((c) => c.target === req.deliveryTarget);
      if (targets !== undefined && shut !== undefined) {
        const why = shut.by === "policy" ? "this account's policy denies deployments to production" : "nothing on this installation carries out what it asks for outside Orbit Web";
        throw conflictWith("delivery_target_not_supported", `Work cannot be given as ${req.deliveryTarget} here: ${why}. Give it as one of ${targets.supported.join(", ")}.`, { deliveryTarget: req.deliveryTarget, supportedTargets: targets.supported, closedBy: shut.by });
      }

      // 4. Revalidate accepted source evidence live (Records publication complete & not restricted).
      await this.assertEvidenceAccessible(orbitId, revision.sourceRecordIds, true);

      // 5. Revalidate live Software Factory readiness, consent, sandbox, and manager slot/appointment.
      const dept = await this.departments.findBySystemKind(orbitId, FACTORY_SYSTEM_KIND, "share");
      const pos = await this.repo.position(orbitId, true);
      if (dept === null || dept.archivedAt !== null || pos === null) {
        throw conflictWith("factory_unprovisioned", "Software Factory is turned off: enable Software Factory before transferring a requirement.");
      }
      if (pos.suspendedAt !== null) throw conflictWith("factory_suspended", pos.suspendedReason ?? "Software Factory is suspended by the owner.");
      if (pos.employeeId === null) throw conflictWith("engineer_not_configured", "Configure the Software Factory Engineer before transferring work.");
      if (pos.consentGrantedAt === null) throw conflictWith("consent_required", "Owner consent is required for the Software Factory Engineer.");

      const appt = await this.appointments.incumbent(orbitId, { role: "manager", departmentId: dept.id });
      if (appt === null || appt.data.state !== "active" || appt.data.employeeId !== pos.employeeId) {
        throw conflictWith("factory_appointment_invalid", "The Software Factory Engineer does not hold an active manager appointment.");
      }
      if (
        req.expectedAssignee.employeeId !== pos.employeeId ||
        req.expectedAssignee.appointmentId !== appt.id ||
        req.expectedAssignee.appointmentRevision !== appt.data.slotRevision
      ) {
        throw conflictWith("target_changed", "The Software Factory Engineer or manager appointment changed since your preview: refresh and confirm again.", {
          current: { employeeId: pos.employeeId, appointmentId: appt.id, appointmentRevision: appt.data.slotRevision },
        });
      }

      const sandbox = await this.sandboxes.ofEmployee(orbitId, pos.employeeId);
      if (sandbox === null || sandbox.state !== "READY") {
        throw conflictWith("sandbox_not_ready", `The Software Factory Engineer's sandbox is ${sandbox?.state ?? "missing"}: wait until READY before transferring.`);
      }
      const el = await this.eligibility.of(orbitId, pos.employeeId, false);
      if (el === null || !el.eligible) {
        throw conflictWith("employee_ineligible", el?.reason ?? "The Software Factory Engineer is not currently eligible to execute.");
      }

      // 6. Revalidate project binding live (revision, digest, export policy, repository access).
      const bindingId = req.projectBindingId ?? revision.projectBindingId;
      let binding: ProjectBindingView | null = null;
      const missionRepos: MissionRepositoryRequest[] = [];
      if (bindingId !== null) {
        binding = await this.repo.getBinding(orbitId, bindingId);
        if (binding === null || binding.archived) throw conflictWith("project_binding_missing", "The bound project configuration no longer exists or was archived.");
        if (req.bindingRevision !== binding.revision || req.bindingDigest !== binding.digest) {
          throw conflictWith("stale_project_binding", "The project binding changed since your preview: reload and confirm the latest binding revision.", {
            currentRevision: binding.revision,
            currentDigest: binding.digest,
          });
        }
        if (!binding.config.dataExportPolicy.allowedProviders.includes(el.execution.runtime)) {
          throw refused("export_policy_denied", `Project binding "${binding.name}" does not permit data export to runtime "${el.execution.runtime}".`);
        }
        const empAccess = await this.effectiveAccess.ofEmployee(orbitId, pos.employeeId);
        for (const repoId of binding.config.allowedRepositoryIds) {
          const entry = empAccess?.map.repositories.find((r) => r.entry.id === repoId);
          if (entry === undefined || !readable(entry.access)) {
            throw refused("repository_not_granted", `The Software Factory Engineer does not currently hold read access to bound repository ${repoId}.`);
          }
          missionRepos.push({
            source: entry.entry.source,
            id: entry.entry.externalId,
            branch: binding.config.baseBranches[0] ?? entry.entry.defaultBranch,
          });
        }
      }

      // What is to come to a pull request is held to what a project asks of one: which repositories, which checks.
      const prTarget = req.deliveryTarget !== "LOCAL_VERIFIED";
      if (prTarget && binding === null) {
        throw conflictWith("project_binding_required", `A ${req.deliveryTarget} delivery is held to the checks its project requires: name a project binding, or transfer it as LOCAL_VERIFIED.`);
      }

      // 7. Compute frozen target spec and transfer digest.
      const spec = targetSpecification(req.deliveryTarget);
      const transferDigest = computeTransferDigest(
        {
          requirementDigest: revision.digest,
          projectBindingId: binding?.id ?? null,
          bindingRevision: binding?.revision ?? null,
          bindingDigest: binding?.digest ?? null,
          deliveryTarget: req.deliveryTarget,
          mandatoryChecks: spec.mandatoryChecks,
          excludedStages: spec.excludedStages,
          priority: req.priority,
          deadline: req.deadline,
          workOrderCpuCeilingMillis: req.workOrderCpuCeilingMillis,
          workOrderMemoryCeilingMiB: req.workOrderMemoryCeilingMiB,
        },
        sha256,
      );

      const orderId = randomUUID();
      const transferDecisionId = randomUUID();
      const at = new Date().toISOString();

      // 8. Invoke MissionsService.create inside the SAME transaction under an unforgeable transaction-scoped proof.
      const origin: MissionOrigin =
        revision.sourceKind === "ceo_research" && revision.conversationId !== null
          ? { kind: "ceo_chat", conversationId: revision.conversationId }
          : { kind: "person" };

      const missionTitle = `Factory: ${revision.objective.slice(0, 100)}`;
      const lifecycleGuidance = [
        "",
        "Mandatory Governed Software Factory Lifecycle (enforced server-side across Claude Code, Codex, and Antigravity):",
        "1. DISCOVERY (Full Orbit Plugin pre-configured): Inspect the cloned repository under /work/repos/<name>. Full Orbit Plugin is pre-approved and available via `orbit_engine_exec` (`engine.architecture.ensure`, `engine.intelligence.ensure`, `engine.runtime.discover`, `engine.context.for_task`, version `1.0.0`, `cwd: /work/repos/<name>`), `orbit_plugin_run` (any of the 58 CLI scripts in `/opt/orbit/plugin/cli/`), `orbit_engine_skill` (29 skills), `orbit_engine_agent` (20 agents), and `shell` (`ORBIT_PLUGIN_DIR=/opt/orbit/plugin`, `ORBIT_STORE_DIR=/work/.orbit`). Read the repository's own docs (`AGENTS.md`, `CODING_STANDARDS.md`, `package.json`, existing apps/modules/tests) and record `OBSERVED` codebase facts via `factory_record_evidence`, then call `factory_advance_stage(stage='DISCOVERY')`.",
        "2. DESIGN (Codebase-First Integration): Integrate directly into the repository's existing applications, framework, modules, routes, and test suites — NEVER create loose standalone root HTML/JS files inside an existing web/API monorepo unless explicitly requested. Record a concise `repo.design` evidence entry mapping each Acceptance Criterion to real files/modules in the repo, then call `factory_advance_stage(stage='DESIGN')`.",
        "3. IMPLEMENTATION: Call `factory_advance_stage(stage='IMPLEMENTATION')`. Create and work on a dedicated feature branch inside `/work/repos/<name>` (never commit to the default/protected branch). Install dependencies cleanly if needed, implement the full design + automated tests matching the repo's real test runner, and commit cleanly so `git status` is clean.",
        "4. VERIFICATION & BOUNDED REPAIR (Mandatory before PR/Handoff): Call `factory_verify_candidate` naming `repositoryLeaf`, `baseBranch`, `headBranch`, and real `checks` covering the repository's build/typecheck AND automated tests. Orbit Web executes every check on a clean `git archive` checkout and signs server-HMAC `PASS` receipts. If any check fails, repair the defect, commit cleanly, and re-run `factory_verify_candidate` until `verdict === 'PASS'` and stage advances to `CANDIDATE`.",
        ...(prTarget
          ? [
              "5. PULL REQUEST (only after `factory_verify_candidate` returned `PASS` on your final commit): Call `github_create_pull_request` (or `azure_devops_create_pull_request`) once, with `repositoryLeaf`, `headBranch` (the name of a branch that is not there yet), `baseBranch`, `title`, `body`, and `commitMessage`. Orbit Web reads your committed change from the clone, checks that it makes exactly the tree that was verified on the very commit it was verified on, and pins it. It makes the branch and opens the pull request itself: at once where the account's policy and the project let it, otherwise when the owner approves. You never push, and you do not wait for the approval: `factory_order_status` says where the pull request stands. If the base branch moved, fetch it (`git fetch managed`), merge `upstream/<base>` into your branch, and run `factory_verify_candidate` again: what was verified on an older base cannot be proposed. Once it is open, the repository's own checks run on it at its provider: the project names which of them have to pass there (`factory_order_status` lists them), so run what they run before you verify.",
              "6. VERIFIED DELIVERY WITH TEST EVIDENCE: Write the required deliverables into `/output` and call `submit_handoff` with a clear structured summary covering: (a) **Test & Verification Evidence** — exact build/typecheck/test commands executed, pass/fail/skip counts, verified commit & candidate tree SHA, and AC-by-AC verification results; and (b) **For the reviewer** — `headBranch -> baseBranch` and what to look at first. Orbit Web attaches the signed verification, where the pull request stands (its address, or that it waits for the owner's approval) and what its required checks came to by itself; no `diagnostic_only` is needed once it was proposed. You do not wait for a check that is still running: Orbit Web reads it, and the owner accepts nothing before it passed. If one failed already, mend it: a new commit, `factory_verify_candidate` again, and a pull request of its own on a new branch.",
            ]
          : [
              "5. VERIFIED LOCAL DELIVERY WITH TEST EVIDENCE: Do NOT push or propose remote PRs (`LOCAL_VERIFIED`). Write the required deliverables into `/output` and call `submit_handoff` once `factory_verify_candidate` returns `PASS`, clearly documenting the exact test commands run, pass/fail/skip counts, verified branch/commit/candidate tree SHA, and AC-by-AC test proof.",
            ]),
      ];
      const referencedRecords = await this.loadTransferredRecordSummaries(orbitId, revision.sourceRecordIds);
      const missionGoal = composeFactoryMissionGoal({
        headerLines: [
          `Software Work Order ${orderId}`,
          `Requirement Digest: ${revision.digest}`,
          `Transfer Digest: ${transferDigest}`,
          `Delivery Target: ${req.deliveryTarget}`,
        ],
        objective: revision.objective,
        detailLines: [
          ...(revision.acceptanceCriteria.length > 0 ? ["", "Acceptance Criteria:", ...revision.acceptanceCriteria.map((c) => `- ${c.id}: ${c.description}`)] : []),
          ...(revision.functionalRequirements.length > 0 ? ["", "Functional Requirements:", ...revision.functionalRequirements.map((x) => `- ${x}`)] : []),
          ...(revision.constraints.length > 0 ? ["", "Constraints:", ...revision.constraints.map((x) => `- ${x}`)] : []),
          ...(revision.exclusions.length > 0 ? ["", "Exclusions:", ...revision.exclusions.map((x) => `- ${x}`)] : []),
        ],
        referencedRecords,
        lifecycleGuidance,
      });

      const missionAcceptanceCriteria = revision.acceptanceCriteria.slice(0, 20).map((c) => {
        const line = `${c.id}: ${c.description}`;
        return line.length <= 190 ? line : `${line.slice(0, 187)}...`;
      });

      const internalKey = `factory-order:${orderId}`;
      const missionAnswer = await runWithFactoryTransfer(
        {
          accountId: orbitId,
          departmentId: dept.id,
          employeeId: pos.employeeId,
          orderId,
          transferDecisionId,
          transferDigest,
          requirementDigest: revision.digest,
        },
        () =>
          this.missions.create(
            actor,
            {
              title: missionTitle,
              goal: missionGoal,
              target: { kind: "department", departmentId: dept.id },
              expectedAssignee: req.expectedAssignee,
              acceptanceMode: "owner_review",
              whenBusy: "enqueue",
              priority: req.priority,
              deadline: req.deadline,
              deliverables: revision.deliverables,
              acceptanceCriteria: missionAcceptanceCriteria,
              ...(missionRepos.length > 0 ? { repositories: missionRepos } : {}),
            },
            internalKey,
            origin,
            null,
            null,
            against,
          ),
      );

      if (missionAnswer.status !== 201 && missionAnswer.status !== 202) {
        throw conflictWith("factory_mission_refused", "Software Factory mission creation did not succeed; transaction rolled back.");
      }
      const acceptedMission = missionAnswer.body as MissionAccepted;
      if (acceptedMission.employeeId !== pos.employeeId) {
        throw conflictWith("target_changed", "Mission was not bound to the verified Software Factory Engineer.");
      }

      // Optional test-only fault injection point (Scenario Q: verify complete rollback with zero orphans).
      this.fault?.beforeOrderLink?.();

      // 9. Persist transfer decision + order atomically with both sides linked.
      await this.repo.insertTransferDecision({
        id: transferDecisionId,
        orbitId,
        requirementId,
        sourceRevisionId: revision.id,
        requirementDigest: revision.digest,
        transferDigest,
        projectBindingId: binding?.id ?? null,
        bindingRevision: binding?.revision ?? null,
        bindingDigest: binding?.digest ?? null,
        deliveryTarget: req.deliveryTarget,
        mandatoryChecks: spec.mandatoryChecks,
        excludedStages: spec.excludedStages,
        departmentId: dept.id,
        employeeId: pos.employeeId,
        appointmentId: appt.id,
        appointmentRevision: appt.data.slotRevision,
        ownerActor: actor.command.actor,
        confirmedAt: at,
        note: req.note,
      });

      await this.repo.insertOrder({
        id: orderId,
        orbitId,
        requirementId,
        sourceRevisionId: revision.id,
        transferDecisionId,
        missionId: acceptedMission.missionId,
        rootAssignmentId: acceptedMission.assignmentId,
        departmentId: dept.id,
        employeeId: pos.employeeId,
        projectBindingId: binding?.id ?? null,
        bindingRevision: binding?.revision ?? null,
        deliveryTarget: req.deliveryTarget,
        requirementDigest: revision.digest,
        transferDigest,
        mandatoryChecks: spec.mandatoryChecks,
        excludedStages: spec.excludedStages,
        workOrderCpuCeilingMillis: req.workOrderCpuCeilingMillis,
        workOrderMemoryCeilingMiB: req.workOrderMemoryCeilingMiB,
        createdBy: actor.command.actor,
        at,
      });

      const order = (await this.repo.getOrder(orbitId, orderId)) as FactoryOrderView;
      await this.outbox.append(actor.command, [
        {
          type: "FactoryOrderAuthorized",
          aggregateType: "factory_order",
          aggregateId: orderId,
          aggregateVersion: 1,
          payload: {
            requirementId,
            revisionId: revision.id,
            missionId: acceptedMission.missionId,
            assignmentId: acceptedMission.assignmentId,
            deliveryTarget: req.deliveryTarget,
            transferDigest,
          },
        },
      ]);
      await this.outbox.touched(orbitId, ["roster", "missions"], acceptedMission.missionId);
      await this.governance.recorded(
        actor,
        "factory.transfer",
        "factory_order",
        orderId,
        1,
        `transferred rev ${revision.revisionNo} (${transferDigest.slice(0, 12)}) -> mission ${acceptedMission.missionId} (${req.deliveryTarget})`,
      );

      const result: FactoryTransferResult = {
        order,
        missionId: acceptedMission.missionId,
        assignmentId: acceptedMission.assignmentId,
        state: acceptedMission.state,
        transferDecisionId,
        transferDigest,
        requirementDigest: revision.digest,
      };
      const answer: StoredAnswer = { status: missionAnswer.status, body: result };
      await this.idempotency.complete(scope, canonicalRequest, answer);
      return answer;
    });
  }

  // The repositories of the project a transfer names, as their connectors know them. The transfer reads the project again
  // itself, and is refused where that is not what the person was shown.
  private async boundRepositories(orbitId: string, requirementId: string, req: FactoryTransferRequest): Promise<MissionRepositoryRequest[]> {
    const requirement = isWorkforceId(requirementId) ? await this.repo.getRequirement(orbitId, requirementId) : null;
    const bindingId = requirement?.revisionId === req.revisionId ? (req.projectBindingId ?? requirement.current.projectBindingId) : null;
    const binding = bindingId === null ? null : await this.repo.getBinding(orbitId, bindingId);
    if (binding === null) return [];
    const bound = new Set(binding.config.allowedRepositoryIds);
    return (await this.accessStore.catalog(orbitId)).filter((c) => bound.has(c.id)).map((c) => ({ source: c.source, id: c.externalId, branch: null }));
  }

  // ---- orders ------------------------------------------------------------------------------------------------------

  // `mission`: the page of a mission asks whether it is a work order's, and is answered with that one or none.
  async listOrders(orbitId: string, mission?: unknown): Promise<FactoryOrderView[]> {
    const missionId = idFilter(mission);
    return missionId === false ? [] : this.repo.listOrders(orbitId, missionId);
  }

  async getOrder(orbitId: string, orderId: string): Promise<FactoryOrderView> {
    const order = isWorkforceId(orderId) ? await this.repo.getOrder(orbitId, orderId) : null;
    if (order === null) throw missing("Software Factory order");
    return order;
  }

  // ---- reference & evidence validation helpers ---------------------------------------------------------------------

  // Each repository it names is one of the company's, and each check it requires is one its repository's provider runs.
  private async assertRepositoriesRegistered(orbitId: string, { allowedRepositoryIds, requiredWorkflows }: ProjectBindingConfig): Promise<void> {
    if (allowedRepositoryIds.length === 0) return;
    const known = new Map((await this.accessStore.catalog(orbitId)).flatMap((c) => (c.archivedAt === null ? [[c.id, c] as const] : [])));
    const unknown = allowedRepositoryIds.filter((id) => !known.has(id));
    if (unknown.length > 0) {
      throw conflictWith("repository_not_registered", `Project binding references unregistered or archived repository id(s): ${unknown.join(", ")}.`);
    }
    for (const w of requiredWorkflows) {
      const repository = known.get(w.repositoryId);
      if (repository !== undefined && FACTORY_CHECK_PROVIDER_OF[repository.source] !== w.provider) {
        throw invalid("workflow_of_another_provider", `The required check "${w.name}" is of ${w.provider}, and ${repository.fullName} is checked by ${FACTORY_CHECK_PROVIDER_OF[repository.source]}.`);
      }
    }
  }

  private async assertDraftReferences(
    orbitId: string,
    req: { conversationId: string | null; proposalId: string | null; projectBindingId: string | null; sourceRecordIds: readonly string[] },
  ): Promise<void> {
    if (req.projectBindingId !== null) {
      const b = await this.repo.getBinding(orbitId, req.projectBindingId);
      if (b === null || b.archived) throw missing("Project binding");
    }
    if (req.conversationId !== null) {
      const c = await this.db.one("SELECT 1 AS x FROM executive.conversations WHERE account_id = $1 AND id = $2", [orbitId, req.conversationId]);
      if (c === null) throw missing("Conversation");
    }
    if (req.proposalId !== null) {
      const p = await this.db.one("SELECT 1 AS x FROM executive.messages WHERE account_id = $1 AND id = $2", [orbitId, req.proposalId]);
      if (p === null) throw missing("Proposal message");
    }
    if (req.sourceRecordIds.length > 0) {
      await this.assertEvidenceAccessible(orbitId, req.sourceRecordIds, false);
    }
  }

  // Revalidates every cited company/department record live: must belong to this account, must not be restricted,
  // and (when `requirePublished` is true at transfer time) must have completed Records publication.
  private async assertEvidenceAccessible(orbitId: string, recordIds: readonly string[], requirePublished: boolean): Promise<void> {
    if (recordIds.length === 0) return;
    const rows = await this.db.query(
      "SELECT id, classification, publication FROM records.documents WHERE account_id = $1 AND id = ANY($2::uuid[])",
      [orbitId, [...new Set(recordIds)]],
    );
    const byId = new Map(rows.map((r) => [String(r.id), { classification: String(r.classification), publication: String(r.publication) }]));
    for (const id of recordIds) {
      const row = byId.get(id);
      if (row === undefined) {
        throw conflictWith("source_evidence_unavailable", `Referenced record ${id} is not available in this account.`);
      }
      if (row.classification === "restricted") {
        throw refused("source_evidence_restricted", `Referenced record ${id} is classified as restricted and cannot be transferred into Software Factory.`);
      }
      if (requirePublished && row.publication !== "published") {
        throw conflictWith("records_publication_pending", `Mandatory Records publication for ${id} is currently "${row.publication}": transfer stays unavailable until published.`);
      }
    }
  }

  private async loadTransferredRecordSummaries(orbitId: string, recordIds: readonly string[]): Promise<TransferredRecordSummary[]> {
    const uniqueIds = normalizeTransferredRecordIds(recordIds);
    if (uniqueIds.length === 0) return [];
    const docs = await this.db.query(
      `SELECT id, scope, handoff_id, title, summary, excerpt
         FROM records.documents
        WHERE account_id = $1 AND id = ANY($2::uuid[]) AND publication = 'published' AND classification <> 'restricted'`,
      [orbitId, uniqueIds],
    );
    if (docs.length === 0) return [];
    const uniqueDocs = selectUniqueTransferredRecords(
      uniqueIds,
      docs.map((d) => ({
        id: String(d.id),
        scope: String(d.scope ?? "department"),
        handoffId: String(d.handoff_id),
        title: String(d.title),
        summary: String(d.summary ?? ""),
        excerpt: d.excerpt === null || d.excerpt === undefined ? null : String(d.excerpt),
      })),
    );
    const files = await this.db.query(
      `SELECT document_id, name
         FROM records.files
        WHERE account_id = $1 AND document_id = ANY($2::uuid[])
        ORDER BY name, id`,
      [orbitId, uniqueDocs.map((d) => d.id)],
    );
    const filesByDoc = new Map<string, string[]>();
    for (const f of files) {
      const id = String(f.document_id);
      const list = filesByDoc.get(id) ?? [];
      list.push(String(f.name));
      filesByDoc.set(id, list);
    }
    return uniqueDocs.map((d) => ({
      id: d.id,
      handoffId: d.handoffId,
      scope: d.scope,
      title: d.title,
      summary: d.summary,
      excerpt: d.excerpt,
      fileNames: filesByDoc.get(d.id) ?? [],
    }));
  }
}
