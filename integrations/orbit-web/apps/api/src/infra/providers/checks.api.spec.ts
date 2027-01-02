// WHAT GITHUB ACTIONS AND AZURE PIPELINES ANSWER ABOUT A COMMIT, read field by field: each answer here has the shape the
// providers' published types give it. Which commit, which workflow, which run, how it ended -- an answer that lacks one of
// them is refused, and never taken for a run that is not there.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { problemOf, ScriptedTransport, without, type Json } from "../../testing/scripted-transport.js";
import { AzureChecksApi, parseAzureBuild, parseAzureCommit, parseAzurePipeline } from "./azure-checks.api.js";
import { AzureDevOpsApi, type AzureRepository } from "./azure-devops.api.js";
import { GitHubChecksApi, parseGitCommit, parseGitHubRun, parseGitHubWorkflow } from "./github-checks.api.js";
import { ProviderError } from "./transport.js";

const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const TREE = "c".repeat(40);
const BLOB = "d".repeat(40);

describe("GitHub Actions", () => {
  const app = { owner: "acme", name: "app" };
  const workflow: Json = { id: 41, node_id: "W_1", name: "CI", path: ".github/workflows/ci.yml", state: "active", html_url: "https://github.com/acme/app/blob/main/.github/workflows/ci.yml" };
  const run: Json = {
    id: 9001,
    name: "CI",
    head_branch: "feat/totals",
    head_sha: HEAD,
    path: ".github/workflows/ci.yml@main",
    run_number: 12,
    run_attempt: 2,
    event: "pull_request",
    status: "completed",
    conclusion: "success",
    workflow_id: 41,
    pull_requests: [{ id: 5, number: 8 }],
    created_at: "2027-01-04T01:00:00Z",
    updated_at: "2027-01-04T01:05:00Z",
    repository: { id: 10, full_name: "acme/app" },
    head_repository: { id: 10, full_name: "acme/app" },
  };
  const commit: Json = { sha: HEAD, tree: { sha: TREE, url: "…" }, parents: [{ sha: BASE, url: "…" }], message: "Totals agree" };

  test("a workflow has its number, its file and whether it runs", () => {
    assert.deepEqual(parseGitHubWorkflow(workflow), { id: 41, name: "CI", path: ".github/workflows/ci.yml", state: "active" });
    for (const key of ["id", "name", "path", "state"]) assert.equal(parseGitHubWorkflow(without(workflow, key)), null, key);
  });

  test("a run says of which workflow it is, which try, for which commit of which repository, and how it ended", () => {
    assert.deepEqual(parseGitHubRun(run), {
      id: 9001,
      workflowId: 41,
      number: 12,
      attempt: 2,
      path: ".github/workflows/ci.yml",
      event: "pull_request",
      status: "completed",
      conclusion: "success",
      headSha: HEAD,
      headBranch: "feat/totals",
      repositoryId: 10,
      headRepositoryId: 10,
      createdAt: "2027-01-04T01:00:00.000Z",
      updatedAt: "2027-01-04T01:05:00.000Z",
    });
    for (const key of ["id", "workflow_id", "run_number", "event", "status", "head_sha", "repository", "created_at", "updated_at"]) assert.equal(parseGitHubRun(without(run, key)), null, key);
    assert.equal(parseGitHubRun({ ...run, head_sha: "main" }), null, "a branch's name is no commit");
    const waits = parseGitHubRun({ ...without(run, "run_attempt"), status: "queued", conclusion: null, head_branch: null, head_repository: null });
    assert.deepEqual([waits?.attempt, waits?.conclusion, waits?.headBranch, waits?.headRepositoryId], [1, null, null, null], "its fork is gone, and it never started again");
  });

  test("a commit has its tree and what it was made on, in order", () => {
    assert.deepEqual(parseGitCommit(commit), { sha: HEAD, tree: TREE, parents: [BASE] });
    assert.deepEqual(parseGitCommit({ ...commit, parents: [] })?.parents, []);
    for (const key of ["sha", "tree", "parents"]) assert.equal(parseGitCommit(without(commit, key)), null, key);
    assert.equal(parseGitCommit({ ...commit, parents: [{ sha: BASE }, {}] }), null, "one that is not said is not left out");
  });

  test("runs are asked for by the commit, page by page; one that cannot be read refuses the page", async () => {
    const t = new ScriptedTransport([
      { body: { total_count: 101, workflow_runs: [run] }, headers: new Map([["link", '<https://api.github.com/repositories/10/actions/runs?head_sha=a&per_page=100&page=2>; rel="next", <https://api.github.com/repositories/10/actions/runs?head_sha=a&per_page=100&page=2>; rel="last"']]) },
      { body: { total_count: 101, workflow_runs: [run, without(run, "head_sha")] } },
      { body: { total_count: 0 } },
    ]);
    const api = new GitHubChecksApi(t.github);
    const first = await api.runsOf("/profile", app, HEAD, 1);
    assert.deepEqual([first.values.map((r) => r.id), first.next], [[9001], 2]);
    assert.equal(await problemOf(api.runsOf("/profile", app, HEAD, 2)), "invalid_answer");
    assert.equal(await problemOf(api.runsOf("/profile", app, HEAD, 1)), "invalid_answer", "an answer without its list says nothing of runs");
    t.askedFor([1, 2, 1].map((page) => `repos/acme/app/actions/runs?head_sha=${HEAD}&per_page=100&page=${page}`));
  });

  test("a file's version is the id of its content; one that is not there has none, and one that cannot be read is no such answer", async () => {
    const gone = (): ProviderError => new ProviderError("github", "Not Found", { problem: "not_found", status: 404 });
    const file: Json = { type: "file", path: ".github/workflows/ci.yml", sha: BLOB };
    const t = new ScriptedTransport([{ body: file }, gone(), new ProviderError("github", "Server Error", { problem: "unavailable", status: 502 }), { body: { message: "?" } }, { body: [file, { type: "dir", path: ".github/workflows/lib", sha: TREE }] }, gone()]);
    const api = new GitHubChecksApi(t.github);
    const at = (): Promise<string | null> => api.blobAt("/profile", app, ".github/workflows/ci.yml", HEAD);
    assert.equal(await at(), BLOB);
    assert.equal(await at(), null);
    assert.equal(await problemOf(at()), "unavailable");
    assert.equal(await problemOf(at()), "invalid_answer");
    assert.deepEqual([...(await api.folder("/profile", app, ".github/workflows"))], [[".github/workflows/ci.yml", BLOB], [".github/workflows/lib", TREE]]);
    assert.equal((await api.folder("/profile", app, ".github/workflows")).size, 0);
    assert.deepEqual([t.asked[0]?.target, t.asked[4]?.target], [`repos/acme/app/contents/.github/workflows/ci.yml?ref=${HEAD}`, "repos/acme/app/contents/.github/workflows"]);
  });

  test("the commit that answers is the one that was asked for; every question here is a read", async () => {
    const t = new ScriptedTransport([{ body: commit }, { body: { ...commit, sha: BASE } }, { body: { total_count: 1, workflows: [workflow] } }]);
    const api = new GitHubChecksApi(t.github);
    assert.equal((await api.commit("/profile", app, HEAD)).tree, TREE);
    assert.equal(await problemOf(api.commit("/profile", app, HEAD)), "invalid_answer");
    assert.deepEqual((await api.workflows("/profile", app, 1)).values.map((w) => w.id), [41]);
    t.askedFor([`repos/acme/app/git/commits/${HEAD}`, `repos/acme/app/git/commits/${HEAD}`, "repos/acme/app/actions/workflows?per_page=100&page=1"]);
    assert.ok(t.asked.every((r) => r.method === undefined && r.body === undefined));
  });
});

