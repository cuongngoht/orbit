// What Orbit Today knows of its owner's work, as something a responsibility finds -- and that it is the same thing a webhook of
// the same provider would have told of (provider-findings.spec.ts).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { usualAutonomySettings, type ConditionGroup, type ResponsibilityEvent, type StandingCondition, type WorkType } from "@orbit-web/contracts";
import { REOPENED, type Moment } from "./moments.js";
import type { Found } from "./occurrence.js";
import type { Repository } from "./places.js";
import { asOnToday, everyRoundOnToday, happenedOnToday, momentsOnToday, namesOnToday, onToday, standsOnToday, subjectOf, thereOnToday, type OnToday, type TodayTold } from "./today-findings.js";

const TOOLS: Repository = { id: "r-tools", source: "github", externalId: "acme/tools", fullName: "acme/tools", owner: "acme", project: null, name: "tools" };
const LOGISTICS: Repository = { id: "r-logistics", source: "azure", externalId: "fabrikam/guid-9", fullName: "fabrikam/fiber/logistics", owner: "fabrikam", project: "fiber", name: "logistics" };
const BILLING: Repository = { ...LOGISTICS, id: "r-billing", externalId: "fabrikam/guid-8", fullName: "fabrikam/fiber/billing", name: "billing" };
// Wednesday the 2nd of December 2026.
const at = (minute: number): string => new Date(Date.UTC(2026, 11, 2, 9, minute)).toISOString();
const WORKS = usualAutonomySettings("Asia/Ho_Chi_Minh");
const NOW = Date.parse(at(60));
const [A, B] = ["a".repeat(40), "b".repeat(40)];

const ISSUE: OnToday = {
  id: "i1", provider: "github", objectKey: "github:issue:1:12", place: { connector: "github", owner: "acme", project: null, name: "tools" }, kind: "issue", label: "#12", title: "Parcels go missing", url: "https://github.com/acme/tools/issues/12", itemType: null,
  state: "open", author: "minh", assignee: "an, binh", owner: "an", dueAt: null, base: null, commit: null, draft: false, fork: false, createdAt: at(-600), open: true, round: { startedAt: at(5), basis: "observed" }, movedAt: at(5),
};
const PULL: OnToday = {
  ...ISSUE, id: "i2", objectKey: "github:pull:1:7", kind: "pull_request", label: "#7", title: "Count parcels twice", url: "https://github.com/acme/tools/pull/7", assignee: "an", base: "main", commit: A, round: { startedAt: at(4), basis: "provider" },
};
const ITEM: OnToday = {
  ...ISSUE, id: "i3", provider: "azure_devops", objectKey: "azure:work_item:org-id:1234", place: { connector: "azure", owner: "Fabrikam", project: "fiber" }, kind: "work_item", label: "Bug 1234", title: "Parcels go missing", url: "https://dev.azure.com/fabrikam/fiber/_workitems/edit/1234",
  itemType: "Bug", state: "Active", author: null, assignee: "An Nguyen", owner: "an@fabrikam.example",
};
const AZURE_PULL: OnToday = { ...PULL, id: "i4", provider: "azure_devops", objectKey: "azure:pull:org-id:guid-9:31", place: { connector: "azure", owner: "fabrikam", project: "fiber", name: "logistics" }, label: "!31", assignee: null, owner: "an@fabrikam.example" };

const told = (minute: number, type: TodayTold["type"], detail: TodayTold["detail"] = {}, after: string | null = null): TodayTold => ({ itemId: "i", type, detail, at: at(minute), after });
const theirs = (minute: number, basis: "provider" | "observed" | "found", since = at(minute)): TodayTold => told(minute, "round_started", { reason: "assigned", at: since, basis, by: null });
const waitsFor = (events: ResponsibilityEvent[], conditions: ConditionGroup = { all: [] }, workTypes: WorkType[] = []) => ({ trigger: { kind: "event" as const, events }, conditions, workTypes });
const found = (i: OnToday, events: TodayTold[], of: ResponsibilityEvent[], moments: Moment[] = [], where: Repository[] = [TOOLS]): Found | null => happenedOnToday(onToday(i, events, at(0), moments, where), i, waitsFor(of), at(0), "Asia/Ho_Chi_Minh");

