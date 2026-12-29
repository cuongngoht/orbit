// THE SOFTWARE FACTORY'S ROUTES (ADR 0065 §19; ADR 0067): what its pages ask of the server, in the contract's own types.
//
// (0.9.0) A read that fails is a failure, and the page that asked says so. 0.8.2 turned seven of them into an empty list or
// nothing at all: a Factory that could not be asked looked like one with no databases, no pipelines and no work.
import type {
  CapabilityActivationResult,
  CapabilityEnding,
  CapabilityRecordView,
  CreateProjectBindingRequest,
  DatabaseConnectionView,
  DatabaseRegistration,
  FactoryCapabilityTrial,
  FactoryEngineConsentRequest,
  FactoryEngineStatusView,
  FactoryIntentDecision,
  FactoryOperationalMetricsView,
  FactoryOrderView,
  FactoryPipelineRegistration,
  FactoryPipelineView,
  FactoryProvisionResult,
  FactoryPullRequestAnswer,
  FactoryReadinessView,
  FactoryRequirementDraftRequest,
  FactoryRequirementView,
  FactoryRuntimeChoice,
  FactorySetupEngineerRequest,
  FactoryTransferRequest,
  FactoryTransferResult,
  FactoryUpdateEngineerRequest,
  PgAttestationReport,
  ProjectBindingView,
  RepositoryWorkflowsView,
  RuntimeSelectionView,
  UpdateProjectBindingRequest,
} from "@orbit-web/contracts";
import { useEffect } from "react";
import type { Resource } from "../../hooks/useResource";
import { get, idempotent, ifMatch, send } from "../../services/api";
import { useOfficeRead } from "./api";

const BASE = "/api/factory";
const one = (kind: string, id: string): string => `${BASE}/${kind}/${encodeURIComponent(id)}`;
// Why a person did it, where they said so.
const because = (reason: string): { reason?: string } => (reason.trim() === "" ? {} : { reason: reason.trim() });

