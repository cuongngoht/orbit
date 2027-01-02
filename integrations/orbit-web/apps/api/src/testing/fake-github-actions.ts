// WHAT RUNS ON THE FAKE GITHUB'S REPOSITORIES: their workflows, and the runs GitHub Actions has of them, answered as GitHub
// answers at version 2022-11-28:
//   - a run says the commit and the branch it was started for. One a pull request started runs a merge of it, and GitHub
//     does not say which;
//   - a run that was started again keeps its number and counts its tries, and a list shows the last of them alone;
//   - a job of a run is a check of its commit, under the same number; what it says went wrong is asked of the check;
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
  // Its jobs at its last try, once somebody said what they came to.
  jobs: GitHubJobThere[];
}

export interface GitHubJobThere {
  id: number;
  name: string;
  // (Null: it has not ended.)
  conclusion: string | null;
  steps: { name: string; conclusion: string }[];
  // What it says went wrong: in its log, as the step that failed wrote it.
  says: string[];
}

// The log of a job whose step failed, as GitHub Actions writes one: a moment before each line, and what puts things away
// after the error.
export function logOf(at: string, step: string, says: readonly string[]): string {
  return [`##[group]${step}`, `\u001b[36;1m${step.replace(/^Run /, "")}\u001b[0m`, "##[endgroup]", ...says, "##[error]Process completed with exit code 1.", "Post job cleanup."].map((l) => `${at.replace("Z", ".1234567Z")} ${l}`).join("\n");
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
    ["GET", /^\/repos\/([^/]+)\/([^/]+)\/actions\/runs\/(\d+)\/jobs$/, (a, m, me) => this.at.inRepository(m, me, (r) => this.jobs(a, r, Number(m[3])))],
    ["GET", /^\/repos\/([^/]+)\/([^/]+)\/actions\/jobs\/(\d+)$/, (_a, m, me) => this.at.inRepository(m, me, (r) => this.job(r, Number(m[3]), (j, x) => this.jobBody(j, x)))],
    ["GET", /^\/repos\/([^/]+)\/([^/]+)\/check-runs\/(\d+)$/, (_a, m, me) => this.at.inRepository(m, me, (r) => this.job(r, Number(m[3]), (j, x) => this.checkBody(j, x)))],
    ["GET", /^\/repos\/([^/]+)\/([^/]+)\/check-runs\/(\d+)\/annotations$/, (_a, m, me) => this.at.inRepository(m, me, (r) => this.job(r, Number(m[3]), () => [{ path: ".github", start_line: 12, end_line: 12, annotation_level: "failure", title: "", message: "Process completed with exit code 1.", raw_details: "" }]))],
    ["GET", /^\/repos\/([^/]+)\/([^/]+)\/actions\/jobs\/(\d+)\/logs$/, (_a, m, me) => this.at.inRepository(m, me, (r) => this.log(r, Number(m[3])))],
    ["GET", /^\/repos\/([^/]+)\/([^/]+)\/commits\/([^/]+)\/check-runs$/, (a, m, me) => this.at.inRepository(m, me, (r) => this.checksAt(a, r, decodeURIComponent(String(m[3]))))],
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
    const run: GitHubRunThere = { id: this.at.next(), workflow, number, attempt: 1, event, status: "queued", conclusion: null, jobs: [], head: { ...head, repository: head.repository ?? workflow.repository }, createdAt: now, updatedAt: now };
    this.runs.push(run);
    return run;
  }

  ends(run: GitHubRunThere, conclusion: string): void {
    Object.assign(run, { status: "completed", conclusion, updatedAt: this.now() });
  }

  // It is at one job; and that went well, and the run with it.
  isAt(run: GitHubRunThere, job: string): GitHubJobThere {
    const now: GitHubJobThere = { id: this.at.next(), name: job, conclusion: null, steps: [], says: [] };
    run.jobs = [now];
    Object.assign(run, { status: "in_progress", updatedAt: this.now() });
    return now;
  }
  passes(run: GitHubRunThere, job: string): GitHubJobThere {
    const passed: GitHubJobThere = { id: this.at.next(), name: job, conclusion: "success", steps: [{ name: "Set up job", conclusion: "success" }], says: [] };
    run.jobs = [passed];
    this.ends(run, "success");
    return passed;
  }

  // It failed in one job, at one step, which said this.
  fails(run: GitHubRunThere, job: string, step: string, ...says: string[]): GitHubJobThere {
    const failed = { id: this.at.next(), name: job, conclusion: "failure", steps: [{ name: "Set up job", conclusion: "success" }, { name: step, conclusion: "failure" }, { name: "Post", conclusion: "skipped" }], says };
    run.jobs = [failed];
    this.ends(run, "failure");
    return failed;
  }

  again(run: GitHubRunThere): void {
    Object.assign(run, { attempt: run.attempt + 1, status: "queued", conclusion: null, updatedAt: this.now(), jobs: [] });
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

  private jobs(a: Asked, r: GitHubRepo, id: number): Told {
    const x = this.runs.find((run) => run.id === id && run.workflow.repository === r);
    return x === undefined ? NOT_FOUND : this.counted(a, "jobs", x.jobs.map((j) => this.jobBody(j, x)));
  }

  private job(r: GitHubRepo, id: number, body: (j: GitHubJobThere, x: GitHubRunThere) => unknown): Told {
    for (const x of this.runs) for (const j of x.jobs) if (x.workflow.repository === r && j.id === id) return { status: 200, body: body(j, x) };
    return NOT_FOUND;
  }

  private log(r: GitHubRepo, id: number): Told {
    const told = this.job(r, id, (j, x) => logOf(x.updatedAt, j.steps.find((s) => s.conclusion === "failure")?.name ?? "Run", j.says));
    return told.status === 200 ? { ...told, headers: { "Content-Type": "text/plain; charset=utf-8" } } : told;
  }

  private checksAt(a: Asked, r: GitHubRepo, ref: string): Told {
    const sha = /^[0-9a-f]{40}$/.test(ref) ? ref : (this.at.git(r)?.tipOf(ref) ?? null);
    return sha === null ? NOT_FOUND : this.counted(a, "check_runs", this.runs.filter((x) => x.workflow.repository === r && x.head.sha === sha).flatMap((x) => x.jobs.map((j) => this.checkBody(j, x))));
  }

  private jobBody(j: GitHubJobThere, x: GitHubRunThere): Record<string, unknown> {
    return {
      id: j.id, run_id: x.id, run_attempt: x.attempt, workflow_name: x.workflow.name, head_sha: x.head.sha, head_branch: x.head.branch, status: j.conclusion === null ? "in_progress" : "completed", conclusion: j.conclusion, name: j.name,
      steps: j.steps.map((s, n) => ({ name: s.name, status: "completed", conclusion: s.conclusion, number: n + 1, started_at: x.updatedAt, completed_at: x.updatedAt })),
      started_at: x.updatedAt, completed_at: j.conclusion === null ? null : x.updatedAt, html_url: `${web(x.workflow.repository)}/actions/runs/${x.id}/job/${j.id}`, labels: ["ubuntu-latest"],
    };
  }

  private checkBody(j: GitHubJobThere, x: GitHubRunThere): Record<string, unknown> {
    return {
      id: j.id, name: j.name, head_sha: x.head.sha, status: j.conclusion === null ? "in_progress" : "completed", conclusion: j.conclusion, html_url: `${web(x.workflow.repository)}/actions/runs/${x.id}/job/${j.id}`, started_at: x.updatedAt, completed_at: j.conclusion === null ? null : x.updatedAt,
      output: { title: null, summary: null, text: null, annotations_count: j.says.length }, app: { id: 15368, slug: "github-actions", name: "GitHub Actions" }, pull_requests: [],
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
