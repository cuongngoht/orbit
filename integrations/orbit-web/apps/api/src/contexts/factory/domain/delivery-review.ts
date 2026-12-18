// AUTHORITATIVE SOFTWARE FACTORY DELIVERY & REVIEW PROJECTION (Factory context, domain):
// Derives structured Test Evidence and Pull Request review details strictly from control-plane records
// (verification receipts, sandbox verification evidence, PR checkpoints, and governed external actions)
// and formats tamper-proof Markdown/summary sections for handoffs, Needs-me reviews, and Company Records.
import type {
  DeliveryTarget,
  FactoryCheckpointView,
  FactoryDeliveryReviewView,
  FactoryEvidenceRecordView,
  FactoryPullRequestReview,
  FactoryStage,
  FactoryTestCheckEvidence,
  FactoryTestEvidenceSummary,
  FactoryVerificationReceiptView,
} from "@orbit-web/contracts";

export const FACTORY_HANDOFF_EVIDENCE_HEADING = "### Software Factory Verification & Review Evidence";

interface OrderActionLike {
  operationKind?: unknown;
  providerTarget?: unknown;
  proposalState?: unknown;
  intentState?: unknown;
  approvalKey?: unknown;
  errorDetail?: unknown;
  resultSummary?: unknown;
}

export interface DeliveryReviewInput {
  readonly id: string;
  readonly deliveryTarget: DeliveryTarget;
  readonly stage: FactoryStage;
  readonly state: string;
  readonly checkpoints: readonly FactoryCheckpointView[];
  readonly verificationReceipts: readonly FactoryVerificationReceiptView[];
  readonly evidence: readonly FactoryEvidenceRecordView[];
  readonly actions: readonly unknown[];
}

