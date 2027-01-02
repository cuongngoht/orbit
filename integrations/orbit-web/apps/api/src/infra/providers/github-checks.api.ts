// WHAT GITHUB SAYS OF A COMMIT (version 2022-11-28): the workflows of a repository, the runs of GitHub Actions for one
// commit, what every check of it came to and what it said went wrong, and what a commit is made of. Every method reads, and
// any sign-in that may read the repository may ask it.
//
// A workflow is told apart by its number and a run by its own; a name or a file may be another one's tomorrow. A run that
// was started again keeps its number and counts its tries.
import { Inject, Injectable } from "@nestjs/common";
import { GhTransport } from "./gh.transport.js";
import { id, instant, isRecord, pageOf, repositoryPath, sha, text, unreadable, type GitHubCall, type GitHubPage, type GitHubRepositoryName } from "./github.api.js";
import { ProviderError } from "./transport.js";

export interface GitHubWorkflow {
  id: number;
  name: string;
  // Where it is written; one of GitHub's own has a path that names no file (dynamic/...).
  path: string;
  // active, or why it does not run (disabled_manually, disabled_inactivity, deleted, ...).
  state: string;
}

export interface GitHubRun {
  id: number;
  workflowId: number;
  // Which run of its workflow it is, and which try of that run.
  number: number;
  attempt: number;
  // The file of its workflow.
  path: string | null;
  event: string;
  status: string;
  // How it ended (null: it has not).
  conclusion: string | null;
  headSha: string;
  headBranch: string | null;
  repositoryId: number;
  headRepositoryId: number | null;
  createdAt: string;
  updatedAt: string;
}

// One job of a run of GitHub Actions. Its number is that of the check it is shown as.
export interface GitHubJob {
  id: number;
  name: string;
  status: string;
  // How it ended (null: it has not).
  conclusion: string | null;
  steps: { name: string; conclusion: string | null }[];
}

// A check of a commit, whoever runs it: a job of GitHub Actions, or what another system says there.
export interface GitHubCheck {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  // Who runs it (github-actions, ...), and the address of what it came to.
  by: string | null;
  url: string | null;
  // What it says of itself: its title and its summary.
  says: string | null;
}

// What a check says about one place, or about itself.
export interface GitHubAnnotation {
  // failure, warning or notice.
  level: string;
  path: string | null;
  line: number | null;
  says: string;
}

// A commit as git keeps it: its tree, and what it was made on, in order.
export interface GitCommit {
  sha: string;
  tree: string;
  parents: string[];
}

export function parseGitHubWorkflow(v: unknown): GitHubWorkflow | null {
  if (!isRecord(v)) return null;
  const [key, name, path, state] = [id(v.id), text(v.name), text(v.path), text(v.state)];
  return key === null || name === null || path === null || state === null ? null : { id: key, name, path, state };
}

export function parseGitHubRun(v: unknown): GitHubRun | null {
  if (!isRecord(v) || !isRecord(v.repository)) return null;
  const [key, workflowId, number, repositoryId] = [id(v.id), id(v.workflow_id), id(v.run_number), id(v.repository.id)];
  const [event, status, headSha] = [text(v.event), text(v.status), sha(v.head_sha)];
  const [createdAt, updatedAt] = [instant(v.created_at), instant(v.updated_at)];
  if (key === null || workflowId === null || number === null || repositoryId === null || event === null || status === null || headSha === null || createdAt === null || updatedAt === null) return null;
  return {
    id: key,
    workflowId,
    number,
    // (A run that was never started again may not say which try it is.)
    attempt: id(v.run_attempt) ?? 1,
    // (Said with the ref it is of behind an @.)
    path: text(v.path)?.replace(/@.*$/, "") ?? null,
    event,
    status,
    conclusion: text(v.conclusion),
    headSha,
    headBranch: text(v.head_branch),
    repositoryId,
    headRepositoryId: isRecord(v.head_repository) ? id(v.head_repository.id) : null,
    createdAt,
    updatedAt,
  };
}

// What was asked for as text (nothing: it is empty).
export const textOf = (body: unknown): string => (typeof body === "string" ? body : body === null ? "" : JSON.stringify(body));

