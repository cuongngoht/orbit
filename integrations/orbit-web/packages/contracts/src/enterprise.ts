// THE ENTERPRISE DEPARTMENT API (Orbit Web 0.8.2): an external system an account's owner lets ask ONE department for
// work, by a key of one of the account's SERVICE ACCOUNTS -- through /api/v1 alone, never with a cookie -- and only what
// that service account's GRANT names: its department, the templates it may use, what it may read, its limits. It is
// never a person: it decides on no result, it reaches only the requests it made and the missions they made, and what it
// sends is the INPUT of a template the owner wrote -- data its employee reads, never the words of its mission.
//
// A key is `orbk_<key id>_<secret>`, shown once when it is issued; Orbit Web keeps the SHA-256 of its secret, never the
// secret. A key is revoked, never deleted; rotating one is issuing the next and revoking the last.
import type { Checked } from "./validate.js";
import { isWorkforceId, type TemplateInputSchema } from "./workforce.js";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
// eslint-disable-next-line no-control-regex -- control characters are what is refused
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const unknownFields = (body: Record<string, unknown>, allowed: readonly string[]): string[] => Object.keys(body).filter((k) => !allowed.includes(k)).map((k) => `${k} is not a field of this request`);
const checked = <T>(errors: string[], value: () => T): Checked<T> => (errors.length > 0 ? { ok: false, errors } : { ok: true, value: value() });
const NOT_OBJECT: Checked<never> = { ok: false, errors: ["the body must be a JSON object"] };
const line = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim().replace(/\s+/g, " ");
  return t.length > 0 && t.length <= max && !CONTROL.test(t) ? t : null;
};

// What a service account may be granted. `missions:create`: ask its department for missions made from its templates,
// and read the requests it made. `missions:read`: read those requests and missions, and their events. `artifacts:read`:
// read the results the owner accepted.
export const ENTERPRISE_SCOPES = ["missions:create", "missions:read", "artifacts:read"] as const;
export type EnterpriseScope = (typeof ENTERPRISE_SCOPES)[number];
export const isEnterpriseScope = (v: unknown): v is EnterpriseScope => (ENTERPRISE_SCOPES as readonly unknown[]).includes(v);

export const ENTERPRISE_LIMITS = {
  nameLength: 80,
  descriptionLength: 500,
  templates: 100,
  // Service accounts an account has.
  serviceAccounts: 100,
  // Live keys a service account holds at once (two make a rotation without a gap).
  liveKeys: 3,
  keyDaysMax: 365,
  reasonLength: 300,
  externalRefLength: 200,
  missionsPerHourMax: 10_000,
  missionsPerDayMax: 100_000,
  openMissionsMax: 10_000,
} as const;

// A key, as an external system sends it: `Authorization: Bearer orbk_<key id>_<secret>`.
export const API_KEY_PREFIX = "orbk_";

// ---- service accounts (Settings › API access; the owner's) ----------------------------------------------------------------

export interface ServiceAccountLimits {
  // At most this many missions asked for in an hour and in a day, and this many of its missions open at once (null: no
  // limit beyond the API's own rate).
  missionsPerHour: number | null;
  missionsPerDay: number | null;
  openMissions: number | null;
}

export interface ServiceAccountGrant {
  // The one department its requests go to.
  departmentId: string;
  scopes: EnterpriseScope[];
  // The templates it may make missions from (each must name that department as its target).
  templateIds: string[];
  limits: ServiceAccountLimits;
}

// A grant as kept: every change is a new revision that never changes.
export interface ServiceAccountGrantView extends ServiceAccountGrant {
  revision: number;
  createdBy: string;
  createdAt: string;
}

export const SERVICE_ACCOUNT_STATES = ["active", "disabled"] as const;
export type ServiceAccountState = (typeof SERVICE_ACCOUNT_STATES)[number];

export const API_KEY_STATES = ["live", "expired", "revoked"] as const;
export type ApiKeyState = (typeof API_KEY_STATES)[number];

export interface ApiKeyView {
  id: string;
  // What names the key without its secret (`orbk_` and the start of its id).
  prefix: string;
  state: ApiKeyState;
  createdBy: string;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
  revokeReason: string | null;
  lastUsedAt: string | null;
}

