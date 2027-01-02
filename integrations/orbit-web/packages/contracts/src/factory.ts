// GOVERNED AUTONOMOUS SOFTWARE FACTORY (Orbit Web 0.8.2, ADR 0065): built-in Software Factory department, single
// permanent engineer setup and lifecycle, frozen requirements, owner-authorized transfers, project bindings,
// delivery targets, checkpoints, evidence, verification receipts, and capability development.
import { isRuntimeKind, RUNTIME_KINDS, type RuntimeKind } from "./ai-connections.js";
import { requiredWorkflowsOf, type FactoryChecksReview, type FactoryDeliveryStepView, type FactoryNextView, type FactoryRepairsView, type ProjectRequiredWorkflow } from "./factory-checks.js";
import { checkResourceProfile, type ResourceProfile, type SandboxState } from "./resources.js";
import { isBranchName, type Checked } from "./validate.js";
import { isWorkforceId, type AppointmentState, type Deliverable, type Department, type Employment, type ExpectedAssignee } from "./workforce.js";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
// eslint-disable-next-line no-control-regex -- control characters are refused in names and text
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const SHA256 = /^[0-9a-f]{64}$/;

const unknownFields = (body: Record<string, unknown>, allowed: readonly string[]): string[] =>
  Object.keys(body).filter((k) => !allowed.includes(k)).map((k) => `${k} is not a field of this request`);
const checked = <T>(errors: string[], value: () => T): Checked<T> => (errors.length > 0 ? { ok: false, errors } : { ok: true, value: value() });
const NOT_OBJECT: Checked<never> = { ok: false, errors: ["the body must be a JSON object"] };

const line = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim().replace(/\s+/g, " ");
  return t.length > 0 && t.length <= max && !CONTROL.test(t) ? t : null;
};

const text = (v: unknown, max: number, allowEmpty = false): string | null => {
  if (typeof v !== "string") return null;
  const t = v.replace(/\r\n?/g, "\n").trim();
  if ((!allowEmpty && t.length === 0) || t.length > max || CONTROL.test(t)) return null;
  return t;
};

const lines = (v: unknown, maxItems: number, maxLength: number): string[] | null => {
  if (!Array.isArray(v) || v.length > maxItems) return null;
  const out = v.map((x) => line(x, maxLength));
  return out.every((x) => x !== null) ? (out as string[]) : null;
};

export const FACTORY_SYSTEM_KIND = "SOFTWARE_FACTORY" as const;
export const FACTORY_DEFAULT_NAME = "Software Factory";
export const FACTORY_DEFAULT_RESPONSIBILITIES =
  "Governed autonomous software engineering department. Accepts work strictly via explicit owner-authorized requirement transfers.";
export const FACTORY_DEFAULT_ENGINEER_NAME = "Software Factory Engineer";
export const FACTORY_DIGEST_FORMAT_VERSION = 1 as const;

export const FACTORY_READINESS_STATUSES = [
  "UNPROVISIONED",
  "SETUP_REQUIRED",
  "PROVISIONING",
  "SUSPENDED",
  "NOT_READY",
  "READY",
] as const;
export type FactoryReadinessStatus = (typeof FACTORY_READINESS_STATUSES)[number];

export const RESOURCE_STRATEGIES = ["FIXED", "MAX_AUTHORIZED"] as const;
export type ResourceStrategy = (typeof RESOURCE_STRATEGIES)[number];
export const isResourceStrategy = (v: unknown): v is ResourceStrategy => typeof v === "string" && (RESOURCE_STRATEGIES as readonly string[]).includes(v);

export const DELIVERY_TARGETS = ["LOCAL_VERIFIED", "PR_VERIFIED", "STAGING_VERIFIED", "PRODUCTION_VERIFIED"] as const;
export type DeliveryTarget = (typeof DELIVERY_TARGETS)[number];
export const isDeliveryTarget = (v: unknown): v is DeliveryTarget => typeof v === "string" && (DELIVERY_TARGETS as readonly string[]).includes(v);

export const REQUIREMENT_SOURCE_KINDS = ["direct", "ceo_research"] as const;
export type RequirementSourceKind = (typeof REQUIREMENT_SOURCE_KINDS)[number];
export const isRequirementSourceKind = (v: unknown): v is RequirementSourceKind => typeof v === "string" && (REQUIREMENT_SOURCE_KINDS as readonly string[]).includes(v);

export const REQUIREMENT_STATES = ["draft", "accepted", "superseded", "rejected"] as const;
export type RequirementState = (typeof REQUIREMENT_STATES)[number];

export const EVIDENCE_CLASSIFICATIONS = ["OBSERVED", "VERIFIED", "INFERRED", "UNKNOWN", "BLOCKED"] as const;
export type EvidenceClassification = (typeof EVIDENCE_CLASSIFICATIONS)[number];

export const FACTORY_STAGES = [
  "INTAKE",
  "DISCOVERY",
  "DESIGN",
  "IMPLEMENTATION",
  "VERIFICATION",
  "BOUNDED_REPAIR",
  "CANDIDATE",
  "PR_AND_CI",
  "RELEASE",
  "POST_RELEASE_VERIFICATION",
  "DELIVERY",
] as const;
export type FactoryStage = (typeof FACTORY_STAGES)[number];

// What keeps a target closed to new work: nothing on this installation carries out what it asks for outside Orbit Web, or
// the account's policy does not allow it.
export const FACTORY_TARGET_CLOSED_BY = ["installation", "policy"] as const;
export type FactoryTargetClosedBy = (typeof FACTORY_TARGET_CLOSED_BY)[number];

export interface FactoryClosedTarget {
  target: DeliveryTarget;
  by: FactoryTargetClosedBy;
}

export interface FactoryReadinessBlocker {
  code: string;
  message: string;
  remedy: string | null;
}

export interface FactoryReadinessView {
  status: FactoryReadinessStatus;
  departmentId: string | null;
  departmentName: string | null;
  departmentVersion: number | null;
  positionId: string | null;
  positions: number;
  headcount: number;
  employeeId: string | null;
  employeeName: string | null;
  employeeVersion: number | null;
  employment: Employment | null;
  appointmentId: string | null;
  appointmentState: AppointmentState | null;
  slotRevision: number | null;
  sandboxState: SandboxState | null;
  runtime: RuntimeKind | null;
  connectionId: string | null;
  model: string | null;
  effort: string | null;
  // Whether it may search the web by its provider's own search (null: there is no engineer).
  webSearch: boolean | null;
  resourceStrategy: ResourceStrategy;
  resources?: ResourceProfile | null;
  consentGranted: boolean;
  suspended: boolean;
  suspendedReason: string | null;
  activeOrderId: string | null;
  queuedOrders: number;
  supportedTargets: DeliveryTarget[];
  closedTargets: FactoryClosedTarget[];
  blockers: FactoryReadinessBlocker[];
  asOf: string;
}

export interface FactoryProvisionResult {
  department: Department;
  positionId: string;
  created: boolean;
  readiness: FactoryReadinessView;
}

