// WHAT RUNS ON THE FAKE AZURE DEVOPS'S REPOSITORIES: a project's pipelines, and the runs Azure Pipelines has of them,
// answered as Azure DevOps answers at 7.1:
//   - a pipeline belongs to its project and builds one repository; each change of its settings is a revision of it;
//   - a run says which commit it built -- for a pull request's own run, the merge Azure Repos made to try it;
//   - parts of a run are started again one by one, and only its timeline says at which try each is.
import type { AzureContext, AzureRepo, AzureRoute, AzureTeamProject, FakeAzureDevOps } from "./fake-azure-devops.js";
import { logOf } from "./fake-github-actions.js";
import type { Asked, Told } from "./fake-provider.js";

export interface AzurePipelineThere {
  id: number;
  organization: string;
  project: AzureTeamProject;
  repository: AzureRepo;
  name: string;
  folder: string;
  revision: number;
  // The file it is written in, as Azure DevOps names it (null: it is written in the project's settings alone).
  file: string | null;
  // enabled, paused or disabled.
  state: string;
}

export interface AzureRunThere {
  id: number;
  pipeline: AzurePipelineThere;
  pipelineRevision: number;
  reason: string;
  status: string;
  result: string | null;
  ref: string;
  // The commit it builds (null: it has not taken one yet).
  commit: string | null;
  attempt: number;
  queuedAt: string;
  changedAt: string;
  // The task of it that failed, and what that said (null: nobody said which did).
  failed: { job: string; task: string; says: string[] } | null;
}

const refusal = (status: number, message: string): Told => ({ status, body: { $id: "1", innerException: null, message, typeName: "Microsoft.VisualStudio.Services.Common.VssServiceException, Microsoft.VisualStudio.Services.Common", typeKey: "VssServiceException", errorCode: 0, eventId: 3000 } });

// The number of the one log a run has that failed.
const LOG = 9;

export class AzurePipelines {
  readonly pipelines: AzurePipelineThere[] = [];
  readonly runs: AzureRunThere[] = [];

  constructor(private readonly at: FakeAzureDevOps) {}

  readonly routes: [string, RegExp, AzureRoute][] = [
    ["GET", /^([^/]+)\/_apis\/build\/(definitions)$/, (a, m, c) => this.of(a, m, c, (p) => this.listed(a, p))],
    ["GET", /^([^/]+)\/_apis\/build\/(definitions)\/(\d+)$/, (a, m, c) => this.of(a, m, c, (p) => this.one(a, p, Number(m[3])))],
    ["GET", /^([^/]+)\/_apis\/build\/(builds)$/, (a, m, c) => this.of(a, m, c, (p) => this.paged(a, this.runsOf(a, p), 1000, (r) => this.runBody(r)))],
    ["GET", /^([^/]+)\/_apis\/build\/(builds)\/(\d+)$/, (a, m, c) => this.of(a, m, c, (p) => this.run(p, Number(m[3])))],
    ["GET", /^([^/]+)\/_apis\/build\/builds\/(\d+)\/(timeline)$/, (a, m, c) => this.at.work.released(a, m[3], () => this.at.work.inProject(m, c, (p) => this.timeline(p, Number(m[2]))))],
    ["GET", /^([^/]+)\/_apis\/build\/builds\/(\d+)\/(logs)\/(\d+)$/, (a, m, c) => this.at.work.released(a, m[3], () => this.at.work.inProject(m, c, (p) => this.log(p, Number(m[2]), Number(m[4]))))],
    ["GET", /^([^/]+)\/_apis\/git\/repositories\/([^/]+)\/commits\/([0-9a-f]{40})$/, (_a, m, c) => this.at.work.inRepository(m, c, (r) => this.commit(r, String(m[3])))],
    ["GET", /^([^/]+)\/_apis\/git\/repositories\/([^/]+)\/items$/, (a, m, c) => this.at.work.inRepository(m, c, (r) => this.item(a, r))],
  ];

  // ---- what happens there ------------------------------------------------------------------------------------------------

