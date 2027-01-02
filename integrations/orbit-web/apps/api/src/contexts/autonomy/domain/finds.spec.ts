// What can be found, and what is said of it -- held to what comes of the providers' own events, of Orbit Today's items and of
// Orbit Web's records, as the code that reads them says it: a field that is said there and not here would be called one that
// never holds.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FINDING_FIELDS, STANDING_KINDS, type ConditionNode, type FindingField, type ResponsibilityEvent, type ResponsibilityTrigger, type StandingCondition, type WorkType } from "@orbit-web/contracts";
import { projectPayload } from "../../automation/domain/projection.js";
import { newsOf } from "../../automation/domain/provider-news.js";
import { neverFinds, type Finder } from "./finds.js";
import { ofMail, ofTurn } from "./message-findings.js";
import type { Found } from "./occurrence.js";
import { workToDo, type WorkFact } from "./orbit-findings.js";
import type { Repository } from "./places.js";
import { happenedTo } from "./provider-findings.js";
import { onToday, thereOnToday, type OnToday } from "./today-findings.js";

const AT = "2026-12-02T09:30:00Z";
const SHA = "ec26c3e57ca3a959ca5aad62de7213c562f8c821";
const TOOLS: Repository = { id: "r-tools", source: "github", externalId: "acme/tools", fullName: "acme/tools", owner: "acme", project: null, name: "tools" };
const LOGISTICS: Repository = { id: "r-logistics", source: "azure", externalId: "fabrikam/g", fullName: "fabrikam/fiber/logistics", owner: "fabrikam", project: "fiber", name: "logistics" };
const GITHUB: Finder = { origin: "github", at: [] };
const AZURE: Finder = { origin: "azure_devops", at: [] };
const TODAY = (...at: Finder["at"]): Finder => ({ origin: "today", at });

// (What is said only of something held against a condition is none of a finding's own.)
const FIELDS = (Object.keys(FINDING_FIELDS) as FindingField[]).filter((f) => !["title", "type", "hours", "times", "dueInDays"].includes(f));
const never = (trigger: ResponsibilityTrigger, by: Finder[], workTypes: WorkType[] = [], ...all: ConditionNode[]) => neverFinds({ trigger, workTypes, conditions: { all } }, by);
const on = (...events: ResponsibilityEvent[]): ResponsibilityTrigger => ({ kind: "event", events });
const DAILY: ResponsibilityTrigger = { kind: "time", rule: { kind: "daily", at: "09:00" }, timezone: null, missed: "skip", catchUp: 1 };
const sayable = (trigger: ResponsibilityTrigger, by: Finder, type: WorkType): string[] => FIELDS.filter((field) => never(trigger, [by], [type], { field, op: "exists", value: true }) === null).sort();
const saidOf = (f: Pick<Found, "facts"> | null): string[] => FIELDS.filter((k) => (f as Found).facts[k] !== undefined).sort();

// ---- the providers' own bodies, with everything in them that is ever there ------------------------------------------------------

const github = { repository: { id: 1, name: "tools", full_name: "acme/tools", owner: { login: "acme" } }, sender: { login: "lan" } };
const issue = { number: 12, title: "Parcels go missing", html_url: "https://github.com/acme/tools/issues/12", state: "open", user: { login: "minh" }, labels: [{ name: "bug" }], assignees: [{ login: "binh" }], created_at: AT };
const branch = (ref: string, id: number) => ({ ref, sha: SHA, repo: { id, name: "tools", owner: { login: "acme" } } });
const pull = { ...issue, number: 7, draft: false, head: branch("count-twice", 1), base: branch("main", 1), requested_reviewers: [{ login: "vy" }], requested_teams: [] };
const run = { id: 9, conclusion: "failure", head_sha: SHA, name: "unit tests", started_at: AT, completed_at: AT, updated_at: AT, created_at: AT, run_started_at: AT, workflow_id: 5, head_branch: "main", head_repository: { id: 2 }, check_suite: { head_branch: "main" }, pull_requests: [] };
const person = { displayName: "Bình Trần", uniqueName: "binh@fabrikam.com", id: "b" };
const item = {
  id: 1234, url: "https://dev.azure.com/fabrikam/_apis/wit/workItems/1234",
  fields: { "System.Title": "Parcels go missing", "System.WorkItemType": "Bug", "System.State": "New", "System.TeamProject": "fiber", "System.Tags": "parcels", "System.AssignedTo": person, "System.CreatedBy": person, "System.CreatedDate": AT, "Microsoft.VSTS.Common.Priority": 1, "Microsoft.VSTS.Common.Severity": "2 - High" },
};
const [GUID, PROJECT] = ["4bc14d40-c903-45e2-872e-0462c7748079", "be9b3917-87e6-42a4-a549-2bc06a7a878f"];
const repository = { id: GUID, name: "logistics", url: `https://dev.azure.com/fabrikam/fiber/_apis/git/repositories/${GUID}`, project: { id: PROJECT, name: "fiber" } };
const request = {
  pullRequestId: 31, title: "Count twice", status: "active", createdBy: person, creationDate: AT, sourceRefName: "refs/heads/count-twice", targetRefName: "refs/heads/main", lastMergeSourceCommit: { commitId: SHA }, isDraft: false, labels: [{ name: "parcels" }],
  reviewers: [{ ...person, vote: 0 }], repository, url: `${repository.url}/pullRequests/31`, forkSource: { name: "refs/heads/count-twice" },
};
const build = { id: 5, result: "failed", definition: { id: 2, name: "CI" }, project: { id: PROJECT, name: "fiber" }, repository, sourceBranch: "refs/heads/main", sourceVersion: SHA, requestedFor: person, startTime: AT, finishTime: AT, url: "https://dev.azure.com/fabrikam/p/_apis/build/Builds/5" };

