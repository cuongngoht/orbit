// EMAIL (Orbit Web 0.8.2): an account's mailboxes, each connected by a person's own sign-in at Microsoft or Google.
// Orbit Web keeps that sign-in -- sealed, on its own side -- and reads or sends mail for the account's employees only as a
// person allowed each of them. An employee never holds a mailbox's sign-in, a token or a password.
//
//   a CONNECTION  one mailbox a person of the account signed in to (delegated: the authorization code, with PKCE): its
//                 provider, its address, what the sign-in granted (reading; sending only when the person asked for it
//                 and granted it), and whether it still works. It is the account's alone.
//   a SIGN-IN     one attempt to connect a mailbox (or to sign in to a connected one again): started by a person, and
//                 finished only by the same person's browser session, once, within EMAIL_LIMITS.signInMinutes.
//   a GRANT       what one employee may read of one connection (Employee → Access → Mailboxes): only the folders (Microsoft)
//                 or labels (Gmail) a person chose -- never junk or trash -- and attachments only when let. Connecting a
//                 mailbox lets no employee read it. A grant gives nothing while its connection does not work, and nothing
//                 once it expires or is taken back.
import type { Checked } from "./validate.js";
import { isWorkforceId } from "./workforce.js";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const unknownFields = (body: Record<string, unknown>, allowed: readonly string[]): string[] => Object.keys(body).filter((k) => !allowed.includes(k)).map((k) => `${k} is not a field of this request`);
const checked = <T>(errors: string[], value: () => T): Checked<T> => (errors.length > 0 ? { ok: false, errors } : { ok: true, value: value() });
const NOT_OBJECT: Checked<never> = { ok: false, errors: ["the body must be a JSON object"] };

export const EMAIL_PROVIDER_KINDS = ["microsoft", "google"] as const;
export type EmailProviderKind = (typeof EMAIL_PROVIDER_KINDS)[number];
export const isEmailProviderKind = (v: unknown): v is EmailProviderKind => typeof v === "string" && (EMAIL_PROVIDER_KINDS as readonly string[]).includes(v);

// connected        the sign-in works: Orbit Web keeps it, sealed.
// reauth_required  the provider no longer honours it (revoked, expired, the password changed): a person signs in again.
//                  Orbit Web keeps nothing of it.
// disconnected     a person disconnected it: Orbit Web keeps nothing of the sign-in, and the record stays.
export const EMAIL_CONNECTION_STATES = ["connected", "reauth_required", "disconnected"] as const;
export type EmailConnectionState = (typeof EMAIL_CONNECTION_STATES)[number];

export const EMAIL_LIMITS = {
  // Connections an account keeps that are not disconnected.
  connections: 20,
  // Sign-ins an account has started and not finished, at once.
  openSignIns: 5,
  signInMinutes: 10,
  // What the provider's answer may be, as Orbit Web's page hands it on.
  stateLength: 200,
  codeLength: 4096,
  errorLength: 100,
  // Folders a mailbox lists for a person to choose from (a mailbox with more says so).
  folders: 200,
  // Folders (Microsoft) or labels (Gmail) one grant names, and how long a provider's id for one may be.
  grantFolders: 50,
  folderIdLength: 512,
  folderNameLength: 200,
  // Addresses or @domains a grant's allow-list names (replying and sending), and how long one may be.
  recipients: 50,
  addressLength: 254,
  // Days until a grant expires, at most.
  grantDaysMax: 365,
  // Messages one listing or search answers an employee.
  pageSize: 25,
  // Characters of a message's text an employee reads (the rest is cut, and it is said so).
  bodyChars: 65_536,
  // Bytes of an attachment an employee may read.
  attachmentBytes: 10 * 1024 * 1024,
  // Characters a search's words may be.
  queryChars: 200,
} as const;

// Where a provider sends a person back after a mailbox sign-in: a page of Orbit Web's own at its public origin. It hands
// the provider's answer to Orbit Web's page, in that tab alone, under EMAIL_SIGN_IN_ANSWER_KEY.
export const EMAIL_CALLBACK_PATH = "/oauth/email/callback.html";
export const EMAIL_SIGN_IN_ANSWER_KEY = "orbit-web.email-sign-in";

