// ORBIT TODAY'S CONNECTIONS AND SOURCES (Orbit Web 0.9.0, ADR 0067): who the person is at GitHub, at Azure DevOps and at
// Microsoft Teams, proved by signing in there themselves, and what of theirs Today watches. A connection is one identity:
// one at GitHub and one at Azure DevOps, and at Teams one for each account the person has. A source is one repository,
// project or channel chosen with it -- and the chats of a Teams account, which come with the account. Neither gives anybody
// else anything: watching a repository registers nothing and lets no employee, department or Factory order read it.
//
// Nothing here ever carries a token, a sign-in's directory or, to any browser but the one that is signing in, its code.
import type { LoginSnapshot } from "./dto.js";
import { IDENTITY_LIMITS } from "./identity.js";
import { TODAY_LIMITS, TODAY_SOURCE_KINDS, type TodayCliProvider, type TodayConnectionEnding, type TodayConnectionState, type TodayProvider, type TodaySourceKind, type TodaySourceState } from "./today.js";
import { isTenant, type Checked } from "./validate.js";
import { isWorkforceId } from "./workforce.js";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const NOT_OBJECT: Checked<never> = { ok: false, errors: ["the body must be a JSON object"] };
const unknownFields = (body: Record<string, unknown>, allowed: readonly string[]): string[] =>
  Object.keys(body).filter((k) => !allowed.includes(k)).map((k) => `${k} is not a field of this request`);
const checked = <T>(errors: string[], value: () => T): Checked<T> => (errors.length > 0 ? { ok: false, errors } : { ok: true, value: value() });
// eslint-disable-next-line no-control-regex -- control characters are what is refused
const CONTROL = /[\u0000-\u001f\u007f]/;

export const TODAY_SOURCE_LIMITS = {
  // Sources of an account that are not removed, and how many one request chooses.
  sources: 200,
  choose: 50,
  // The ended connections a page lists, newest first.
  endedListed: 10,
} as const;

// What went wrong, as a person is told it: a stable code, and one sentence with no provider output in it.
export interface TodayTrouble {
  code: string;
  message: string;
}

export interface TodayConnectionView {
  id: string;
  provider: TodayProvider;
  // 1 for the account's first identity at the provider, one more for each after it.
  generation: number;
  // What the provider calls them (never what two sign-ins are compared by).
  login: string;
  displayName: string | null;
  // Azure DevOps and Microsoft Teams: the Microsoft Entra tenant they signed in at.
  tenant: string | null;
  state: TodayConnectionState;
  // Whether the sign-in itself could change things there (null: the provider does not say); at Microsoft Teams, whether it
  // may send a message a person approved. Today only ever reads.
  canWrite: boolean | null;
  checkedAt: string | null;
  trouble: TodayTrouble | null;
  // The provider asked Orbit Web to wait until then.
  waitUntil: string | null;
  connectedAt: string;
  connectedBy: string;
  endedAt: string | null;
  endedReason: TodayConnectionEnding | null;
  version: number;
}

// A sign-in under way (or how the last one ended): its address and code only in the browser session that started it.
export interface TodaySignInView {
  provider: TodayCliProvider;
  mine: boolean;
  startedBy: string | null;
  // Whether it is to put another identity in the place of the connected one.
  replace: boolean;
  flow: LoginSnapshot;
}

export interface TodaySourceCounts {
  active: number;
  paused: number;
  unconfirmed: number;
  accessLost: number;
  // Of the active ones, how many could not be read the last time.
  failing: number;
}

export interface TodayProviderView {
  provider: TodayCliProvider;
  // The identity in use, or null: nobody of this account is connected there.
  connection: TodayConnectionView | null;
  sources: TodaySourceCounts;
  signIn: TodaySignInView | null;
}

// How Orbit Web hears that something was written to an account. Everything is read once a day in any case, and when a person
// asks for it: this says whether it is heard of as it happens too.
//   told         Microsoft says so
//   starting     Microsoft was asked to, or is about to be
//   failing      it does not at the moment, and why
//   unreachable  Microsoft cannot call this installation: it has no public https address, or its door for calls from
//                outside is closed
//   off          the person turned reading off, or paused what is read of the account
export const TODAY_HEARING_STATES = ["told", "starting", "failing", "unreachable", "off"] as const;
export type TodayHearingState = (typeof TODAY_HEARING_STATES)[number];

export interface TodayHearing {
  state: TodayHearingState;
  // When Microsoft last said that something was written (null: not yet).
  lastAt: string | null;
  trouble: TodayTrouble | null;
}