export function isValidPullRequestUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return trimmed.startsWith("https://") && !trimmed.endsWith(".git") && /\/(pull|pullrequest)\/\d+(?:$|[/?#])/i.test(trimmed);
}

export function extractPrNumber(url: string): number | null {
  const m = /\/(?:pull|pullrequest)\/(\d+)(?:$|[/?#])/i.exec(url);
  if (!m || !m[1]) return null;
  const n = Number(m[1]);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function splitOutsideBackticks(text: string): string[] {
  const parts: string[] = [];
  let inTick = false;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "`") {
      inTick = !inTick;
      continue;
    }
    if (!inTick && text.startsWith(" | ", i)) {
      parts.push(text.slice(start, i));
      i += 2;
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

// Parses the structured check entries written by FactoryVerifierService:
//   checkName (kind): PASS [pass=10, fail=0, skip=0, exit=0, ms=420, cwd=api, cmd=`npm test`, digest=abcdef012345]
// Also supports older entries without exit/ms/cwd/cmd and commands containing shell pipes.
export function parseSandboxVerificationChecks(summary: string): FactoryTestCheckEvidence[] {
  const body = summary.replace(/^(?:PASS|FAIL)\s+on\s+[^:]+:\s*/i, "");
  if (body.trim().length === 0) return [];
  const entries = splitOutsideBackticks(body);
  const out: FactoryTestCheckEvidence[] = [];
  for (const raw of entries) {
    const match = /^(.+?)\s+\(([^)]+)\):\s+(PASS|FAIL)\s+\[(.+)\]$/.exec(raw.trim());
    if (!match) continue;
    const name = match[1]?.trim() ?? "";
    const kind = match[2]?.trim() ?? null;
    const verdict = match[3] === "PASS" ? "PASS" : "FAIL";
    const meta = match[4] ?? "";
    const num = (key: string): number | null => {
      const m = new RegExp(`(?:^|,\\s*)${key}=(-?\\d+)(?:$|,)`).exec(meta);
      return m && m[1] !== undefined ? Number(m[1]) : null;
    };
    const strVal = (key: string): string | null => {
      const m = new RegExp(`(?:^|,\\s*)${key}=([^,\`]+)(?:$|,)`).exec(meta);
      return m && m[1] ? m[1].trim() : null;
    };
    const cmdMatch = /(?:^|,\s*)cmd=`([^`]*)`/.exec(meta);
    out.push({
      name,
      kind,
      command: cmdMatch && cmdMatch[1] !== undefined ? cmdMatch[1] : null,
      cwd: strVal("cwd"),
      verdict,
      exitCode: num("exit"),
      durationMs: num("ms"),
      passed: num("pass") ?? 0,
      failed: num("fail") ?? 0,
      skipped: num("skip") ?? 0,
      outputDigest: strVal("digest"),
    });
  }
  return out;
}

function buildTestEvidence(input: DeliveryReviewInput): FactoryTestEvidenceSummary {
  const latestCp = input.checkpoints[0] ?? null;
  const pinnedTree =
    latestCp?.candidateTree ??
    input.checkpoints.find((c) => c.candidateTree !== null)?.candidateTree ??
    input.verificationReceipts.find((r) => r.verdict === "PASS")?.candidateTree ??
    input.verificationReceipts[0]?.candidateTree ??
    null;

  const treeReceipts = pinnedTree !== null ? input.verificationReceipts.filter((r) => r.candidateTree === pinnedTree) : [...input.verificationReceipts];
  const passReceipts = treeReceipts.filter((r) => r.verdict === "PASS");
  const failReceipts = treeReceipts.filter((r) => r.verdict === "FAIL");
  const activeReceipts = passReceipts.length > 0 ? passReceipts : failReceipts.length > 0 ? failReceipts : treeReceipts;
  const primary = activeReceipts[0] ?? null;

  const verdict: FactoryTestEvidenceSummary["verdict"] =
    passReceipts.length > 0 ? "PASS" : failReceipts.length > 0 ? "FAIL" : "PENDING";

  const criteriaCovered = [...new Set(activeReceipts.map((r) => r.criterionKey))].sort();
  const candidateCp =
    input.checkpoints.find((c) => c.candidateCommit !== null || c.candidateRef !== null) ?? latestCp;

  const verifyEvidence =
    input.evidence.find(
      (e) =>
        e.sourceKind === "control_plane.sandbox_verification" &&
        (pinnedTree === null || e.summary.includes(pinnedTree.slice(0, 12))),
    ) ?? input.evidence.find((e) => e.sourceKind === "control_plane.sandbox_verification");

  let checks: FactoryTestCheckEvidence[] = verifyEvidence ? parseSandboxVerificationChecks(verifyEvidence.summary) : [];
  if (checks.length === 0 && primary !== null && primary.executedTests.length > 0) {
    checks = primary.executedTests.map((name) => ({
      name,
      kind: null,
      command: null,
      cwd: null,
      verdict: primary.verdict === "PASS" ? "PASS" : "FAIL",
      exitCode: primary.verdict === "PASS" ? 0 : null,
      durationMs: null,
      passed: primary.executedTests.length === 1 ? primary.passedCount : primary.verdict === "PASS" ? 1 : 0,
      failed: primary.executedTests.length === 1 ? primary.failedCount : primary.verdict === "PASS" ? 0 : 1,
      skipped: primary.executedTests.length === 1 ? primary.skippedCount : 0,
      outputDigest: null,
    }));
  }

  return {
    verdict,
    passedCount: primary?.passedCount ?? 0,
    failedCount: primary?.failedCount ?? 0,
    skippedCount: primary?.skippedCount ?? 0,
    receiptCount: activeReceipts.length,
    criteriaCovered,
    suite: primary !== null ? `${primary.suiteKey}@${primary.suiteVersion}` : null,
    candidateRef: candidateCp?.candidateRef ?? null,
    baseCommit: candidateCp?.baseCommit ?? primary?.sourceCommit ?? null,
    candidateCommit: candidateCp?.candidateCommit ?? (verifyEvidence?.revision && verifyEvidence.revision.length >= 7 ? verifyEvidence.revision : null),
    candidateTree: pinnedTree,
    artifactHash: primary?.artifactHash ?? null,
    verifiedAt: primary?.verifiedAt ?? verifyEvidence?.observedAt ?? null,
    checks,
  };
}

function parseBranchesFromText(text: string): { headBranch: string | null; baseBranch: string | null } {
  const m = /\(([^()\s]+)\s*(?:->|→)\s*([^()\s,]+)/.exec(text);
  return { headBranch: m?.[1] ?? null, baseBranch: m?.[2] ?? null };
}

function parseTargetFromText(text: string): string | null {
  const m = /\bon\s+([A-Za-z0-9._-]+\/[A-Za-z0-9._/-]+)/.exec(text);
  return m?.[1]?.replace(/[.,;:]+$/, "") ?? null;
}

function parseTitleFromEvidence(summary: string): string | null {
  const idx = summary.indexOf(" — ");
  return idx >= 0 ? summary.slice(idx + 3).trim() || null : null;
}

function buildPullRequestReview(input: DeliveryReviewInput): FactoryPullRequestReview {
  const prActions = input.actions
    .filter((a): a is OrderActionLike => typeof a === "object" && a !== null)
    .filter((a) => a.operationKind === "pull_request");
  const prCheckpoints = input.checkpoints.filter((c) => c.stage === "PR_AND_CI");
  const latestPrCp = prCheckpoints[0] ?? null;
  const latestCandidateCp = input.checkpoints.find((c) => c.stage === "CANDIDATE" && c.candidateTree !== null) ?? null;
  const isSupersededPrCp = (cp: FactoryCheckpointView): boolean =>
    latestCandidateCp !== null &&
    Date.parse(latestCandidateCp.createdAt) > Date.parse(cp.createdAt) &&
    (cp.candidateTree === null || cp.candidateTree !== latestCandidateCp.candidateTree);
  const activePrCp = latestPrCp !== null && !isSupersededPrCp(latestPrCp) ? latestPrCp : null;
  const prEvidence = input.evidence.find((e) => e.sourceKind === "factory.pull_request" && isValidPullRequestUrl(e.redactedRef));
  const candidateBranch = input.checkpoints.find((c) => c.candidateRef !== null)?.candidateRef ?? null;

  // If the newest PR_AND_CI checkpoint explicitly represents a newer pending approval or failed attempt
  // (after any older revision's opened PR and not superseded by a newer verified candidate tree), surface that
  // live pending/failed state instead of a stale PR link or obsolete error from an earlier candidate.
  if (activePrCp && !isValidPullRequestUrl(activePrCp.externalOpRef)) {
    const newerThanPrEvidence = !prEvidence || Date.parse(activePrCp.createdAt) > Date.parse(prEvidence.observedAt);
    if (newerThanPrEvidence && activePrCp.pendingDecisionKey !== null) {
      const branches = parseBranchesFromText(activePrCp.completedStep);
      return {
        status: "pending_approval",
        url: null,
        number: null,
        title: null,
        target: parseTargetFromText(activePrCp.waitingReason ?? activePrCp.completedStep),
        headBranch: branches.headBranch ?? activePrCp.candidateRef ?? candidateBranch,
        baseBranch: branches.baseBranch,
        approvalId: activePrCp.pendingDecisionKey,
        error: null,
      };
    }
    if (newerThanPrEvidence && (/failed/i.test(activePrCp.completedStep) || /failed/i.test(activePrCp.waitingReason ?? ""))) {
      return {
        status: "failed",
        url: null,
        number: null,
        title: null,
        target: parseTargetFromText(activePrCp.waitingReason ?? activePrCp.completedStep),
        headBranch: activePrCp.candidateRef ?? candidateBranch,
        baseBranch: null,
        approvalId: null,
        error: activePrCp.waitingReason ?? activePrCp.completedStep,
      };
    }
  }

  // 1. Opened PR (authoritative URL from factory.pull_request evidence, PR checkpoint externalOpRef, or completed external action)
  if (prEvidence && isValidPullRequestUrl(prEvidence.redactedRef)) {
    const url = prEvidence.redactedRef.trim();
    const branches = parseBranchesFromText(prEvidence.summary);
    return {
      status: "opened",
      url,
      number: extractPrNumber(url),
      title: parseTitleFromEvidence(prEvidence.summary),
      target: parseTargetFromText(prEvidence.summary),
      headBranch: branches.headBranch ?? candidateBranch,
      baseBranch: branches.baseBranch,
      approvalId: null,
      error: null,
    };
  }

  const cpWithUrl = input.checkpoints.find((c) => isValidPullRequestUrl(c.externalOpRef));
  if (cpWithUrl && isValidPullRequestUrl(cpWithUrl.externalOpRef)) {
    const url = cpWithUrl.externalOpRef.trim();
    const branches = parseBranchesFromText(cpWithUrl.completedStep);
    return {
      status: "opened",
      url,
      number: extractPrNumber(url),
      title: null,
      target: parseTargetFromText(cpWithUrl.completedStep),
      headBranch: branches.headBranch ?? cpWithUrl.candidateRef ?? candidateBranch,
      baseBranch: branches.baseBranch,
      approvalId: null,
      error: null,
    };
  }

  const completedPrAction = prActions.find((a) => {
    const rs = typeof a.resultSummary === "object" && a.resultSummary !== null ? (a.resultSummary as Record<string, unknown>) : null;
    return isValidPullRequestUrl(rs?.remoteRef);
  });
  if (completedPrAction) {
    const rs = completedPrAction.resultSummary as Record<string, unknown>;
    const url = String(rs.remoteRef).trim();
    return {
      status: "opened",
      url,
      number: extractPrNumber(url),
      title: null,
      target: typeof completedPrAction.providerTarget === "string" ? completedPrAction.providerTarget : null,
      headBranch: candidateBranch,
      baseBranch: null,
      approvalId: typeof completedPrAction.approvalKey === "string" ? completedPrAction.approvalKey : null,
      error: null,
    };
  }

  // 2. Pending owner approval
  const pendingCp = prCheckpoints.find((c) => c.pendingDecisionKey !== null && !isSupersededPrCp(c));
  if (pendingCp) {
    const branches = parseBranchesFromText(pendingCp.completedStep);
    return {
      status: "pending_approval",
      url: null,
      number: null,
      title: null,
      target: parseTargetFromText(pendingCp.waitingReason ?? pendingCp.completedStep),
      headBranch: branches.headBranch ?? pendingCp.candidateRef ?? candidateBranch,
      baseBranch: branches.baseBranch,
      approvalId: pendingCp.pendingDecisionKey,
      error: null,
    };
  }

  const pendingAction = prActions.find((a) => a.proposalState === "approval_requested" && a.intentState === null);
  if (pendingAction) {
    return {
      status: "pending_approval",
      url: null,
      number: null,
      title: null,
      target: typeof pendingAction.providerTarget === "string" ? pendingAction.providerTarget : null,
      headBranch: candidateBranch,
      baseBranch: null,
      approvalId: typeof pendingAction.approvalKey === "string" ? pendingAction.approvalKey : null,
      error: null,
    };
  }

  // 3. Failed PR creation (only if not superseded by a newer verified candidate)
  if (activePrCp && (/failed/i.test(activePrCp.completedStep) || /failed/i.test(activePrCp.waitingReason ?? ""))) {
    return {
      status: "failed",
      url: null,
      number: null,
      title: null,
      target: parseTargetFromText(activePrCp.waitingReason ?? activePrCp.completedStep),
      headBranch: activePrCp.candidateRef ?? candidateBranch,
      baseBranch: null,
      approvalId: null,
      error: activePrCp.waitingReason ?? activePrCp.completedStep,
    };
  }

  const failedAction = prActions.find((a) => a.proposalState === "failed" || a.intentState === "failed" || typeof a.errorDetail === "string");
  if (failedAction) {
    return {
      status: "failed",
      url: null,
      number: null,
      title: null,
      target: typeof failedAction.providerTarget === "string" ? failedAction.providerTarget : null,
      headBranch: candidateBranch,
      baseBranch: null,
      approvalId: typeof failedAction.approvalKey === "string" ? failedAction.approvalKey : null,
      error: typeof failedAction.errorDetail === "string" ? failedAction.errorDetail : "Pull request execution failed.",
    };
  }

  // 4. Local-only target vs not opened yet
  if (input.deliveryTarget === "LOCAL_VERIFIED") {
    return {
      status: "not_applicable",
      url: null,
      number: null,
      title: null,
      target: null,
      headBranch: candidateBranch,
      baseBranch: null,
      approvalId: null,
      error: null,
    };
  }

  return {
    status: "not_opened",
    url: null,
    number: null,
    title: null,
    target: null,
    headBranch: candidateBranch,
    baseBranch: null,
    approvalId: null,
    error: null,
  };
}

export function buildFactoryDeliveryReview(input: DeliveryReviewInput): FactoryDeliveryReviewView {
  return {
    orderId: input.id,
    deliveryTarget: input.deliveryTarget,
    stage: input.stage,
    state: input.state,
    testEvidence: buildTestEvidence(input),
    pullRequest: buildPullRequestReview(input),
  };
}

export function formatFactoryHandoffAppendix(review: FactoryDeliveryReviewView): string {
  const { testEvidence: te, pullRequest: pr } = review;
  const lines: string[] = [FACTORY_HANDOFF_EVIDENCE_HEADING];

  // Pull Request for review first so even truncated snippets immediately surface the PR URL!
  if (pr.status === "opened" && pr.url !== null) {
    const label = pr.number !== null ? `PR #${pr.number}` : "Pull Request";
    const branchPart = pr.headBranch && pr.baseBranch ? ` (\`${pr.headBranch}\` → \`${pr.baseBranch}\`)` : pr.headBranch ? ` (\`${pr.headBranch}\`)` : "";
    const targetPart = pr.target ? ` on \`${pr.target}\`` : "";
    lines.push(`- **Pull Request for Review**: [${label}](${pr.url})${branchPart}${targetPart}`);
    if (pr.title) lines.push(`- **PR Title**: ${pr.title}`);
  } else if (pr.status === "pending_approval") {
    const branchPart = pr.headBranch && pr.baseBranch ? ` (\`${pr.headBranch}\` → \`${pr.baseBranch}\`)` : "";
    lines.push(`- **Pull Request for Review**: Awaiting owner approval (\`${pr.approvalId ?? "pending"}\`)${branchPart}${pr.target ? ` on \`${pr.target}\`` : ""}`);
  } else if (pr.status === "failed") {
    lines.push(`- **Pull Request for Review**: Failed — ${pr.error ?? "see Factory timeline"}`);
  } else if (pr.status === "not_applicable") {
    lines.push(`- **Pull Request for Review**: Not applicable (\`LOCAL_VERIFIED\`${pr.headBranch ? ` — verified locally on branch \`${pr.headBranch}\`` : ""})`);
  } else {
    lines.push(`- **Pull Request for Review**: Not opened yet (target \`${review.deliveryTarget}\`)`);
  }

  // Test & Verification Evidence
  const verdictLine =
    te.verdict === "PENDING"
      ? "PENDING (no control-plane verification receipt recorded yet)"
      : `${te.verdict} — ${te.passedCount} passed / ${te.failedCount} failed / ${te.skippedCount} skipped (${te.receiptCount} signed receipt${te.receiptCount === 1 ? "" : "s"}${te.suite ? `, suite \`${te.suite}\`` : ""})`;
  lines.push(`- **Test & Verification Verdict**: ${verdictLine}`);

  if (te.criteriaCovered.length > 0) {
    lines.push(`- **Acceptance Criteria Verified**: ${te.criteriaCovered.join(", ")}`);
  }

  const gitParts: string[] = [];
  if (te.candidateRef) gitParts.push(`branch \`${te.candidateRef}\``);
  if (te.candidateCommit) gitParts.push(`commit \`${te.candidateCommit.slice(0, 12)}\``);
  if (te.candidateTree) gitParts.push(`verified tree \`${te.candidateTree.slice(0, 12)}\``);
  if (te.artifactHash) gitParts.push(`artifact \`${te.artifactHash.slice(0, 12)}\``);
  if (gitParts.length > 0) {
    lines.push(`- **Verified Candidate**: ${gitParts.join(" · ")}`);
  }

  if (te.checks.length > 0) {
    lines.push("- **Executed Checks**:");
    for (const c of te.checks.slice(0, 12)) {
      const kindPart = c.kind ? ` (${c.kind})` : "";
      const cmdPart = c.command ? ` — \`${c.command}\`` : "";
      const cwdPart = c.cwd ? ` in \`${c.cwd}\`` : "";
      const exitPart = c.exitCode !== null ? `, exit ${c.exitCode}` : "";
      const durPart = c.durationMs !== null ? `, ${c.durationMs}ms` : "";
      const digestPart = c.outputDigest ? `, digest \`${c.outputDigest}\`` : "";
      lines.push(`  - \`${c.name}\`${kindPart}: **${c.verdict}** (${c.passed} pass / ${c.failed} fail / ${c.skipped} skip${exitPart}${durPart}${digestPart})${cmdPart}${cwdPart}`);
    }
  }

  return lines.join("\n");
}