export interface FactorySetupEngineerRequest {
  name: string;
  connectionId: string;
  runtime: RuntimeKind;
  model: string;
  effort: string | null;
  webSearch: boolean;
  resources?: ResourceProfile;
  resourceStrategy: ResourceStrategy;
  consentGranted: boolean;
  skipProbation: boolean;
  // Why it starts without a probation, as its record says it (absent: that its owner set it up so).
  skipReason?: string;
}

export interface FactoryUpdateEngineerRequest {
  name?: string;
  connectionId?: string;
  runtime?: RuntimeKind;
  model?: string;
  effort?: string | null;
  webSearch?: boolean;
  resources?: ResourceProfile;
  resourceStrategy?: ResourceStrategy;
  note?: string;
}

export interface FactorySuspensionRequest {
  reason: string;
  held?: "pause" | "cancel";
}

export interface FactoryDisableRequest {
  reason: string;
}

export interface AcceptanceCriterionSpec {
  id: string;
  description: string;
}

export interface FactoryRequirementDraftRequest {
  sourceKind: RequirementSourceKind;
  conversationId: string | null;
  proposalId: string | null;
  sourceMissionIds: string[];
  sourceRecordIds: string[];
  handoffHashes: string[];
  fileHashes: string[];
  objective: string;
  functionalRequirements: string[];
  nonFunctionalRequirements: string[];
  acceptanceCriteria: AcceptanceCriterionSpec[];
  constraints: string[];
  exclusions: string[];
  risks: string[];
  deliverables: Deliverable[];
  projectBindingId: string | null;
}

export interface FactoryRequirementRevisionView {
  id: string;
  requirementId: string;
  revisionNo: number;
  formatRevision: number;
  digest: string;
  state: RequirementState;
  sourceKind: RequirementSourceKind;
  conversationId: string | null;
  proposalId: string | null;
  sourceMissionIds: string[];
  sourceRecordIds: string[];
  handoffHashes: string[];
  fileHashes: string[];
  objective: string;
  functionalRequirements: string[];
  nonFunctionalRequirements: string[];
  acceptanceCriteria: AcceptanceCriterionSpec[];
  constraints: string[];
  exclusions: string[];
  risks: string[];
  deliverables: Deliverable[];
  projectBindingId: string | null;
  acceptedBy: string | null;
  acceptedAt: string | null;
  createdBy: string;
  createdAt: string;
}

export interface FactoryRequirementView {
  id: string;
  state: RequirementState;
  version: number;
  revisionId: string;
  revisionNo: number;
  digest: string;
  current: FactoryRequirementRevisionView;
  createdAt: string;
  updatedAt: string;
}

export interface FactoryAcceptRequirementRequest {
  revisionId: string;
  digest: string;
  note: string;
}

export interface FactoryTransferRequest {
  revisionId: string;
  requirementDigest: string;
  projectBindingId: string | null;
  bindingRevision: number | null;
  bindingDigest: string | null;
  deliveryTarget: DeliveryTarget;
  expectedAssignee: ExpectedAssignee;
  priority: number;
  deadline: string | null;
  workOrderCpuCeilingMillis: number | null;
  workOrderMemoryCeilingMiB: number | null;
  note: string;
}

export interface ProjectBindingExportPolicy {
  allowedProviders: RuntimeKind[];
  allowRawDataExport: boolean;
}

// What the owner lets the Factory's work on one project do. A right holds when it is used: work already under way is held to
// the binding as it is now, and what it was decided under stays in the binding's history. Nothing stands here that nothing
// holds the work to: a rule nobody reads would only be believed in.
export interface ProjectBindingConfig {
  // The company's repositories the work may use: its pull requests go to one of these, and to no other.
  allowedRepositoryIds: string[];
  // The branches a change may be proposed onto, by name; the work starts from the first. None: each repository's default
  // branch, and only that.
  baseBranches: string[];
  // What the name of a branch the Factory makes begins with (null: any name).
  branchPrefix: string | null;
  // Whether a verified change may be proposed to its repository without asking the owner -- where the installation and the
  // account's policy both let it as well.
  automaticPullRequests: boolean;
  // Whether a change may touch a protected path, or a file that decides how changes are built and checked, at all: each
  // that does waits for the owner. Off: it is refused.
  allowSensitiveChanges: boolean;
  // Where the work may change something that runs -- deploy it, roll it back, write its database -- by name. None: wherever
  // the account's policy lets it.
  environments: string[];
  // The databases the work may read (none named: those its employee's access lets it).
  databaseConnectionIds: string[];
  // Files and folders held apart, from the repository's root: a name covers what is beneath it; * is anything within one
  // name, ** any number of folders.
  protectedPaths: string[];
  // The workflows and pipelines that have to pass on the very commit of a pull request before the work is taken for what it
  // is to deliver. None named for a repository: nothing says what has to pass there, so nothing passes.
  requiredWorkflows: ProjectRequiredWorkflow[];
  dataExportPolicy: ProjectBindingExportPolicy;
  maxSpendUsd: number | null;
}

