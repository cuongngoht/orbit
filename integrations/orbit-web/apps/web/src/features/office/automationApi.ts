// AUTOMATION'S ROUTES (0.8.2), typed: its event sources and the events they sent, its trigger rules and what a rule would
// do with an event (a simulation that writes nothing), its grants, what each rule matching each event came to, and the
// destinations accepted results are delivered to. A change names the version it was made against (`If-Match`); a secret
// Orbit Web made is in one answer only, the one that made it, and one a person gave is in none.
import type {
  AutomationGrantRevisionView,
  AutomationGrantView,
  CreateAutomationGrantRequest,
  CreateDestinationRequest,
  CreateEventSourceRequest,
  CreateTriggerRuleRequest,
  DestinationRevisionView,
  DestinationView,
  DestinationWithSecret,
  EventSourceRevisionView,
  EventSourceView,
  EventSourceWithSecret,
  IncomingEventPage,
  IncomingEventState,
  IncomingEventView,
  MissionTemplateRevisionView,
  MissionTemplateView,
  RotateDestinationSecretRequest,
  RuleSimulation,
  SimulateRuleRequest,
  TriggerExecutionPage,
  TriggerExecutionState,
  TriggerExecutionView,
  TriggerRuleRevisionView,
  TriggerRuleView,
  UpdateAutomationGrantRequest,
  UpdateDestinationRequest,
  UpdateEventSourceRequest,
  UpdateTriggerRuleRequest,
} from "@orbit-web/contracts";
import { get, ifMatch, send } from "../../services/api";

const A = "/api/automation";
const id = (v: string): string => encodeURIComponent(v);

const query = (params: Record<string, string | number | null | undefined>): string => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "") q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : "";
};

export interface EventQuery {
  sourceId?: string | null;
  state?: IncomingEventState | null;
  cursor?: string | null;
  limit?: number | null;
}

export interface ExecutionQuery {
  ruleId?: string | null;
  eventId?: string | null;
  state?: TriggerExecutionState | null;
  cursor?: string | null;
  limit?: number | null;
}

export const automation = {
  sources: (signal?: AbortSignal) => get<EventSourceView[]>(`${A}/sources`, signal),
  source: (sourceId: string, signal?: AbortSignal) => get<EventSourceView>(`${A}/sources/${id(sourceId)}`, signal),
  sourceRevisions: (sourceId: string, signal?: AbortSignal) => get<EventSourceRevisionView[]>(`${A}/sources/${id(sourceId)}/revisions`, signal),
  createSource: (body: CreateEventSourceRequest) => send<EventSourceWithSecret>("POST", `${A}/sources`, body),
  updateSource: (s: Pick<EventSourceView, "id" | "version">, body: UpdateEventSourceRequest) => send<EventSourceView>("PATCH", `${A}/sources/${id(s.id)}`, body, ifMatch(s.version)),
  rotateSecret: (sourceId: string, keepPreviousHours: number) => send<EventSourceWithSecret>("POST", `${A}/sources/${id(sourceId)}/secret`, { keepPreviousHours }),
  events: (q: EventQuery, signal?: AbortSignal) => get<IncomingEventPage>(`${A}/events${query({ sourceId: q.sourceId, state: q.state, cursor: q.cursor, limit: q.limit })}`, signal),
  event: (eventId: string, signal?: AbortSignal) => get<IncomingEventView>(`${A}/events/${id(eventId)}`, signal),
  rules: (signal?: AbortSignal) => get<TriggerRuleView[]>(`${A}/rules`, signal),
  rule: (ruleId: string, signal?: AbortSignal) => get<TriggerRuleView>(`${A}/rules/${id(ruleId)}`, signal),
  ruleRevisions: (ruleId: string, signal?: AbortSignal) => get<TriggerRuleRevisionView[]>(`${A}/rules/${id(ruleId)}/revisions`, signal),
  createRule: (body: CreateTriggerRuleRequest) => send<TriggerRuleView>("POST", `${A}/rules`, body),
  updateRule: (r: Pick<TriggerRuleView, "id" | "version">, body: UpdateTriggerRuleRequest) => send<TriggerRuleView>("PATCH", `${A}/rules/${id(r.id)}`, body, ifMatch(r.version)),
  simulate: (body: SimulateRuleRequest) => send<RuleSimulation>("POST", `${A}/rules/simulate`, body),
  grants: (signal?: AbortSignal) => get<AutomationGrantView[]>(`${A}/grants`, signal),
  grant: (grantId: string, signal?: AbortSignal) => get<AutomationGrantView>(`${A}/grants/${id(grantId)}`, signal),
  grantRevisions: (grantId: string, signal?: AbortSignal) => get<AutomationGrantRevisionView[]>(`${A}/grants/${id(grantId)}/revisions`, signal),
  createGrant: (body: CreateAutomationGrantRequest) => send<AutomationGrantView>("POST", `${A}/grants`, body),
  updateGrant: (g: Pick<AutomationGrantView, "id" | "version">, body: UpdateAutomationGrantRequest) => send<AutomationGrantView>("PATCH", `${A}/grants/${id(g.id)}`, body, ifMatch(g.version)),
  revokeGrant: (grantId: string, reason: string) => send<AutomationGrantView>("POST", `${A}/grants/${id(grantId)}/revoke`, { reason }),
  executions: (q: ExecutionQuery, signal?: AbortSignal) =>
    get<TriggerExecutionPage>(`${A}/executions${query({ ruleId: q.ruleId, eventId: q.eventId, state: q.state, cursor: q.cursor, limit: q.limit })}`, signal),
  execution: (executionId: string, signal?: AbortSignal) => get<TriggerExecutionView>(`${A}/executions/${id(executionId)}`, signal),
  retry: (executionId: string) => send<TriggerExecutionView>("POST", `${A}/executions/${id(executionId)}/retry`, {}),
  templates: (signal?: AbortSignal) => get<MissionTemplateView[]>(`${A}/templates`, signal),
  templateRevisions: (templateId: string, signal?: AbortSignal) => get<MissionTemplateRevisionView[]>(`${A}/templates/${id(templateId)}/revisions`, signal),
  destinations: (signal?: AbortSignal) => get<DestinationView[]>(`${A}/destinations`, signal),
  destination: (destinationId: string, signal?: AbortSignal) => get<DestinationView>(`${A}/destinations/${id(destinationId)}`, signal),
  destinationRevisions: (destinationId: string, signal?: AbortSignal) => get<DestinationRevisionView[]>(`${A}/destinations/${id(destinationId)}/revisions`, signal),
  createDestination: (body: CreateDestinationRequest) => send<DestinationWithSecret>("POST", `${A}/destinations`, body),
  updateDestination: (d: Pick<DestinationView, "id" | "version">, body: UpdateDestinationRequest) => send<DestinationView>("PATCH", `${A}/destinations/${id(d.id)}`, body, ifMatch(d.version)),
  rotateDestinationSecret: (destinationId: string, body: RotateDestinationSecretRequest) => send<DestinationWithSecret>("POST", `${A}/destinations/${id(destinationId)}/secret`, body),
};