export function parseGitHubJob(v: unknown): GitHubJob | null {
  if (!isRecord(v)) return null;
  const [key, name, status] = [id(v.id), text(v.name), text(v.status)];
  if (key === null || name === null || status === null) return null;
  const steps = (Array.isArray(v.steps) ? v.steps : []).flatMap((s) => (isRecord(s) && text(s.name) !== null ? [{ name: text(s.name) as string, conclusion: text(s.conclusion) }] : []));
  return { id: key, name, status, conclusion: text(v.conclusion), steps };
}

export function parseGitHubCheck(v: unknown): GitHubCheck | null {
  if (!isRecord(v)) return null;
  const [key, name, status] = [id(v.id), text(v.name), text(v.status)];
  if (key === null || name === null || status === null) return null;
  const output = isRecord(v.output) ? [text(v.output.title), text(v.output.summary)].filter((x) => x !== null) : [];
  return { id: key, name, status, conclusion: text(v.conclusion), by: isRecord(v.app) ? text(v.app.slug) : null, url: text(v.html_url), says: output.length === 0 ? null : output.join(": ") };
}

export function parseGitHubAnnotation(v: unknown): GitHubAnnotation | null {
  if (!isRecord(v)) return null;
  const [level, says] = [text(v.annotation_level), text(v.message)];
  return level === null || says === null ? null : { level, path: text(v.path), line: id(v.start_line), says: text(v.title) === null ? says : `${text(v.title)}: ${says}` };
}

export function parseGitCommit(v: unknown): GitCommit | null {
  if (!isRecord(v) || !isRecord(v.tree) || !Array.isArray(v.parents)) return null;
  const parents = v.parents.map((p) => (isRecord(p) ? sha(p.sha) : null));
  const [key, tree] = [sha(v.sha), sha(v.tree.sha)];
  return key === null || tree === null || parents.some((p) => p === null) ? null : { sha: key, tree, parents: parents as string[] };
}

const fileOf = (v: unknown): { path: string; blob: string } | null => {
  if (!isRecord(v)) return null;
  const [path, blob] = [text(v.path), sha(v.sha)];
  return path === null || blob === null ? null : { path, blob };
};

const inPath = (path: string): string => path.split("/").map(encodeURIComponent).join("/");
const isGone = (err: unknown): boolean => err instanceof ProviderError && err.problem === "not_found";

@Injectable()
export class GitHubChecksApi {
  constructor(@Inject(GhTransport) private readonly transport: GhTransport) {}

  // Every workflow the repository has, a hundred a page.
  async workflows(profile: string, r: GitHubRepositoryName, page: number, o: GitHubCall = {}): Promise<GitHubPage<GitHubWorkflow>> {
    const a = await this.transport.send(profile, { target: `${repositoryPath(r.owner, r.name)}/actions/workflows?per_page=100&page=${page}`, ...o });
    return pageOf(a, `the workflows of ${r.owner}/${r.name}`, parseGitHubWorkflow, "workflows");
  }

  // What is in a folder on the default branch, by path, with the id of each one's content (none: there is no such folder).
  async folder(profile: string, r: GitHubRepositoryName, path: string, o: GitHubCall = {}): Promise<Map<string, string>> {
    try {
      const a = await this.transport.send(profile, { target: `${repositoryPath(r.owner, r.name)}/contents/${inPath(path)}`, ...o });
      return new Map(pageOf(a, `${path} of ${r.owner}/${r.name}`, fileOf).values.map((f) => [f.path, f.blob]));
    } catch (err) {
      if (isGone(err)) return new Map();
      throw err;
    }
  }

  // The id of a file's content at a commit (null: the file is not in it).
  async blobAt(profile: string, r: GitHubRepositoryName, path: string, commit: string, o: GitHubCall = {}): Promise<string | null> {
    try {
      const a = await this.transport.send(profile, { target: `${repositoryPath(r.owner, r.name)}/contents/${inPath(path)}?ref=${encodeURIComponent(commit)}`, ...o });
      const found = fileOf(a.body);
      if (found === null) throw unreadable(`${path} of ${r.owner}/${r.name}`);
      return found.blob;
    } catch (err) {
      if (isGone(err)) return null;
      throw err;
    }
  }

