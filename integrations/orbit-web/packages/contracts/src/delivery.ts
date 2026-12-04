// DELIVERY (Orbit Web 0.8.2): where a mission's ACCEPTED result goes, and what became of it. Acceptance and delivery are
// two states: a result the owner accepted is never "delivered" on a guess.
//
//   a DESTINATION  somewhere outside a mission a result is delivered to, set up by a person (Automation › Destinations):
//                  - inbox    people of the account, by their verified email: the result is put in their Needs me;
//                  - webhook  an https address Orbit Web posts a summary of the result to, signed with a secret Orbit Web
//                             made (shown once). The address itself is kept sealed and shown only by its origin: a
//                             receiver often takes its own secret in it;
//                  - email    a summary of the result mailed from one of the account's connected mailboxes that may send,
//                             to the exact addresses the destination names.
//                  Every change of where it delivers to is a new revision that never changes; a delivery names the
//                  revision it was decided for. A destination is disabled (its deliveries wait for nothing: they fail,
//                  saying so) or retired (for ever), never deleted. A template names the destinations its missions'
//                  results go to; a schedule names its recipients itself.
//   a DELIVERY     one result to one recipient: the hand-in the owner accepted (its digest), where it goes, and how far
//                  it got -- every try of it recorded before it is made, so a try whose end nobody saw is never made
//                  again by itself (a person says what became of it).
import type { Checked } from "./validate.js";
import { recipientEntryOf, type EmailConnectionState } from "./email.js";
import { isWorkforceId, type MissionOriginKind } from "./workforce.js";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
// eslint-disable-next-line no-control-regex -- control characters are what is refused
const CONTROL = /[\u0000-\u001f\u007f]/;
const unknownFields = (body: Record<string, unknown>, allowed: readonly string[]): string[] => Object.keys(body).filter((k) => !allowed.includes(k)).map((k) => `${k} is not a field of this request`);
const checked = <T>(errors: string[], value: () => T): Checked<T> => (errors.length > 0 ? { ok: false, errors } : { ok: true, value: value() });
const NOT_OBJECT: Checked<never> = { ok: false, errors: ["the body must be a JSON object"] };
const line = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim().replace(/\s+/g, " ");
  return t.length > 0 && t.length <= max && !CONTROL.test(t) ? t : null;
};
const intIn = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

export const DELIVERY_LIMITS = {
  nameLength: 80,
  descriptionLength: 500,
  // What an account keeps (retired destinations aside).
  destinations: 50,
  // An inbox destination's people; an email destination's recipients.
  inboxAddresses: 10,
  emailRecipients: 20,
  // A webhook's address, as Orbit Web writes it.
  urlLength: 2048,
  // How long the signing secret a new one replaces still signs beside it.
  keepPreviousHoursMax: 168,
  // A signing secret a person gives (a receiver's own, say): its length, in printable characters.
  secretMinLength: 32,
  secretMaxLength: 256,
  // How many times one delivery is tried before it fails for good.
  attempts: 10,
} as const;

// ---- destinations --------------------------------------------------------------------------------------------------

export const DESTINATION_KINDS = ["inbox", "webhook", "email"] as const;
export type DestinationKind = (typeof DESTINATION_KINDS)[number];
export const isDestinationKind = (v: unknown): v is DestinationKind => typeof v === "string" && (DESTINATION_KINDS as readonly string[]).includes(v);

export const DESTINATION_STATES = ["enabled", "disabled", "retired"] as const;
export type DestinationState = (typeof DESTINATION_STATES)[number];

// Where a destination delivers to, as a person sets it. A webhook's `private`: it is inside the installation's own
// network -- allowed only where the installation lists its internal ranges (ORBIT_WEB_DELIVERY_PRIVATE_ALLOW), and then
// only to an address in one of them; never this host, loopback or a cloud's metadata service.
export type DestinationSettings =
  | { kind: "inbox"; addresses: string[] }
  | { kind: "webhook"; url: string; private: boolean }
  | { kind: "email"; connectionId: string; recipients: string[] };

// A change of where it delivers to: a webhook's address may be left out (it stays as it is: it is never shown again), and
// so may whether it is internal (it stays as a person last said).
export type DestinationSettingsChange =
  | { kind: "inbox"; addresses: string[] }
  | { kind: "webhook"; url?: string; private?: boolean }
  | { kind: "email"; connectionId: string; recipients: string[] };

