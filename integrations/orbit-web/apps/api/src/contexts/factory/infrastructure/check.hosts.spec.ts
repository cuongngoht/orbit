// How far a look goes: through every page of a list, and no further than a list can be long. One that does not end is one
// that cannot be read: nothing is said of what was on the pages that were seen.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { AppConfig } from "../../../config/config.js";
import type { ProjectRequiredWorkflow } from "@orbit-web/contracts";
import { ProviderError } from "../../../infra/providers/transport.js";
import { CheckHosts, type LookedAt } from "./check.hosts.js";
import type { RepositoryPlace } from "./pull-request.hosts.js";

const sha = (c: string): string => c.repeat(40);
const [HEAD, BASE, MERGE, TREE] = [sha("a"), sha("b"), sha("e"), sha("7")];
const REPOSITORY = "278d5cd2-584d-4b63-824a-2ba458937249";
const ON_GITHUB: RepositoryPlace = { connector: "github", owner: "octo", project: null, repository: "one", externalId: "octo/one" };
const IN_AZURE: RepositoryPlace = { connector: "azure", owner: "fabrikam", project: "Fiber", repository: "Web", externalId: `fabrikam/${REPOSITORY}` };
const config = { data: { github: "/profiles/github", azure: "/profiles/azure" } } as unknown as AppConfig;
const signal = AbortSignal.timeout(10_000);

const required = (provider: ProjectRequiredWorkflow["provider"]): ProjectRequiredWorkflow[] => [{ provider, repositoryId: "00000000-0000-4000-8000-000000000001", workflowId: "7", name: "CI", path: null, revision: null }];
const lookedAt = (place: RepositoryPlace, providerRepository: string): LookedAt => ({ place, providerRepository, number: 5, headBranch: "feat/x", baseBranch: "main", delivered: { head: HEAD, base: BASE, tree: TREE }, required: required(place.connector === "github" ? "github_actions" : "azure_pipelines"), kept: [], mergedAs: null });

const WORKFLOW = { id: 7, name: "CI", path: ".github/workflows/ci.yml", state: "active" };
const RUN = { id: 900, workflowId: 7, name: "CI", path: ".github/workflows/ci.yml", number: 1, attempt: 1, event: "pull_request", status: "completed", conclusion: "success", headSha: HEAD, headBranch: "feat/x", repositoryId: 11, headRepositoryId: 11, createdAt: "2026-06-01T08:00:00.000Z", updatedAt: "2026-06-01T08:05:00.000Z" };
const PULL = { number: 5, open: true, merged: false, draft: false, base: { ref: "main", sha: BASE, repositoryId: 11 }, head: { ref: "feat/x", sha: HEAD, repositoryId: 11 }, mergeCommit: null };

// Two providers whose lists end after so many pages (null: never), and how often each list was asked for. Its pull request
// may be merged, as a commit of that tree (null: one that is not found).
function hosts(ends: Record<string, number>, o: { merged?: boolean; tree?: string | null } = {}): { hosts: CheckHosts; asked: Record<string, number> } {
  const asked: Record<string, number> = {};
  const mergeCommit = o.merged === true ? MERGE : null;
  const commit = async (): Promise<unknown> => {
    asked.commits = (asked.commits ?? 0) + 1;
    if (o.tree === null) throw new ProviderError("github", "Not Found", { problem: "not_found", status: 404 });
    return { sha: MERGE, tree: o.tree, parents: [BASE, HEAD] };
  };
  const page = (list: string, value: unknown) => async (): Promise<unknown> => {
    asked[list] = (asked[list] ?? 0) + 1;
    return { values: [value], next: (asked[list] ?? 0) >= (ends[list] ?? 1) ? null : `after ${asked[list]}`, last: null, etag: null };
  };
  const github = { pullRequest: async () => ({ ...PULL, open: mergeCommit === null, merged: mergeCommit !== null, mergeCommit }), pullRequestsFrom: async () => [], eventsOf: page("events", { event: "labeled", at: "2026-06-01T07:00:00.000Z" }) };
  const actions = { runsOf: page("runs", RUN), workflows: page("workflows", WORKFLOW), folder: async () => new Map(), commit };
  const azure = { repository: async () => ({ id: REPOSITORY, name: "Web", project: { id: REPOSITORY, name: "Fiber" }, disabled: false, defaultBranch: "main" }), pullRequestsFrom: async () => [{ id: 5, status: mergeCommit === null ? "active" : "completed", draft: false, base: { ref: "main", sha: BASE }, head: { ref: "feat/x", sha: HEAD }, mergeCommit }] };
  const build = { id: 501, pipelineId: 7, pipelineName: "Web", pipelineRevision: 1, repositoryId: REPOSITORY, reason: "individualCI", status: "completed", result: "succeeded", ref: "refs/heads/feat/x", commit: HEAD, queuedAt: RUN.createdAt, changedAt: RUN.updatedAt };
  const pipelines = { builds: page("builds", build), pipelines: page("pipelines", { id: 7, name: "CI", folder: "\\", revision: 1, file: null, enabled: true }), attemptOf: async () => 1, commit };
  const sources = { pushRemote: async () => ({}) };
  const git = { tips: async () => ({ defaultBranch: "main", at: new Map([["main", BASE], ["feat/x", HEAD]]) }) };
  const parts = [config, github, actions, azure, pipelines, sources, git] as unknown as ConstructorParameters<typeof CheckHosts>;
  return { hosts: new CheckHosts(...parts), asked };
}

