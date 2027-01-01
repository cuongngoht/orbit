// What GitHub's and Azure DevOps's events say, in the one language for both. The bodies hold the fields the providers send, by
// their own names and in their own shapes (GitHub's as its published example payloads have them; Azure DevOps's as its
// service hooks' documentation shows them, in the older and the newer form where there are two) -- and nothing else of them.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { areaOf, inKey, newsOf, type ProviderNews } from "./provider-news.js";

const SHA = "ec26c3e57ca3a959ca5aad62de7213c562f8c821";
const LATER = "5779607b49aab1200488439f02372c57b4f75444";
const REPOSITORY = { id: 186853002, name: "tools", full_name: "acme/tools", owner: { login: "acme" } };
const SENDER = { login: "lan-t", type: "User" };

const issue = (action: string, over: Record<string, unknown> = {}, beside: Record<string, unknown> = {}): ProviderNews | null =>
  newsOf("github", "issues", {
    action, repository: REPOSITORY, sender: SENDER, ...beside,
    issue: { number: 12, title: "Parcels go missing", state: "open", html_url: "https://github.com/acme/tools/issues/12", user: { login: "minh" }, assignees: [], labels: [], created_at: "2026-12-01T08:00:00Z", updated_at: "2026-12-02T09:30:00Z", closed_at: null, ...over },
  });
const pull = (action: string, over: Record<string, unknown> = {}, event = "pull_request", beside: Record<string, unknown> = {}): ProviderNews | null =>
  newsOf("github", event, {
    action, number: 7, repository: REPOSITORY, sender: SENDER, ...beside,
    pull_request: {
      number: 7, title: "Count parcels twice", state: "open", draft: false, merged: false, user: { login: "minh" }, assignees: [], requested_reviewers: [], requested_teams: [], labels: [{ name: "parcels" }],
      head: { ref: "count-twice", sha: SHA, repo: { id: REPOSITORY.id, fork: false } }, base: { ref: "main", sha: LATER, repo: { id: REPOSITORY.id } }, created_at: "2026-12-01T08:00:00Z", updated_at: "2026-12-02T09:30:00Z", closed_at: null, ...over,
    },
  });
const check = (conclusion: string | null, over: Record<string, unknown> = {}, action = "completed"): ProviderNews | null =>
  newsOf("github", "check_run", { action, repository: REPOSITORY, sender: SENDER, check_run: { id: 501, name: "unit tests", head_sha: SHA, status: "completed", conclusion, started_at: "2026-12-02T09:00:00Z", completed_at: "2026-12-02T09:10:00Z", check_suite: { head_branch: "main" }, pull_requests: [{ number: 7 }], ...over } });
const workflow = (conclusion: string | null, over: Record<string, unknown> = {}, action = "completed"): ProviderNews | null =>
  newsOf("github", "workflow_run", { action, repository: REPOSITORY, sender: SENDER, workflow: { id: 88, name: "CI" }, workflow_run: { id: 900, name: "CI", workflow_id: 88, head_branch: "main", head_sha: SHA, conclusion, updated_at: "2026-12-02T09:10:00Z", head_repository: { id: REPOSITORY.id }, pull_requests: [], ...over } });

