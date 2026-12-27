// TYPED SOFTWARE FACTORY WEB API CLIENT & DISPLAY HELPERS (ADR 0065 §19):
// Connects React screens to the authenticated /api/factory/* endpoints using Orbit Web's existing CSRF,
// If-Match and Idempotency-Key helpers. Safe read helpers return null/[] when an endpoint is absent.
import type {
  CreateProjectBindingRequest,
  DeliveryTarget,
  FactoryEngineConsentRequest,
  FactoryEngineStatusView,
  FactoryIntentDecision,
  FactoryOrderView,
  FactoryPullRequestAnswer,
  FactoryProvisionResult,
  FactoryReadinessStatus,
  FactoryReadinessView,
  FactoryRequirementView,
  FactorySetupEngineerRequest,
  FactoryStage,
  FactoryTransferRequest,
  FactoryTransferResult,
  FactoryUpdateEngineerRequest,
  ProjectBindingView,
  RepositoryWorkflowsView,
  ResourceStrategy,
  RuntimeKind,
  UpdateProjectBindingRequest,
} from "@orbit-web/contracts";
import { useEffect } from "react";
import type { Resource } from "../../hooks/useResource";
import { get, idempotent, ifMatch, send } from "../../services/api";
import { useOfficeRead } from "./api";

export interface FactoryMetricsView {
  asOf: string;
  ordersTotal: number;
  ordersActive: number;
  ordersDelivered: number;
  queueWaitMsAvg: number | null;
  queueWaitSamples: number;
  reviewWaitMsAvg: number | null;
  reviewWaitSamples: number;
  resourceReleasesCount: number;
  unsettledRunsCount: number;
  staleApprovalsCount: number;
  timeToFirstVerifiedCandidateMsAvg: number | null;
  verifiedCandidateCount: number;
  totalRepairCount: number;
  avgRepairsPerOrder: number | null;
  activeCapabilitiesCount: number;
  adapterReuseCount: number;
  overdueUnknownEffectsCount: number;
  pendingHumanReconciliationsCount: number;
  publicationFailuresCount: number;
  subscriptionCost: "UNKNOWN";
}

