// AUTOMATION (Orbit Web 0.8.2): work that starts from an EVENT -- an outside system's signed webhook, a GitHub
// repository's or an Azure DevOps project's, or Orbit Web's own (a mission completed). Nothing here is a person's: an
// automation gives work through the one command every mission is made by, and decides on no result.
//
//   an EVENT SOURCE   where events come from: a webhook address with a signing secret Orbit Web made (shown once), or
//                     one of Orbit Web's own facts. Every change to what it takes is a new revision.
//   an INCOMING EVENT one event a source sent, once per (source, the event's own id): its type, when, a digest and size
//                     of what was sent, and a bounded PROJECTION of its fields -- what a rule's conditions read and its
//                     input is mapped from. The body itself is never kept, logged or shown.
//
// An event never becomes the reason for itself without end: every event carries how many automated steps led to it (its
// causal depth), and an event deeper than AUTOMATION_LIMITS.maxCausalDepth starts nothing.
import type { Checked } from "./validate.js";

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
const intIn = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

export const AUTOMATION_LIMITS = {
  nameLength: 80,
  descriptionLength: 500,
  // What an account keeps (retired sources aside).
  sources: 100,
  // A webhook source's: the largest body it may be set to take, and the largest any webhook is read to (a larger one is
  // refused unread -- 25 MB, what GitHub sends at most).
  maxBodyBytesMin: 1024,
  maxBodyBytesMax: 1_048_576,
  maxBodyBytesDefault: 262_144,
  bodyCeilingBytes: 26_214_400,
  // A generic webhook's signature time, from Orbit Web's clock.
  toleranceSecondsMin: 30,
  toleranceSecondsMax: 900,
  toleranceSecondsDefault: 300,
  // The rules one event may start work through.
  matchesPerEventMax: 20,
  matchesPerEventDefault: 3,
  // An event's own words.
  eventTypeLength: 100,
  externalIdLength: 200,
  // How long the secret a new one replaces may still verify.
  keepPreviousHoursMax: 168,
  // How many automated steps may lead to an event that still starts work: an outside event is 0, the completion of a
  // mission it started 1, and so on. Deeper events are recorded and start nothing.
  maxCausalDepth: 3,
} as const;

// ---- event sources -------------------------------------------------------------------------------------------------

// `generic_webhook`: any system that signs what it sends the way Orbit Web documents (Orbit-Signature: t=…,v1=HMAC-SHA256
// of its time, what its headers say the event is -- Orbit-Event-Id, Orbit-Event-Type, Orbit-Causal-Depth,
// Orbit-Correlation-Id, each as sent -- and its body, a line each, within the source's tolerance). `github`: a GitHub
// repository's or organization's webhook, JSON or form-encoded (X-Hub-Signature-256 over the body alone, X-GitHub-Delivery,
// X-GitHub-Event). `azure_devops`: an Azure DevOps service hook (Web Hooks), sent with basic authentication whose password
// is the source's secret -- the event's own id and type are read from what it sends. `internal`: Orbit Web's own facts,
// of an account's own work.
export const EVENT_SOURCE_KINDS = ["generic_webhook", "github", "azure_devops", "internal"] as const;
export type EventSourceKind = (typeof EVENT_SOURCE_KINDS)[number];
export const WEBHOOK_SOURCE_KINDS: readonly EventSourceKind[] = ["generic_webhook", "github", "azure_devops"];
export const isWebhookKind = (k: EventSourceKind): boolean => WEBHOOK_SOURCE_KINDS.includes(k);

// Orbit Web's own facts an internal source may take: a mission completed (its root result accepted by the owner).
export const INTERNAL_EVENT_TYPES = ["MissionCompleted"] as const;
export type InternalEventType = (typeof INTERNAL_EVENT_TYPES)[number];

// What a webhook's address is, under the Enterprise API's door: this prefix and the source's id.
export const HOOK_PATH_PREFIX = "/api/v1/hooks/";

export interface EventSourceSettings {
  // A webhook's: the largest body it takes (a larger one, signed, is recorded as ignored -- never read into a rule).
  maxBodyBytes: number;
  // A generic webhook's: how far its signature's time may be from Orbit Web's clock.
  toleranceSeconds: number;
  // How many rules one event of it may start work through (a rule beyond, matched too, is skipped and says so).
  matchesPerEvent: number;
  // An internal source's: the facts it takes (empty for a webhook).
  eventTypes: string[];
}

export const EVENT_SOURCE_STATES = ["active", "paused", "retired"] as const;
export type EventSourceState = (typeof EVENT_SOURCE_STATES)[number];

