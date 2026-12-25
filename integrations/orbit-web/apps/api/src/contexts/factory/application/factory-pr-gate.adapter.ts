// SOFTWARE FACTORY PR GATE ADAPTER (Factory context, application; ADR 0065 §§14, 15):
// Fills EmployeeAccessModule's FactoryPrGateSlot so ConnectorBroker & ConnectorWrites enforce:
// 1. No PR on LOCAL_VERIFIED orders.
// 2. Mandatory DISCOVERY evidence + DESIGN checkpoint before PR.
// 3. Mandatory control-plane signed PASS verification receipts covering all Acceptance Criteria.
// 4. Exact git tree SHA match between the verified candidate tree and the PR patch's reconstructed tree.
// 5. Fast workspace-backed patch extraction from `/work/repos/<leaf>` (or Orbit Engine `delivery/` bare repo).
// 6. Live `PR_AND_CI` checkpoint progression on PR proposal and execution.
import { Inject, Injectable, Optional, type OnModuleInit } from "@nestjs/common";
import type { AppConfig } from "../../../config/config.js";
import { APP_CONFIG } from "../../../core/tokens.js";
import { redactSecrets } from "../../../infra/security/redact.js";
import {
  FactoryPrGateSlot,
  type FactoryPrGate,
  type FactoryPrPrecheckResult,
  type WorkspacePatchResult,
} from "../../../modules/employee-access/factory-pr-gate.port.js";
import type { RunToolScope } from "../../execution/application/connector-tools.port.js";
import { SANDBOX_PROVIDER, type SandboxProvider } from "../../execution/application/sandbox.port.js";
import { systemActor } from "../../shared/application/commands.js";
import { FactoryRepository } from "../infrastructure/factory.repository.js";
import { FACTORY_ORBIT_STORE_DIR } from "./engine-tools.service.js";
import { FactoryOrchestratorService } from "./factory-orchestrator.service.js";
import { FactoryVerifierService } from "./factory-verifier.service.js";

