// WHAT RAN ON A CHANGE THAT WAS PROPOSED (0.9.1, ADR 0069; domain/verification.ts): asked of where it runs, of exactly the commit
// that was proposed, when somebody has to know what a result comes to. What another commit came to says nothing of this one.
// Nothing is started for it, and nothing here looks again by itself: whoever asks says when they ask the next time.
import { Inject, Injectable } from "@nestjs/common";
import { splitAzureId } from "@orbit-web/contracts";
import type { AzureBuild } from "../../../infra/providers/azure-checks.api.js";
import type { GitHubCheck } from "../../../infra/providers/github-checks.api.js";
import { hasFailed, RunFailures, toldAs, type ToldFailure } from "../../automation/infrastructure/run-failures.js";
import type { Proposed, Ran, RanOn } from "../domain/verification.js";
import type { Pull } from "./outside-writes.repository.js";

// How long everything about one change may take to be asked, and of how many that failed it is asked why.
const ASKED_MS = 60_000;
const WHY = 5;

type Stands = Ran["stands"];
// (What was skipped did not run: it is none of what did.)
const onGitHub = ({ status, conclusion }: Pick<GitHubCheck, "status" | "conclusion">): Stands => {
  if (status !== "completed") return "runs";
  return hasFailed(conclusion) ? "badly" : conclusion === "success" || conclusion === "neutral" ? "well" : "stopped";
};
const onAzure = ({ result, commit }: Pick<AzureBuild, "result" | "commit">): Stands => {
  if (result === null || commit === null) return "runs";
  return result === "succeeded" ? "well" : result === "failed" || result === "partiallySucceeded" ? "badly" : "stopped";
};

const pullIn = ({ repository: r, number }: Pick<Pull, "repository" | "number">): string => (r.source === "github" ? `${r.fullName}#${number}` : `${r.fullName}!${number}`);
export const proposedIn = (p: Pull): Proposed => ({ repositoryId: p.repository.id, where: pullIn(p), branch: p.branch, commit: p.commit, files: p.files, at: p.at });
const UNTOLD: ToldFailure = { mark: null, words: null };

@Injectable()
export class ProposedChecks {
  constructor(@Inject(RunFailures) private readonly runs: RunFailures) {}

  // (What cannot be asked now is thrown, as its provider put it.)
  async of(p: Pull): Promise<RanOn> {
    const o = { signal: AbortSignal.timeout(ASKED_MS) };
    const ran = p.repository.source === "github" ? await this.checks(p, o) : await this.builds(p, o);
    return { on: proposedIn(p), ran };
  }

  private async checks({ repository: r, commit }: Pull, o: { signal: AbortSignal }): Promise<Ran[]> {
    const at = { owner: r.owner, name: r.name };
    const all = (await this.runs.checksAt(at, commit, o)).filter((c) => c.conclusion !== "skipped");
    return this.told(all, onGitHub, (c) => ({ name: c.name, said: c.conclusion ?? c.status }), async (c) => toldAs({ provider: "github", ...at, check: c.id }, await this.runs.ofCheck(at, c, o)));
  }

  private async builds({ repository: r, branch, number, commit }: Pull, o: { signal: AbortSignal }): Promise<Ran[]> {
    const at = splitAzureId(r.externalId);
    if (at === null) throw new Error(`${r.fullName} is registered by no id of Azure DevOps'`);
    const [{ organization, repositoryId }, project] = [at, r.project ?? ""];
    const all = await this.runs.buildsOf({ organization, project, repositoryId, branch, number, commit }, o);
    return this.told(all, onAzure, (b) => ({ name: b.pipelineName ?? `pipeline ${b.pipelineId}`, said: b.result ?? b.status }), async (b) => toldAs({ provider: "azure", organization, project, build: b.id }, await this.runs.ofBuild({ organization, project, build: b.id }, o)));
  }

  private async told<T>(all: readonly T[], standsOf: (x: T) => Stands, named: (x: T) => { name: string; said: string }, why: (x: T) => Promise<ToldFailure>): Promise<Ran[]> {
    const asked = new Set(all.filter((x) => standsOf(x) === "badly").slice(0, WHY));
    return Promise.all(all.map(async (x) => ({ ...named(x), stands: standsOf(x), ...(asked.has(x) ? await why(x) : UNTOLD) })));
  }
}
