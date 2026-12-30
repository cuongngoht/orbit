// A RULE ABOUT REVIEWS (0.9.0, F7), on Automation's page of rules: it is written as one thing with nothing made beforehand,
// says what it would do with the reviews that wait now without starting anything, is off until it is enabled, and is changed
// without losing what the form does not ask for.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AutomationGrantView, EventSourceView, ReviewRuleChoices, ReviewRulePreview, ReviewRuleView, SaveReviewRule, TriggerRuleView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { eventSource, internalSource, ruleDocument, SOURCE_INTERNAL, triggerRule } from "../../testing/automationFixtures";
import { missionTemplate, TEMPLATE_TICKET, templateDocument } from "../../testing/enterpriseFixtures";
import { fakeApi, withStatus, type FakeApi } from "../../testing/fakeApi";
import { ACCOUNT_ID, authAccount, authSession } from "../../testing/fixtures";
import { DEPT_ACCOUNTING, DEPT_LEGAL, EMP_LAN, officeOperations, REPO_APP, REPO_DOCS } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { reviewChoices, reviewGrant, reviewPreview, reviewRule, reviewRuleView, reviewTerms, RULE_REVIEWS, SOURCE_REVIEWS } from "../../testing/reviewFixtures";
import { OfficeView } from "../office/OfficeView";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const A = "/api/automation";
const R = "/api/pull-reviews";

interface World {
  rules?: TriggerRuleView[];
  sources?: EventSourceView[];
  grants?: AutomationGrantView[];
  choices?: ReviewRuleChoices;
  one?: ReviewRuleView;
  preview?: ReviewRulePreview;
}

function world(w: World = {}): FakeApi {
  const revision = { revision: 1, document: templateDocument(), digest: "d".repeat(64), createdBy: `owner:${ACCOUNT_ID}`, createdAt: "2026-11-20T09:00:00.000Z" };
  return fakeApi()
    .on("GET", `${A}/sources`, () => w.sources ?? [])
    .on("GET", `${A}/rules`, () => w.rules ?? [])
    .on("GET", `${A}/grants`, () => w.grants ?? [])
    .on("GET", `${A}/templates`, () => (w.sources === undefined ? [] : [missionTemplate()]))
    .on("GET", `${A}/templates/${TEMPLATE_TICKET}/revisions`, () => [revision])
    .on("GET", "/api/office/operations", () => officeOperations())
    .on("GET", "/api/company/access", () => ({ resources: [], rules: [], repositories: [{ id: REPO_APP, source: "github", externalId: "acme/app", fullName: "acme/app" }] }))
    .on("GET", `${R}/choices`, () => w.choices ?? reviewChoices())
    .on("GET", `${R}/rules/${RULE_REVIEWS}`, () => w.one ?? reviewRuleView())
    .on("POST", `${R}/preview`, () => w.preview ?? reviewPreview());
}

const open = (tab: string | null = null) => renderLive(<OfficeView page="automation" item="rules" tab={tab} params={null} go={vi.fn()} account={authAccount()} />);
const writes = (a: FakeApi) => a.calls.filter((c) => c.method !== "GET" && !c.path.startsWith(`${R}/preview`));
const asked = (a: FakeApi) => a.calls.filter((c) => c.path.startsWith(`${R}/preview`));
const form = (name = "New rule about reviews") => screen.findByRole("region", { name });
const card = () => screen.findByRole("listitem", { name: "Reviews that wait for me" });
const saidOf = (c: HTMLElement, name: string) => within(c).getByText(name).closest("dt")!.nextElementSibling;

const AS_MADE: SaveReviewRule = { name: "Reviews that wait for me", departmentId: DEPT_ACCOUNTING, employeeId: null, review: reviewTerms(), limits: { missionsPerHour: 2, missionsPerDay: 8, openMissions: 3 }, expiresInDays: 90 };

