// WHAT THE CHECKS OF A DELIVERY COME TO (Factory domain, pure; ADR 0067 F8): which of its provider's runs speaks for a
// check the project requires, whether what that run tested is the very change that was verified, and what follows of all of
// them together.
//
// A green check proves something of what it ran on, and of nothing else. So each run is asked what it tested first:
//
//   the commit itself   the pull request's own, whose tree is the verified one
//   a merge             of exactly two commits: the one the change was verified on, and the pull request's own
//   something else      it proves nothing of this change, however green it is; so does one of which nobody can tell any more
//   not known yet       then it does not count either, why is said, and it is asked again
//
// What a run tested is settled once, one way or the other: the branch it goes onto moves on, a pull request is put onto
// another branch and back, and what stands there later says nothing of what stood there when the run was started.
//
// Which run speaks: of the runs one thing started (a push, a pull request, a person), the newest, at its last try -- a run
// started again counts from the start, a try of the same run follows the one before, so the number of a try is compared
// within its run alone. While the newest failed, or has not ended, that is what its provider shows of this change, and it is
// passed over for nothing, whatever it ran on. Where it passed and proves nothing, the newest before it that proves
// something speaks.
import type { DeliveryTarget, FactoryChecksProblem, FactoryChecksReview, FactoryChecksStatus, FactoryCheckState, FactoryCheckView, ProjectRequiredWorkflow } from "@orbit-web/contracts";

export type CheckOutcome = "running" | "succeeded" | "failed";
// ("other": something else, or nobody can tell any more. "unproven": not known yet.)
export type Tested = "head" | "merge" | "other" | "unproven";

// What a run tested, and why that is not known or not this change.
export interface Trace {
  readonly tested: Tested;
  readonly testedCommit: string | null;
  readonly baseCommit: string | null;
  readonly why: string | null;
}

// One try of one run, as it was read at its provider.
export interface CheckRun extends Trace {
  readonly workflowId: string;
  readonly runKey: string;
  readonly runNumber: number;
  readonly attempt: number;
  // What started it, and how far it is or how it ended, in its provider's own words.
  readonly startedBy: string;
  readonly said: string;
  readonly outcome: CheckOutcome;
  // The commit of the pull request it was started for.
  readonly headCommit: string;
  // The version of its file or its definition that ran (null: nobody asked).
  readonly revision: string | null;
  readonly url: string;
  readonly startedAt: string;
  readonly changedAt: string;
  // What went wrong in it (null: it did not fail, or nobody has read that yet).
  readonly failure: RunFailure | null;
}

// Its mark is the same for two runs that failed the same way (null: nobody can say whether they did).
export interface RunFailure {
  readonly mark: string | null;
  readonly words: string | null;
}

// The change that was verified: its commit, that commit's tree, and the commit it was made and verified on.
export interface Delivered {
  readonly head: string;
  readonly base: string;
  readonly tree: string;
}

// A commit as git keeps it.
export interface CommitFacts {
  readonly sha: string;
  readonly tree: string;
  readonly parents: readonly string[];
}

const short = (commit: string): string => commit.slice(0, 12);
const ITSELF = (commit: string): Trace => ({ tested: "head", testedCommit: commit, baseCommit: null, why: null });
const unproven = (why: string, testedCommit: string | null = null): Trace => ({ tested: "unproven", testedCommit, baseCommit: null, why });
const other = (why: string, testedCommit: string | null = null): Trace => ({ tested: "other", testedCommit, baseCommit: null, why });

const isMergeOf = (d: Delivered, c: CommitFacts): boolean => c.parents.length === 2 && c.parents.includes(d.base) && c.parents.includes(d.head) && c.tree === d.tree;

// ---- what a run tested -----------------------------------------------------------------------------------------------------