export interface ServiceAccountView {
  id: string;
  name: string;
  description: string;
  state: ServiceAccountState;
  grant: ServiceAccountGrantView;
  keys: ApiKeyView[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface CreateServiceAccountRequest {
  name: string;
  description: string;
  grant: ServiceAccountGrant;
}

// PATCH /api/enterprise/service-accounts/:id (If-Match): a new name or description, disabled or active again, a new
// revision of its grant.
export interface UpdateServiceAccountRequest {
  name?: string;
  description?: string;
  state?: ServiceAccountState;
  grant?: ServiceAccountGrant;
}

export interface IssueApiKeyRequest {
  // Days until the key expires (null: it does not).
  expiresInDays: number | null;
}

// The one answer that holds a key's secret: shown once, never again.
export interface IssuedApiKey {
  key: ApiKeyView;
  secret: string;
}

export interface RevokeApiKeyRequest {
  reason: string;
}

// ---- /api/v1: what an external system asks and reads ----------------------------------------------------------------

// GET /api/v1/me: who a key is -- its service account, and what its grant holds now.
export interface EnterpriseCallerView {
  serviceAccountId: string;
  name: string;
  departmentId: string;
  scopes: EnterpriseScope[];
  grantRevision: number;
}

// POST /api/v1/departments/:departmentId/missions (Idempotency-Key): a mission made from one of the templates the key may
// use, with its input (held to the template's schema), and the reference the external system knows it by (one mission
// per reference, for its service account).
export interface EnterpriseMissionRequest {
  templateId: string;
  input: Record<string, unknown>;
  externalRef: string | null;
}

// What became of a request: its mission made (`accepted`), waiting for the owner's approval, refused by the account's
// policy, rejected or expired while it waited, or approved and still not made (`failed`).
export const ENTERPRISE_REQUEST_STATES = ["accepted", "awaiting_approval", "refused", "rejected", "expired", "failed"] as const;
export type EnterpriseRequestState = (typeof ENTERPRISE_REQUEST_STATES)[number];

export interface EnterpriseRequestView {
  requestId: string;
  state: EnterpriseRequestState;
  missionId: string | null;
  // Where its mission stands in its employee's queue: 0 when it is being worked on, null when it is not waiting at all.
  queuePosition: number | null;
  departmentId: string;
  templateId: string;
  templateRevision: number;
  externalRef: string | null;
  // The policy decision that refused it, when one did.
  decisionId: string | null;
  reason: { code: string; message: string } | null;
  createdAt: string;
  updatedAt: string;
}

// A mission as an external system sees it: where it stands, never who works on it or what they said -- nor the owner's
// words of it (its title, goal, criteria), which its template's view withholds too.
export const EXTERNAL_MISSION_STATUSES = ["queued", "working", "waiting", "in_review", "cancelling", "completed", "cancelled", "failed"] as const;
export type ExternalMissionStatus = (typeof EXTERNAL_MISSION_STATUSES)[number];

export interface ExternalMissionView {
  id: string;
  requestId: string | null;
  externalRef: string | null;
  departmentId: string | null;
  template: { id: string; revision: number } | null;
  status: ExternalMissionStatus;
  queuePosition: number | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export const EXTERNAL_EVENT_TYPES = [
  "mission.created",
  "mission.queued",
  "mission.started",
  "mission.waiting",
  "mission.paused",
  "mission.resumed",
  "mission.result_submitted",
  "mission.revision_requested",
  "mission.completed",
  "mission.cancelled",
  "mission.failed",
] as const;
export type ExternalEventType = (typeof EXTERNAL_EVENT_TYPES)[number];

export interface ExternalMissionEvent {
  // This mission's own count of what happened to it, from 1, ascending: what a next page starts after. Never anything
  // of the office's own journal.
  seq: number;
  type: ExternalEventType;
  at: string;
  // The revision of the result it is about (a result handed in, a revision asked for, the result accepted).
  revision: number | null;
}

export interface ExternalEventPage {
  events: ExternalMissionEvent[];
  // What to send as `after` for what happens next: the last event's seq -- or, when nothing newer happened, the cursor
  // that was sent.
  nextCursor: string | null;
}

// GET /api/v1/templates: the templates a key may make missions from, with the input each takes -- never the owner's
// words of the mission (its title, goal, criteria), nor whom it goes to.
export interface ExternalTemplateView {
  id: string;
  name: string;
  // The revision a request made now is held to.
  revision: number;
  inputSchema: TemplateInputSchema;
}

export interface ExternalArtifactView {
  id: string;
  name: string;
  mediaType: string;
  size: number;
  sha256: string;
}

// The results of a mission the owner accepted: the artifacts of its accepted hand-in.
export interface ExternalArtifactList {
  missionId: string;
  revision: number;
  artifacts: ExternalArtifactView[];
}

// The owner's view of what external systems asked (Settings › API access).
export interface EnterpriseRequestRecord extends EnterpriseRequestView {
  serviceAccountId: string;
  serviceAccountName: string;
  // The approval it waits for, or waited for (null: the policy decided it without one).
  approvalId: string | null;
}

export interface EnterpriseRequestPage {
  items: EnterpriseRequestRecord[];
  nextCursor: string | null;
}

// ---- checks ----------------------------------------------------------------------------------------------------------

const limitOf = (v: unknown, max: number): number | null | undefined => {
  if (v === undefined || v === null) return v === null ? null : undefined;
  return Number.isInteger(v) && (v as number) >= 1 && (v as number) <= max ? (v as number) : undefined;
};

function limitsOf(v: unknown, errors: string[]): ServiceAccountLimits {
  const none: ServiceAccountLimits = { missionsPerHour: null, missionsPerDay: null, openMissions: null };
  if (v === undefined || v === null) return none;
  if (!isRecord(v)) {
    errors.push("grant.limits must be an object");
    return none;
  }
  errors.push(...unknownFields(v, ["missionsPerHour", "missionsPerDay", "openMissions"]).map((e) => `grant.limits: ${e}`));
  const max: Record<keyof ServiceAccountLimits, number> = { missionsPerHour: ENTERPRISE_LIMITS.missionsPerHourMax, missionsPerDay: ENTERPRISE_LIMITS.missionsPerDayMax, openMissions: ENTERPRISE_LIMITS.openMissionsMax };
  const out = { ...none };
  for (const k of Object.keys(max) as (keyof ServiceAccountLimits)[]) {
    const n = limitOf(v[k], max[k]);
    if (n === undefined && v[k] !== undefined) errors.push(`grant.limits.${k} must be 1-${max[k]}, or null`);
    else out[k] = n ?? null;
  }
  return out;
}

export function checkServiceAccountGrant(v: unknown): Checked<ServiceAccountGrant> {
  if (!isRecord(v)) return { ok: false, errors: ["grant must be a JSON object"] };
  const errors = unknownFields(v, ["departmentId", "scopes", "templateIds", "limits"]).map((e) => `grant: ${e}`);
  if (!isWorkforceId(v.departmentId)) errors.push("grant.departmentId must be a department's id");
  const scopes = v.scopes;
  if (!Array.isArray(scopes) || scopes.length === 0 || !scopes.every(isEnterpriseScope)) errors.push(`grant.scopes must be one or more of ${ENTERPRISE_SCOPES.join(", ")}`);
  const templates = v.templateIds ?? [];
  if (!Array.isArray(templates) || templates.length > ENTERPRISE_LIMITS.templates || !templates.every(isWorkforceId)) errors.push(`grant.templateIds must be at most ${ENTERPRISE_LIMITS.templates} template ids`);
  const limits = limitsOf(v.limits, errors);
  return checked(errors, () => ({
    departmentId: v.departmentId as string,
    // In the order the vocabulary names them, once each: two grants that say the same are the same.
    scopes: ENTERPRISE_SCOPES.filter((s) => (scopes as unknown[]).includes(s)),
    templateIds: [...new Set(templates as string[])].sort(),
    limits,
  }));
}

export function checkCreateServiceAccount(body: unknown): Checked<CreateServiceAccountRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["name", "description", "grant"]);
  const name = line(body.name, ENTERPRISE_LIMITS.nameLength);
  if (name === null) errors.push(`name must be 1-${ENTERPRISE_LIMITS.nameLength} printable characters`);
  const description = body.description === undefined || body.description === "" ? "" : line(body.description, ENTERPRISE_LIMITS.descriptionLength);
  if (description === null) errors.push(`description must be at most ${ENTERPRISE_LIMITS.descriptionLength} printable characters`);
  const grant = checkServiceAccountGrant(body.grant);
  if (!grant.ok) errors.push(...grant.errors);
  return checked(errors, () => ({ name: name as string, description: description as string, grant: (grant as { ok: true; value: ServiceAccountGrant }).value }));
}

export function checkUpdateServiceAccount(body: unknown): Checked<UpdateServiceAccountRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["name", "description", "state", "grant"]);
  const name = body.name === undefined ? undefined : line(body.name, ENTERPRISE_LIMITS.nameLength);
  if (name === null) errors.push(`name must be 1-${ENTERPRISE_LIMITS.nameLength} printable characters`);
  const description = body.description === undefined ? undefined : body.description === "" ? "" : line(body.description, ENTERPRISE_LIMITS.descriptionLength);
  if (description === null) errors.push(`description must be at most ${ENTERPRISE_LIMITS.descriptionLength} printable characters`);
  if (body.state !== undefined && !(SERVICE_ACCOUNT_STATES as readonly unknown[]).includes(body.state)) errors.push(`state must be one of ${SERVICE_ACCOUNT_STATES.join(", ")}`);
  const grant = body.grant === undefined ? undefined : checkServiceAccountGrant(body.grant);
  if (grant !== undefined && !grant.ok) errors.push(...grant.errors);
  if (name === undefined && description === undefined && body.state === undefined && grant === undefined) errors.push("send a name, a description, a state or a grant to change");
  return checked(errors, () => ({
    ...(typeof name === "string" ? { name } : {}),
    ...(typeof description === "string" ? { description } : {}),
    ...(body.state !== undefined ? { state: body.state as ServiceAccountState } : {}),
    ...(grant !== undefined && grant.ok ? { grant: grant.value } : {}),
  }));
}