export function enrichFactoryHandoffSummary(rawSummary: string, review: FactoryDeliveryReviewView): string {
  const trimmed = rawSummary.trim();
  if (trimmed.includes(FACTORY_HANDOFF_EVIDENCE_HEADING)) return trimmed;
  const appendix = formatFactoryHandoffAppendix(review);
  const combined = trimmed.length > 0 ? `${trimmed}\n\n${appendix}` : appendix;
  return combined.length <= 12_000 ? combined : `${trimmed.slice(0, Math.max(0, 12_000 - appendix.length - 4))}\n\n${appendix}`;
}

export function formatFactoryDecisionReason(review: FactoryDeliveryReviewView, missingNames: readonly string[]): string {
  const { testEvidence: te, pullRequest: pr } = review;
  const parts: string[] = [];
  if (missingNames.length > 0) {
    parts.push(`Missing required ${missingNames.join(", ")}`);
  }
  if (te.verdict === "PASS") {
    parts.push(`Verified PASS (${te.passedCount} pass / ${te.failedCount} fail / ${te.skippedCount} skip)`);
  } else if (te.verdict === "FAIL") {
    parts.push(`Verification FAIL (${te.passedCount} pass / ${te.failedCount} fail)`);
  } else {
    parts.push("Verification pending");
  }
  if (pr.status === "opened" && pr.url !== null) {
    parts.push(`${pr.number !== null ? `PR #${pr.number}` : "PR"} ready for review: ${pr.url}`);
  } else if (pr.status === "pending_approval") {
    parts.push(`PR awaiting owner approval (${pr.approvalId ?? "pending"})`);
  } else if (pr.status === "failed") {
    parts.push(`PR failed: ${(pr.error ?? "see timeline").slice(0, 140)}`);
  } else if (pr.status === "not_applicable") {
    parts.push("Local verified delivery (LOCAL_VERIFIED)");
  } else {
    parts.push("PR not opened yet");
  }
  return parts.join(" · ").slice(0, 500);
}
