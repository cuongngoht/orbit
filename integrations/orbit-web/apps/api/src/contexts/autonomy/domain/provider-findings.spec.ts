// What GitHub and Azure DevOps said, as something a responsibility finds. What the providers' events say is taken from bodies in
// their own shapes in automation/domain/provider-news.spec.ts; here it is what comes of several of them.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ConditionGroup, ResponsibilityEvent, WorkType } from "@orbit-web/contracts";
import type { NewsOf, ProviderNews, ToldOfThing } from "../../automation/domain/provider-news.js";
import { exactly, REOPENED, type Moment } from "./moments.js";
import type { Found } from "./occurrence.js";
import type { Repository } from "./places.js";
import { asItIs, everyRound, happenedTo, lately, momentsOf, standsSo, type Thing } from "./provider-findings.js";

const TOOLS: Repository = { id: "r-tools", source: "github", externalId: "acme/tools", fullName: "acme/tools", owner: "acme", project: null, name: "tools" };
const LOGISTICS: Repository = { id: "r-logistics", source: "azure", externalId: "fabrikam/g", fullName: "fabrikam/fiber/logistics", owner: "fabrikam", project: "fiber", name: "logistics" };
const BILLING: Repository = { ...LOGISTICS, id: "r-billing", externalId: "fabrikam/h", fullName: "fabrikam/fiber/billing", name: "billing" };
const SOURCE = "event_source:s1";
const at = (minute: number): string => new Date(Date.UTC(2026, 11, 2, 9, minute)).toISOString();
const [A, B] = ["a".repeat(40), "b".repeat(40)];

const BARE: ProviderNews = {
  kind: "issue", thing: "github:issue:1:12", says: [], at: null, place: { owner: "acme", project: null, projectId: null, repository: "tools", repositoryId: "1" }, number: 12, name: null, title: "Parcels go missing", url: "https://github.com/acme/tools/issues/12", type: null,
  state: "open", open: true, labels: [], assignees: [], reviewers: [], author: "minh", by: "minh", priority: null, severity: null, branch: null, base: null, commit: null, draft: null, fork: null, review: null, pulls: [], since: at(0), stateSince: null,
};
const PULL: Partial<ProviderNews> = { kind: "pull_request", thing: "github:pull:1:7", number: 7, title: "Count parcels twice", url: "https://github.com/acme/tools/pull/7", branch: "count-twice", base: "main", commit: A, draft: false, fork: false };
const ITEM: Partial<ProviderNews> = { kind: "work_item", thing: "azure:work_item:fabrikam:1234", number: 1234, type: "Bug", state: "New", url: null, place: { owner: "fabrikam", project: "fiber", projectId: "p", repository: null, repositoryId: null } };
const CHECK: Partial<ProviderNews> = { kind: "check", thing: "github:check:1:main:unit tests", number: null, name: "unit tests", title: "unit tests", state: "failure", branch: "main", commit: A, author: null };

// An event of it, as it was kept: what it says, and everything it says of how the thing stands.
const told = (minute: number, says: NewsOf[], news: Partial<ProviderNews> = {}, over: Partial<ToldOfThing> = {}): ToldOfThing =>
  ({ id: `e${minute}`, receivedAt: at(minute), at: at(minute), taken: true, causalDepth: 0, correlationId: null, news: { ...BARE, ...news, says }, ...over });
const thing = (events: ToldOfThing[], over: Partial<Thing> = {}): Thing => ({ history: [...events].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)), moments: [], at: [TOOLS], ...over });
const waitsFor = (events: ResponsibilityEvent[], conditions: ConditionGroup = { all: [] }, workTypes: WorkType[] = []) => ({ trigger: { kind: "event" as const, events }, conditions, workTypes });
const found = (t: Thing, ...of: Parameters<typeof waitsFor>): Found | null => happenedTo(t, SOURCE, waitsFor(...of), at(0));