const LEAF_NAME = /^[A-Za-z0-9._-]{1,120}$/;
const ORBIT_TASK_ID = /^tsk-[a-f0-9]{12}$/;
const SAFE_BRANCH = /^(?![-/])(?!.*(?:\.\.|\/\/|@\{))[A-Za-z0-9._/+-]{1,200}(?<!\/|\.lock)$/;
const MAX_PATCH_BYTES = 512 * 1024;

@Injectable()
export class FactoryPrGateAdapter implements FactoryPrGate, OnModuleInit {
  constructor(
    @Inject(FactoryPrGateSlot) private readonly slot: FactoryPrGateSlot,
    @Inject(FactoryRepository) private readonly factory: FactoryRepository,
    @Inject(FactoryVerifierService) private readonly verifier: FactoryVerifierService,
    @Inject(FactoryOrchestratorService) private readonly orchestrator: FactoryOrchestratorService,
    @Optional() @Inject(SANDBOX_PROVIDER) private readonly sandbox: SandboxProvider | null = null,
    @Optional() @Inject(APP_CONFIG) private readonly config: AppConfig | null = null,
  ) {}

  onModuleInit(): void {
    this.slot.fill(this);
  }

  async checkBeforePullRequest(
    orbitId: string,
    assignmentId: string,
    _input: { repository: string; headBranch: string; baseBranch: string | null },
  ): Promise<FactoryPrPrecheckResult> {
    const order = await this.factory.orderForAssignment(orbitId, assignmentId);
    if (order === null) return { isFactoryOrder: false, ok: true };

    if (order.deliveryTarget === "LOCAL_VERIFIED") {
      return {
        isFactoryOrder: true,
        ok: false,
        code: "delivery_target_forbids_pr",
        message: `Software Work Order ${order.id} has delivery target LOCAL_VERIFIED: remote branches and pull requests are forbidden. Submit a verified local handoff instead.`,
      };
    }

    const [evidence, checkpoints, receipts, gate] = await Promise.all([
      this.factory.listEvidence(orbitId, order.id),
      this.factory.listCheckpoints(orbitId, order.id),
      this.factory.listVerificationReceipts(orbitId, order.id),
      this.verifier.checkOrderGate(orbitId, order.id),
    ]);

    const hasObservedDiscovery = evidence.some((e) => e.classification === "OBSERVED");
    if (!hasObservedDiscovery) {
      return {
        isFactoryOrder: true,
        ok: false,
        code: "discovery_evidence_missing",
        message: "PR refused by Software Factory Gate: complete DISCOVERY first (run Orbit Plugin discovery via orbit_engine_exec or record OBSERVED codebase evidence via factory_record_evidence).",
      };
    }

    const hasDesign = checkpoints.some((c) => c.stage === "DESIGN") || evidence.some((e) => e.sourceKind.toLowerCase().includes("design"));
    if (!hasDesign) {
      return {
        isFactoryOrder: true,
        ok: false,
        code: "design_stage_missing",
        message: "PR refused by Software Factory Gate: complete DESIGN first (record your codebase integration plan mapped to acceptance criteria and call factory_advance_stage with stage='DESIGN').",
      };
    }

    if (!gate.ok) {
      return {
        isFactoryOrder: true,
        ok: false,
        code: "verification_gate_unmet",
        message: `PR refused by Software Factory Gate: control-plane verification has not passed (${gate.problems.join(" ")}). Commit your verified changes cleanly and call factory_verify_candidate before proposing a pull request.`,
      };
    }

    const latestCp = checkpoints[0] ?? null;
    const latestCandidateCp = checkpoints.find((c) => c.stage === "CANDIDATE" && c.candidateTree !== null) ?? latestCp;
    const validPass = receipts.filter((r) => r.verdict === "PASS" && this.verifier.verifyReceiptSignature(r));
    const verifiedCandidateTree = latestCandidateCp?.candidateTree ?? latestCp?.candidateTree ?? validPass[0]?.candidateTree ?? null;
    if (verifiedCandidateTree === null) {
      return {
        isFactoryOrder: true,
        ok: false,
        code: "verified_tree_missing",
        message: "PR refused by Software Factory Gate: no verified candidate tree SHA is pinned. Run factory_verify_candidate first.",
      };
    }

    const latestPass = validPass.find((r) => r.candidateTree === verifiedCandidateTree) ?? validPass[0];
    const verificationSummary = latestPass
      ? `PASS (${latestPass.passedCount} passed / ${latestPass.failedCount} failed / ${latestPass.skippedCount} skipped across ${latestPass.executedTests.join(", ")}; suite=${latestPass.suiteKey}@${latestPass.suiteVersion}; ${validPass.filter((r) => r.candidateTree === verifiedCandidateTree).length} signed receipt(s))`
      : "PASS (control-plane verified)";

    return {
      isFactoryOrder: true,
      ok: true,
      orderId: order.id,
      verifiedCandidateTree,
      verifiedBaseCommit: latestCandidateCp?.baseCommit ?? latestCp?.baseCommit ?? null,
      verificationSummary,
      autoExecuteVerifiedPr: this.config?.factory?.autoPushVerifiedFeaturePr ?? true,
    };
  }

  async verifyReconstructedTree(
    _orbitId: string,
    _orderId: string,
    reconstructedTree: string | null,
    expectedVerifiedTree: string,
  ): Promise<{ ok: true } | { ok: false; message: string }> {
    if (reconstructedTree === null || reconstructedTree !== expectedVerifiedTree) {
      return {
        ok: false,
        message: `PR refused by Software Factory Gate: reconstructed PR tree (${(reconstructedTree ?? "none").slice(0, 12)}) does not match the control-plane verified candidate tree (${expectedVerifiedTree.slice(0, 12)}). Never modify files after verification — commit cleanly and re-run factory_verify_candidate before proposing the PR.`,
      };
    }
    return { ok: true };
  }

  async extractWorkspacePatch(
    scope: RunToolScope,
    input: { repositoryLeaf: string; baseBranch: string | null; headBranch: string; orbitTaskId?: string | null },
  ): Promise<WorkspacePatchResult> {
    if (this.sandbox === null || scope.handle === null || !scope.sandboxShell) {
      return { ok: false, message: "Workspace patch extraction requires an attested workstation sandbox with shell access." };
    }
    const leaf = input.repositoryLeaf.trim();
    if (!LEAF_NAME.test(leaf)) {
      return { ok: false, message: "repositoryLeaf must name the cloned repository directory under /work/repos/." };
    }
    const baseBranch = input.baseBranch?.trim() || "main";
    if (!SAFE_BRANCH.test(baseBranch)) {
      return { ok: false, message: "baseBranch must be a valid git branch name." };
    }
    const orbitTaskId = input.orbitTaskId?.trim() || null;
    if (orbitTaskId !== null && !ORBIT_TASK_ID.test(orbitTaskId)) {
      return { ok: false, message: "orbitTaskId must be a valid Orbit Engine task id (tsk-<12 hex>)." };
    }

    const repoDir = `/work/repos/${leaf}`;
    const script =
      orbitTaskId !== null
        ? [
            `OWNER=$(find ${FACTORY_ORBIT_STORE_DIR} -type f -path "*/workspaces/${orbitTaskId}/owner.json" 2>/dev/null | head -n 1)`,
            `if [ -z "$OWNER" ]; then echo "Orbit Engine task ${orbitTaskId} not found in ${FACTORY_ORBIT_STORE_DIR}." >&2; exit 2; fi`,
            `DELIVERY="$(dirname "$OWNER")/delivery"`,
            `BASE=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).baseRevision||"")' "$OWNER")`,
            `CAND=$(git --git-dir="$DELIVERY" rev-parse --verify "refs/heads/orbit/${orbitTaskId}^{commit}")`,
            `git --git-dir="$DELIVERY" diff --no-ext-diff --no-renames "$BASE..$CAND"`,
          ].join("\n")
        : [
            `if [ ! -d "${repoDir}/.git" ]; then echo "Repository /work/repos/${leaf} not found." >&2; exit 2; fi`,
            `DIRTY=$(git -C "${repoDir}" status --porcelain)`,
            `if [ -n "$DIRTY" ]; then echo "Repository /work/repos/${leaf} has uncommitted changes; commit them cleanly first." >&2; exit 3; fi`,
            `BASE_REF=""`,
            `for cand in "refs/remotes/upstream/${baseBranch}" "refs/remotes/managed/${baseBranch}" "refs/heads/${baseBranch}" "refs/remotes/origin/${baseBranch}"; do`,
            `  if git -C "${repoDir}" rev-parse --verify --quiet "$cand^{commit}" >/dev/null 2>&1; then BASE_REF="$cand"; break; fi`,
            `done`,
            `if [ -z "$BASE_REF" ]; then echo "Base branch ${baseBranch} not found in /work/repos/${leaf}." >&2; exit 4; fi`,
            `BASE=$(git -C "${repoDir}" merge-base "$BASE_REF" HEAD)`,
            `git -C "${repoDir}" diff --no-ext-diff --no-renames "$BASE..HEAD"`,
          ].join("\n");

    const res = await this.sandbox.exec(scope.handle, {
      argv: ["bash", "-euo", "pipefail", "-c", script],
      cwd: ".",
      timeoutMs: 30_000,
      maxOutputBytes: MAX_PATCH_BYTES + 16 * 1024,
    });
    if (res.code !== 0) {
      return { ok: false, message: `Could not extract patch from workspace: ${redactSecrets((res.stderr || res.stdout).trim()).slice(0, 400)}` };
    }
    if (res.truncated || Buffer.byteLength(res.stdout, "utf8") > MAX_PATCH_BYTES) {
      return { ok: false, message: `Workspace patch exceeds the maximum size of ${Math.round(MAX_PATCH_BYTES / 1024)} KiB.` };
    }
    if (res.stdout.trim().length === 0) {
      return { ok: false, message: `No diff found in /work/repos/${leaf} relative to ${baseBranch}.` };
    }
    return { ok: true, patch: res.stdout, headBranch: input.headBranch };
  }

  async onPullRequestProposed(
    orbitId: string,
    orderId: string,
    info: { approvalId: string; target: string; headBranch: string; baseBranch: string; candidateTree: string | null; fence?: number; runtime?: string | null },
  ): Promise<void> {
    try {
      const actor = systemActor(orbitId, "factory-pr-gate", `order:${orderId}:approval:${info.approvalId}`);
      await this.orchestrator.recordCheckpoint(actor, orderId, {
        stage: "PR_AND_CI",
        completedStep: `PR approval requested (${info.headBranch} -> ${info.baseBranch}, approval ${info.approvalId})`,
        waitingReason: `Awaiting owner approval (${info.approvalId}) to push ${info.headBranch} and open pull request on ${info.target}`,
        pendingDecisionKey: info.approvalId,
        candidateRef: info.headBranch,
        candidateTree: info.candidateTree ?? undefined,
        fence: info.fence,
        currentRuntime: info.runtime ?? undefined,
        orderState: "BLOCKED",
      });
    } catch {
      // Do not fail PR proposal if timeline checkpoint already moved.
    }
  }

  async onPullRequestExecuted(
    orbitId: string,
    orderId: string,
    info: {
      approvalId: string;
      ok: boolean;
      outcome: string;
      prUrl: string | null;
      target?: string;
      headBranch?: string;
      baseBranch?: string;
      title?: string;
      candidateTree?: string | null;
    },
  ): Promise<void> {
    try {
      const actor = systemActor(orbitId, "factory-pr-gate", `order:${orderId}:pr:${info.approvalId}`);
      const branchPart = info.headBranch && info.baseBranch ? ` (${info.headBranch} -> ${info.baseBranch})` : "";
      const targetPart = info.target ? ` on ${info.target}` : "";
      const titlePart = info.title ? ` — ${info.title}` : "";
      await this.orchestrator.recordCheckpoint(actor, orderId, {
        stage: "PR_AND_CI",
        completedStep: info.ok
          ? `Pull request opened: ${info.prUrl ?? info.outcome}${branchPart}${targetPart}`
          : `Pull request execution failed: ${info.outcome}`,
        waitingReason: info.ok ? null : `PR execution failed: ${info.outcome}`,
        pendingDecisionKey: null,
        candidateRef: info.headBranch ?? undefined,
        candidateTree: info.candidateTree ?? undefined,
        externalOpRef: info.ok ? (info.prUrl ?? info.outcome) : null,
        orderState: info.ok ? "EXECUTING" : "BLOCKED",
      });
      if (info.ok && info.prUrl !== null) {
        await this.orchestrator.recordEvidence(actor, orderId, {
          criterionKey: null,
          classification: "OBSERVED",
          sourceKind: "factory.pull_request",
          environment: "remote",
          revision: info.candidateTree ?? "pr",
          observedAt: new Date().toISOString(),
          freshnessSeconds: 86_400,
          redactedRef: info.prUrl,
          summary: `Opened PR: ${info.prUrl}${branchPart}${targetPart}${titlePart}`.slice(0, 3900),
          conflictWithId: null,
        });
      }
    } catch {
      // Non-fatal timeline sync.
    }
  }
}
