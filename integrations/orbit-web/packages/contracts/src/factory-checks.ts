// WHAT CHECKS A DELIVERY OF THE FACTORY'S, OUT THERE (0.9.0, ADR 0067 F8): the workflows and pipelines a project requires,
// where each of them stands on the commit a pull request is at, and what is still to come before its owner may accept it.
//
// A check is told apart by the id its provider gave it, in the one repository it is of -- a name may be another one's
// tomorrow, or another repository's today. What came of it is read by Orbit Web itself, at the provider; nothing anybody
// types is taken for it.
import type { Checked } from "./validate.js";
import { isWorkforceId } from "./workforce.js";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
// eslint-disable-next-line no-control-regex -- control characters are refused in names and text
const CONTROL = /[\u0000-\u001f\u007f]/;
const isLine = (v: unknown, max: number): v is string => typeof v === "string" && v.trim() !== "" && v.length <= max && !CONTROL.test(v);

// GitHub Actions checks what is on GitHub, Azure Pipelines what is in Azure Repos.
export const FACTORY_CHECK_PROVIDERS = ["github_actions", "azure_pipelines"] as const;
export type FactoryCheckProvider = (typeof FACTORY_CHECK_PROVIDERS)[number];
export const FACTORY_CHECK_PROVIDER_OF: Record<"github" | "azure", FactoryCheckProvider> = { github: "github_actions", azure: "azure_pipelines" };

// One a project requires of every change that goes to one of its repositories.
export interface ProjectRequiredWorkflow {
  provider: FactoryCheckProvider;
  // The company's repository: one of those the project's work may use.
  repositoryId: string;
  // The workflow or the pipeline, by its provider's own id.
  workflowId: string;
  // What it was called when it was chosen, and the file it is written in (null: it is written in none), for whoever reads
  // the list.
  name: string;
  path: string | null;
  // The one version of it that counts, as its provider names versions (null: the version the checked change has).
  revision: string | null;
}

// One that a repository has, to choose from.
export interface RepositoryWorkflowView {
  provider: FactoryCheckProvider;
  workflowId: string;
  name: string;
  path: string | null;
  // Its version on the repository's default branch now.
  revision: string | null;
  // Whether its provider runs it at all.
  enabled: boolean;
}

export interface RepositoryWorkflowsView {
  repositoryId: string;
  repository: string;
  provider: FactoryCheckProvider;
  workflows: RepositoryWorkflowView[];
  readAt: string;
}

export const REQUIRED_WORKFLOWS_MAX = 20;
const WORKFLOW_FIELDS: readonly (keyof ProjectRequiredWorkflow)[] = ["provider", "repositoryId", "workflowId", "name", "path", "revision"];
// A provider's id of one is a number.
const WORKFLOW_ID = /^[1-9][0-9]{0,18}$/;
const PATH_MAX = 300;

const workflowOf = (v: unknown, at: string, errors: string[]): ProjectRequiredWorkflow | null => {
  if (!isRecord(v)) {
    errors.push(`${at} must be an object`);
    return null;
  }
  const wrong = Object.keys(v).filter((k) => !(WORKFLOW_FIELDS as readonly string[]).includes(k));
  const said = [
    ...wrong.map((k) => `${at}.${k} is not a field of this request`),
    ...((FACTORY_CHECK_PROVIDERS as readonly unknown[]).includes(v.provider) ? [] : [`${at}.provider is one of: ${FACTORY_CHECK_PROVIDERS.join(", ")}`]),
    ...(isWorkforceId(v.repositoryId) ? [] : [`${at}.repositoryId is the id of one of the company's repositories`]),
    ...(typeof v.workflowId === "string" && WORKFLOW_ID.test(v.workflowId) ? [] : [`${at}.workflowId is the number its provider gave it, as text`]),
    ...(isLine(v.name, 200) ? [] : [`${at}.name is required (at most 200 characters)`]),
    ...((v.path ?? null) === null || isLine(v.path, PATH_MAX) ? [] : [`${at}.path is the file it is written in (at most ${PATH_MAX} characters), or null`]),
    ...((v.revision ?? null) === null || isLine(v.revision, 128) ? [] : [`${at}.revision is the version of it that counts (at most 128 characters), or null`]),
  ];
  errors.push(...said);
  if (said.length > 0) return null;
  const w = v as unknown as ProjectRequiredWorkflow;
  return { provider: w.provider, repositoryId: w.repositoryId, workflowId: w.workflowId, name: w.name.trim(), path: w.path ?? null, revision: w.revision ?? null };
};