const TOLD: [Finder, WorkType, ResponsibilityEvent, string, unknown][] = [
  [GITHUB, "issue", "github.issue_opened", "issues", { action: "opened", issue, ...github }],
  [GITHUB, "pull_request", "github.pull_request_opened", "pull_request", { action: "opened", pull_request: pull, ...github }],
  [GITHUB, "check", "github.workflow_failed", "workflow_run", { action: "completed", workflow_run: run, workflow: { name: "CI" }, ...github }],
  [AZURE, "bug", "azure.work_item_created", "workitem.created", { eventType: "workitem.created", createdDate: AT, resource: item }],
  [AZURE, "pull_request", "azure.pull_request_opened", "git.pullrequest.created", { eventType: "git.pullrequest.created", createdDate: AT, resource: request }],
  [AZURE, "check", "azure.build_failed", "build.complete", { eventType: "build.complete", createdDate: AT, resource: build }],
];

describe("what is said of what is found", () => {
  for (const [by, type, event, called, body] of TOLD)
    it(`${event}: everything its provider says of it, and nothing else`, () => {
      const news = newsOf(by.origin as "github" | "azure_devops", called, body);
      assert.ok(news !== null, "the body is one of theirs");
      const t = { history: [{ id: "e1", receivedAt: AT, at: AT, taken: true, causalDepth: 0, correlationId: null, news }], moments: [], at: [by === GITHUB ? TOOLS : LOGISTICS] };
      const f = happenedTo(t, "event_source:s1", { trigger: { kind: "event", events: [event] }, conditions: { all: [] }, workTypes: [] }, "2026-12-01T00:00:00Z");
      assert.equal(f?.workType, type);
      assert.deepEqual(sayable(on(event), by, type), saidOf(f));
    });

  it("what Orbit Today knows of its owner's work", () => {
    const base: OnToday = {
      id: "i1", provider: "github", objectKey: "github:issue:1:12", place: { connector: "github", owner: "acme", project: null, name: "tools" }, kind: "issue", label: "#12", title: "Parcels go missing", url: "https://github.com/acme/tools/issues/12", itemType: null,
      state: "open", author: "minh", assignee: "an", owner: "an", dueAt: null, base: null, commit: null, draft: false, fork: false, createdAt: AT, open: true, round: { startedAt: AT, basis: "observed" }, movedAt: AT,
    };
    const azure = { provider: "azure_devops" as const, place: { connector: "azure" as const, owner: "fabrikam", project: "fiber", name: "logistics" } };
    const there: [WorkType, "github" | "azure", OnToday][] = [
      ["issue", "github", base],
      ["pull_request", "github", { ...base, kind: "pull_request", objectKey: "github:pull:1:7", base: "main", commit: SHA }],
      ["bug", "azure", { ...base, ...azure, kind: "work_item", objectKey: "azure:work_item:o:1234", itemType: "Bug" }],
      ["pull_request", "azure", { ...base, ...azure, kind: "pull_request", objectKey: "azure:pull:o:g:31", base: "main", commit: SHA }],
    ];
    for (const [type, at, i] of there) {
      const { item: f } = thereOnToday(onToday(i, [], AT, [], [at === "github" ? TOOLS : LOGISTICS]), i, AT, "Asia/Ho_Chi_Minh");
      assert.equal(f.workType, type);
      assert.deepEqual(sayable(DAILY, TODAY(at), type), saidOf(f), `${at} ${type}`);
    }
  });

  it("a mail, a message, and Orbit Web's own work", () => {
    const taken = (said: unknown) => ({ id: "e1", eventType: "x", receivedAt: AT, projection: projectPayload(said), causalDepth: 0, correlationId: null });
    const mail = ofMail(taken({ subject: "Late", from: { address: "hoa@client.example", name: "Hòa", domain: "client.example" }, mailbox: "support@acme.example" }), { id: "s", name: "Mail" });
    assert.deepEqual(sayable(on("email.mail_received"), { origin: "email", at: [] }, "mail"), saidOf(mail));
    const turn = ofTurn(taken({ conversation: { key: "k", name: "Release" }, from: { id: "u", name: "Minh" } }), { id: "s", name: "Chat" });
    assert.deepEqual(sayable(on("teams.message_received"), { origin: "microsoft_teams", at: [] }, "message"), saidOf(turn));
    const work = { assignmentId: "a", root: true, state: "RUNNING", waitingOn: null, reason: null, missionId: "m", title: "Count parcels", missionState: "open", priority: 5, deadline: null, employee: "Tam", department: "Engineering", origin: { kind: "person", ref: null, employeeId: null, work: null, workers: [] }, causalDepth: 0, correlationId: null, handedIn: null, movedAt: AT } satisfies WorkFact;
    const [mission] = workToDo([work], ["mission"], { now: Date.parse(AT), id: "r", employeeId: "e", kind: "monitor" } as never);
    assert.deepEqual(saidOf(mission?.item ?? null).filter((k) => !sayable(DAILY, { origin: "orbit", at: [] }, "mission").includes(k)), []);
  });
});