export interface ProjectBindingView {
  id: string;
  name: string;
  revision: number;
  digest: string;
  config: ProjectBindingConfig;
  archived: boolean;
  version: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateProjectBindingRequest {
  name: string;
  config: ProjectBindingConfig;
}

export interface UpdateProjectBindingRequest {
  name?: string;
  config?: ProjectBindingConfig;
}

export interface FactoryTransferResult {
  order: FactoryOrderView;
  missionId: string;
  assignmentId: string;
  state: string;
  transferDecisionId: string;
  transferDigest: string;
  requirementDigest: string;
}

export interface FactoryTestCheckEvidence {
  name: string;
  kind: string | null;
  command: string | null;
  cwd: string | null;
  verdict: "PASS" | "FAIL";
  exitCode: number | null;
  durationMs: number | null;
  passed: number;
  failed: number;
  skipped: number;
  outputDigest: string | null;
}

export interface FactoryTestEvidenceSummary {
  verdict: "PASS" | "FAIL" | "PENDING";
  passedCount: number;
  failedCount: number;
  skippedCount: number;
  receiptCount: number;
  criteriaCovered: string[];
  suite: string | null;
  candidateRef: string | null;
  baseCommit: string | null;
  candidateCommit: string | null;
  candidateTree: string | null;
  artifactHash: string | null;
  verifiedAt: string | null;
  checks: FactoryTestCheckEvidence[];
}

// Where a work order's pull request stands (0.9.0), read off what is written down of it and never out of a sentence:
//   not_applicable    its delivery target asks for none
//   not_opened        none was proposed yet
//   pending_approval  a person of the account decides on it
//   opening           it may go, and Orbit Web is opening it
//   opened            it is out there, at the commit that was verified
//   unknown           it was sent, and what came of it is being looked up
//   needs_you         a person has to say what becomes of it
//   outdated          it is of an earlier candidate, or what it was made on has moved since
//   failed            it was not opened, and Orbit Web does not try again by itself
export const FACTORY_PULL_REQUEST_STATUSES = ["not_applicable", "not_opened", "pending_approval", "opening", "opened", "unknown", "needs_you", "outdated", "failed"] as const;
export type FactoryPullRequestStatus = (typeof FACTORY_PULL_REQUEST_STATUSES)[number];

// What a person may do about one now: call it off, have its provider read again (which writes nothing out there), have Orbit
// Web go on with it, end it, or put the same change before themselves again.
export const FACTORY_PULL_REQUEST_ACTS = ["cancel", "look", "again", "stop", "propose"] as const;
export type FactoryPullRequestAct = (typeof FACTORY_PULL_REQUEST_ACTS)[number];

export interface FactoryPullRequestReview {
  status: FactoryPullRequestStatus;
  // The pull request itself, once it is out there: as its provider had it when it was last read.
  url: string | null;
  number: number | null;
  state: "open" | "merged" | "closed" | null;
  draft: boolean;
  title: string | null;
  // The repository, by its provider's names.
  target: string | null;
  headBranch: string | null;
  baseBranch: string | null;
  // The commit its branch is made at, the one it was verified on, and the tree that was verified.
  headCommit: string | null;
  baseCommit: string | null;
  tree: string | null;
  // Its branch is in the repository, with or without a pull request.
  branchOut: boolean;
  // Let go by the account's policy and the project's own word, without anybody's approval.
  automatic: boolean;
  approvalId: string | null;
  proposalId: string | null;
  intentId: string | null;
  // Why it waits, why nobody knows, or why it came to nothing (null: there is nothing to say).
  reason: string | null;
  // When Orbit Web goes on with it by itself (null: it does not).
  nextAt: string | null;
  may: FactoryPullRequestAct[];
  // The others that were opened for the same work, the last first.
  earlier: { number: number; url: string; state: "open" | "merged" | "closed" }[];
}

// One thing the Factory proposed to do outside Orbit Web, and what became of it.
export interface FactoryEffectView {
  proposalId: string;
  actionKind: string;
  operationKind: string;
  environment: string;
  providerTarget: string;
  operationDigest: string;
  fingerprint: string;
  proposalState: string;
  automatic: boolean;
  // The approval it waits for or was let go by, or the policy's decision when nobody was asked.
  approvalKey: string | null;
  endedReason: string | null;
  intentId: string | null;
  intentState: string | null;
  step: string | null;
  nextAt: string | null;
  resultSummary: Record<string, unknown> | null;
  errorDetail: string | null;
  createdAt: string;
  updatedAt: string;
}

// POST /api/factory/orders/:id/proposals -- one thing done outside Orbit Web in one step, asked for by the account's owner.
// (A pull request is not among them: the work order's own engineer proposes it, of the candidate that was verified.)
export const FACTORY_ONE_STEP_OPERATIONS = ["git_merge", "staging_deploy", "db_external_write", "production_deploy", "production_migrate", "rollback"] as const;
export type FactoryOneStepOperation = (typeof FACTORY_ONE_STEP_OPERATIONS)[number];

export interface FactoryProposalInput {
  operationKind: FactoryOneStepOperation;
  environment: string;
  providerTarget: string;
  payload: Record<string, unknown>;
  preconditions?: Record<string, unknown>;
  summary?: string;
  ttlSeconds?: number;
}

const PROPOSAL_FIELDS = ["operationKind", "environment", "providerTarget", "payload", "preconditions", "summary", "ttlSeconds"];

const isWord = (v: unknown, max: number): v is string => typeof v === "string" && v.trim() !== "" && v.length <= max;

export function checkFactoryProposal(v: unknown): Checked<FactoryProposalInput> {
  if (!isRecord(v)) return { ok: false, errors: ["body must be an object"] };
  const errors = unknownFields(v, PROPOSAL_FIELDS);
  // (What has to pass before a merge is the project's to say, on its binding: nobody who asks for the merge says it.)
  if (isRecord(v.payload) && "requiredWorkflows" in v.payload) errors.push("payload.requiredWorkflows is not a field of this request: the project's binding names the checks that have to pass");
  if (v.operationKind === "pull_request") errors.push("a pull request is proposed by the work order's own engineer, of the candidate that was verified");
  else if (!(FACTORY_ONE_STEP_OPERATIONS as readonly unknown[]).includes(v.operationKind)) errors.push(`operationKind is one of: ${FACTORY_ONE_STEP_OPERATIONS.join(", ")}`);
  if (!isWord(v.environment, 64)) errors.push("environment is required (at most 64 characters)");
  if (!isWord(v.providerTarget, 300)) errors.push("providerTarget is required (at most 300 characters)");
  if (!isRecord(v.payload)) errors.push("payload must be an object");
  if (v.preconditions !== undefined && !isRecord(v.preconditions)) errors.push("preconditions must be an object");
  if (v.summary !== undefined && !isWord(v.summary, 1000)) errors.push("summary is text of at most 1000 characters");
  if (v.ttlSeconds !== undefined && !(typeof v.ttlSeconds === "number" && Number.isInteger(v.ttlSeconds) && v.ttlSeconds > 0)) errors.push("ttlSeconds is a whole number of seconds");
  return checked(errors, () => v as unknown as FactoryProposalInput);
}

// What an act on a pull request answers with: the work order as it stands now, and what there is to say of what was found.
export interface FactoryPullRequestAnswer {
  order: FactoryOrderView;
  said: string | null;
}

// POST /api/factory/intents/:id/decision -- what a person decides of one nobody else can settle.
export const FACTORY_INTENT_DECISIONS = ["again", "stop"] as const;
export type FactoryIntentDecision = (typeof FACTORY_INTENT_DECISIONS)[number];

export function checkFactoryIntentDecision(v: unknown): Checked<{ decision: FactoryIntentDecision }> {
  if (!isRecord(v)) return { ok: false, errors: ["body must be an object"] };
  const errors = unknownFields(v, ["decision"]);
  if (!(FACTORY_INTENT_DECISIONS as readonly unknown[]).includes(v.decision)) errors.push(`decision is one of: ${FACTORY_INTENT_DECISIONS.join(", ")}`);
  return checked(errors, () => ({ decision: v.decision as FactoryIntentDecision }));
}

// POST /api/factory/proposals/:id/cancel
export function checkFactoryCancelProposal(v: unknown): Checked<{ reason: string }> {
  const body = v === undefined || v === null ? {} : v;
  if (!isRecord(body)) return { ok: false, errors: ["body must be an object"] };
  const errors = unknownFields(body, ["reason"]);
  if (body.reason !== undefined && (typeof body.reason !== "string" || body.reason.length > 500)) errors.push("reason is text of at most 500 characters");
  return checked(errors, () => ({ reason: typeof body.reason === "string" && body.reason.trim() !== "" ? body.reason.trim() : "Cancelled by its owner." }));
}

// POST /api/factory/releases/:id/verify -- what its owner saw where it was put, once it was carried out.
export const FACTORY_MIGRATION_STATES = ["applied", "pending", "failed", "not_applicable"] as const;
export type FactoryMigrationState = (typeof FACTORY_MIGRATION_STATES)[number];

export interface FactoryReleaseObservation {
  // What runs there (null: nobody could tell).
  servingRevision: string | null;
  servingArtifactDigest: string | null;
  healthOk: boolean;
  smokeOk: boolean;
  migrationState?: FactoryMigrationState;
}

const OBSERVATION_FIELDS = ["servingRevision", "servingArtifactDigest", "healthOk", "smokeOk", "migrationState"];

export function checkFactoryReleaseObservation(v: unknown): Checked<FactoryReleaseObservation> {
  if (!isRecord(v)) return { ok: false, errors: ["body must be an object"] };
  const errors = unknownFields(v, OBSERVATION_FIELDS);
  for (const field of ["servingRevision", "servingArtifactDigest"]) if (v[field] !== null && !isWord(v[field], 200)) errors.push(`${field} is text of at most 200 characters, or null when nobody could tell`);
  for (const field of ["healthOk", "smokeOk"]) if (typeof v[field] !== "boolean") errors.push(`${field} is true or false`);
  if (v.migrationState !== undefined && !(FACTORY_MIGRATION_STATES as readonly unknown[]).includes(v.migrationState)) errors.push(`migrationState is one of: ${FACTORY_MIGRATION_STATES.join(", ")}`);
  return checked(errors, () => v as unknown as FactoryReleaseObservation);
}

export interface FactoryDeliveryReviewView {
  orderId: string;
  deliveryTarget: DeliveryTarget;
  stage: FactoryStage;
  state: string;
  testEvidence: FactoryTestEvidenceSummary;
  pullRequest: FactoryPullRequestReview;
  checks: FactoryChecksReview;
  // How often it was mended for its checks (null: none of its pull requests is without having passed them).
  repairs: FactoryRepairsView | null;
  // What keeps it from being what its delivery target says, in words (none: it is, as far as anything out there says).
  short: string[];
  // Where each step of it stands, in the order they are taken; and whose move is next.
  steps: FactoryDeliveryStepView[];
  next: FactoryNextView;
}

export interface FactoryOrderView {
  id: string;
  requirementId: string;
  sourceRevisionId: string;
  transferDecisionId: string;
  missionId: string;
  rootAssignmentId: string;
  employeeId: string;
  departmentId: string;
  deliveryTarget: DeliveryTarget;
  requirementDigest: string;
  transferDigest: string;
  projectBindingId: string | null;
  bindingRevision: number | null;
  mandatoryChecks: string[];
  excludedStages: { stage: FactoryStage; reason: string }[];
  stage: FactoryStage;
  state: string;
  assignmentState: string;
  missionState: string;
  checkpoints: FactoryCheckpointView[];
  receipts: FactoryEngineReceiptView[];
  verificationReceipts?: FactoryVerificationReceiptView[];
  evidence?: FactoryEvidenceRecordView[];
  actions: FactoryEffectView[];
  deliveryReview: FactoryDeliveryReviewView;
  publicationState: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export const ENGINE_COMMAND_CATEGORIES = ["discovery", "requirements", "engineering", "qa", "skills", "evidence", "capability"] as const;
export type EngineCommandCategory = (typeof ENGINE_COMMAND_CATEGORIES)[number];

export interface FactoryEngineCommandView {
  id: string;
  version: string;
  category: EngineCommandCategory;
  description: string;
  readOnly: boolean;
  externalEffect: boolean;
}

export interface FactoryOrbitDefaultsView {
  scope: "software_factory_only";
  autoApproveShippedPlugin: boolean;
  fullOrbitPluginAccess: boolean;
  // Whether this installation lets a pull request be opened without its owner's approval at all; a project's binding and
  // the account's policy must each let it too.
  automaticPullRequests: boolean;
  protectedBoundariesPreserved: true;
}

export interface FactoryEngineStatusView {
  installed: boolean;
  version: string | null;
  commit: string | null;
  digest: string | null;
  fileCount: number;
  manifestPresent: boolean;
  manifestValid: boolean;
  manifestError: string | null;
  hooksExcluded: boolean;
  pluginDir?: string | null;
  cliScripts?: string[];
  skills?: string[];
  agents?: string[];
  defaults?: FactoryOrbitDefaultsView;
  consent: {
    approved: boolean;
    autoApproved?: boolean;
    approvedDigest: string | null;
    matchesInstalled: boolean;
    decidedBy: string | null;
    decidedAt: string | null;
    revokedAt: string | null;
    reason: string;
  };
  commands: FactoryEngineCommandView[];
}

export interface FactoryEngineConsentRequest {
  digest: string;
  approved: boolean;
  reason: string;
}

export interface FactoryEngineReceiptView {
  id: string;
  orderId: string;
  runId: string;
  assignmentId: string;
  fence: number;
  commandId: string;
  commandVersion: string;
  engineDigest: string;
  runtime: string;
  argsDigest: string;
  exitCode: number | null;
  outcome: "ok" | "error" | "refused";
  outputDigest: string;
  outputBytes: number;
  truncated: boolean;
  createdAt: string;
}

export const VERIFICATION_VERDICTS = ["PASS", "FAIL", "INVALIDATED"] as const;
export type VerificationVerdict = (typeof VERIFICATION_VERDICTS)[number];

export interface FactoryCheckpointView {
  id: string;
  orderId: string;
  assignmentId: string;
  fence: number;
  orderDigest: string;
  requirementDigest: string;
  stage: FactoryStage;
  completedStep: string;
  nextPrecondition: string | null;
  candidateRef: string | null;
  baseCommit: string | null;
  candidateCommit: string | null;
  candidateTree: string | null;
  inputPins: Record<string, string>;
  engineDigest: string | null;
  adapterDigests: Record<string, string>;
  receiptRefs: string[];
  consumedBudgets: Record<string, number>;
  currentRuntime: string | null;
  waitingReason: string | null;
  pendingDecisionKey: string | null;
  externalOpRef: string | null;
  repairCount: number;
  createdAt: string;
}

export interface FactoryEvidenceRecordView {
  id: string;
  orderId: string;
  criterionKey: string | null;
  classification: EvidenceClassification;
  sourceKind: string;
  environment: string;
  revision: string;
  observedAt: string;
  freshnessSeconds: number;
  redactedRef: string;
  summary: string;
  conflictWithId: string | null;
  recordedBy: string;
  createdAt: string;
}

export interface FactoryVerificationReceiptView {
  id: string;
  orderId: string;
  criterionKey: string;
  requirementDigest: string;
  transferDigest: string;
  sourceCommit: string;
  candidateTree: string;
  suiteKey: string;
  suiteVersion: string;
  fixtureRevision: string;
  environment: string;
  runtime: string;
  runnerKey: string;
  expectedTests: string[];
  executedTests: string[];
  passedCount: number;
  failedCount: number;
  skippedCount: number;
  verdict: VerificationVerdict;
  invalidationReason: string | null;
  artifactHash: string;
  verifierSignature: string;
  verifiedAt: string;
}

export interface FactoryRecordEvidenceRequest {
  criterionKey: string | null;
  classification: EvidenceClassification;
  sourceKind: string;
  environment: string;
  revision: string;
  observedAt: string;
  freshnessSeconds: number;
  redactedRef: string;
  summary: string;
  conflictWithId: string | null;
}

// ---- validators ----------------------------------------------------------------------------------------------------

export function checkFactorySetupEngineer(body: unknown): Checked<FactorySetupEngineerRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["name", "connectionId", "runtime", "model", "effort", "webSearch", "resources", "resourceStrategy", "consentGranted", "skipProbation", "skipReason"]);
  const name = body.name === undefined ? FACTORY_DEFAULT_ENGINEER_NAME : line(body.name, 80);
  if (name === null) errors.push("name must be 1..80 characters");
  if (!isWorkforceId(body.connectionId)) errors.push("connectionId must be a valid connection id");
  if (!isRuntimeKind(body.runtime)) errors.push(`runtime must be one of ${RUNTIME_KINDS.join(", ")}`);
  const model = line(body.model, 120);
  if (model === null) errors.push("model is required");
  let effort: string | null = null;
  if (body.effort !== undefined && body.effort !== null) {
    effort = line(body.effort, 40);
    if (effort === null) errors.push("effort must be a short string or null");
  }
  const webSearch = body.webSearch === undefined ? false : body.webSearch;
  if (typeof webSearch !== "boolean") errors.push("webSearch must be a boolean");
  const resourceStrategy = body.resourceStrategy === undefined ? "MAX_AUTHORIZED" : body.resourceStrategy;
  if (!isResourceStrategy(resourceStrategy)) errors.push(`resourceStrategy must be one of ${RESOURCE_STRATEGIES.join(", ")}`);
  let resources: ResourceProfile | undefined;
  if (body.resources !== undefined) {
    const r = checkResourceProfile(body.resources);
    if (!r.ok) errors.push(...r.errors.map((e) => `resources.${e}`));
    else resources = r.value;
  }
  if (typeof body.consentGranted !== "boolean") errors.push("consentGranted must be a boolean");
  const skipProbation = body.skipProbation === undefined ? true : body.skipProbation;
  if (typeof skipProbation !== "boolean") errors.push("skipProbation must be a boolean");
  const skipReason = body.skipReason === undefined ? "Owner configured the Software Factory Engineer." : text(body.skipReason, 500, !skipProbation);
  if (skipReason === null) errors.push("skipReason must be valid text");
  return checked(errors, () => ({
    name: name as string,
    connectionId: body.connectionId as string,
    runtime: body.runtime as RuntimeKind,
    model: model as string,
    effort,
    webSearch: webSearch as boolean,
    ...(resources !== undefined ? { resources } : {}),
    resourceStrategy: resourceStrategy as ResourceStrategy,
    consentGranted: body.consentGranted as boolean,
    skipProbation: skipProbation as boolean,
    skipReason: skipReason as string,
  }));
}