describe("what became its owner's", () => {
  it("is found as the same thing a webhook tells of, with what Today knows of it and nothing it does not", () => {
    assert.deepEqual(found(ISSUE, [theirs(5, "observed")], ["github.issue_assigned"]), {
      subject: "github:issue:1:12", round: "opened", what: "github.issue_assigned", workType: "issue", title: "Parcels go missing", url: "https://github.com/acme/tools/issues/12", source: "today", entry: "i1", correlationId: "today:i1", causalDepth: 0,
      facts: { today: "i1", state: "open", open: true, assignees: ["an", "binh"], author: "minh", repository: "acme/tools", number: 12 }, reference: "acme/tools#12", repositories: ["r-tools"],
    });
  });
  it("is no news where it was there before anybody watched: as Orbit first saw it, or as its provider dates it", () => {
    assert.equal(found(ISSUE, [told(5, "found", { basis: "found", at: at(5) })], ["github.issue_assigned"]), null);
    assert.equal(found(PULL, [theirs(5, "provider", at(-3))], ["github.review_requested"]), null, "asked for before, read only now");
    assert.equal(found(PULL, [theirs(5, "provider", at(3))], ["github.review_requested"])?.round, A);
  });
  it("is nobody's work once it is over, and nothing is found of what nobody waits for", () => {
    assert.equal(found({ ...ISSUE, open: false, state: "closed" }, [theirs(5, "observed")], ["github.issue_assigned"]), null);
    assert.equal(found(ISSUE, [theirs(5, "observed"), told(6, "title", { from: "a", to: "b" })], ["github.issue_opened", "github.review_requested"]), null);
  });
  it("is somebody's by name where its provider names them, and its owner's where it only says that", () => {
    assert.deepEqual(found(ITEM, [theirs(5, "observed")], ["azure.work_item_assigned"], [], [LOGISTICS, BILLING])?.facts.assignees, ["An Nguyen"]);
    assert.deepEqual(found(AZURE_PULL, [theirs(5, "observed")], ["azure.review_requested"], [], [LOGISTICS])?.facts.assignees, ["an@fabrikam.example"]);
  });
  it("of Azure DevOps is called by its organization's name and its repository's id, as its events call it", () => {
    assert.deepEqual([subjectOf(ITEM), subjectOf(AZURE_PULL), subjectOf(PULL)], ["azure:work_item:fabrikam:1234", "azure:pull:guid-9:31", "github:pull:1:7"]);
    const f = found(ITEM, [theirs(5, "observed")], ["azure.work_item_assigned"], [], [LOGISTICS, BILLING]);
    assert.deepEqual([f?.reference, f?.workType, f?.facts.repository, f?.facts.project, f?.repositories], ["fabrikam/fiber #1234", "bug", undefined, "fiber", ["r-logistics", "r-billing"]], "a work item is about all of its project's");
  });
});

describe("everything that would have been found on Today", () => {
  it("is found with what Today knows of it, and with when Today was told", () => {
    const history = onToday(ISSUE, [theirs(5, "observed")], at(0), [], [TOOLS]);
    const [f, ...more] = everyRoundOnToday(history, ISSUE, waitsFor(["github.issue_assigned"]), at(0), "Asia/Ho_Chi_Minh");
    assert.deepEqual([f?.round, f?.source, f?.facts.today, f?.toldAt, more.length], ["opened", "today", "i1", at(5), 0]);
    const over = { ...ISSUE, open: false, state: "closed" };
    assert.equal(found(over, [theirs(5, "observed")], ["github.issue_assigned"]), null);
  });
});

describe("what a thing that is called so here is called on Today", () => {
  const READ = [{ id: "org-id", name: "Fabrikam" }, { id: "other-id", name: "contoso" }];
  it("is what Today keeps it by, for everything that is there", () => {
    for (const i of [ISSUE, PULL, ITEM, AZURE_PULL]) assert.ok(namesOnToday(subjectOf(i), READ).includes(i.objectKey), `${subjectOf(i)}: ${namesOnToday(subjectOf(i), READ)}`);
    assert.deepEqual(namesOnToday(subjectOf(ITEM), READ), ["azure:work_item:org-id:1234"], "by its organization's name, however that is written");
    assert.deepEqual(namesOnToday(subjectOf(AZURE_PULL), READ), ["azure:pull:org-id:guid-9:31", "azure:pull:other-id:guid-9:31"], "which organization a repository is in its own id does not say");
  });
  it("is nothing where Today knows no such thing, or reads nothing there", () => {
    for (const subject of ["github:check:1:main:unit", "github:workflow:1:main:7", "azure:build:fabrikam:main:3", "teams:message:a:b", "mail:<x@example.com>", "orbit:mission:m-1", "event:e-1", "time"]) assert.deepEqual(namesOnToday(subject, READ), [], subject);
    assert.deepEqual([namesOnToday("azure:work_item:fabrikam:1234", []), namesOnToday("azure:work_item:northwind:1234", READ), namesOnToday("azure:pull:guid-9:31", [])], [[], [], []]);
  });
});