describe("what GitHub says of an issue", () => {
  it("names it by its repository's own number, and says all there is to know of it in plain words", () => {
    assert.deepEqual(issue("opened", { assignees: [{ login: "binh-bot" }], labels: [{ name: "bug" }, { name: "ưu tiên" }], type: { name: "Bug" } }), {
      kind: "issue", thing: "github:issue:186853002:12", says: ["opened", "assigned", "labelled"], at: "2026-12-02T09:30:00.000Z", place: { owner: "acme", project: null, projectId: null, repository: "tools", repositoryId: "186853002" }, number: 12, name: null,
      title: "Parcels go missing", url: "https://github.com/acme/tools/issues/12", type: "Bug", state: "open", open: true, labels: ["bug", "ưu tiên"], assignees: ["binh-bot"], reviewers: [], author: "minh", by: "lan-t", priority: null, severity: null,
      branch: null, base: null, commit: null, draft: null, fork: null, review: null, pulls: [], since: "2026-12-01T08:00:00.000Z", stateSince: null,
    });
  });
  it("says what happened, and of what nobody looks for only how it stands", () => {
    const says = (action: string, over = {}): unknown => issue(action, over)?.says;
    const given = { assignees: [{ login: "binh-bot" }], labels: [{ name: "bug" }] };
    assert.deepEqual([says("opened"), says("assigned", given), says("labeled", given), says("reopened", given), says("closed", { state: "closed" })], [["opened"], ["assigned"], ["labelled"], ["reopened", "assigned", "labelled"], ["closed"]]);
    assert.deepEqual([says("edited", given), says("unassigned"), says("unlabeled"), says("milestoned"), says("something_new")], [[], [], [], [], []]);
  });
  it("one that is deleted or moved away is over, from when that was told", () => {
    for (const action of ["deleted", "transferred"]) {
      const gone = issue(action);
      assert.deepEqual([gone?.says, gone?.state, gone?.open, gone?.at], [["closed"], action, false, null]);
    }
  });
  it("is no news where the body does not say which issue of which repository, or how it stands", () => {
    assert.equal(issue("opened", { number: "12" }), null);
    assert.equal(issue("opened", { state: undefined }), null);
    assert.equal(issue("opened", {}, { repository: { ...REPOSITORY, id: 0 } }), null);
    assert.equal(issue("opened", {}, { repository: { ...REPOSITORY, full_name: "tools" } }), null);
    for (const body of [null, 7, "x", [], {}]) assert.equal(newsOf("github", "issues", body), null);
    assert.equal(newsOf("github", "constructor", { action: "opened" }), null);
    assert.equal(newsOf("github", "push", { repository: REPOSITORY }), null);
  });
  it("keeps what an outsider wrote as one line of text, with an end, and no address they gave", () => {
    const long = issue("opened", { title: `a\u0000b\nc\u202e ${"x".repeat(2_000)}\ud83d`, html_url: "javascript:alert(1)", labels: [{ name: "l".repeat(900) }, { name: 7 }, null], user: { login: " " } });
    assert.equal(long?.title.startsWith("a b c"), true);
    assert.equal(long?.title.length, 300);
    assert.equal(long?.url, "https://github.com/acme/tools/issues/12");
    assert.deepEqual([long?.labels.length, long?.labels[0]?.length, long?.author], [1, 100, null]);
  });
  it("is never more than is kept of an event, whatever was written everywhere", () => {
    const w = (n: number): string => "\u{1F4E6}".repeat(n);
    const many = (key: string): unknown[] => Array.from({ length: 300 }, (_, i) => ({ [key]: `${i}${w(200)}` }));
    const most = pull("opened", { title: w(900), user: { login: w(900) }, assignees: many("login"), requested_reviewers: many("login"), requested_teams: many("slug"), labels: many("name"), head: { ref: w(900), sha: SHA, repo: { id: 1 } }, base: { ref: w(900) } }, "pull_request", {
      repository: { ...REPOSITORY, full_name: `${w(40)}/${w(50)}` }, sender: { login: w(900) },
    });
    assert.deepEqual([most?.assignees.length, most?.reviewers.length, most?.labels.length], [20, 20, 40]);
    assert.ok(Buffer.byteLength(JSON.stringify(most)) < 65_536, String(Buffer.byteLength(JSON.stringify(most))));
  });
});

