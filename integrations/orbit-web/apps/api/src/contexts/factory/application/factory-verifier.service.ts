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
import { Inject, Injectable } from "@nestjs/common";
import { type FactoryVerificationReceiptView } from "@orbit-web/contracts";
import { canonicalJson } from "@orbit-web/governance-core";
import { spawnSync } from "node:child_process";
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { cp, lstat, mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import type { AppConfig } from "../../../config/config.js";
import { APP_CONFIG } from "../../../core/tokens.js";
import { OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, invalid, missing, refused } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { evaluateVerificationGate, type VerificationGateResult } from "../domain/workflow.js";
import { FactoryRepository } from "../infrastructure/factory.repository.js";
import type { FactoryGateEvaluation, FactoryVerificationGate } from "../../work/application/factory-verification-gate.port.js";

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
  ) {
    const seed = config.sourceEnv.ORBIT_WEB_VERIFIER_SECRET ?? config.accessToken ?? randomBytes(32).toString("hex");
    this.signingKey = createHash("sha256").update(`orbit-factory-verifier-v1:${seed}`).digest();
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

  async markOrderAccepted(orbitId: string, orderId: string, at: string): Promise<void> {
    await this.factory.updateOrderProgress(orbitId, orderId, "DELIVERY", "ACCEPTED", at);
  }
}