describe("what happened to it since", () => {
  it("a new commit is a review asked for again, of that commit alone", () => {
    const moved = { ...PULL, commit: B, movedAt: at(20) };
    const events = [told(20, "head", { from: A, to: B }), theirs(4, "provider")];
    assert.equal(found(moved, events, ["github.review_requested"])?.round, B);
    assert.deepEqual(["github.pull_request_updated", "github.review_requested"].map((e) => found(moved, events, [e as ResponsibilityEvent])?.what), ["github.pull_request_updated", "github.review_requested"]);
    assert.equal(found({ ...PULL, commit: A }, [told(20, "head", { from: A, to: B })], ["github.pull_request_updated"]), null, "pushed back to where it was");
  });
  it("another state of a work item is found while it is in it, once for each time it came to it", () => {
    const events = [told(20, "state", { from: "New", to: "Active" }, at(5))];
    const moments = momentsOnToday(ITEM, events, [], true);
    assert.deepEqual(moments, [{ subject: "azure:work_item:fabrikam:1234", what: "state:Active", after: at(5), at: at(20) }], "some time between two readings");
    assert.equal(found(ITEM, events, ["azure.work_item_changed"], moments, [LOGISTICS])?.round, `Active-${at(20)}`);
    const heard: Moment = { subject: "azure:work_item:fabrikam:1234", what: "state:Active", after: at(11), at: at(12) };
    assert.equal(found(ITEM, events, ["azure.work_item_changed"], [heard], [LOGISTICS])?.round, `Active-${at(12)}`, "a webhook said exactly when");
    assert.equal(found({ ...ITEM, state: "Resolved" }, events, ["azure.work_item_changed"], moments, [LOGISTICS]), null);
    assert.deepEqual(momentsOnToday(ITEM, events, [], false), [], "asked only where somebody waits for it");
  });
  it("that was closed and is its owner's again lives another life", () => {
    const again = momentsOnToday(ISSUE, [], [{ itemId: "i1", after: at(-60), at: at(5) }], false);
    assert.deepEqual(again, [{ subject: "github:issue:1:12", what: REOPENED, after: at(-60), at: at(5) }]);
    assert.equal(found(ISSUE, [theirs(5, "observed")], ["github.issue_assigned"], again)?.round, `reopened-${at(5)}`);
    assert.deepEqual(momentsOnToday(PULL, [], [{ itemId: "i2", after: at(-60), at: at(5) }], false), [], "a pull request is told apart by its commit");
  });
});