export function checkFactoryUpdateEngineer(body: unknown): Checked<FactoryUpdateEngineerRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["name", "connectionId", "runtime", "model", "effort", "webSearch", "resources", "resourceStrategy", "note"]);
  const out: FactoryUpdateEngineerRequest = {};
  if (body.name !== undefined) {
    const n = line(body.name, 80);
    if (n === null) errors.push("name must be 1..80 characters");
    else out.name = n;
  }
  if (body.connectionId !== undefined) {
    if (!isWorkforceId(body.connectionId)) errors.push("connectionId must be a valid id");
    else out.connectionId = body.connectionId;
  }
  if (body.runtime !== undefined) {
    if (!isRuntimeKind(body.runtime)) errors.push(`runtime must be one of ${RUNTIME_KINDS.join(", ")}`);
    else out.runtime = body.runtime;
  }
  if (body.model !== undefined) {
    const m = line(body.model, 120);
    if (m === null) errors.push("model must be 1..120 characters");
    else out.model = m;
  }
  if (body.effort !== undefined) {
    if (body.effort === null) out.effort = null;
    else {
      const e = line(body.effort, 40);
      if (e === null) errors.push("effort must be a short string or null");
      else out.effort = e;
    }
  }
  if (body.webSearch !== undefined) {
    if (typeof body.webSearch !== "boolean") errors.push("webSearch must be a boolean");
    else out.webSearch = body.webSearch;
  }
  if (body.resources !== undefined) {
    const r = checkResourceProfile(body.resources);
    if (!r.ok) errors.push(...r.errors.map((e) => `resources.${e}`));
    else out.resources = r.value;
  }
  if (body.resourceStrategy !== undefined) {
    if (!isResourceStrategy(body.resourceStrategy)) errors.push(`resourceStrategy must be one of ${RESOURCE_STRATEGIES.join(", ")}`);
    else out.resourceStrategy = body.resourceStrategy;
  }
  if (body.note !== undefined) {
    const note = text(body.note, 500, true);
    if (note === null) errors.push("note must be <= 500 characters");
    else out.note = note;
  }
  return checked(errors, () => out);
}

