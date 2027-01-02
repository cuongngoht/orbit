// SOFTWARE FACTORY WORKFLOW & VERIFICATION TOOLS (Factory context, application; ADR 0065 §§10, 13, 14):
// Run-scoped toolset exposed through `orbit_tools` ONLY for active Software Factory work orders — identically across
// Claude Code, OpenAI Codex, and Google Antigravity (AGY).
//
// Enforces the real engineering lifecycle:
//   INTAKE -> DISCOVERY (OBSERVED codebase evidence) -> DESIGN -> IMPLEMENTATION -> VERIFICATION (control-plane
//   `factory_verify_candidate` on clean git archive) -> BOUNDED_REPAIR (on failure) -> CANDIDATE -> PR_AND_CI -> DELIVERY
//
// Invariants:
// - Agents can record OBSERVED/INFERRED/UNKNOWN/BLOCKED evidence, NEVER VERIFIED (reserved for the control-plane verifier).
// - Agents cannot manually jump to VERIFICATION, CANDIDATE, or PR_AND_CI.
// - Only `factory_verify_candidate` (executed by FactoryVerifierService in a clean archive checkout) issues signed PASS receipts.
import { Inject, Injectable } from "@nestjs/common";
import { EVIDENCE_CLASSIFICATIONS, type EvidenceClassification, type FactoryPullRequestStatus, type FactoryStage } from "@orbit-web/contracts";
import type { GovernanceContext } from "../../../modules/auth/principal.js";
import type { ConnectorTools, RunToolScope } from "../../execution/application/connector-tools.port.js";
import type { ToolAnswer, ToolSpec } from "../../execution/application/tools.service.js";
import { systemActor } from "../../shared/application/commands.js";
import { checksInWords } from "../domain/delivery-way.js";
import { FactoryRepository } from "../infrastructure/factory.repository.js";
import { FactoryOrchestratorService } from "./factory-orchestrator.service.js";
import { FactoryVerifierService } from "./factory-verifier.service.js";

export const FACTORY_ORDER_STATUS_TOOL = "factory_order_status";
export const FACTORY_RECORD_EVIDENCE_TOOL = "factory_record_evidence";
export const FACTORY_ADVANCE_STAGE_TOOL = "factory_advance_stage";
export const FACTORY_VERIFY_CANDIDATE_TOOL = "factory_verify_candidate";

const OWNED_TOOLS = new Set([
  FACTORY_ORDER_STATUS_TOOL,
  FACTORY_RECORD_EVIDENCE_TOOL,
  FACTORY_ADVANCE_STAGE_TOOL,
  FACTORY_VERIFY_CANDIDATE_TOOL,
]);

// Where a pull request stands when the engineer may propose one: there is none, or the one there was counts for nothing now.
const MAY_PROPOSE: ReadonlySet<FactoryPullRequestStatus> = new Set(["not_opened", "outdated", "failed"]);
const AGENT_ADVANCEABLE_STAGES: ReadonlySet<FactoryStage> = new Set(["DISCOVERY", "DESIGN", "IMPLEMENTATION"]);

const ORDER_STATUS_SPEC: ToolSpec = {
  name: FACTORY_ORDER_STATUS_TOOL,
  description:
    "Inspect this Software Work Order's current lifecycle stage, frozen acceptance criteria (AC-1..N), delivery target, recorded discovery/design evidence, Orbit Engine receipts, pinned candidate tree, signed verification receipts, where its pull request stands, which of the repository's own checks have to pass on it and what they came to, and exact remaining gates before PR or handoff.",
  inputSchema: {
    type: "object",
    properties: {},
    required: [],
    additionalProperties: false,
  },
};

