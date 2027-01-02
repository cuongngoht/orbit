// AUTHORITATIVE SOFTWARE FACTORY DELIVERY & REVIEW PROJECTION (Factory context, domain):
// Derives structured Test Evidence, Pull Request and CI details strictly from control-plane records (verification
// receipts, sandbox verification evidence, what is kept of its pull requests: pull-request-standing.ts, and of what ran on
// them: checks.ts) and formats tamper-proof Markdown/summary sections for handoffs, Needs-me reviews, and Company Records.
import type {
  DeliveryTarget,
  FactoryCheckpointView,
  FactoryChecksReview,
  FactoryDeliveryReviewView,
  FactoryEvidenceRecordView,
  FactoryPullRequestReview,
  FactoryStage,
  FactoryTestCheckEvidence,
  FactoryTestEvidenceSummary,
  FactoryVerificationReceiptView,
  ProjectRequiredWorkflow,
} from "@orbit-web/contracts";
import { checksOf, type CheckRun, type FollowedPullRequest } from "./checks.js";
import { checksInWords, failuresInWords, nextOf, releaseOf, shortOf, stepsOf, type ReleaseFact, type ReleaseStanding } from "./delivery-way.js";
import { standingOf, type ProposedPullRequest } from "./pull-request-standing.js";
import { repairsOf } from "./repairs.js";
import { isVerification } from "./workflow.js";

export const FACTORY_HANDOFF_EVIDENCE_HEADING = "### Software Factory Verification & Review Evidence";

// A pull request of the order's as it is followed at its provider, with every try of every run that was read of it.
export interface FollowedDelivery extends FollowedPullRequest {
  readonly proposalId: string;
  readonly repositoryId: string;
  // The commit that merged it as it was verified (null: none did, as far as was read).
  readonly mergedAs: string | null;
  readonly runs: readonly CheckRun[];
  // Its owner has not sent the work back since the attempt that proposed it.
  readonly sinceTheirWord: boolean;
}

// What its owner accepted, as it stood then: kept with the order once, and changed by nothing that is read later.
export interface AcceptedDelivery {
  readonly at: string;
  readonly deliveryTarget: DeliveryTarget;
  readonly candidateCommit: string | null;
  readonly candidateTree: string | null;
  // Of the project whose checks were asked for (null: the work was of none).
  readonly bindingRevision: number | null;
  readonly pullRequest: FactoryPullRequestReview;
  readonly checks: FactoryChecksReview;
  readonly release: ReleaseStanding;
}

export interface DeliveryReviewInput {
  readonly id: string;
  readonly deliveryTarget: DeliveryTarget;
  readonly stage: FactoryStage;
  readonly state: string;
  readonly checkpoints: readonly FactoryCheckpointView[];
  readonly verificationReceipts: readonly FactoryVerificationReceiptView[];
  readonly evidence: readonly FactoryEvidenceRecordView[];
  // Whether the work goes on, and every pull request that was proposed for it, the last first.
  readonly active: boolean;
  readonly proposed: readonly ProposedPullRequest[];
  // Those that were opened, as they are followed; and what its project requires of a change, as its binding stands now.
  readonly followed: readonly FollowedDelivery[];
  readonly required: readonly ProjectRequiredWorkflow[];
  // Its releases, the last first.
  readonly releases: readonly ReleaseFact[];
  // Whether its hand-in waits for its owner's word; what they accepted; and where the company's record of it stands.
  readonly handedIn: boolean;
  readonly accepted: AcceptedDelivery | null;
  readonly publication: string | null;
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