describe("what GitHub says of a pull request", () => {
  const asked = { requested_reviewers: [{ login: "binh-bot" }], requested_teams: [{ slug: "reviewers" }] };
  it("says whose review is asked for, also of a new commit while it still is", () => {
    assert.deepEqual(pull("opened")?.says, ["opened"]);
    assert.deepEqual([pull("opened", asked)?.says, pull("ready_for_review", asked)?.says, pull("reopened", asked)?.says], [["opened", "review_requested"], ["opened", "review_requested"], ["opened", "review_requested"]]);
    assert.deepEqual([pull("synchronize", asked)?.says, pull("synchronize")?.says, pull("review_requested", asked)?.says], [["updated", "review_requested"], ["updated"], ["review_requested"]]);
    assert.deepEqual([pull("review_request_removed")?.says, pull("converted_to_draft", { draft: true })?.says], [[], []]);
    assert.deepEqual(pull("opened", asked)?.reviewers, ["binh-bot", "reviewers"]);
  });
  it("says its branches and its commit, and whether it comes from somebody's fork", () => {
    const p = pull("opened");
    assert.deepEqual([p?.thing, p?.branch, p?.base, p?.commit, p?.fork, p?.draft, p?.url], ["github:pull:186853002:7", "count-twice", "main", SHA, false, false, "https://github.com/acme/tools/pull/7"]);
    assert.equal(pull("opened", { head: { ref: "main", sha: SHA, repo: { id: 99, fork: true } } })?.fork, true);
    assert.equal(pull("opened", { head: { ref: "main", sha: SHA, repo: null } })?.fork, true, "a fork that is gone is one");
    assert.equal(pull("opened", { head: { ref: "main", sha: "not a commit", repo: { id: REPOSITORY.id } } })?.commit, null);
  });
  it("one that is closed or merged is over, whatever else its event tells", () => {
    assert.deepEqual([pull("closed", { state: "closed", merged: true })?.state, pull("closed", { state: "closed", merged: true })?.says], ["merged", ["closed"]]);
    assert.deepEqual([pull("labeled", { state: "closed" })?.open, pull("labeled", { state: "closed" })?.says], [false, ["closed"]]);
  });
  it("a review that asks for changes is told by its own id; any other review says only how the request stands", () => {
    const review = (state: string, action = "submitted", over = {}): ProviderNews | null => pull(action, over, "pull_request_review", { review: { id: 237895671, state, submitted_at: "2026-12-02T10:00:00Z", user: { login: "vy" } } });
    assert.deepEqual([review("changes_requested")?.says, review("changes_requested")?.review, review("changes_requested")?.by, review("changes_requested")?.thing], [["changes_requested"], "237895671", "vy", "github:pull:186853002:7"]);
    assert.deepEqual([review("approved")?.says, review("commented")?.says, review("changes_requested", "dismissed")?.says], [[], [], []]);
    assert.deepEqual(review("changes_requested", "submitted", { state: "closed" })?.says, ["closed"]);
  });
});

describe("what GitHub says of a check and of a workflow", () => {
  it("is news once there is a result, and only where that is one", () => {
    assert.deepEqual(["failure", "timed_out", "startup_failure"].map((c) => check(c)?.says), [["failed"], ["failed"], ["failed"]]);
    assert.deepEqual([check("success")?.says, check("success")?.open, check("failure")?.open], [["passed"], false, true]);
    for (const c of ["cancelled", "skipped", "neutral", "stale", "action_required", null]) assert.equal(check(c), null, String(c));
    assert.equal(check("failure", {}, "rerequested"), null);
    assert.deepEqual([workflow("failure")?.says, workflow("success")?.says, workflow("cancelled"), workflow(null, {}, "requested")], [["failed"], ["passed"], null, null]);
  });
  it("is one thing by its name and the branch it ran on, and about one commit", () => {
    const c = check("failure");
    assert.deepEqual([c?.thing, c?.name, c?.branch, c?.commit, c?.pulls, c?.url], ["github:check:186853002:main:unit tests", "unit tests", "main", SHA, [7], "https://github.com/acme/tools/runs/501"]);
    assert.equal(check("failure", { check_suite: { head_branch: null } })?.thing, `github:check:186853002:@${SHA}:unit tests`, "a fork's check says no branch");
    const w = workflow("failure");
    assert.deepEqual([w?.thing, w?.name, w?.fork, w?.url], ["github:workflow:186853002:main:88", "CI", false, "https://github.com/acme/tools/actions/runs/900"]);
    assert.equal(workflow("failure", { head_repository: { id: 99 } })?.thing, "github:workflow:186853002:main@99:88", "a fork's main is not this repository's");
  });
  it("names of any length make keys that fit, and no two the same", () => {
    const [a, b] = ["a", "b"].map((x) => inKey(`${"same ".repeat(60)}${x}`));
    assert.notEqual(a, b);
    assert.deepEqual([a?.length, inKey("unit tests")], [80, "unit tests"]);
    assert.ok((check("failure", { name: "n".repeat(3_000), check_suite: { head_branch: "b".repeat(250) } })?.thing.length ?? 999) <= 200);
  });
});

// ---- Azure DevOps ------------------------------------------------------------------------------------------------------------

const PROJECT = "be9b3917-87e6-42a4-a549-2bc06a7a878f";
const LOGISTICS = "4bc14d40-c903-45e2-872e-0462c7748079";
const CONTAINERS = { collection: { id: "c12d0eb8-e382-443b-9f9c-c52cba5014c2" }, account: { id: "f844ec47-a9db-4511-8281-8b63f4eaf94e" }, project: { id: PROJECT } };
const BINH = { displayName: "Bình Trần", uniqueName: "binh@fabrikam.com", id: "b1" };
const MINH = { displayName: "Minh Lê", uniqueName: "minh@fabrikam.com", id: "m1" };
const AT = "2026-12-02T09:30:00.123Z";