// What GitHub has of the pull request now, for the one thing it does not say of a run: which merge it tested. (Read after
// the runs: what happened before one of them was started is in it.)
export interface MergeOnGitHub {
  // When other pull requests of the very same branch were open (`until`: null while one is). A run names the branch, and
  // not which of them it was started for.
  readonly others: readonly { readonly from: string; readonly until: string | null }[];
  // The branch it goes onto, where that is another one than it was verified for (null: it is that one).
  readonly onto: string | null;
  // When what it goes onto was last changed (null: it never was).
  readonly putThereAt: string | null;
  readonly merged: boolean;
  // The commit that merged it, or the one GitHub made to try the merge (null: it names none, or it could not be read).
  readonly commit: CommitFacts | null;
  // Where the branch it was verified for stands (null: it is not there).
  readonly baseTip: string | null;
}

// These run the very commit they are started for.
const RUNS_THE_COMMIT = ["push", "workflow_dispatch"];
// A run is there some seconds after what started it, and the merge it is tried with may be made a moment later still.
const SETTLES_MS = 60_000;

// A run GitHub starts for a pull request runs a merge of its commit and of the branch it goes onto, as that stood then; of
// the run GitHub says the first of the two alone. The other is known while the pull request goes onto the branch the change
// was verified for, and has since before the run was started, and that branch stands where the change was verified: it stood
// there when the pull request was opened (nothing is opened otherwise), so every merge GitHub made of it since is of these
// two -- and the one it has now shows which. Merged meanwhile: then the commit that merged it was made on that branch as it
// stood until then.
export function tracedOnGitHub(run: { readonly startedBy: string; readonly startedAt: string }, d: Delivered, now: MergeOnGitHub): Trace {
  if (RUNS_THE_COMMIT.includes(run.startedBy)) return ITSELF(d.head);
  if (run.startedBy !== "pull_request") return other(`it was started by "${run.startedBy}", which does not run this change`);
  const lost = pastTelling(Date.parse(run.startedAt), d, now);
  if (lost !== null) return other(lost);
  if (now.commit === null) return unproven(now.merged ? "the commit that merged it could not be read" : "GitHub has not said yet which merge it is tried with");
  if (now.merged) return { tested: "merge", testedCommit: null, baseCommit: d.base, why: null };
  if (!isMergeOf(d, now.commit)) return unproven(`the merge GitHub tries it with, ${short(now.commit.sha)}, is not of exactly ${short(d.base)} and ${short(d.head)}`);
  return { tested: "merge", testedCommit: now.commit.sha, baseCommit: d.base, why: null };
}

// Why nobody can tell any more what a run started then was tried with: something of it changed, and GitHub keeps no word of
// what it was before (null: it can be told, or may be yet).
function pastTelling(started: number, d: Delivered, now: MergeOnGitHub): string | null {
  if (now.others.some((o) => started >= Date.parse(o.from) - SETTLES_MS && (o.until === null || started <= Date.parse(o.until) + SETTLES_MS))) return "another pull request of the same branch was open then, and GitHub does not say which of them it was started for";
  if (now.onto !== null) return `the pull request goes onto ${now.onto} now, and GitHub does not say which branch it was tried with`;
  if (now.putThereAt !== null && started <= Date.parse(now.putThereAt) + SETTLES_MS) return "the pull request was put onto another branch after it was started, or just before, and GitHub does not say which one it was tried with";
  // Where the branch it goes onto stands, and where it stood when the pull request was tried with it last, or merged.
  const stood = [...(now.merged ? [] : [now.baseTip]), ...(now.commit === null ? [] : [now.commit.parents.find((p) => p !== d.head) ?? null])];
  const elsewhere = stood.find((commit) => commit !== d.base);
  if (elsewhere !== undefined) return `the branch it goes onto moved from ${short(d.base)}${elsewhere === null ? "" : ` to ${short(elsewhere)}`} before what it tested could be traced`;
  return now.merged && now.commit !== null && now.commit.tree !== d.tree ? `what was merged as ${short(now.commit.sha)} is not the tree that was verified` : null;
}

// A run of Azure Pipelines says which commit it built. (`commit`: that one, read; null: it could not be.)
export function tracedInAzure(built: string | null, d: Delivered, commit: CommitFacts | null): Trace {
  if (built === null) return unproven("Azure DevOps has not said yet which commit it builds");
  if (built === d.head) return ITSELF(built);
  if (commit === null) return unproven(`the commit it built, ${short(built)}, could not be read`, built);
  return isMergeOf(d, commit) ? { tested: "merge", testedCommit: built, baseCommit: d.base, why: null } : other(`it built ${short(built)}, which is not a merge of exactly ${short(d.base)} and ${short(d.head)}`, built);
}

