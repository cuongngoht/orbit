// What the API answers of the Software Factory, for the web app's tests.
import {
  FACTORY_DELIVERY_STEPS,
  type CapabilityRecordView,
  type DatabaseConnectionView,
  type FactoryCheckpointView,
  type FactoryChecksReview,
  type FactoryCheckView,
  type FactoryDeliveryReviewView,
  type FactoryDeliveryStep,
  type FactoryDeliveryStepView,
  type FactoryEffectView,
  type FactoryEngineStatusView,
  type FactoryEvidenceRecordView,
  type FactoryOperationalMetricsView,
  type FactoryOrderView,
  type FactoryPipelineView,
  type FactoryPullRequestReview,
  type FactoryReadinessView,
  type FactoryRequirementView,
  type FactoryStepState,
  type FactoryVerificationReceiptView,
  type PgAttestationReport,
  type ProjectBindingConfig,
  type ProjectBindingView,
  type ProjectRequiredWorkflow,
  type RepositoryCatalogEntry,
  type RepositoryWorkflowsView,
  type RepositoryWorkflowView,
} from "@orbit-web/contracts";
import { AS_OF, CONN_CLAUDE, MISSION_ID, profile } from "./officeFixtures";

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
  failed: null,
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
  repairs: null,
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

// ---- how the Factory stands ------------------------------------------------------------------------------------------------------

export const ENGINEER_ID = "f0000000-0000-4000-8000-000000000021";
export const FACTORY_DEPARTMENT_ID = "f0000000-0000-4000-8000-000000000022";

// Ready, with nothing in hand; nothing on the installation deploys.
export const factoryReadiness = (over: Partial<FactoryReadinessView> = {}): FactoryReadinessView => ({
  status: "READY",
  departmentId: FACTORY_DEPARTMENT_ID,
  departmentName: "Software Factory",
  departmentVersion: 1,
  positionId: "f0000000-0000-4000-8000-000000000023",
  positions: 1,
  headcount: 1,
  employeeId: ENGINEER_ID,
  employeeName: "Kim",
  employeeVersion: 3,
  employment: "active",
  appointmentId: "f0000000-0000-4000-8000-000000000024",
  appointmentState: "active",
  slotRevision: 2,
  sandboxState: "READY",
  runtime: "claude",
  connectionId: CONN_CLAUDE,
  model: "sonnet",
  effort: "medium",
  webSearch: false,
  resourceStrategy: "MAX_AUTHORIZED",
  resources: profile(),
  consentGranted: true,
  suspended: false,
  suspendedReason: null,
  activeOrderId: null,
  queuedOrders: 0,
  supportedTargets: ["LOCAL_VERIFIED", "PR_VERIFIED"],
  closedTargets: [
    { target: "STAGING_VERIFIED", by: "installation" },
    { target: "PRODUCTION_VERIFIED", by: "installation" },
  ],
  blockers: [],
  asOf: AS_OF,
  ...over,
});

// Turned on, and without an engineer yet.
export const factoryWithoutEngineer = (over: Partial<FactoryReadinessView> = {}): FactoryReadinessView =>
  factoryReadiness({
    status: "SETUP_REQUIRED",
    headcount: 0,
    employeeId: null,
    employeeName: null,
    employeeVersion: null,
    employment: null,
    appointmentId: null,
    appointmentState: null,
    slotRevision: null,
    sandboxState: null,
    runtime: null,
    connectionId: null,
    model: null,
    effort: null,
    webSearch: null,
    resources: null,
    consentGranted: false,
    blockers: [{ code: "engineer_not_configured", message: "No Software Factory Engineer is configured yet.", remedy: "POST /api/factory/engineer" }],
    ...over,
  });

export const factoryOff = (): FactoryReadinessView => factoryWithoutEngineer({ status: "UNPROVISIONED", departmentId: null, departmentName: null, departmentVersion: null, positionId: null, positions: 0, blockers: [] });

export const factoryMetrics = (over: Partial<FactoryOperationalMetricsView> = {}): FactoryOperationalMetricsView => ({
  asOf: AS_OF,
  ordersTotal: 2,
  ordersActive: 0,
  ordersDelivered: 2,
  queueWaitMsAvg: 120,
  queueWaitSamples: 2,
  reviewWaitMsAvg: 300,
  reviewWaitSamples: 2,
  resourceReleasesCount: 2,
  unsettledRunsCount: 0,
  staleApprovalsCount: 0,
  timeToFirstVerifiedCandidateMsAvg: 1000,
  verifiedCandidateCount: 2,
  totalRepairCount: 1,
  avgRepairsPerOrder: 0.5,
  activeCapabilitiesCount: 1,
  adapterReuseCount: 3,
  overdueUnknownEffectsCount: 0,
  pendingHumanReconciliationsCount: 0,
  publicationFailuresCount: 0,
  subscriptionCost: "UNKNOWN",
  ...over,
});

