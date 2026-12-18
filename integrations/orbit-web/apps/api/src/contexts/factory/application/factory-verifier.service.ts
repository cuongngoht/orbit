// INDEPENDENT VERIFIER SERVICE (Factory context, application; ADR 0065 §14):
// The ONE authority that issues trusted verification receipts for Software Factory orders.
// - Copies the candidate to a clean isolated temporary directory OUTSIDE any editable employee workspace.
// - Verifies the hidden verification suite resides outside the candidate tree and matches its pinned SHA-256 digest
//   (preventing unauthorized test harness modification).
// - Executes the externally pinned suite in a scrubbed, credential-free child process.
// - Checks expected test identities, expected test counts, zero skips, and non-zero failures.
// - Invalidates any prior PASS receipts bound to older candidate trees whenever the tree changes.
// - Signs every trusted receipt with a server-only HMAC-SHA256 secret never exposed to the employee or model plane.
// - Refuses employee-authored PASS verdicts and rejects fabricated/stale receipts during gate evaluation.
import { Inject, Injectable, Optional } from "@nestjs/common";
import { type FactoryVerificationReceiptView } from "@orbit-web/contracts";
import { canonicalJson } from "@orbit-web/governance-core";
import { spawnSync } from "node:child_process";
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { cp, lstat, mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import type { AppConfig } from "../../../config/config.js";
import { APP_CONFIG } from "../../../core/tokens.js";
import { redactSecrets } from "../../../infra/security/redact.js";
import { generatedKey } from "../../../infra/security/secret-box.js";
import { OfficeGovernance, systemActor, type Actor } from "../../shared/application/commands.js";
import { conflictWith, invalid, missing, refused } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import type { RunToolScope } from "../../execution/application/connector-tools.port.js";
import { SANDBOX_PROVIDER, type SandboxProvider } from "../../execution/application/sandbox.port.js";
import { evaluateVerificationGate, type VerificationGateResult } from "../domain/workflow.js";
import {
  detectDisabledTestsInDiff,
  parseTestRunnerCounts,
  STATIC_CHECK_KINDS,
  validateVerificationChecks,
  type VerificationCheckInput,
  type VerificationCheckKind,
} from "../domain/sandbox-verifier.js";
import {
  buildFactoryDeliveryReview,
  enrichFactoryHandoffSummary,
  formatFactoryDecisionReason,
} from "../domain/delivery-review.js";
import { FactoryRepository } from "../infrastructure/factory.repository.js";
import { FactoryOrchestratorService } from "./factory-orchestrator.service.js";
import type { FactoryGateEvaluation, FactoryHandoffEnrichment, FactoryVerificationGate } from "../../work/application/factory-verification-gate.port.js";
import { FACTORY_ORBIT_STORE_DIR } from "./engine-tools.service.js";

export interface SandboxCandidateVerifyRequest {
  readonly repositoryLeaf: string;
  readonly baseBranch?: string | null;
  readonly headBranch?: string | null;
  readonly orbitTaskId?: string | null;
  readonly checks: unknown;
  readonly requireBuildAndTest?: boolean;
}

export interface SandboxCheckOutcome {
  readonly name: string;
  readonly kind: VerificationCheckKind;
  readonly cwd: string;
  readonly command: string;
  readonly ok: boolean;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly runner: string;
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
  readonly outputDigest: string;
  readonly excerpt: string;
  readonly refusalReason: string | null;
}

export interface SandboxCandidateVerifyOutcome {
  readonly orderId: string;
  readonly repositoryLeaf: string;
  readonly candidateRef: string;
  readonly sourceCommit: string;
  readonly candidateCommit: string;
  readonly candidateTree: string;
  readonly changedFiles: string[];
  readonly verdict: "PASS" | "FAIL";
  readonly stage: string;
  readonly invalidatedPriorPassCount: number;
  readonly totalPassed: number;
  readonly totalFailed: number;
  readonly totalSkipped: number;
  readonly checks: SandboxCheckOutcome[];
  readonly receipts: FactoryVerificationReceiptView[];
  readonly nextAction: string;
}

const LEAF_NAME = /^[A-Za-z0-9._-]{1,120}$/;
const ORBIT_TASK_ID = /^tsk-[a-f0-9]{12}$/;
const GIT_SHA = /^[0-9a-f]{40,64}$/;
const SAFE_BRANCH = /^(?![-/])(?!.*(?:\.\.|\/\/|@\{))[A-Za-z0-9._/+-]{1,200}(?<!\/|\.lock)$/;
const PROTECTED_BRANCH_NAMES = new Set(["main", "master", "production"]);
const MAX_VERIFY_OUTPUT = 64 * 1024;

export interface IndependentSuiteRequest {
  readonly candidateDir: string;
  readonly suitePath: string;
  readonly expectedSuiteSha256: string;
  readonly sourceCommit: string;
  readonly environment?: string;
  readonly runtime?: string;
  readonly criteriaIds?: readonly string[];
  readonly timeoutMs?: number;
}

export interface IndependentSuiteRunOutcome {
  readonly orderId: string;
  readonly candidateTree: string;
  readonly invalidatedPriorPassCount: number;
  readonly verdict: "PASS" | "FAIL";
  readonly receipts: FactoryVerificationReceiptView[];
  readonly failures: { id: string; detail: string | null }[];
}

interface SuiteJsonReport {
  suiteKey: string;
  suiteVersion: string;
  fixtureRevision: string;
  expectedTests: string[];
  executedTests: string[];
  passedCount: number;
  failedCount: number;
  skippedCount: number;
  results?: { id: string; status: string; detail: string | null }[];
}

const sha256Buf = (b: Buffer | string): string => createHash("sha256").update(b).digest("hex");

async function hashDirectoryTree(root: string): Promise<string> {
  const files: string[] = [];
  const walk = async (rel: string): Promise<void> => {
    const entries = await readdir(join(root, rel), { withFileTypes: true });
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (e.name === ".git" || e.name === "node_modules" || e.isSymbolicLink()) continue;
      const p = rel === "" ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) await walk(p);
      else if (e.isFile()) files.push(p);
    }
  };
  await walk("");
  files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const h = createHash("sha256");
  for (const rel of files) {
    const bytes = await readFile(join(root, rel));
    h.update(`${rel}\0${sha256Buf(bytes)}\n`);
  }
  return h.digest("hex");
}