// The list on a project's binding: each of a repository the project names, and each once.
export function requiredWorkflowsOf(v: unknown, allowedRepositoryIds: readonly string[], errors: string[]): ProjectRequiredWorkflow[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > REQUIRED_WORKFLOWS_MAX) {
    errors.push(`config.requiredWorkflows must list at most ${REQUIRED_WORKFLOWS_MAX} workflows`);
    return [];
  }
  const list = v.flatMap((x, i) => workflowOf(x, `config.requiredWorkflows[${i}]`, errors) ?? []);
  for (const w of list) if (!allowedRepositoryIds.includes(w.repositoryId)) errors.push(`config.requiredWorkflows: "${w.name}" is of a repository the project does not name`);
  if (new Set(list.map((w) => `${w.repositoryId}:${w.workflowId}`)).size !== list.length) errors.push("config.requiredWorkflows must name each workflow of a repository once");
  return list;
}

// ---- where one stands ------------------------------------------------------------------------------------------------------

// Of one required check, on the commit that was verified:
//   unread         nobody has asked its provider yet
//   missing        its provider has no run of it for that commit
//   running        its last run is not over
//   held           it does not get going by itself: nothing starts it, or somebody has to let it run (`why` says which)
//   passed         its last run succeeded, and what it tested is exactly what was verified
//   failed         its last run ended in any other way than with success
//   unproven       it succeeded, and what it tested could not be traced to that commit and the one it goes onto
//   other_version  what ran is another version of it than the one the project trusts
export const FACTORY_CHECK_STATES = ["unread", "missing", "running", "held", "passed", "failed", "unproven", "other_version"] as const;
export type FactoryCheckState = (typeof FACTORY_CHECK_STATES)[number];

export interface FactoryCheckView {
  provider: FactoryCheckProvider;
  workflowId: string;
  name: string;
  path: string | null;
  state: FactoryCheckState;
  // How far its last run is, or how it ended, in its provider's own word (null: there is no run).
  said: string | null;
  url: string | null;
  runNumber: number | null;
  attempt: number | null;
  // What started that run, in its provider's own word.
  startedBy: string | null;
  // What it tested: the commit itself, or a merge of exactly the two (null: that is not known, or there is no run). Of a
  // merge, the commit is the one its provider says it built, or -- GitHub names none -- the one it tries the pull request with.
  tested: "head" | "merge" | null;
  testedCommit: string | null;
  // Why it does not count (null: there is nothing to say).
  why: string | null;
  // What went wrong in it, as it said so itself (null: it did not fail, or nobody could read what it said).
  failed: string | null;
  // When its provider last changed it.
  at: string | null;
}

// Of all of them:
//   not_applicable  the work's delivery target asks for no pull request
//   not_opened      there is no pull request out there to check
//   not_configured  the project names no check for this repository, so nothing says what has to pass
//   changed         the pull request is not at the commit that was verified any more, or goes onto another branch
//   closed          the pull request was closed, and nothing of it was merged
//   waiting         at least one has not run yet, is running, or was not read yet
//   failed          at least one failed
//   unproven        at least one succeeded, and does not count
//   passed          every one passed
export const FACTORY_CHECKS_STATUSES = ["not_applicable", "not_opened", "not_configured", "changed", "closed", "waiting", "failed", "unproven", "passed"] as const;
export type FactoryChecksStatus = (typeof FACTORY_CHECKS_STATUSES)[number];

// What kept them from being read the last time.
export interface FactoryChecksProblem {
  why: string;
  // Whether it may pass by itself (a provider that does not answer). If not, a person of the account has to mend it.
  passes: boolean;
}

export interface FactoryChecksReview {
  status: FactoryChecksStatus;
  // The commit that was looked at: the one the pull request was opened at.
  commit: string | null;
  required: FactoryCheckView[];
  // Why, where the status alone does not say it.
  why: string | null;
  // When the reading they are of began (null: they were not read yet), and why the last one came to nothing (null: it did
  // not).
  readAt: string | null;
  problem: FactoryChecksProblem | null;
  // When Orbit Web reads them again by itself (null: it does not).
  nextAt: string | null;
}

// ---- how often it is mended ------------------------------------------------------------------------------------------------

// The pull requests that were opened for one work in one repository, one after the other, since its owner last had a word on
// it and since the last one that passed its checks. Each after the first was to mend the one before.
export interface FactoryRepairsView {
  made: number;
  most: number;
  // Why no other is proposed until its owner sends the work back (null: one may be).
  over: string | null;
}

// ---- the whole way of a delivery -------------------------------------------------------------------------------------------

// Each is told apart from the others: that a change was verified here says nothing of its pull request, and a green check
// nothing of its owner's word.
export const FACTORY_DELIVERY_STEPS = ["verification", "approval", "branch", "pull_request", "reconciliation", "checks", "release", "acceptance", "record"] as const;
export type FactoryDeliveryStep = (typeof FACTORY_DELIVERY_STEPS)[number];
//   done · under way (nobody here has to do anything) · yours (a person of the account has the word) · failed ·
//   not yet (something before it is still open) · not needed
export const FACTORY_STEP_STATES = ["done", "under_way", "yours", "failed", "not_yet", "not_needed"] as const;
export type FactoryStepState = (typeof FACTORY_STEP_STATES)[number];

