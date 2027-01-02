// What ran on a change that was proposed, as GitHub and Azure DevOps answer it: of exactly its commit, each run well, badly, still
// at it or stopped -- and why, of those that failed, in the one word that is used wherever a failure has to be known again.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { AppConfig } from "../../../config/config.js";
import { AzureChecksApi } from "../../../infra/providers/azure-checks.api.js";
import { AzureDevOpsApi } from "../../../infra/providers/azure-devops.api.js";
import { GitHubChecksApi } from "../../../infra/providers/github-checks.api.js";
import { ProviderError, type ProviderAnswer, type ProviderRequest } from "../../../infra/providers/transport.js";
import { logOf } from "../../../testing/fake-github-actions.js";
import { RunFailures } from "../../automation/infrastructure/run-failures.js";
import type { Pull } from "./outside-writes.repository.js";
import { ProposedChecks } from "./proposed-checks.js";

class Provider {
  readonly asked: string[] = [];
  constructor(private readonly says: readonly (readonly [RegExp, unknown])[]) {}
  send(_profile: string, request: ProviderRequest): Promise<ProviderAnswer> {
    this.asked.push(decodeURIComponent(request.target));
    const said = this.says.find(([at]) => at.test(decodeURIComponent(request.target)))?.[1];
    if (said instanceof ProviderError) return Promise.reject(said);
    return said === undefined ? Promise.reject(new ProviderError("github", "it is not there", { problem: "not_found" })) : Promise.resolve({ status: 200, headers: new Map(), body: said, retryAfterMs: null });
  }
}
const config = { data: { github: "/github", azure: "/azure" } } as unknown as AppConfig;
const asking = (p: Provider): ProposedChecks => new ProposedChecks(new RunFailures(config, new GitHubChecksApi(p as never), new AzureChecksApi(new AzureDevOpsApi(p as never))));

const [COMMIT, OTHER, MERGE, STALE] = ["a", "b", "c", "d"].map((c) => c.repeat(40)) as [string, string, string, string];
const AT = "2027-01-04T02:10:11Z";
const GUID = "278d5cd2-584d-4b63-824a-2ba458937249";
const pull = (over: Partial<Pull> = {}): Pull => ({
  repository: { id: "r-1", source: "github", externalId: "acme/tools", fullName: "acme/tools", owner: "acme", project: null, name: "tools" }, branch: "orbit/rounds", number: 14, commit: COMMIT, files: ["freight.mjs"], at: AT, ...over,
});
const inAzure = pull({ repository: { id: "r-2", source: "azure", externalId: `Fabrikam/${GUID}`, fullName: "Fabrikam/Fiber/Web", owner: "Fabrikam", project: "Fiber", name: "Web" }, number: 7 });

