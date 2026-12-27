// Automation as the owner's pages read it (0.8.2): an event source and the events it took, a trigger rule and what it
// would do with an event, a grant, what each rule matching an event came to, and the approval an execution waits on.
import type {
  ApprovalView,
  AutomationGrantRevisionView,
  AutomationGrantView,
  EventSourceRevisionView,
  EventSourceView,
  IncomingEventView,
  RuleSimulation,
  TriggerExecutionView,
  TriggerRuleDocument,
  TriggerRuleRevisionView,
  TriggerRuleView,
} from "@orbit-web/contracts";
import { TEMPLATE_TICKET } from "./enterpriseFixtures";
import { ACCOUNT_ID, approval } from "./fixtures";
import { DEPT_ACCOUNTING, MISSION_ID } from "./officeFixtures";

export const SOURCE_HOOK = "5e000000-0000-4000-8000-000000000001";
export const SOURCE_GITHUB = "5e000000-0000-4000-8000-000000000002";
export const SOURCE_INTERNAL = "5e000000-0000-4000-8000-000000000003";
export const EVENT_ONE = "e5000000-0000-4000-8000-000000000001";
export const EVENT_IGNORED = "e5000000-0000-4000-8000-000000000002";
export const RULE_TICKETS = "7a000000-0000-4000-8000-000000000001";
export const RULE_URGENT = "7a000000-0000-4000-8000-000000000002";
export const AUTO_GRANT = "9a000000-0000-4000-8000-000000000001";
export const EXECUTION_ONE = "ec000000-0000-4000-8000-000000000001";
export const EXECUTION_WAITING = "ec000000-0000-4000-8000-000000000002";
export const APPROVAL_AUTOMATION = "apr-automation";
export const SOURCE_SECRET = `orbwh_${"W".repeat(43)}`;
const OWNER = `owner:${ACCOUNT_ID}`;
const MADE = "2026-11-20T09:00:00.000Z";

export const eventSource = (over: Partial<EventSourceView> = {}): EventSourceView => ({
  id: SOURCE_HOOK,
  name: "Help desk hook",
  description: "Tickets from the help desk",
  kind: "generic_webhook",
  state: "active",
  revision: 1,
  settings: { maxBodyBytes: 262_144, toleranceSeconds: 300, matchesPerEvent: 3, eventTypes: [] },
  hookPath: `/api/v1/hooks/${SOURCE_HOOK}`,
  mailbox: null,
  conversation: null,
  secretSetAt: MADE,
  previousSecretUntil: null,
  lastEventAt: "2026-11-21T08:30:00.000Z",
  eventsLastDay: 4,
  ignoredLastDay: 1,
  createdBy: OWNER,
  createdAt: MADE,
  updatedAt: MADE,
  version: 1,
  ...over,
});

export const internalSource = (over: Partial<EventSourceView> = {}): EventSourceView =>
  eventSource({
    id: SOURCE_INTERNAL,
    name: "Finished work",
    description: "",
    kind: "internal",
    settings: { maxBodyBytes: 262_144, toleranceSeconds: 300, matchesPerEvent: 3, eventTypes: ["MissionCompleted"] },
    hookPath: null,
    secretSetAt: null,
    lastEventAt: null,
    eventsLastDay: 0,
    ignoredLastDay: 0,
    ...over,
  });

export const sourceRevision = (over: Partial<EventSourceRevisionView> = {}): EventSourceRevisionView => ({
  revision: 1,
  settings: eventSource().settings,
  createdBy: OWNER,
  createdAt: MADE,
  ...over,
});

export const incomingEvent = (over: Partial<IncomingEventView> = {}): IncomingEventView => ({
  id: EVENT_ONE,
  sourceId: SOURCE_HOOK,
  sourceName: "Help desk hook",
  sourceKind: "generic_webhook",
  eventType: "ticket.created",
  externalEventId: "T-100",
  occurredAt: null,
  receivedAt: "2026-11-21T08:30:00.000Z",
  payloadBytes: 412,
  payloadDigest: "e".repeat(64),
  causalDepth: 0,
  correlationId: null,
  state: "evaluated",
  ignoredReason: null,
  matched: 1,
  evaluatedAt: "2026-11-21T08:30:01.000Z",
  projection: null,
  ...over,
});

export const ignoredEvent = (over: Partial<IncomingEventView> = {}): IncomingEventView =>
  incomingEvent({ id: EVENT_IGNORED, externalEventId: "T-101", payloadBytes: 300_000, state: "ignored", ignoredReason: "too_large", matched: 0, evaluatedAt: null, receivedAt: "2026-11-21T08:20:00.000Z", ...over });