describe("a new one", () => {
  test("needs nothing made beforehand, takes what there is one of, and is off once it is made", async () => {
    const a = world().on("POST", `${R}/rules`, () => withStatus(201, reviewRule()));
    open();
    // An ordinary rule waits for a source, a template and a grant; this one makes its own.
    await screen.findByText(/A rule about reviews makes these itself\./);
    expect(screen.getByRole("button", { name: "New rule" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "New rule about reviews" }));
    const f = await form();
    expect(f.parentElement).toHaveFocus();
    // One repository Orbit Today reads, and one department that can take work.
    expect(await within(f).findByRole("checkbox", { name: "acme/app" })).toBeChecked();
    expect(within(f).getByRole("checkbox", { name: "acme/docs (Orbit Today does not read it)" })).not.toBeChecked();
    expect(within(f).getByRole("combobox", { name: "Department" })).toHaveValue(DEPT_ACCOUNTING);
    expect(within(f).getByRole("combobox", { name: "Person" })).toHaveDisplayValue("Mai, its manager, shares it out");
    expect(within(f).getByRole("spinbutton", { name: "Prepare it once it has waited" })).toHaveValue(4);
    for (const name of ["Also pull requests that are drafts", "Also pull requests from forks, which anybody may have written", "It may run commands, such as the project's tests"]) expect(within(f).getByRole("checkbox", { name })).not.toBeChecked();
    expect(f).toHaveTextContent("It is off until you enable it.");
    await userEvent.click(within(f).getByRole("button", { name: "Create rule" }));
    expect(within(await card()).getByText("Disabled")).toBeInTheDocument();
    expect(writes(a).map((c) => [c.method, c.path, c.body])).toEqual([["POST", `${R}/rules`, AS_MADE]]);
    await waitFor(() => expect(screen.getByRole("button", { name: "New rule about reviews" })).toHaveFocus());
  });

  test("everything it asks for is sent as it was written: the branches by name, a person instead of the department, no limit, no end", async () => {
    const a = world().on("POST", `${R}/rules`, () => withStatus(201, reviewRule({ name: "Payments" })));
    open();
    await userEvent.click(await screen.findByRole("button", { name: "New rule about reviews" }));
    const f = await form();
    const name = await within(f).findByRole("textbox", { name: "Name" });
    await userEvent.clear(name);
    await userEvent.type(name, "Payments");
    await userEvent.click(within(f).getByRole("checkbox", { name: /^acme\/docs/ }));
    const type = async (field: string, v: string) => {
      const x = within(f).getByRole("spinbutton", { name: field });
      await userEvent.clear(x);
      if (v !== "") await userEvent.type(x, v);
    };
    await type("Prepare it once it has waited", "24");
    await userEvent.type(within(f).getByRole("textbox", { name: "Only into these branches" }), "main, release/1 main");
    for (const x of [/^Also pull requests that are drafts/, /^Also pull requests from forks/, /^It may run commands/]) await userEvent.click(within(f).getByRole("checkbox", { name: x }));
    await userEvent.selectOptions(within(f).getByRole("combobox", { name: "Person" }), EMP_LAN);
    await type("Drafts an hour", "");
    await type("Drafts a day", "5");
    await type("An attempt may take", "45");
    await type("Processor", "1.5");
    await type("Memory", "3");
    await userEvent.selectOptions(within(f).getByRole("combobox", { name: "Its grant ends" }), "never");
    await userEvent.click(within(f).getByRole("button", { name: "Create rule" }));
    await screen.findByRole("listitem", { name: "Payments" });
    const review = reviewTerms({ repositoryIds: [REPO_APP, REPO_DOCS], waitHours: 24, baseBranches: ["main", "release/1"], drafts: true, forks: true, commands: true, run: { cpuMillis: 1500, memoryMiB: 3072, timeoutMinutes: 45 } });
    expect(writes(a)[0]?.body).toEqual({ ...AS_MADE, name: "Payments", employeeId: EMP_LAN, review, limits: { missionsPerHour: null, missionsPerDay: 5, openMissions: 3 }, expiresInDays: null });
  });

  test("what cannot be is said before anything is sent; so is what the server refuses", async () => {
    const a = world().on("POST", `${R}/rules`, () => withStatus(422, { error: { code: "repository_not_readable", message: "Engineering may not read acme/app." } }));
    open();
    await userEvent.click(await screen.findByRole("button", { name: "New rule about reviews" }));
    const f = await form();
    const hours = await within(f).findByRole("spinbutton", { name: "Prepare it once it has waited" });
    await userEvent.clear(hours);
    await userEvent.type(hours, "400");
    await userEvent.click(within(f).getByRole("button", { name: "Create rule" }));
    expect(await within(f).findByText(/review\.waitHours must be/)).toBeInTheDocument();
    await userEvent.click(within(f).getByRole("button", { name: "See what it would do now" }));
    expect(a.calls.filter((c) => c.method !== "GET")).toEqual([]);
    await userEvent.clear(hours);
    await userEvent.type(hours, "8");
    await userEvent.click(within(f).getByRole("button", { name: "Create rule" }));
    expect(await within(f).findByText("Engineering may not read acme/app.")).toBeInTheDocument();
    expect(hours).toHaveValue(8);
    // Without a repository or somebody to prepare it there is nothing to make.
    await userEvent.click(within(f).getByRole("checkbox", { name: "acme/app" }));
    expect(within(f).getByRole("button", { name: "Create rule" })).toBeDisabled();
    expect(f).toHaveTextContent("It needs a name, at least one repository and a department.");
  });

  test("a department nobody runs, and one that may not read the repository, are said where they are chosen", async () => {
    world();
    open();
    await userEvent.click(await screen.findByRole("button", { name: "New rule about reviews" }));
    const f = await form();
    const department = await within(f).findByRole("combobox", { name: "Department" });
    expect(within(department).getAllByRole("option").map((x) => x.textContent)).toEqual(["Choose…", "Engineering", "Legal (can take no work now)"]);
    await userEvent.selectOptions(department, DEPT_LEGAL);
    expect(f).toHaveTextContent("Legal has no manager.");
    expect(within(f).getByRole("checkbox", { name: "acme/app (Legal may not read it)" })).toBeChecked();
    expect(within(f).getByRole("combobox", { name: "Person" })).toHaveDisplayValue("Its manager shares it out");
  });

  test("a company without a repository or a department is told what is missing, with where to add one", async () => {
    world({ choices: reviewChoices({ repositories: [], departments: [] }) });
    open();
    await userEvent.click(await screen.findByRole("button", { name: "New rule about reviews" }));
    const f = await form();
    expect(await within(f).findByText(/^The company has registered no repository\./)).toBeInTheDocument();
    expect(within(f).getByRole("link", { name: "Open the company's repositories" })).toHaveAttribute("href", "#/office/company/repositories");
    expect(f).toHaveTextContent("The company has no department yet.");
    await userEvent.click(within(f).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "New rule about reviews" })).toHaveFocus());
  });
});

