// WHAT GITHUB AND AZURE DEVOPS ANSWER ABOUT WORK, read field by field: each answer here has the shape the providers'
// published types give it. A field Orbit Web decides on -- who a review is asked of, whom a work item is assigned to, which
// commit -- is there as it is documented or the answer is refused: a half-read one would say somebody has nothing to do.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { AzTransport } from "./az.transport.js";
import { AzureDevOpsApi, organizationUrl, parseAzurePullRequest, parseWorkItem, parseWorkItemType, type AzureRepository } from "./azure-devops.api.js";
import type { GhTransport } from "./gh.transport.js";
import { GitHubApi, lastPageOf, nextPageOf, parseGitHubEvent, parseGitHubIssue, parseGitHubPullRequest, parseGitHubReview } from "./github.api.js";
import { ProviderError, type ProviderAnswer, type ProviderRequest } from "./transport.js";

type Json = Record<string, unknown>;
const without = (v: Json, key: string): Json => Object.fromEntries(Object.entries(v).filter(([k]) => k !== key));

// A transport that answers each request in turn, and keeps what was asked.
class Scripted {
  readonly asked: ProviderRequest[] = [];

  constructor(private readonly answers: (Partial<ProviderAnswer> | ProviderError)[]) {}

  send(_profile: string, request: ProviderRequest): Promise<ProviderAnswer> {
    this.asked.push(request);
    const next = this.answers.shift();
    if (next === undefined) return Promise.reject(new Error(`nothing is scripted for ${request.target}`));
    return next instanceof ProviderError ? Promise.reject(next) : Promise.resolve({ status: 200, headers: new Map(), body: null, retryAfterMs: null, ...next });
  }
}

const SHA = "a".repeat(40);
const problem = (work: Promise<unknown>): Promise<string> => work.then(() => "answered", (err: unknown) => (err instanceof ProviderError ? err.problem : String(err)));