// ---- what an order wrote down ------------------------------------------------------------------------------------------------------

export const factoryCheckpoint = (over: Partial<FactoryCheckpointView> = {}): FactoryCheckpointView => ({
  id: "cp-1",
  orderId: ORDER_ID,
  assignmentId: "asg-1",
  fence: 2,
  orderDigest: "b".repeat(64),
  requirementDigest: "a".repeat(64),
  stage: "VERIFICATION",
  completedStep: "The totals are summed once",
  nextPrecondition: null,
  candidateRef: "orbit/totals",
  baseCommit: BASE,
  candidateCommit: HEAD,
  candidateTree: TREE,
  inputPins: {},
  engineDigest: null,
  adapterDigests: {},
  receiptRefs: [],
  consumedBudgets: {},
  currentRuntime: "claude",
  waitingReason: null,
  pendingDecisionKey: null,
  externalOpRef: null,
  repairCount: 0,
  createdAt: "2026-12-15T16:01:00.000Z",
  ...over,
});

export const factoryReceipt = (over: Partial<FactoryVerificationReceiptView> = {}): FactoryVerificationReceiptView => ({
  id: "vr-1",
  orderId: ORDER_ID,
  criterionKey: "AC-1",
  requirementDigest: "a".repeat(64),
  transferDigest: "b".repeat(64),
  sourceCommit: HEAD,
  candidateTree: TREE,
  suiteKey: "tools-suite",
  suiteVersion: "1.0.0",
  fixtureRevision: "rev-1",
  environment: "isolated",
  runtime: "claude",
  runnerKey: "verifier-v1",
  expectedTests: ["t1"],
  executedTests: ["t1"],
  passedCount: 12,
  failedCount: 0,
  skippedCount: 1,
  verdict: "PASS",
  invalidationReason: null,
  artifactHash: "d".repeat(64),
  verifierSignature: "e".repeat(64),
  verifiedAt: "2026-12-15T16:02:00.000Z",
  ...over,
});

export const factoryEvidence = (over: Partial<FactoryEvidenceRecordView> = {}): FactoryEvidenceRecordView => ({
  id: "ev-1",
  orderId: ORDER_ID,
  criterionKey: null,
  classification: "OBSERVED",
  sourceKind: "repo.architecture",
  environment: "sandbox",
  revision: HEAD,
  observedAt: "2026-12-15T16:00:30.000Z",
  freshnessSeconds: 86_400,
  recordedBy: "system:factory-workflow-tools",
  redactedRef: "workspace://repo.architecture",
  summary: "Two packages; the totals are summed in both.",
  conflictWithId: null,
  createdAt: "2026-12-15T16:00:30.000Z",
  ...over,
});

// ---- a requirement -----------------------------------------------------------------------------------------------------------------

// As the server keeps it: each revision with a digest of its own.
export function factoryRequirement(n = 1, over: Partial<FactoryRequirementView["current"]> = {}, state: FactoryRequirementView["state"] = "draft"): FactoryRequirementView {
  const digest = String(n).repeat(64);
  const at = "2026-12-18T00:00:00.000Z";
  const accepted = state === "accepted";
  const current: FactoryRequirementView["current"] = {
    id: `rev-${n}`,
    requirementId: "req-1",
    revisionNo: n,
    formatRevision: 1,
    digest,
    state,
    sourceKind: "direct",
    conversationId: null,
    proposalId: null,
    sourceMissionIds: [],
    sourceRecordIds: [],
    handoffHashes: [],
    fileHashes: [],
    objective: "Keep the session over a redirect",
    functionalRequirements: ["The cookie is kept"],
    nonFunctionalRequirements: [],
    acceptanceCriteria: [
      { id: "AC-1", description: "The session survives" },
      { id: "AC-2", description: "A test shows it" },
    ],
    constraints: ["No new dependency"],
    exclusions: ["No schema change"],
    risks: ["Old browsers", "Two tabs"],
    deliverables: [{ name: "delivery-report.md", required: true }],
    projectBindingId: null,
    acceptedBy: accepted ? "owner" : null,
    acceptedAt: accepted ? at : null,
    createdBy: "owner",
    createdAt: at,
    ...over,
  };
  return { id: "req-1", state, version: n + (accepted ? 1 : 0), revisionId: current.id, revisionNo: n, digest, current, createdAt: at, updatedAt: at };
}

// ---- what its work may use -------------------------------------------------------------------------------------------------------