export interface EmailProviderStatus {
  provider: EmailProviderKind;
  // Whether a mailbox of this provider can be connected here: the installation registered Orbit Web with it and gave Orbit
  // Web a public origin to be sent back to.
  available: boolean;
}

export interface EmailSetupView {
  providers: EmailProviderStatus[];
  // The address a provider sends a person back to -- what the installation registers with it. Null: no public origin.
  redirectUri: string | null;
}

export interface EmailConnectionView {
  id: string;
  provider: EmailProviderKind;
  // The mailbox's address, as its provider says it.
  mailbox: string;
  displayName: string | null;
  state: EmailConnectionState;
  // What the sign-in granted, as the provider said: reading mail, and sending it.
  canRead: boolean;
  canSend: boolean;
  scopes: string[];
  // When Orbit Web last asked the provider whether the sign-in works, and what it last said when it did not.
  checkedAt: string | null;
  lastError: string | null;
  connectedAt: string;
  connectedBy: string;
  disconnectedAt: string | null;
  disconnectedBy: string | null;
  updatedAt: string;
  version: number;
}

export interface StartEmailSignInRequest {
  provider: EmailProviderKind;
  // Ask the person to grant sending too.
  send: boolean;
  // Sign in to this connection's mailbox again (the sign-in must be that mailbox).
  connectionId: string | null;
}

export interface StartedEmailSignIn {
  // Where the person's browser goes to sign in: once, before `expiresAt`.
  authorizationUrl: string;
  expiresAt: string;
}

// What the provider answered, as Orbit Web's callback page handed it to Orbit Web's page: a code, or why there is none.
export type FinishEmailSignInRequest = { state: string; code: string; error: null } | { state: string; code: null; error: string };

// A provider's own word for a sign-in that did not finish (`access_denied`, `consent_required`, …).
const PROVIDER_ERROR = /^[a-z][a-z0-9_]{0,99}$/;
// What a provider's code and Orbit Web's state are made of: URL-safe characters only.
const OPAQUE = /^[A-Za-z0-9._~*!$'()+,;=:@/?%-]+$/;

export function checkStartEmailSignIn(body: unknown): Checked<StartEmailSignInRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["provider", "send", "connectionId"]);
  if (!isEmailProviderKind(body.provider)) errors.push(`provider must be one of ${EMAIL_PROVIDER_KINDS.join(", ")}`);
  const send = body.send ?? false;
  if (typeof send !== "boolean") errors.push("send must be true or false: whether the sign-in asks to send mail too");
  const connectionId = body.connectionId ?? null;
  if (connectionId !== null && !isWorkforceId(connectionId)) errors.push("connectionId must be a connection's id");
  return checked(errors, () => ({ provider: body.provider as EmailProviderKind, send: send as boolean, connectionId: connectionId as string | null }));
}

export function checkFinishEmailSignIn(body: unknown): Checked<FinishEmailSignInRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["state", "code", "error"]);
  const { state, code = null, error = null } = body;
  if (typeof state !== "string" || state.length === 0 || state.length > EMAIL_LIMITS.stateLength || !OPAQUE.test(state)) errors.push("state must be the sign-in's state, as the provider sent it back");
  if ((code === null) === (error === null)) errors.push("give the provider's code, or the error it answered instead -- one of the two");
  if (code !== null && (typeof code !== "string" || code.length === 0 || code.length > EMAIL_LIMITS.codeLength || !OPAQUE.test(code))) errors.push("code must be the code the provider sent back");
  if (error !== null && (typeof error !== "string" || !PROVIDER_ERROR.test(error))) errors.push("error must be the provider's own word for why the sign-in did not finish");
  return checked(errors, () => (code !== null ? { state: state as string, code: code as string, error: null } : { state: state as string, code: null, error: error as string }));
}

// WHAT A MAILBOX HOLDS, as a person chooses what an employee may read: its folders (Microsoft) or labels (Gmail). A
// system one says what it is to its provider; the rest are a person's own (`other`).
export const MAIL_FOLDER_KINDS = ["inbox", "sent", "drafts", "archive", "junk", "trash", "other"] as const;
export type MailFolderKind = (typeof MAIL_FOLDER_KINDS)[number];
// Never granted: what the provider set aside as junk, and what was thrown away.
export const UNGRANTED_FOLDER_KINDS: readonly MailFolderKind[] = ["junk", "trash"];