// ---- how a run ended -------------------------------------------------------------------------------------------------------

// GitHub: only "success" is one. A run that waits for somebody's leave is not over, though GitHub says it concluded so.
export function endedOnGitHub(status: string, conclusion: string | null): Pick<CheckRun, "outcome" | "said"> {
  if (conclusion === "action_required") return { outcome: "running", said: conclusion };
  if (status !== "completed") return { outcome: "running", said: status };
  return { outcome: conclusion === "success" ? "succeeded" : "failed", said: conclusion ?? "completed" };
}

// Azure Pipelines: only "succeeded" is one ("partiallySucceeded" says that something of it failed).
export function endedInAzure(status: string, result: string | null): Pick<CheckRun, "outcome" | "said"> {
  if (status !== "completed") return { outcome: "running", said: status };
  return { outcome: result === "succeeded" ? "succeeded" : "failed", said: result ?? "completed" };
}

// ---- which run speaks ------------------------------------------------------------------------------------------------------

const proven = (r: Pick<CheckRun, "tested">): boolean => r.tested === "head" || r.tested === "merge";
const itsVersion = (check: ProjectRequiredWorkflow, r: Pick<CheckRun, "revision">): boolean => check.revision === null || r.revision === check.revision;

// The runs of one check for one commit, each at its last try, the newest first.
function lastTries(runs: readonly CheckRun[]): CheckRun[] {
  const last = new Map<string, CheckRun>();
  for (const r of runs) if ((last.get(r.runKey)?.attempt ?? 0) < r.attempt) last.set(r.runKey, r);
  return [...last.values()].sort((a, b) => b.runNumber - a.runNumber || b.startedAt.localeCompare(a.startedAt));
}

// What starts a run by itself is one thing, whether it takes changes one by one or several at once.
export const startedAs = (startedBy: string): string => (startedBy === "batchedCI" ? "individualCI" : startedBy);

function byStart(runs: readonly CheckRun[]): CheckRun[][] {
  const groups = new Map<string, CheckRun[]>();
  for (const r of runs) groups.set(startedAs(r.startedBy), [...(groups.get(startedAs(r.startedBy)) ?? []), r]);
  return [...groups.values()];
}

// Whether a run speaks for its check, of those one thing started for this change and that no later one of them speaks before
// (`isNewest`: there is none later).
export const speaks = (check: ProjectRequiredWorkflow, r: Pick<CheckRun, "outcome" | "tested" | "revision">, isNewest: boolean): boolean => (r.outcome === "succeeded" ? proven(r) && itsVersion(check, r) : isNewest || proven(r));

// ---- what does not get going by itself -------------------------------------------------------------------------------------

const MINUTE = 60_000;
// Whatever starts a run does so within moments. What nothing has started in this long, nothing starts by itself.
const STARTS_WITHIN = 30 * MINUTE;

// How a provider says of a run that is not over that it waits for somebody there, and how long it stands so before that is
// told: a time that only has to pass, or a pause that is over in a minute, looks the same.
const LET_RUN: Readonly<Record<string, { readonly after: number; readonly why: string }>> = {
  action_required: { after: 0, why: "GitHub runs it only once somebody there has approved it" },
  waiting: { after: STARTS_WITHIN, why: "it waits at GitHub for what its environment asks for: somebody's approval, or a time that has to pass" },
  postponed: { after: STARTS_WITHIN, why: "its pipeline is paused in Azure DevOps" },
};

type When = Pick<FollowedPullRequest, "head" | "openedAt" | "checkedAt">;
// How long after something its last reading began (nothing was read yet: no time at all).
const since = (at: string, p: When): number => (p.checkedAt === null ? 0 : Math.max(0, Date.parse(p.checkedAt) - Date.parse(at)));

// Why a run that is not over does not go on by itself (null: it does, as far as is known).
function heldBy(r: Pick<CheckRun, "outcome" | "said" | "changedAt">, p: When): string | null {
  const word = r.outcome === "running" ? LET_RUN[r.said] : undefined;
  return word !== undefined && since(r.changedAt, p) >= word.after ? word.why : null;
}