  pipeline(organization: string, project: AzureTeamProject, repository: AzureRepo, name: string, file: string | null = "/azure-pipelines.yml"): AzurePipelineThere {
    const p = { id: 11 + this.pipelines.length, organization, project, repository, name, folder: "\\", revision: 1, file, state: "enabled" };
    this.pipelines.push(p);
    return p;
  }

  starts(pipeline: AzurePipelineThere, reason: string, ref: string, commit: string | null): AzureRunThere {
    const now = this.at.now().toISOString();
    const run: AzureRunThere = { id: 501 + this.runs.length, pipeline, pipelineRevision: pipeline.revision, reason, status: "notStarted", result: null, ref, commit, attempt: 1, queuedAt: now, changedAt: now, failed: null };
    this.runs.push(run);
    return run;
  }

  ends(run: AzureRunThere, result: string): void {
    Object.assign(run, { status: "completed", result, changedAt: this.at.now().toISOString() });
  }

  // It failed in one job, at one task, which said this.
  fails(run: AzureRunThere, job: string, task: string, ...says: string[]): void {
    run.failed = { job, task, says };
    this.ends(run, "failed");
  }

  again(run: AzureRunThere): void {
    Object.assign(run, { failed: null, attempt: run.attempt + 1, status: "inProgress", result: null, changedAt: this.at.now().toISOString() });
  }

  // ---- how Azure DevOps answers ----------------------------------------------------------------------------------------------

  private of(a: Asked, m: RegExpExecArray, c: AzureContext, then: (p: AzureTeamProject) => Told): Told {
    return this.at.work.released(a, m[2], () => this.at.work.inProject(m, c, then));
  }

  private listed(a: Asked, project: AzureTeamProject): Told {
    const q = a.url.searchParams;
    const all = this.pipelines.filter((p) => p.project === project && (q.get("repositoryId") ?? p.repository.id) === p.repository.id).sort((x, y) => x.name.localeCompare(y.name));
    return this.paged(a, all, 10_000, (p) => this.pipelineBody(p, q.get("includeAllProperties") === "true"));
  }

  // A page of them (`size`: how many where nobody says), and in a header what the next is asked with.
  private paged<T>(a: Asked, all: readonly T[], size: number, body: (x: T) => Record<string, unknown>): Told {
    const q = a.url.searchParams;
    const [from, top] = [Number(q.get("continuationToken") ?? 0), Number(q.get("$top") ?? size)];
    const page = this.at.values(all.slice(from, from + top).map(body));
    return from + top < all.length ? { ...page, headers: { "x-ms-continuationtoken": String(from + top) } } : page;
  }

  private one(a: Asked, project: AzureTeamProject, id: number): Told {
    const p = this.pipelines.find((x) => x.project === project && x.id === id);
    if (p === undefined) return refusal(404, `The build definition ${id} could not be found.`);
    return { status: 200, body: { ...this.pipelineBody(p, true), revision: Number(a.url.searchParams.get("revision") ?? p.revision) } };
  }

  private runsOf(a: Asked, project: AzureTeamProject): AzureRunThere[] {
    const q = a.url.searchParams;
    const wanted = q.get("definitions")?.split(",").map(Number) ?? null;
    const [repository, ref] = [q.get("repositoryId"), q.get("branchName")];
    const list = this.runs.filter((r) => r.pipeline.project === project && (wanted === null || wanted.includes(r.pipeline.id)) && (repository === null || r.pipeline.repository.id === repository) && (ref === null || r.ref === ref));
    const sorted = list.sort((x, y) => y.queuedAt.localeCompare(x.queuedAt) || y.id - x.id);
    const each = q.get("maxBuildsPerDefinition");
    return each === null ? sorted : sorted.filter((r, n) => sorted.slice(0, n).filter((x) => x.pipeline === r.pipeline).length < Number(each));
  }

  private pipelineBody(p: AzurePipelineThere, whole: boolean): Record<string, unknown> {
    return {
      id: p.id,
      name: p.name,
      path: p.folder,
      type: "build",
      queueStatus: p.state,
      revision: p.revision,
      project: { id: p.project.id, name: p.project.name },
      ...(whole ? { process: p.file === null ? { type: 1, phases: [] } : { type: 2, yamlFilename: p.file }, repository: { id: p.repository.id, name: p.repository.name, type: "TfsGit", defaultBranch: `refs/heads/${p.repository.defaultBranch}` } } : {}),
    };
  }