export const ruleDocument = (over: Partial<TriggerRuleDocument> = {}): TriggerRuleDocument => ({
  sourceId: SOURCE_HOOK,
  eventTypes: ["ticket.created"],
  conditions: { all: [{ field: "ticket.severity", op: "gt", value: 2 }] },
  templateId: TEMPLATE_TICKET,
  templateRevision: 1,
  input: { ticket: { from: "ticket.text" }, severity: { value: 3 } },
  grantId: AUTO_GRANT,
  cooldownSeconds: 0,
  review: null,
  ...over,
});

export const triggerRule = (over: Partial<TriggerRuleView> = {}): TriggerRuleView => ({
  id: RULE_TICKETS,
  name: "Severe tickets",
  description: "A ticket of severity 3 or more becomes work for Accounting",
  state: "enabled",
  revision: 1,
  document: ruleDocument(),
  lastStartedAt: "2026-11-21T08:30:02.000Z",
  createdBy: OWNER,
  createdAt: MADE,
  updatedAt: MADE,
  version: 1,
  ...over,
});

export const ruleRevision = (over: Partial<TriggerRuleRevisionView> = {}): TriggerRuleRevisionView => ({
  revision: 1,
  document: ruleDocument(),
  createdBy: OWNER,
  createdAt: MADE,
  ...over,
});

export const automationGrant = (over: Partial<AutomationGrantView> = {}): AutomationGrantView => ({
  id: AUTO_GRANT,
  name: "Help desk work",
  description: "What the help desk may start on its own",
  state: "active",
  revision: 1,
  scope: { sourceIds: [SOURCE_HOOK], templateIds: [TEMPLATE_TICKET], departmentIds: [DEPT_ACCOUNTING], limits: { missionsPerHour: 10, missionsPerDay: null, openMissions: 5 } },
  expiresAt: null,
  revokedAt: null,
  revokedBy: null,
  revokeReason: null,
  usage: { lastHour: 1, lastDay: 2, open: 1 },
  createdBy: OWNER,
  createdAt: MADE,
  updatedAt: MADE,
  version: 1,
  ...over,
});

export const grantRevision = (over: Partial<AutomationGrantRevisionView> = {}): AutomationGrantRevisionView => ({
  revision: 1,
  scope: automationGrant().scope,
  createdBy: OWNER,
  createdAt: MADE,
  ...over,
});

export const triggerExecution = (over: Partial<TriggerExecutionView> = {}): TriggerExecutionView => ({
  id: EXECUTION_ONE,
  ruleId: RULE_TICKETS,
  ruleName: "Severe tickets",
  ruleRevision: 1,
  eventId: EVENT_ONE,
  eventType: "ticket.created",
  sourceId: SOURCE_HOOK,
  sourceName: "Help desk hook",
  grantId: AUTO_GRANT,
  grantName: "Help desk work",
  templateId: TEMPLATE_TICKET,
  templateRevision: 1,
  departmentId: DEPT_ACCOUNTING,
  causalDepth: 0,
  state: "started",
  missionId: MISSION_ID,
  approvalId: null,
  decisionId: "dec-automation-1",
  reason: null,
  job: null,
  decidedAt: "2026-11-21T08:30:02.000Z",
  createdAt: "2026-11-21T08:30:01.000Z",
  updatedAt: "2026-11-21T08:30:02.000Z",
  ...over,
});

// What a rule would do with the help desk's ticket: it matches, and the policy would ask the owner first.
export const ruleSimulation = (over: Partial<RuleSimulation> = {}): RuleSimulation => ({
  event: { id: EVENT_ONE, type: "ticket.created", projection: { "ticket.severity": 4, "ticket.text": "The invoice total is wrong" } },
  typeMatched: true,
  conditionsHold: true,
  matched: true,
  trace: [{ field: "ticket.severity", op: "gt", value: 2, actual: 4, present: true, holds: true }],
  input: { ok: true, value: { ticket: "The invoice total is wrong", severity: 3 } },
  mission: { title: "Answer a support ticket", templateId: TEMPLATE_TICKET, templateRevision: 1, target: { kind: "department", departmentId: DEPT_ACCOUNTING }, departmentId: DEPT_ACCOUNTING },
  policy: { verdict: "require_approval", reasonCodes: ["RULE_REQUIRES_APPROVAL"] },
  blockers: [],
  ...over,
});

// A rule's match waiting for the owner: what it names, by id (the card shows them by name).
export const automationApproval = (over: Partial<ApprovalView> = {}): ApprovalView =>
  approval({
    id: APPROVAL_AUTOMATION,
    action: "automation.execute",
    environment: "local",
    params: { executionId: EXECUTION_WAITING, grant: AUTO_GRANT, rule: RULE_TICKETS, template: TEMPLATE_TICKET, department: DEPT_ACCOUNTING },
    summary: 'The trigger rule "Severe tickets" matched a ticket.created event: automation under the grant "Help desk work" would start a mission from the template "Support ticket" (revision 1).',
    requestedBy: `system:automation:${AUTO_GRANT}`,
    requestedByType: "system",
    agentId: null,
    workspaceId: null,
    runId: null,
    change: null,
    ...over,
  });
