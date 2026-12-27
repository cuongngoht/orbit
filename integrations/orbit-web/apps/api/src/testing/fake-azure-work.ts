// WHAT GOES ON IN THE FAKE AZURE DEVOPS'S PROJECTS: work items, as each project's own process defines their kinds and
// states, and pull requests with their reviewers -- people by the id they have inside the organization, and groups. A test
// changes them as people do; they are answered as Azure DevOps answers at 7.1:
//   - a query (WIQL) returns ids and nothing else, and the items themselves are read in batches by id;
//   - a work item says the name of the project it is in now, and nobody sees one of a project they may not read;
//   - a reviewer's entry carries the vote, and stays when it is given;
//   - a pull request is opened of a branch that is there, onto one that is there, and one alone is active of each such two;
//   - Azure Repos makes a merge of the two to try it, and names that; once completed, the commit that completed it.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { AzureContext, AzureOrganization, AzurePerson, AzureRepo, AzureRoute, AzureTeamProject, FakeAzureDevOps } from "./fake-azure-devops.js";
import type { Asked, Told } from "./fake-provider.js";

// A kind of work item in a process: its states, each with the category the process gives it, and its own fields by the name
// people see.
export interface AzureKind {
  name: string;
  states: Record<string, "Proposed" | "InProgress" | "Resolved" | "Completed" | "Removed">;
  fields: Record<string, string>;
}

export interface AzureWorkItem {
  id: number;
  rev: number;
  organization: AzureOrganization;
  project: AzureTeamProject;
  type: string;
  state: string;
  title: string;
  by: AzurePerson;
  assignedTo: AzurePerson | null;
  // Its dates, by the field's reference name.
  dates: Record<string, string>;
  createdAt: string;
  deleted: boolean;
}

export interface AzureReviewer {
  // Null: a group.
  person: AzurePerson | null;
  id: string;
  vote: number;
  declined: boolean;
}

export interface AzurePull {
  id: number;
  organization: AzureOrganization;
  project: AzureTeamProject;
  repository: AzureRepo;
  title: string;
  description: string;
  status: "active" | "completed" | "abandoned";
  draft: boolean;
  fork: boolean;
  by: AzurePerson;
  base: { ref: string; sha: string };
  head: { ref: string; sha: string };
  // The commit that completed it (null: it is not completed, or nobody said which).
  mergedAs: string | null;
  reviewers: AzureReviewer[];
  createdAt: string;
}

export const DUE_DATE = "Microsoft.VSTS.Scheduling.DueDate";
export const TARGET_DATE = "Microsoft.VSTS.Scheduling.TargetDate";

const WITH_RESOLVED: AzureKind["states"] = { New: "Proposed", Active: "InProgress", Resolved: "Resolved", Closed: "Completed", Removed: "Removed" };
// The kinds a project has until a test gives it others.
const AGILE: AzureKind[] = [
  { name: "User Story", states: WITH_RESOLVED, fields: { [TARGET_DATE]: "Target Date" } },
  { name: "Task", states: { New: "Proposed", Active: "InProgress", Closed: "Completed", Removed: "Removed" }, fields: { [DUE_DATE]: "Due Date" } },
  { name: "Bug", states: WITH_RESOLVED, fields: {} },
];