describe("what has become so", () => {
  const stands = (i: OnToday, c: StandingCondition, now = NOW): Found | null => standsOnToday(onToday(i, [], at(0), [], [TOOLS]), i, c, WORKS, now);
  it("an issue is open for so long since it was opened; a pull request is no such thing", () => {
    assert.deepEqual([stands(ISSUE, { kind: "unresolved", hours: 11 })?.facts.hours, stands(ISSUE, { kind: "unresolved", hours: 12 })], [11, null]);
    assert.equal(stands(ISSUE, { kind: "unresolved", hours: 11 })?.round, "opened");
    assert.equal(stands(PULL, { kind: "unresolved", hours: 1 }), null);
  });
  it("a review waits since it was asked for, each commit anew", () => {
    const f = stands({ ...PULL, round: { startedAt: at(-120), basis: "provider" } }, { kind: "review_waiting", hours: 3 });
    assert.deepEqual([f?.what, f?.round, f?.facts.hours, f?.facts.assignees], ["condition", A, 3, ["an"]]);
    assert.equal(stands(PULL, { kind: "review_waiting", hours: 3 }), null);
    assert.equal(stands({ ...ISSUE, round: { startedAt: at(-600), basis: "observed" } }, { kind: "review_waiting", hours: 3 }), null, "an issue waits for no review");
  });
  it("work is due within so many working days of its employee, on the day it is due there", () => {
    const due = (day: string): OnToday => ({ ...ISSUE, dueAt: `${day}T00:00:00.000Z` });
    const soon: StandingCondition = { kind: "due_soon", workingDays: 3 };
    assert.deepEqual([stands(due("2026-12-07"), soon)?.round, stands(due("2026-12-07"), soon)?.facts.dueInDays, stands(due("2026-12-07"), soon)?.facts.due], ["due-2026-12-07", 5, "2026-12-07"], "Thursday, Friday, Monday");
    assert.equal(stands(due("2026-12-08"), soon), null);
    assert.equal(stands(due("2026-12-02"), soon)?.facts.dueInDays, 0, "today");
    assert.equal(stands(due("2026-12-01"), soon), null, "what is late already is not due soon");
    assert.equal(stands(ISSUE, soon), null, "nobody said when");
  });
  it("nothing stands of what is over, or of what Today never tells", () => {
    assert.equal(stands({ ...ISSUE, open: false }, { kind: "unresolved", hours: 1 }), null);
    for (const c of [{ kind: "failing_repeatedly", times: 1, hours: 24 }, { kind: "no_progress", workingDays: 1 }, { kind: "deliverable_missing" }] as StandingCondition[]) assert.equal(stands(ISSUE, c), null, c.kind);
  });
});

describe("what there is to do about", () => {
  it("is everything that is its owner's: what happened to it is news, and what is simply there is there again", () => {
    const quiet = thereOnToday(onToday({ ...ISSUE, movedAt: at(-90) }, [], at(0), [], [TOOLS]), ISSUE, at(0), "UTC");
    assert.deepEqual([quiet.newsAt, quiet.item.what, quiet.item.facts.happened, quiet.item.facts.today], [null, "github.issue", undefined, "i1"]);
    const given = thereOnToday(onToday(ISSUE, [theirs(5, "observed")], at(0), [], [TOOLS]), ISSUE, at(0), "UTC");
    assert.deepEqual([given.newsAt, given.item.what, given.item.facts.happened, "labels" in given.item.facts], [at(5), "github.issue_assigned", ["assigned"], false]);
  });
});

describe("how what was found stands now", () => {
  const now = (i: OnToday, o: Pick<Found, "what" | "round" | "facts">, c: StandingCondition | null = null): Found | null => asOnToday(onToday(i, [], at(60), [], [TOOLS]), i, o, c, WORKS, NOW);
  it("is as Today has it, as long as it is so", () => {
    const assigned = { what: "github.issue_assigned", round: "opened", facts: { state: "open" } };
    assert.deepEqual([now({ ...ISSUE, title: "Parcels go missing in Hue" }, assigned)?.title, now({ ...ISSUE, open: false }, assigned)], ["Parcels go missing in Hue", null]);
    const review = { what: "github.review_requested", round: A, facts: { commit: A } };
    assert.deepEqual([now(PULL, review)?.round, now({ ...PULL, commit: B }, review)], [A, null]);
    const changed = { what: "azure.work_item_changed", round: `Active-${at(20)}`, facts: { state: "Active" } };
    assert.deepEqual([now(ITEM, changed)?.round, now({ ...ITEM, state: "Resolved" }, changed)], [`Active-${at(20)}`, null]);
  });
  it("a condition is asked again: of the same round, and by the condition there is now", () => {
    const due = { ...ISSUE, dueAt: "2026-12-04T00:00:00.000Z" };
    const o = { what: "condition", round: "due-2026-12-04", facts: {} };
    assert.equal(now(due, o, { kind: "due_soon", workingDays: 3 })?.round, "due-2026-12-04");
    assert.equal(now({ ...due, dueAt: "2026-12-05T00:00:00.000Z" }, o, { kind: "due_soon", workingDays: 3 }), null, "another day is another matter");
    assert.equal(now(due, o, { kind: "due_soon", workingDays: 1 }), null);
    assert.equal(now(due, o, null), null);
  });
});