export interface MailFolderView {
  // The provider's own id for it.
  id: string;
  // Its name as the provider shows it (a folder inside another: its path, "Inbox/Customers").
  name: string;
  kind: MailFolderKind;
  // Whether a person may let an employee read it: junk and trash never.
  grantable: boolean;
}

export interface MailboxFoldersView {
  connectionId: string;
  folders: MailFolderView[];
  // The mailbox holds more folders than Orbit Web lists (EMAIL_LIMITS.folders).
  truncated: boolean;
}

// One mailbox, as an employee's Access page shows it: whether the employee may read it, and what of it.
export interface MailboxGrantView {
  connectionId: string;
  provider: EmailProviderKind;
  mailbox: string;
  // The connection's own state: a grant on a mailbox whose sign-in does not work gives nothing until a person signs in
  // to it again.
  connectionState: EmailConnectionState;
  // Whether the connection's sign-in may send mail.
  canSend: boolean;
  // The employee holds a live grant: it reads the mailbox whenever its connection works (connectionState). A grant that
  // expired is shown off as it was, with its expiresAt in the past, so a person may give it again.
  enabled: boolean;
  // The folders (Microsoft) or labels (Gmail) it may read: the provider's ids, and their names as they were when granted.
  folders: { id: string; name: string }[];
  // It may also read their messages' attachments.
  attachments: boolean;
  // It may propose replies, or new mail (each one the account's policy to decide) -- only to the allow-list.
  reply: boolean;
  send: boolean;
  // Whom a reply or a new mail may go to: addresses, or every address of a domain ("@example.com"). Every recipient of
  // every mail -- a reply's sender too -- must be on it.
  recipients: string[];
  expiresAt: string | null;
  grantedAt: string | null;
  grantedBy: string | null;
}

export interface UpdateMailboxAccess {
  connectionId: string;
  enabled: boolean;
  // When enabled: the folders (Microsoft) or labels (Gmail) it may read, by the provider's ids, as
  // GET /api/email/connections/:id/folders lists them.
  folders: string[];
  attachments: boolean;
  reply: boolean;
  send: boolean;
  recipients: string[];
  // Days until the grant expires (null: it does not).
  expiresInDays: number | null;
}

// A provider's id for a folder or a label: what Graph's (base64) and Gmail's ("INBOX", "Label_12") are made of -- never a dot,
// so never a path's "..".
const FOLDER_ID = /^[A-Za-z0-9_=+/-]+$/;
export const isMailFolderId = (v: unknown): v is string => typeof v === "string" && v.length >= 1 && v.length <= EMAIL_LIMITS.folderIdLength && FOLDER_ID.test(v);
// An address an employee may write to, or every address of a domain: plain characters only -- no display name, no route,
// no comment and never a wildcard -- compared as lower case. A domain names at least two labels, the last a word.
const LOCAL = /^[a-z0-9_+'-]+(\.[a-z0-9_+'-]+)*$/;
const DOMAIN = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;

// An allow-list entry as Orbit Web keeps it (lower case), or null when it is not one.
export function recipientEntryOf(v: unknown): string | null {
  if (typeof v !== "string" || v.length === 0 || v.length > EMAIL_LIMITS.addressLength) return null;
  const entry = v.toLowerCase();
  const at = entry.lastIndexOf("@");
  if (at < 0 || !DOMAIN.test(entry.slice(at + 1))) return null;
  const local = entry.slice(0, at);
  if (local === "") return at === 0 ? entry : null;
  return local.length <= 64 && LOCAL.test(local) ? entry : null;
}

// Whether an allow-list lets mail go to an address: named itself, or its domain named whole (lower case both).
export function recipientAllowed(allowList: readonly string[], address: string): boolean {
  const a = recipientEntryOf(address);
  if (a === null || a.startsWith("@")) return false;
  return allowList.includes(a) || allowList.includes(a.slice(a.lastIndexOf("@")));
}

const isBool = (v: unknown): v is boolean => typeof v === "boolean";
const MAILBOX_FIELDS = ["connectionId", "enabled", "folders", "attachments", "reply", "send", "recipients", "expiresInDays"];

