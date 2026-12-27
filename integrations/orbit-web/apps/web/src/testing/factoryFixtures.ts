// What the API answers of the Software Factory, for the web app's tests.
import {
  FACTORY_DELIVERY_STEPS,
  type FactoryChecksReview,
  type FactoryCheckView,
  type FactoryDeliveryReviewView,
  type FactoryDeliveryStep,
  type FactoryDeliveryStepView,
  type FactoryEffectView,
  type FactoryOrderView,
  type FactoryPullRequestReview,
  type FactoryStepState,
  type ProjectBindingConfig,
  type ProjectBindingView,
  type ProjectRequiredWorkflow,
  type RepositoryCatalogEntry,
  type RepositoryWorkflowsView,
  type RepositoryWorkflowView,
} from "@orbit-web/contracts";
import { MISSION_ID } from "./officeFixtures";

export const ORDER_ID = "f0000000-0000-4000-8000-000000000001";
export const PROPOSAL_ID = "f0000000-0000-4000-8000-000000000002";
export const INTENT_ID = "f0000000-0000-4000-8000-000000000003";
export const BINDING_ID = "f0000000-0000-4000-8000-000000000004";
export const REPOSITORY_ID = "f0000000-0000-4000-8000-000000000005";
export const PULL_APPROVAL_ID = "apr-f0000000-0000-4000-8000-000000000006";

const HEAD = "1234567890abcdef1234567890abcdef12345678";
const BASE = "abcdef1234567890abcdef1234567890abcdef12";
const TREE = "d729977594745027e8649e3c7cda37aa64adb793";

// A pull request that waits for its owner's approval, unless `over` says otherwise.
export const pullRequest = (over: Partial<FactoryPullRequestReview> = {}): FactoryPullRequestReview => ({
  status: "pending_approval",
  url: null,
  number: null,
  state: null,
  draft: false,
  title: "Totals agree",
  target: "acme/tools",
  headBranch: "orbit/totals",
  baseBranch: "main",
  headCommit: HEAD,
  baseCommit: BASE,
  tree: TREE,
  branchOut: false,
  automatic: false,
  approvalId: PULL_APPROVAL_ID,
  proposalId: PROPOSAL_ID,
  intentId: null,
  reason: null,
  nextAt: null,
  may: ["cancel"],
  earlier: [],
  ...over,
});

// The workflow "CI" of acme/tools, which passed on the commit that was verified, unless `over` says otherwise.
export const factoryCheck = (over: Partial<FactoryCheckView> = {}): FactoryCheckView => ({
  provider: "github_actions",
  workflowId: "501",
  name: "CI",
  path: ".github/workflows/ci.yml",
  state: "passed",
  said: "success",
  url: "https://github.com/acme/tools/actions/runs/9001",
  runNumber: 7,
  attempt: 1,
  startedBy: "pull_request",
  tested: "merge",
  testedCommit: null,
  why: null,
  at: "2026-12-18T08:20:00.000Z",
  ...over,
});

// The checks of a work order whose pull request is not open yet, unless `over` says otherwise.
export const factoryChecks = (over: Partial<FactoryChecksReview> = {}): FactoryChecksReview => ({ status: "not_opened", commit: null, required: [], why: null, readAt: null, problem: null, nextAt: null, ...over });
export const NO_CHECKS = factoryChecks({ status: "not_applicable" });

// Every step of a delivery, each not begun but those `over` names.
export const factorySteps = (over: Partial<Record<FactoryDeliveryStep, FactoryStepState>> = {}): FactoryDeliveryStepView[] =>
  FACTORY_DELIVERY_STEPS.map((step) => ({ step, state: over[step] ?? (step === "reconciliation" || step === "release" ? "not_needed" : "not_yet") }));

// One that was opened, whose checks are what `over` says they are.
export const openedPull = (over: Partial<FactoryPullRequestReview> = {}): FactoryPullRequestReview =>
  pullRequest({ status: "opened", state: "open", number: 99, url: "https://github.com/acme/tools/pull/99", branchOut: true, intentId: INTENT_ID, may: ["look"], ...over });

export const deliveryReview = (over: Partial<FactoryDeliveryReviewView> = {}): FactoryDeliveryReviewView => ({
  orderId: ORDER_ID,
  deliveryTarget: "PR_VERIFIED",
  stage: "PR_AND_CI",
  state: "EXECUTING",
  testEvidence: {
    verdict: "PASS",
    passedCount: 435,
    failedCount: 0,
    skippedCount: 0,
    receiptCount: 2,
    criteriaCovered: ["AC-1", "AC-2"],
    suite: "control-plane-sandbox-verifier@1.0.0",
    candidateRef: "orbit/totals",
    baseCommit: BASE,
    candidateCommit: HEAD,
    candidateTree: TREE,
    artifactHash: "4".repeat(64),
    verifiedAt: "2026-12-18T08:01:00.000Z",
    checks: [
      { name: "api-build", kind: "build", command: "npm run build", cwd: "apps/api", verdict: "PASS", exitCode: 0, durationMs: 920, passed: 1, failed: 0, skipped: 0, outputDigest: "aaaabbbbcccc" },
      { name: "api-tests", kind: "unit_test", command: "npm test", cwd: "apps/api", verdict: "PASS", exitCode: 0, durationMs: 2400, passed: 434, failed: 0, skipped: 0, outputDigest: "ddddeeeeffff" },
    ],
  },
  pullRequest: pullRequest(),
  checks: factoryChecks(),
  short: ["its pull request is not open"],
  steps: factorySteps({ verification: "done", approval: "yours" }),
  next: { whose: "you", move: "approve" },
  ...over,
});