// Where a destination delivers to, as it is shown: a webhook's address only by its origin; an email destination's
// mailbox and the state of its connection as they are now (null: that connection is not the account's).
export type DestinationSettingsView =
  | { kind: "inbox"; addresses: string[] }
  | { kind: "webhook"; origin: string; private: boolean }
  | { kind: "email"; connectionId: string; mailbox: string | null; connectionState: EmailConnectionState | null; recipients: string[] };

export interface DestinationView {
  id: string;
  name: string;
  description: string;
  kind: DestinationKind;
  state: DestinationState;
  // Its current revision, and where that revision delivers to.
  revision: number;
  settings: DestinationSettingsView;
  // A webhook's: when its signing secret was made, and until when the one it replaced still signs beside it (null:
  // none does).
  secretSetAt: string | null;
  previousSecretUntil: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface DestinationRevisionView {
  revision: number;
  settings: DestinationSettingsView;
  createdBy: string;
  createdAt: string;
}

export interface CreateDestinationRequest {
  name: string;
  description: string;
  settings: DestinationSettings;
  // A webhook's signing secret, when a person gives one -- the receiver's own, say (another Orbit Web's event source
  // takes the secret it made: orbwh_...). Left out, Orbit Web makes one and shows it once. Never shown back.
  secret?: string;
}

// PATCH /api/automation/destinations/:id (If-Match): a new name or description, disabled, enabled again or retired (for
// ever), a new revision of where it delivers to. Its kind never changes.
export interface UpdateDestinationRequest {
  name?: string;
  description?: string;
  state?: DestinationState;
  settings?: DestinationSettingsChange;
}

// POST /api/automation/destinations/:id/secret: a new signing secret -- one Orbit Web makes, shown once, or one a person
// gives (`secret`: the receiver's own, say), never shown back. `keepPreviousHours`: how long the one it replaces still
// signs beside it, so the receiver can be changed over without refusing a delivery (0: at once).
export interface RotateDestinationSecretRequest {
  keepPreviousHours: number;
  secret?: string;
}

// The one answer that holds a webhook destination's secret Orbit Web made: shown once, never again (null: an inbox or an
// email destination has none, or a person gave it).
export interface DestinationWithSecret {
  destination: DestinationView;
  secret: string | null;
}

// A signing secret as Orbit Web makes it: `orbdl_` and 32 random bytes, base64url.
export const DESTINATION_SECRET_PREFIX = "orbdl_";

// The headers a webhook delivery carries -- an event in Orbit Web's own generic webhook format, so that one Orbit Web
// may take what another delivers: its id (the delivery's: a receiver keeps each once, for a delivery may arrive more
// than once), its type, how many automated steps led to it, what it follows from (`mission:<id>`), and its signature
// `t=<unix seconds>,v1=<hex HMAC-SHA256>`, keyed by the destination's whole secret (orbdl_...), of
//
//   <t>\n<Orbit-Event-Id>\n<Orbit-Event-Type>\n<Orbit-Causal-Depth>\n<Orbit-Correlation-Id>\n<body>
//
// -- with a second v1, by the secret it replaced, while that one still signs beside it.
export const DELIVERY_HEADERS = { id: "Orbit-Event-Id", type: "Orbit-Event-Type", depth: "Orbit-Causal-Depth", correlation: "Orbit-Correlation-Id", signature: "Orbit-Signature" } as const;

// ---- destinations: checks ------------------------------------------------------------------------------------------

// What this package reads of a URL (the runtime's own URL, which its type library here does not declare).
interface ParsedUrl {
  protocol: string;
  username: string;
  password: string;
  hostname: string;
  href: string;
  origin: string;
}
const parseUrl = (raw: string): ParsedUrl => new (globalThis as unknown as { URL: new (input: string) => ParsedUrl }).URL(raw);

// A webhook's address: https, with neither a user nor a password nor a fragment, at most DELIVERY_LIMITS.urlLength
// characters as written by the URL standard. Null: it is not one.
export function webhookUrlOf(v: unknown): { href: string; origin: string } | null {
  if (typeof v !== "string" || v.length === 0 || v.length > DELIVERY_LIMITS.urlLength || CONTROL.test(v) || /\s/.test(v) || v.includes("#")) return null;
  let url: ParsedUrl;
  try {
    url = parseUrl(v);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.hostname === "" || url.href.length > DELIVERY_LIMITS.urlLength) return null;
  return { href: url.href, origin: url.origin };
}

// An exact address, as Orbit Web keeps it (lower case): never a whole @domain, a name or a wildcard.
const exactAddressOf = (v: unknown): string | null => {
  const entry = recipientEntryOf(typeof v === "string" ? v.trim() : v);
  return entry === null || entry.startsWith("@") ? null : entry;
};

function addressesOf(v: unknown, at: string, max: number, errors: string[]): string[] {
  if (!Array.isArray(v) || v.length === 0 || v.length > max) {
    errors.push(`${at} must be 1-${max} email addresses`);
    return [];
  }
  const out: string[] = [];
  for (const a of v) {
    const address = exactAddressOf(a);
    if (address === null) errors.push(`${at}: ${typeof a === "string" ? JSON.stringify(a.slice(0, 80)) : "an entry"} is not an email address (no names, no @domains, no wildcards)`);
    else if (!out.includes(address)) out.push(address);
  }
  return out;
}

const SETTINGS_FIELDS: Record<DestinationKind, readonly string[]> = { inbox: ["kind", "addresses"], webhook: ["kind", "url", "private"], email: ["kind", "connectionId", "recipients"] };

// Where a destination delivers to, of the kind it is (`kind`: the kind the server keeps, for a change). `change`: a
// webhook's address, and whether it is internal, may be left out.
function settingsOf(v: unknown, kind: DestinationKind | null, change: boolean, errors: string[]): DestinationSettingsChange | null {
  if (!isRecord(v)) {
    errors.push("settings must be an object");
    return null;
  }
  if (!isDestinationKind(v.kind)) {
    errors.push(`settings.kind must be one of ${DESTINATION_KINDS.join(", ")}`);
    return null;
  }
  if (kind !== null && v.kind !== kind) {
    errors.push(`settings.kind must be ${kind}: a destination's kind never changes`);
    return null;
  }
  errors.push(...unknownFields(v, SETTINGS_FIELDS[v.kind]).map((e) => `settings: ${e}`));
  const L = DELIVERY_LIMITS;
  if (v.kind === "inbox") return { kind: "inbox", addresses: addressesOf(v.addresses, "settings.addresses", L.inboxAddresses, errors) };
  if (v.kind === "email") {
    if (!isWorkforceId(v.connectionId)) errors.push("settings.connectionId must be a mailbox connection's id");
    return { kind: "email", connectionId: String(v.connectionId), recipients: addressesOf(v.recipients, "settings.recipients", L.emailRecipients, errors) };
  }
  if (v.private !== undefined && typeof v.private !== "boolean") errors.push("settings.private must be true or false");
  const url = v.url === undefined && change ? undefined : webhookUrlOf(v.url);
  if (url === null) errors.push(`settings.url must be an https address of at most ${L.urlLength} characters, with no user, password or #fragment`);
  return { kind: "webhook", ...(url === undefined || url === null ? {} : { url: url.href }), ...(change && v.private === undefined ? {} : { private: v.private === true }) };
}

function nameAndDescription(body: Record<string, unknown>, errors: string[], required: boolean): { name: string | undefined; description: string | undefined } {
  const L = DELIVERY_LIMITS;
  const name = body.name === undefined && !required ? undefined : line(body.name, L.nameLength);
  if (name === null) errors.push(`name must be 1-${L.nameLength} printable characters`);
  const description = body.description === undefined ? (required ? "" : undefined) : body.description === "" ? "" : line(body.description, L.descriptionLength);
  if (description === null) errors.push(`description must be at most ${L.descriptionLength} printable characters`);
  return { name: name ?? undefined, description: description ?? undefined };
}

// A signing secret a person gives: printable characters without a space, long enough to be guessed by nobody.
export const isGivenSecret = (v: unknown): v is string => typeof v === "string" && v.length >= DELIVERY_LIMITS.secretMinLength && v.length <= DELIVERY_LIMITS.secretMaxLength && /^[\x21-\x7e]+$/.test(v);
const GIVEN_SECRET = `secret must be ${DELIVERY_LIMITS.secretMinLength}-${DELIVERY_LIMITS.secretMaxLength} printable characters without spaces (left out, Orbit Web makes one)`;

export function checkCreateDestination(body: unknown): Checked<CreateDestinationRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["name", "description", "settings", "secret"]);
  const { name, description } = nameAndDescription(body, errors, true);
  const settings = settingsOf(body.settings, null, false, errors);
  if (body.secret !== undefined && !isGivenSecret(body.secret)) errors.push(GIVEN_SECRET);
  if (body.secret !== undefined && settings !== null && settings.kind !== "webhook") errors.push("secret is a webhook's: an inbox or an email destination signs nothing");
  return checked(errors, () => ({ name: name as string, description: description as string, settings: settings as DestinationSettings, ...(body.secret !== undefined ? { secret: body.secret as string } : {}) }));
}