  // What the verifier ran on that very tree: a note is none of it, and neither is what it ran on another.
  const verifyEvidence = input.evidence.find((e) => isVerification(e) && (pinnedTree === null || e.summary.includes(pinnedTree.slice(0, 12))));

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

// The candidate its work stands at is the last checkpoint's: a pull request of any other is an earlier one's.
const buildPullRequestReview = (input: DeliveryReviewInput): FactoryPullRequestReview =>
  standingOf({
    deliveryTarget: input.deliveryTarget,
    tree: input.checkpoints[0]?.candidateTree ?? null,
    candidateRef: input.checkpoints.find((c) => c.candidateRef !== null)?.candidateRef ?? null,
    active: input.active,
    proposed: input.proposed,
  });

export function buildFactoryDeliveryReview(input: DeliveryReviewInput): FactoryDeliveryReviewView {
  const { deliveryTarget, accepted } = input;
  const testEvidence = buildTestEvidence(input);
  const pullRequest = accepted?.pullRequest ?? buildPullRequestReview(input);
  const pull = pullRequest.status === "opened" ? (input.followed.find((f) => f.proposalId === pullRequest.proposalId) ?? null) : null;
  const required = input.required.filter((w) => w.repositoryId === pull?.repositoryId);
  const checks = accepted?.checks ?? checksOf({ deliveryTarget, pull, required, runs: pull?.runs ?? [] });
  const release = accepted?.release ?? releaseOf(deliveryTarget, input.releases, [pullRequest.headCommit, pull?.mergedAs ?? null]);
  const isAccepted = input.state === "ACCEPTED";
  // (Of the repository its pull request is in; or, while the candidate it stands at has none yet, the last one was.)
  const mended = pull?.repositoryId ?? input.followed[0]?.repositoryId ?? null;
  const repairs = accepted !== null || mended === null ? null : repairsOf(input.followed, input.required, mended);
  const way = { deliveryTarget, accepted: isAccepted, over: !input.active && !isAccepted, handedIn: input.handedIn, verdict: testEvidence.verdict, pullRequest, checks, spent: repairs !== null && repairs.over !== null, release, publication: input.publication };
  return { orderId: input.id, deliveryTarget, stage: input.stage, state: input.state, testEvidence, pullRequest, checks, repairs, short: shortOf(way), steps: stepsOf(way), next: nextOf(way) };
}

// A review as it is kept once its owner accepted it. (Accepted, a release its target asks for was verified.)
export const acceptedAs = (review: FactoryDeliveryReviewView, o: Pick<AcceptedDelivery, "at" | "bindingRevision">): AcceptedDelivery => ({
  at: o.at,
  deliveryTarget: review.deliveryTarget,
  candidateCommit: review.testEvidence.candidateCommit,
  candidateTree: review.testEvidence.candidateTree,
  bindingRevision: o.bindingRevision,
  pullRequest: { ...review.pullRequest, may: [] },
  checks: { ...review.checks, nextAt: null },
  release: review.steps.some((s) => s.step === "release" && s.state === "done") ? "verified" : "not_needed",
});

// GitHub numbers its pull requests with #, Azure DevOps with !.
export const pullRequestLabel = (pr: Pick<FactoryPullRequestReview, "number" | "url">): string => (pr.number === null ? "Pull Request" : `PR ${pr.url?.startsWith("https://github.com/") === true ? "#" : "!"}${pr.number}`);

// Where the pull request stands, in a line of the hand-in. The person who accepts the work reads it first.
function pullRequestLine(pr: FactoryPullRequestReview, target: DeliveryTarget): string {
  const branches = pr.headBranch !== null && pr.baseBranch !== null ? ` (\`${pr.headBranch}\` → \`${pr.baseBranch}\`)` : "";
  const where = `${branches}${pr.target === null ? "" : ` on \`${pr.target}\``}`;
  const why = pr.reason === null ? "" : ` — ${pr.reason}`;
  switch (pr.status) {
    case "opened":
      return `[${pullRequestLabel(pr)}](${pr.url})${where}${pr.state === "open" || pr.state === null ? "" : `, ${pr.state}`}${pr.draft ? ", a draft" : ""}`;
    case "pending_approval":
      return `Awaiting owner approval (\`${pr.approvalId ?? "pending"}\`)${where}`;
    case "opening":
      return `Let go: Orbit Web is opening it${where}${why}`;
    case "unknown":
      return `Sent, and whether it arrived is being read back${where}${why}`;
    case "needs_you":
      return `Waits for the owner's word in Needs me${where}${why}`;
    case "outdated":
      return `Of an earlier candidate${where}${pr.url === null ? "" : `: [${pullRequestLabel(pr)}](${pr.url})`}${why}`;
    case "failed":
      return `Not opened${where}${why === "" ? " — see the Factory's timeline" : why}`;
    case "not_applicable":
      return `Not applicable (\`LOCAL_VERIFIED\`${pr.headBranch === null ? "" : ` — verified locally on branch \`${pr.headBranch}\``})`;
    case "not_opened":
      return `Not opened yet (target \`${target}\`)`;
  }
}

