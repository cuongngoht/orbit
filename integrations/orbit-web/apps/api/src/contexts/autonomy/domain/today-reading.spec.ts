// How far its owner's Orbit Today reads what a responsibility watches: place by place, and said wherever it does not.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ResponsibilityTrigger, StandingCondition, TodaySourceStanding, TodaySourceView, WorkType } from "@orbit-web/contracts";
import type { Repository } from "./places.js";
import { kindOfSubject, kindsFor, readingOf, type Reads } from "./today-reading.js";

const TOOLS: Repository = { id: "r-tools", source: "github", externalId: "acme/tools", fullName: "acme/tools", owner: "acme", project: null, name: "tools" };
const WEB: Repository = { ...TOOLS, id: "r-web", externalId: "acme/web", fullName: "acme/web", name: "web" };
const LOGISTICS: Repository = { id: "r-logistics", source: "azure", externalId: "fabrikam/g", fullName: "fabrikam/fiber/logistics", owner: "fabrikam", project: "fiber", name: "logistics" };
const BILLING: Repository = { ...LOGISTICS, id: "r-billing", externalId: "fabrikam/h", fullName: "fabrikam/fiber/billing", name: "billing" };

const view = (id: string, over: Partial<TodaySourceView>): TodaySourceView => ({ id, kind: "github_repository", organization: "acme", project: null, name: "tools", ...over }) as TodaySourceView;
const reads = (v: TodaySourceView, standing: TodaySourceStanding = "updated", proven = true): Reads => ({ view: v, standing, proven });
const tools = (standing?: TodaySourceStanding, proven?: boolean): Reads => reads(view("s-tools", { organization: "ACME" }), standing, proven);
const web = (standing?: TodaySourceStanding, proven?: boolean): Reads => reads(view("s-web", { name: "web" }), standing, proven);
const project = (standing?: TodaySourceStanding): Reads => reads(view("s-fiber", { kind: "azure_project", organization: "fabrikam", name: "Fiber" }), standing);
const logistics = (standing?: TodaySourceStanding): Reads => reads(view("s-logistics", { kind: "azure_repository", organization: "fabrikam", project: "fiber", name: "logistics" }), standing);

describe("which of Today's sources would tell it", () => {
  const event = (...events: string[]): ResponsibilityTrigger => ({ kind: "event", events }) as ResponsibilityTrigger;
  const so = (condition: StandingCondition): ResponsibilityTrigger => ({ kind: "condition", condition, everyMinutes: 60 });
  const timed: ResponsibilityTrigger = { kind: "time", rule: { kind: "daily", at: "09:00" }, timezone: null, missed: "skip", catchUp: 1 };
  const kinds = (trigger: ResponsibilityTrigger, workTypes: WorkType[] = []) => kindsFor({ trigger, workTypes });
  it("follows from what it waits for", () => {
    assert.deepEqual(kinds(event("github.issue_assigned", "github.review_requested", "azure.review_requested")), ["github_repository", "azure_repository"]);
    assert.deepEqual(kinds(event("azure.work_item_changed")), ["azure_project"]);
    assert.deepEqual(kinds(event("github.check_failed", "github.issue_labelled")), [], "Today never tells of these");
    assert.deepEqual([kinds(so({ kind: "review_waiting", hours: 1 })), kinds(so({ kind: "due_soon", workingDays: 1 })), kinds(so({ kind: "deliverable_missing" }))], [["github_repository", "azure_repository"], ["github_repository", "azure_project"], []]);
  });
  it("and where it comes by the hour, from the kinds of work it is about", () => {
    assert.deepEqual(kinds(timed), ["github_repository", "azure_project", "azure_repository"]);
    assert.deepEqual([kinds(timed, ["bug"]), kinds(timed, ["pull_request"]), kinds(timed, ["message", "result"])], [["azure_project"], ["github_repository", "azure_repository"], []]);
  });
  it("is told by what a thing is called", () => {
    assert.deepEqual(["github:issue:1:2", "github:pull:1:2", "azure:work_item:fabrikam:3", "azure:pull:g:4"].map(kindOfSubject), ["github_repository", "github_repository", "azure_project", "azure_repository"]);
  });
});

describe("how those stand", () => {
  it("all read as they should be: nothing is missing, and each is about the repositories that are in it", () => {
    const r = readingOf([TOOLS, WEB], ["github_repository"], [tools(), web()]);
    assert.deepEqual([r.any, r.behind, r.unwatched, r.of.map((x) => [x.id, x.at.map((y) => y.id)])], [true, null, false, [["s-tools", ["r-tools"]], ["s-web", ["r-web"]]]]);
    const azure = readingOf([LOGISTICS, BILLING], ["azure_project"], [project(), logistics()]);
    assert.deepEqual([azure.behind, azure.of.map((x) => [x.id, x.at.map((y) => y.id)])], [null, [["s-fiber", ["r-logistics", "r-billing"]]]], "a project's work items are about all its repositories that are named");
  });
  it("a place nobody reads there is said, by what of it is not read", () => {
    const r = readingOf([TOOLS, WEB], ["github_repository"], [tools()]);
    assert.deepEqual([r.any, r.unwatched, r.behind], [true, false, "Your Orbit Today does not watch acme/web."]);
    const items = readingOf([LOGISTICS], ["azure_project", "azure_repository"], [logistics()]);
    assert.deepEqual([items.any, items.behind], [true, "Your Orbit Today does not watch the work items of fabrikam/fiber/logistics."]);
    const none = readingOf([TOOLS], ["github_repository"], [web()]);
    assert.deepEqual([none.any, none.unwatched, none.of], [false, true, []]);
  });
  it("a place that is not read as it should be is said with why -- and what is known of it is known still, while it may be", () => {
    const r = readingOf([TOOLS, WEB], ["github_repository"], [tools("late"), web()]);
    assert.deepEqual([r.any, r.behind, r.of.map((x) => x.id)], [true, "In your Orbit Today, acme/tools was not read when it should have been.", ["s-tools", "s-web"]]);
    const out = readingOf([TOOLS], ["github_repository"], [tools("signed_out", false)]);
    assert.deepEqual([out.any, out.unwatched, out.of, out.behind], [false, false, [], "In your Orbit Today, acme/tools needs you to sign in again."]);
    for (const standing of ["reading", "failing", "access_lost", "unconfirmed", "paused"] as const) assert.match(readingOf([TOOLS], ["github_repository"], [tools(standing)]).behind ?? "", /^In your Orbit Today, acme\/tools .+\.$/, standing);
  });
  it("one that reads it is enough, however another one stands", () => {
    const twice = readingOf([TOOLS], ["github_repository"], [tools("failing"), reads(view("s-other", {}))]);
    assert.deepEqual([twice.any, twice.behind], [true, null]);
  });
  it("what it waits for may be nowhere in what it names", () => {
    const r = readingOf([TOOLS], ["azure_project"], [tools(), project()]);
    assert.deepEqual([r.any, r.behind], [false, "Nothing it waits for is in the repositories it names."]);
  });
  it("is never more than a line", () => {
    const many = Array.from({ length: 50 }, (_, i): Repository => ({ ...TOOLS, id: `r${i}`, name: `${"n".repeat(90)}${i}`, fullName: `acme/${"n".repeat(90)}${i}` }));
    assert.ok((readingOf(many, ["github_repository", "azure_project"], []).behind ?? "").length <= 300);
  });
});