// The one query Orbit Web asks. Anything else is refused, so that a changed query is noticed here.
const QUERY = /^SELECT \[System\.Id\] FROM WorkItems WHERE \[System\.TeamProject\] = @project AND \[System\.AssignedTo\] = @Me AND \[System\.State\] IN \(((?:'(?:[^']|'')*'(?:, )?)+)\) AND \[System\.Id\] > (\d+) ORDER BY \[System\.Id\]$/;
const SYSTEM_FIELDS = ["System.Id", "System.Rev", "System.Title", "System.State", "System.WorkItemType", "System.AssignedTo", "System.CreatedBy", "System.CreatedDate", "System.TeamProject"];

const commit = (): string => randomBytes(20).toString("hex");
const refusal = (status: number, message: string): Told => ({ status, body: { $id: "1", innerException: null, message, typeName: "Microsoft.VisualStudio.Services.Common.VssServiceException, Microsoft.VisualStudio.Services.Common", typeKey: "VssServiceException", errorCode: 0, eventId: 3000 } });

export class AzureWork {
  private readonly items: AzureWorkItem[] = [];
  private readonly pulls: AzurePull[] = [];
  private readonly kinds = new Map<AzureTeamProject, AzureKind[]>();
  // The resources this Azure DevOps has only in preview at 7.1 ("wiql", "workitemtypes", "workitemsbatch"; "definitions",
  // "builds", "timeline").
  readonly previews = new Set<string>();

  constructor(private readonly at: FakeAzureDevOps) {}

  readonly routes: [string, RegExp, AzureRoute][] = [
    ["GET", /^([^/]+)\/_apis\/wit\/(workitemtypes)$/, (a, m, c) => this.released(a, m[2], () => this.inProject(m, c, (p) => this.at.values(this.kindsOf(p).map(kindBody))))],
    ["POST", /^([^/]+)\/_apis\/wit\/(wiql)$/, (a, m, c) => this.released(a, m[2], () => this.inProject(m, c, (p) => this.queried(a, c, p)))],
    ["POST", /^()_apis\/wit\/(workitemsbatch)$/, (a, m, c) => this.released(a, m[2], () => this.batch(a, c))],
    ["GET", /^([^/]+)\/_apis\/git\/repositories\/([^/]+)\/pullrequests$/, (a, m, c) => this.inRepository(m, c, (r) => this.requested(a, r))],
    ["POST", /^([^/]+)\/_apis\/git\/repositories\/([^/]+)\/pullrequests$/, (a, m, c) => this.inProject(m, c, (p) => this.inRepository(m, c, (r) => this.opened(a, c, p, r)))],
    ["GET", /^([^/]+)\/_apis\/git\/repositories\/([^/]+)\/pullrequests\/(\d+)$/, (_a, m, c) =>
      this.inRepository(m, c, (r) => {
        const p = this.pulls.find((x) => x.repository === r && x.id === Number(m[3]));
        return p === undefined ? refusal(404, "TF401180: The requested pull request was not found.") : { status: 200, body: this.pullBody(p) };
      })],
  ];

  // Its questions are asked with POST.
  static reads(a: Asked): boolean {
    return /\/_apis\/wit\/(wiql|workitemsbatch)$/.test(a.url.pathname);
  }

  // ---- what people do ------------------------------------------------------------------------------------------------

  // The kinds of work item a project's process has, in the place of the usual ones.
  process(project: AzureTeamProject, kinds: AzureKind[]): void {
    this.kinds.set(project, kinds);
  }

  item(organization: AzureOrganization, project: AzureTeamProject, title: string, o: Partial<Pick<AzureWorkItem, "type" | "state" | "by" | "assignedTo" | "dates">> = {}): AzureWorkItem {
    const type = o.type ?? (this.kindsOf(project).some((k) => k.name === "Task") ? "Task" : (this.kindsOf(project)[0] as AzureKind).name);
    const [first] = Object.keys((this.kindsOf(project).find((k) => k.name === type) as AzureKind).states);
    const w: AzureWorkItem = { id: this.idIn(this.items, organization), rev: 1, organization, project, type, state: o.state ?? (first as string), title, by: o.by ?? this.somebody(organization), assignedTo: o.assignedTo ?? null, dates: o.dates ?? {}, createdAt: this.at.now().toISOString(), deleted: false };
    this.items.push(w);
    return w;
  }

  // Each change is a revision.
  change(w: AzureWorkItem, o: Partial<Pick<AzureWorkItem, "state" | "title" | "assignedTo" | "dates" | "project" | "type">>): void {
    Object.assign(w, o);
    w.rev += 1;
  }

  // To the project's recycle bin: nobody reads it any more.
  remove(w: AzureWorkItem): void {
    w.deleted = true;
  }

  pullRequest(organization: AzureOrganization, project: AzureTeamProject, repository: string, title: string, o: { by?: AzurePerson; reviewers?: AzurePerson[]; groups?: number; draft?: boolean; fork?: boolean; base?: string } = {}): AzurePull {
    const r = project.repositories.find((x) => x.name === repository) as AzureRepo;
    const people = (o.reviewers ?? []).map((p): AzureReviewer => ({ person: p, id: organization.members.get(p.id) as string, vote: 0, declined: false }));
    const groups = Array.from({ length: o.groups ?? 0 }, (): AzureReviewer => ({ person: null, id: randomUUID(), vote: 0, declined: false }));
    const id = this.idIn(this.pulls, organization);
    const p: AzurePull = { id, organization, project, repository: r, title, description: "", status: "active", draft: o.draft ?? false, fork: o.fork ?? false, by: o.by ?? this.somebody(organization), base: { ref: o.base ?? r.defaultBranch, sha: commit() }, head: { ref: `change/${id}`, sha: commit() }, mergedAs: null, reviewers: [...people, ...groups], createdAt: this.at.now().toISOString() };
    this.pulls.push(p);
    return p;
  }

  // 10 approved, 5 approved with suggestions, 0 none (taken back), -5 waiting for the author, -10 rejected.
  vote(p: AzurePull, person: AzurePerson, vote: number): void {
    this.reviewer(p, person).vote = vote;
  }

  decline(p: AzurePull, person: AzurePerson): void {
    this.reviewer(p, person).declined = true;
  }

  request(p: AzurePull, person: AzurePerson): void {
    p.reviewers.push({ person, id: p.organization.members.get(person.id) as string, vote: 0, declined: false });
  }

  withdraw(p: AzurePull, person: AzurePerson): void {
    p.reviewers = p.reviewers.filter((r) => r.person !== person);
  }

  push(p: AzurePull): string {
    p.head.sha = commit();
    return p.head.sha;
  }

  // The pull requests of one repository, in the order they were opened.
  pullsOf(repository: AzureRepo): AzurePull[] {
    return this.pulls.filter((p) => p.repository === repository);
  }

  // The commit Azure Repos names as its merge: the one it made to try it, or the one that completed it.
  mergeOf(p: AzurePull): string {
    const git = this.at.git(p.repository);
    if (p.status === "active") p.head.sha = git?.tipOf(p.head.ref) ?? p.head.sha;
    const base = git?.tipOf(p.base.ref) ?? p.base.sha;
    return p.mergedAs ?? git?.triedAs(base, p.head.sha) ?? createHash("sha1").update(`${base} ${p.head.sha}`).digest("hex");
  }

  // ---- how Azure DevOps answers ----------------------------------------------------------------------------------------

  private opened(a: Asked, c: AzureContext, project: AzureTeamProject, r: AzureRepo): Told {
    const { sourceRefName, targetRefName, title, description, isDraft } = a.body as { sourceRefName: string; targetRefName: string; title: string; description?: string; isDraft?: boolean };
    const named = (ref: string): string => ref.replace(/^refs\/heads\//, "");
    const [source, target] = [named(sourceRefName), named(targetRefName)];
    const [head, base] = [source, target].map((branch) => this.at.git(r)?.tipOf(branch) ?? null) as [string | null, string | null];
    if (head === null || base === null) return refusal(400, "The source or the target branch of the pull request does not exist.");
    if ((description ?? "").length > 4000) return refusal(400, "Invalid argument value. Parameter name: Description for pull request must not be longer than 4000 characters.");
    if (this.pullsOf(r).some((p) => p.status === "active" && p.head.ref === source && p.base.ref === target)) return refusal(409, "TF401179: An active pull request for the source and target branch already exists.");
    const p = this.pullRequest(c.organization, project, r.name, title, { by: c.me, draft: isDraft === true, base: target });
    Object.assign(p, { description: description ?? "", head: { ref: source, sha: head }, base: { ref: target, sha: base } });
    return { status: 201, body: this.pullBody(p) };
  }

  private kindsOf(p: AzureTeamProject): AzureKind[] {
    return this.kinds.get(p) ?? AGILE;
  }

  private idIn(list: readonly { organization: AzureOrganization }[], o: AzureOrganization): number {
    return 101 + list.filter((x) => x.organization === o).length;
  }

  private somebody(o: AzureOrganization): AzurePerson {
    const known = [...this.at.people.values()].find((p) => p.upn === `somebody@${o.name}.example`);
    const p = known ?? this.at.person(`somebody@${o.name}.example`, "Somebody", { tenant: o.tenant });
    if (!o.members.has(p.id)) o.members.set(p.id, randomUUID());
    return p;
  }

  private reviewer(p: AzurePull, person: AzurePerson): AzureReviewer {
    return p.reviewers.find((r) => r.person === person) as AzureReviewer;
  }

  // What Azure DevOps says of a resource whose 7.1 is still in preview, to a request without the flag.
  released(a: Asked, resource: string | undefined, then: () => Told): Told {
    const version = a.url.searchParams.get("api-version") ?? "";
    if (!this.previews.has(resource ?? "") || version.includes("-preview")) return then();
    return refusal(400, `The requested version "${version}" of the resource is under preview. The -preview flag must be supplied in the api-version for such requests. For example: "${version}-preview"`);
  }

  inProject(m: RegExpExecArray, c: AzureContext, then: (p: AzureTeamProject) => Told): Told {
    const p = this.at.seen(c).find((x) => x.id === m[1] || x.name === m[1]);
    return p === undefined ? refusal(404, `TF200016: The following project does not exist: ${m[1]}. Verify that the name of the project is correct and that the project exists on the specified Azure DevOps Server.`) : then(p);
  }

  inRepository(m: RegExpExecArray, c: AzureContext, then: (r: AzureRepo) => Told): Told {
    return this.inProject(m, c, (p) => {
      const r = p.repositories.find((x) => x.id === m[2] || x.name === m[2]);
      return r === undefined ? refusal(404, `TF401019: The Git repository with name or identifier ${m[2]} does not exist or you do not have permissions for the operation you are attempting.`) : then(r);
    });
  }

  private queried(a: Asked, c: AzureContext, p: AzureTeamProject): Told {
    const m = QUERY.exec(String((a.body as { query?: unknown }).query));
    if (m === null) return refusal(400, "TF51005: The query references a field that does not exist, or could not be understood.");
    const states = [...String(m[1]).matchAll(/'((?:[^']|'')*)'/g)].map((s) => String(s[1]).replace(/''/g, "'"));
    const found = this.items.filter((w) => w.organization === c.organization && w.project === p && !w.deleted && w.assignedTo === c.me && states.includes(w.state) && w.id > Number(m[2])).sort((x, y) => x.id - y.id);
    const top = Number(a.url.searchParams.get("$top") ?? 20_000);
    return { status: 200, body: { queryType: "flat", queryResultType: "workItem", asOf: this.at.now().toISOString(), columns: [{ referenceName: "System.Id", name: "ID" }], workItems: found.slice(0, top).map((w) => ({ id: w.id, url: `https://dev.azure.com/${c.organization.name}/_apis/wit/workItems/${w.id}` })) } };
  }

  private batch(a: Asked, c: AzureContext): Told {
    const { ids, fields, errorPolicy } = a.body as { ids: number[]; fields: string[]; errorPolicy?: string };
    if (ids.length > 200) return refusal(400, "VS403474: You requested more than the limit of 200 work items.");
    const has = new Set([...SYSTEM_FIELDS, ...c.organization.projects.flatMap((p) => this.kindsOf(p).flatMap((k) => Object.keys(k.fields)))]);
    const unknown = fields.find((f) => !has.has(f));
    if (unknown !== undefined) return refusal(400, `TF51535: Cannot find field ${unknown}.`);
    const seen = new Set(this.at.seen(c));
    const values = ids.map((id) => this.items.find((w) => w.organization === c.organization && w.id === id && !w.deleted && seen.has(w.project)) ?? null);
    if (values.includes(null) && errorPolicy !== "omit") return refusal(404, "TF401232: A work item does not exist, or you do not have permissions to read it.");
    return this.at.values(values.map((w) => (w === null ? null : { id: w.id, rev: w.rev, fields: Object.fromEntries(Object.entries(this.fieldsOf(w)).filter(([k]) => fields.includes(k))) })));
  }

  private fieldsOf(w: AzureWorkItem): Record<string, unknown> {
    return {
      "System.Id": w.id,
      "System.Rev": w.rev,
      "System.Title": w.title,
      "System.State": w.state,
      "System.WorkItemType": w.type,
      "System.TeamProject": w.project.name,
      "System.CreatedDate": w.createdAt,
      "System.CreatedBy": this.identity(w.organization, w.by),
      ...(w.assignedTo === null ? {} : { "System.AssignedTo": this.identity(w.organization, w.assignedTo) }),
      ...w.dates,
    };
  }

  private identity(o: AzureOrganization, p: AzurePerson): Record<string, unknown> {
    return { displayName: p.name, id: o.members.get(p.id), uniqueName: p.upn };
  }

  private requested(a: Asked, r: AzureRepo): Told {
    const q = a.url.searchParams;
    const reviewer = q.get("searchCriteria.reviewerId");
    const source = q.get("searchCriteria.sourceRefName");
    const status = q.get("searchCriteria.status") ?? "active";
    const list = this.pullsOf(r)
      .filter((p) => (status === "all" || p.status === status) && (reviewer === null || p.reviewers.some((x) => x.id === reviewer)) && (source === null || source === `refs/heads/${p.head.ref}`))
      .reverse();
    return this.at.listed(a, list.map((p) => this.pullBody(p)));
  }

  private pullBody(p: AzurePull): Record<string, unknown> {
    const merge = this.mergeOf(p);
    const reviewers = p.reviewers.map((r) => ({ id: r.id, displayName: r.person?.name ?? "[fabrikam]\\Reviewers", uniqueName: r.person?.upn ?? "vstfs:///", vote: r.vote, hasDeclined: r.declined, isFlagged: false, isRequired: false, ...(r.person === null ? { isContainer: true } : {}) }));
    return {
      repository: this.at.repositoryBody(p.organization, p.project, p.repository),
      pullRequestId: p.id,
      codeReviewId: p.id,
      status: p.status,
      createdBy: this.identity(p.organization, p.by),
      creationDate: p.createdAt,
      title: p.title,
      ...(p.description === "" ? {} : { description: p.description }),
      sourceRefName: `refs/heads/${p.head.ref}`,
      targetRefName: `refs/heads/${p.base.ref}`,
      mergeStatus: "succeeded",
      isDraft: p.draft,
      lastMergeSourceCommit: { commitId: p.head.sha },
      lastMergeTargetCommit: { commitId: p.base.sha },
      lastMergeCommit: { commitId: merge },
      reviewers,
      ...(p.fork ? { forkSource: { name: `refs/heads/${p.head.ref}`, repository: { id: randomUUID(), name: `${p.repository.name}.fork` } } } : {}),
    };
  }
}

function kindBody(k: AzureKind): Record<string, unknown> {
  const states = Object.entries(k.states).map(([name, category]) => ({ name, color: "b2b2b2", category }));
  return { name: k.name, referenceName: `Microsoft.VSTS.WorkItemTypes.${k.name.replace(/ /g, "")}`, description: "", color: "009CCC", isDisabled: false, fieldInstances: Object.entries({ "System.Title": "Title", "System.State": "State", ...k.fields }).map(([referenceName, name]) => ({ referenceName, name, alwaysRequired: false })), states };
}