export function checkIssueApiKey(body: unknown): Checked<IssueApiKeyRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["expiresInDays"]);
  const days = body.expiresInDays;
  if (days !== undefined && days !== null && (!Number.isInteger(days) || (days as number) < 1 || (days as number) > ENTERPRISE_LIMITS.keyDaysMax)) errors.push(`expiresInDays must be 1-${ENTERPRISE_LIMITS.keyDaysMax} days, or null for a key that does not expire`);
  return checked(errors, () => ({ expiresInDays: (days as number | null | undefined) ?? null }));
}

export function checkRevokeApiKey(body: unknown): Checked<RevokeApiKeyRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["reason"]);
  const reason = line(body.reason, ENTERPRISE_LIMITS.reasonLength);
  if (reason === null) errors.push(`reason must be 1-${ENTERPRISE_LIMITS.reasonLength} printable characters`);
  return checked(errors, () => ({ reason: reason as string }));
}

// The request as it arrives. Its input is held to its template's schema where the template is known (the server); here
// only its shape.
export function checkEnterpriseMissionRequest(body: unknown): Checked<EnterpriseMissionRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["templateId", "input", "externalRef"]);
  if (!isWorkforceId(body.templateId)) errors.push("templateId must be a mission template's id");
  const input = body.input ?? {};
  if (!isRecord(input)) errors.push("input must be a JSON object");
  const ref = body.externalRef === undefined || body.externalRef === null ? null : line(body.externalRef, ENTERPRISE_LIMITS.externalRefLength);
  if (ref === null && body.externalRef !== undefined && body.externalRef !== null) errors.push(`externalRef must be 1-${ENTERPRISE_LIMITS.externalRefLength} printable characters, or null`);
  else if (ref !== null && ref !== body.externalRef) errors.push("externalRef must be sent as it is kept: no spaces at its ends, no runs of spaces");
  return checked(errors, () => ({ templateId: body.templateId as string, input: input as Record<string, unknown>, externalRef: ref }));
}