export function checkFactorySuspension(body: unknown): Checked<FactorySuspensionRequest> {
  if (body === undefined || body === null) return { ok: true, value: { reason: "" } };
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["reason", "held"]);
  const reason = body.reason === undefined ? "" : text(body.reason, 500, true);
  if (reason === null) errors.push("reason must be <= 500 characters");
  let held: "pause" | "cancel" | undefined;
  if (body.held !== undefined) {
    if (body.held !== "pause" && body.held !== "cancel") errors.push("held must be pause or cancel");
    else held = body.held;
  }
  return checked(errors, () => ({ reason: reason as string, ...(held !== undefined ? { held } : {}) }));
}

export function checkFactoryDisable(body: unknown): Checked<FactoryDisableRequest> {
  if (body === undefined || body === null) return { ok: true, value: { reason: "" } };
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["reason"]);
  const reason = body.reason === undefined ? "" : text(body.reason, 500, true);
  if (reason === null) errors.push("reason must be <= 500 characters");
  return checked(errors, () => ({ reason: reason as string }));
}

export function checkFactoryRequirementDraft(body: unknown): Checked<FactoryRequirementDraftRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, [
    "sourceKind",
    "conversationId",
    "proposalId",
    "sourceMissionIds",
    "sourceRecordIds",
    "handoffHashes",
    "fileHashes",
    "objective",
    "functionalRequirements",
    "nonFunctionalRequirements",
    "acceptanceCriteria",
    "constraints",
    "exclusions",
    "risks",
    "deliverables",
    "projectBindingId",
  ]);
  if (!isRequirementSourceKind(body.sourceKind)) errors.push(`sourceKind must be one of ${REQUIREMENT_SOURCE_KINDS.join(", ")}`);
  const conversationId = body.conversationId === undefined || body.conversationId === null ? null : isWorkforceId(body.conversationId) ? body.conversationId : undefined;
  if (conversationId === undefined) errors.push("conversationId must be a UUID or null");
  const proposalId = body.proposalId === undefined || body.proposalId === null ? null : isWorkforceId(body.proposalId) ? body.proposalId : undefined;
  if (proposalId === undefined) errors.push("proposalId must be a UUID or null");
  const uuidList = (v: unknown, name: string): string[] => {
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.length > 40 || !v.every(isWorkforceId)) {
      errors.push(`${name} must be an array of up to 40 UUIDs`);
      return [];
    }
    return v;
  };
  const hashList = (v: unknown, name: string): string[] => {
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.length > 64 || !v.every((x) => typeof x === "string" && SHA256.test(x))) {
      errors.push(`${name} must be an array of sha-256 hex strings`);
      return [];
    }
    return v;
  };
  const sourceMissionIds = uuidList(body.sourceMissionIds, "sourceMissionIds");
  const sourceRecordIds = uuidList(body.sourceRecordIds, "sourceRecordIds");
  const handoffHashes = hashList(body.handoffHashes, "handoffHashes");
  const fileHashes = hashList(body.fileHashes, "fileHashes");
  const objective = text(body.objective, 4000);
  if (objective === null) errors.push("objective is required (1..4000 characters)");
  const functionalRequirements = body.functionalRequirements === undefined ? [] : lines(body.functionalRequirements, 50, 500);
  if (functionalRequirements === null) errors.push("functionalRequirements must be up to 50 non-empty items");
  const nonFunctionalRequirements = body.nonFunctionalRequirements === undefined ? [] : lines(body.nonFunctionalRequirements, 50, 500);
  if (nonFunctionalRequirements === null) errors.push("nonFunctionalRequirements must be up to 50 non-empty items");
  const constraints = body.constraints === undefined ? [] : lines(body.constraints, 50, 500);
  if (constraints === null) errors.push("constraints must be up to 50 non-empty items");
  const exclusions = body.exclusions === undefined ? [] : lines(body.exclusions, 50, 500);
  if (exclusions === null) errors.push("exclusions must be up to 50 non-empty items");
  const risks = body.risks === undefined ? [] : lines(body.risks, 50, 500);
  if (risks === null) errors.push("risks must be up to 50 non-empty items");

  const acceptanceCriteria: AcceptanceCriterionSpec[] = [];
  if (!Array.isArray(body.acceptanceCriteria) || body.acceptanceCriteria.length === 0 || body.acceptanceCriteria.length > 50) {
    errors.push("acceptanceCriteria must contain 1..50 identified items");
  } else {
    const seen = new Set<string>();
    for (const item of body.acceptanceCriteria) {
      if (!isRecord(item)) {
        errors.push("each acceptance criterion must be an object with id and description");
        continue;
      }
      const cid = line(item.id, 64);
      const desc = line(item.description, 500);
      if (cid === null || desc === null) errors.push("each acceptance criterion needs non-empty id and description");
      else if (seen.has(cid)) errors.push(`duplicate acceptance criterion id: ${cid}`);
      else {
        seen.add(cid);
        acceptanceCriteria.push({ id: cid, description: desc });
      }
    }
  }

  const deliverables: Deliverable[] = [];
  if (!Array.isArray(body.deliverables) || body.deliverables.length === 0 || body.deliverables.length > 12) {
    errors.push("deliverables must contain 1..12 items");
  } else {
    for (const d of body.deliverables) {
      if (!isRecord(d)) {
        errors.push("each deliverable must be an object");
        continue;
      }
      const dname = line(d.name, 120);
      const required = d.required === undefined ? true : d.required;
      if (dname === null || typeof required !== "boolean") errors.push("deliverable needs valid name and boolean required");
      else deliverables.push({ name: dname, required });
    }
  }

  const projectBindingId = body.projectBindingId === undefined || body.projectBindingId === null ? null : isWorkforceId(body.projectBindingId) ? body.projectBindingId : undefined;
  if (projectBindingId === undefined) errors.push("projectBindingId must be a UUID or null");

  return checked(errors, () => ({
    sourceKind: body.sourceKind as RequirementSourceKind,
    conversationId: conversationId as string | null,
    proposalId: proposalId as string | null,
    sourceMissionIds,
    sourceRecordIds,
    handoffHashes,
    fileHashes,
    objective: objective as string,
    functionalRequirements: functionalRequirements as string[],
    nonFunctionalRequirements: nonFunctionalRequirements as string[],
    acceptanceCriteria,
    constraints: constraints as string[],
    exclusions: exclusions as string[],
    risks: risks as string[],
    deliverables,
    projectBindingId: projectBindingId as string | null,
  }));
}