describe("what never comes of it", () => {
  const label: ConditionNode = { field: "labels", op: "contains", value: "bug" };
  it("bugs, where everything is an issue -- and where it is not, they come", () => {
    assert.deepEqual(never(DAILY, [GITHUB], ["bug"]), { of: "types", types: ["bug"] });
    assert.deepEqual([never(DAILY, [GITHUB], ["bug", "issue"]), never(DAILY, [AZURE], ["bug"]), never(DAILY, [GITHUB, AZURE], ["bug"]), never(DAILY, [TODAY("github", "azure")], ["bug"])], [null, null, null, null]);
    assert.deepEqual(never(DAILY, [TODAY("github")], ["bug"]), { of: "types", types: ["bug"] });
  });
  it("what an event is never about, and a number, which is of no kind", () => {
    assert.deepEqual(never(on("github.check_failed"), [GITHUB], ["issue", "pull_request"]), { of: "types", types: ["issue", "pull_request"] });
    const over = { kind: "condition", condition: { kind: "threshold", measure: "results_waiting", above: 3 }, everyMinutes: 60 } as const;
    assert.deepEqual([never(over, [{ origin: "orbit", at: [] }], ["result"]), never(over, [{ origin: "orbit", at: [] }])], [{ of: "types", types: ["result"] }, null]);
  });
  it("a label, of what Orbit Today knows -- but where only one of several has to hold, or where it asks that there is none", () => {
    assert.deepEqual(never(DAILY, [TODAY("github")], ["issue"], label), { of: "field", field: "labels" });
    assert.equal(never(DAILY, [TODAY("github"), GITHUB], ["issue"], label), null);
    assert.equal(never(DAILY, [TODAY("github")], ["issue"], { any: [label, { field: "title", op: "contains", value: "bug" }] }), null);
    assert.deepEqual(never(DAILY, [TODAY("github")], ["issue"], { any: [label, { field: "priority", op: "lt", value: 2 }] }), { of: "field", field: "labels" });
    assert.equal(never(DAILY, [TODAY("github")], ["issue"], { field: "labels", op: "exists", value: false }), null);
    assert.deepEqual(never(DAILY, [AZURE], ["bug"], { field: "repository", op: "eq", value: "acme/tools" }), { of: "field", field: "repository" }, "a work item is of a project");
  });
  it("what a webhook sent is its own system's to say, and no other source's", () => {
    const urgent: ConditionNode = { field: "event.urgent", op: "eq", value: true };
    assert.equal(never(on("webhook.received"), [{ origin: "generic_webhook", at: [] }], [], urgent), null);
    assert.deepEqual(never(on("github.issue_opened"), [GITHUB], [], urgent), { of: "field", field: "event.urgent" });
  });
  it("is not said where its trigger itself is none of its sources', nor where it looks for nothing", () => {
    assert.equal(never(on("azure.build_failed"), [GITHUB], ["issue"]), null);
    assert.deepEqual(never(on("azure.build_failed", "github.issue_opened"), [GITHUB], ["check"]), { of: "types", types: ["check"] }, "of two sources', what one of them tells is its own");
    assert.equal(never(DAILY, [], ["bug"]), null);
  });
  it("every condition finds something of every source it can be known from", () => {
    const of = (kind: (typeof STANDING_KINDS)[number]): StandingCondition => ({ kind, hours: 1, workingDays: 1, times: 2, measure: "open_missions", above: 1 }) as unknown as StandingCondition;
    for (const kind of STANDING_KINDS) assert.equal(never({ kind: "condition", condition: of(kind), everyMinutes: 60 }, [GITHUB, AZURE, TODAY("github", "azure"), { origin: "orbit", at: [] }], [], { field: "title", op: "exists", value: true }), null, kind);
  });
});