const fieldsOf = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  "System.TeamProject": "fiber", "System.WorkItemType": "Bug", "System.State": "New", "System.Title": "Parcels go missing", "System.CreatedDate": "2026-12-01T08:00:00Z", "System.CreatedBy": MINH, "System.ChangedDate": AT, "System.ChangedBy": MINH,
  "Microsoft.VSTS.Common.Priority": 1, "Microsoft.VSTS.Common.Severity": "2 - High", "Microsoft.VSTS.Common.StateChangeDate": "2026-12-01T08:00:00Z", ...over,
});
const item = (what: string, over: Record<string, unknown> = {}): ProviderNews | null =>
  newsOf("azure_devops", `workitem.${what}`, { eventType: `workitem.${what}`, createdDate: "2026-12-02T09:31:00Z", resourceContainers: CONTAINERS, resource: { id: 1234, rev: 1, fields: fieldsOf(over), url: "https://dev.azure.com/Fabrikam/_apis/wit/workItems/1234" } });
// What an update says: each field it changed with what it was and is, and the whole of the item as it is now.
const updated = (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, over: Record<string, unknown> = {}, resource: Record<string, unknown> = {}): ProviderNews | null =>
  newsOf("azure_devops", "workitem.updated", {
    eventType: "workitem.updated", createdDate: "2026-12-02T09:31:00Z", resourceContainers: CONTAINERS,
    resource: { id: 2, workItemId: 1234, rev: 2, fields: changes, url: "https://dev.azure.com/Fabrikam/_apis/wit/workItems/1234/updates/2", revision: { id: 1234, rev: 2, fields: fieldsOf(over), url: "https://dev.azure.com/Fabrikam/_apis/wit/workItems/1234/revisions/2" }, ...resource },
  });