// A destination's kind never changes, so where it delivers to is checked against the kind the server keeps (`kind`).
export function checkUpdateDestination(body: unknown, kind: DestinationKind): Checked<UpdateDestinationRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["name", "description", "state", "settings"]);
  const { name, description } = nameAndDescription(body, errors, false);
  if (body.state !== undefined && !(DESTINATION_STATES as readonly unknown[]).includes(body.state)) errors.push(`state must be one of ${DESTINATION_STATES.join(", ")}`);
  const settings = body.settings === undefined ? undefined : settingsOf(body.settings, kind, true, errors);
  if (name === undefined && description === undefined && body.state === undefined && body.settings === undefined) errors.push("send a name, a description, a state or settings to change");
  return checked(errors, () => ({
    ...(name !== undefined ? { name } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(body.state !== undefined ? { state: body.state as DestinationState } : {}),
    ...(settings !== undefined && settings !== null ? { settings } : {}),
  }));
}

export function checkRotateDestinationSecret(body: unknown): Checked<RotateDestinationSecretRequest> {
  if (body === undefined || body === null) return { ok: true, value: { keepPreviousHours: 0 } };
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["keepPreviousHours", "secret"]);
  const hours = body.keepPreviousHours ?? 0;
  if (!intIn(hours, 0, DELIVERY_LIMITS.keepPreviousHoursMax)) errors.push(`keepPreviousHours must be 0-${DELIVERY_LIMITS.keepPreviousHoursMax}: how long the secret it replaces still signs beside it`);
  if (body.secret !== undefined && !isGivenSecret(body.secret)) errors.push(GIVEN_SECRET);
  return checked(errors, () => ({ keepPreviousHours: hours as number, ...(body.secret !== undefined ? { secret: body.secret as string } : {}) }));
}

