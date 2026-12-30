// WHAT ORBIT TODAY ASKS OF A PROVIDER, the same words for GitHub, Azure DevOps and Microsoft Teams (infrastructure/
// github.adapter.ts, azure.adapter.ts, teams.adapter.ts). Every question names the sign-in it is asked with, by the handle
// its own adapter finds it by: an adapter never falls back to another. An answer is typed facts or a ProviderError; nothing
// here writes to a provider.
import type { TodayCliProvider, TodayProvider, TodayScopeGroup, TodaySourceKind, TodayStream, TodayTrouble } from "@orbit-web/contracts";
import type { LoginFields } from "../../../common/login-flow.js";
import type { RequestMeter } from "../../../infra/providers/transport.js";
import type { Observation, Settled, Since } from "../domain/observation.js";

// One question's own bounds, and what counts its requests.
export interface AskOptions {
  signal?: AbortSignal;
  meter?: RequestMeter;
}

// `brief`: only a few things are read, each by its id. What was learnt of the sign-in and of the scope a short while ago
// will do -- where the provider is one that hands it out for a time at all, as Microsoft does.
export interface OpenOptions extends AskOptions {
  brief?: boolean;
}

// Who a sign-in is, as the provider says it.
export interface ProviderIdentity {
  // The provider's stable id of them (domain/scopes.ts): what two sign-ins are compared by.
  key: string;
  login: string;
  displayName: string | null;
  tenant: string | null;
  // Whether the sign-in could change things there (null: the provider does not say).
  canWrite: boolean | null;
}

// A repository, a project or a channel, as the provider has it now.
export interface ProviderScope {
  kind: TodaySourceKind;
  scopeKey: string;
  organization: string;
  project: string | null;
  name: string;
  archived: boolean;
  // The id this identity has inside the organization (Azure DevOps).
  member: string | null;
}

export interface ProviderScopePage {
  // What the scopes are listed by, and the one these are of (its id; both empty: they are listed as they are).
  organizations: TodayScopeGroup[];
  organization: string | null;
  scopes: ProviderScope[];
  nextCursor: string | null;
}

// A scope to look up: where it was, and its key when it is known (null: whatever has that name now).
export interface ScopeRef {
  kind: TodaySourceKind;
  organization: string;
  project: string | null;
  name: string;
  scopeKey: string | null;
}

export type FoundScope = { found: ProviderScope } | { found: null; why: TodayTrouble };

// ---- the work of one scope ---------------------------------------------------------------------------------------------

export interface StreamPage {
  // The objects of the page that are the person's now.
  found: Observation[];
  // The place of the page after it (null: this was the last).
  next: string | null;
  // What the whole list, unchanged, is recognised by (null: it is more than one page, or the provider names nothing).
  etag: string | null;
}

// An object to ask for by its id, and since when it is the person's by what is kept (null: nothing is known of that).
export interface KnownObject {
  objectKey: string;
  roundStartedAt: string | null;
}

// One scope, opened with one sign-in for one reading. Everything it answers is that person's own: an object is theirs by
// the provider's id of them in the answer, never by a name, and never because a list was asked for "theirs".
export interface ScopeReader {
  // As the provider has it now.
  readonly scope: ProviderScope;
  // One page of what is the person's there. Null: the whole list is the one `etag` names.
  page(stream: TodayStream, at: { cursor: string | null; etag: string | null }): Promise<StreamPage | null>;
  // When each last became the person's, by key: only those the provider names a time for.
  since(stream: TodayStream, found: readonly Observation[]): Promise<Map<string, Since>>;
  // Each object by its id, in the order given. A failure that is the sign-in's own, or of asking for them all at once, is
  // thrown.
  settle(stream: TodayStream, objects: readonly KnownObject[]): Promise<Settled[]>;
}

// The provider's own CLI signing a person in: what is run, and what it prints of it.
export interface SignInCommand {
  file: string;
  args: string[];
  env: Record<string, string>;
  read(output: string): LoginFields;
}

export interface TodayProviderPort {
  readonly provider: TodayProvider;
  // A sign-in a connection keeps (`profile`: its id), as every question below names it: the directory the provider's CLI
  // finds it in, or a handle of the adapter's own.
  at(orbitId: string, profile: string): string;
  // No connection keeps that sign-in any more: whatever is left of it here goes.
  forget(orbitId: string, profile: string): void;
  identify(profile: string, o?: OpenOptions): Promise<ProviderIdentity>;
  // What this identity can read: page by page at GitHub; by organization at Azure DevOps, by team at Microsoft Teams (none
  // named: the organizations, the teams).
  scopes(profile: string, at: { organization: string | null; cursor: string | null }, o?: AskOptions): Promise<ProviderScopePage>;
  // Each scope as it is now, in the order asked. One this identity cannot read is said with why; a failure that is the
  // sign-in's own (it ended, the provider asks to wait) is thrown.
  find(profile: string, refs: readonly ScopeRef[], o?: AskOptions): Promise<FoundScope[]>;
  // A scope that was found before, by its id. One this identity cannot read any more is thrown as the provider's refusal.
  open(profile: string, scope: Omit<ProviderScope, "archived">, who: ProviderIdentity, o?: OpenOptions): Promise<ScopeReader>;
}

// A provider whose own CLI signs its people in.
export interface TodayCliProviderPort extends TodayProviderPort {
  readonly provider: TodayCliProvider;
  // `tenant`: the Microsoft Entra tenant to sign in at (Azure DevOps; null: the person's own).
  signIn(profile: string, tenant: string | null): SignInCommand;
}

export type TodayProviderRegistry = ReadonlyMap<TodayProvider, TodayProviderPort>;

export const TODAY_PROVIDER_PORTS = Symbol("TodayProviderPorts");
