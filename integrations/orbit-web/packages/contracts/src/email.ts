// EMAIL (Orbit Web 0.8.2): an account's mailboxes, each connected by a person's own sign-in at Microsoft or Google.
// Orbit Web keeps that sign-in -- sealed, on its own side -- and reads or sends mail for the account's employees only as a
// person allowed each of them. An employee never holds a mailbox's sign-in, a token or a password.
//
//   a CONNECTION  one mailbox a person of the account signed in to (delegated: the authorization code, with PKCE): its
//                 provider, its address, what the sign-in granted (reading; sending only when the person asked for it
//                 and granted it), and whether it still works. It is the account's alone.
//   a SIGN-IN     one attempt to connect a mailbox (or to sign in to a connected one again): started by a person, and
//                 finished only by the same person's browser session, once, within EMAIL_LIMITS.signInMinutes.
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