  private runBody(r: AzureRunThere): Record<string, unknown> {
    const { pipeline: p } = r;
    return {
      id: r.id,
      buildNumber: `20260105.${r.id}`,
      status: r.status,
      ...(r.result === null ? {} : { result: r.result, finishTime: r.changedAt }),
      reason: r.reason,
      definition: { id: p.id, name: p.name, path: p.folder, type: "build", queueStatus: p.state, revision: r.pipelineRevision, project: { id: p.project.id, name: p.project.name } },
      project: { id: p.project.id, name: p.project.name },
      repository: { id: p.repository.id, type: "TfsGit", name: p.repository.name },
      sourceBranch: r.ref,
      ...(r.commit === null ? {} : { sourceVersion: r.commit }),
      queueTime: r.queuedAt,
      lastChangedDate: r.changedAt,
      triggerInfo: {},
      _links: { web: { href: `https://dev.azure.com/${p.organization}/${p.project.id}/_build/results?buildId=${r.id}` } },
    };
  }

  private run(project: AzureTeamProject, id: number): Told {
    const r = this.runs.find((x) => x.pipeline.project === project && x.id === id);
    return r === undefined ? refusal(404, `The requested build ${id} could not be found.`) : { status: 200, body: this.runBody(r) };
  }

  private timeline(project: AzureTeamProject, id: number): Told {
    const r = this.runs.find((x) => x.pipeline.project === project && x.id === id);
    if (r === undefined) return refusal(404, `The requested build ${id} could not be found.`);
    const named: Record<string, string> = r.failed === null ? {} : { Job: r.failed.job, Task: r.failed.task };
    const within: Record<string, string> = { Job: `Stage-${id}`, Task: `Job-${id}` };
    const issues = [{ type: "error", category: "General", message: "Bash exited with code '1'." }];
    const record = (type: string, attempt: number): Record<string, unknown> => ({
      id: `${type}-${id}`, parentId: within[type] ?? null, type, name: named[type] ?? type, attempt, state: r.status === "completed" ? "completed" : "inProgress", result: r.result, previousAttempts: [], ...(type === "Task" && r.failed !== null ? { issues, log: { id: LOG, type: "Container", url: "" } } : {}),
    });
    // (What passed the first time is not started again.)
    return { status: 200, body: { id: String(id), changeId: 1, records: [record("Stage", 1), record("Job", r.attempt), record("Task", r.attempt)] } };
  }

  private log(project: AzureTeamProject, id: number, log: number): Told {
    const r = this.runs.find((x) => x.pipeline.project === project && x.id === id);
    if (r === undefined || r.failed === null || log !== LOG) return refusal(404, `The log ${log} of the build ${id} could not be found.`);
    return { status: 200, headers: { "content-type": "text/plain" }, body: logOf(r.changedAt.replace(/\.\d+Z$/, "Z"), r.failed.task, r.failed.says) };
  }

  private commit(r: AzureRepo, sha: string): Told {
    const c = this.at.git(r)?.commitOf(sha) ?? null;
    return c === null ? refusal(404, `TF401175:The version descriptor <Commit: ${sha}> could not be resolved to a version in the repository.`) : { status: 200, body: { treeId: c.tree, commitId: sha, parents: c.parents, comment: "…" } };
  }

  private item(a: Asked, r: AzureRepo): Told {
    const q = a.url.searchParams;
    const [path, ref] = [String(q.get("path")), q.get("versionDescriptor.version") ?? r.defaultBranch];
    const found = this.at.git(r)?.contentAt(ref, path.replace(/^\//, "")) ?? null;
    if (found === null || Array.isArray(found) || found.folder) return refusal(404, `TF401174: The item ${path} could not be found in the repository at the version specified by <${ref}>.`);
    return { status: 200, body: { objectId: found.blob, gitObjectType: "blob", commitId: ref, path } };
  }
}
