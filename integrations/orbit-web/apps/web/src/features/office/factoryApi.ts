// TYPED SOFTWARE FACTORY WEB API CLIENT (ADR 0065 §19):
// Connects React screens to the authenticated /api/factory/* endpoints using Orbit Web's existing CSRF,
// If-Match and Idempotency-Key helpers. Safe read helpers return null/[] when an endpoint is absent.
import type {
  DeliveryTarget,
  FactoryOrderView,
  FactoryReadinessView,
  FactoryRequirementView,
  FactoryTransferRequest,
  FactoryTransferResult,
  ProjectBindingView,
} from "@orbit-web/contracts";
import { get, idempotent, ifMatch, send } from "../../services/api";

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

export interface DraftFactoryRequirementInput {
  sourceKind: "direct" | "ceo_research";
  conversationId?: string | null;
  proposalId?: string | null;
  sourceMissionIds?: string[];
  sourceRecordIds?: string[];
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

export const factoryApi = {
  readiness: (signal?: AbortSignal) => get<FactoryReadinessView>("/api/factory/readiness", signal),
  readinessOptional: async (signal?: AbortSignal): Promise<FactoryReadinessView | null> => {
    try {
      return await get<FactoryReadinessView>("/api/factory/readiness", signal);
    } catch {
      return null;
    }
  },
  metricsOptional: async (signal?: AbortSignal): Promise<FactoryMetricsView | null> => {
    try {
      return await get<FactoryMetricsView>("/api/factory/metrics", signal);
    } catch {
      return null;
    }
  },
  suspend: (reason: string) => send<FactoryReadinessView>("POST", "/api/factory/suspend", { reason }),
  resume: (reason: string) => send<FactoryReadinessView>("POST", "/api/factory/resume", { reason }),
  listBindingsOptional: async (signal?: AbortSignal): Promise<ProjectBindingView[]> => {
    try {
      return await get<ProjectBindingView[]>("/api/factory/bindings", signal);
    } catch {
      return [];
    }
  },
  listOrdersOptional: async (signal?: AbortSignal): Promise<FactoryOrderView[]> => {
    try {
      return await get<FactoryOrderView[]>("/api/factory/orders", signal);
    } catch {
      return [];
    }
  },
  getOrder: (id: string, signal?: AbortSignal) => get<FactoryOrderView>(`/api/factory/orders/${encodeURIComponent(id)}`, signal),
  draftRequirement: (body: DraftFactoryRequirementInput) => send<FactoryRequirementView>("POST", "/api/factory/requirements", body),
  acceptRequirement: (id: string, version: number, body: { revisionId: string; digest: string; note: string }) =>
    send<FactoryRequirementView>("POST", `/api/factory/requirements/${encodeURIComponent(id)}/accept`, body, ifMatch(version)),
  transferRequirement: (id: string, version: number, key: string, body: FactoryTransferRequest) =>
    send<FactoryTransferResult>("POST", `/api/factory/requirements/${encodeURIComponent(id)}/transfer`, body, {
      ...ifMatch(version),
      ...idempotent(key),
    }),
  reconcileIntent: (intentId: string) =>
    send<{ action: string }>("POST", `/api/factory/intents/${encodeURIComponent(intentId)}/reconcile`, {}),
  listCapabilitiesOptional: async (signal?: AbortSignal): Promise<FactoryCapabilityView[]> => {
    try {
      return await get<FactoryCapabilityView[]>("/api/factory/capabilities", signal);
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
      return await get<FactoryPipelineView[]>("/api/factory/pipelines", signal);
    } catch {
      return [];
    }
  },
  listDatabasesOptional: async (signal?: AbortSignal): Promise<FactoryDatabaseView[]> => {
    try {
      return await get<FactoryDatabaseView[]>("/api/factory/databases", signal);
    } catch {
      return [];
    }
  },
  attestDatabase: (id: string) => send<unknown>("POST", `/api/factory/databases/${encodeURIComponent(id)}/attest`, {}),
};
