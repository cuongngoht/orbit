// MICROSOFT (Orbit Web 0.9.0, ADR 0067 F9): the ONE app a person registers in Microsoft Entra for this installation, and
// everything Orbit Web does with Microsoft through it -- reading what is sent to a person in Teams, signing in to Orbit
// Web, an Outlook mailbox. Always on a person's behalf: the app has no permission of its own and no client secret. It
// proves itself with a certificate Orbit Web makes, whose key never leaves the server.
//
// Three steps, in this order, and nothing of Teams is offered before the second is done:
//   1  the app's two ids are saved, and Orbit Web makes the certificate
//   2  a person uploads the certificate to the app, and Microsoft is asked whether the three belong together
//   3  each person adds their own Teams accounts, by signing in at Microsoft once for each
//
// The app is the installation's: the first account set up here enters, changes and removes it, and every other one uses it.
// The lists below are the CHECKs of their columns too (migration 24), and a test holds the two to one another.
import { checkSignInAnswer, type SignInAnswer } from "./sign-in-answer.js";
import { isGuid, type Checked } from "./validate.js";
import { isWorkforceId } from "./workforce.js";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const NOT_OBJECT: Checked<never> = { ok: false, errors: ["the body must be a JSON object"] };
const unknownFields = (body: Record<string, unknown>, allowed: readonly string[]): string[] =>
  Object.keys(body).filter((k) => !allowed.includes(k)).map((k) => `${k} is not a field of this request`);
const checked = <T>(errors: string[], value: () => T): Checked<T> => (errors.length > 0 ? { ok: false, errors } : { ok: true, value: value() });

// Who may sign in through the app: people of several organizations, or only those of the one it was registered in.
export const MICROSOFT_AUDIENCES = ["organizations", "tenant"] as const;
export type MicrosoftAudience = (typeof MICROSOFT_AUDIENCES)[number];

// waiting: made, and Microsoft has not said yet that the app has it · in_use: it does · retired: another took its place,
// and its key is gone.
export const MICROSOFT_CERTIFICATE_STATES = ["waiting", "in_use", "retired"] as const;
export type MicrosoftCertificateState = (typeof MICROSOFT_CERTIFICATE_STATES)[number];

export const MICROSOFT_LIMITS = {
  // A certificate that runs out within these days is said to: time enough to put another on the app.
  certificateWarnDays: 30,
  // The Teams accounts one Orbit account keeps, and the sign-ins to add one that may be under way at once.
  accounts: 10,
  openSignIns: 5,
  signInMinutes: 10,
} as const;

// ---- where Microsoft sends a person back ----------------------------------------------------------------------------------

// A page of Orbit Web's own at its public origin: the one redirect address the app is registered with.
export const MICROSOFT_CALLBACK_PATH = "/oauth/microsoft/callback.html";

// What a person went to Microsoft for. A sign-in's state begins with it, so the page they come back to knows which part of
// Orbit Web to hand the answer to -- and nothing more: the server holds the whole state to the sign-in it was made for.
//   teams     to add a Teams account, or sign in to one again (Settings › Connections)
//   mailbox   to connect an Outlook mailbox (Settings › Connectors)
//   sign_in   to sign in to Orbit Web
//   approval  an administrator allowed the app for their organization: they have no Orbit Web, and read one sentence
export const MICROSOFT_ERRANDS = ["teams", "mailbox", "sign_in", "approval"] as const;
export type MicrosoftErrand = (typeof MICROSOFT_ERRANDS)[number];

// Under which name that page keeps the answer, for this tab alone, until the part it is for has read it.
export const MICROSOFT_ANSWER_KEYS = { teams: "orbit-web.teams-sign-in", sign_in: "orbit-web.microsoft-sign-in" } as const;

// ---- what Teams names things by ---------------------------------------------------------------------------------------------

// The id of a chat, a channel or a message there (19:...@thread.v2, 48:notes, 1616964509832). Whatever is written in one, it
// is one part of an address, and one part of a key here.
export const TEAMS_ID = "[0-9A-Za-z][0-9A-Za-z:@._=-]{0,149}";
const WHOLE_TEAMS_ID = new RegExp(`^${TEAMS_ID}$`);
export const isTeamsId = (v: unknown): v is string => typeof v === "string" && WHOLE_TEAMS_ID.test(v);

// ---- the app --------------------------------------------------------------------------------------------------------------

// Why something of Microsoft's does not work: a stable code, and one sentence of Orbit Web's own.
export interface MicrosoftTrouble {
  code: string;
  message: string;
}

export interface MicrosoftCertificateView {
  id: string;
  state: MicrosoftCertificateState;
  fileName: string;
  // Its SHA-1 in upper-case hexadecimal: how the app's page in Microsoft Entra names it.
  thumbprint: string;
  notBefore: string;
  notAfter: string;
  // When Microsoft was last asked whether the app has it, and what stood in the way.
  checkedAt: string | null;
  trouble: MicrosoftTrouble | null;
  createdAt: string;
  createdBy: string;
}

// What a change of the app touches, over the whole installation: counts, and nobody's name.
export interface MicrosoftAppUses {
  teamsAccounts: number;
  mailboxes: number;
  signIns: number;
}

