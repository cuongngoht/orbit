// WHAT RUNS ON THE FAKE GITHUB'S REPOSITORIES: their workflows, and the runs GitHub Actions has of them, answered as GitHub
// answers at version 2022-11-28:
//   - a run says the commit and the branch it was started for. One a pull request started runs a merge of it, and GitHub
//     does not say which;
//   - a run that was started again keeps its number and counts its tries, and a list shows the last of them alone;
//   - what a commit is made of, and what a file holds at one, is what git has (a test whose repositories are real ones).
import type { FakeGitHub, GitHubRepo, Route } from "./fake-github.js";
import type { Asked, Told } from "./fake-provider.js";

export interface GitHubWorkflowThere {
  id: number;
  repository: GitHubRepo;
  name: string;
  path: string;
  // active, or why it does not run.
  state: string;
}

export interface GitHubRunThere {
  id: number;
  workflow: GitHubWorkflowThere;
  // Which run of its workflow it is, and which try of that run.
  number: number;
  attempt: number;
  event: string;
  status: string;
  conclusion: string | null;
  // What it was started for, and the repository that is in (a fork's: the fork).
  head: { sha: string; branch: string | null; repository: GitHubRepo };
  createdAt: string;
  updatedAt: string;
}

const NOT_FOUND: Told = { status: 404, body: { message: "Not Found", documentation_url: "https://docs.github.com/rest", status: "404" } };
const web = (r: GitHubRepo): string => `https://github.com/${r.owner}/${r.name}`;

export class GitHubActions {
  readonly workflows: GitHubWorkflowThere[] = [];
  readonly runs: GitHubRunThere[] = [];

  constructor(private readonly at: FakeGitHub) {}

  readonly routes: [string, RegExp, Route][] = [
    ["GET", /^\/repos\/([^/]+)\/([^/]+)\/actions\/workflows$/, (a, m, me) => this.at.inRepository(m, me, (r) => this.counted(a, "workflows", this.workflows.filter((w) => w.repository === r).map((w) => this.workflowBody(w))))],
    ["GET", /^\/repos\/([^/]+)\/([^/]+)\/actions\/runs$/, (a, m, me) => this.at.inRepository(m, me, (r) => this.counted(a, "workflow_runs", this.runsOf(a, r).map((x) => this.runBody(x))))],
    ["GET", /^\/repos\/([^/]+)\/([^/]+)\/git\/commits\/([0-9a-f]{40})$/, (_a, m, me) => this.at.inRepository(m, me, (r) => this.commit(r, String(m[3])))],
    ["GET", /^\/repos\/([^/]+)\/([^/]+)\/contents\/(.+)$/, (a, m, me) => this.at.inRepository(m, me, (r) => this.contents(r, decodeURIComponent(String(m[3])), a.url.searchParams.get("ref") ?? r.defaultBranch))],
  ];

  // ---- what happens there ------------------------------------------------------------------------------------------------

  workflow(repository: GitHubRepo, name: string, path = `.github/workflows/${name.toLowerCase().replace(/\W+/g, "-")}.yml`): GitHubWorkflowThere {
    const w = { id: this.at.next(), repository, name, path, state: "active" };
    this.workflows.push(w);
    return w;
  }

  starts(workflow: GitHubWorkflowThere, event: string, head: { sha: string; branch: string | null; repository?: GitHubRepo }): GitHubRunThere {
    const now = this.now();
    const number = this.runs.filter((x) => x.workflow === workflow).length + 1;
    const run: GitHubRunThere = { id: this.at.next(), workflow, number, attempt: 1, event, status: "queued", conclusion: null, head: { ...head, repository: head.repository ?? workflow.repository }, createdAt: now, updatedAt: now };
    this.runs.push(run);
    return run;
  }

  ends(run: GitHubRunThere, conclusion: string): void {
    Object.assign(run, { status: "completed", conclusion, updatedAt: this.now() });
  }

  again(run: GitHubRunThere): void {
    Object.assign(run, { attempt: run.attempt + 1, status: "queued", conclusion: null, updatedAt: this.now() });
  }

  // ---- how GitHub answers --------------------------------------------------------------------------------------------------

  private now = (): string => this.at.now().toISOString().replace(/\.\d{3}Z$/, "Z");

  private counted(a: Asked, name: string, list: unknown[]): Told {
    const page = this.at.paged(a, list);
    return { ...page, body: { total_count: list.length, [name]: page.body } };
  }

  private runsOf(a: Asked, r: GitHubRepo): GitHubRunThere[] {
    const sha = a.url.searchParams.get("head_sha");
    return this.runs.filter((x) => x.workflow.repository === r && (sha === null || x.head.sha === sha)).reverse();
  }

  private workflowBody(w: GitHubWorkflowThere): Record<string, unknown> {
    return { id: w.id, node_id: `W_${w.id}`, name: w.name, path: w.path, state: w.state, created_at: "2026-01-05T08:00:00.000Z", updated_at: "2026-01-05T08:00:00.000Z", html_url: `${web(w.repository)}/blob/${w.repository.defaultBranch}/${w.path}` };
  }

  private runBody(x: GitHubRunThere): Record<string, unknown> {
    const repository = (r: GitHubRepo): Record<string, unknown> => ({ id: r.id, name: r.name, full_name: `${r.owner}/${r.name}` });
    return {
      id: x.id,
      name: x.workflow.name,
      head_branch: x.head.branch,
      head_sha: x.head.sha,
      path: `${x.workflow.path}@${x.workflow.repository.defaultBranch}`,
      run_number: x.number,
      run_attempt: x.attempt,
      event: x.event,
      status: x.status,
      conclusion: x.conclusion,
      workflow_id: x.workflow.id,
      html_url: `${web(x.workflow.repository)}/actions/runs/${x.id}`,
      pull_requests: [],
      created_at: x.createdAt,
      updated_at: x.updatedAt,
      run_started_at: x.updatedAt,
      repository: repository(x.workflow.repository),
      head_repository: repository(x.head.repository),
    };
  }

  private commit(r: GitHubRepo, sha: string): Told {
    const c = this.at.git(r)?.commitOf(sha) ?? null;
    return c === null ? NOT_FOUND : { status: 200, body: { sha, node_id: `C_${sha.slice(0, 8)}`, tree: { sha: c.tree }, parents: c.parents.map((p) => ({ sha: p })), message: "…" } };
  }

  private contents(r: GitHubRepo, path: string, ref: string): Told {
    const found = this.at.git(r)?.contentAt(ref, path) ?? null;
    if (found === null) return NOT_FOUND;
    const body = (f: { path: string; blob: string; folder: boolean }): Record<string, unknown> => ({ type: f.folder ? "dir" : "file", name: f.path.split("/").at(-1), path: f.path, sha: f.blob, size: 1, html_url: `${web(r)}/blob/${ref}/${f.path}` });
    return { status: 200, body: Array.isArray(found) ? found.map(body) : { ...body(found), encoding: "base64", content: "" } };
  }
}