describe("what ran on a change that was proposed", () => {
  const check = (id: number, name: string, conclusion: string | null): Record<string, unknown> => ({ id, name, status: conclusion === null ? "in_progress" : "completed", conclusion, head_sha: COMMIT, html_url: `https://github.com/acme/tools/runs/${id}`, started_at: AT, completed_at: AT, app: { slug: "github-actions" }, output: {} });

  test("on GitHub: the checks of its commit, and nothing that was skipped", async () => {
    const all = [check(1, "lint", "success"), check(2, "test", "failure"), check(3, "pack", null), check(4, "deploy", "skipped"), check(5, "slow", "cancelled"), check(6, "docs", "neutral")];
    const p = new Provider([
      [new RegExp(`/commits/${COMMIT}/check-runs`), { total_count: all.length, check_runs: all }],
      [/check-runs\/2\/annotations/, []],
      [/actions\/jobs\/2$/, { id: 2, name: "test", status: "completed", conclusion: "failure", steps: [{ name: "Run npm test", conclusion: "failure" }] }],
      [/actions\/jobs\/2\/logs/, logOf(AT, "Run npm test", ["✖ rounds freight to whole cents (1.84ms)"])],
    ]);
    const { on, ran } = await asking(p).of(pull());
    assert.deepEqual([on.where, on.commit, on.branch, on.repositoryId], ["acme/tools#14", COMMIT, "orbit/rounds", "r-1"]);
    assert.deepEqual(ran.map((r) => [r.name, r.stands, r.said]), [["lint", "well", "success"], ["test", "badly", "failure"], ["pack", "runs", "in_progress"], ["slow", "stopped", "cancelled"], ["docs", "well", "neutral"]]);
    assert.match(ran[1]?.words ?? "", /rounds freight to whole cents/);
    assert.match(ran[1]?.mark ?? "", /^[0-9a-f]+$/);
    assert.ok(ran.filter((r) => r.stands !== "badly").every((r) => r.mark === null && r.words === null));
  });

  test("of no more than five that failed it is asked why: the others are said to have failed", async () => {
    const all = Array.from({ length: 7 }, (_, i) => check(i + 1, `test ${i + 1}`, "failure"));
    const jobs = all.map(({ id, name }): [RegExp, unknown] => [new RegExp(`/jobs/${String(id)}$`), { id, name, status: "completed", conclusion: "failure", steps: [] }]);
    const p = new Provider([[/\/check-runs\?/, { total_count: 7, check_runs: all }], [/annotations/, []], ...jobs, [/logs/, "✖ it fails"]]);
    const { ran } = await asking(p).of(pull());
    assert.deepEqual([ran.length, ran.filter((r) => r.words !== null).length], [7, 5]);
  });

  test("who cannot be asked now is no answer", async () => {
    const away = new ProviderError("github", "GitHub did not answer", { problem: "unavailable" });
    await assert.rejects(asking(new Provider([[/check-runs/, away]])).of(pull()), { problem: "unavailable" });
  });

  const build = (id: number, name: string, commit: string | null, result: string | null, ref: string): Record<string, unknown> => ({
    id, definition: { id: id * 10, name, revision: 1, path: "\\" }, repository: { id: GUID, type: "TfsGit" }, reason: "individualCI", status: result === null ? "inProgress" : "completed", ...(result === null ? {} : { result }),
    sourceBranch: ref, ...(commit === null ? {} : { sourceVersion: commit }), queueTime: AT, lastChangedDate: AT,
  });
  const merge = (sha: string, ...parents: string[]): Record<string, unknown> => ({ commitId: sha, treeId: "e".repeat(40), parents, comment: "Merge pull request 7" });

  test("on Azure Pipelines: of its branch and of its pull request, those that built its commit, or the merge of it", async () => {
    const [BRANCH, PULL] = ["refs/heads/orbit/rounds", "refs/pull/7/merge"];
    const p = new Provider([
      [/branchName=refs\/heads\/orbit\/rounds/, { value: [build(1, "CI", COMMIT, "succeeded", BRANCH), build(2, "Nightly", OTHER, "failed", BRANCH), build(3, "Queued", null, null, BRANCH)] }],
      [/branchName=refs\/pull\/7\/merge/, { value: [build(4, "Gate", MERGE, "failed", PULL), build(5, "Old gate", STALE, "failed", PULL)] }],
      [new RegExp(`/commits/${MERGE}`), merge(MERGE, OTHER, COMMIT)],
      [new RegExp(`/commits/${STALE}`), merge(STALE, OTHER, "f".repeat(40))],
      [/builds\/4\/timeline/, { records: [{ id: "j", type: "Job", name: "Linux", result: "failed", attempt: 1, issues: [{ type: "error", message: "rounds freight failed" }] }] }],
    ]);
    const { on, ran } = await asking(p).of(inAzure);
    assert.equal(on.where, "Fabrikam/Fiber/Web!7");
    assert.deepEqual(ran.map((r) => [r.name, r.stands]), [["CI", "well"], ["Queued", "runs"], ["Gate", "badly"]]);
    assert.match(ran[2]?.words ?? "", /rounds freight failed/);
    // (Nobody asks for everybody's runs: each time it is this repository's, on one of the two.)
    assert.ok(p.asked.filter((t) => t.includes("/build/builds?")).every((t) => t.includes(`repositoryId=${GUID}`) && t.includes("branchName=refs/")), p.asked.join("\n"));
  });

  test("a merge nobody knows any more is none of its commit", async () => {
    const p = new Provider([[/branchName=refs\/heads/, { value: [] }], [/branchName=refs\/pull/, { value: [build(4, "Gate", MERGE, "failed", "refs/pull/7/merge")] }]]);
    assert.deepEqual((await asking(p).of(inAzure)).ran, []);
  });

  test("a repository that is registered by no id of its provider's is asked nothing of", async () => {
    await assert.rejects(asking(new Provider([])).of({ ...inAzure, repository: { ...inAzure.repository, externalId: "Web" } }), /by no id/);
  });
});