//   none         nobody entered an app yet
//   certificate  its ids are saved, and no certificate of it works now
//   ready        Microsoft said the app, its directory and the certificate in use belong together
export const MICROSOFT_APP_STATES = ["none", "certificate", "ready"] as const;
export type MicrosoftAppState = (typeof MICROSOFT_APP_STATES)[number];

export interface MicrosoftAppView {
  state: MicrosoftAppState;
  // Why Microsoft cannot be used here at all, whatever is entered: this installation has no public https address
  // (public_origin), or it is a trial (trial). Null: it can.
  unavailable: "public_origin" | "trial" | null;
  // The redirect address to register the app with.
  redirectUri: string | null;
  // Whether this account enters, changes and removes the app: the first one set up here.
  mayEdit: boolean;
  // The rest is for who may edit it; to anybody else it is null and empty.
  clientId: string | null;
  tenantId: string | null;
  audience: MicrosoftAudience | null;
  // The one in use and the one waiting to be uploaded, then the last few that were retired.
  certificates: MicrosoftCertificateView[];
  uses: MicrosoftAppUses | null;
  // The certificate in use runs out within MICROSOFT_LIMITS.certificateWarnDays (or did): when.
  runsOutAt: string | null;
  // Where an administrator of an organization allows, once and for everybody in it, what adding a Teams account asks for.
  // Anybody's to pass on: whoever opens it signs in at Microsoft and needs nothing of Orbit Web. Null: the app is not ready.
  approvalUrl: string | null;
  // The same for reading channels, which every organization leaves to its administrator; and for sending what a person
  // approved.
  channelsApprovalUrl: string | null;
  sendingApprovalUrl: string | null;
  // 0: there is no app.
  version: number;
}

export interface SaveMicrosoftApp {
  // Application (client) ID and Directory (tenant) ID, from the app's Overview page.
  clientId: string;
  tenantId: string;
  audience: MicrosoftAudience;
}

const guidOf = (v: unknown): string | null => (typeof v === "string" && isGuid(v.trim()) ? v.trim().toLowerCase() : null);

export function checkSaveMicrosoftApp(body: unknown): Checked<SaveMicrosoftApp> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["clientId", "tenantId", "audience"]);
  const [clientId, tenantId] = [guidOf(body.clientId), guidOf(body.tenantId)];
  if (clientId === null) errors.push("clientId must be the Application (client) ID of the app's Overview page");
  if (tenantId === null) errors.push("tenantId must be the Directory (tenant) ID of the app's Overview page");
  if (clientId !== null && clientId === tenantId) errors.push("clientId and tenantId are the same: the Overview page shows two different ids");
  if (!(MICROSOFT_AUDIENCES as readonly unknown[]).includes(body.audience)) errors.push(`audience must be one of ${MICROSOFT_AUDIENCES.join(", ")}`);
  return checked(errors, () => ({ clientId: clientId as string, tenantId: tenantId as string, audience: body.audience as MicrosoftAudience }));
}

// ---- a person's sign-in there ----------------------------------------------------------------------------------------------

export interface StartMicrosoftSignIn {
  // Who Microsoft suggests signing in as (null: whoever the person picks there).
  loginHint: string | null;
  // Sign in to this connection again: it must be the same person. Null: another account.
  connectionId: string | null;
  // Ask that channels may be read too, or that it may send the messages a person approved, for an account that is there
  // already: whoever adds one is asked for its chats alone. What an account may already is asked for again by itself.
  channels: boolean;
  sending: boolean;
}

export interface StartedMicrosoftSignIn {
  // Where the person's browser goes: once, before `expiresAt`.
  authorizationUrl: string;
  expiresAt: string;
}

// eslint-disable-next-line no-control-regex -- control characters are what is refused
const HINT = /^[^\s\u0000-\u001f\u007f@]{1,200}@[^\s\u0000-\u001f\u007f@]{1,119}$/;

export function checkStartMicrosoftSignIn(body: unknown): Checked<StartMicrosoftSignIn> {
  const b = body ?? {};
  if (!isRecord(b)) return NOT_OBJECT;
  const errors = unknownFields(b, ["loginHint", "connectionId", "channels", "sending"]);
  const hint = typeof b.loginHint === "string" ? b.loginHint.trim() : (b.loginHint ?? null);
  if (hint !== null && hint !== "" && (typeof hint !== "string" || !HINT.test(hint))) errors.push("loginHint must be the e-mail address the person signs in to Microsoft with");
  const connectionId = b.connectionId ?? null;
  if (connectionId !== null && !isWorkforceId(connectionId)) errors.push("connectionId must be a connection's id");
  for (const more of ["channels", "sending"] as const) {
    if (b[more] !== undefined && typeof b[more] !== "boolean") errors.push(`${more} must be true or false`);
    if (b[more] === true && connectionId === null) errors.push(`${more} is asked for with an account that is there already: name its connectionId`);
  }
  return checked(errors, () => ({ loginHint: hint === "" ? null : (hint as string | null), connectionId: connectionId as string | null, channels: b.channels === true, sending: b.sending === true }));
}

export type FinishMicrosoftSignIn = SignInAnswer;
export const checkFinishMicrosoftSignIn = checkSignInAnswer;