// ---- a requirement an employee prepared (0.9.1, ADR 0069) -------------------------------------------------------------------

// The file of a result that says what is to be changed, as a requirement. It is a proposal and nothing more: the account's
// owner drafts a requirement from the result they accepted, and accepting and transferring that are theirs as for any other.
// It says what is to be built and how that is shown -- never where, by whom, or on whose word.
export const PREPARED_REQUIREMENT = "requirement.json";
export type PreparedRequirement = Pick<
  FactoryRequirementDraftRequest,
  "objective" | "functionalRequirements" | "nonFunctionalRequirements" | "acceptanceCriteria" | "constraints" | "exclusions" | "risks"
>;
const PREPARED_FIELDS: readonly (keyof PreparedRequirement)[] = ["objective", "functionalRequirements", "nonFunctionalRequirements", "acceptanceCriteria", "constraints", "exclusions", "risks"];
// What the Factory hands in for one: nobody who prepares it has to say.
export const PREPARED_DELIVERABLES: readonly Deliverable[] = [{ name: "report.md", required: true }];

// What it has to look like, for whoever writes one.
export const PREPARED_REQUIREMENT_FORM = `${PREPARED_REQUIREMENT} says what is to be changed as a requirement of the Software Factory's, for the owner to look at: it starts nothing. It is one JSON object with these fields and no others: "objective" (text: what is wrong or wanted, and what is to be true afterwards), "acceptanceCriteria" (1 to 50 of {"id": "AC-1", "description": "..."}, each of which a test can show), and -- each a list of short lines, left out where there is nothing to say -- "functionalRequirements", "nonFunctionalRequirements", "constraints", "exclusions" and "risks".`;

export function checkPreparedRequirement(v: unknown): Checked<PreparedRequirement> {
  if (!isRecord(v)) return { ok: false, errors: ["it is not one JSON object"] };
  const wrong = Object.keys(v).filter((k) => !(PREPARED_FIELDS as readonly string[]).includes(k)).map((k) => `${k} is not one of its fields`);
  const own = Object.fromEntries(PREPARED_FIELDS.flatMap((k) => (v[k] === undefined ? [] : [[k, v[k]]])));
  const r = checkFactoryRequirementDraft({ ...own, sourceKind: "direct", deliverables: PREPARED_DELIVERABLES });
  const errors = [...wrong, ...(r.ok ? [] : r.errors)];
  if (!r.ok || errors.length > 0) return { ok: false, errors };
  return { ok: true, value: Object.fromEntries(PREPARED_FIELDS.map((k) => [k, r.value[k]])) as unknown as PreparedRequirement };
}

// The same, as it stands in the file.
export function readPreparedRequirement(file: string): Checked<PreparedRequirement> {
  try {
    return checkPreparedRequirement(JSON.parse(file.replace(/^\uFEFF/, "")));
  } catch {
    return { ok: false, errors: ["it is not valid JSON"] };
  }
}

// POST /api/factory/requirements/from-result -- the draft of a requirement, as the accepted result of a mission prepared it.
// (`projectBindingId`: the project it is for; left out: the one project that holds every repository the work was given.)
export interface DraftFromResultRequest {
  missionId: string;
  projectBindingId?: string | null;
}

export function checkDraftFromResult(body: unknown): Checked<DraftFromResultRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["missionId", "projectBindingId"]);
  const { missionId, projectBindingId } = body;
  if (!isWorkforceId(missionId)) errors.push("missionId is the id of the mission whose result it is");
  if (projectBindingId !== undefined && projectBindingId !== null && !isWorkforceId(projectBindingId)) errors.push("projectBindingId must be a UUID or null");
  return checked(errors, () => ({ missionId: missionId as string, ...(projectBindingId === undefined ? {} : { projectBindingId: projectBindingId as string | null }) }));
}