const STATE: Record<CheckOutcome, FactoryCheckState> = { running: "running", succeeded: "passed", failed: "failed" };

type Itself = Pick<FactoryCheckView, "provider" | "workflowId" | "name" | "path">;
const itself = (check: ProjectRequiredWorkflow): Itself => ({ provider: check.provider, workflowId: check.workflowId, name: check.name, path: check.path });
const noneOf = (check: ProjectRequiredWorkflow, state: "missing" | "unread" | "held", why: string | null = null): FactoryCheckView => ({ ...itself(check), state, said: null, url: null, runNumber: null, attempt: null, startedBy: null, tested: null, testedCommit: null, why, failed: null, at: null });

const shown = (r: CheckRun, state: FactoryCheckState, why: string | null): Omit<FactoryCheckView, keyof Itself> => ({
  state,
  said: r.said,
  url: r.url,
  runNumber: r.runNumber,
  attempt: r.attempt,
  startedBy: r.startedBy,
  tested: r.tested === "head" || r.tested === "merge" ? r.tested : null,
  testedCommit: r.testedCommit,
  why,
  failed: r.outcome === "failed" ? (r.failure?.words ?? null) : null,
  at: r.changedAt,
});

// Where one required check stands on the commit its pull request was opened at.
export function standOf(check: ProjectRequiredWorkflow, runs: readonly CheckRun[], p: When): FactoryCheckView {
  const is = itself(check);
  const mine = lastTries(runs.filter((r) => r.workflowId === check.workflowId && r.headCommit === p.head));
  const [newest] = mine;
  if (newest === undefined) return since(p.openedAt, p) < STARTS_WITHIN ? noneOf(check, "missing") : noneOf(check, "held", "nothing has started it for this commit since the pull request was opened");
  const speaking = byStart(mine).flatMap((g) => g.find((r, i) => speaks(check, r, i === 0)) ?? []);
  const one = (outcome: CheckOutcome): CheckRun | undefined => speaking.find((r) => r.outcome === outcome);
  const failed = one("failed");
  const held = failed === undefined ? speaking.find((r) => heldBy(r, p) !== null) : undefined;
  if (held !== undefined) return { ...is, ...shown(held, "held", heldBy(held, p)) };
  const last = failed ?? one("running") ?? one("succeeded");
  // (Of a failure it is said when it may not be this change's doing.)
  if (last !== undefined) return { ...is, ...shown(last, STATE[last.outcome], last.outcome === "failed" ? last.why : null) };
  const told = mine.find((r) => r.tested !== "other") ?? newest;
  if (!proven(told) || check.revision === null) return { ...is, ...shown(told, "unproven", told.why) };
  const ran = told.revision === null ? "which version of it ran is not known" : `version ${short(told.revision)} of it ran`;
  return { ...is, ...shown(told, "other_version", `${ran}, and the project trusts ${short(check.revision)} alone`) };
}

// ---- all of them -----------------------------------------------------------------------------------------------------------

// The pull request that stands for the work, as it was last read.
export interface FollowedPullRequest {
  readonly state: "open" | "merged" | "closed";
  // The commit it was opened at, and when; the branch it was decided for, and what its provider has of both now (null: not
  // said yet).
  readonly head: string;
  readonly openedAt: string;
  readonly baseBranch: string;
  readonly seenHead: string | null;
  readonly goesOnto: string | null;
  // When that reading began (null: nobody read it yet), and the checks it asked for: of any other it is not known where it
  // stands, whatever is known of it from before.
  readonly checkedAt: string | null;
  readonly askedFor: readonly string[];
  readonly dueAt: string | null;
  readonly problem: FactoryChecksProblem | null;
}

export interface ChecksOf {
  readonly deliveryTarget: DeliveryTarget;
  readonly pull: FollowedPullRequest | null;
  // What the project requires of a change to that repository, as its binding stands now.
  readonly required: readonly ProjectRequiredWorkflow[];
  readonly runs: readonly CheckRun[];
}

