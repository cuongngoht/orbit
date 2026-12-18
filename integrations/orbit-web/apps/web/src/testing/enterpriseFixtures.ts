// The Enterprise API as the owner's pages read it (0.8.2): a service account with its grant and keys, a mission template,
// a request an external system made, and the approval its request waits on.
import type { ApiKeyView, ApprovalView, EnterpriseRequestRecord, MissionTemplateDocument, MissionTemplateView, ServiceAccountView } from "@orbit-web/contracts";
import { ACCOUNT_ID, approval } from "./fixtures";
import { DEPT_ACCOUNTING } from "./officeFixtures";

export const SA_TICKETING = "5a000000-0000-4000-8000-000000000001";
export const SA_HELPDESK = "5a000000-0000-4000-8000-000000000002";
export const KEY_ONE = "c0000000-0000-4000-8000-000000000001";
export const TEMPLATE_TICKET = "7e000000-0000-4000-8000-000000000001";
export const TEMPLATE_INVOICE = "7e000000-0000-4000-8000-000000000002";
export const REQUEST_ONE = "4e000000-0000-4000-8000-000000000001";
export const MISSION_FROM_REQUEST = "3a000000-0000-4000-8000-000000000001";
export const ISSUED_SECRET = `orbk_${KEY_ONE}_${"S".repeat(43)}`;

export const apiKey = (over: Partial<ApiKeyView> = {}): ApiKeyView => ({
  id: KEY_ONE,
  prefix: "orbk_c0000000",
  state: "live",
  createdBy: `owner:${ACCOUNT_ID}`,
  createdAt: "2026-11-20T09:00:00.000Z",
  expiresAt: "2027-02-18T09:00:00.000Z",
  revokedAt: null,
  revokedBy: null,
  revokeReason: null,
  lastUsedAt: "2026-11-21T08:00:00.000Z",
  ...over,
});

export const serviceAccount = (over: Partial<ServiceAccountView> = {}): ServiceAccountView => ({
  id: SA_TICKETING,
  name: "Ticketing",
  description: "The help desk's ticketing system",
  state: "active",
  grant: {
    departmentId: DEPT_ACCOUNTING,
    scopes: ["missions:create", "missions:read", "artifacts:read"],
    templateIds: [TEMPLATE_TICKET],
    limits: { missionsPerHour: 20, missionsPerDay: null, openMissions: 5 },
    revision: 1,
    createdBy: `owner:${ACCOUNT_ID}`,
    createdAt: "2026-11-20T09:00:00.000Z",
  },
  keys: [apiKey()],
  createdBy: `owner:${ACCOUNT_ID}`,
  createdAt: "2026-11-20T09:00:00.000Z",
  updatedAt: "2026-11-20T09:00:00.000Z",
  version: 1,
  ...over,
});

export const templateDocument = (over: Partial<MissionTemplateDocument> = {}): MissionTemplateDocument => ({
  title: "Answer a support ticket",
  goal: "Read the ticket in /input/request.json and write the answer the customer needs.",
  target: { kind: "department", departmentId: DEPT_ACCOUNTING },
  deliverables: [{ name: "report.md", required: true }],
  acceptanceCriteria: ["The answer addresses the ticket"],
  priority: 5,
  deadlineHours: 24,
  workspaceId: null,
  sourceRevisionIds: [],
  inputSchema: {
    type: "object",
    properties: { ticket: { type: "string", maxLength: 500, description: "The ticket's text" }, severity: { type: "integer", minimum: 1, maximum: 5 } },
    required: ["ticket"],
    additionalProperties: false,
  },
  destinationIds: [],
  ...over,
});

export const missionTemplate = (over: Partial<MissionTemplateView> = {}): MissionTemplateView => ({
  id: TEMPLATE_TICKET,
  name: "Support ticket",
  state: "active",
  revision: 1,
  document: templateDocument(),
  digest: "d".repeat(64),
  createdBy: `owner:${ACCOUNT_ID}`,
  createdAt: "2026-11-20T09:00:00.000Z",
  updatedAt: "2026-11-20T09:00:00.000Z",
  version: 1,
  ...over,
});

export const requestRecord = (over: Partial<EnterpriseRequestRecord> = {}): EnterpriseRequestRecord => ({
  requestId: REQUEST_ONE,
  state: "accepted",
  missionId: MISSION_FROM_REQUEST,
  queuePosition: 1,
  departmentId: DEPT_ACCOUNTING,
  templateId: TEMPLATE_TICKET,
  templateRevision: 1,
  externalRef: "T-100",
  decisionId: null,
  reason: null,
  createdAt: "2026-11-21T08:00:00.000Z",
  updatedAt: "2026-11-21T08:00:00.000Z",
  serviceAccountId: SA_TICKETING,
  serviceAccountName: "Ticketing",
  approvalId: null,
  ...over,
});

// An external system's request waiting for the owner: what it names, by id (the card shows them by name).
export const intakeApproval = (over: Partial<ApprovalView> = {}): ApprovalView =>
  approval({
    id: "apr-intake",
    action: "enterprise.mission.create",
    environment: "local",
    params: { requestId: REQUEST_ONE, serviceAccount: SA_TICKETING, department: DEPT_ACCOUNTING, template: TEMPLATE_TICKET, templateRevision: 1, inputDigest: "9".repeat(64) },
    summary: 'Ticketing asks for a mission from the template "Support ticket" (revision 1), reference T-100.',
    requestedBy: `external:${SA_TICKETING}`,
    requestedByType: "external",
    agentId: null,
    workspaceId: null,
    runId: null,
    change: null,
    ...over,
  });
