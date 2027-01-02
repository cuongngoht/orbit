// THE WAY OF A DELIVERY (Factory domain, pure; ADR 0067 F8): where each step of it stands, whose move is next, and whether
// it has come where its target says. The work order's page, Orbit Today, what waits for a person and the hand-in all read
// this one answer, so none of them can tell another story.
//
// The steps are told apart because each proves its own thing: a change verified here says nothing of its pull request, an
// approval nothing of what became of it, a green check nothing of its owner's word.
import {
  FACTORY_DELIVERY_STEPS,
  type DeliveryTarget,
  type FactoryChecksReview,
  type FactoryCheckState,
  type FactoryDeliveryStep,
  type FactoryDeliveryStepView,
  type FactoryNextMove,
  type FactoryNextView,
  type FactoryPullRequestReview,
  type FactoryStepState,
  type FactoryTestEvidenceSummary,
} from "@orbit-web/contracts";

// ---- its release -----------------------------------------------------------------------------------------------------------

// Where the release its target asks for stands: verified of this very delivery; verified, and something else was sent there
// since; tried and not; or not there.
export type ReleaseStanding = "not_needed" | "missing" | "failed" | "replaced" | "verified";

// Something that was sent into an environment for the work: a deployment, or one that takes an earlier one back. What became
// of it may not be known yet.
export interface ReleaseFact {
  readonly environment: "staging" | "production";
  readonly revision: string | null;
  // Where its owner's look at it stands, once it was carried out (null: nobody looked).
  readonly state: string | null;
  // Something of other work was sent to the same place since.
  readonly replaced: boolean;
}

const RELEASED_TO: Record<DeliveryTarget, readonly ReleaseFact["environment"][]> = { LOCAL_VERIFIED: [], PR_VERIFIED: [], STAGING_VERIFIED: ["staging"], PRODUCTION_VERIFIED: ["staging", "production"] };

// What was sent there last is what runs there: a delivery that something else took the place of is not released any more,
// whether or not anybody looked since. One thing is let go: where it only passes through on its way further, other work may
// follow it, and what was verified there stays so. `releases`: the order's, the one that was sent last first. `commits`: the
// pull request's own, and the one that merged it as it is.
export function releaseOf(target: DeliveryTarget, releases: readonly ReleaseFact[], commits: readonly (string | null)[]): ReleaseStanding {
  const asked = RELEASED_TO[target];
  const each = asked.map((environment, i) => releasedTo(releases.filter((r) => r.environment === environment), commits, i === asked.length - 1));
  if (each.length === 0) return "not_needed";
  return (["failed", "missing", "replaced"] as const).find((s) => each.includes(s)) ?? "verified";
}

function releasedTo([last, ...before]: readonly ReleaseFact[], commits: readonly (string | null)[], stays: boolean): Exclude<ReleaseStanding, "not_needed"> {
  const isIt = (r: ReleaseFact): boolean => r.revision !== null && commits.includes(r.revision);
  if (last === undefined) return "missing";
  if (!isIt(last)) return before.some((r) => isIt(r) && r.state === "verified") ? "replaced" : "missing";
  if (last.state === "failed" || last.state === "unverified") return "failed";
  if (last.state !== "verified") return "missing";
  return stays && last.replaced ? "replaced" : "verified";
}

// ---- whether it has come where its target says -------------------------------------------------------------------------------

export interface WayOf {
  readonly deliveryTarget: DeliveryTarget;
  // Accepted; or over without that: it was called off, or it failed.
  readonly accepted: boolean;
  readonly over: boolean;
  // Its hand-in waits for its owner's word.
  readonly handedIn: boolean;
  readonly verdict: FactoryTestEvidenceSummary["verdict"];
  readonly pullRequest: FactoryPullRequestReview;
  readonly checks: FactoryChecksReview;
  // It is not mended any further before its owner sends it back (repairs.ts).
  readonly spent: boolean;
  readonly release: ReleaseStanding;
  // Of the company's record of it (null: there is none).
  readonly publication: string | null;
}

// The required checks that stand so, each with its last run.
const named = (c: FactoryChecksReview, ...states: FactoryCheckState[]): string =>
  c.required
    .filter((r) => states.includes(r.state))
    .map((r) => (r.runNumber === null ? `${r.name} (${r.state === "unread" ? "not read yet" : "no run yet"})` : `${r.name} (run ${r.runNumber}${(r.attempt ?? 1) > 1 ? `, try ${r.attempt}` : ""}: ${r.said})`))
    .join(", ");