const nothing = (status: FactoryChecksStatus): FactoryChecksReview => ({ status, commit: null, required: [], why: null, readAt: null, problem: null, nextAt: null });

// Why the pull request is not of the change that was verified any more (null: it is).
function moved(p: FollowedPullRequest): string | null {
  if (p.seenHead !== null && p.seenHead !== p.head) return `its branch is at ${short(p.seenHead)} now, and ${short(p.head)} is what was verified`;
  return p.goesOnto !== null && p.goesOnto !== p.baseBranch ? `it goes onto ${p.goesOnto} now, and it was verified for ${p.baseBranch}` : null;
}

function together(list: readonly FactoryCheckView[]): FactoryChecksStatus {
  const some = (...states: FactoryCheckState[]): boolean => list.some((c) => states.includes(c.state));
  if (list.length === 0) return "not_configured";
  if (some("failed")) return "failed";
  if (some("running", "missing", "held", "unread")) return "waiting";
  return some("unproven", "other_version") ? "unproven" : "passed";
}

export function checksOf({ deliveryTarget, pull: p, required, runs }: ChecksOf): FactoryChecksReview {
  if (deliveryTarget === "LOCAL_VERIFIED") return nothing("not_applicable");
  if (p === null) return nothing("not_opened");
  const list = required.map((check) => (p.askedFor.includes(check.workflowId) ? standOf(check, runs, p) : noneOf(check, "unread")));
  const why = moved(p);
  const status = why !== null ? "changed" : p.state === "closed" ? "closed" : together(list);
  return { status, commit: p.head, required: list, why, readAt: p.checkedAt, problem: p.problem, nextAt: p.dueAt };
}

// ---- when they are read again ----------------------------------------------------------------------------------------------

// While something is still to come it is read again after as long as nothing has moved for, within these: what has taken
// long takes longer. How often somebody looked meanwhile has nothing to do with it.
const SOONEST = MINUTE;
const LATEST = 15 * MINUTE;
// What could not be traced yet may be in a moment, and after this long it never is.
const TRACEABLE = 30 * MINUTE;
// Nothing is under way any more: a run that is started again, or what somebody does to the pull request, may still change it.
const HOURLY = 60 * MINUTE;
// Whoever has not looked at a pull request for two weeks looks when they come back to it.
export const FOLLOWED_MS = 14 * 24 * 60 * MINUTE;

export interface ReadingOf {
  readonly now: number;
  readonly openedAt: number;
  // When something new was last seen of it.
  readonly newsAt: number;
  // When it was to be read, before this reading (null: it was not, or this one showed something new).
  readonly dueAt: number | null;
  readonly status: FactoryChecksStatus;
}

const within = (ms: number, least: number, most: number): number => Math.min(Math.max(ms, least), most);

// When it is read again by itself (null: it is not). Whoever looked before it was due has it read no later for that.
export function nextReading({ now, openedAt, newsAt, dueAt, status }: ReadingOf): number | null {
  if (now - openedAt > FOLLOWED_MS) return null;
  const quiet = now - newsAt;
  const isSoon = status === "waiting" || (status === "unproven" && quiet < TRACEABLE);
  const next = now + (isSoon ? within(quiet, SOONEST, LATEST) : HOURLY);
  return dueAt !== null && dueAt > now ? Math.min(dueAt, next) : next;
}

// Once somebody tried to read it, whatever came of that, it rests before a webhook has it read again: a push, its review and
// its runs are one look. It rests as long as nothing had moved for by then, within these.
const RESTS_LEAST = MINUTE / 2;
const RESTS_MOST = 2 * MINUTE;

export interface WakingOf {
  readonly now: number;
  // When it was last tried (null: nobody did yet), and when something new was last seen of it.
  readonly triedAt: number | null;
  readonly newsAt: number;
  // When it is to be read as it is.
  readonly dueAt: number;
}

// When it is read now that something happened there.
export const wokenAt = ({ now, triedAt, newsAt, dueAt }: WakingOf): number => Math.min(dueAt, Math.max(now, triedAt === null ? now : triedAt + within(triedAt - newsAt, RESTS_LEAST, RESTS_MOST)));
