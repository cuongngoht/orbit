// OBJECTIVES API CLIENT (0.8.2, P8): HTTP bindings and live-refreshing read hook subscribed to office.changed on
// the "objectives" area.
import type {
  CreateKeyResultRequest,
  CreateObjectiveRequest,
  CreateProposalRequest,
  DecideProposalRequest,
  MeasureKeyResultRequest,
  ObjectiveDetail,
  ObjectiveEvaluationView,
  ObjectiveListResponse,
  ObjectiveScope,
  ObjectiveState,
  UpdateKeyResultRequest,
  UpdateObjectiveRequest,
} from "@orbit-web/contracts";
import { get, send } from "../../services/api";
import { useOfficeRead } from "../office/api";

const id = (v: string) => encodeURIComponent(v);
const ifMatch = (version: number): Record<string, string> => ({ "If-Match": `"${version}"` });

function query(params: Record<string, string | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") q.set(k, v);
  }
  const s = q.toString();
  return s === "" ? "" : `?${s}`;
}

export const objectivesApi = {
  list: (filter: { state?: ObjectiveState; scope?: ObjectiveScope; departmentId?: string } = {}, signal?: AbortSignal) =>
    get<ObjectiveListResponse>(`/api/objectives${query(filter)}`, signal),
  detail: (objectiveId: string, signal?: AbortSignal) => get<ObjectiveDetail>(`/api/objectives/${id(objectiveId)}`, signal),
  create: (body: CreateObjectiveRequest) => send<ObjectiveDetail>("POST", "/api/objectives", body),
  update: (objectiveId: string, version: number, body: UpdateObjectiveRequest) =>
    send<ObjectiveDetail>("PATCH", `/api/objectives/${id(objectiveId)}`, body, ifMatch(version)),
  addKeyResult: (objectiveId: string, body: CreateKeyResultRequest) =>
    send<ObjectiveDetail>("POST", `/api/objectives/${id(objectiveId)}/key-results`, body),
  updateKeyResult: (objectiveId: string, krId: string, version: number, body: UpdateKeyResultRequest) =>
    send<ObjectiveDetail>("PATCH", `/api/objectives/${id(objectiveId)}/key-results/${id(krId)}`, body, ifMatch(version)),
  deleteKeyResult: (objectiveId: string, krId: string) =>
    send<ObjectiveDetail>("DELETE", `/api/objectives/${id(objectiveId)}/key-results/${id(krId)}`),
  measureKeyResult: (objectiveId: string, krId: string, body: MeasureKeyResultRequest) =>
    send<ObjectiveDetail>("POST", `/api/objectives/${id(objectiveId)}/key-results/${id(krId)}/measure`, body),
  evaluate: (objectiveId: string) =>
    send<{ evaluation: ObjectiveEvaluationView; detail: ObjectiveDetail }>("POST", `/api/objectives/${id(objectiveId)}/evaluate`, {}),
  propose: (objectiveId: string, body: CreateProposalRequest) =>
    send<ObjectiveDetail>("POST", `/api/objectives/${id(objectiveId)}/proposals`, body),
  decideProposal: (objectiveId: string, proposalId: string, version: number, body: DecideProposalRequest) =>
    send<ObjectiveDetail>("POST", `/api/objectives/${id(objectiveId)}/proposals/${id(proposalId)}/decide`, body, ifMatch(version)),
};

export function useObjectivesRead<T>(load: (signal: AbortSignal) => Promise<T>, deps: unknown[]) {
  return useOfficeRead<T>(load, deps, ["objectives"]);
}