describe("an issue", () => {
  it("is found as what its provider says of it, with everything a condition may ask", () => {
    const f = found(thing([told(1, ["opened", "assigned", "labelled"], { assignees: ["binh-bot"], labels: ["bug"] }, { correlationId: "corr" })]), ["github.issue_assigned"]);
    assert.deepEqual(f, {
      subject: "github:issue:1:12", round: "opened", what: "github.issue_assigned", workType: "issue", title: "Parcels go missing", url: "https://github.com/acme/tools/issues/12", source: SOURCE, entry: "e1", correlationId: "corr", causalDepth: 0,
      facts: { state: "open", open: true, labels: ["bug"], assignees: ["binh-bot"], author: "minh", repository: "acme/tools", number: 12 }, reference: "acme/tools#12", repositories: ["r-tools"],
    });
  });
  it("is found by what happened since it is watched, and by nothing its source did not take", () => {
    const before = told(-5, ["assigned"], { assignees: ["binh-bot"] });
    assert.equal(found(thing([before, told(3, [])]), ["github.issue_assigned"]), null);
    assert.equal(found(thing([told(2, ["assigned"], { assignees: ["binh-bot"] }, { taken: false })]), ["github.issue_assigned"]), null, "its source was paused");
    assert.equal(found(thing([told(1, ["opened"])]), ["github.issue_labelled"]), null);
  });
  it("is what the newest word on it says, whatever that was about", () => {
    const bugs: ConditionGroup = { all: [{ field: "labels", op: "contains", value: "bug" }] };
    const opened = told(1, ["opened"]);
    assert.deepEqual(found(thing([opened]), ["github.issue_opened"], bugs)?.facts.labels, []);
    const labelled = found(thing([opened, told(2, ["labelled"], { labels: ["bug"], title: "Parcels go missing in Hue" })]), ["github.issue_opened"], bugs);
    assert.deepEqual([labelled?.facts.labels, labelled?.title, labelled?.round, labelled?.entry], [["bug"], "Parcels go missing in Hue", "opened", "e1"]);
  });
  it("that is closed, or nobody's any more, is no work -- in whatever order that was told", () => {
    const given = told(1, ["assigned"], { assignees: ["binh-bot"] });
    assert.equal(found(thing([given, told(2, ["closed"], { state: "closed", open: false })]), ["github.issue_assigned"]), null);
    assert.equal(found(thing([given, told(2, [])]), ["github.issue_assigned"]), null);
    const late = told(1, ["assigned"], { assignees: ["binh-bot"] }, { receivedAt: at(9) });
    assert.equal(found(thing([told(2, ["closed"], { state: "closed", open: false }), late]), ["github.issue_assigned"]), null, "told late");
  });
  it("that was closed and is open again lives another life, called by what was told of it first", () => {
    const again = told(20, ["reopened", "assigned"], { assignees: ["binh-bot"] });
    const history = [told(1, ["assigned"], { assignees: ["binh-bot"] }), told(10, ["closed"], { state: "closed", open: false }), again];
    const moments = momentsOf(history, [], false);
    assert.deepEqual(moments, [exactly("github:issue:1:12", REOPENED, at(20))]);
    assert.equal(found(thing(history, { moments }), ["github.issue_assigned"])?.round, `reopened-${at(20)}`);
    assert.equal(found(thing(history, { moments }), ["github.issue_reopened"])?.what, "github.issue_reopened");
    const read: Moment = { subject: "github:issue:1:12", what: REOPENED, after: at(15), at: at(25) };
    assert.equal(found(thing(history, { moments: [read] }), ["github.issue_assigned"])?.round, `reopened-${at(25)}`, "a list read between had it first");
  });
  it("was reopened as far back as anybody knows, each time once", () => {
    const history = [told(20, ["reopened"])];
    assert.deepEqual(momentsOf(history, [at(20), at(3)], false).map((m) => m.at), [at(20), at(3)]);
    assert.deepEqual(momentsOf([], [at(3)], false), []);
  });
});