// Of those that stand so, what is known beside that: of one that failed, that it did not run on this very change; of one
// that is held, what it waits for.
function beside(c: FactoryChecksReview, state: "failed" | "held"): string {
  const whys = c.required.flatMap((r) => (r.state === state && r.why !== null ? [`${r.name}: ${r.why}`] : []));
  return whys.length === 0 ? "" : ` (${whys.join("; ")})`;
}

// Where its checks stand, in words that go on after "Its checks:" or stand alone.
export function checksInWords(c: FactoryChecksReview): string {
  switch (c.status) {
    case "not_applicable":
      return "none is asked for";
    case "not_opened":
      return "there is no pull request to check yet";
    case "not_configured":
      return "the project names no check that has to pass in this repository";
    case "changed":
      return `the pull request is not what was verified any more: ${c.why}`;
    case "closed":
      return "the pull request was closed, and nothing of it was merged";
    case "waiting":
      return `waiting for ${named(c, "running", "missing", "held", "unread")}${beside(c, "held")}`;
    case "failed":
      return `${named(c, "failed")} did not pass${beside(c, "failed")}`;
    case "unproven":
      return c.required.flatMap((r) => (r.why === null ? [] : [`${r.name} does not count: ${r.why}`])).join("; ");
    case "passed":
      return `${c.required.map((r) => r.name).join(", ")} passed on ${(c.commit ?? "").slice(0, 12)}`;
  }
}

// What went wrong in those that failed, as far as anybody could read it (null: nobody could).
export function failuresInWords(c: FactoryChecksReview): string | null {
  const said = c.required.flatMap((r) => (r.failed === null ? [] : [`${r.name}: ${r.failed}`]));
  return said.length === 0 ? null : said.join("; ");
}

// What keeps a delivery from being what its target says, for whoever has to do something about it (none: it is). What the
// independent verification says is asked beside this, with its receipts (workflow.ts).
export function shortOf({ deliveryTarget, pullRequest: pr, checks, release }: Pick<WayOf, "deliveryTarget" | "pullRequest" | "checks" | "release">): string[] {
  if (deliveryTarget === "LOCAL_VERIFIED") return [];
  if (pr.status !== "opened") return [`its pull request is not open${pr.reason === null ? "" : ` (${pr.reason})`}`];
  if (checks.status !== "passed") return [checksInWords(checks)];
  if (release === "verified" || release === "not_needed") return [];
  const commit = (pr.headCommit ?? "").slice(0, 12);
  if (release === "replaced") return [`what was released of ${commit} does not run there any more: something else was sent there since`];
  const merged = pr.state === "merged" ? " (the commit that merged it counts too, as long as it changed nothing of it)" : "";
  return [`no release of ${commit} to ${RELEASED_TO[deliveryTarget].join(" and ")} was verified${release === "failed" ? ": the last one was not" : ""}${merged}`];
}

// ---- the steps -------------------------------------------------------------------------------------------------------------

const VERIFIED: Record<WayOf["verdict"], FactoryStepState> = { PASS: "done", FAIL: "failed", PENDING: "under_way" };
type Outside = Record<"approval" | "branch" | "pull_request" | "reconciliation", FactoryStepState>;

const NOT_BEGUN: Outside = { approval: "not_yet", branch: "not_yet", pull_request: "not_yet", reconciliation: "not_needed" };

function outside(pr: FactoryPullRequestReview): Outside {
  const approval: FactoryStepState = pr.automatic ? "not_needed" : "done";
  const branch: FactoryStepState = pr.branchOut ? "done" : "under_way";
  const pull: FactoryStepState = pr.branchOut ? "under_way" : "not_yet";
  switch (pr.status) {
    case "not_applicable":
      return { approval: "not_needed", branch: "not_needed", pull_request: "not_needed", reconciliation: "not_needed" };
    // (Of an earlier candidate: the one that is verified now has none yet.)
    case "not_opened":
    case "outdated":
      return NOT_BEGUN;
    case "pending_approval":
      return { ...NOT_BEGUN, approval: "yours" };
    case "opening":
      return { approval, branch, pull_request: pull, reconciliation: "not_needed" };
    case "opened":
      return { approval, branch: "done", pull_request: "done", reconciliation: "not_needed" };
    case "unknown":
      return { approval, branch, pull_request: pull, reconciliation: "under_way" };
    // (Nobody is at it any more: what is out there of it is out there, and the rest waits for a word.)
    case "needs_you":
      return { approval, branch: pr.branchOut ? "done" : "not_yet", pull_request: "not_yet", reconciliation: "yours" };
    // (Without an intent nothing was let go: nobody approved it.)
    case "failed":
      return pr.intentId === null ? { ...NOT_BEGUN, approval: "failed" } : { approval, branch: pr.branchOut ? "done" : "failed", pull_request: pr.branchOut ? "failed" : "not_yet", reconciliation: "not_needed" };
  }
}