// ---- deliveries ----------------------------------------------------------------------------------------------------

// How a delivery goes: into a person's Needs me (`inbox`), by a person (`external`: a schedule's outside recipient --
// nothing of Orbit Web can send it), to a webhook, or by mail.
export const DELIVERY_ROUTES = ["inbox", "external", "webhook", "email"] as const;
export type DeliveryRoute = (typeof DELIVERY_ROUTES)[number];

//   PENDING               being made (never seen outside the moment it is made)
//   PENDING_CHANNEL       nothing can send it as it is: a person delivers it and says so, or sends it again
//   AWAITING_APPROVAL     sending it waits for the owner's approval
//   READY                 to be sent
//   SENDING               a try started and its end is not known yet
//   RETRY_WAIT            a try failed without reaching the receiver: tried again at `nextAttemptAt`
//   SENT                  the receiver's receipt: a Needs-me item, a webhook's 2xx, a person's word
//   ACCEPTED_BY_PROVIDER  a mail its mailbox's provider took -- which says nothing of its delivery
//   NEEDS_RECONCILIATION  a try that may have reached the receiver and whose end is not known: never tried again by
//                         itself (a person says whether it arrived)
//   FAILED                it was not delivered, and will not be by itself
//   CANCELLED             a person called it off, or the approval it waited for was refused or ran out
export const DELIVERY_STATES = ["PENDING", "PENDING_CHANNEL", "AWAITING_APPROVAL", "READY", "SENDING", "RETRY_WAIT", "SENT", "ACCEPTED_BY_PROVIDER", "NEEDS_RECONCILIATION", "FAILED", "CANCELLED"] as const;
export type DeliveryState = (typeof DELIVERY_STATES)[number];

export const DELIVERY_STATE_TEXT: Record<DeliveryState, string> = {
  PENDING: "Being made",
  PENDING_CHANNEL: "No channel can send it",
  AWAITING_APPROVAL: "Awaiting approval",
  READY: "Ready to send",
  SENDING: "Sending",
  RETRY_WAIT: "Waiting to try again",
  SENT: "Sent",
  ACCEPTED_BY_PROVIDER: "Accepted by the provider",
  NEEDS_RECONCILIATION: "Needs reconciliation",
  FAILED: "Failed",
  CANCELLED: "Cancelled",
};

// The destination a delivery goes to, at the revision it was decided for.
export interface DeliveryDestinationRef {
  id: string;
  name: string;
  kind: DestinationKind;
  revision: number;
}