export interface EventSourceView {
  id: string;
  name: string;
  description: string;
  kind: EventSourceKind;
  state: EventSourceState;
  // Its current revision, and that revision's settings.
  revision: number;
  settings: EventSourceSettings;
  // A webhook's address on this Orbit Web (its path; the page puts it after the address the outside reaches it by).
  hookPath: string | null;
  // When its signing secret was made, and until when the one it replaced still verifies (null: none does).
  secretSetAt: string | null;
  previousSecretUntil: string | null;
  lastEventAt: string | null;
  // Events recorded in the last 24 hours, and of them the ones ignored (each counted up to 10 000).
  eventsLastDay: number;
  ignoredLastDay: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface EventSourceRevisionView {
  revision: number;
  settings: EventSourceSettings;
  createdBy: string;
  createdAt: string;
}

export interface CreateEventSourceRequest {
  name: string;
  description: string;
  kind: EventSourceKind;
  settings: EventSourceSettings;
}

// PATCH /api/automation/sources/:id (If-Match): a new name or description, paused, active again or retired (for ever),
// a new revision of its settings.
export interface UpdateEventSourceRequest {
  name?: string;
  description?: string;
  state?: EventSourceState;
  settings?: EventSourceSettings;
}

// POST /api/automation/sources/:id/secret: a new signing secret, shown once. `keepPreviousHours`: how long the one it
// replaces still verifies, so the sender can be changed without losing an event (0: at once).
export interface RotateSourceSecretRequest {
  keepPreviousHours: number;
}

// The one answer that holds a source's secret: shown once, never again (null: an internal source has none).
export interface EventSourceWithSecret {
  source: EventSourceView;
  secret: string | null;
}

// A signing secret as Orbit Web makes it: `orbwh_` and 32 random bytes, base64url.
export const SOURCE_SECRET_PREFIX = "orbwh_";

// ---- incoming events -----------------------------------------------------------------------------------------------

export type ProjectedScalar = string | number | boolean | null;
export type ProjectedValue = ProjectedScalar | ProjectedScalar[];
// An event's fields as rules read them: dotted paths of its JSON (`issue.labels.name`), each a value or the values of an
// array, bounded.
export type EventProjection = Record<string, ProjectedValue>;

export const INCOMING_EVENT_STATES = ["received", "evaluated", "ignored"] as const;
export type IncomingEventState = (typeof INCOMING_EVENT_STATES)[number];

// Why a recorded event starts nothing: larger than its source takes, sent while its source was paused, not a JSON object,
// or too many automated steps deep.
export const IGNORED_REASONS = ["too_large", "source_paused", "unparseable", "too_deep"] as const;
export type IgnoredReason = (typeof IGNORED_REASONS)[number];

export interface IncomingEventView {
  id: string;
  sourceId: string;
  sourceName: string;
  sourceKind: EventSourceKind;
  eventType: string;
  externalEventId: string;
  occurredAt: string | null;
  receivedAt: string;
  payloadBytes: number;
  payloadDigest: string;
  causalDepth: number;
  correlationId: string | null;
  state: IncomingEventState;
  ignoredReason: IgnoredReason | null;
  // Rules it matched, and when it was evaluated.
  matched: number;
  evaluatedAt: string | null;
  // Its fields, read one event at a time (null in a list; never read -- too large, not JSON -- or cleared since).
  projection: EventProjection | null;
}

export interface IncomingEventPage {
  items: IncomingEventView[];
  nextCursor: string | null;
}

// What a webhook is answered once its event is recorded (202), or found recorded already (200, `duplicate`).
export interface HookAnswer {
  eventId: string;
  state: IncomingEventState;
  duplicate: boolean;
}

// ---- checks --------------------------------------------------------------------------------------------------------

export const isEventSourceKind = (v: unknown): v is EventSourceKind => (EVENT_SOURCE_KINDS as readonly unknown[]).includes(v);

// An event type as a source names it: a letter or digit, then letters, digits and . _ : - / (GitHub's `pull_request`,
// Azure DevOps's `workitem.created`, a generic webhook's own).
const EVENT_TYPE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;
export const isSourceEventType = (v: unknown): v is string => typeof v === "string" && EVENT_TYPE.test(v);

// An event's own id: printable ASCII without spaces (a GUID, a delivery id, a sender's own).
const EXTERNAL_ID = /^[\x21-\x7e]{1,200}$/;
export const isExternalEventId = (v: unknown): v is string => typeof v === "string" && EXTERNAL_ID.test(v);

export function defaultSourceSettings(kind: EventSourceKind): EventSourceSettings {
  return {
    maxBodyBytes: AUTOMATION_LIMITS.maxBodyBytesDefault,
    toleranceSeconds: AUTOMATION_LIMITS.toleranceSecondsDefault,
    matchesPerEvent: AUTOMATION_LIMITS.matchesPerEventDefault,
    eventTypes: kind === "internal" ? [...INTERNAL_EVENT_TYPES] : [],
  };
}

// A source's settings, what it did not say filled with the defaults -- in one canonical form, so settings that say the
// same are the same revision.
export function checkSourceSettings(kind: EventSourceKind, v: unknown): Checked<EventSourceSettings> {
  const d = defaultSourceSettings(kind);
  if (v === undefined || v === null) return { ok: true, value: d };
  if (!isRecord(v)) return { ok: false, errors: ["settings must be an object"] };
  const errors = unknownFields(v, ["maxBodyBytes", "toleranceSeconds", "matchesPerEvent", "eventTypes"]).map((e) => `settings: ${e}`);
  const L = AUTOMATION_LIMITS;
  if (v.maxBodyBytes !== undefined && !intIn(v.maxBodyBytes, L.maxBodyBytesMin, L.maxBodyBytesMax)) errors.push(`settings.maxBodyBytes must be ${L.maxBodyBytesMin}-${L.maxBodyBytesMax}`);
  if (v.toleranceSeconds !== undefined && !intIn(v.toleranceSeconds, L.toleranceSecondsMin, L.toleranceSecondsMax)) errors.push(`settings.toleranceSeconds must be ${L.toleranceSecondsMin}-${L.toleranceSecondsMax}`);
  if (v.matchesPerEvent !== undefined && !intIn(v.matchesPerEvent, 1, L.matchesPerEventMax)) errors.push(`settings.matchesPerEvent must be 1-${L.matchesPerEventMax}`);
  const types = v.eventTypes ?? d.eventTypes;
  if (kind === "internal") {
    if (!Array.isArray(types) || types.length === 0 || !types.every((t) => (INTERNAL_EVENT_TYPES as readonly unknown[]).includes(t))) errors.push(`settings.eventTypes must be one or more of ${INTERNAL_EVENT_TYPES.join(", ")}`);
  } else if (!Array.isArray(types) || types.length > 0) errors.push("settings.eventTypes is for an internal source: a webhook's rules choose its event types");
  return checked(errors, () => ({
    maxBodyBytes: (v.maxBodyBytes as number | undefined) ?? d.maxBodyBytes,
    toleranceSeconds: (v.toleranceSeconds as number | undefined) ?? d.toleranceSeconds,
    matchesPerEvent: (v.matchesPerEvent as number | undefined) ?? d.matchesPerEvent,
    eventTypes: kind === "internal" ? INTERNAL_EVENT_TYPES.filter((t) => (types as unknown[]).includes(t)) : [],
  }));
}

function nameAndDescription(body: Record<string, unknown>, errors: string[], required: boolean): { name: string | undefined; description: string | undefined } {
  const L = AUTOMATION_LIMITS;
  const name = body.name === undefined && !required ? undefined : line(body.name, L.nameLength);
  if (name === null) errors.push(`name must be 1-${L.nameLength} printable characters`);
  const description = body.description === undefined ? (required ? "" : undefined) : body.description === "" ? "" : line(body.description, L.descriptionLength);
  if (description === null) errors.push(`description must be at most ${L.descriptionLength} printable characters`);
  return { name: name ?? undefined, description: description ?? undefined };
}

export function checkCreateEventSource(body: unknown): Checked<CreateEventSourceRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["name", "description", "kind", "settings"]);
  const { name, description } = nameAndDescription(body, errors, true);
  if (!isEventSourceKind(body.kind)) return { ok: false, errors: [...errors, `kind must be one of ${EVENT_SOURCE_KINDS.join(", ")}`] };
  const settings = checkSourceSettings(body.kind, body.settings);
  if (!settings.ok) errors.push(...settings.errors);
  return checked(errors, () => ({ name: name as string, description: description as string, kind: body.kind as EventSourceKind, settings: (settings as { ok: true; value: EventSourceSettings }).value }));
}