@Injectable()
export class FactoryVerifierService implements FactoryVerificationGate {
  // Server-only HMAC signing key for trusted verification receipts (derived from config secret or ephemeral CSPRNG).
  private readonly signingKey: Buffer;

  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    @Inject(FactoryRepository) private readonly factory: FactoryRepository,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Optional() @Inject(SANDBOX_PROVIDER) private readonly sandbox: SandboxProvider | null = null,
    @Optional() @Inject(FactoryOrchestratorService) private readonly orchestrator: FactoryOrchestratorService | null = null,
  ) {
    const explicitSeed = config.sourceEnv?.ORBIT_WEB_VERIFIER_SECRET ?? config.accessToken ?? null;
    if (explicitSeed !== null && explicitSeed !== "") {
      this.signingKey = createHash("sha256").update(`orbit-factory-verifier-v1:${explicitSeed}`).digest();
    } else if (typeof config.data?.control === "string" && config.data.control.length > 0) {
      const persisted = generatedKey(join(config.data.control, "factory-verifier.key")).key;
      this.signingKey = createHash("sha256").update("orbit-factory-verifier-v1:").update(persisted).digest();
    } else {
      this.signingKey = createHash("sha256").update(`orbit-factory-verifier-v1:${randomBytes(32).toString("hex")}`).digest();
    }
  }

  signReceiptPayload(payload: Omit<FactoryVerificationReceiptView, "verifierSignature" | "invalidationReason">): string {
    const body = canonicalJson({
      id: payload.id,
      orderId: payload.orderId,
      criterionKey: payload.criterionKey,
      requirementDigest: payload.requirementDigest,
      transferDigest: payload.transferDigest,
      sourceCommit: payload.sourceCommit,
      candidateTree: payload.candidateTree,
      suiteKey: payload.suiteKey,
      suiteVersion: payload.suiteVersion,
      fixtureRevision: payload.fixtureRevision,
      environment: payload.environment,
      runtime: payload.runtime,
      runnerKey: payload.runnerKey,
      expectedTests: payload.expectedTests,
      executedTests: payload.executedTests,
      passedCount: payload.passedCount,
      failedCount: payload.failedCount,
      skippedCount: payload.skippedCount,
      verdict: payload.verdict,
      artifactHash: payload.artifactHash,
      verifiedAt: payload.verifiedAt,
    });
    return createHmac("sha256", this.signingKey).update(body).digest("hex");
  }

  verifyReceiptSignature(receipt: FactoryVerificationReceiptView): boolean {
    if (!/^[0-9a-f]{64}$/.test(receipt.verifierSignature)) return false;
    const expected = this.signReceiptPayload({
      id: receipt.id,
      orderId: receipt.orderId,
      criterionKey: receipt.criterionKey,
      requirementDigest: receipt.requirementDigest,
      transferDigest: receipt.transferDigest,
      sourceCommit: receipt.sourceCommit,
      candidateTree: receipt.candidateTree,
      suiteKey: receipt.suiteKey,
      suiteVersion: receipt.suiteVersion,
      fixtureRevision: receipt.fixtureRevision,
      environment: receipt.environment,
      runtime: receipt.runtime,
      runnerKey: receipt.runnerKey,
      expectedTests: receipt.expectedTests,
      executedTests: receipt.executedTests,
      passedCount: receipt.passedCount,
      failedCount: receipt.failedCount,
      skippedCount: receipt.skippedCount,
      verdict: receipt.verdict,
      artifactHash: receipt.artifactHash,
      verifiedAt: receipt.verifiedAt,
    });
    return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(receipt.verifierSignature, "hex"));
  }

  // Explicitly refuse any attempt by an employee/model to assert an independent PASS verdict directly.
  rejectEmployeeAuthoredVerdict(): never {
    throw refused(
      "employee_verdict_forbidden",
      "An employee or model cannot issue a trusted PASS verification receipt; only the independent verifier may issue trusted verdicts.",
    );
  }

  // Execute an externally pinned hidden test suite against a clean isolated copy of candidateDir.
  async runIndependentSuite(actor: Actor, orderId: string, req: IndependentSuiteRequest): Promise<IndependentSuiteRunOutcome> {
    if (actor.governance.principal.kind === "agent") this.rejectEmployeeAuthoredVerdict();
    const orbitId = actor.command.orbitId;
    const order = await this.factory.getOrder(orbitId, orderId);
    if (order === null) throw missing("Software Work Order");

    const criteria = await this.factory.revisionCriteria(orbitId, order.sourceRevisionId);
    const targetCriteria =
      req.criteriaIds && req.criteriaIds.length > 0
        ? criteria.filter((c) => req.criteriaIds?.includes(c.id))
        : criteria;
    if (targetCriteria.length === 0) {
      throw invalid("no_matching_criteria", "No matching acceptance criteria found on the frozen requirement revision.");
    }

    // 1. Verify the hidden suite resides strictly OUTSIDE the employee-editable candidate directory AND matches its
    //    externally pinned SHA-256 hash (Scenario H: unauthorized modification of protected harness is refused!).
    const realCandidate = await realpath(resolve(req.candidateDir));
    const realSuite = await realpath(resolve(req.suitePath));
    const rel = relative(realCandidate, realSuite);
    if (rel === "" || (!rel.startsWith("..") && !rel.startsWith("/"))) {
      throw refused(
        "verifier_harness_inside_workspace",
        "Protected verification suite must live outside the employee-editable candidate workspace.",
      );
    }
    const suiteStat = await lstat(realSuite);
    if (!suiteStat.isFile()) throw invalid("invalid_suite", "Protected verification suite must be a regular file.");
    const suiteBytes = await readFile(realSuite);
    const actualSuiteSha256 = sha256Buf(suiteBytes);
    if (actualSuiteSha256 !== req.expectedSuiteSha256) {
      throw refused(
        "verifier_harness_tampered",
        `Protected verification harness digest mismatch: expected ${req.expectedSuiteSha256.slice(0, 12)}, observed ${actualSuiteSha256.slice(0, 12)}. Unauthorized test changes require independent authorization.`,
      );
    }

    // 2. Copy candidate into a clean, isolated temp directory outside employee /work and compute deterministic tree digest.
    const cleanRoot = await mkdtemp(join(tmpdir(), "orbit-verifier-clean-"));
    try {
      const cleanCandidate = join(cleanRoot, "candidate");
      await cp(realCandidate, cleanCandidate, {
        recursive: true,
        filter: (src) => !src.endsWith("/.git") && !src.endsWith("/node_modules"),
      });
      const candidateTree = await hashDirectoryTree(cleanCandidate);

      // 3. Run the externally pinned verifier in a scrubbed credential-free environment (zero host secrets!).
      const proc = spawnSync(process.execPath, [realSuite, cleanCandidate], {
        cwd: cleanRoot,
        encoding: "utf8",
        timeout: Math.min(120_000, Math.max(1_000, req.timeoutMs ?? 30_000)),
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: cleanRoot, NO_COLOR: "1" },
      });

      const rawOut = (proc.stdout ?? "").trim();
      const rawErr = (proc.stderr ?? "").trim();
      let report: SuiteJsonReport | null = null;
      try {
        report = rawOut.length > 0 ? (JSON.parse(rawOut) as SuiteJsonReport) : null;
      } catch {
        report = null;
      }

      if (
        report === null ||
        typeof report.suiteKey !== "string" ||
        typeof report.suiteVersion !== "string" ||
        typeof report.fixtureRevision !== "string" ||
        !Array.isArray(report.expectedTests) ||
        !Array.isArray(report.executedTests)
      ) {
        throw conflictWith(
          "verifier_runner_malformed",
          `Independent verifier did not emit a valid structured report (exit=${String(proc.status)}): ${rawErr.slice(0, 400)}`,
        );
      }

      const expectedSet = new Set(report.expectedTests);
      const executedSet = new Set(report.executedTests);
      const allExpectedExecuted =
        report.expectedTests.length > 0 &&
        report.expectedTests.every((id) => executedSet.has(id)) &&
        expectedSet.size === report.expectedTests.length;
      const earnedPass =
        proc.status === 0 &&
        !proc.signal &&
        allExpectedExecuted &&
        report.failedCount === 0 &&
        report.skippedCount === 0 &&
        report.passedCount >= report.expectedTests.length;

      const verdict: "PASS" | "FAIL" = earnedPass ? "PASS" : "FAIL";
      const artifactHash = sha256Buf(canonicalJson({ candidateTree, suiteSha256: actualSuiteSha256, report }));
      const verifiedAt = new Date().toISOString();
      const environment = req.environment ?? "local-isolated";
      const runtime = req.runtime ?? "independent-node-verifier";
      const runnerKey = `node-${process.version}`;

      // 4. Persist signed receipts & invalidate prior PASS receipts for any different candidate tree atomically.
      const receipts: FactoryVerificationReceiptView[] = [];
      let invalidatedPriorPassCount = 0;

      await this.governance.command(actor, "factory.verification.settle", order.id, async () => {
        if (actor.owner !== null) await this.governance.authorize(actor, "factory.manage", order.id, { account: orbitId, order: order.id });
        else await this.governance.holdChain(actor);
        invalidatedPriorPassCount = await this.factory.invalidatePassReceiptsForOtherTrees(
          orbitId,
          order.id,
          candidateTree,
          `Candidate tree changed to ${candidateTree.slice(0, 12)}; prior PASS invalidated.`,
        );
        if (verdict === "PASS" && typeof this.factory.invalidateSupersededPassReceipts === "function") {
          invalidatedPriorPassCount += await this.factory.invalidateSupersededPassReceipts(
            orbitId,
            order.id,
            targetCriteria.map((c) => c.id),
            `Superseded by fresh independent verification on tree ${candidateTree.slice(0, 12)}.`,
          );
        }
        for (const criterion of targetCriteria) {
          const id = randomUUID();
          const base = {
            id,
            orderId: order.id,
            criterionKey: criterion.id,
            requirementDigest: order.requirementDigest,
            transferDigest: order.transferDigest,
            sourceCommit: req.sourceCommit,
            candidateTree,
            suiteKey: report.suiteKey,
            suiteVersion: report.suiteVersion,
            fixtureRevision: report.fixtureRevision,
            environment,
            runtime,
            runnerKey,
            expectedTests: [...report.expectedTests],
            executedTests: [...report.executedTests],
            passedCount: report.passedCount,
            failedCount: report.failedCount,
            skippedCount: report.skippedCount,
            verdict,
            artifactHash,
            verifiedAt,
          };
          const verifierSignature = this.signReceiptPayload(base);
          const inserted = await this.factory.insertVerificationReceipt({
            ...base,
            orbitId,
            invalidationReason: null,
            verifierSignature,
          });
          receipts.push(inserted);
        }
        await this.outbox.append(actor.command, [
          {
            type: "FactoryVerificationSettled",
            aggregateType: "factory_order",
            aggregateId: order.id,
            aggregateVersion: 1,
            missionId: order.missionId,
            payload: {
              orderId: order.id,
              candidateTree,
              verdict,
              suiteKey: report.suiteKey,
              invalidatedPriorPassCount,
              receiptCount: receipts.length,
            },
          },
        ]);
      });

      const failures = (report.results ?? [])
        .filter((r) => r.status !== "pass")
        .map((r) => ({ id: r.id, detail: r.detail }));

      return { orderId: order.id, candidateTree, invalidatedPriorPassCount, verdict, receipts, failures };
    } finally {
      await rm(cleanRoot, { recursive: true, force: true });
    }
  }

  // Control-plane independent verification of a live Software Factory candidate inside the credential-free sandbox.
  // Extracts a clean `git archive` checkout of the committed candidate tree (either from a feature branch in
  // `/work/repos/<leaf>` or an Orbit Engine `delivery/` bare store for `orbitTaskId`), enforces command hygiene and
  // zero newly skipped tests, executes every check on the clean archive, signs server-HMAC verification receipts,
  // and transitions the order to CANDIDATE (on PASS) or BOUNDED_REPAIR (on FAIL).
  async verifySandboxCandidate(
    actor: Actor,
    orderId: string,
    scope: RunToolScope,
    req: SandboxCandidateVerifyRequest,
  ): Promise<SandboxCandidateVerifyOutcome> {
    if (actor.governance.principal.kind === "agent") this.rejectEmployeeAuthoredVerdict();
    const orbitId = actor.command.orbitId;
    const order = await this.factory.getOrder(orbitId, orderId);
    if (order === null) throw missing("Software Work Order");
    if (this.sandbox === null || scope.handle === null) {
      throw conflictWith("sandbox_unavailable", "No active credential-free workstation sandbox is attached to this attempt.");
    }
    if (!scope.sandboxShell) {
      throw refused("sandbox_not_attested", "The workstation sandbox is not attested for command execution.");
    }

    const leaf = req.repositoryLeaf.trim();
    if (!LEAF_NAME.test(leaf)) {
      throw invalid("invalid_repository_leaf", "repositoryLeaf must name the cloned repository directory under /work/repos/.");
    }
    const orbitTaskId = req.orbitTaskId?.trim() || null;
    if (orbitTaskId !== null && !ORBIT_TASK_ID.test(orbitTaskId)) {
      throw invalid("invalid_orbit_task_id", "orbitTaskId must be a valid Orbit Engine task id (tsk-<12 hex>).");
    }
    const baseBranch = req.baseBranch?.trim() || "main";
    if (!SAFE_BRANCH.test(baseBranch)) {
      throw invalid("invalid_base_branch", "baseBranch must be a valid git branch name.");
    }
    const headBranchArg = req.headBranch?.trim() || null;
    if (headBranchArg !== null && !SAFE_BRANCH.test(headBranchArg)) {
      throw invalid("invalid_head_branch", "headBranch must be a valid git branch name.");
    }

    const validatedChecks = validateVerificationChecks(req.checks, { requireBuildAndTest: req.requireBuildAndTest });
    if (!validatedChecks.ok) {
      throw invalid("invalid_verification_checks", validatedChecks.errors.join(" "));
    }
    const checks: VerificationCheckInput[] = validatedChecks.checks;

    // Enforce lifecycle discipline: DISCOVERY evidence and DESIGN checkpoint must exist before VERIFICATION.
    const [existingEvidence, existingCheckpoints] = await Promise.all([
      this.factory.listEvidence(orbitId, order.id),
      this.factory.listCheckpoints(orbitId, order.id),
    ]);
    if (!existingEvidence.some((e) => e.classification === "OBSERVED")) {
      throw conflictWith("discovery_required", "Complete DISCOVERY first: inspect the repository (via orbit_engine_exec or factory_record_evidence with OBSERVED) before verifying a candidate.");
    }
    if (!existingCheckpoints.some((c) => c.stage === "DESIGN") && !existingEvidence.some((e) => e.sourceKind.toLowerCase().includes("design"))) {
      throw conflictWith("design_required", "Complete DESIGN first: record your codebase integration design and advance to DESIGN before verifying a candidate.");
    }

    const handle = scope.handle;
    const repoDir = `/work/repos/${leaf}`;
    const runBash = (script: string, cwd = ".", timeoutMs = 60_000, maxOutputBytes = MAX_VERIFY_OUTPUT) =>
      this.sandbox!.exec(handle, {
        argv: ["bash", "-euo", "pipefail", "-c", script],
        cwd,
        timeoutMs,
        maxOutputBytes,
      });

    // 1. Inspect authoritative git state directly inside the credential-free workstation sandbox.
    const inspectScript =
      orbitTaskId !== null
        ? [
            `OWNER=$(find ${FACTORY_ORBIT_STORE_DIR} -type f -path "*/workspaces/${orbitTaskId}/owner.json" 2>/dev/null | head -n 1)`,
            `if [ -z "$OWNER" ]; then echo "ERR:orbit_task_not_found" >&2; exit 2; fi`,
            `TASK_DIR=$(dirname "$OWNER")`,
            `DELIVERY="$TASK_DIR/delivery"`,
            `if [ ! -d "$DELIVERY" ]; then echo "ERR:orbit_task_not_committed" >&2; exit 2; fi`,
            `BASE=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).baseRevision||"")' "$OWNER")`,
            `REF="orbit/${orbitTaskId}"`,
            `CAND=$(git --git-dir="$DELIVERY" rev-parse --verify "refs/heads/$REF^{commit}" 2>/dev/null || true)`,
            `if [ -z "$CAND" ]; then echo "ERR:orbit_task_branch_missing" >&2; exit 2; fi`,
            `TREE=$(git --git-dir="$DELIVERY" rev-parse "$CAND^{tree}")`,
            `echo "GIT_DIR=$DELIVERY"`,
            `echo "REF=$REF"`,
            `echo "BASE=$BASE"`,
            `echo "CAND=$CAND"`,
            `echo "TREE=$TREE"`,
            `echo "---FILES---"`,
            `git --git-dir="$DELIVERY" diff --name-only "$BASE..$CAND"`,
          ].join("\n")
        : [
            `if [ ! -d "${repoDir}/.git" ]; then echo "ERR:repo_not_found" >&2; exit 2; fi`,
            `DIRTY=$(git -C "${repoDir}" status --porcelain)`,
            `if [ -n "$DIRTY" ]; then echo "ERR:dirty_working_tree" >&2; echo "$DIRTY" | head -n 20 >&2; exit 3; fi`,
            `BRANCH=$(git -C "${repoDir}" rev-parse --abbrev-ref HEAD)`,
            `if [ "$BRANCH" = "HEAD" ]; then echo "ERR:detached_head" >&2; exit 4; fi`,
            `BASE_REF=""`,
            `for cand in "refs/remotes/upstream/${baseBranch}" "refs/remotes/managed/${baseBranch}" "refs/heads/${baseBranch}" "refs/remotes/origin/${baseBranch}"; do`,
            `  if git -C "${repoDir}" rev-parse --verify --quiet "$cand^{commit}" >/dev/null 2>&1; then BASE_REF="$cand"; break; fi`,
            `done`,
            `if [ -z "$BASE_REF" ]; then echo "ERR:base_branch_not_found" >&2; exit 5; fi`,
            `BASE=$(git -C "${repoDir}" merge-base "$BASE_REF" HEAD)`,
            `CAND=$(git -C "${repoDir}" rev-parse HEAD)`,
            `TREE=$(git -C "${repoDir}" rev-parse "HEAD^{tree}")`,
            `echo "GIT_DIR=${repoDir}/.git"`,
            `echo "REF=$BRANCH"`,
            `echo "BASE=$BASE"`,
            `echo "CAND=$CAND"`,
            `echo "TREE=$TREE"`,
            `echo "---FILES---"`,
            `git -C "${repoDir}" diff --name-only "$BASE..$CAND"`,
          ].join("\n");

    const inspected = await runBash(inspectScript, ".", 30_000, 64 * 1024);
    if (inspected.code !== 0) {
      const errMsg = redactSecrets((inspected.stderr || inspected.stdout).trim()).slice(0, 600);
      if (errMsg.includes("ERR:dirty_working_tree")) {
        throw conflictWith("dirty_working_tree", `Repository /work/repos/${leaf} has uncommitted changes. Commit all changes cleanly on your feature branch before running factory_verify_candidate.\n${errMsg}`);
      }
      if (errMsg.includes("ERR:orbit_task_not_committed") || errMsg.includes("ERR:orbit_task_branch_missing")) {
        throw conflictWith("orbit_task_not_committed", `Orbit Engine task ${orbitTaskId} has no committed delivery branch yet. Complete the Orbit Engine commit step before verifying.`);
      }
      throw conflictWith("candidate_inspect_failed", `Could not inspect candidate repository /work/repos/${leaf}: ${errMsg}`);
    }

    const lines = inspected.stdout.split("\n");
    const filesIdx = lines.indexOf("---FILES---");
    const headerLines = filesIdx === -1 ? lines : lines.slice(0, filesIdx);
    const kv = new Map<string, string>();
    for (const l of headerLines) {
      const eq = l.indexOf("=");
      if (eq > 0) kv.set(l.slice(0, eq), l.slice(eq + 1).trim());
    }
    const gitDir = kv.get("GIT_DIR") ?? "";
    const candidateRef = kv.get("REF") ?? "";
    const sourceCommit = kv.get("BASE") ?? "";
    const candidateCommit = kv.get("CAND") ?? "";
    const candidateTree = kv.get("TREE") ?? "";
    const changedFiles = (filesIdx === -1 ? [] : lines.slice(filesIdx + 1)).map((x) => x.trim()).filter(Boolean);

    if (!GIT_SHA.test(sourceCommit) || !GIT_SHA.test(candidateCommit) || !GIT_SHA.test(candidateTree)) {
      throw conflictWith("invalid_git_revisions", "Could not read valid base commit, candidate commit, and candidate tree SHAs from git.");
    }
    if (orbitTaskId === null) {
      if (headBranchArg !== null && candidateRef !== headBranchArg) {
        throw conflictWith("branch_mismatch", `Repository /work/repos/${leaf} is currently on branch "${candidateRef}", not "${headBranchArg}".`);
      }
      if (candidateRef === baseBranch || PROTECTED_BRANCH_NAMES.has(candidateRef.toLowerCase())) {
        throw refused("protected_branch_candidate", `Candidate branch "${candidateRef}" cannot be the base or a protected default branch; create a dedicated feature branch first.`);
      }
    }
    if (changedFiles.length === 0) {
      throw conflictWith("empty_candidate", `Candidate ${candidateRef} (${candidateCommit.slice(0, 12)}) has zero changed files relative to base ${sourceCommit.slice(0, 12)}.`);
    }

    // 2. Scan diff for newly introduced disabled/skipped tests before running checks.
    const diffRes = await runBash(`git --git-dir="${gitDir}" diff --no-ext-diff --binary=no "${sourceCommit}..${candidateCommit}"`, ".", 30_000, 512 * 1024);
    if (diffRes.code === 0) {
      const skippedFindings = detectDisabledTestsInDiff(diffRes.stdout);
      if (skippedFindings.length > 0) {
        throw refused("disabled_tests_detected", `Verification refused: candidate introduces skipped/disabled tests (${skippedFindings.slice(0, 5).join("; ")}).`);
      }
    }

    // 3. Extract a clean isolated `git archive` checkout outside the working repository so zero untracked files leak.
    const verifyId = randomUUID().slice(0, 12);
    const verifyRel = `.orbit-verify/${verifyId}`;
    const verifyAbs = `/work/${verifyRel}`;
    const prepareScript = [
      `mkdir -p "${verifyAbs}"`,
      `git --git-dir="${gitDir}" archive --format=tar "${candidateCommit}" | tar -xf - -C "${verifyAbs}"`,
      // Reuse already-installed node_modules ONLY when package.json & package-lock.json match byte-for-byte.
      `link_nm() {`,
      `  local src="$1"; local dst="$2"`,
      `  if [ -d "$src/node_modules" ] && [ -f "$src/package.json" ] && [ -f "$dst/package.json" ] && cmp -s "$src/package.json" "$dst/package.json"; then`,
      `    if [ ! -f "$dst/package-lock.json" ] || { [ -f "$src/package-lock.json" ] && cmp -s "$src/package-lock.json" "$dst/package-lock.json"; }; then`,
      `      ln -s "$src/node_modules" "$dst/node_modules"`,
      `    fi`,
      `  fi`,
      `}`,
      `link_nm "${repoDir}" "${verifyAbs}"`,
      `for sub in "${verifyAbs}"/*; do`,
      `  if [ -d "$sub" ]; then`,
      `    name=$(basename "$sub")`,
      `    link_nm "${repoDir}/$name" "$sub"`,
      `  fi`,
      `done`,
    ].join("\n");

    const checkOutcomes: SandboxCheckOutcome[] = [];
    try {
      const prep = await runBash(prepareScript, ".", 60_000, 32 * 1024);
      if (prep.code !== 0) {
        throw conflictWith("clean_archive_failed", `Failed to materialize clean verification archive: ${redactSecrets((prep.stderr || prep.stdout).trim()).slice(0, 400)}`);
      }

      // 4. Execute every verification check sequentially inside the clean archive checkout.
      for (const chk of checks) {
        const checkCwd = chk.cwd === "." ? verifyRel : `${verifyRel}/${chk.cwd}`;
        const began = Date.now();
        const r = await this.sandbox.exec(handle, {
          argv: ["bash", "-eo", "pipefail", "-c", chk.command],
          cwd: checkCwd,
          env: { CI: "true", NO_COLOR: "1" },
          timeoutMs: chk.timeoutSeconds * 1000,
          maxOutputBytes: MAX_VERIFY_OUTPUT,
        });
        const durationMs = Date.now() - began;
        const cleanOut = redactSecrets(r.stdout ?? "");
        const cleanErr = redactSecrets(r.stderr ?? "");
        const combined = cleanErr.length > 0 ? `${cleanOut}\n--- stderr ---\n${cleanErr}` : cleanOut;
        const outputDigest = sha256Buf(combined);
        const counts = parseTestRunnerCounts(chk.kind, cleanOut, cleanErr, r.code);

        let refusalReason: string | null = null;
        if (r.timedOut) refusalReason = `Check timed out after ${chk.timeoutSeconds}s.`;
        else if (r.code !== 0) refusalReason = `Check exited with code ${String(r.code)}.`;
        else if (counts.failed > 0) refusalReason = `Check reported ${counts.failed} failing test(s).`;
        else if (counts.skipped > 0) refusalReason = `Check reported ${counts.skipped} skipped test(s); skips are forbidden.`;
        else if (!STATIC_CHECK_KINDS.has(chk.kind) && (!counts.detected || counts.passed === 0)) {
          refusalReason = `Test check exited 0 but emitted no passing test count (runner=${counts.runner}, passed=${counts.passed}); fail closed.`;
        }

        const excerpt = combined.trim().slice(-1500);
        checkOutcomes.push({
          name: chk.name,
          kind: chk.kind,
          cwd: chk.cwd,
          command: chk.command,
          ok: refusalReason === null,
          exitCode: r.code,
          timedOut: r.timedOut,
          durationMs,
          runner: counts.runner,
          passed: counts.passed,
          failed: counts.failed,
          skipped: counts.skipped,
          outputDigest,
          excerpt,
          refusalReason,
        });
      }

      // 5. Re-verify candidate tree SHA unchanged after checks finished.
      const postTree = await runBash(`git --git-dir="${gitDir}" rev-parse "${candidateCommit}^{tree}"`, ".", 15_000, 4096);
      if (postTree.code !== 0 || postTree.stdout.trim() !== candidateTree) {
        throw conflictWith("candidate_mutated_during_verification", "Candidate git tree changed during verification; verdict rejected.");
      }
    } finally {
      await runBash(`rm -rf "${verifyAbs}"`, ".", 30_000, 4096).catch(() => undefined);
    }

    const totalPassed = checkOutcomes.reduce((s, c) => s + c.passed, 0);
    const totalFailed = checkOutcomes.reduce((s, c) => s + (c.ok ? c.failed : Math.max(1, c.failed)), 0);
    const totalSkipped = checkOutcomes.reduce((s, c) => s + c.skipped, 0);
    const allPassed = checkOutcomes.length > 0 && checkOutcomes.every((c) => c.ok) && totalFailed === 0 && totalSkipped === 0;
    const verdict: "PASS" | "FAIL" = allPassed ? "PASS" : "FAIL";

    const criteria = await this.factory.revisionCriteria(orbitId, order.sourceRevisionId);
    const targetCriteria = criteria.length > 0 ? criteria : [{ id: "AC-DEFAULT", description: "Work order verification" }];
    const expectedTests = checkOutcomes.map((c) => c.name);
    const executedTests = checkOutcomes.map((c) => c.name);
    const artifactHash = sha256Buf(canonicalJson({ candidateTree, candidateCommit, sourceCommit, checks: checkOutcomes.map((c) => ({ name: c.name, kind: c.kind, ok: c.ok, passed: c.passed, failed: c.failed, skipped: c.skipped, outputDigest: c.outputDigest })) }));
    const verifiedAt = new Date().toISOString();

    // 6. Persist VERIFICATION checkpoint (invalidates stale receipts from other trees), signed HMAC receipts,
    //    VERIFIED/OBSERVED evidence, and transition to CANDIDATE (on PASS) or BOUNDED_REPAIR (on FAIL).
    const sysActor = systemActor(orbitId, "factory-verifier", `order:${order.id}:tree:${candidateTree.slice(0, 12)}`);
    if (this.orchestrator !== null) {
      await this.orchestrator.recordCheckpoint(sysActor, order.id, {
        stage: "VERIFICATION",
        completedStep: `Control-plane verified ${checkOutcomes.filter((c) => c.ok).length}/${checkOutcomes.length} checks (${totalPassed} pass, ${totalFailed} fail, ${totalSkipped} skip) on ${candidateRef}@${candidateCommit.slice(0, 12)}`,
        fence: scope.fence,
        candidateRef,
        baseCommit: sourceCommit,
        candidateCommit,
        candidateTree,
        currentRuntime: scope.runtime,
      });
    }

    const receipts: FactoryVerificationReceiptView[] = [];
    let invalidatedPriorPassCount = 0;

    await this.governance.command(sysActor, "factory.verification.settle", order.id, async () => {
      await this.governance.holdChain(sysActor);
      invalidatedPriorPassCount = await this.factory.invalidatePassReceiptsForOtherTrees(
        orbitId,
        order.id,
        candidateTree,
        `Candidate tree changed to ${candidateTree.slice(0, 12)}; prior PASS invalidated.`,
      );
      if (verdict === "PASS" && typeof this.factory.invalidateSupersededPassReceipts === "function") {
        invalidatedPriorPassCount += await this.factory.invalidateSupersededPassReceipts(
          orbitId,
          order.id,
          targetCriteria.map((c) => c.id),
          `Superseded by fresh control-plane sandbox verification on tree ${candidateTree.slice(0, 12)}.`,
        );
      }
      for (const criterion of targetCriteria) {
        const id = randomUUID();
        const base = {
          id,
          orderId: order.id,
          criterionKey: criterion.id,
          requirementDigest: order.requirementDigest,
          transferDigest: order.transferDigest,
          sourceCommit,
          candidateTree,
          suiteKey: "control-plane-sandbox-verifier",
          suiteVersion: "1.0.0",
          fixtureRevision: sourceCommit.slice(0, 12),
          environment: "sandbox-clean-archive",
          runtime: scope.runtime ?? "unknown",
          runnerKey: `sandbox-verifier-${process.version}`,
          expectedTests,
          executedTests,
          passedCount: totalPassed,
          failedCount: totalFailed,
          skippedCount: totalSkipped,
          verdict,
          artifactHash,
          verifiedAt,
        };
        const verifierSignature = this.signReceiptPayload(base);
        const inserted = await this.factory.insertVerificationReceipt({
          ...base,
          orbitId,
          invalidationReason: null,
          verifierSignature,
        });
        receipts.push(inserted);
      }
      await this.outbox.append(sysActor.command, [
        {
          type: "FactoryVerificationSettled",
          aggregateType: "factory_order",
          aggregateId: order.id,
          aggregateVersion: 1,
          missionId: order.missionId,
          payload: {
            orderId: order.id,
            candidateTree,
            verdict,
            suiteKey: "control-plane-sandbox-verifier",
            invalidatedPriorPassCount,
            receiptCount: receipts.length,
          },
        },
      ]);
    });

    const summaryLines = checkOutcomes.map((c) => {
      const cmd = redactSecrets(c.command).replace(/`/g, "'").replace(/\s+/g, " ").trim().slice(0, 160);
      const parts = [
        `pass=${c.passed}`,
        `fail=${c.failed}`,
        `skip=${c.skipped}`,
        ...(c.exitCode !== null ? [`exit=${c.exitCode}`] : []),
        `ms=${c.durationMs}`,
        ...(c.cwd && c.cwd !== "." ? [`cwd=${c.cwd}`] : []),
        `cmd=\`${cmd}\``,
        `digest=${c.outputDigest.slice(0, 12)}`,
      ];
      return `${c.name} (${c.kind}): ${c.ok ? "PASS" : "FAIL"} [${parts.join(", ")}]`;
    });
    if (this.orchestrator !== null) {
      await this.orchestrator.recordEvidence(sysActor, order.id, {
        criterionKey: null,
        classification: allPassed ? "VERIFIED" : "OBSERVED",
        sourceKind: "control_plane.sandbox_verification",
        environment: "sandbox-clean-archive",
        revision: candidateCommit,
        observedAt: verifiedAt,
        freshnessSeconds: 86_400,
        redactedRef: `verify-artifact://${artifactHash.slice(0, 16)}`,
        summary: `${verdict} on ${candidateRef} (tree ${candidateTree.slice(0, 12)}): ${summaryLines.join(" | ")}`.slice(0, 3900),
        conflictWithId: null,
      });
    }

    let finalStage: string = "VERIFICATION";
    if (this.orchestrator !== null) {
      if (allPassed) {
        const cp = await this.orchestrator.recordCheckpoint(sysActor, order.id, {
          stage: "CANDIDATE",
          completedStep: `Verified candidate pinned (${candidateRef}, commit ${candidateCommit.slice(0, 12)}, tree ${candidateTree.slice(0, 12)}; ${totalPassed} pass / 0 fail)`,
          fence: scope.fence,
          candidateRef,
          baseCommit: sourceCommit,
          candidateCommit,
          candidateTree,
          receiptRefs: receipts.map((r) => r.id),
          currentRuntime: scope.runtime,
        });
        finalStage = cp.stage;
      } else {
        try {
          const cp = await this.orchestrator.recordCheckpoint(sysActor, order.id, {
            stage: "BOUNDED_REPAIR",
            completedStep: `Verification failed (${checkOutcomes.filter((c) => !c.ok).map((c) => c.name).join(", ")}); entering bounded repair`,
            fence: scope.fence,
            candidateRef,
            baseCommit: sourceCommit,
            candidateCommit,
            candidateTree,
            currentRuntime: scope.runtime,
          });
          finalStage = cp.stage;
        } catch {
          finalStage = "VERIFICATION";
        }
      }
    }

    return {
      orderId: order.id,
      repositoryLeaf: leaf,
      candidateRef,
      sourceCommit,
      candidateCommit,
      candidateTree,
      changedFiles,
      verdict,
      stage: finalStage,
      invalidatedPriorPassCount,
      totalPassed,
      totalFailed,
      totalSkipped,
      checks: checkOutcomes,
      receipts,
      nextAction: allPassed
        ? order.deliveryTarget === "LOCAL_VERIFIED"
          ? "Verification PASSED and CANDIDATE is pinned. Submit your verified handoff via submit_handoff detailing the test commands, check counts, and verified commit/tree (do not call github_create_pull_request on LOCAL_VERIFIED)."
          : "Verification PASSED and CANDIDATE is pinned. Next, call github_create_pull_request (or azure_devops_create_pull_request) with repositoryLeaf (and orbitTaskId if used) so Orbit Web opens the PR for review, then call submit_handoff including the PR URL and test evidence."
        : "Verification FAILED. Inspect the failed check excerpts above, repair the code, commit cleanly on your feature branch, and re-run factory_verify_candidate.",
    };
  }

  // Evaluate whether the order currently satisfies independent verification for its pinned candidate tree.
  async checkOrderGate(
    orbitId: string,
    orderId: string,
    opts: { candidateTree?: string | null; requireFreshEvidence?: boolean; nowMs?: number } = {},
  ): Promise<VerificationGateResult> {
    const order = await this.factory.getOrder(orbitId, orderId);
    if (order === null) throw missing("Software Work Order");
    const criteria = await this.factory.revisionCriteria(orbitId, order.sourceRevisionId);
    const receipts = await this.factory.listVerificationReceipts(orbitId, order.id);
    const evidence = await this.factory.listEvidence(orbitId, order.id);
    const latestCp = await this.factory.latestCheckpoint(orbitId, order.id);
    const candidateTree = opts.candidateTree !== undefined ? opts.candidateTree : (latestCp?.candidateTree ?? receipts[0]?.candidateTree ?? null);

    // If the order is pinned to a project binding that names database connections, require fresh live data evidence
    // unless caller explicitly overrides.
    let requireFreshEvidence = opts.requireFreshEvidence;
    if (requireFreshEvidence === undefined && order.projectBindingId !== null) {
      const binding = await this.factory.getBinding(orbitId, order.projectBindingId);
      if (binding !== null && binding.config.databaseConnectionIds.length > 0) {
        requireFreshEvidence = true;
      }
    }

    return evaluateVerificationGate({
      requirementDigest: order.requirementDigest,
      transferDigest: order.transferDigest,
      candidateTree,
      criteria,
      receipts,
      verifySignature: (r) => this.verifyReceiptSignature(r),
      evidence,
      nowMs: opts.nowMs,
      requireFreshEvidence,
    });
  }

  async evaluateForAssignment(orbitId: string, assignmentId: string): Promise<FactoryGateEvaluation> {
    const order = await this.factory.orderForAssignment(orbitId, assignmentId);
    if (order === null) return { isFactoryOrder: false, orderId: null, ok: true, problems: [] };
    const gate = await this.checkOrderGate(orbitId, order.id);
    return { isFactoryOrder: true, orderId: order.id, ok: gate.ok, problems: gate.problems };
  }

  async prepareHandoff(
    orbitId: string,
    assignmentId: string,
    input: { summary: string; missingNames: readonly string[]; diagnosticOnly: boolean },
  ): Promise<FactoryHandoffEnrichment | null> {
    const ref = await this.factory.orderForAssignment(orbitId, assignmentId);
    if (ref === null) return null;
    const full = await this.factory.getOrder(orbitId, ref.id);
    if (full === null) return null;
    const review =
      full.deliveryReview ??
      buildFactoryDeliveryReview({
        id: full.id,
        deliveryTarget: full.deliveryTarget,
        stage: full.stage,
        state: full.state,
        checkpoints: full.checkpoints,
        verificationReceipts: full.verificationReceipts ?? [],
        evidence: full.evidence ?? [],
        actions: full.actions,
      });

    let prProblem: string | null = null;
    const expectsPr = review.deliveryTarget !== "LOCAL_VERIFIED";
    const hasRepoCandidate = review.testEvidence.candidateRef !== null || review.testEvidence.candidateCommit !== null;
    if (expectsPr && hasRepoCandidate) {
      if (review.pullRequest.status === "not_opened") {
        prProblem = `Delivery target is ${review.deliveryTarget}, but no pull request has been opened or proposed yet. Call github_create_pull_request (or azure_devops_create_pull_request) with repositoryLeaf to create the PR for review, then call submit_handoff again (or pass diagnostic_only: true if PR creation is blocked).`;
      } else if (review.pullRequest.status === "failed") {
        prProblem = `Delivery target is ${review.deliveryTarget}, and pull request creation failed (${review.pullRequest.error ?? "see Factory timeline"}). Fix the issue and retry github_create_pull_request, or pass diagnostic_only: true to hand in a diagnostic report.`;
      }
    }

    const effectiveMissing =
      prProblem !== null && input.diagnosticOnly && !input.missingNames.includes("pull_request")
        ? [...input.missingNames, "pull_request"]
        : input.missingNames;

    return {
      summary: enrichFactoryHandoffSummary(input.summary, review),
      decisionReason: formatFactoryDecisionReason(review, effectiveMissing),
      prProblem,
    };
  }

  async markOrderAccepted(orbitId: string, orderId: string, at: string): Promise<void> {
    await this.factory.updateOrderProgress(orbitId, orderId, "DELIVERY", "ACCEPTED", at);
  }
}