const RECORD_EVIDENCE_SPEC: ToolSpec = {
  name: FACTORY_RECORD_EVIDENCE_TOOL,
  description:
    "Record structured Discovery or Design evidence for this Software Work Order (classification: OBSERVED, INFERRED, UNKNOWN, or BLOCKED — VERIFIED is reserved strictly for the control-plane verifier). Note: recording BLOCKED blocks the verification/PR gate until superseded by a newer OBSERVED entry with the same sourceKind (and criterionKey). Use during DISCOVERY to record real repository architecture, frameworks, existing apps/modules, and declared build/test commands, and during DESIGN to record the integration plan mapped to each Acceptance Criterion.",
  inputSchema: {
    type: "object",
    properties: {
      classification: {
        type: "string",
        enum: ["OBSERVED", "INFERRED", "UNKNOWN", "BLOCKED"],
        description: "Evidence classification (VERIFIED is refused here; only the control-plane verifier issues VERIFIED).",
      },
      sourceKind: {
        type: "string",
        description: "Short kind tag, e.g. repo.architecture, repo.build_test_config, repo.design, repo.conventions, db.schema",
      },
      summary: { type: "string", description: "Concise factual summary of what was observed or designed (max 2000 chars)." },
      criterionKey: { type: "string", description: "Optional Acceptance Criterion ID (e.g. AC-1) this evidence relates to." },
      revision: { type: "string", description: "Git commit SHA or revision observed (e.g. HEAD SHA)." },
      environment: { type: "string", description: "Where observed (default sandbox-workstation)." },
      redactedRef: { type: "string", description: "Safe pointer without secrets, e.g. repo:///work/repos/Coffee/package.json" },
    },
    required: ["classification", "sourceKind", "summary"],
    additionalProperties: false,
  },
};

const ADVANCE_STAGE_SPEC: ToolSpec = {
  name: FACTORY_ADVANCE_STAGE_TOOL,
  description:
    "Record an authoritative stage checkpoint for DISCOVERY, DESIGN, or IMPLEMENTATION. Server enforces preconditions: DESIGN requires at least one OBSERVED discovery evidence record; IMPLEMENTATION requires a DESIGN checkpoint. VERIFICATION, CANDIDATE, and PR_AND_CI cannot be set manually — they are advanced exclusively by `factory_verify_candidate` and the PR gate.",
  inputSchema: {
    type: "object",
    properties: {
      stage: { type: "string", enum: ["DISCOVERY", "DESIGN", "IMPLEMENTATION"] },
      completedStep: { type: "string", description: "Concrete summary of what was completed in this stage." },
      nextPrecondition: { type: "string", description: "Optional precondition for the next stage." },
      candidateRef: { type: "string", description: "Optional feature branch name (e.g. feat/coffee-freight-pricing)." },
    },
    required: ["stage", "completedStep"],
    additionalProperties: false,
  },
};

const VERIFY_CANDIDATE_SPEC: ToolSpec = {
  name: FACTORY_VERIFY_CANDIDATE_TOOL,
  description:
    "Run Orbit Web's control-plane independent verifier against your committed candidate on a clean `git archive` checkout inside the credential-free sandbox. Requires a clean git working tree on a non-default feature branch (or a committed Orbit Engine task id), rejects newly added `.skip` tests and shell bypass tricks, executes at least one build/typecheck check AND at least one real automated test check, signs server-HMAC PASS receipts for every Acceptance Criterion, and advances the order to CANDIDATE (or BOUNDED_REPAIR on failure). Required BEFORE calling `github_create_pull_request` or `submit_handoff`.",
  inputSchema: {
    type: "object",
    properties: {
      repositoryLeaf: { type: "string", description: "Cloned repository folder name under /work/repos/ (e.g. Coffee)" },
      baseBranch: { type: "string", description: "Base branch name (default: the branch the clone was made of)" },
      headBranch: { type: "string", description: "Feature branch name (must differ from baseBranch; ignored when orbitTaskId is used)" },
      orbitTaskId: { type: "string", description: "Optional Orbit Engine task id (tsk-<12 hex>) when the commit lives in Orbit Engine's delivery/ store" },
      checks: {
        type: "array",
        description: "Ordered build, typecheck, lint, and automated test checks to run on the clean git archive checkout (at least 1 build/typecheck AND 1 test check required).",
        items: {
          type: "object",
          properties: {
            name: { type: "string", description: "Short unique check name (e.g. api-build, api-jest, web-contracts)" },
            kind: {
              type: "string",
              enum: ["build", "typecheck", "lint", "unit_test", "integration_test", "contract_test", "ui_test", "e2e_test"],
            },
            cwd: { type: "string", description: "Relative subdirectory inside the repository (e.g. '.', 'coffee-market-api', 'coffee-market-web')" },
            command: { type: "string", description: "Real single-line build/typecheck/lint/test command (no `|| true`, no `exit 0`, no no-op commands)" },
            timeout_seconds: { type: "integer", minimum: 10, maximum: 600 },
          },
          required: ["name", "kind", "command"],
          additionalProperties: false,
        },
      },
    },
    required: ["repositoryLeaf", "checks"],
    additionalProperties: false,
  },
};