export interface FactoryDeliveryStepView {
  step: FactoryDeliveryStep;
  state: FactoryStepState;
}

// Whose move is next, and which:
//   verify       the engineer verifies a candidate                 look          Orbit Web reads back what became of what it sent
//   propose      the engineer proposes the pull request            settle        its owner says what becomes of it
//   approve      its owner decides on the pull request             configure     its owner names the checks that have to pass
//   open         Orbit Web opens it                                checks        its provider runs the checks
//   read         Orbit Web reads its checks: for the first time,   access        its owner lets Orbit Web read them again
//                or again after that came to nothing               read_now      its owner has them read: Orbit Web does not
//   mend         the engineer mends what failed                                  by itself any more
//   trace        its owner looks at a check that does not count    start         its owner gets a check going that is held
//   restore      its owner puts the pull request back as it was    hand_in       the engineer hands the work in
//                verified, or has it done anew                     release       its release is still to be verified
//   revise       its owner has it mended, or calls it off          accept        its owner accepts it
//                                                                  over          nothing: it was accepted, or called off
export const FACTORY_NEXT_MOVES = ["verify", "propose", "approve", "open", "look", "settle", "configure", "read", "access", "read_now", "checks", "start", "mend", "trace", "restore", "revise", "hand_in", "release", "accept", "over"] as const;
export type FactoryNextMove = (typeof FACTORY_NEXT_MOVES)[number];
export const FACTORY_MOVERS = ["you", "engineer", "orbit", "provider", "nobody"] as const;
export type FactoryMover = (typeof FACTORY_MOVERS)[number];

export interface FactoryNextView {
  whose: FactoryMover;
  move: FactoryNextMove;
}

// ---- what a person notes of a check ----------------------------------------------------------------------------------------

// POST /api/factory/orders/:id/ci-receipts -- a note, for whoever reads the work order. It opens no gate: whether a check
// passed is read at its provider, and who may be believed about it is nothing anybody can write down.
export const FACTORY_CHECK_NOTE_CONCLUSIONS = ["success", "failure", "cancelled", "timed_out", "pending", "skipped"] as const;
export type FactoryCheckNoteConclusion = (typeof FACTORY_CHECK_NOTE_CONCLUSIONS)[number];

export interface FactoryCheckNoteRequest {
  repositoryRef: string;
  headSha: string;
  workflowKey: string;
  workflowRevision: string;
  runKey: string;
  attemptNo: number;
  conclusion: FactoryCheckNoteConclusion;
}

export interface FactoryCheckNoteView extends FactoryCheckNoteRequest {
  id: string;
  observedAt: string;
}

const NOTE_FIELDS: readonly (keyof FactoryCheckNoteRequest)[] = ["repositoryRef", "headSha", "workflowKey", "workflowRevision", "runKey", "attemptNo", "conclusion"];
const DECIDED_HERE = ["trusted", "trustedProvider", "rejectionReason"];

export function checkFactoryCheckNote(v: unknown): Checked<FactoryCheckNoteRequest> {
  if (!isRecord(v)) return { ok: false, errors: ["body must be an object"] };
  const errors = Object.keys(v).flatMap((k) => {
    if ((NOTE_FIELDS as readonly string[]).includes(k)) return [];
    return [DECIDED_HERE.includes(k) ? `${k} is not a field of this request: Orbit Web reads at its provider what a check came to, and believes nobody's word for it` : `${k} is not a field of this request`];
  });
  if (!isLine(v.repositoryRef, 300)) errors.push("repositoryRef is required (at most 300 characters)");
  if (typeof v.headSha !== "string" || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(v.headSha)) errors.push("headSha is the whole id of a commit");
  if (!isLine(v.workflowKey, 200)) errors.push("workflowKey is required (at most 200 characters)");
  if (v.workflowRevision !== undefined && !isLine(v.workflowRevision, 128)) errors.push("workflowRevision is text of at most 128 characters");
  if (!isLine(v.runKey, 128)) errors.push("runKey is required (at most 128 characters)");
  if (!(typeof v.attemptNo === "number" && Number.isInteger(v.attemptNo) && v.attemptNo >= 1 && v.attemptNo <= 10_000)) errors.push("attemptNo is a whole number from 1");
  if (!(FACTORY_CHECK_NOTE_CONCLUSIONS as readonly unknown[]).includes(v.conclusion)) errors.push(`conclusion is one of: ${FACTORY_CHECK_NOTE_CONCLUSIONS.join(", ")}`);
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { ...(v as unknown as FactoryCheckNoteRequest), workflowRevision: typeof v.workflowRevision === "string" ? v.workflowRevision : "unknown" } };
}