// A source's kind never changes, so its settings are checked against the kind the server keeps (`kind`).
export function checkUpdateEventSource(body: unknown, kind: EventSourceKind): Checked<UpdateEventSourceRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["name", "description", "state", "settings"]);
  const { name, description } = nameAndDescription(body, errors, false);
  if (body.state !== undefined && !(EVENT_SOURCE_STATES as readonly unknown[]).includes(body.state)) errors.push(`state must be one of ${EVENT_SOURCE_STATES.join(", ")}`);
  const settings = body.settings === undefined ? undefined : checkSourceSettings(kind, body.settings);
  if (settings !== undefined && !settings.ok) errors.push(...settings.errors);
  if (name === undefined && description === undefined && body.state === undefined && settings === undefined) errors.push("send a name, a description, a state or settings to change");
  return checked(errors, () => ({
    ...(name !== undefined ? { name } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(body.state !== undefined ? { state: body.state as EventSourceState } : {}),
    ...(settings !== undefined && settings.ok ? { settings: settings.value } : {}),
  }));
}

export function checkRotateSourceSecret(body: unknown): Checked<RotateSourceSecretRequest> {
  if (body === undefined || body === null) return { ok: true, value: { keepPreviousHours: 0 } };
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["keepPreviousHours"]);
  const hours = body.keepPreviousHours ?? 0;
  if (!intIn(hours, 0, AUTOMATION_LIMITS.keepPreviousHoursMax)) errors.push(`keepPreviousHours must be 0-${AUTOMATION_LIMITS.keepPreviousHoursMax}: how long the secret it replaces still verifies`);
  return checked(errors, () => ({ keepPreviousHours: hours as number }));
}