describe("Azure Pipelines", () => {
  const PROJECT = "eb6e4656-77fc-42a1-9181-4c6d8e9da5d1";
  const REPOSITORY = "278d5cd2-584d-4b63-824a-2ba458937249";
  const repository: AzureRepository = { id: REPOSITORY, name: "app", project: { id: PROJECT, name: "Kế toán" }, disabled: false, defaultBranch: "main" };
  const at = (path: string): string => `https://dev.azure.com/fabrikam/${PROJECT}/_apis/${path}`;
  const pipeline: Json = { id: 11, name: "Build", path: "\\Release", revision: 4, type: "build", queueStatus: "enabled", process: { yamlFilename: "/azure-pipelines.yml", type: 2 } };
  const build: Json = {
    id: 501,
    buildNumber: "20270104.1",
    status: "completed",
    result: "succeeded",
    queueTime: "2027-01-04T01:00:00.1234567Z",
    startTime: "2027-01-04T01:00:05Z",
    finishTime: "2027-01-04T01:05:00Z",
    lastChangedDate: "2027-01-04T01:05:01.5Z",
    definition: { id: 11, name: "Build", revision: 4 },
    sourceBranch: "refs/pull/8/merge",
    sourceVersion: HEAD,
    reason: "pullRequest",
    repository: { id: REPOSITORY.toUpperCase(), type: "TfsGit" },
  };
  const commit: Json = { commitId: HEAD, treeId: TREE, parents: [BASE], comment: "Totals agree" };

  test("a pipeline has its number, the version of its settings, and the file it is written in if there is one", () => {
    assert.deepEqual(parseAzurePipeline(pipeline), { id: 11, name: "Build", folder: "\\Release", revision: 4, file: "azure-pipelines.yml", enabled: true });
    assert.deepEqual([parseAzurePipeline({ ...pipeline, process: { type: 1, phases: [] } })?.file, parseAzurePipeline({ ...pipeline, queueStatus: "paused" })?.enabled], [null, false]);
    for (const key of ["id", "name", "revision"]) assert.equal(parseAzurePipeline(without(pipeline, key)), null, key);
  });

  test("a run says of which pipeline it is, which commit it built and for which ref, and how it ended", () => {
    assert.deepEqual(parseAzureBuild(build), {
      id: 501,
      pipelineId: 11,
      pipelineName: "Build",
      pipelineRevision: 4,
      repositoryId: REPOSITORY,
      reason: "pullRequest",
      status: "completed",
      result: "succeeded",
      ref: "refs/pull/8/merge",
      commit: HEAD,
      queuedAt: "2027-01-04T01:00:00.123Z",
      changedAt: "2027-01-04T01:05:01.500Z",
    });
    for (const key of ["id", "definition", "repository", "reason", "status", "queueTime"]) assert.equal(parseAzureBuild(without(build, key)), null, key);
    const waits = parseAzureBuild({ ...without(without(without(without(build, "lastChangedDate"), "finishTime"), "startTime"), "sourceVersion"), status: "notStarted", result: "none" });
    assert.deepEqual([waits?.result, waits?.commit, waits?.changedAt], [null, null, "2027-01-04T01:00:00.123Z"], "none is no result, and nothing changed since it was queued");
  });

  test("a commit has its tree and what it was made on, in order", () => {
    assert.deepEqual(parseAzureCommit(commit), { sha: HEAD, tree: TREE, parents: [BASE] });
    for (const key of ["commitId", "treeId", "parents"]) assert.equal(parseAzureCommit(without(commit, key)), null, key);
  });

  test("the runs of one ref are those of this very repository, and a resource still in preview is asked for as such", async () => {
    const preview = new ProviderError("azure_devops", 'The requested version "7.1" of the resource is under preview. The -preview flag must be supplied', { problem: "refused", status: 400 });
    const t = new ScriptedTransport([preview, { body: { count: 2, value: [build, { ...build, id: 502, repository: { id: PROJECT } }] }, headers: new Map([["x-ms-continuationtoken", "2026-06-01"]]) }, { body: { value: [without(build, "definition")] } }]);
    const api = new AzureChecksApi(new AzureDevOpsApi(t.azure));
    const asks = (after: string | null): ReturnType<AzureChecksApi["builds"]> => api.builds("/profile", "fabrikam", repository, ["11", "12"], "refs/heads/feat/totals", after);
    const first = await asks(null);
    assert.deepEqual([first.values.map((b) => b.id), first.next], [[501], "2026-06-01"], "and what the next page is asked with");
    assert.equal(await problemOf(asks(first.next)), "invalid_answer");
    const path = at(`build/builds?definitions=11%2C12&repositoryId=${REPOSITORY}&repositoryType=TfsGit&branchName=refs%2Fheads%2Ffeat%2Ftotals&queryOrder=queueTimeDescending&$top=100`);
    t.askedFor([`${path}&api-version=7.1`, `${path}&api-version=7.1-preview`, `${path}&continuationToken=2026-06-01&api-version=7.1-preview`]);
  });

  test("a run is at the greatest try any of its parts is at, and at its first while none has begun", async () => {
    const record = (attempt: number): Json => ({ id: PROJECT, type: "Job", attempt, state: "completed" });
    const t = new ScriptedTransport([{ body: { records: [record(1), record(3), record(2)] } }, { status: 204 }, { body: { records: [] } }]);
    const api = new AzureChecksApi(new AzureDevOpsApi(t.azure));
    assert.deepEqual([await api.attemptOf("/profile", "fabrikam", repository, 501), await api.attemptOf("/profile", "fabrikam", repository, 502), await api.attemptOf("/profile", "fabrikam", repository, 503)], [3, 1, 1]);
    assert.equal(t.asked[0]?.target, at("build/builds/501/timeline?api-version=7.1"));
  });

  test("pipelines come page by page, one as it was at a version, and a file's version is the id of its content", async () => {
    const gone = new ProviderError("azure_devops", "TF401174: The item could not be found", { problem: "not_found", status: 404 });
    const t = new ScriptedTransport([
      { body: { value: [pipeline] }, headers: new Map([["x-ms-continuationtoken", "next page"]]) },
      { body: { value: [] } },
      { body: pipeline },
      { body: { ...pipeline, revision: 5 } },
      { body: { objectId: BLOB, gitObjectType: "blob", path: "/azure-pipelines.yml" } },
      gone,
      { body: commit },
      { body: { ...commit, commitId: BASE } },
    ]);
    const api = new AzureChecksApi(new AzureDevOpsApi(t.azure));
    const first = await api.pipelines("/profile", "fabrikam", repository, null);
    assert.deepEqual([first.values.map((p) => p.id), first.next], [[11], "next page"]);
    assert.equal((await api.pipelines("/profile", "fabrikam", repository, first.next)).next, null);
    assert.match(t.asked[1]?.target ?? "", /&continuationToken=next%20page&/);
    assert.equal((await api.pipeline("/profile", "fabrikam", repository, 11, 4)).revision, 4);
    assert.equal(await problemOf(api.pipeline("/profile", "fabrikam", repository, 11, 4)), "invalid_answer", "another version than the one that was asked for");
    assert.equal(await api.blobAt("/profile", "fabrikam", repository, "azure-pipelines.yml", { commit: HEAD }), BLOB);
    assert.equal(await api.blobAt("/profile", "fabrikam", repository, "azure-pipelines.yml", { branch: "main" }), null);
    assert.equal(t.asked[4]?.target, at(`git/repositories/${REPOSITORY}/items?path=%2Fazure-pipelines.yml&versionDescriptor.version=${HEAD}&versionDescriptor.versionType=commit&$format=json&api-version=7.1`));
    assert.equal((await api.commit("/profile", "fabrikam", repository, HEAD)).tree, TREE);
    assert.equal(await problemOf(api.commit("/profile", "fabrikam", repository, HEAD)), "invalid_answer");
    assert.ok(t.asked.every((r) => r.method === undefined && r.body === undefined), "every question here is a read");
  });
});