// One of the person's accounts at Microsoft Teams. All of them are theirs: what is sent to any of them comes to their Today.
export interface TodayTeamsAccount {
  connection: TodayConnectionView;
  sources: TodaySourceCounts;
  hearing: TodayHearing;
  // Whether channels may be read with it: more than its chats, and asked for only when the person wants them.
  channels: boolean;
  // Whether it signs them in to Orbit Web too ("Sign in with Microsoft").
  signsIn: boolean;
}

export interface TodayConnectionsView {
  providers: TodayProviderView[];
  // In the order they were added.
  teams: TodayTeamsAccount[];
  ended: TodayConnectionView[];
  asOf: string;
}

export interface StartTodaySignIn {
  // Azure DevOps: the Microsoft Entra tenant to sign in at (null: the person's own).
  tenant: string | null;
  // Another identity may take the connected one's place. False: only the connected person, signing in again.
  replace: boolean;
}

export function checkStartTodaySignIn(body: unknown, provider: TodayCliProvider): Checked<StartTodaySignIn> {
  const b = body ?? {};
  if (!isRecord(b)) return NOT_OBJECT;
  const errors = unknownFields(b, ["tenant", "replace"]);
  const tenant = typeof b.tenant === "string" ? b.tenant.trim() : (b.tenant ?? null);
  if (tenant !== null && tenant !== "" && provider !== "azure_devops") errors.push("tenant is only for Azure DevOps");
  if (tenant !== null && tenant !== "" && !isTenant(tenant)) errors.push("tenant must be a tenant id (GUID) or a domain name");
  if (b.replace !== undefined && typeof b.replace !== "boolean") errors.push("replace must be true or false");
  return checked(errors, () => ({ tenant: tenant === "" ? null : (tenant as string | null), replace: b.replace === true }));
}

// Whether a Teams account signs its person in to Orbit Web too. Letting it takes their Orbit password: whoever holds this
// browser for a moment cannot make another way in.
export type SetTodaySignsIn = { on: true; password: string } | { on: false };

export function checkSetTodaySignsIn(body: unknown): Checked<SetTodaySignsIn> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, body.on === true ? ["on", "password"] : ["on"]);
  if (typeof body.on !== "boolean") errors.push("on must be true or false");
  if (body.on === true && (typeof body.password !== "string" || body.password.length === 0 || body.password.length > IDENTITY_LIMITS.passwordMax)) errors.push("password must be your Orbit Web password");
  return checked(errors, () => (body.on === true ? { on: true, password: body.password as string } : { on: false }));
}

// One scope a connection's identity can read, as the provider lists it now.
export interface TodayScopeView {
  kind: TodaySourceKind;
  // github:repo:<id> · azure:project:<organization id>:<project id> · azure:repo:<organization id>:<repository id> ·
  // teams:channel:<tenant id>:<team id>:<channel id> · teams:chats:<tenant id>:<user id>.
  scopeKey: string;
  // GitHub: the owner. Azure DevOps: the organization. Microsoft Teams: the team (of the chats, the account they are of).
  organization: string;
  // Azure Repos: the project the repository is in.
  project: string | null;
  name: string;
  archived: boolean;
  // The source that watches it already.
  sourceId: string | null;
}

// What a provider keeps its scopes in, by the id it is asked with: an organization of Azure DevOps (its name), a team of
// Microsoft Teams (two of them may have one name).
export interface TodayScopeGroup {
  id: string;
  name: string;
}

export interface TodayScopePage {
  connectionId: string;
  // The identity's organizations or teams, listed when none is named; GitHub lists repositories at once.
  organizations: TodayScopeGroup[];
  // The one whose scopes these are.
  organization: string | null;
  scopes: TodayScopeView[];
  nextCursor: string | null;
}

// A scope a person chose: where it is, and the id it was listed with (null: typed by name; a channel is only ever chosen
// from the list). The server reads it again from the provider, with the person's own connection, and keeps only what it
// finds there.
export interface TodayScopeRef {
  kind: TodaySourceKind;
  organization: string;
  project: string | null;
  name: string;
  scopeKey: string | null;
}

export interface ChooseTodaySources {
  connectionId: string;
  scopes: TodayScopeRef[];
}

const isKind = (v: unknown): v is TodaySourceKind => typeof v === "string" && (TODAY_SOURCE_KINDS as readonly string[]).includes(v);
const isName = (v: unknown, max: number): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= max && !CONTROL.test(v);

