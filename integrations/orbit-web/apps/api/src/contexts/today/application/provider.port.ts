// WHAT ORBIT TODAY ASKS OF A PROVIDER, the same words for GitHub and for Azure DevOps (infrastructure/github.adapter.ts,
// azure.adapter.ts). Every question names the directory of the sign-in it is asked with: an adapter keeps none, and
// never falls back to another. An answer is typed facts or a ProviderError; nothing here writes to a provider.
import type { TodayProvider, TodaySourceKind, TodayTrouble } from "@orbit-web/contracts";
import type { LoginFields } from "../../../common/login-flow.js";

// One question's own bounds.
export interface AskOptions {
  signal?: AbortSignal;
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

// A repository or a project, as the provider has it now.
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
  organizations: string[];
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

// The provider's own CLI signing a person in: what is run, and what it prints of it.
export interface SignInCommand {
  file: string;
  args: string[];
  env: Record<string, string>;
  read(output: string): LoginFields;
}

export interface TodayProviderPort {
  readonly provider: TodayProvider;
  // `tenant`: the Microsoft Entra tenant to sign in at (Azure DevOps; null: the person's own).
  signIn(profile: string, tenant: string | null): SignInCommand;
  identify(profile: string, o?: AskOptions): Promise<ProviderIdentity>;
  // What this identity can read: by organization at Azure DevOps (none named: the organizations), page by page at GitHub.
  scopes(profile: string, at: { organization: string | null; cursor: string | null }, o?: AskOptions): Promise<ProviderScopePage>;
  // Each scope as it is now, in the order asked. One this identity cannot read is said with why; a failure that is the
  // sign-in's own (it ended, the provider asks to wait) is thrown.
  find(profile: string, refs: readonly ScopeRef[], o?: AskOptions): Promise<FoundScope[]>;
}

export type TodayProviderRegistry = ReadonlyMap<TodayProvider, TodayProviderPort>;

export const TODAY_PROVIDER_PORTS = Symbol("TodayProviderPorts");
