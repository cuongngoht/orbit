// WHERE A WORK ORDER'S PULL REQUEST STANDS (Factory domain, pure; ADR 0067 F8), read off what is written down of it: what
// was proposed, what was let go of that, and the pull request as its provider had it. No sentence is ever read for it. The
// order's page, the hand-in, what waits for a person and the record of the work all give this one answer.
import type { DeliveryTarget, FactoryPullRequestAct, FactoryPullRequestReview, FactoryPullRequestStatus } from "@orbit-web/contracts";
import type { DispatchIntentRecord, ExternalProposalRecord } from "./external-effects.js";
import type { SeenPullRequest } from "./pull-request.js";

export interface ProposedPullRequest {
  readonly proposal: Pick<ExternalProposalRecord, "id" | "providerTarget" | "state" | "approvalKey" | "automatic" | "endedReason" | "cancelledAt">;
  readonly title: string;
  readonly headBranch: string;
  readonly headCommit: string;
  readonly baseBranch: string;
  readonly baseCommit: string;
  readonly tree: string;
  readonly draft: boolean;
  readonly intent: Pick<DispatchIntentRecord, "id" | "state" | "branchAt" | "dueAt" | "errorDetail"> | null;
  readonly pull: Pick<SeenPullRequest, "number" | "url" | "state" | "draft"> | null;
}

export interface StandingOf {
  readonly deliveryTarget: DeliveryTarget;
  // The candidate that is verified now (null: none is), and its branch.
  readonly tree: string | null;
  readonly candidateRef: string | null;
  // Whether the work goes on: its order was neither cancelled nor accepted.
  readonly active: boolean;
  // Every pull request that was proposed for it, the one that was kept last first.
  readonly proposed: readonly ProposedPullRequest[];
}

const UNDER_WAY: readonly DispatchIntentRecord["state"][] = ["pending", "in_flight", "unknown", "needs_human_reconciliation"];

// The one that answers for the work: one that is under way, or that nobody knows the end of, before anything else (nothing
// follows it until that is settled); then the one that is open of the very candidate that is verified now, whatever was
// proposed after it and came to nothing; then the last.
function answering({ proposed, tree }: StandingOf): ProposedPullRequest | undefined {
  return proposed.find((p) => p.pull === null && p.intent !== null && UNDER_WAY.includes(p.intent.state)) ?? proposed.find((p) => p.pull !== null && p.tree === tree) ?? proposed[0];
}

const NOTHING: Omit<FactoryPullRequestReview, "status" | "headBranch"> = {
  url: null,
  number: null,
  state: null,
  draft: false,
  title: null,
  target: null,
  baseBranch: null,
  headCommit: null,
  baseCommit: null,
  tree: null,
  branchOut: false,
  automatic: false,
  approvalId: null,
  proposalId: null,
  intentId: null,
  reason: null,
  nextAt: null,
  may: [],
  earlier: [],
};

const NEWER = "the work order has another verified candidate now";

// What became of one, whatever was verified since.
function became(p: ProposedPullRequest): FactoryPullRequestStatus {
  if (p.pull !== null) return "opened";
  if (p.proposal.state === "superseded") return "outdated";
  if (p.proposal.state === "cancelled" || p.proposal.state === "failed") return "failed";
  if (p.intent === null) return "pending_approval";
  if (p.intent.state === "needs_human_reconciliation") return "needs_you";
  return p.intent.state === "unknown" ? "unknown" : "opening";
}

// One that is of another candidate than the one that is verified is of an earlier one, wherever it stands -- but what nobody
// knows of yet is still looked up, or waits for a person.
const ALWAYS_SAID: readonly FactoryPullRequestStatus[] = ["unknown", "needs_you", "failed"];

const mayOf = (status: FactoryPullRequestStatus, p: ProposedPullRequest, of: StandingOf): FactoryPullRequestAct[] => {
  const open = p.proposal.cancelledAt === null;
  if (status === "unknown") return open ? ["look", "cancel"] : ["look"];
  if (status === "needs_you") return open && of.active ? ["look", "again", "stop"] : ["look", "stop"];
  // (One that is open is read by itself, and sooner when somebody asks: it, and what its checks came to.)
  if (p.pull !== null) return of.active ? ["look"] : [];
  if (p.proposal.state === "approval_requested" || (p.intent !== null && status === "opening")) return open ? ["cancel"] : [];
  // The same change may be put before its owner again while it is the one that is verified, and its branch is not out there.
  return status === "failed" && of.active && p.tree === of.tree && (p.intent?.branchAt ?? null) === null ? ["propose"] : [];
};

export function standingOf(of: StandingOf): FactoryPullRequestReview {
  const last = answering(of);
  if (last === undefined) return { ...NOTHING, status: of.deliveryTarget === "LOCAL_VERIFIED" ? "not_applicable" : "not_opened", headBranch: of.candidateRef };
  const now = became(last);
  const status = !ALWAYS_SAID.includes(now) && last.tree !== of.tree ? "outdated" : now;
  const i = last.intent;
  const newer = status === "outdated" && last.proposal.state !== "superseded";
  return {
    status,
    url: last.pull?.url ?? null,
    number: last.pull?.number ?? null,
    state: last.pull?.state ?? null,
    draft: last.pull?.draft ?? last.draft,
    title: last.title,
    target: last.proposal.providerTarget,
    headBranch: last.headBranch,
    baseBranch: last.baseBranch,
    headCommit: last.headCommit,
    baseCommit: last.baseCommit,
    tree: last.tree,
    branchOut: last.pull !== null || (i !== null && i.branchAt !== null),
    automatic: last.proposal.automatic,
    approvalId: last.proposal.automatic ? null : last.proposal.approvalKey,
    proposalId: last.proposal.id,
    intentId: i?.id ?? null,
    reason: newer ? NEWER : last.pull !== null ? null : (last.proposal.endedReason ?? i?.errorDetail ?? null),
    nextAt: i !== null && last.pull === null ? i.dueAt : null,
    may: mayOf(status, last, of),
    earlier: of.proposed.flatMap((p) => (p === last || p.pull === null ? [] : [{ number: p.pull.number, url: p.pull.url, state: p.pull.state }])),
  };
}