describe("what Azure DevOps says of a work item", () => {
  it("names it by its organization and its number, whatever its fields are called", () => {
    const n = item("created", { "System.AssignedTo": BINH, "System.Tags": "parcels; ưu tiên" });
    assert.deepEqual([n?.kind, n?.thing, n?.says, n?.number, n?.type, n?.state, n?.open], ["work_item", "azure:work_item:fabrikam:1234", ["opened", "assigned"], 1234, "Bug", "New", true]);
    assert.deepEqual(n?.place, { owner: "Fabrikam", project: "fiber", projectId: PROJECT, repository: null, repositoryId: null });
    assert.deepEqual([n?.assignees, n?.author, n?.by, n?.labels, n?.priority, n?.severity, n?.url, n?.at, n?.since], [["Bình Trần", "binh@fabrikam.com"], "Minh Lê", "Minh Lê", ["parcels", "ưu tiên"], 1, "2 - High", "https://dev.azure.com/Fabrikam/fiber/_workitems/edit/1234", AT, "2026-12-01T08:00:00.000Z"]);
    assert.deepEqual(item("created")?.says, ["opened"]);
  });
  it("reads somebody's name and address from one text too, as older events say them, and the older address of an organization", () => {
    const n = newsOf("azure_devops", "workitem.created", { resource: { id: 5, fields: fieldsOf({ "System.AssignedTo": "Bình Trần <binh@fabrikam.com>" }), url: "http://fabrikam-fiber-inc.visualstudio.com/DefaultCollection/_apis/wit/workItems/5" } });
    assert.deepEqual([n?.assignees, n?.thing], [["Bình Trần", "binh@fabrikam.com"], "azure:work_item:fabrikam-fiber-inc:5"]);
  });
  it("an update says which of it changed, and a new title says nothing anybody looks for", () => {
    const state = updated({ "System.State": { oldValue: "New", newValue: "Active" }, "System.ChangedDate": { oldValue: "2026-12-01T08:00:00Z", newValue: AT } }, { "System.State": "Active" });
    assert.deepEqual([state?.says, state?.state, state?.number, state?.at], [["changed"], "Active", 1234, AT]);
    assert.deepEqual(updated({ "System.AssignedTo": { newValue: BINH } }, { "System.AssignedTo": BINH })?.says, ["assigned"]);
    assert.deepEqual(updated({ "System.AssignedTo": { oldValue: MINH, newValue: BINH } })?.assignees, ["Bình Trần", "binh@fabrikam.com"]);
    assert.deepEqual(updated({ "System.AssignedTo": { oldValue: BINH } })?.says, [], "nobody has it now");
    assert.deepEqual(updated({ "System.AssignedTo": { oldValue: BINH } })?.assignees, []);
    assert.deepEqual(updated({ "System.Title": { oldValue: "Parcels", newValue: "Parcels go missing" } })?.says, []);
  });
  it("one that is done is over, by the usual words for it or by the day it closed, and back again is reopened", () => {
    const closing = { "System.State": { oldValue: "Active", newValue: "Closed" }, "Microsoft.VSTS.Common.ClosedDate": { newValue: AT }, "Microsoft.VSTS.Common.StateChangeDate": { oldValue: "2026-12-01T08:00:00Z", newValue: AT } };
    assert.deepEqual([updated(closing)?.says, updated(closing)?.open], [["changed", "closed"], false]);
    const shipped = { ...closing, "System.State": { oldValue: "Active", newValue: "Đã giao" } };
    assert.deepEqual([updated(shipped)?.says, updated(shipped)?.open], [["changed", "closed"], false], "a project's own word for it");
    const back = { "System.State": { oldValue: "Đã giao", newValue: "Active" }, "Microsoft.VSTS.Common.ClosedDate": { oldValue: AT }, "Microsoft.VSTS.Common.StateChangeDate": { oldValue: AT, newValue: "2026-12-03T08:00:00Z" } };
    assert.deepEqual([updated(back, { "System.AssignedTo": BINH })?.says, updated(back)?.open], [["changed", "reopened", "assigned"], true]);
    assert.deepEqual(updated({ "System.State": { oldValue: "Done", newValue: "Committed" } })?.says, ["changed", "reopened"], "by its words alone");
    // A process that leaves the day it closed on an item that is at work again: it is at work, and was before this.
    const kept = { "Microsoft.VSTS.Common.ClosedDate": "2026-11-01T08:00:00Z" };
    const on = { "System.State": { oldValue: "Active", newValue: "Resolved" }, "Microsoft.VSTS.Common.StateChangeDate": { oldValue: "2026-12-01T08:00:00Z", newValue: AT } };
    assert.deepEqual([updated(on, kept)?.says, updated(on, kept)?.open], [["changed"], true]);
  });
  it("one that is deleted is over, and restored it is there again; a comment says how it stands", () => {
    assert.deepEqual([item("deleted")?.says, item("deleted")?.state, item("deleted")?.open, item("deleted")?.at], [["closed"], "deleted", false, "2026-12-02T09:31:00.000Z"]);
    assert.deepEqual([item("restored", { "System.AssignedTo": BINH })?.says, item("commented")?.says], [["reopened", "assigned"], []]);
  });
  it("is no news where nothing says which organization or which item", () => {
    assert.equal(updated({}, {}, { url: "https://tfs.local/tfs/_apis/wit/workItems/1234/updates/2" }), null);
    assert.equal(newsOf("azure_devops", "workitem.created", { resource: { fields: fieldsOf(), url: "https://dev.azure.com/Fabrikam/_apis" } }), null);
    assert.equal(updated({}, {}, { workItemId: 0 })?.number, 1234, "its own revision says it");
    assert.equal(newsOf("azure_devops", "workitem.linked", { resource: {} }), null);
  });
});