export function checkFactoryAcceptRequirement(body: unknown): Checked<FactoryAcceptRequirementRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["revisionId", "digest", "note"]);
  if (!isWorkforceId(body.revisionId)) errors.push("revisionId must be a valid UUID");
  if (typeof body.digest !== "string" || !SHA256.test(body.digest)) errors.push("digest must be a 64-char sha-256 hex string");
  const note = body.note === undefined ? "" : text(body.note, 500, true);
  if (note === null) errors.push("note must be <= 500 characters");
  return checked(errors, () => ({ revisionId: body.revisionId as string, digest: body.digest as string, note: note as string }));
}

export function checkFactoryTransfer(body: unknown): Checked<FactoryTransferRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, [
    "revisionId",
    "requirementDigest",
    "projectBindingId",
    "bindingRevision",
    "bindingDigest",
    "deliveryTarget",
    "expectedAssignee",
    "priority",
    "deadline",
    "workOrderCpuCeilingMillis",
    "workOrderMemoryCeilingMiB",
    "note",
  ]);
  if (!isWorkforceId(body.revisionId)) errors.push("revisionId must be a valid UUID");
  if (typeof body.requirementDigest !== "string" || !SHA256.test(body.requirementDigest)) errors.push("requirementDigest must be a sha-256 hex string");
  const projectBindingId = body.projectBindingId === undefined || body.projectBindingId === null ? null : isWorkforceId(body.projectBindingId) ? body.projectBindingId : undefined;
  if (projectBindingId === undefined) errors.push("projectBindingId must be a UUID or null");
  let bindingRevision: number | null = null;
  if (body.bindingRevision !== undefined && body.bindingRevision !== null) {
    if (typeof body.bindingRevision !== "number" || !Number.isInteger(body.bindingRevision) || body.bindingRevision < 1) errors.push("bindingRevision must be a positive integer");
    else bindingRevision = body.bindingRevision;
  }
  let bindingDigest: string | null = null;
  if (body.bindingDigest !== undefined && body.bindingDigest !== null) {
    if (typeof body.bindingDigest !== "string" || !SHA256.test(body.bindingDigest)) errors.push("bindingDigest must be a sha-256 hex string");
    else bindingDigest = body.bindingDigest;
  }
  if (!isDeliveryTarget(body.deliveryTarget)) errors.push(`deliveryTarget must be one of ${DELIVERY_TARGETS.join(", ")}`);

  let expectedAssignee: ExpectedAssignee | null = null;
  if (!isRecord(body.expectedAssignee) || !isWorkforceId(body.expectedAssignee.employeeId)) {
    errors.push("expectedAssignee with employeeId, appointmentId and appointmentRevision is required");
  } else {
    const aId = body.expectedAssignee.appointmentId;
    const aRev = body.expectedAssignee.appointmentRevision;
    if (!isWorkforceId(aId) || typeof aRev !== "number" || !Number.isInteger(aRev) || aRev < 1) {
      errors.push("expectedAssignee requires valid appointmentId and positive integer appointmentRevision");
    } else {
      expectedAssignee = { employeeId: body.expectedAssignee.employeeId, appointmentId: aId, appointmentRevision: aRev };
    }
  }

  const priority = body.priority === undefined ? 5 : body.priority;
  if (typeof priority !== "number" || !Number.isInteger(priority) || priority < 1 || priority > 10) errors.push("priority must be an integer 1..10");
  let deadline: string | null = null;
  if (body.deadline !== undefined && body.deadline !== null) {
    if (typeof body.deadline !== "string" || Number.isNaN(Date.parse(body.deadline))) errors.push("deadline must be a valid ISO timestamp or null");
    else deadline = body.deadline;
  }
  const intOrNull = (v: unknown, name: string): number | null => {
    if (v === undefined || v === null) return null;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 1) {
      errors.push(`${name} must be a positive integer or null`);
      return null;
    }
    return v;
  };
  const workOrderCpuCeilingMillis = intOrNull(body.workOrderCpuCeilingMillis, "workOrderCpuCeilingMillis");
  const workOrderMemoryCeilingMiB = intOrNull(body.workOrderMemoryCeilingMiB, "workOrderMemoryCeilingMiB");
  const note = body.note === undefined ? "" : text(body.note, 500, true);
  if (note === null) errors.push("note must be <= 500 characters");

  return checked(errors, () => ({
    revisionId: body.revisionId as string,
    requirementDigest: body.requirementDigest as string,
    projectBindingId: projectBindingId as string | null,
    bindingRevision,
    bindingDigest,
    deliveryTarget: body.deliveryTarget as DeliveryTarget,
    expectedAssignee: expectedAssignee as ExpectedAssignee,
    priority: priority as number,
    deadline,
    workOrderCpuCeilingMillis,
    workOrderMemoryCeilingMiB,
    note: note as string,
  }));
}

const BINDING_FIELDS: readonly (keyof ProjectBindingConfig)[] = [
  "allowedRepositoryIds",
  "baseBranches",
  "branchPrefix",
  "automaticPullRequests",
  "allowSensitiveChanges",
  "environments",
  "databaseConnectionIds",
  "protectedPaths",
  "requiredWorkflows",
  "dataExportPolicy",
  "maxSpendUsd",
];
const BASE_BRANCHES_MAX = 20;
const BRANCH_PREFIX_MAX = 80;