@Injectable()
export class FactoryWorkflowToolsService implements ConnectorTools {
  constructor(
    @Inject(FactoryRepository) private readonly factory: FactoryRepository,
    @Inject(FactoryOrchestratorService) private readonly orchestrator: FactoryOrchestratorService,
    @Inject(FactoryVerifierService) private readonly verifier: FactoryVerifierService,
  ) {}

  owns(name: string): boolean {
    return OWNED_TOOLS.has(name);
  }

  async tools(orbitId: string, employeeId: string, scope?: RunToolScope): Promise<ToolSpec[]> {
    if (scope === undefined) return [];
    const order = await this.factory.orderForAssignment(orbitId, scope.assignmentId);
    if (order === null || order.employeeId !== employeeId) return [];
    const pos = await this.factory.position(orbitId);
    if (pos === null || pos.employeeId !== employeeId || pos.suspendedAt !== null) return [];
    return [ORDER_STATUS_SPEC, RECORD_EVIDENCE_SPEC, ADVANCE_STAGE_SPEC, VERIFY_CANDIDATE_SPEC];
  }

  async call(
    _ctx: GovernanceContext,
    orbitId: string,
    employeeId: string,
    name: string,
    args: Record<string, unknown>,
    scope?: RunToolScope,
  ): Promise<ToolAnswer> {
    if (!OWNED_TOOLS.has(name)) return { text: `Unknown Factory workflow tool "${name}".`, isError: true };
    if (scope === undefined) return { text: "Software Factory workflow tools require an active run scope.", isError: true };

    const order = await this.factory.orderForAssignment(orbitId, scope.assignmentId);
    if (order === null || order.employeeId !== employeeId) {
      return { text: "Software Factory workflow tools are restricted to authorized Software Factory work orders.", isError: true };
    }
    const pos = await this.factory.position(orbitId);
    if (pos === null || pos.employeeId !== employeeId) {
      return { text: "Software Factory engineer appointment is not active for this employee.", isError: true };
    }
    if (pos.suspendedAt !== null) {
      return { text: `Software Factory is suspended (${pos.suspendedReason ?? "no reason provided"}): workflow tools are closed.`, isError: true };
    }

    const actor = systemActor(orbitId, "factory-workflow-tools", `order:${order.id}:run:${scope.runId}`);

    try {
      if (name === FACTORY_ORDER_STATUS_TOOL) {
        const fullOrder = await this.factory.getOrder(orbitId, order.id);
        if (fullOrder === null) return { text: `Software Work Order ${order.id} not found.`, isError: true };
        const [criteria, evidence, checkpoints, receipts, engineReceipts, gate, project] = await Promise.all([
          this.factory.revisionCriteria(orbitId, fullOrder.sourceRevisionId),
          this.factory.listEvidence(orbitId, fullOrder.id),
          this.factory.listCheckpoints(orbitId, fullOrder.id),
          this.factory.listVerificationReceipts(orbitId, fullOrder.id),
          this.factory.listEngineReceipts(orbitId, fullOrder.id),
          this.verifier.checkOrderGate(orbitId, fullOrder.id),
          fullOrder.projectBindingId === null ? null : this.factory.getBinding(orbitId, fullOrder.projectBindingId),
        ]);
        const observedDiscoveryCount = evidence.filter((e) => e.classification === "OBSERVED").length;
        const hasDesignCheckpoint = checkpoints.some((c) => c.stage === "DESIGN");
        const latestCp = checkpoints[0] ?? null;
        const { pullRequest: pull, checks, repairs } = fullOrder.deliveryReview;
        return {
          text: JSON.stringify(
            {
              orderId: fullOrder.id,
              deliveryTarget: fullOrder.deliveryTarget,
              stage: fullOrder.stage,
              state: fullOrder.state,
              requirementDigest: fullOrder.requirementDigest,
              transferDigest: fullOrder.transferDigest,
              excludedStages: fullOrder.excludedStages,
              acceptanceCriteria: criteria,
              discoveryEvidenceCount: observedDiscoveryCount,
              hasDesignCheckpoint,
              engineReceiptsCount: engineReceipts.length,
              latestCheckpoint: latestCp
                ? {
                    stage: latestCp.stage,
                    completedStep: latestCp.completedStep,
                    candidateRef: latestCp.candidateRef,
                    baseCommit: latestCp.baseCommit,
                    candidateCommit: latestCp.candidateCommit,
                    candidateTree: latestCp.candidateTree,
                    repairCount: latestCp.repairCount,
                    waitingReason: latestCp.waitingReason,
                  }
                : null,
              verificationGate: {
                ok: gate.ok,
                verifiedCriteria: gate.verifiedCriteria,
                missingCriteria: gate.missingCriteria,
                problems: gate.problems,
              },
              receiptCount: receipts.length,
              pullRequest: { status: pull.status, target: pull.target, headBranch: pull.headBranch, baseBranch: pull.baseBranch, number: pull.number, url: pull.url, state: pull.state, reason: pull.reason },
              // What the project asks to pass where the pull request goes, and what became of it there.
              requiredChecks: {
                named: (project?.config.requiredWorkflows ?? []).map((w) => ({ name: w.name, file: w.path })),
                status: checks.status,
                said: checksInWords(checks),
                runs: checks.required.map((c) => ({ name: c.name, state: c.state, said: c.said, url: c.url, why: c.why, failed: c.failed })),
              },
              // How often the work was mended for them by itself, and whether it may be once more.
              repairs,
              readyForPullRequest:
                MAY_PROPOSE.has(pull.status) &&
                (repairs === null || repairs.over === null) &&
                observedDiscoveryCount > 0 &&
                hasDesignCheckpoint &&
                gate.ok &&
                latestCp?.candidateTree !== null &&
                latestCp?.candidateTree !== undefined,
            },
            null,
            2,
          ),
          isError: false,
        };
      }

      if (name === FACTORY_RECORD_EVIDENCE_TOOL) {
        const classification = typeof args.classification === "string" ? args.classification.trim().toUpperCase() : "";
        if (classification === "VERIFIED") {
          return {
            text: "Refused: an employee or model cannot record VERIFIED evidence directly. Use `factory_verify_candidate` so the control-plane verifier runs checks and issues VERIFIED evidence and signed receipts.",
            isError: true,
          };
        }
        if (!(EVIDENCE_CLASSIFICATIONS as readonly string[]).includes(classification)) {
          return { text: "classification must be one of OBSERVED, INFERRED, UNKNOWN, BLOCKED.", isError: true };
        }
        const sourceKind = typeof args.sourceKind === "string" ? args.sourceKind.trim() : "";
        const summary = typeof args.summary === "string" ? args.summary.trim() : "";
        if (sourceKind.length === 0 || summary.length === 0) {
          return { text: "sourceKind and summary are required non-empty strings.", isError: true };
        }
        const created = await this.orchestrator.recordEvidence(actor, order.id, {
          criterionKey: typeof args.criterionKey === "string" && args.criterionKey.trim() !== "" ? args.criterionKey.trim() : null,
          classification: classification as EvidenceClassification,
          sourceKind,
          environment: typeof args.environment === "string" && args.environment.trim() !== "" ? args.environment.trim() : "sandbox-workstation",
          revision: typeof args.revision === "string" && args.revision.trim() !== "" ? args.revision.trim() : "workspace",
          observedAt: new Date().toISOString(),
          freshnessSeconds: 86_400,
          redactedRef: typeof args.redactedRef === "string" && args.redactedRef.trim() !== "" ? args.redactedRef.trim() : `workspace://${sourceKind}`,
          summary,
          conflictWithId: null,
        });
        return {
          text: JSON.stringify({ recorded: true, evidence: created }, null, 2),
          isError: false,
        };
      }

      if (name === FACTORY_ADVANCE_STAGE_TOOL) {
        const stageRaw = typeof args.stage === "string" ? args.stage.trim().toUpperCase() : "";
        if (!AGENT_ADVANCEABLE_STAGES.has(stageRaw as FactoryStage)) {
          return {
            text: `Stage "${stageRaw || "(empty)"}" cannot be set manually via factory_advance_stage. Allowed stages here: DISCOVERY, DESIGN, IMPLEMENTATION. VERIFICATION and CANDIDATE are owned exclusively by factory_verify_candidate; PR_AND_CI is owned by the governed PR gate.`,
            isError: true,
          };
        }
        const targetStage = stageRaw as FactoryStage;
        const completedStep = typeof args.completedStep === "string" ? args.completedStep.trim() : "";
        if (completedStep.length === 0 || completedStep.length > 500) {
          return { text: "completedStep is required (1–500 characters).", isError: true };
        }

        // Enforce server-side lifecycle preconditions before advancing.
        const [evidence, checkpoints] = await Promise.all([
          this.factory.listEvidence(orbitId, order.id),
          this.factory.listCheckpoints(orbitId, order.id),
        ]);
        const hasObservedDiscovery = evidence.some((e) => e.classification === "OBSERVED");
        const hasDesign = checkpoints.some((c) => c.stage === "DESIGN") || evidence.some((e) => e.sourceKind.toLowerCase().includes("design"));

        if (targetStage === "DESIGN" && !hasObservedDiscovery) {
          return {
            text: "Cannot enter DESIGN before DISCOVERY evidence exists. Inspect the real repository structure (using orbit_engine_exec discovery commands and/or factory_record_evidence with classification=OBSERVED) first.",
            isError: true,
          };
        }
        if (targetStage === "IMPLEMENTATION" && !hasDesign) {
          return {
            text: "Cannot enter IMPLEMENTATION before DESIGN is recorded. Record your codebase integration plan mapped to acceptance criteria and call factory_advance_stage(stage='DESIGN') first.",
            isError: true,
          };
        }

        const cp = await this.orchestrator.recordCheckpoint(actor, order.id, {
          stage: targetStage,
          completedStep,
          nextPrecondition: typeof args.nextPrecondition === "string" && args.nextPrecondition.trim() !== "" ? args.nextPrecondition.trim() : null,
          candidateRef: typeof args.candidateRef === "string" && args.candidateRef.trim() !== "" ? args.candidateRef.trim() : undefined,
          fence: scope.fence,
          currentRuntime: scope.runtime,
        });
        return {
          text: JSON.stringify({ advanced: true, stage: cp.stage, checkpointId: cp.id, completedStep: cp.completedStep }, null, 2),
          isError: false,
        };
      }

      // FACTORY_VERIFY_CANDIDATE_TOOL
      const repositoryLeaf = typeof args.repositoryLeaf === "string" ? args.repositoryLeaf.trim() : "";
      const outcome = await this.verifier.verifySandboxCandidate(actor, order.id, scope, {
        repositoryLeaf,
        baseBranch: typeof args.baseBranch === "string" && args.baseBranch.trim() !== "" ? args.baseBranch.trim() : null,
        headBranch: typeof args.headBranch === "string" && args.headBranch.trim() !== "" ? args.headBranch.trim() : null,
        orbitTaskId: typeof args.orbitTaskId === "string" && args.orbitTaskId.trim() !== "" ? args.orbitTaskId.trim() : null,
        checks: args.checks,
      });
      return {
        text: JSON.stringify(
          {
            verdict: outcome.verdict,
            stage: outcome.stage,
            repositoryLeaf: outcome.repositoryLeaf,
            candidateRef: outcome.candidateRef,
            sourceCommit: outcome.sourceCommit,
            candidateCommit: outcome.candidateCommit,
            candidateTree: outcome.candidateTree,
            changedFiles: outcome.changedFiles,
            totalPassed: outcome.totalPassed,
            totalFailed: outcome.totalFailed,
            totalSkipped: outcome.totalSkipped,
            invalidatedPriorPassCount: outcome.invalidatedPriorPassCount,
            receiptIds: outcome.receipts.map((r) => r.id),
            checks: outcome.checks,
            nextAction: outcome.nextAction,
          },
          null,
          2,
        ),
        isError: outcome.verdict !== "PASS",
      };
    } catch (err) {
      return {
        text: err instanceof Error ? err.message : String(err),
        isError: true,
      };
    }
  }
}