describe("what Azure DevOps says of a pull request and of a build", () => {
  const request = (what: string, over: Record<string, unknown> = {}): ProviderNews | null =>
    newsOf("azure_devops", `git.pullrequest.${what}`, {
      createdDate: AT, resourceContainers: CONTAINERS,
      resource: {
        repository: { id: LOGISTICS, name: "logistics", url: `https://dev.azure.com/Fabrikam/_apis/git/repositories/${LOGISTICS}`, project: { id: PROJECT, name: "fiber" } }, pullRequestId: 34, status: "active", createdBy: MINH, creationDate: "2026-12-01T08:00:00Z", title: "Count parcels twice",
        sourceRefName: "refs/heads/count-twice", targetRefName: "refs/heads/main", lastMergeSourceCommit: { commitId: SHA }, reviewers: [], isDraft: false, ...over,
      },
    });
  const asked = { reviewers: [{ ...BINH, vote: 0 }, { ...MINH, vote: 10 }, { displayName: "[fiber]\\Reviewers", uniqueName: "vstfs:///Classification/TeamProject/x", vote: 0, isContainer: true }] };
  it("names the request by its repository, and whose review is still to come", () => {
    const n = request("created", asked);
    assert.deepEqual([n?.thing, n?.says, n?.reviewers, n?.branch, n?.base, n?.commit, n?.fork, n?.url], [`azure:pull:${LOGISTICS}:34`, ["opened", "review_requested"], ["Bình Trần", "binh@fabrikam.com", "[fiber]\\Reviewers"], "count-twice", "main", SHA, false, "https://dev.azure.com/Fabrikam/fiber/_git/logistics/pullrequest/34"]);
    assert.deepEqual([request("created")?.says, request("updated")?.says, request("updated", asked)?.says, request("merged", asked)?.says], [["opened"], ["updated"], ["updated", "review_requested"], []]);
    assert.deepEqual(request("created", { reviewers: [{ ...BINH, vote: 0, hasDeclined: true }] })?.reviewers, []);
    assert.equal(request("created", { forkSource: { repository: { id: "x" } } })?.fork, true);
  });
  it("one that is completed or abandoned is over", () => {
    for (const status of ["completed", "abandoned"]) assert.deepEqual([request("updated", { status })?.says, request("updated", { status })?.open], [["closed"], false]);
  });

  const build = (resource: Record<string, unknown>): ProviderNews | null => newsOf("azure_devops", "build.complete", { createdDate: AT, resourceContainers: CONTAINERS, resource });
  const second = {
    id: 77, status: "completed", result: "failed", definition: { id: 9, name: "logistics-ci", project: { name: "fiber" } }, project: { id: PROJECT, name: "fiber" }, sourceBranch: "refs/heads/main", sourceVersion: SHA, finishTime: "2026-12-02T09:20:00.0123456Z",
    repository: { id: LOGISTICS, type: "TfsGit", name: "logistics" }, requestedFor: MINH, url: `https://dev.azure.com/Fabrikam/${PROJECT}/_apis/build/Builds/77`,
  };
  it("a build is one thing by its pipeline and its branch, and about one commit", () => {
    const n = build(second);
    assert.deepEqual([n?.kind, n?.thing, n?.says, n?.name, n?.branch, n?.commit, n?.at, n?.url], ["build", "azure:build:fabrikam:main:9", ["failed"], "logistics-ci", "main", SHA, "2026-12-02T09:20:00.012Z", "https://dev.azure.com/Fabrikam/fiber/_build/results?buildId=77"]);
    assert.deepEqual(n?.place, { owner: "Fabrikam", project: "fiber", projectId: PROJECT, repository: "logistics", repositoryId: LOGISTICS });
    assert.deepEqual([build({ ...second, sourceBranch: "refs/pull/34/merge" })?.pulls, build({ ...second, result: "succeeded" })?.says], [[34], ["passed"]]);
    for (const result of ["canceled", "partiallySucceeded"]) assert.equal(build({ ...second, result }), null);
  });
  it("a build of another provider's repository says which", () => {
    const n = build({ ...second, repository: { id: "acme/tools", type: "GitHub" } });
    assert.deepEqual([n?.place.repository, n?.place.repositoryId], ["acme/tools", null]);
  });
  it("the event's first form says the same with other words", () => {
    const n = build({ id: 2, status: "failed", definition: { id: 9, name: "logistics-ci" }, sourceGetVersion: `LG:refs/heads/main:${SHA}`, url: `https://dev.azure.com/Fabrikam/DefaultCollection/${PROJECT}/_apis/build/Builds/2` });
    assert.deepEqual([n?.thing, n?.says, n?.branch, n?.commit, n?.place.project, n?.place.projectId], ["azure:build:fabrikam:main:9", ["failed"], "main", SHA, null, PROJECT]);
  });
});

describe("where it is", () => {
  it("is a repository of GitHub's, a project of Azure DevOps's, by its name however that is written -- or is not said", () => {
    const n = issue("opened", {}, { repository: { ...REPOSITORY, full_name: "Acme/Tools" } });
    assert.equal(n === null ? null : areaOf("github", n), "github:acme/tools");
    const [named, unnamed] = [item("created"), item("created", { "System.TeamProject": undefined })];
    assert.deepEqual([named, unnamed].map((x) => (x === null ? "?" : areaOf("azure_devops", x))), ["azure:fabrikam/fiber", null]);
  });
});
