// WHAT A RUN CAME TO, ASKED OF WHERE IT RAN (0.9.1, ADR 0069): which job and step of a check, a workflow or a build went
// wrong, what it said, and the end of what it wrote; and what every check of a commit came to -- with the sign-in the
// company's work uses there, which needs no more than to read. A few requests for one run, when somebody has something to do
// about it: nothing here looks for failures, and nothing is started or written.
//
// What cannot be read is thrown. That a provider says nothing of a run any more, never said what went wrong in it, or does not
// give its log to whoever asks, is an answer: what is known then is the rest.
import { Inject, Injectable } from "@nestjs/common";
import { canonicalJson } from "@orbit-web/governance-core";
import { createHash } from "node:crypto";
import type { AppConfig } from "../../../config/config.js";
import { APP_CONFIG } from "../../../core/tokens.js";
import { AzureChecksApi, type AzureBuild, type AzurePart } from "../../../infra/providers/azure-checks.api.js";
import { GitHubChecksApi, type GitHubAnnotation, type GitHubCheck, type GitHubJob } from "../../../infra/providers/github-checks.api.js";
import type { GitHubRepositoryName } from "../../../infra/providers/github.api.js";
import { ProviderError, type ProviderProblem } from "../../../infra/providers/transport.js";
import { endOf, failedParts, failureInWords, markOf, saysOf, type FailedPart, type ReadPart, type RunAt } from "../domain/run-failure.js";

type Call = { readonly signal?: AbortSignal };
export interface AzureRunAt {
  organization: string;
  project: string;
  build: number;
}

// How many parts of one run are asked what they wrote, and how many pages of a list are looked through.
const PARTS = 4;
const PAGES = 5;

const FAILED = ["failure", "timed_out", "startup_failure"];
export const hasFailed = (conclusion: string | null): boolean => conclusion !== null && FAILED.includes(conclusion);

// A failure in one name, for whoever has to know it again: the same again is the same failure, whoever reads it.
const nameOf = (v: unknown): string => createHash("sha256").update(canonicalJson(v)).digest("hex").slice(0, 32);
export interface ToldFailure {
  readonly mark: string | null;
  // (Null: nothing said which part of it failed.)
  readonly words: string | null;
}
export const toldAs = (at: RunAt, parts: readonly FailedPart[]): ToldFailure => ({ mark: markOf(at, parts, nameOf), words: parts.length === 0 ? null : failureInWords(parts) });

// What is an answer, and no failure to get one.
const NOTHING: readonly ProviderProblem[] = ["not_found"];
const NO_LOG: readonly ProviderProblem[] = ["not_found", "forbidden", "refused", "invalid_answer"];
const orElse = <T>(asked: Promise<T>, none: T, which = NOTHING): Promise<T> =>
  asked.catch((err: unknown) => {
    if (err instanceof ProviderError && which.includes(err.problem)) return none;
    throw err;
  });

// (What is said of no file is said of ".github", or of the line that runs it.)
const placed = (a: GitHubAnnotation): string => (a.path === null || a.path === ".github" || a.path.startsWith(".github/") ? a.says : `${a.path}${a.line === null ? "" : `:${a.line}`} ${a.says}`);
const stepOf = (j: GitHubJob): string | null => j.steps.find((s) => hasFailed(s.conclusion))?.name ?? null;