describe("GitHub's issues and pull requests", () => {
  const issue: Json = {
    number: 7,
    title: "Fix the login",
    state: "open",
    user: { id: 1, login: "ann" },
    assignees: [{ id: 2, login: "bob" }],
    milestone: { title: "v2", due_on: "2026-06-30T07:00:00Z" },
    type: { name: "Bug" },
    repository_url: "https://api.github.com/repos/acme/app",
    created_at: "2026-06-01T08:00:00Z",
    updated_at: "2026-06-02T08:00:00Z",
  };
  const side = (ref: string, repo: number | null): Json => ({ ref, sha: SHA, repo: repo === null ? null : { id: repo } });
  const pull: Json = { ...without(issue, "repository_url"), draft: false, merged_at: null, requested_reviewers: [{ id: 2, login: "bob" }], base: side("main", 10), head: side("fix", null) };

  test("an issue says who it is assigned to, where it is and what it is planned for; a pull request among the issues says it is one", () => {
    assert.deepEqual(parseGitHubIssue(issue), {
      number: 7,
      title: "Fix the login",
      open: true,
      isPullRequest: false,
      type: "Bug",
      author: "ann",
      assignees: [{ id: 2, login: "bob" }],
      milestone: { title: "v2", dueOn: "2026-06-30T07:00:00.000Z" },
      repository: { owner: "acme", name: "app" },
      createdAt: "2026-06-01T08:00:00.000Z",
      updatedAt: "2026-06-02T08:00:00.000Z",
    });
    const listed = parseGitHubIssue({ ...issue, pull_request: { url: "…" }, type: null, milestone: null, user: null });
    assert.deepEqual([listed?.isPullRequest, listed?.type, listed?.milestone, listed?.author], [true, null, null, null]);
  });

  test("without its assignees, its state or its place an issue is not read: nobody is not the same as not said", () => {
    for (const key of ["assignees", "state", "repository_url", "number", "title", "created_at"]) assert.equal(parseGitHubIssue(without(issue, key)), null, key);
    assert.equal(parseGitHubIssue({ ...issue, assignees: [{ login: "no-id" }] }), null, "somebody with no id is nobody");
    assert.equal(parseGitHubIssue({ ...issue, repository_url: "https://api.github.com/users/acme" }), null);
  });

  test("a pull request says whose review is asked for by name, its commits, and that its fork is gone", () => {
    const read = parseGitHubPullRequest(pull);
    assert.deepEqual([read?.requestedReviewers, read?.base, read?.head, read?.merged, read?.draft], [[{ id: 2, login: "bob" }], { ref: "main", sha: SHA, repositoryId: 10 }, { ref: "fix", sha: SHA, repositoryId: null }, false, false]);
    assert.equal(parseGitHubPullRequest({ ...pull, state: "closed", merged_at: "2026-06-03T00:00:00Z" })?.merged, true);
    for (const key of ["requested_reviewers", "base", "head", "state"]) assert.equal(parseGitHubPullRequest(without(pull, key)), null, key);
    assert.equal(parseGitHubPullRequest({ ...pull, base: side("main", null) }), null, "its own repository is never unknown");
    assert.equal(parseGitHubPullRequest({ ...pull, head: { ...side("fix", 10), sha: "main" } }), null, "a branch's name is no commit");
  });

  test("a review that is not submitted has no time; an event of a review's request says whose review, and who asked", () => {
    assert.deepEqual(parseGitHubReview({ user: { id: 2 }, state: "PENDING" }), { reviewerId: 2, submittedAt: null });
    assert.deepEqual(parseGitHubReview({ user: null, state: "APPROVED", submitted_at: "2026-06-03T00:00:00Z" }), { reviewerId: null, submittedAt: "2026-06-03T00:00:00.000Z" });
    assert.equal(parseGitHubReview({ user: { id: 2 } }), null);
    const asked = { event: "review_requested", created_at: "2026-06-03T01:00:00Z", requested_reviewer: { id: 2, login: "bob" }, review_requester: { id: 1, login: "ann" } };
    assert.deepEqual(parseGitHubEvent(asked), { event: "review_requested", at: "2026-06-03T01:00:00.000Z", reviewerId: 2, requestedBy: "ann" });
    assert.deepEqual(parseGitHubEvent({ ...without(asked, "requested_reviewer"), requested_team: { id: 9 } })?.reviewerId, null, "a team's request names no person");
    assert.equal(parseGitHubEvent({ event: "closed" }), null);
  });

  test("a page says which comes next and which is last, by the Link header alone; an unchanged one is none", async () => {
    const link = '<https://api.github.com/repositories/10/issues?per_page=100&page=3>; rel="next", <https://api.github.com/repositories/10/issues?per_page=100&page=9>; rel="last"';
    assert.deepEqual([nextPageOf(link), lastPageOf(link), nextPageOf(undefined)], [3, 9, null]);
    const t = new Scripted([{ body: [issue], headers: new Map([["link", link], ["etag", 'W/"x"']]) }, { status: 304 }, { body: [issue, { number: 8 }] }, { body: { message: "no list" } }]);
    const api = new GitHubApi(t as unknown as GhTransport);
    const app = { owner: "acme", name: "app" };
    const page = await api.issuesOf("/profile", app, "bob", 2, null);
    assert.deepEqual([page?.values.length, page?.next, page?.last, page?.etag], [1, 3, 9, 'W/"x"']);
    assert.equal(t.asked[0]?.target, "repos/acme/app/issues?state=open&assignee=bob&sort=created&direction=asc&per_page=100&page=2");
    assert.equal(await api.issuesOf("/profile", app, "bob", 2, 'W/"x"'), null);
    assert.equal(t.asked[1]?.etag, 'W/"x"');
    assert.equal(await problem(api.issuesOf("/profile", app, "bob", 1, null)), "invalid_answer", "one entry that cannot be read refuses the page");
    assert.equal(await problem(api.issuesOf("/profile", app, "bob", 1, null)), "invalid_answer");
  });

  test("the pull requests of a branch are those of the repository's own branch of that very name, whatever the list holds", async () => {
    // GitHub passes over a branch it cannot make out, and lists everybody's.
    const own = { ...pull, head: side("orbit/fix", 10) };
    const t = new Scripted([{ body: [own, { ...own, number: 8, state: "closed" }, { ...own, number: 9, head: side("orbit/fix", 77) }, { ...own, number: 10, head: side("orbit/fix-2", 10) }, { ...own, number: 11, head: side("orbit/fix", null) }] }, { body: [{ number: 1 }] }]);
    const api = new GitHubApi(t as unknown as GhTransport);
    const app = { owner: "acme", name: "app", id: 10 };
    assert.deepEqual((await api.pullRequestsFrom("/profile", app, "orbit/fix")).map((p) => [p.number, p.open]), [[7, true], [8, false]], "not a fork's of the same name, nor another branch's");
    assert.equal(t.asked[0]?.target, "repos/acme/app/pulls?state=all&head=acme%3Aorbit%2Ffix&sort=created&direction=desc&per_page=100");
    assert.equal(t.asked[0]?.method ?? "GET", "GET");
    assert.equal(await problem(api.pullRequestsFrom("/profile", app, "orbit/fix")), "invalid_answer");
  });

  test("a pull request is opened of one branch onto another; an answer that cannot be read does not say it was not", async () => {
    const t = new Scripted([{ status: 201, body: { ...pull, head: side("orbit/fix", 10) } }, { status: 201, body: { ok: true } }]);
    const api = new GitHubApi(t as unknown as GhTransport);
    const asked = { title: "Fix", body: "Why", head: "orbit/fix", base: "main", draft: true };
    assert.equal((await api.openPullRequest("/profile", { owner: "acme", name: "app" }, asked)).number, 7);
    assert.deepEqual([t.asked[0]?.method, t.asked[0]?.target, t.asked[0]?.body], ["POST", "repos/acme/app/pulls", asked]);
    const err = await api.openPullRequest("/profile", { owner: "acme", name: "app" }, asked).then(() => null, (e: unknown) => e as ProviderError);
    assert.deepEqual([err?.problem, err?.mayHaveHappened], ["invalid_answer", true]);
  });

  test("a name that is no repository's is refused before anything is asked", async () => {
    const t = new Scripted([]);
    assert.equal(await problem(Promise.resolve().then(() => new GitHubApi(t as unknown as GhTransport).issue("/profile", { owner: "acme", name: "../user" }, 1))), "refused");
    assert.equal(t.asked.length, 0);
  });
});