describe("a pull request", () => {
  const asked = (minute: number, says: NewsOf[], over: Partial<ProviderNews> = {}): ToldOfThing => told(minute, says, { ...PULL, reviewers: ["binh-bot"], assignees: ["minh"], ...over });
  it("whose review is asked for is assigned to whoever is asked, once a commit", () => {
    const f = found(thing([asked(1, ["opened", "review_requested"])]), ["github.review_requested"], { all: [{ field: "assignees", op: "contains", value: "binh-bot" }] });
    assert.deepEqual([f?.round, f?.facts.assignees, f?.facts.commit, f?.workType, f?.reference], [A, ["binh-bot"], A, "pull_request", "acme/tools#7"]);
    const pushed = found(thing([asked(1, ["opened", "review_requested"]), asked(5, ["updated", "review_requested"], { commit: B })]), ["github.review_requested"]);
    assert.deepEqual([pushed?.round, pushed?.entry], [B, "e5"]);
  });
  it("is asked about no more once nobody is asked, or it has another commit than the one that was asked about", () => {
    assert.equal(found(thing([asked(1, ["review_requested"]), asked(2, [], { reviewers: [] })]), ["github.review_requested"]), null);
    assert.equal(found(thing([asked(1, ["review_requested"]), asked(2, ["updated"], { commit: B, reviewers: [] })]), ["github.review_requested"]), null);
  });
  it("is found as the one of its events that makes it the responsibility's business", () => {
    const opened = thing([asked(1, ["opened", "review_requested"])]);
    const both: ResponsibilityEvent[] = ["github.pull_request_opened", "github.review_requested"];
    const of = (value: string): string | undefined => found(opened, both, { all: [{ field: "assignees", op: "contains", value }] })?.what;
    assert.deepEqual([of("minh"), of("binh-bot"), of("nobody")], ["github.pull_request_opened", "github.review_requested", "github.pull_request_opened"]);
  });
  it("that was opened is that one, whatever was pushed since; changes asked for are over with the next commit", () => {
    const pushed = asked(5, ["updated"], { commit: B, reviewers: [] });
    const f = found(thing([asked(1, ["opened"]), pushed]), ["github.pull_request_opened"]);
    assert.deepEqual([f?.round, f?.facts.commit], [A, B]);
    const review = asked(3, ["changes_requested"], { review: "88", by: "vy" });
    const r = found(thing([asked(1, ["opened"]), review]), ["github.changes_requested"]);
    assert.deepEqual([r?.round, r?.facts.reviewer, r?.facts.assignees], ["review-88", "vy", ["minh"]]);
    assert.equal(found(thing([review, pushed]), ["github.changes_requested"]), null);
  });
  it("of Azure DevOps's is updated by a commit, not by a vote", () => {
    const azure: Partial<ProviderNews> = { ...PULL, thing: "azure:pull:g:34", number: 34 };
    const t = (...events: ToldOfThing[]): Thing => thing(events, { at: [LOGISTICS] });
    const [opened, vote, push] = [told(1, ["opened"], azure), told(2, ["updated"], azure), told(3, ["updated"], { ...azure, commit: B })];
    assert.equal(found(t(opened, vote), ["azure.pull_request_updated"]), null);
    const f = found(t(opened, vote, push), ["azure.pull_request_updated"]);
    assert.deepEqual([f?.round, f?.reference, f?.facts.repository, f?.facts.project], [B, "fabrikam/fiber/logistics !34", "fabrikam/fiber/logistics", "fiber"]);
    assert.equal(found(t(vote), ["azure.pull_request_updated"])?.round, A, "nobody told of its opening");
  });
});

describe("a work item", () => {
  const t = (...events: ToldOfThing[]): Thing => thing(events, { at: [LOGISTICS, BILLING] });
  it("is a bug, a task or a story, about every repository of its project that is watched", () => {
    const f = found(t(told(1, ["opened", "assigned"], { ...ITEM, assignees: ["Bình Trần", "binh@fabrikam.com"], priority: 1, severity: "2 - High", labels: ["parcels"] })), ["azure.work_item_assigned"]);
    assert.deepEqual([f?.workType, f?.reference, f?.repositories], ["bug", "fabrikam/fiber #1234", ["r-logistics", "r-billing"]]);
    assert.deepEqual(f?.facts, { state: "New", open: true, labels: ["parcels"], assignees: ["Bình Trần", "binh@fabrikam.com"], author: "minh", project: "fiber", priority: 1, severity: "2 - High", itemType: "Bug", number: 1234 });
    const types = ["Task", "User Story", "Product Backlog Item", "Issue", "Epic"].map((type) => found(t(told(1, ["opened"], { ...ITEM, type })), ["azure.work_item_created"])?.workType);
    assert.deepEqual(types, ["task", "user_story", "user_story", "issue", null]);
  });
  it("that changed its state is new work for each state it comes to, also for being closed", () => {
    const history = [told(1, ["changed"], { ...ITEM, state: "Active" }), told(5, ["changed", "closed"], { ...ITEM, state: "Closed", open: false })];
    const moments = momentsOf(history, [], true);
    assert.deepEqual(moments.map((m) => m.what), ["state:Active", "state:Closed"]);
    assert.equal(happenedTo({ ...t(...history.slice(0, 1)), moments }, SOURCE, waitsFor(["azure.work_item_changed"]), at(0))?.round, `Active-${at(1)}`);
    const f = happenedTo({ ...t(...history), moments }, SOURCE, waitsFor(["azure.work_item_changed"]), at(0));
    assert.deepEqual([f?.round, f?.facts.state, f?.facts.open], [`Closed-${at(5)}`, "Closed", false], "over, whatever its project calls that");
    const gone = told(9, ["closed"], { ...ITEM, state: "deleted", open: false });
    assert.equal(found(t(...history, gone), ["azure.work_item_changed"]), null);
  });
});