describe("what it would do now", () => {
  test("says of each review that waits what would become of it and why, and starts nothing; a change of the form puts it away", async () => {
    const a = world({ preview: reviewPreview({ problems: ["Orbit Today does not read acme/docs"], more: 2 }) });
    open();
    await userEvent.click(await screen.findByRole("button", { name: "New rule about reviews" }));
    const f = await form();
    await userEvent.click(await within(f).findByRole("button", { name: "See what it would do now" }));
    const shown = await within(f).findByRole("region", { name: "What it would do now" });
    expect(await within(shown).findByRole("status")).toHaveTextContent("1 of 4 would be prepared now.");
    expect(within(shown).getByText("Orbit Today does not read acme/docs")).toBeInTheDocument();
    const [first, second] = within(within(shown).getByRole("list", { name: "Reviews that wait for you" })).getAllByRole("listitem");
    expect(first).toHaveTextContent("Would be prepared now#34 Rework the cacheacme/app · asked 5 hours ago · it has waited 5 h");
    expect(second).toHaveTextContent("Not yet#35 Name the keysacme/app · noticed by Orbit 1 hour ago · it has waited 1 h of 4 h");
    expect(shown).toHaveTextContent("2 more wait.");
    expect(asked(a).map((c) => [c.path, c.body])).toEqual([[`${R}/preview`, AS_MADE]]);
    expect(writes(a)).toEqual([]);
    await userEvent.click(within(f).getByRole("checkbox", { name: /^acme\/docs/ }));
    expect(within(f).queryByRole("region", { name: "What it would do now" })).toBeNull();
  });

  test("of a rule as it stands it is asked from its card; where nothing waits, that is said", async () => {
    const a = world({ rules: [reviewRule()], grants: [reviewGrant()], preview: reviewPreview({ waiting: [] }) });
    open();
    await userEvent.click(within(await card()).getByRole("button", { name: "See what it would do now" }));
    const shown = await within(await card()).findByRole("region", { name: "What it would do now" });
    expect(await within(shown).findByText("Orbit knows of no review that waits for you now.")).toBeInTheDocument();
    const { expiresInDays: _, ...standing } = AS_MADE;
    expect(asked(a).map((c) => [c.path, c.body])).toEqual([[`${R}/preview?rule=${RULE_REVIEWS}`, standing]]);
    await userEvent.click(within(shown).getByRole("button", { name: "Close" }));
    expect(within(await card()).queryByRole("region", { name: "What it would do now" })).toBeNull();
  });

  test("whom it names is in no department now: that is said, and the server is asked nothing", async () => {
    const a = world({ rules: [reviewRule()], one: reviewRuleView({ departmentId: null, employeeId: EMP_LAN }) });
    open();
    await userEvent.click(within(await card()).getByRole("button", { name: "See what it would do now" }));
    expect(await within(await card()).findByText(/^The person it names is in no department now/)).toBeInTheDocument();
    expect(asked(a)).toEqual([]);
  });
});