@Injectable()
export class RunFailures {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(GitHubChecksApi) private readonly actions: GitHubChecksApi,
    @Inject(AzureChecksApi) private readonly pipelines: AzureChecksApi,
  ) {}

  // The parts of it that failed (none: nothing says which).
  async of(at: RunAt, o: Call = {}): Promise<ReadPart[]> {
    if (at.provider === "azure") return this.ofBuild(at, o);
    const r: GitHubRepositoryName = { owner: at.owner, name: at.name };
    return "run" in at ? this.ofRun(r, at.run, o) : this.ofCheck(r, await orElse(this.actions.check(this.config.data.github, r, at.check, o), null), o);
  }

  // ---- GitHub -------------------------------------------------------------------------------------------------------------

  // Every check of a commit, or of where a branch or a tag stands.
  async checksAt(r: GitHubRepositoryName, ref: string, o: Call = {}): Promise<GitHubCheck[]> {
    const found: GitHubCheck[] = [];
    for (let page = 1; page <= PAGES; page += 1) {
      const a = await this.actions.checksAt(this.config.data.github, r, ref, page, o);
      found.push(...a.values);
      if (a.next === null) break;
    }
    return found;
  }

  // (A check somebody else's system runs has no steps and no log here, and says what it has to say in its own summary.)
  async ofCheck(r: GitHubRepositoryName, c: GitHubCheck | null, o: Call = {}): Promise<ReadPart[]> {
    if (c === null) return [];
    const job = c.by === "github-actions" ? await orElse(this.actions.job(this.config.data.github, r, c.id, o), null) : null;
    return failedParts([await this.part(r, { id: c.id, name: c.name, step: job === null ? null : stepOf(job), wrote: job !== null }, c.says, o)]);
  }

  private async ofRun(r: GitHubRepositoryName, run: number, o: Call): Promise<ReadPart[]> {
    const failed: GitHubJob[] = [];
    for (let page = 1; page <= PAGES; page += 1) {
      const a = await orElse(this.actions.jobsOf(this.config.data.github, r, run, page, o), { values: [], next: null, last: null, etag: null });
      failed.push(...a.values.filter((j) => hasFailed(j.conclusion)));
      if (a.next === null) break;
    }
    const read = await Promise.all(failed.slice(0, PARTS).map((j) => this.part(r, { id: j.id, name: j.name, step: stepOf(j), wrote: true }, null, o)));
    return failedParts([...read, ...failed.slice(PARTS).map((j) => ({ job: j.name, step: stepOf(j), says: [], end: [] }))]);
  }

  private async part(r: GitHubRepositoryName, j: { id: number; name: string; step: string | null; wrote: boolean }, otherwise: string | null, o: Call): Promise<ReadPart> {
    const profile = this.config.data.github;
    const [annotations, log] = await Promise.all([orElse(this.actions.annotationsOf(profile, r, j.id, o), []), j.wrote ? orElse(this.actions.logOf(profile, r, j.id, o), "", NO_LOG) : Promise.resolve("")]);
    const told = annotations.filter((a) => a.level === "failure").map(placed);
    const end = endOf(log);
    return { job: j.name, step: j.step, says: saysOf(told.length === 0 && otherwise !== null ? [otherwise] : told, end), end };
  }

  // ---- Azure DevOps -------------------------------------------------------------------------------------------------------

  // One run of a pipeline, and the newest of each on a branch.
  build(at: AzureRunAt, o: Call = {}): Promise<AzureBuild | null> {
    return orElse(this.pipelines.build(this.config.data.azure, at.organization, at.project, at.build, o), null);
  }
  newestOn(at: { organization: string; project: string; repositoryId: string; branch: string }, o: Call = {}): Promise<AzureBuild[]> {
    return this.pipelines.newestOf(this.config.data.azure, at.organization, at.project, at.repositoryId, `refs/heads/${at.branch}`, o);
  }

  // The newest run of each pipeline of one commit that was proposed: of its branch, and of its pull request -- which is tried as a
  // merge of that commit and of where it goes. (One that has not said yet what it builds is one of them.)
  async buildsOf(at: { organization: string; project: string; repositoryId: string; branch: string; number: number; commit: string }, o: Call = {}): Promise<AzureBuild[]> {
    const { organization, project, repositoryId, commit } = at;
    const [own = [], tried = []] = await Promise.all([`refs/heads/${at.branch}`, `refs/pull/${at.number}/merge`].map((ref) => this.pipelines.newestOf(this.config.data.azure, organization, project, repositoryId, ref, o)));
    const merges = new Map<string, boolean>();
    for (const built of new Set(tried.flatMap((b) => b.commit ?? []))) {
      const merge = built === commit ? null : await orElse(this.pipelines.commit(this.config.data.azure, organization, { id: repositoryId, name: repositoryId, project: { id: encodeURIComponent(project) } }, built, o), null);
      merges.set(built, built === commit || merge?.parents.includes(commit) === true);
    }
    return [...own.filter((b) => b.commit === null || b.commit === commit), ...tried.filter((b) => b.commit === null || merges.get(b.commit) === true)];
  }

  // The tasks of a run that failed, each by the job it is part of; or the jobs and stages that did, where no task says so.
  async ofBuild({ organization, project, build }: AzureRunAt, o: Call = {}): Promise<ReadPart[]> {
    const profile = this.config.data.azure;
    const parts = await orElse(this.pipelines.partsOf(profile, organization, project, build, o), []);
    const failed = parts.filter((p) => p.result === "failed");
    const tasks = failed.filter((p) => p.type === "Task");
    const which = tasks.length > 0 ? tasks : failed.filter((p) => p.type === "Job" || p.type === "Stage");
    const read = which.map(async (p, n) => {
      const end = endOf(p.log === null || n >= PARTS ? "" : await orElse(this.pipelines.logOf(profile, organization, project, build, p.log, o), "", NO_LOG));
      return { job: p.type === "Task" ? jobOf(p, parts) : p.name, step: p.type === "Task" ? p.name : null, says: saysOf(p.errors, end), end };
    });
    return failedParts(await Promise.all(read));
  }
}

// The job a task is part of.
function jobOf(task: AzurePart, parts: readonly AzurePart[]): string {
  let at: AzurePart | undefined = task;
  for (let n = 0; at !== undefined && n < 10; n += 1) {
    if (at.type === "Job") return at.name;
    const within: string | null = at.within;
    at = within === null ? undefined : parts.find((p) => p.id === within);
  }
  return task.name;
}