export const factoryEffect = (over: Partial<FactoryEffectView> = {}): FactoryEffectView => ({
  proposalId: "f0000000-0000-4000-8000-000000000011",
  actionKind: "deployment.staging",
  operationKind: "staging_deploy",
  environment: "staging",
  providerTarget: "pipeline:tools-staging",
  operationDigest: "7".repeat(64),
  fingerprint: "8".repeat(64),
  proposalState: "reconciling",
  automatic: false,
  approvalKey: "apr-1",
  endedReason: null,
  intentId: "f0000000-0000-4000-8000-000000000012",
  intentState: "unknown",
  step: "effect",
  nextAt: null,
  resultSummary: null,
  errorDetail: "The provider did not answer in time.",
  createdAt: "2026-12-15T16:00:00.000Z",
  updatedAt: "2026-12-15T16:00:00.000Z",
  ...over,
});

// A work order that stands at its pull request.
export const factoryOrder = (over: Partial<FactoryOrderView> = {}): FactoryOrderView => ({
  id: ORDER_ID,
  requirementId: "req-1",
  sourceRevisionId: "rev-1",
  transferDecisionId: "td-1",
  missionId: MISSION_ID,
  rootAssignmentId: "asg-1",
  employeeId: "emp-sf",
  departmentId: "dept-sf",
  deliveryTarget: "PR_VERIFIED",
  requirementDigest: "a".repeat(64),
  transferDigest: "b".repeat(64),
  projectBindingId: BINDING_ID,
  bindingRevision: 1,
  mandatoryChecks: ["unit"],
  excludedStages: [
    { stage: "RELEASE", reason: "Excluded by PR_VERIFIED target" },
    { stage: "POST_RELEASE_VERIFICATION", reason: "Excluded by PR_VERIFIED target" },
  ],
  stage: "PR_AND_CI",
  state: "EXECUTING",
  assignmentState: "RUNNING",
  missionState: "open",
  checkpoints: [],
  receipts: [],
  verificationReceipts: [],
  evidence: [],
  actions: [],
  deliveryReview: deliveryReview(),
  publicationState: null,
  createdBy: "owner",
  createdAt: "2026-12-15T16:00:00.000Z",
  updatedAt: "2026-12-15T16:02:00.000Z",
  ...over,
});

export const registeredRepository = (over: Partial<RepositoryCatalogEntry> = {}): RepositoryCatalogEntry => ({
  id: REPOSITORY_ID,
  source: "github",
  externalId: "acme/tools",
  fullName: "acme/tools",
  owner: "acme",
  project: null,
  name: "tools",
  defaultBranch: "main",
  registeredBy: "owner",
  registeredAt: "2026-12-01T00:00:00.000Z",
  archivedAt: null,
  version: 1,
  ...over,
});

// A workflow of acme/tools as its provider lists it now, and as a project requires it.
export const repositoryWorkflow = (over: Partial<RepositoryWorkflowView> = {}): RepositoryWorkflowView => ({
  provider: "github_actions",
  workflowId: "501",
  name: "CI",
  path: ".github/workflows/ci.yml",
  revision: "5".repeat(40),
  enabled: true,
  ...over,
});
export const repositoryWorkflows = (workflows: RepositoryWorkflowView[] = [repositoryWorkflow()], over: Partial<RepositoryWorkflowsView> = {}): RepositoryWorkflowsView => ({
  repositoryId: REPOSITORY_ID,
  repository: "acme/tools",
  provider: "github_actions",
  workflows,
  readAt: "2026-12-18T08:00:00.000Z",
  ...over,
});
export const requiredWorkflow = (over: Partial<ProjectRequiredWorkflow> = {}): ProjectRequiredWorkflow => ({
  provider: "github_actions",
  repositoryId: REPOSITORY_ID,
  workflowId: "501",
  name: "CI",
  path: ".github/workflows/ci.yml",
  revision: null,
  ...over,
});

export const projectBinding = (config: Partial<ProjectBindingConfig> = {}, over: Partial<ProjectBindingView> = {}): ProjectBindingView => ({
  id: BINDING_ID,
  name: "Tools",
  revision: 1,
  digest: "c".repeat(64),
  archived: false,
  version: 1,
  createdBy: "owner",
  createdAt: "2026-12-16T00:00:00.000Z",
  updatedAt: "2026-12-16T00:00:00.000Z",
  ...over,
  config: {
    allowedRepositoryIds: [REPOSITORY_ID],
    baseBranches: [],
    branchPrefix: null,
    automaticPullRequests: false,
    allowSensitiveChanges: false,
    environments: [],
    databaseConnectionIds: [],
    protectedPaths: [],
    requiredWorkflows: [],
    dataExportPolicy: { allowedProviders: ["claude", "codex", "agy"], allowRawDataExport: false },
    maxSpendUsd: null,
    ...config,
  },
});