export const DATABASE_ID = "f0000000-0000-4000-8000-000000000031";
export const PLUGIN = "9".repeat(64);

export const databaseReport = (over: Partial<PgAttestationReport> = {}): PgAttestationReport => ({
  passed: true,
  serverVersion: "17.2",
  effectiveDatabase: "freight",
  effectiveRole: "reader",
  isSuperuser: false,
  isBypassRls: false,
  isDbOwner: false,
  isSchemaOwner: false,
  memberships: [],
  excessivePrivileges: [],
  tlsVerified: true,
  rejectionReasons: [],
  attestedAt: AS_OF,
  ...over,
});

// One that was checked, and shows everything of its one schema, its values kept here.
export const factoryDatabase = (over: Partial<DatabaseConnectionView> = {}): DatabaseConnectionView => ({
  id: DATABASE_ID,
  name: "Freight",
  engine: "postgresql",
  environment: "staging",
  host: "db.example.com",
  port: 5432,
  databaseName: "freight",
  tlsMode: "require",
  credentialVersion: 1,
  allowedSchemas: ["public"],
  allowedTables: [],
  allowedViews: [],
  allowedFunctions: [],
  maskedColumns: {},
  tenantFilterColumn: null,
  tenantFilterValue: null,
  allowProviderExport: false,
  maxRows: 100,
  maxBytes: 65_536,
  statementTimeoutMs: 5_000,
  lockTimeoutMs: 1_000,
  maxConcurrency: 2,
  lastAttestation: databaseReport(),
  createdBy: "owner",
  createdAt: AS_OF,
  updatedAt: AS_OF,
  version: 1,
  ...over,
});

export const factoryPipeline = (over: Partial<FactoryPipelineView> = {}): FactoryPipelineView => ({
  id: "f0000000-0000-4000-8000-000000000041",
  name: "Staging",
  provider: "github_actions",
  repositoryRef: "github:acme/tools",
  workflowKey: "staging.yml",
  workflowRevision: HEAD,
  environment: "staging",
  targetKey: "staging:tools",
  verifiesPinnedInput: true,
  rollbackPolicy: {},
  lastVerifiedRevision: null,
  lastVerifiedArtifactDigest: null,
  lastVerifiedAt: null,
  archivedAt: null,
  version: 1,
  ...over,
});

// A draft nobody tried yet.
export const factoryCapability = (over: Partial<CapabilityRecordView> = {}): CapabilityRecordView => ({
  id: "f0000000-0000-4000-8000-000000000051",
  capabilityKey: "pg.quotes",
  version: "1.0.0",
  kind: "adapter",
  transport: "postgres-wire",
  semanticContract: "orbit.state.read",
  scope: "employee",
  projectBindingId: null,
  employeeId: ENGINEER_ID,
  dependencyClosure: [],
  digest: "c".repeat(64),
  effects: [],
  commandSchemas: [{ name: "quotes_open", version: "1.0.0", description: "The quotes that are open", operation: "bounded_read", semanticContract: "orbit.state.read", sqlTemplate: "SELECT id FROM quotes WHERE state = $1" }],
  sourceManifest: {},
  conformanceWitness: null,
  policyVerdict: "requires_consent",
  state: "draft",
  generationDepth: 0,
  repairAttempts: 0,
  consentBy: null,
  consentAt: null,
  activatedAt: null,
  revokedAt: null,
  revokedReason: null,
  previousRevisionId: null,
  createdBy: "owner",
  createdAt: AS_OF,
  updatedAt: AS_OF,
  ...over,
});

// The Orbit plugin as it was shipped, which the installation lets the Factory's engineer use.
export const factoryPlugin = (consent: Partial<FactoryEngineStatusView["consent"]> = {}, over: Partial<FactoryEngineStatusView> = {}): FactoryEngineStatusView => ({
  installed: true,
  version: "0.7.0",
  commit: "a971a120",
  digest: PLUGIN,
  fileCount: 1350,
  manifestPresent: true,
  manifestValid: true,
  manifestError: null,
  hooksExcluded: true,
  cliScripts: ["architecture.mjs", "qa-plan.mjs", "orbit.mjs"],
  skills: ["orbit-develop", "orbit-engineer"],
  agents: ["orbit-engineering-agent.md"],
  defaults: { scope: "software_factory_only", autoApproveShippedPlugin: true, fullOrbitPluginAccess: true, automaticPullRequests: false, protectedBoundariesPreserved: true },
  consent: { approved: true, autoApproved: true, approvedDigest: PLUGIN, matchesInstalled: true, decidedBy: "system:factory-defaults", decidedAt: null, revokedAt: null, reason: "", ...consent },
  commands: [],
  ...over,
});