// What a person chooses to watch by its id. The chats of an account are not among them: they come with it.
export const SCOPE_KEY = /^(?:github:repo:[1-9]\d{0,18}|azure:(?:project|repo):[0-9a-f-]{36}:[0-9a-f-]{36}|teams:channel:[0-9a-f-]{36}:[0-9a-f-]{36}:19:[0-9A-Za-z._=-]{1,100}@thread\.[a-z0-9]{1,10})$/;

const NOT_CHOSEN: Partial<Record<TodaySourceKind, string>> = { teams_chats: "is not chosen: the chats of a Teams account come with the account" };
const CHOSEN = TODAY_SOURCE_KINDS.filter((k) => NOT_CHOSEN[k] === undefined);

function scopeErrors(v: unknown, at: number): string[] {
  const where = `scopes[${at}]`;
  if (!isRecord(v)) return [`${where} must be an object`];
  const errors = unknownFields(v, ["kind", "organization", "project", "name", "scopeKey"]).map((e) => `${where}: ${e}`);
  if (!isKind(v.kind)) errors.push(`${where}.kind must be one of ${CHOSEN.join(", ")}`);
  else if (NOT_CHOSEN[v.kind] !== undefined) errors.push(`${where}.kind ${NOT_CHOSEN[v.kind]}`);
  if (!isName(v.organization, 120)) errors.push(`${where}.organization must be 1 to 120 characters`);
  if (!isName(v.name, 200)) errors.push(`${where}.name must be 1 to 200 characters`);
  if (v.kind === "azure_repository" ? !isName(v.project, 200) : v.project !== null && v.project !== undefined) errors.push(`${where}.project ${v.kind === "azure_repository" ? "must be 1 to 200 characters" : "is only for an Azure Repos repository"}`);
  if (v.scopeKey !== null && v.scopeKey !== undefined && (typeof v.scopeKey !== "string" || !SCOPE_KEY.test(v.scopeKey))) errors.push(`${where}.scopeKey is not one`);
  if (v.kind === "teams_channel" && (v.scopeKey === null || v.scopeKey === undefined)) errors.push(`${where}.scopeKey must be the channel's, as it was listed`);
  return errors;
}

export function checkChooseTodaySources(body: unknown): Checked<ChooseTodaySources> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["connectionId", "scopes"]);
  if (!isWorkforceId(body.connectionId)) errors.push("connectionId must be a connection's id");
  const max = TODAY_SOURCE_LIMITS.choose;
  if (!Array.isArray(body.scopes) || body.scopes.length === 0 || body.scopes.length > max) errors.push(`scopes must list 1 to ${max} scopes`);
  else errors.push(...body.scopes.flatMap(scopeErrors));
  return checked(errors, () => ({
    connectionId: body.connectionId as string,
    scopes: (body.scopes as Record<string, unknown>[]).map((s) => ({ kind: s.kind as TodaySourceKind, organization: (s.organization as string).trim(), project: typeof s.project === "string" ? s.project.trim() : null, name: (s.name as string).trim(), scopeKey: typeof s.scopeKey === "string" ? s.scopeKey : null })),
  }));
}

export interface TodaySourceView {
  id: string;
  connectionId: string;
  provider: TodayProvider;
  kind: TodaySourceKind;
  scopeKey: string;
  organization: string;
  project: string | null;
  name: string;
  // Its page at the provider.
  url: string;
  state: TodaySourceState;
  // How often it is read (null: as the account's preferences say). Of Microsoft Teams, once a day: what happens in between
  // it says itself.
  syncMinutes: number | null;
  nextSyncAt: string | null;
  // The last reading that read all it asked for, and whether the last one did.
  lastSuccessAt: string | null;
  lastFullAt: string | null;
  complete: boolean;
  failures: number;
  trouble: TodayTrouble | null;
  createdAt: string;
  createdBy: string;
  version: number;
}

// What choosing came to, scope by scope: those watched now (a scope already watched is one of them), and those that are
// not, each with why.
export interface ChosenTodaySources {
  sources: TodaySourceView[];
  refused: { scope: TodayScopeRef; code: string; message: string }[];
}

export interface ChangeTodaySource {
  syncMinutes: number | null;
}

export function checkChangeTodaySource(body: unknown): Checked<ChangeTodaySource> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["syncMinutes"]);
  const v = body.syncMinutes;
  const { syncMinutesMin: min, syncMinutesMax: max } = TODAY_LIMITS;
  if (v !== null && !(typeof v === "number" && Number.isInteger(v) && v >= min && v <= max)) errors.push(`syncMinutes must be null (the account's) or a whole number from ${min} to ${max}`);
  return checked(errors, () => ({ syncMinutes: v as number | null }));
}