describe("a check, a workflow and a build", () => {
  it("that failed is news until it passes, once a commit", () => {
    const failed = told(1, ["failed"], CHECK);
    const f = found(thing([failed]), ["github.check_failed"]);
    assert.deepEqual([f?.round, f?.workType, f?.facts, f?.reference], [A, "check", { check: "unit tests", conclusion: "failure", repository: "acme/tools", branch: "main", commit: A }, "acme/tools, commit aaaaaaa"]);
    assert.equal(found(thing([failed, told(4, ["passed"], { ...CHECK, state: "success", open: false })]), ["github.check_failed"]), null);
    assert.equal(found(thing([failed, told(4, ["failed"], { ...CHECK, commit: B })]), ["github.check_failed"])?.round, B);
  });
});

describe("what has become so", () => {
  const unresolved = { kind: "unresolved", hours: 48 } as const;
  const now = Date.parse(at(0)) + 50 * 3_600_000;
  it("an issue is unresolved from when it was opened, or open again", () => {
    const f = standsSo(thing([told(1, ["opened"])]), SOURCE, unresolved, null, now);
    assert.deepEqual([f?.what, f?.round, f?.facts.hours, f?.entry], ["condition", "opened", 50, "e1"]);
    assert.equal(standsSo(thing([told(1, ["opened"])]), SOURCE, { kind: "unresolved", hours: 51 }, null, now), null);
    const again = new Date(now - 3_600_000).toISOString();
    assert.equal(standsSo(thing([told(1, ["reopened"])], { moments: [exactly("github:issue:1:12", REOPENED, at(1))] }), SOURCE, unresolved, null, now)?.round, `reopened-${at(1)}`);
    assert.equal(standsSo(thing([told(1, ["opened"]), { ...told(2, []), at: again }], { moments: [exactly("github:issue:1:12", REOPENED, again)] }), SOURCE, unresolved, null, now + 1), null, "open again for an hour");
  });
  it("one that is closed, and anything else, is not", () => {
    assert.equal(standsSo(thing([told(1, ["closed"], { state: "closed", open: false })]), SOURCE, unresolved, null, now), null);
    assert.equal(standsSo(thing([told(1, ["opened"], PULL)]), SOURCE, unresolved, null, now), null);
  });
  it("a check fails again and again since the first time after it passed", () => {
    const c = { kind: "failing_repeatedly", times: 3, hours: 24 } as const;
    const failing = { times: 4, since: at(1) };
    const f = standsSo(thing([told(9, ["failed"], CHECK)]), SOURCE, c, failing, now);
    assert.deepEqual([f?.round, f?.facts.times, f?.facts.hours, f?.facts.check], [`since-${at(1)}`, 4, 24, "unit tests"]);
    assert.equal(standsSo(thing([told(9, ["passed"], { ...CHECK, open: false, state: "success" })]), SOURCE, c, failing, now), null);
    assert.equal(standsSo(thing([told(9, ["failed"], CHECK)]), SOURCE, c, null, now), null);
  });
});

describe("what was found, as it is now", () => {
  const fresh = (t: Thing, f: Found | null, now = Date.parse(at(60))): Found | null => (f === null ? null : asItIs(t, SOURCE, f, null, now));
  it("keeps what it was found as, and says what is so now", () => {
    const first = told(1, ["assigned"], { assignees: ["binh-bot"] });
    const f = found(thing([first]), ["github.issue_assigned"]);
    const is = fresh(thing([first, told(5, [], { assignees: ["binh-bot"], labels: ["urgent"], title: "Parcels are gone" })]), f);
    assert.deepEqual([is?.what, is?.round, is?.title, is?.facts.labels], ["github.issue_assigned", "opened", "Parcels are gone", ["urgent"]]);
    assert.equal(fresh(thing([first, told(5, ["closed"], { open: false, state: "closed" })]), f), null);
  });
  it("a review asked for of one commit is not one of the next; a pull request that was opened still is", () => {
    const first = told(1, ["opened", "review_requested"], { ...PULL, reviewers: ["binh-bot"] });
    const next = thing([first, told(5, ["updated", "review_requested"], { ...PULL, reviewers: ["binh-bot"], commit: B })]);
    assert.equal(fresh(next, found(thing([first]), ["github.review_requested"])), null);
    assert.equal(fresh(next, found(thing([first]), ["github.pull_request_opened"]))?.facts.commit, B);
  });
  it("what had become so is asked again, and a check that fails does until it passes", () => {
    const c = { kind: "failing_repeatedly", times: 2, hours: 1 } as const;
    const failed = told(1, ["failed"], CHECK);
    const f = standsSo(thing([failed]), SOURCE, c, { times: 2, since: at(1) }, Date.parse(at(1))) as Found;
    const days = Date.parse(at(1)) + 5 * 86_400_000;
    assert.deepEqual([asItIs(thing([failed]), SOURCE, f, c, days)?.facts.times, asItIs(thing([failed]), SOURCE, f, c, days)?.round], [2, `since-${at(1)}`]);
    assert.equal(asItIs(thing([failed, told(2, ["passed"], { ...CHECK, open: false })]), SOURCE, f, c, days), null);
    const u = { kind: "unresolved", hours: 24 } as const;
    const old = standsSo(thing([told(1, ["opened"])]), SOURCE, u, null, days) as Found;
    assert.equal(asItIs(thing([told(1, ["opened"]), told(8, ["closed"], { open: false })]), SOURCE, old, u, days), null);
    assert.equal(asItIs(thing([told(1, ["opened"])]), SOURCE, old, u, days)?.round, "opened");
  });
});