describe("Azure DevOps's work items and pull requests", () => {
  const PROJECT = "11111111-1111-4111-8111-111111111111";
  const REPOSITORY = "22222222-2222-4222-8222-222222222222";
  const ANN = "33333333-3333-4333-8333-333333333333";
  const DUE = "Microsoft.VSTS.Scheduling.DueDate";
  const fields: Json = {
    "System.WorkItemType": "Việc",
    "System.State": "Đang làm",
    "System.Title": "Báo cáo quý",
    "System.TeamProject": "Kế toán",
    "System.AssignedTo": { id: ANN.toUpperCase(), displayName: "Ann" },
    "System.CreatedBy": { id: ANN, displayName: "Ann" },
    "System.CreatedDate": "2026-06-01T08:00:00Z",
    [DUE]: "2026-06-30T00:00:00Z",
    "Microsoft.VSTS.Scheduling.Effort": 5,
  };
  const item: Json = { id: 101, rev: 4, fields };
  const pull: Json = {
    pullRequestId: 5,
    title: "Fix the login",
    status: "active",
    isDraft: true,
    targetRefName: "refs/heads/main",
    sourceRefName: "refs/heads/users/ann/fix",
    creationDate: "2026-06-01T08:00:00Z",
    createdBy: { id: ANN, displayName: "Ann" },
    repository: { id: REPOSITORY },
    lastMergeSourceCommit: { commitId: SHA.toUpperCase() },
    reviewers: [{ id: ANN, vote: 0 }, { id: PROJECT, vote: 10, hasDeclined: true, isContainer: true }],
  };

  test("a work item says who has it, its revision, its project by name, and only the dates that are dates", () => {
    const read = parseWorkItem(item);
    assert.deepEqual([read?.id, read?.revision, read?.type, read?.state, read?.project], [101, 4, "Việc", "Đang làm", "Kế toán"]);
    assert.deepEqual([read?.assignedTo, read?.createdBy, [...(read?.dates ?? [])]], [{ id: ANN, name: "Ann" }, "Ann", [[DUE, "2026-06-30T00:00:00.000Z"]]]);
    assert.equal(parseWorkItem({ ...item, fields: without(fields, "System.AssignedTo") })?.assignedTo, null, "assigned to nobody");
    assert.equal(parseWorkItem({ ...item, fields: { ...fields, "System.AssignedTo": "Ann <ann@fabrikam.example>" } }), null, "assigned to somebody the answer does not identify");
    for (const key of ["System.State", "System.TeamProject", "System.WorkItemType", "System.Title"]) assert.equal(parseWorkItem({ ...item, fields: without(fields, key) }), null, key);
  });

  test("a kind of work item gives each of its states a category, whatever the state is called", () => {
    const type = parseWorkItemType({ name: "Việc", states: [{ name: "Đang làm", category: "InProgress" }, { name: "Xong", category: "Completed" }], fieldInstances: [{ referenceName: DUE, name: "Hạn" }] });
    assert.deepEqual([[...(type?.states ?? [])], type?.fields.get(DUE)], [[["Đang làm", "InProgress"], ["Xong", "Completed"]], "Hạn"]);
    assert.equal(parseWorkItemType({ name: "Việc" }), null);
  });

  test("a pull request says each reviewer's vote, who declined and which entry is a group's; its commits are those of its last merge", () => {
    const read = parseAzurePullRequest(pull);
    assert.deepEqual([read?.base, read?.head], [{ ref: "main", sha: null }, { ref: "users/ann/fix", sha: SHA }]);
    assert.deepEqual(read?.reviewers, [{ id: ANN, vote: 0, declined: false, group: false }, { id: PROJECT, vote: 10, declined: true, group: true }]);
    assert.deepEqual([read?.draft, read?.fromFork, parseAzurePullRequest({ ...pull, forkSource: { name: "refs/heads/x" } })?.fromFork], [true, false, true]);
    assert.equal(parseAzurePullRequest(without(pull, "reviewers")), null);
    assert.equal(parseAzurePullRequest({ ...pull, reviewers: [{ id: ANN }] }), null, "a reviewer without a vote is not read as one who has not voted");
  });

  test("a project's work is asked for by its states, whatever they are called and quoted for the query", async () => {
    const t = new Scripted([{ body: { workItems: [{ id: 102 }, { id: 105 }] } }, { body: { workItems: [{ id: "102" }] } }]);
    const api = new AzureDevOpsApi(t as unknown as AzTransport);
    assert.deepEqual(await api.workItemIds("/profile", "fabrikam", PROJECT, ["Đang làm", "Won't do yet"], 101), [102, 105]);
    assert.equal(t.asked[0]?.target, `https://dev.azure.com/fabrikam/${PROJECT}/_apis/wit/wiql?$top=200&api-version=7.1`);
    assert.deepEqual(t.asked[0]?.body, { query: "SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.AssignedTo] = @Me AND [System.State] IN ('Đang làm', 'Won''t do yet') AND [System.Id] > 101 ORDER BY [System.Id]" });
    assert.equal(await problem(api.workItemIds("/profile", "fabrikam", PROJECT, ["New"], 0)), "invalid_answer");
  });

  test("a batch leaves out what the person cannot see -- as nothing, or as an entry of null -- and refuses one it cannot read", async () => {
    const t = new Scripted([{ body: { value: [item, null] } }, { body: { value: [item] } }, { body: { value: [item, { id: 7 }] } }]);
    const api = new AzureDevOpsApi(t as unknown as AzTransport);
    const ids = async (asked: number[]): Promise<number[]> => (await api.workItems("/profile", "fabrikam", asked, [DUE])).map((w) => w.id);
    assert.deepEqual([await ids([101, 7]), await ids([101, 7])], [[101], [101]]);
    assert.equal((t.asked[0]?.body as Json).errorPolicy, "omit");
    assert.equal(await problem(ids([101, 7])), "invalid_answer");
    assert.deepEqual(await ids([]), []);
    assert.equal(t.asked.length, 3, "nothing was asked about nothing");
  });

  test("a resource still in preview is asked for as such, once it said so -- and any other refusal is a refusal", async () => {
    const preview = new ProviderError("azure_devops", 'Azure DevOps refused the request (HTTP 400): The requested version "7.1" of the resource is under preview. The -preview flag must be supplied', { problem: "refused", status: 400 });
    const t = new Scripted([preview, { body: { workItems: [] } }, { body: { workItems: [] } }, { body: { value: [] } }, new ProviderError("azure_devops", "TF51005: The query references a field that does not exist", { problem: "refused", status: 400 })]);
    const api = new AzureDevOpsApi(t as unknown as AzTransport);
    const wiql = (): Promise<number[]> => api.workItemIds("/profile", "fabrikam", PROJECT, ["New"], 0);
    await wiql();
    await wiql();
    await api.workItemTypes("/profile", "fabrikam", PROJECT);
    assert.deepEqual(t.asked.map((r) => /_apis\/wit\/(\w+)\?.*api-version=(.+)$/.exec(r.target.replace("types?", "types?&"))?.slice(1)), [["wiql", "7.1"], ["wiql", "7.1-preview"], ["wiql", "7.1-preview"], ["workitemtypes", "7.1"]]);
    assert.equal(await problem(wiql()), "refused");
    assert.equal(t.asked.length, 5, "and is not asked again");
  });

  const repository: AzureRepository = { id: REPOSITORY, name: "app", project: { id: PROJECT, name: "Kế toán" }, disabled: false, defaultBranch: "main" };

  test("the pull requests of a branch are those of the repository's own branch of that very name, whatever became of them", async () => {
    const own = { ...without(pull, "reviewers"), sourceRefName: "refs/heads/orbit/fix" };
    const t = new Scripted([{ body: { value: [own, { ...own, pullRequestId: 6, status: "abandoned" }, { ...own, pullRequestId: 7, forkSource: { name: "refs/heads/orbit/fix" } }, { ...own, pullRequestId: 8, sourceRefName: "refs/heads/orbit/fix-2" }, { ...own, pullRequestId: 9, repository: { id: PROJECT } }] } }]);
    const api = new AzureDevOpsApi(t as unknown as AzTransport);
    assert.deepEqual((await api.pullRequestsFrom("/profile", "fabrikam", repository, "orbit/fix")).map((p) => [p.id, p.status]), [[5, "active"], [6, "abandoned"]]);
    assert.equal(t.asked[0]?.target, `https://dev.azure.com/fabrikam/${PROJECT}/_apis/git/repositories/${REPOSITORY}/pullrequests?searchCriteria.status=all&searchCriteria.sourceRefName=refs%2Fheads%2Forbit%2Ffix&$top=100&api-version=7.1`);
  });

  test("a pull request is opened of one branch onto another; an answer that cannot be read does not say it was not", async () => {
    const t = new Scripted([{ status: 201, body: without(pull, "reviewers") }, { status: 201, body: { pullRequestId: 5 } }]);
    const api = new AzureDevOpsApi(t as unknown as AzTransport);
    const asked = { title: "Sửa đăng nhập", description: "Vì sao", source: "orbit/fix", target: "main", draft: false };
    assert.equal((await api.openPullRequest("/profile", "fabrikam", repository, asked)).id, 5);
    assert.deepEqual([t.asked[0]?.method, t.asked[0]?.target], ["POST", `https://dev.azure.com/fabrikam/${PROJECT}/_apis/git/repositories/${REPOSITORY}/pullrequests?api-version=7.1`]);
    assert.deepEqual(t.asked[0]?.body, { sourceRefName: "refs/heads/orbit/fix", targetRefName: "refs/heads/main", title: "Sửa đăng nhập", description: "Vì sao", isDraft: false });
    const err = await api.openPullRequest("/profile", "fabrikam", repository, asked).then(() => null, (e: unknown) => e as ProviderError);
    assert.deepEqual([err?.problem, err?.mayHaveHappened], ["invalid_answer", true]);
  });

  test("a repository is asked for by its ids; what is no organization's name is refused before anything is asked", async () => {
    const t = new Scripted([{ body: { value: [pull] } }, { body: pull }]);
    const api = new AzureDevOpsApi(t as unknown as AzTransport);
    assert.equal((await api.pullRequestsOf("/profile", "fabrikam", repository, ANN, 100))[0]?.id, 5);
    assert.equal(t.asked[0]?.target, `https://dev.azure.com/fabrikam/${PROJECT}/_apis/git/repositories/${REPOSITORY}/pullrequests?searchCriteria.status=active&searchCriteria.reviewerId=${ANN}&$top=100&$skip=100&api-version=7.1`);
    assert.equal((await api.pullRequest("/profile", "fabrikam", repository, 5)).repositoryId, REPOSITORY);
    assert.throws(() => organizationUrl("fabrikam/../evil", "_apis/projects"), (err: unknown) => err instanceof ProviderError && err.problem === "refused");
  });
});