describe("how far a delivery's checks are read", () => {
  test("a list is read to its end, and what is on its last page counts", async () => {
    const github = hosts({ runs: 3, events: 2 });
    assert.equal((await github.hosts.look(lookedAt(ON_GITHUB, "11"), { signal })).runs.length, 3);
    assert.deepEqual(github.asked, { runs: 3, events: 2 });
    const azure = hosts({ builds: 4 });
    assert.equal((await azure.hosts.look(lookedAt(IN_AZURE, REPOSITORY), { signal })).runs.length, 1, "of several of one kind, back to the one that speaks");
    assert.equal(azure.asked.builds, 5, "each of the two refs");
  });

  test("one that does not end is not read at all, and it is said which", async () => {
    const never = Number.POSITIVE_INFINITY;
    for (const [list, place, repository, why] of [
      ["runs", ON_GITHUB, "11", /^there are more runs for its commit than can be read$/],
      ["events", ON_GITHUB, "11", /^there are more events of it than can be read$/],
      ["builds", IN_AZURE, REPOSITORY, /^there are more runs of it than can be read$/],
    ] as const) {
      const h = hosts({ [list]: never });
      await assert.rejects(h.hosts.look(lookedAt(place, repository), { signal }), (err: Error) => why.test(err.message), list);
      assert.ok((h.asked[list] ?? 0) <= 20, `${list}: ${h.asked[list]}`);
    }
    await assert.rejects(hosts({ workflows: never }).hosts.workflows(ON_GITHUB, { signal }), /^Error: there are more workflows in it than can be read$/);
    await assert.rejects(hosts({ pipelines: never }).hosts.workflows(IN_AZURE, { signal }), /^Error: there are more pipelines of it than can be read$/);
  });
});

describe("what merged a delivery", () => {
  const all = [[ON_GITHUB, "11"], [IN_AZURE, REPOSITORY]] as const;

  test("is told where its files are the very ones that were verified; it is read once, and nothing is read for one that is not merged", async () => {
    for (const [place, repository] of all) {
      const at = lookedAt(place, repository);
      const mergedAs = async (tree: string | null, kept: string | null = null): Promise<[string | null, number]> => {
        const h = hosts({}, { merged: true, tree });
        const { mergedAs: as } = await h.hosts.look({ ...at, mergedAs: kept }, { signal });
        return [as, h.asked.commits ?? 0];
      };
      assert.deepEqual(await mergedAs(TREE), [MERGE, 1], place.connector);
      assert.deepEqual(await mergedAs(TREE, MERGE), [MERGE, place.connector === "github" ? 1 : 0], "known already (GitHub's is asked for what its runs were tried with)");
      assert.deepEqual(await mergedAs(sha("9")), [null, 1], "onto a branch that had moved on");
      assert.deepEqual(await mergedAs(null), [null, 1], "it is not there to be read");
      const open = hosts({});
      assert.deepEqual([(await open.hosts.look(at, { signal })).mergedAs, open.asked.commits ?? 0], [null, 0]);
    }
  });
});
