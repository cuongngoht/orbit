// ORBIT TODAY AT AZURE DEVOPS: the person the sign-in is, the organizations they are in, and the projects and repositories
// of each -- always with their own sign-in's directory.
//
// An organization may refuse a sign-in that is good everywhere else (it belongs to another Microsoft Entra tenant), and
// answers then as it answers nobody. Whether the sign-in itself ended is asked of the person's own profile, never
// concluded from one organization.
import { Inject, Injectable } from "@nestjs/common";
import { isAzureOrganization, type TodayTrouble } from "@orbit-web/contracts";
import type { AppConfig } from "../../../config/config.js";
import { APP_CONFIG } from "../../../core/tokens.js";
import { azureEnv } from "../../../infra/process/env.js";
import { AzureDevOpsApi, type AzureMembership, type AzureProject, type AzureRepository } from "../../../infra/providers/azure-devops.api.js";
import { ProviderProfiles } from "../../../infra/providers/profiles.js";
import { ProviderError } from "../../../infra/providers/transport.js";
import { readAzLogin } from "../../../modules/azure-auth/azure-auth.service.js";
import type { AskOptions, FoundScope, ProviderIdentity, ProviderScope, ProviderScopePage, ScopeReader, ScopeRef, SignInCommand, TodayCliProviderPort } from "../application/provider.port.js";
import { inParallel, refusalOf } from "../application/provider-refusals.js";
import { azureIdentity, azureProjectScope, azureRepositoryScope, organizationIdOf, scopeIdOf } from "../domain/scopes.js";
import { AzureProjectReader, AzureRepositoryReader } from "./azure.reader.js";

const PARALLEL = 4;

const projectScope = (organization: string, m: AzureMembership, p: AzureProject): ProviderScope => ({ kind: "azure_project", scopeKey: azureProjectScope(m.organizationId, p.id), organization, project: null, name: p.name, archived: false, member: m.member });
const repositoryScope = (organization: string, m: AzureMembership, r: AzureRepository): ProviderScope => ({ kind: "azure_repository", scopeKey: azureRepositoryScope(m.organizationId, r.id), organization, project: r.project.name, name: r.name, archived: r.disabled, member: m.member });

const sameName = (a: string, b: string): boolean => a.localeCompare(b, "en", { sensitivity: "accent" }) === 0;

const matches = (ref: ScopeRef, s: ProviderScope): boolean =>
  ref.kind === s.kind && (ref.scopeKey !== null ? ref.scopeKey === s.scopeKey : sameName(ref.name, s.name) && (ref.kind !== "azure_repository" || sameName(ref.project ?? "", s.project ?? "")));

const GONE: TodayTrouble = { code: "not_found", message: "Azure DevOps has nothing there that this sign-in can see." };