describe("one there is", () => {
  test("its card says what its owner chose, not what every one of them gives its work", async () => {
    world({ rules: [reviewRule({}, { baseBranches: ["main"], commands: true })], grants: [reviewGrant()] });
    open();
    const c = await card();
    await waitFor(() => expect(saidOf(c, "About")).toHaveTextContent("Reviews asked of you in acme/app"));
    expect(saidOf(c, "When")).toHaveTextContent("it has waited 4 h, into main, no drafts, not from forks");
    expect(saidOf(c, "May use")).toHaveTextContent("30 min, 1 vCPU and 2 GiB an attempt; it may run commands");
    expect(saidOf(c, "At most")).toHaveTextContent("2");
    for (const name of ["Takes", "Input", "Cooldown", "And only when"]) expect(within(c).queryByText(name)).toBeNull();
  });

  test("is changed on the same form: its grant ends as it did unless they say otherwise, against the version read", async () => {
    const a = world({ rules: [reviewRule()], grants: [reviewGrant()] }).on("PUT", `${R}/rules/${RULE_REVIEWS}`, () => reviewRule({ version: 2, revision: 2 }, { waitHours: 6 }));
    open();
    await userEvent.click(within(await card()).getByRole("button", { name: "Edit" }));
    const f = await form("Edit Reviews that wait for me");
    const hours = await within(f).findByRole("spinbutton", { name: "Prepare it once it has waited" });
    expect(within(f).getByRole("combobox", { name: "Its grant ends" })).toHaveValue("keep");
    await userEvent.clear(hours);
    await userEvent.type(hours, "6");
    await userEvent.click(within(f).getByRole("button", { name: "Save" }));
    await waitFor(async () => expect(saidOf(await card(), "When")).toHaveTextContent("it has waited 6 h"));
    const { expiresInDays: _, ...standing } = AS_MADE;
    expect(writes(a).map((c) => [c.path, c.body, c.headers["if-match"]])).toEqual([[`${R}/rules/${RULE_REVIEWS}`, { ...standing, review: reviewTerms({ waitHours: 6 }) }, '"1"']]);
    await waitFor(async () => expect(within(await card()).getByRole("button", { name: "Edit" })).toHaveFocus());
  });

  test("changed somewhere else meanwhile, nothing is written over: the latest is read when they ask for it", async () => {
    let one = reviewRuleView();
    const a = world({ rules: [reviewRule()] })
      .on("GET", `${R}/rules/${RULE_REVIEWS}`, () => one)
      .on("PUT", `${R}/rules/${RULE_REVIEWS}`, () => withStatus(412, { error: { code: "stale_version", message: "it changed" } }));
    open();
    await userEvent.click(within(await card()).getByRole("button", { name: "Edit" }));
    const f = await form("Edit Reviews that wait for me");
    await userEvent.click(await within(f).findByRole("checkbox", { name: /^Also pull requests that are drafts/ }));
    await userEvent.click(within(f).getByRole("button", { name: "Save" }));
    one = reviewRuleView({ rule: reviewRule({ version: 5 }, { waitHours: 48 }) });
    await userEvent.click(await within(f).findByRole("button", { name: "Load the latest" }));
    await waitFor(() => expect(within(f).getByRole("spinbutton", { name: "Prepare it once it has waited" })).toHaveValue(48));
    expect(within(f).getByRole("checkbox", { name: /^Also pull requests that are drafts/ })).not.toBeChecked();
    a.on("PUT", `${R}/rules/${RULE_REVIEWS}`, () => reviewRule({ version: 6 }, { waitHours: 48 }));
    await userEvent.click(within(f).getByRole("button", { name: "Save" }));
    await card();
    expect(writes(a).map((c) => c.headers["if-match"])).toEqual(['"1"', '"5"']);
  });

  test("whom it names left their department, or its grant ended: both are to be chosen again", async () => {
    world({ rules: [reviewRule()], one: reviewRuleView({ departmentId: null, employeeId: EMP_LAN, grant: { state: "revoked", expiresAt: null } }) });
    open();
    await userEvent.click(within(await card()).getByRole("button", { name: "Edit" }));
    const f = await form("Edit Reviews that wait for me");
    expect(await within(f).findByText(/^The person it names is in no department now/)).toBeInTheDocument();
    expect(within(f).getByRole("combobox", { name: "Department" })).toHaveValue("");
    expect(within(f).getByRole("button", { name: "Save" })).toBeDisabled();
    const ends = within(f).getByRole("combobox", { name: "Its grant ends" });
    expect(ends).toHaveValue("days");
    expect(within(ends).queryByRole("option", { name: /^As it is/ })).toBeNull();
  });

  test("the form every rule has keeps what it is about, and takes reviews alone", async () => {
    const mine = internalSource({ id: SOURCE_REVIEWS, name: "Reviews that wait for you", settings: { ...internalSource().settings, eventTypes: ["ReviewWaiting"] } });
    const rule = reviewRule({}, { waitHours: 12 });
    const input = { ticket: { from: "title" }, severity: { value: 1 } };
    const standing = { ...rule, document: { ...rule.document, input } };
    const a = world({ rules: [standing], sources: [mine], grants: [reviewGrant()] }).on("PATCH", `${A}/rules/${RULE_REVIEWS}`, (body) => ({ ...standing, document: (body as { document: TriggerRuleView["document"] }).document, version: 2 }));
    open();
    await userEvent.click(within(await card()).getByRole("button", { name: "Edit" }));
    await userEvent.click(await within(await form("Edit Reviews that wait for me")).findByRole("button", { name: "Open the full form" }));
    const types = await screen.findByRole("group", { name: "Event types it takes" });
    expect(within(types).getAllByRole("checkbox").map((x) => (x as HTMLInputElement).labels?.[0]?.textContent)).toEqual(["ReviewWaiting"]);
    const cooldown = screen.getByRole("textbox", { name: /^Cooldown/ });
    await userEvent.clear(cooldown);
    await userEvent.type(cooldown, "3600");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(async () => expect(saidOf(await card(), "Cooldown")).toHaveTextContent("1 h"));
    expect((writes(a)[0]?.body as { document: unknown }).document).toEqual({ ...standing.document, cooldownSeconds: 3600 });
  });

  test("an ordinary rule on Orbit Web's own source is not offered them", async () => {
    const own = internalSource({ settings: { ...internalSource().settings, eventTypes: ["MissionCompleted", "ReviewWaiting"] } });
    world({ rules: [triggerRule({ document: ruleDocument({ sourceId: SOURCE_INTERNAL, eventTypes: ["MissionCompleted"] }) })], sources: [eventSource(), own], grants: [reviewGrant()] });
    open();
    await userEvent.click(within(await screen.findByRole("listitem", { name: "Severe tickets" })).getByRole("button", { name: "Edit" }));
    const types = await screen.findByRole("group", { name: "Event types it takes" });
    expect(within(types).getAllByRole("checkbox")).toHaveLength(1);
    expect(types).toHaveTextContent("A rule about reviews that wait for you has a form of its own.");
  });
});