  // The runs GitHub Actions has for one commit, a hundred a page, the newest first; each at its last try.
  async runsOf(profile: string, r: GitHubRepositoryName, commit: string, page: number, o: GitHubCall = {}): Promise<GitHubPage<GitHubRun>> {
    const a = await this.transport.send(profile, { target: `${repositoryPath(r.owner, r.name)}/actions/runs?head_sha=${encodeURIComponent(commit)}&per_page=100&page=${page}`, ...o });
    return pageOf(a, `the runs of ${r.owner}/${r.name}`, parseGitHubRun, "workflow_runs");
  }

  // The jobs of a run at its last try, a hundred a page.
  async jobsOf(profile: string, r: GitHubRepositoryName, run: number, page: number, o: GitHubCall = {}): Promise<GitHubPage<GitHubJob>> {
    const a = await this.transport.send(profile, { target: `${repositoryPath(r.owner, r.name)}/actions/runs/${run}/jobs?filter=latest&per_page=100&page=${page}`, ...o });
    return pageOf(a, `the jobs of a run of ${r.owner}/${r.name}`, parseGitHubJob, "jobs");
  }

  async job(profile: string, r: GitHubRepositoryName, job: number, o: GitHubCall = {}): Promise<GitHubJob> {
    const a = await this.transport.send(profile, { target: `${repositoryPath(r.owner, r.name)}/actions/jobs/${job}`, ...o });
    const found = parseGitHubJob(a.body);
    if (found === null || found.id !== job) throw unreadable(`a job of ${r.owner}/${r.name}`);
    return found;
  }

  // Every check of a commit, a hundred a page: what runs there now of each, and no try before.
  async checksAt(profile: string, r: GitHubRepositoryName, commit: string, page: number, o: GitHubCall = {}): Promise<GitHubPage<GitHubCheck>> {
    const a = await this.transport.send(profile, { target: `${repositoryPath(r.owner, r.name)}/commits/${encodeURIComponent(commit)}/check-runs?filter=latest&per_page=100&page=${page}`, ...o });
    return pageOf(a, `the checks of ${r.owner}/${r.name}`, parseGitHubCheck, "check_runs");
  }

  async check(profile: string, r: GitHubRepositoryName, check: number, o: GitHubCall = {}): Promise<GitHubCheck> {
    const a = await this.transport.send(profile, { target: `${repositoryPath(r.owner, r.name)}/check-runs/${check}`, ...o });
    const found = parseGitHubCheck(a.body);
    if (found === null || found.id !== check) throw unreadable(`a check of ${r.owner}/${r.name}`);
    return found;
  }

  // What a check says went wrong and where, the first fifty of it.
  async annotationsOf(profile: string, r: GitHubRepositoryName, check: number, o: GitHubCall = {}): Promise<GitHubAnnotation[]> {
    const a = await this.transport.send(profile, { target: `${repositoryPath(r.owner, r.name)}/check-runs/${check}/annotations?per_page=50`, ...o });
    return pageOf(a, `what a check of ${r.owner}/${r.name} says`, parseGitHubAnnotation).values;
  }

  // Everything a job wrote, as it wrote it. (GitHub keeps it for a while only.)
  async logOf(profile: string, r: GitHubRepositoryName, job: number, o: GitHubCall = {}): Promise<string> {
    return textOf((await this.transport.send(profile, { target: `${repositoryPath(r.owner, r.name)}/actions/jobs/${job}/logs`, ...o, text: true })).body);
  }

  async commit(profile: string, r: GitHubRepositoryName, commit: string, o: GitHubCall = {}): Promise<GitCommit> {
    const a = await this.transport.send(profile, { target: `${repositoryPath(r.owner, r.name)}/git/commits/${encodeURIComponent(commit)}`, ...o });
    const found = parseGitCommit(a.body);
    if (found === null || found.sha !== commit) throw unreadable(`the commit ${commit.slice(0, 12)} of ${r.owner}/${r.name}`);
    return found;
  }
}