describe("one of several things to do about", () => {
  it("says everything that was said of it meanwhile, also that it is over, and is news again by the next word", () => {
    const history = [told(1, ["opened"]), told(5, ["labelled"], { labels: ["bug"] }), told(9, ["closed"], { open: false, state: "closed" })];
    const t = lately(thing(history), SOURCE, at(3));
    assert.deepEqual([t.item.what, t.item.round, t.item.facts.happened, t.item.facts.state, t.newsAt], ["github.issue_closed", at(9), ["labelled", "closed"], "closed", at(9)]);
    assert.equal("entry" in t.item, false);
    assert.equal(lately(thing(history.slice(0, 2)), SOURCE, at(0)).item.round, at(5));
    assert.deepEqual([lately(thing([told(1, [])]), SOURCE, at(0)).item.what, lately(thing([told(1, ["failed"], CHECK)]), SOURCE, at(0)).item.what], ["github.issue", "github.check_failed"]);
  });
});

describe("everything that would have been found, had it been watched", () => {
  const every = (t: Thing, ...of: Parameters<typeof waitsFor>): string[] => everyRound(t, SOURCE, waitsFor(...of), at(0)).map((f) => `${f.round} ${f.entry} ${f.toldAt}`);
  const closed = told(10, ["closed"], { state: "closed", open: false });

  it("is found as it was when it was told of, also where it is over by now", () => {
    const history = [told(1, ["opened"]), closed];
    assert.equal(found(thing(history), ["github.issue_opened"]), null, "whoever looks only now finds nothing");
    assert.deepEqual(every(thing(history), ["github.issue_opened"]), [`opened e1 ${at(1)}`]);
  });
  it("is found once in each life and for each commit, and not before it is watched", () => {
    const again = told(20, ["reopened"], {});
    const history = [told(1, ["opened"]), closed, again];
    assert.deepEqual(every(thing(history, { moments: momentsOf(history, [], false) }), ["github.issue_opened", "github.issue_reopened"]), [`opened e1 ${at(1)}`, `reopened-${at(20)} e20 ${at(20)}`]);
    const pulls = [told(1, ["opened"], PULL), told(5, ["updated"], { ...PULL, commit: B }), told(6, [], { ...PULL, commit: B, title: "Count parcels three times" })];
    assert.deepEqual(every(thing(pulls), ["github.pull_request_opened", "github.pull_request_updated"]).map((x) => x.split(" ")[0]), [A, B]);
    assert.deepEqual(every(thing([told(-5, ["opened"])]), ["github.issue_opened"]), []);
    assert.deepEqual(every(thing([told(1, ["opened"], {}, { taken: false })]), ["github.issue_opened"]), [], "nor while its source was paused");
  });
  it("is found when it first became its business, and otherwise as it was last", () => {
    const bugs: ConditionGroup = { all: [{ field: "labels", op: "contains", value: "bug" }] };
    const history = [told(1, ["opened"]), told(2, ["labelled"], { labels: ["idea"] }), told(3, ["labelled"], { labels: ["bug"] }), told(4, [], { labels: ["bug"], title: "Later" })];
    const [f] = everyRound(thing(history), SOURCE, waitsFor(["github.issue_opened"], bugs), at(0));
    assert.deepEqual([f?.toldAt, f?.facts.labels, f?.title], [at(3), ["bug"], "Parcels go missing"]);
    const [never] = everyRound(thing(history.slice(0, 2)), SOURCE, waitsFor(["github.issue_opened"], bugs), at(0));
    assert.deepEqual([never?.toldAt, never?.facts.labels], [at(2), ["idea"]]);
  });
});