export interface DeliveryView {
  id: string;
  missionId: string;
  // The mission's title, as it is now.
  missionTitle: string;
  handoffId: string;
  // The accepted hand-in's digest: what the owner accepted, and what is delivered.
  digest: string;
  route: DeliveryRoute;
  // Whom it goes to, for a person reading it: an address, a destination's recipients, a webhook's origin.
  recipient: string;
  // The destination it goes to (null: a schedule's recipient).
  destination: DeliveryDestinationRef | null;
  // What is sent, in one canonical form (a webhook's body, a mail's text): what an approval is given for.
  payloadDigest: string | null;
  state: DeliveryState;
  attempts: number;
  receipt: string | null;
  detail: string | null;
  // The approval it waits for, or waited for last (null: none).
  approvalId: string | null;
  // When a delivery waiting to try again is tried (null: it is not waiting).
  nextAttemptAt: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}

// What a person may say of a delivery, by the state it is in (POST /api/deliveries/:id/resolve, If-Match):
//   delivered  it reached its receiver some other way: SENT, their word (with its reason) the receipt;
//   resend     it is to go again -- decided again, to its destination as it delivers now (an outside address of a
//              schedule, which nothing of Orbit Web sends to, cannot be);
//   cancel     nothing more is done for it -- never while a try is under way.
export const DELIVERY_ATTESTABLE: readonly DeliveryState[] = ["PENDING_CHANNEL", "NEEDS_RECONCILIATION", "FAILED", "CANCELLED"];
export const DELIVERY_RESENDABLE: readonly DeliveryState[] = ["PENDING_CHANNEL", "NEEDS_RECONCILIATION", "FAILED", "CANCELLED"];
export const DELIVERY_CANCELLABLE: readonly DeliveryState[] = ["AWAITING_APPROVAL", "READY", "RETRY_WAIT", "PENDING_CHANNEL", "NEEDS_RECONCILIATION", "FAILED"];

// One try of a delivery, recorded before it was made: under way (`sending`), it reached its receiver, it did not, or
// whether it did is not known.
export const DELIVERY_ATTEMPT_STATES = ["sending", "succeeded", "failed", "unknown"] as const;
export type DeliveryAttemptState = (typeof DELIVERY_ATTEMPT_STATES)[number];

export interface DeliveryAttemptView {
  attempt: number;
  state: DeliveryAttemptState;
  startedAt: string;
  endedAt: string | null;
  // What the receiver answered (a webhook's HTTP status; null: it answered nothing, or it is not a webhook).
  httpStatus: number | null;
  // What Orbit Web made of it, in a sentence.
  outcome: string | null;
}

// Exactly what a delivery sends: a webhook's body as it is posted; a mail's subject and text. Null: an inbox or an outside
// address of a schedule, which carry the result itself.
export type DeliveryContent = { kind: "webhook"; body: string } | { kind: "email"; subject: string; text: string };

// GET /api/deliveries/:id
export interface DeliveryDetail {
  delivery: DeliveryView;
  // Its tries, newest first (at most 50).
  attempts: DeliveryAttemptView[];
  content: DeliveryContent | null;
}

// GET /api/deliveries?destinationId=&state=&cursor=&limit= -- newest first.
export interface DeliveryPage {
  items: DeliveryView[];
  nextCursor: string | null;
}

// WHAT A WEBHOOK IS DELIVERED: the event `MissionCompleted` -- the mission, and the result its owner accepted, by its
// hand-in's id, revision and digest, with the files it handed in by name, size and SHA-256 (never their content: an
// Enterprise API key reads those, GET /api/v1/missions/{id}/artifacts). Posted as JSON, with DELIVERY_HEADERS.
export const DELIVERY_EVENT_TYPE = "MissionCompleted";
// At most this many files are listed; the rest are counted.
export const DELIVERY_LISTED_ARTIFACTS = 50;

export interface DeliveredArtifact {
  id: string;
  name: string;
  kind: "deliverable" | "attachment";
  mediaType: string;
  size: number;
  sha256: string;
}

export interface DeliveryWebhookBody {
  // The delivery's id, as Orbit-Event-Id says it: a receiver keeps each once.
  deliveryId: string;
  type: typeof DELIVERY_EVENT_TYPE;
  mission: { id: string; title: string; externalRef: string | null; origin: { kind: MissionOriginKind; ref: string | null } };
  result: { handoffId: string; revision: number; digest: string; acceptedAt: string; artifacts: DeliveredArtifact[]; artifactsNotListed: number };
}