const CHECKED: Record<FactoryChecksReview["status"], FactoryStepState> = {
  not_applicable: "not_needed",
  not_opened: "not_yet",
  not_configured: "yours",
  changed: "failed",
  closed: "failed",
  waiting: "under_way",
  failed: "failed",
  unproven: "yours",
  passed: "done",
};

// (What is still to come of them is nobody's here to do anything about, as long as it is read by itself.)
const checked = (c: FactoryChecksReview): FactoryStepState => (c.status === "waiting" && awaited(c).whose === "you" ? "yours" : CHECKED[c.status]);

const PUBLISHED: Record<string, FactoryStepState> = { published: "done", pending: "under_way", failed: "yours" };

function released(w: WayOf): FactoryStepState {
  if (w.release === "missing" || w.release === "replaced") return w.checks.status === "passed" ? "yours" : "not_yet";
  return w.release === "verified" ? "done" : w.release;
}

function acceptance(w: WayOf): FactoryStepState {
  if (w.accepted) return "done";
  if (w.over) return "not_needed";
  // (That a result goes back is said where it would be accepted.)
  const { move } = nextOf(w);
  return move === "accept" || move === "revise" ? "yours" : "not_yet";
}

function recorded(w: WayOf): FactoryStepState {
  if (w.publication !== null) return PUBLISHED[w.publication] ?? "under_way";
  if (w.over) return "not_needed";
  return w.accepted ? "under_way" : "not_yet";
}

export function stepsOf(w: WayOf): FactoryDeliveryStepView[] {
  const states: Record<FactoryDeliveryStep, FactoryStepState> = { verification: VERIFIED[w.verdict], ...outside(w.pullRequest), checks: checked(w.checks), release: released(w), acceptance: acceptance(w), record: recorded(w) };
  return FACTORY_DELIVERY_STEPS.map((step) => ({ step, state: states[step] }));
}

// ---- whose move is next ----------------------------------------------------------------------------------------------------

const YOURS = (move: FactoryNextMove): FactoryNextView => ({ whose: "you", move });

// Something of its checks is still to come: from their provider, once Orbit Web has asked it for every one of them, as long
// as it looks by itself -- and as long as each of them gets going without anybody.
function awaited(c: FactoryChecksReview): FactoryNextView {
  if (c.problem?.passes === false) return YOURS("access");
  if (c.nextAt === null) return YOURS("read_now");
  const some = (state: FactoryCheckState): boolean => c.required.some((r) => r.state === state);
  if (c.problem !== null || some("unread")) return { whose: "orbit", move: "read" };
  return some("held") ? YOURS("start") : { whose: "provider", move: "checks" };
}

// Once its pull request is open: what its checks and its release leave to do (null: nothing).
function onceOpened(w: WayOf, engineers: (move: FactoryNextMove) => FactoryNextView): FactoryNextView | null {
  // (What failed is known, and is mended whoever may read it now. Anything else is read again before it is accepted.)
  if (w.checks.problem?.passes === false && w.checks.status !== "failed") return YOURS("access");
  switch (w.checks.status) {
    case "waiting":
      return awaited(w.checks);
    case "failed":
      return engineers(w.spent ? "hand_in" : "mend");
    case "not_configured":
      return YOURS("configure");
    case "changed":
    case "closed":
      return YOURS("restore");
    case "passed":
      return w.release === "verified" || w.release === "not_needed" ? null : YOURS("release");
    default:
      return YOURS("trace");
  }
}

function untilHandedIn(w: WayOf, engineers: (move: FactoryNextMove) => FactoryNextView): FactoryNextView | null {
  if (w.verdict !== "PASS") return engineers("verify");
  switch (w.pullRequest.status) {
    case "not_applicable":
      return null;
    case "not_opened":
    case "outdated":
    case "failed":
      return engineers(w.spent ? "hand_in" : "propose");
    case "pending_approval":
      return YOURS("approve");
    case "opening":
      return { whose: "orbit", move: "open" };
    case "unknown":
      return { whose: "orbit", move: "look" };
    case "needs_you":
      return YOURS("settle");
    case "opened":
      return onceOpened(w, engineers);
  }
}

export function nextOf(w: WayOf): FactoryNextView {
  if (w.accepted || w.over) return { whose: "nobody", move: "over" };
  // Handed in, whatever is short of it is its owner's to have mended; until then its engineer is still at it.
  const engineers = (move: FactoryNextMove): FactoryNextView => (w.handedIn ? YOURS("revise") : { whose: "engineer", move });
  return untilHandedIn(w, engineers) ?? (w.handedIn ? YOURS("accept") : { whose: "engineer", move: "hand_in" });
}