function foldersOf(v: unknown, at: string, errors: string[]): string[] {
  const ok = Array.isArray(v) && v.length >= 1 && v.length <= EMAIL_LIMITS.grantFolders && v.every(isMailFolderId);
  if (!ok) errors.push(`${at}.folders must name 1 to ${EMAIL_LIMITS.grantFolders} of the mailbox's folders, by their ids`);
  else if (new Set(v).size !== v.length) errors.push(`${at}.folders names a folder twice`);
  return ok ? [...(v as string[])] : [];
}

function recipientsOf(v: unknown, at: string, errors: string[]): string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > EMAIL_LIMITS.recipients) {
    errors.push(`${at}.recipients must be a list of at most ${EMAIL_LIMITS.recipients} addresses or @domains`);
    return [];
  }
  const out: string[] = [];
  for (const r of v) {
    const entry = recipientEntryOf(r);
    if (entry === null) errors.push(`${at}.recipients: ${typeof r === "string" ? JSON.stringify(r.slice(0, 80)) : "an entry"} is not an address or an @domain (no names, no wildcards)`);
    else if (!out.includes(entry)) out.push(entry);
  }
  return out;
}

const daysOf = (v: unknown, at: string, errors: string[]): number | null => {
  if (v === undefined || v === null) return null;
  if (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= EMAIL_LIMITS.grantDaysMax) return v as number;
  errors.push(`${at}.expiresInDays must be 1-${EMAIL_LIMITS.grantDaysMax}, or null for a grant that does not expire`);
  return null;
};

function mailboxOf(m: unknown, at: string, errors: string[]): UpdateMailboxAccess | null {
  if (!isRecord(m)) {
    errors.push(`${at} must be an object`);
    return null;
  }
  for (const f of Object.keys(m)) if (!MAILBOX_FIELDS.includes(f)) errors.push(`${at}.${f} is not a field of a mailbox's access`);
  if (!isWorkforceId(m.connectionId)) errors.push(`${at}.connectionId must be a mailbox connection's id`);
  if (!isBool(m.enabled)) errors.push(`${at}.enabled must be true or false`);
  for (const f of ["attachments", "reply", "send"] as const) if (m[f] !== undefined && !isBool(m[f])) errors.push(`${at}.${f} must be true or false`);
  const recipients = recipientsOf(m.recipients, at, errors);
  const expiresInDays = daysOf(m.expiresInDays, at, errors);
  const reply = m.reply === true;
  const send = m.send === true;
  if (m.enabled !== true) {
    const given = (Array.isArray(m.folders) && m.folders.length > 0) || m.attachments === true || reply || send || recipients.length > 0 || expiresInDays !== null;
    if (given) errors.push(`${at} is turned off: it takes no folders, attachments, replying, sending, recipients or expiry`);
    return { connectionId: String(m.connectionId), enabled: false, folders: [], attachments: false, reply: false, send: false, recipients: [], expiresInDays: null };
  }
  const folders = foldersOf(m.folders, at, errors);
  if (reply || send) errors.push(`${at}: replying to and sending mail are not offered yet`);
  if (recipients.length > 0 && !reply && !send) errors.push(`${at}.recipients only matter to replying or sending: give none without them`);
  return { connectionId: String(m.connectionId), enabled: true, folders, attachments: m.attachments === true, reply, send, recipients, expiresInDays };
}

// The mailboxes a change of an employee's access names: each connection once.
export function mailboxAccessOf(list: unknown, errors: string[]): UpdateMailboxAccess[] {
  if (!Array.isArray(list) || list.length === 0 || list.length > EMAIL_LIMITS.connections) {
    errors.push(`mailboxes must name 1 to ${EMAIL_LIMITS.connections} mailbox connections`);
    return [];
  }
  const seen = new Set<string>();
  const out: UpdateMailboxAccess[] = [];
  list.forEach((m: unknown, i) => {
    const one = mailboxOf(m, `mailboxes[${i}]`, errors);
    if (one === null) return;
    if (seen.has(one.connectionId)) errors.push(`mailboxes[${i}].connectionId ${one.connectionId} is named twice`);
    seen.add(one.connectionId);
    out.push(one);
  });
  return out;
}