@Injectable()
export class AzureTodayAdapter implements TodayCliProviderPort {
  readonly provider = "azure_devops" as const;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(AzureDevOpsApi) private readonly api: AzureDevOpsApi,
    @Inject(ProviderProfiles) private readonly profiles: ProviderProfiles,
  ) {}

  at(orbitId: string, profile: string): string {
    return this.profiles.dirOf(orbitId, profile);
  }

  forget(orbitId: string, profile: string): void {
    this.profiles.remove(orbitId, profile);
  }

  signIn(profile: string, tenant: string | null): SignInCommand {
    return { file: this.config.binaries.az, args: ["login", "--use-device-code", "--allow-no-subscriptions", "--output", "none", ...(tenant === null ? [] : ["--tenant", tenant])], env: azureEnv(this.config, profile), read: readAzLogin };
  }

  async identify(profile: string, o: AskOptions = {}): Promise<ProviderIdentity> {
    const account = await this.api.account(profile, o.signal);
    const me = await this.api.me(profile, o);
    return { key: azureIdentity(account.tenant, me.id), login: account.user, displayName: me.displayName, tenant: account.tenant, canWrite: null };
  }

  async scopes(profile: string, at: { organization: string | null; cursor: string | null }, o: AskOptions = {}): Promise<ProviderScopePage> {
    if (at.organization === null) {
      const me = await this.api.me(profile, o);
      const names = await this.api.organizations(profile, me.id, o);
      return { organizations: names.map((name) => ({ id: name, name })), organization: null, scopes: [], nextCursor: null };
    }
    const scopes = await this.of(profile, at.organization, ["azure_project", "azure_repository"], o);
    return { organizations: [], organization: at.organization, scopes, nextCursor: null };
  }

  // Asked by organization: one listing of its projects and one of its repositories answer for every scope in it.
  async find(profile: string, refs: readonly ScopeRef[], o: AskOptions = {}): Promise<FoundScope[]> {
    const organizations = [...new Set(refs.map((r) => r.organization.toLowerCase()))];
    const read = await inParallel(organizations, PARALLEL, (name) => this.known(profile, refs.filter((r) => r.organization.toLowerCase() === name), o));
    const byName = new Map(organizations.map((name, i) => [name, read[i] as ProviderScope[] | TodayTrouble]));
    return refs.map((ref) => {
      const known = byName.get(ref.organization.toLowerCase()) as ProviderScope[] | TodayTrouble;
      if (!Array.isArray(known)) return { found: null, why: known };
      const found = known.find((s) => matches(ref, s));
      return found === undefined ? { found: null, why: GONE } : { found };
    });
  }

  // The project or the repository by its own id, whatever it is called now. The person's id inside the organization is the
  // one found when the scope was chosen; it is asked for when none was kept.
  async open(profile: string, scope: Omit<ProviderScope, "archived">, _: ProviderIdentity, o: AskOptions = {}): Promise<ScopeReader> {
    const { organization, scopeKey } = scope;
    const inOrganization = <T>(ask: () => Promise<T>): Promise<T> => this.inOrganization(profile, organization, o, ask);
    const member = scope.member ?? (await inOrganization(() => this.api.membership(profile, organization, o))).member;
    const m: AzureMembership = { organizationId: organizationIdOf(scopeKey), member };
    const at = { api: this.api, profile, member: m.member, ask: o, inOrganization };
    if (scope.kind === "azure_project") {
      const project = await inOrganization(() => this.api.project(profile, organization, scopeIdOf(scopeKey), o));
      return new AzureProjectReader({ ...at, scope: projectScope(organization, m, project) });
    }
    const repository = await inOrganization(() => this.api.repository(profile, organization, scopeIdOf(scopeKey), o));
    return new AzureRepositoryReader({ ...at, scope: repositoryScope(organization, m, repository) }, repository);
  }

  // What one organization has of the kinds asked for; or why it says nothing.
  private async known(profile: string, refs: readonly ScopeRef[], o: AskOptions): Promise<ProviderScope[] | TodayTrouble> {
    const organization = (refs[0] as ScopeRef).organization;
    if (!isAzureOrganization(organization)) return { code: "not_a_name", message: `${organization} is not an Azure DevOps organization's name.` };
    try {
      return await this.of(profile, organization, [...new Set(refs.map((r) => r.kind))], o);
    } catch (err) {
      return refusalOf(err);
    }
  }

  private of(profile: string, organization: string, kinds: readonly ScopeRef["kind"][], o: AskOptions): Promise<ProviderScope[]> {
    return this.inOrganization(profile, organization, o, async () => {
      const m = await this.api.membership(profile, organization, o);
      const projects = kinds.includes("azure_project") ? (await this.api.projects(profile, organization, o)).map((p) => projectScope(organization, m, p)) : [];
      const repositories = kinds.includes("azure_repository") ? (await this.api.repositories(profile, organization, o)).map((r) => repositoryScope(organization, m, r)) : [];
      return [...projects, ...repositories];
    });
  }

  // A question to one organization. Refused as somebody unknown there, the person's own profile says whether the sign-in
  // ended (thrown as that) or only this organization does not take it.
  private async inOrganization<T>(profile: string, organization: string, o: AskOptions, ask: () => Promise<T>): Promise<T> {
    try {
      return await ask();
    } catch (err) {
      if (!(err instanceof ProviderError) || err.problem !== "unauthorized") throw err;
      await this.api.me(profile, o);
      throw new ProviderError("azure_devops", `${organization} does not accept this sign-in: it may belong to another Microsoft Entra tenant`, { problem: "forbidden", status: err.status, hint: "organization_tenant" });
    }
  }
}