// A rule over paths that can hold: from the root, a name in every part, no way out of the repository.
export const isPathRule = (v: string): boolean => {
  const parts = v.replace(/^\//, "").replace(/\/$/, "").split("/");
  return !v.includes("\\") && parts.every((p) => p !== "" && p !== "." && p !== "..");
};

function checkProjectBindingConfig(v: unknown, errors: string[]): ProjectBindingConfig | null {
  if (!isRecord(v)) {
    errors.push("config must be a JSON object");
    return null;
  }
  // A rule nobody reads is no rule: a field this does not know is refused, never dropped.
  errors.push(...unknownFields(v, BINDING_FIELDS).map((e) => `config.${e}`));
  const strList = (val: unknown, name: string, max = 50): string[] => {
    if (val === undefined) return [];
    const parsed = lines(val, max, 200);
    if (parsed === null) {
      errors.push(`config.${name} must be an array of up to ${max} strings`);
      return [];
    }
    return parsed;
  };
  const uuidList = (val: unknown, name: string, max = 50): string[] => {
    if (val === undefined) return [];
    if (!Array.isArray(val) || val.length > max || !val.every(isWorkforceId)) {
      errors.push(`config.${name} must be an array of up to ${max} UUIDs`);
      return [];
    }
    return val;
  };
  const flag = (val: unknown, name: string): boolean => {
    if (val !== undefined && typeof val !== "boolean") errors.push(`config.${name} must be true or false`);
    return val === true;
  };
  const baseBranches = strList(v.baseBranches, "baseBranches", BASE_BRANCHES_MAX);
  if (!baseBranches.every(isBranchName)) errors.push("config.baseBranches must name branches exactly, such as main or release/4.2");
  if (new Set(baseBranches).size !== baseBranches.length) errors.push("config.baseBranches must name each branch once");
  const branchPrefix = v.branchPrefix === undefined || v.branchPrefix === null ? null : v.branchPrefix;
  if (branchPrefix !== null && (typeof branchPrefix !== "string" || branchPrefix.length > BRANCH_PREFIX_MAX || !isBranchName(`${branchPrefix}x`))) {
    errors.push(`config.branchPrefix must be the beginning of a branch name, such as orbit/ (at most ${BRANCH_PREFIX_MAX} characters), or null`);
  }
  const protectedPaths = strList(v.protectedPaths, "protectedPaths");
  for (const p of protectedPaths) if (!isPathRule(p)) errors.push(`config.protectedPaths: "${p}" names no path of a repository`);
  let allowedProviders: RuntimeKind[] = [...RUNTIME_KINDS];
  let allowRawDataExport = false;
  if (v.dataExportPolicy !== undefined) {
    if (!isRecord(v.dataExportPolicy)) errors.push("config.dataExportPolicy must be an object");
    else {
      if (v.dataExportPolicy.allowedProviders !== undefined) {
        if (!Array.isArray(v.dataExportPolicy.allowedProviders) || !v.dataExportPolicy.allowedProviders.every(isRuntimeKind)) {
          errors.push(`config.dataExportPolicy.allowedProviders must be subset of ${RUNTIME_KINDS.join(", ")}`);
        } else {
          allowedProviders = [...new Set(v.dataExportPolicy.allowedProviders)];
        }
      }
      if (v.dataExportPolicy.allowRawDataExport !== undefined) {
        if (typeof v.dataExportPolicy.allowRawDataExport !== "boolean") errors.push("config.dataExportPolicy.allowRawDataExport must be a boolean");
        else allowRawDataExport = v.dataExportPolicy.allowRawDataExport;
      }
    }
  }
  let maxSpendUsd: number | null = null;
  if (v.maxSpendUsd !== undefined && v.maxSpendUsd !== null) {
    if (typeof v.maxSpendUsd !== "number" || !Number.isFinite(v.maxSpendUsd) || v.maxSpendUsd < 0) {
      errors.push("config.maxSpendUsd must be a non-negative number or null");
    } else maxSpendUsd = v.maxSpendUsd;
  }
  const allowedRepositoryIds = uuidList(v.allowedRepositoryIds, "allowedRepositoryIds");
  return {
    allowedRepositoryIds,
    baseBranches,
    branchPrefix: branchPrefix as string | null,
    automaticPullRequests: flag(v.automaticPullRequests, "automaticPullRequests"),
    allowSensitiveChanges: flag(v.allowSensitiveChanges, "allowSensitiveChanges"),
    environments: strList(v.environments, "environments"),
    databaseConnectionIds: uuidList(v.databaseConnectionIds, "databaseConnectionIds"),
    protectedPaths,
    requiredWorkflows: requiredWorkflowsOf(v.requiredWorkflows, allowedRepositoryIds, errors),
    dataExportPolicy: { allowedProviders, allowRawDataExport },
    maxSpendUsd,
  };
}

export function checkCreateProjectBinding(body: unknown): Checked<CreateProjectBindingRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["name", "config"]);
  const name = line(body.name, 120);
  if (name === null) errors.push("name is required (1..120 characters)");
  const config = checkProjectBindingConfig(body.config, errors);
  return checked(errors, () => ({ name: name as string, config: config as ProjectBindingConfig }));
}

export function checkUpdateProjectBinding(body: unknown): Checked<UpdateProjectBindingRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["name", "config"]);
  const out: UpdateProjectBindingRequest = {};
  if (body.name !== undefined) {
    const name = line(body.name, 120);
    if (name === null) errors.push("name must be 1..120 characters");
    else out.name = name;
  }
  if (body.config !== undefined) {
    const config = checkProjectBindingConfig(body.config, errors);
    if (config !== null) out.config = config;
  }
  if (out.name === undefined && out.config === undefined) errors.push("name or config is required");
  return checked(errors, () => out);
}

export function checkFactoryEngineConsent(body: unknown): Checked<FactoryEngineConsentRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["digest", "approved", "reason"]);
  if (typeof body.digest !== "string" || !SHA256.test(body.digest)) errors.push("digest must be a 64-char sha-256 hex string");
  if (typeof body.approved !== "boolean") errors.push("approved must be a boolean");
  const reason = body.reason === undefined ? "" : text(body.reason, 500, true);
  if (reason === null) errors.push("reason must be <= 500 characters");
  return checked(errors, () => ({ digest: body.digest as string, approved: body.approved as boolean, reason: reason as string }));
}

export function checkFactoryRecordEvidence(body: unknown): Checked<FactoryRecordEvidenceRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, [
    "criterionKey",
    "classification",
    "sourceKind",
    "environment",
    "revision",
    "observedAt",
    "freshnessSeconds",
    "redactedRef",
    "summary",
    "conflictWithId",
  ]);
  const criterionKey = body.criterionKey === undefined || body.criterionKey === null ? null : line(body.criterionKey, 64);
  if (body.criterionKey !== undefined && body.criterionKey !== null && criterionKey === null) errors.push("criterionKey must be 1..64 characters or null");
  if (typeof body.classification !== "string" || !(EVIDENCE_CLASSIFICATIONS as readonly string[]).includes(body.classification)) {
    errors.push(`classification must be one of ${EVIDENCE_CLASSIFICATIONS.join(", ")}`);
  }
  const sourceKind = line(body.sourceKind, 64);
  if (sourceKind === null) errors.push("sourceKind is required");
  const environment = line(body.environment, 64);
  if (environment === null) errors.push("environment is required");
  const revision = line(body.revision, 128);
  if (revision === null) errors.push("revision is required");
  const observedAt = typeof body.observedAt === "string" && !Number.isNaN(Date.parse(body.observedAt)) ? new Date(body.observedAt).toISOString() : null;
  if (observedAt === null) errors.push("observedAt must be an ISO timestamp");
  const freshnessSeconds = body.freshnessSeconds === undefined ? 3600 : body.freshnessSeconds;
  if (typeof freshnessSeconds !== "number" || !Number.isInteger(freshnessSeconds) || freshnessSeconds < 0 || freshnessSeconds > 86_400 * 30) {
    errors.push("freshnessSeconds must be an integer 0..2592000");
  }
  const redactedRef = line(body.redactedRef, 256);
  if (redactedRef === null) errors.push("redactedRef is required");
  const summary = text(body.summary, 2000);
  if (summary === null) errors.push("summary is required");
  const conflictWithId = body.conflictWithId === undefined || body.conflictWithId === null ? null : isWorkforceId(body.conflictWithId) ? body.conflictWithId : undefined;
  if (conflictWithId === undefined) errors.push("conflictWithId must be a UUID or null");
  return checked(errors, () => ({
    criterionKey: criterionKey as string | null,
    classification: body.classification as EvidenceClassification,
    sourceKind: sourceKind as string,
    environment: environment as string,
    revision: revision as string,
    observedAt: observedAt as string,
    freshnessSeconds: freshnessSeconds as number,
    redactedRef: redactedRef as string,
    summary: summary as string,
    conflictWithId: conflictWithId as string | null,
  }));
}