export function formatFactoryHandoffAppendix(review: FactoryDeliveryReviewView): string {
  const { testEvidence: te, pullRequest: pr, checks, repairs } = review;
  // Pull Request for review first so even truncated snippets immediately surface the PR URL!
  const lines: string[] = [FACTORY_HANDOFF_EVIDENCE_HEADING, `- **Pull Request for Review**: ${pullRequestLine(pr, review.deliveryTarget)}`];
  if (pr.status === "opened" && pr.title !== null) lines.push(`- **PR Title**: ${pr.title}`);
  if (checks.commit !== null) lines.push(`- **Required Checks on \`${checks.commit.slice(0, 12)}\`** (as they stood when it was handed in): ${checksInWords(checks)}`);
  const failed = failuresInWords(checks);
  if (failed !== null) lines.push(`- **What Failed**: ${failed}`);
  if (repairs !== null && (repairs.made > 0 || repairs.over !== null)) lines.push(`- **Mended for Its Checks**: ${repairs.made} of at most ${repairs.most} times since you last had a word on it${repairs.over === null ? "" : `; no further by itself, because ${repairs.over}`}`);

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

// As much of a sentence as its line holds, up to a word's end; what is left out is not passed over in silence.
function inRoom(text: string, room: number): string {
  if (text.length <= room) return text;
  const kept = text.slice(0, room - 1);
  const end = kept.lastIndexOf(" ");
  return `${kept.slice(0, end > room / 2 ? end : undefined).trimEnd()}…`;
}

// Where its pull request and its checks stand is said as it is now: that the hand-in lacked one of them is no news of it.
const SAID_BY_ITSELF = ["pull_request", "required_checks"];

// `handedInWithout`: what the hand-in lacked.
export function formatFactoryDecisionReason(review: FactoryDeliveryReviewView, handedInWithout: readonly string[]): string {
  const { testEvidence: te, pullRequest: pr, checks, repairs } = review;
  const parts: string[] = [];
  const missing = handedInWithout.filter((name) => !SAID_BY_ITSELF.includes(name));
  if (missing.length > 0) {
    parts.push(`Missing required ${missing.join(", ")}`);
  }
  if (te.verdict === "PASS") {
    parts.push(`Verified PASS (${te.passedCount} pass / ${te.failedCount} fail / ${te.skippedCount} skip)`);
  } else if (te.verdict === "FAIL") {
    parts.push(`Verification FAIL (${te.passedCount} pass / ${te.failedCount} fail)`);
  } else {
    parts.push("Verification pending");
  }
  parts.push(inShort(pr));
  if (checks.commit !== null) parts.push(`Checks: ${checksInWords(checks)}${checks.problem === null ? "" : ` (not read again since: ${checks.problem.why})`}`);
  if (repairs !== null && repairs.over !== null) parts.push(`Not mended any further before you send it back: ${repairs.over}`);
  return inRoom(parts.join(" · "), 500);
}

function inShort(pr: FactoryPullRequestReview): string {
  const why = inRoom(pr.reason ?? "see the Factory's timeline", 240);
  const state = pr.state ?? "open";
  switch (pr.status) {
    case "opened":
      return `${pullRequestLabel(pr)} is ${state === "open" && pr.draft ? "open as a draft" : state}: ${pr.url}`;
    case "pending_approval":
      return "PR waits for your approval";
    case "opening":
      return "PR let go, Orbit Web is opening it";
    case "unknown":
      return "PR sent, not known yet whether it arrived";
    case "needs_you":
      return `PR waits for your word: ${why}`;
    case "outdated":
      return `PR is of an earlier candidate: ${why}`;
    case "failed":
      return `PR not opened: ${why}`;
    case "not_applicable":
      return "Local verified delivery (LOCAL_VERIFIED)";
    case "not_opened":
      return "PR not opened yet";
  }
}