export interface FactoryCapabilityView {
  id: string;
  capabilityKey: string;
  version: string;
  kind: "workflow" | "adapter" | "mapping";
  transport: string;
  semanticContract: string;
  scope: "employee" | "project" | "company";
  digest: string;
  policyVerdict: "pending" | "allowed" | "requires_consent" | "denied";
  state: "draft" | "validated" | "active" | "revoked" | "retired" | "rolled_back";
  revokedReason: string | null;
  conformanceWitness: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface FactoryPipelineView {
  id: string;
  name: string;
  provider: "github_actions" | "azure_devops" | "custom_test";
  repositoryRef: string;
  workflowKey: string;
  workflowRevision: string;
  environment: "staging" | "production";
  targetKey: string;
  verifiesPinnedInput: boolean;
  lastVerifiedRevision: string | null;
  lastVerifiedArtifactDigest: string | null;
}

export interface RegisterPipelineInput {
  name: string;
  provider: "github_actions" | "azure_devops" | "custom_test";
  repositoryRef: string;
  workflowKey: string;
  workflowRevision: string;
  environment: "staging" | "production";
  targetKey: string;
  verifiesPinnedInput?: boolean;
}

export interface FactoryDatabaseView {
  id: string;
  name: string;
  engine: "postgresql" | "mssql" | "mysql";
  environment: "local" | "dev" | "staging" | "production";
  host: string;
  port: number;
  databaseName: string;
  tlsMode: string;
  allowProviderExport: boolean;
  lastAttestation: {
    passed: boolean;
    effectiveRole: string | null;
    rejectionReasons: string[];
    attestedAt: string;
  } | null;
}

export interface RegisterDatabaseInput {
  name: string;
  engine: "postgresql" | "mssql" | "mysql";
  environment: "local" | "dev" | "staging" | "production";
  host: string;
  port: number;
  databaseName: string;
  tlsMode: "require" | "verify-ca" | "verify-full" | "disable-dev-only";
  user: string;
  password: string;
  allowedSchemas?: string[];
  allowProviderExport?: boolean;
}

export interface RuntimeSelectionView {
  id: string;
  orderId: string;
  attemptNo: number;
  runtime: RuntimeKind;
  connectionId: string;
  model: string;
  automatic: boolean;
  reasons: string[];
  selectedBy: string;
  selectedAt: string;
}

export interface DraftFactoryRequirementInput {
  sourceKind: "direct" | "ceo_research";
  conversationId?: string | null;
  proposalId?: string | null;
  sourceMissionIds?: string[];
  sourceRecordIds?: string[];
  handoffHashes?: string[];
  fileHashes?: string[];
  objective: string;
  functionalRequirements?: string[];
  nonFunctionalRequirements?: string[];
  acceptanceCriteria: { id: string; description: string }[];
  constraints?: string[];
  exclusions?: string[];
  risks?: string[];
  deliverables: { name: string; required: boolean }[];
  projectBindingId?: string | null;
}

export const ALL_DELIVERY_TARGETS: readonly DeliveryTarget[] = [
  "LOCAL_VERIFIED",
  "PR_VERIFIED",
  "STAGING_VERIFIED",
  "PRODUCTION_VERIFIED",
];

export const STATUS_LABELS: Record<FactoryReadinessStatus, string> = {
  UNPROVISIONED: "Off",
  SETUP_REQUIRED: "Setup required",
  PROVISIONING: "Provisioning sandbox",
  SUSPENDED: "Suspended",
  NOT_READY: "Action needed",
  READY: "Ready",
};

export const STRATEGY_LABELS: Record<ResourceStrategy, string> = {
  MAX_AUTHORIZED: "Max authorized (MAX_AUTHORIZED)",
  FIXED: "Fixed profile (FIXED)",
};

export const DELIVERY_TARGET_SHORT: Record<DeliveryTarget, string> = {
  LOCAL_VERIFIED: "Local Verified",
  PR_VERIFIED: "PR & CI Verified",
  STAGING_VERIFIED: "Staging Verified",
  PRODUCTION_VERIFIED: "Production Verified",
};

// "Staging Verified or Production Verified"
export const eitherTarget = (targets: readonly DeliveryTarget[]): string => new Intl.ListFormat("en", { type: "disjunction" }).format(targets.map((t) => DELIVERY_TARGET_SHORT[t]));

export const DELIVERY_TARGET_DESCRIPTIONS: Record<DeliveryTarget, string> = {
  LOCAL_VERIFIED: "Isolated local candidate patch and independent test verification — zero remote writes.",
  PR_VERIFIED: "All local gates plus a governed remote branch, pull request, and required CI checks (no merge).",
  STAGING_VERIFIED: "PR & CI gates plus protected merge, pinned staging deployment, and health checks.",
  PRODUCTION_VERIFIED: "Policy-authorized production release and migration with per-action owner approval.",
};

export const STAGE_LABELS: Record<FactoryStage, string> = {
  INTAKE: "1. Intake",
  DISCOVERY: "2. Discovery",
  DESIGN: "3. Design",
  IMPLEMENTATION: "4. Implementation",
  VERIFICATION: "5. Verification",
  BOUNDED_REPAIR: "6. Bounded repair",
  CANDIDATE: "7. Candidate",
  PR_AND_CI: "8. PR & CI",
  RELEASE: "9. Release",
  POST_RELEASE_VERIFICATION: "10. Post-release check",
  DELIVERY: "11. Delivery",
};

export const BLOCKER_TITLES: Record<string, string> = {
  factory_unprovisioned: "Software Factory is off",
  engineer_not_configured: "Engineer not configured",
  consent_required: "Engine consent required",
  appointment_missing: "Manager appointment missing",
  appointment_suspended: "Appointment suspended",
  factory_suspended: "Factory suspended",
  sandbox_provisioning: "Sandbox provisioning",
  sandbox_not_ready: "Sandbox not ready",
  employee_ineligible: "AI connection unavailable",
};

export const factoryApi = {
  readiness: (signal?: AbortSignal) => get<FactoryReadinessView>("/api/factory/readiness", signal),
  readinessOptional: async (signal?: AbortSignal): Promise<FactoryReadinessView | null> => {
    try {
      return await get<FactoryReadinessView>("/api/factory/readiness", signal);
    } catch {
      return null;
    }
  },
  provision: () => send<FactoryProvisionResult>("POST", "/api/factory/provision", {}),
  setupEngineer: (body: FactorySetupEngineerRequest) => send<FactoryReadinessView>("POST", "/api/factory/engineer", body),
  updateEngineer: (version: number, body: FactoryUpdateEngineerRequest) =>
    send<FactoryReadinessView>("PATCH", "/api/factory/engineer", body, ifMatch(version)),
  engineStatusOptional: async (signal?: AbortSignal): Promise<FactoryEngineStatusView | null> => {
    try {
      return await get<FactoryEngineStatusView>("/api/factory/engine", signal);
    } catch {
      return null;
    }
  },
  setEngineConsent: (body: FactoryEngineConsentRequest) => send<FactoryEngineStatusView>("PUT", "/api/factory/engine/consent", body),
  metricsOptional: async (signal?: AbortSignal): Promise<FactoryMetricsView | null> => {
    try {
      return await get<FactoryMetricsView>("/api/factory/metrics", signal);
    } catch {
      return null;
    }
  },
  suspend: (reason: string) => send<FactoryReadinessView>("POST", "/api/factory/suspend", { reason }),
  resume: (reason: string) => send<FactoryReadinessView>("POST", "/api/factory/resume", { reason }),
  disable: (reason = "") => send<FactoryReadinessView>("POST", "/api/factory/disable", reason ? { reason } : {}),
  bindings: (signal?: AbortSignal) => get<ProjectBindingView[]>("/api/factory/bindings", signal),
  createBinding: (body: CreateProjectBindingRequest) => send<ProjectBindingView>("POST", "/api/factory/bindings", body),
  updateBinding: (b: Pick<ProjectBindingView, "id" | "version">, body: UpdateProjectBindingRequest) => send<ProjectBindingView>("PATCH", `/api/factory/bindings/${encodeURIComponent(b.id)}`, body, ifMatch(b.version)),
  // What checks changes in one of the company's repositories, as its provider lists it now.
  workflowsOf: (repositoryId: string, signal?: AbortSignal) => get<RepositoryWorkflowsView>(`/api/factory/repositories/${encodeURIComponent(repositoryId)}/workflows`, signal),
  listRequirementsOptional: async (signal?: AbortSignal): Promise<FactoryRequirementView[]> => {
    try {
      const out = await get<FactoryRequirementView[]>("/api/factory/requirements", signal);
      return Array.isArray(out) ? out : [];
    } catch {
      return [];
    }
  },
  requirement: (id: string, signal?: AbortSignal) => get<FactoryRequirementView>(`/api/factory/requirements/${encodeURIComponent(id)}`, signal),
  listOrdersOptional: async (signal?: AbortSignal): Promise<FactoryOrderView[]> => {
    try {
      const out = await get<FactoryOrderView[]>("/api/factory/orders", signal);
      return Array.isArray(out) ? out : [];
    } catch {
      return [];
    }
  },
  getOrder: (id: string, signal?: AbortSignal) => get<FactoryOrderView>(`/api/factory/orders/${encodeURIComponent(id)}`, signal),
  listRuntimeSelectionsOptional: async (orderId: string, signal?: AbortSignal): Promise<RuntimeSelectionView[]> => {
    try {
      return await get<RuntimeSelectionView[]>(`/api/factory/orders/${encodeURIComponent(orderId)}/runtime-selections`, signal);
    } catch {
      return [];
    }
  },
  selectRuntime: (orderId: string, body: { preferredRuntime?: RuntimeKind | null; automatic?: boolean; reason?: string }) =>
    send<RuntimeSelectionView>("POST", `/api/factory/orders/${encodeURIComponent(orderId)}/select-runtime`, body),
  draftRequirement: (body: DraftFactoryRequirementInput) => send<FactoryRequirementView>("POST", "/api/factory/requirements", body),
  // (0.9.0) The same requirement in other words: a new revision, which is a draft again until it is accepted.
  reviseRequirement: (id: string, version: number, body: DraftFactoryRequirementInput) =>
    send<FactoryRequirementView>("POST", `/api/factory/requirements/${encodeURIComponent(id)}/revisions`, body, ifMatch(version)),
  acceptRequirement: (id: string, version: number, body: { revisionId: string; digest: string; note: string }) =>
    send<FactoryRequirementView>("POST", `/api/factory/requirements/${encodeURIComponent(id)}/accept`, body, ifMatch(version)),
  transferRequirement: (id: string, version: number, key: string, body: FactoryTransferRequest) =>
    send<FactoryTransferResult>("POST", `/api/factory/requirements/${encodeURIComponent(id)}/transfer`, body, {
      ...ifMatch(version),
      ...idempotent(key),
    }),
  // The work order of a mission (null: it is none of the Software Factory's).
  orderOf: async (missionId: string, signal?: AbortSignal): Promise<FactoryOrderView | null> => (await get<FactoryOrderView[]>(`/api/factory/orders?mission=${encodeURIComponent(missionId)}`, signal))[0] ?? null,
  // What came of an operation done in one step, read again where it was done.
  reconcileIntent: (intentId: string) =>
    send<{ action: "confirmed" | "needs_human_reconciliation" | "unchanged" }>("POST", `/api/factory/intents/${encodeURIComponent(intentId)}/reconcile`, {}),
  // What a person may do about a pull request (0.9.0): look there, say whether it goes on, call it off, put it before
  // themselves again.
  look: (intentId: string) => send<FactoryPullRequestAnswer>("POST", `/api/factory/intents/${encodeURIComponent(intentId)}/reconcile`, {}),
  decide: (intentId: string, decision: FactoryIntentDecision) => send<FactoryPullRequestAnswer>("POST", `/api/factory/intents/${encodeURIComponent(intentId)}/decision`, { decision }),
  callOff: (proposalId: string, reason: string) => send<FactoryPullRequestAnswer>("POST", `/api/factory/proposals/${encodeURIComponent(proposalId)}/cancel`, reason === "" ? {} : { reason }),
  proposeAgain: (proposalId: string) => send<FactoryPullRequestAnswer>("POST", `/api/factory/proposals/${encodeURIComponent(proposalId)}/again`, {}),
  listCapabilitiesOptional: async (signal?: AbortSignal): Promise<FactoryCapabilityView[]> => {
    try {
      const out = await get<FactoryCapabilityView[]>("/api/factory/capabilities", signal);
      return Array.isArray(out) ? out : [];
    } catch {
      return [];
    }
  },
  activateCapability: (id: string, expectedDigest: string, reason = "Approved by owner") =>
    send<FactoryCapabilityView>("POST", `/api/factory/capabilities/${encodeURIComponent(id)}/activate`, { expectedDigest, reason }),
  revokeCapability: (id: string, state: "revoked" | "retired" | "rolled_back", reason: string) =>
    send<FactoryCapabilityView>("POST", `/api/factory/capabilities/${encodeURIComponent(id)}/revoke`, { state, reason }),
  listPipelinesOptional: async (signal?: AbortSignal): Promise<FactoryPipelineView[]> => {
    try {
      const out = await get<FactoryPipelineView[]>("/api/factory/pipelines", signal);
      return Array.isArray(out) ? out : [];
    } catch {
      return [];
    }
  },
  registerPipeline: (body: RegisterPipelineInput) => send<FactoryPipelineView>("POST", "/api/factory/pipelines", body),
  listDatabasesOptional: async (signal?: AbortSignal): Promise<FactoryDatabaseView[]> => {
    try {
      const out = await get<FactoryDatabaseView[]>("/api/factory/databases", signal);
      return Array.isArray(out) ? out : [];
    } catch {
      return [];
    }
  },
  registerDatabase: (body: RegisterDatabaseInput) => send<FactoryDatabaseView>("POST", "/api/factory/databases", body),
  archiveDatabase: (id: string) => send<void>("DELETE", `/api/factory/databases/${encodeURIComponent(id)}`),
  attestDatabase: (id: string) => send<unknown>("POST", `/api/factory/databases/${encodeURIComponent(id)}/attest`, {}),
};

// The next thing a page says Orbit Web does by itself, and when (null: nothing).
const nextOf = (o: FactoryOrderView | null): string | null => (o === null ? null : ([o.deliveryReview.pullRequest.nextAt, o.deliveryReview.checks.nextAt].filter((x) => x !== null).sort()[0] ?? null));
// How long after that time it is read again, so that it was done by then -- and, as long as it was not, how often.
const GRACE_MS = 15_000;
const LONGEST_MS = 60 * 60_000;

// The work order of a mission, read again as the mission moves -- a pull request goes on by itself -- and once the time has
// come the page itself gives for what comes next.
export function useMissionOrder(missionId: string): Resource<FactoryOrderView | null> {
  const read = useOfficeRead<FactoryOrderView | null>((signal) => factoryApi.orderOf(missionId, signal), [missionId], [], missionId, { keepPrevious: false });
  const { reload, loadedAt } = read;
  const next = nextOf(read.data);
  useEffect(() => {
    if (next === null) return undefined;
    const wait = Math.min(Math.max(Date.parse(next) - Date.now(), 0) + GRACE_MS, LONGEST_MS);
    const timer = setTimeout(() => void reload(), wait);
    return () => clearTimeout(timer);
  }, [next, loadedAt, reload]);
  return read;
}
