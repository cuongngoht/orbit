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
export const text = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
export const guid = (v: unknown): string | null => (isGuid(v) ? v.toLowerCase() : null);
export const id = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null);
export const instant = (v: unknown): string | null => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
export const sha = (v: unknown): string | null => (typeof v === "string" && /^[0-9a-f]{40,64}$/i.test(v) ? v.toLowerCase() : null);
const branch = (v: unknown): string | null => text(v)?.replace(/^refs\/heads\//, "") ?? null;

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

// Somebody named in an answer: the name is what is shown, the id (inside this organization) who it is.
export interface AzurePerson {
  id: string;
  name: string | null;
}

// A kind of work item as the project's process defines it: each state with the category the process gives it, whatever the
// state is called, and the fields it has (by reference name, with the name people see).
export interface AzureWorkItemType {
  name: string;
  states: Map<string, string>;
  fields: Map<string, string>;
}

export interface AzureWorkItem {
  id: number;
  revision: number;
  type: string;
  state: string;
  title: string;
  // The name of the project it is in now: a work item may be moved to another, and says no id of it.
  project: string;
  assignedTo: AzurePerson | null;
  createdBy: string | null;
  createdAt: string | null;
  // The dates asked for that it has, by field.
  dates: Map<string, string>;
}

export interface AzureReviewer {
  id: string;
  // 10 approved, 5 approved with suggestions, 0 no vote, -5 waiting for the author, -10 rejected.
  vote: number;
  declined: boolean;
  // A group's entry, and not one person's.
  group: boolean;
}

export interface AzurePullRequest {
  id: number;
  title: string;
  // active, completed or abandoned.
  status: string;
  draft: boolean;
  fromFork: boolean;
  author: string | null;
  repositoryId: string;
  // The commits are those of its last merge attempt (null: none was made yet).
  base: { ref: string; sha: string | null };
  head: { ref: string; sha: string | null };
  // What its last merge attempt made; completed: the commit that merged it.
  mergeCommit: string | null;
  reviewers: AzureReviewer[];
  createdAt: string;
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

const personOf = (v: unknown): AzurePerson | null => {
  const key = isRecord(v) ? guid(v.id) : null;
  return key === null ? null : { id: key, name: text((v as Json).displayName) };
};

const named = (v: unknown, key: string, value: string): Map<string, string> =>
  new Map((Array.isArray(v) ? v : []).flatMap((x) => (isRecord(x) && text(x[key]) !== null ? [[x[key] as string, text(x[value]) ?? ""] as [string, string]] : [])));

export function parseWorkItemType(v: unknown): AzureWorkItemType | null {
  const name = isRecord(v) ? text(v.name) : null;
  if (name === null || !Array.isArray((v as Json).states)) return null;
  const { states, fieldInstances, fields } = v as Json;
  return { name, states: named(states, "name", "category"), fields: named(fieldInstances ?? fields, "referenceName", "name") };
}

export function parseWorkItem(v: unknown): AzureWorkItem | null {
  if (!isRecord(v) || !isRecord(v.fields)) return null;
  const f = v.fields;
  const key = id(v.id);
  const revision = id(v.rev);
  const [type, state, title, project] = ["System.WorkItemType", "System.State", "System.Title", "System.TeamProject"].map((k) => text(f[k])) as (string | null)[];
  if (key === null || revision === null || !type || !state || !title || !project) return null;
  const assignedTo = personOf(f["System.AssignedTo"]);
  // Assigned, and to nobody this answer names: not read, rather than read as nobody's.
  if (assignedTo === null && f["System.AssignedTo"] !== undefined && f["System.AssignedTo"] !== null) return null;
  const dates = new Map(Object.entries(f).flatMap(([k, d]) => (k.startsWith("Microsoft.VSTS.Scheduling.") && instant(d) !== null ? [[k, instant(d) as string] as [string, string]] : [])));
  return { id: key, revision, type, state, title, project, assignedTo, createdBy: isRecord(f["System.CreatedBy"]) ? text(f["System.CreatedBy"].displayName) : null, createdAt: instant(f["System.CreatedDate"]), dates };
}

function parseReviewer(v: unknown): AzureReviewer | null {
  const key = isRecord(v) ? guid(v.id) : null;
  if (key === null || typeof (v as Json).vote !== "number") return null;
  const r = v as Json;
  return { id: key, vote: r.vote as number, declined: r.hasDeclined === true, group: r.isContainer === true };
}

export function parseAzurePullRequest(v: unknown): AzurePullRequest | null {
  if (!isRecord(v) || !Array.isArray(v.reviewers) || !isRecord(v.repository)) return null;
  const reviewers = v.reviewers.map(parseReviewer);
  const key = id(v.pullRequestId);
  const [title, status, target, source] = [text(v.title), text(v.status), branch(v.targetRefName), branch(v.sourceRefName)];
  const repositoryId = guid(v.repository.id);
  const createdAt = instant(v.creationDate);
  if (key === null || title === null || status === null || target === null || source === null || repositoryId === null || createdAt === null || reviewers.some((r) => r === null)) return null;
  const commit = (c: unknown): string | null => (isRecord(c) ? sha(c.commitId) : null);
  return {
    id: key,
    title,
    status,
    draft: v.isDraft === true,
    fromFork: isRecord(v.forkSource),
    author: isRecord(v.createdBy) ? text(v.createdBy.displayName) : null,
    repositoryId,
    base: { ref: target, sha: commit(v.lastMergeTargetCommit) },
    head: { ref: source, sha: commit(v.lastMergeSourceCommit) },
    mergeCommit: commit(v.lastMergeCommit),
    reviewers: reviewers as AzureReviewer[],
    createdAt,
  };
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

export type AzureCall = Pick<ProviderRequest, "signal" | "timeoutMs" | "meter">;

// A pull request to open, of a branch the repository has.
export interface NewAzurePullRequest {
  title: string;
  description: string;
  source: string;
  target: string;
  draft: boolean;
}

// One whose reviewers nothing is decided on: an answer that leaves them out is read as well.
const whoeverReviews = (v: unknown): AzurePullRequest | null => parseAzurePullRequest(isRecord(v) && v.reviewers === undefined ? { ...v, reviewers: [] } : v);

// What Azure DevOps says of a resource whose 7.1 is still in preview, having done nothing.
const IN_PREVIEW = /under preview/i;

// Text inside a query of work items.
const quoted = (s: string): string => `'${s.replace(/'/g, "''")}'`;

// The fields every work item has.
const WORK_ITEM_FIELDS = ["System.Id", "System.Rev", "System.Title", "System.State", "System.WorkItemType", "System.AssignedTo", "System.CreatedBy", "System.CreatedDate", "System.TeamProject"];

export const WORK_ITEMS_A_PAGE = 200;
export const PULL_REQUESTS_A_PAGE = 100;

const PROJECTS_A_PAGE = 200;
// A listing that still answers full pages after this many is not one a person chooses from.
const PROJECT_PAGES = 25;

@Injectable()
export class AzureDevOpsApi {
  // The resources Azure DevOps said are in preview at 7.1: asked so from then on.
  private readonly previews = new Set<string>();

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

  // One project, by its id or its name.
  async project(profile: string, organization: string, project: string, o: AzureCall = {}): Promise<AzureProject> {
    const a = await this.transport.send(profile, { target: organizationUrl(organization, `_apis/projects/${encodeURIComponent(project)}`), ...o });
    const found = parseProject(a.body);
    if (found === null) throw unreadable(`the project ${project}`);
    return found;
  }

  // One repository, by its id: whatever it is called, and whichever project it is in.
  async repository(profile: string, organization: string, repositoryId: string, o: AzureCall = {}): Promise<AzureRepository> {
    const a = await this.transport.send(profile, { target: organizationUrl(organization, `_apis/git/repositories/${encodeURIComponent(repositoryId)}`), ...o });
    const found = parseRepository(a.body);
    if (found === null) throw unreadable(`the repository ${repositoryId}`);
    return found;
  }

  // ---- work items ------------------------------------------------------------------------------------------------------

  // The kinds of work item the project's process has.
  async workItemTypes(profile: string, organization: string, projectId: string, o: AzureCall = {}): Promise<AzureWorkItemType[]> {
    const a = await this.versioned(profile, "workitemtypes", organization, `${projectId}/_apis/wit/workitemtypes`, {}, o);
    return valuesOf(a, "the project's work item types", parseWorkItemType);
  }

  // The project's work items assigned to the person who asks, in one of `states`, by id from `after` on.
  async workItemIds(profile: string, organization: string, projectId: string, states: readonly string[], after: number, o: AzureCall = {}): Promise<number[]> {
    const query = `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.AssignedTo] = @Me AND [System.State] IN (${states.map(quoted).join(", ")}) AND [System.Id] > ${after} ORDER BY [System.Id]`;
    const a = await this.versioned(profile, "wiql", organization, `${projectId}/_apis/wit/wiql`, { $top: String(WORK_ITEMS_A_PAGE) }, { ...o, method: "POST", body: { query } });
    const list = isRecord(a.body) ? a.body.workItems : null;
    const ids = Array.isArray(list) ? list.map((v) => (isRecord(v) ? id(v.id) : null)) : [null];
    if (ids.some((v) => v === null)) throw unreadable("the project's work items");
    return ids as number[];
  }

  // Those of these work items the person can see (at most WORK_ITEMS_A_PAGE asked at once), whichever project each is in.
  // `dates`: fields the organization has.
  async workItems(profile: string, organization: string, ids: readonly number[], dates: readonly string[], o: AzureCall = {}): Promise<AzureWorkItem[]> {
    if (ids.length === 0) return [];
    const a = await this.versioned(profile, "workitemsbatch", organization, "_apis/wit/workitemsbatch", {}, { ...o, method: "POST", body: { ids, fields: [...WORK_ITEM_FIELDS, ...dates], errorPolicy: "omit" } });
    const list = isRecord(a.body) ? a.body.value : null;
    if (!Array.isArray(list)) throw unreadable("work items");
    // One it leaves out is an entry of null, or none at all.
    const items = list.filter((v) => v !== null).map(parseWorkItem);
    if (items.some((v) => v === null)) throw unreadable("work items");
    return items as AzureWorkItem[];
  }

  // ---- pull requests ---------------------------------------------------------------------------------------------------

  // The repository's active pull requests that name `reviewer`, the newest first.
  async pullRequestsOf(profile: string, organization: string, r: AzureRepository, reviewer: string, skip: number, o: AzureCall = {}): Promise<AzurePullRequest[]> {
    const query = { "searchCriteria.status": "active", "searchCriteria.reviewerId": reviewer, $top: String(PULL_REQUESTS_A_PAGE), $skip: String(skip) };
    const a = await this.transport.send(profile, { target: organizationUrl(organization, `${r.project.id}/_apis/git/repositories/${r.id}/pullrequests`, query), ...o });
    return valuesOf(a, `the pull requests of ${r.name}`, parseAzurePullRequest);
  }

  async pullRequest(profile: string, organization: string, r: AzureRepository, pullRequestId: number, o: AzureCall = {}): Promise<AzurePullRequest> {
    const a = await this.transport.send(profile, { target: organizationUrl(organization, `${r.project.id}/_apis/git/repositories/${r.id}/pullrequests/${pullRequestId}`), ...o });
    const found = parseAzurePullRequest(a.body);
    if (found === null) throw unreadable(`the pull request ${pullRequestId} of ${r.name}`);
    return found;
  }

  // The newest hundred pull requests of one branch of the repository's own, whatever became of them.
  async pullRequestsFrom(profile: string, organization: string, r: AzureRepository, source: string, o: AzureCall = {}): Promise<AzurePullRequest[]> {
    const query = { "searchCriteria.status": "all", "searchCriteria.sourceRefName": `refs/heads/${source}`, $top: String(PULL_REQUESTS_A_PAGE) };
    const a = await this.transport.send(profile, { target: organizationUrl(organization, `${r.project.id}/_apis/git/repositories/${r.id}/pullrequests`, query), ...o });
    return valuesOf(a, `the pull requests of ${r.name} from ${source}`, whoeverReviews).filter((p) => p.head.ref === source && !p.fromFork && p.repositoryId === r.id);
  }

  // Opens one. (An answer that cannot be read says nothing of whether it was opened.)
  async openPullRequest(profile: string, organization: string, r: AzureRepository, p: NewAzurePullRequest, o: AzureCall = {}): Promise<AzurePullRequest> {
    const body = { sourceRefName: `refs/heads/${p.source}`, targetRefName: `refs/heads/${p.target}`, title: p.title, description: p.description, isDraft: p.draft };
    const a = await this.transport.send(profile, { method: "POST", target: organizationUrl(organization, `${r.project.id}/_apis/git/repositories/${r.id}/pullrequests`), body, ...o });
    const opened = whoeverReviews(a.body);
    if (opened === null) throw new ProviderError("azure_devops", `Azure DevOps's answer about the pull request of ${p.source} could not be read`, { problem: "invalid_answer", mayHaveHappened: true });
    return opened;
  }

  // A read of a resource that may still be in preview at 7.1: Azure DevOps says so of one that is, having done nothing, and
  // takes the same request with the flag.
  async versioned(profile: string, resource: string, organization: string, path: string, query: Record<string, string>, o: Omit<ProviderRequest, "target">): Promise<ProviderAnswer> {
    const ask = (version: string): Promise<ProviderAnswer> => this.transport.send(profile, { target: organizationUrl(organization, path, { ...query, "api-version": version }), ...o });
    if (this.previews.has(resource)) return ask("7.1-preview");
    try {
      return await ask("7.1");
    } catch (err) {
      if (!(err instanceof ProviderError) || err.problem !== "refused" || !IN_PREVIEW.test(err.message)) throw err;
      this.previews.add(resource);
      return ask("7.1-preview");
    }
  }
}
