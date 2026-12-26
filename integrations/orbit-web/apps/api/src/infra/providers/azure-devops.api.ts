// AZURE DEVOPS'S REST API, TYPED (api-version 7.1): each method is one request (az.transport.ts) with the sign-in of the
// profile it is given, and returns only the fields Orbit Web uses, each checked. An answer that does not hold what Azure
// DevOps documents is refused (`invalid_answer`), never half read.
//
// WHO SOMEBODY IS differs by place. The sign-in is one tenant's; the profile behind it has one id everywhere
// (profiles/me); and inside each organization the same person has another id, the one its work items, reviewers and
// policies carry (connectionData). Names and addresses are only ever shown.
import { Inject, Injectable } from "@nestjs/common";
import { isAzureOrganization, isGuid } from "@orbit-web/contracts";
import { AzTransport } from "./az.transport.js";
import { ProviderError, type ProviderAnswer, type ProviderRequest } from "./transport.js";

type Json = Record<string, unknown>;

export const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const guid = (v: unknown): string | null => (isGuid(v) ? v.toLowerCase() : null);

export const unreadable = (what: string): ProviderError => new ProviderError("azure_devops", `Azure DevOps's answer about ${what} could not be read`, { problem: "invalid_answer" });

const VERSION = "api-version=7.1";
const PROFILES = "https://app.vssps.visualstudio.com";

// What Azure DevOps answers for somebody it does not know, where an organization has public projects.
const ANONYMOUS = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";

export interface AzureProfile {
  id: string;
  displayName: string | null;
}

// An organization as the signed-in person is in it.
export interface AzureMembership {
  organizationId: string;
  // The person's id inside it.
  member: string;
}

export interface AzureProject {
  id: string;
  name: string;
}

export interface AzureRepository {
  id: string;
  name: string;
  project: AzureProject;
  disabled: boolean;
  defaultBranch: string | null;
}

export function parseAzureProfile(body: unknown): AzureProfile | null {
  const key = isRecord(body) ? guid(body.id) : null;
  return key === null ? null : { id: key, displayName: text((body as Json).displayName) };
}

export function parseMembership(body: unknown): AzureMembership | null {
  if (!isRecord(body) || !isRecord(body.authenticatedUser)) return null;
  const organizationId = guid(body.instanceId);
  const member = guid(body.authenticatedUser.id);
  return organizationId === null || member === null ? null : { organizationId, member };
}

export function parseProject(v: unknown): AzureProject | null {
  if (!isRecord(v)) return null;
  const key = guid(v.id);
  const name = text(v.name);
  return key === null || name === null ? null : { id: key, name };
}

export function parseRepository(v: unknown): AzureRepository | null {
  if (!isRecord(v)) return null;
  const key = guid(v.id);
  const name = text(v.name);
  const project = parseProject(v.project);
  if (key === null || name === null || project === null) return null;
  return { id: key, name, project, disabled: v.isDisabled === true, defaultBranch: text(v.defaultBranch)?.replace(/^refs\/heads\//, "") ?? null };
}

// {"count": n, "value": [...]}, every entry what it says it is.
export function valuesOf<T>(answer: ProviderAnswer, what: string, parse: (v: unknown) => T | null): T[] {
  const list = isRecord(answer.body) ? answer.body.value : null;
  if (!Array.isArray(list)) throw unreadable(what);
  const values = list.map(parse);
  if (values.some((v) => v === null)) throw unreadable(what);
  return values as T[];
}

// https://dev.azure.com/<organization>/..., of a name Azure DevOps could have given.
export function organizationUrl(organization: string, path: string, query: Record<string, string> = {}): string {
  if (!isAzureOrganization(organization)) throw new ProviderError("azure_devops", `${organization} is not an Azure DevOps organization's name`, { problem: "refused" });
  const q = Object.entries(query).map(([k, v]) => `${k}=${encodeURIComponent(v)}`);
  return `https://dev.azure.com/${encodeURIComponent(organization)}/${path}?${[...q, ...(query["api-version"] === undefined ? [VERSION] : [])].join("&")}`;
}

export type AzureCall = Pick<ProviderRequest, "signal" | "timeoutMs">;

const PROJECTS_A_PAGE = 200;
// A listing that still answers full pages after this many is not one a person chooses from.
const PROJECT_PAGES = 25;

@Injectable()
export class AzureDevOpsApi {
  constructor(@Inject(AzTransport) readonly transport: AzTransport) {}

  // Whose sign-in it is: the tenant and the name, from the CLI's own profile.
  account(profile: string, signal?: AbortSignal): Promise<{ tenant: string; user: string }> {
    return this.transport.account(profile, signal);
  }

  async me(profile: string, o: AzureCall = {}): Promise<AzureProfile> {
    const a = await this.transport.send(profile, { target: `${PROFILES}/_apis/profile/profiles/me?${VERSION}`, ...o });
    const found = parseAzureProfile(a.body);
    if (found === null) throw unreadable("the signed-in person");
    return found;
  }

  // The names of the organizations the person is a member of.
  async organizations(profile: string, profileId: string, o: AzureCall = {}): Promise<string[]> {
    const a = await this.transport.send(profile, { target: `${PROFILES}/_apis/accounts?memberId=${encodeURIComponent(profileId)}&${VERSION}`, ...o });
    const names = valuesOf(a, "your organizations", (v) => (isRecord(v) && isAzureOrganization(v.accountName) ? v.accountName : null));
    return [...new Set(names)].sort((x, y) => x.localeCompare(y));
  }

  // The organization's own id, and who the person is inside it.
  async membership(profile: string, organization: string, o: AzureCall = {}): Promise<AzureMembership> {
    const a = await this.transport.send(profile, { target: organizationUrl(organization, "_apis/connectionData", { connectOptions: "none", "api-version": "7.1-preview.1" }), ...o });
    const found = parseMembership(a.body);
    if (found === null) throw unreadable(`the organization ${organization}`);
    if (found.member === ANONYMOUS) throw new ProviderError("azure_devops", `${organization} does not know this sign-in`, { problem: "forbidden" });
    return found;
  }

  // Every project of the organization the person can see.
  async projects(profile: string, organization: string, o: AzureCall = {}): Promise<AzureProject[]> {
    const all: AzureProject[] = [];
    for (let page = 0; page < PROJECT_PAGES; page += 1) {
      const a = await this.transport.send(profile, { target: organizationUrl(organization, "_apis/projects", { stateFilter: "wellFormed", $top: String(PROJECTS_A_PAGE), $skip: String(page * PROJECTS_A_PAGE) }), ...o });
      const values = valuesOf(a, `the projects of ${organization}`, parseProject);
      all.push(...values);
      if (values.length < PROJECTS_A_PAGE) break;
    }
    return all;
  }

  // Every repository of the organization the person can see, in all its projects.
  async repositories(profile: string, organization: string, o: AzureCall = {}): Promise<AzureRepository[]> {
    const a = await this.transport.send(profile, { target: organizationUrl(organization, "_apis/git/repositories"), ...o });
    return valuesOf(a, `the repositories of ${organization}`, parseRepository);
  }
}