export const factoryApi = {
  readiness: (signal?: AbortSignal) => get<FactoryReadinessView>(`${BASE}/readiness`, signal),
  metrics: (signal?: AbortSignal) => get<FactoryOperationalMetricsView>(`${BASE}/metrics`, signal),
  provision: () => send<FactoryProvisionResult>("POST", `${BASE}/provision`, {}),
  setupEngineer: (body: FactorySetupEngineerRequest) => send<FactoryReadinessView>("POST", `${BASE}/engineer`, body),
  updateEngineer: (version: number, body: FactoryUpdateEngineerRequest) => send<FactoryReadinessView>("PATCH", `${BASE}/engineer`, body, ifMatch(version)),
  suspend: (reason: string) => send<FactoryReadinessView>("POST", `${BASE}/suspend`, because(reason)),
  resume: () => send<FactoryReadinessView>("POST", `${BASE}/resume`, {}),
  disable: () => send<FactoryReadinessView>("POST", `${BASE}/disable`, {}),

  // The Orbit plugin its engineer works with, and the owner's word on it.
  engine: (signal?: AbortSignal) => get<FactoryEngineStatusView>(`${BASE}/engine`, signal),
  setEngineConsent: (body: FactoryEngineConsentRequest) => send<FactoryEngineStatusView>("PUT", `${BASE}/engine/consent`, body),

  bindings: (signal?: AbortSignal) => get<ProjectBindingView[]>(`${BASE}/bindings`, signal),
  createBinding: (body: CreateProjectBindingRequest) => send<ProjectBindingView>("POST", `${BASE}/bindings`, body),
  updateBinding: (b: Pick<ProjectBindingView, "id" | "version">, body: UpdateProjectBindingRequest) => send<ProjectBindingView>("PATCH", one("bindings", b.id), body, ifMatch(b.version)),
  // What checks changes in one of the company's repositories, as its provider lists it now.
  workflowsOf: (repositoryId: string, signal?: AbortSignal) => get<RepositoryWorkflowsView>(`${one("repositories", repositoryId)}/workflows`, signal),

  databases: (signal?: AbortSignal) => get<DatabaseConnectionView[]>(`${BASE}/databases`, signal),
  registerDatabase: (body: DatabaseRegistration) => send<DatabaseConnectionView>("POST", `${BASE}/databases`, body),
  attestDatabase: (id: string) => send<PgAttestationReport>("POST", `${one("databases", id)}/attest`, {}),
  archiveDatabase: (id: string) => send<void>("DELETE", one("databases", id)),

  pipelines: (signal?: AbortSignal) => get<FactoryPipelineView[]>(`${BASE}/pipelines`, signal),
  registerPipeline: (body: FactoryPipelineRegistration) => send<FactoryPipelineView>("POST", `${BASE}/pipelines`, body),

  capabilities: (signal?: AbortSignal) => get<CapabilityRecordView[]>(`${BASE}/capabilities`, signal),
  tryCapability: (id: string, body: FactoryCapabilityTrial) => send<CapabilityRecordView>("POST", `${one("capabilities", id)}/trial`, body),
  // (Of exactly the capability that was looked at.)
  activateCapability: (c: Pick<CapabilityRecordView, "id" | "digest">) => send<CapabilityActivationResult>("POST", `${one("capabilities", c.id)}/activate`, { expectedDigest: c.digest }),
  endCapability: (id: string, state: CapabilityEnding, reason: string) => send<CapabilityRecordView>("POST", `${one("capabilities", id)}/revoke`, { state, ...because(reason) }),

  requirement: (id: string, signal?: AbortSignal) => get<FactoryRequirementView>(one("requirements", id), signal),
  draftRequirement: (body: FactoryRequirementDraftRequest) => send<FactoryRequirementView>("POST", `${BASE}/requirements`, body),
  // (0.9.0) The same requirement in other words: a new revision, which is a draft again until it is accepted.
  reviseRequirement: (id: string, version: number, body: FactoryRequirementDraftRequest) => send<FactoryRequirementView>("POST", `${one("requirements", id)}/revisions`, body, ifMatch(version)),
  acceptRequirement: (id: string, version: number, body: { revisionId: string; digest: string; note: string }) => send<FactoryRequirementView>("POST", `${one("requirements", id)}/accept`, body, ifMatch(version)),
  transferRequirement: (id: string, version: number, key: string, body: FactoryTransferRequest) =>
    send<FactoryTransferResult>("POST", `${one("requirements", id)}/transfer`, body, { ...ifMatch(version), ...idempotent(key) }),

  orders: (signal?: AbortSignal) => get<FactoryOrderView[]>(`${BASE}/orders`, signal),
  // The work order of a mission (null: it is none of the Software Factory's).
  orderOf: async (missionId: string, signal?: AbortSignal): Promise<FactoryOrderView | null> => (await get<FactoryOrderView[]>(`${BASE}/orders?mission=${encodeURIComponent(missionId)}`, signal))[0] ?? null,
  // Which AI its next attempt runs on.
  selectRuntime: (orderId: string, body: FactoryRuntimeChoice) => send<RuntimeSelectionView>("POST", `${one("orders", orderId)}/select-runtime`, body),
  // What came of an operation done in one step, read again where it was done.
  reconcileIntent: (intentId: string) => send<{ action: "confirmed" | "needs_human_reconciliation" | "unchanged" }>("POST", `${one("intents", intentId)}/reconcile`, {}),
  // What a person may do about a pull request (0.9.0): look there, say whether it goes on, call it off, put it before
  // themselves again.
  look: (intentId: string) => send<FactoryPullRequestAnswer>("POST", `${one("intents", intentId)}/reconcile`, {}),
  decide: (intentId: string, decision: FactoryIntentDecision) => send<FactoryPullRequestAnswer>("POST", `${one("intents", intentId)}/decision`, { decision }),
  callOff: (proposalId: string, reason: string) => send<FactoryPullRequestAnswer>("POST", `${one("proposals", proposalId)}/cancel`, because(reason)),
  proposeAgain: (proposalId: string) => send<FactoryPullRequestAnswer>("POST", `${one("proposals", proposalId)}/again`, {}),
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
