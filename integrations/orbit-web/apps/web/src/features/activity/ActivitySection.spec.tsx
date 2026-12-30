// SETTINGS › ACTIVITY (0.9.0): whether Orbit does by itself what it was asked to, in one sentence; what stands in the way, whose
// it is to put right, and where; what Orbit gave up on, tried again right there -- and asked for once more where something
// leaves Orbit by it; what waits, what of an allowance is used; and what ran, page after page.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ActivityView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { ACTIVITY_AS_OF, activityEntry, activityFeature, activityLog, activityTrouble, activityView, CORRELATION_ONE } from "../../testing/activityFixtures";
import { pushApp } from "../../testing/events";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { MISSION_ID } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { ActivitySection } from "./ActivitySection";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const JOB = "7b000000-0000-4000-8000-000000000001";
const gaveUp = activityTrouble({ key: `given_up:job:${JOB}`, features: ["rules"], names: ["Answer Lan"], work: "start_rule", code: "trigger.dispatch", why: "the disk was full", since: "2026-11-26T01:00:00.000Z", tries: 8, remedy: "again", place: null, again: { kind: "job", jobId: JOB } });
const notSent = activityTrouble({ key: "given_up:job:mail", features: ["sending"], names: ["Answer Acme"], work: "send_mail", code: "email.send", why: "the mailbox did not answer", tries: 8, remedy: "again", place: { page: "mission", id: MISSION_ID }, again: { kind: "job", jobId: "7b000000-0000-4000-8000-000000000002" } });

const serves = (view: () => ActivityView | ReturnType<typeof withStatus>) => fakeApi().on("GET", "/api/activity", view).on("GET", "/api/activity/log", () => activityLog());
const region = (name: string) => screen.findByRole("region", { name });
const head = async () => (await screen.findAllByRole("status")).map((x) => x.textContent).join(" ");
const lines = (list: HTMLElement) => within(list).getAllByRole("listitem");

describe("what goes on by itself", () => {
  test("each thing says whether it is on, when it did its work and when it does so next, and leads to where it is switched", async () => {
    serves(() =>
      activityView({
        features: [
          activityFeature("reading", { state: "on", watched: 3, lastAt: "2026-11-26T02:30:07.000Z", nextAt: "2026-11-26T03:00:00.000Z", atWork: true }),
          activityFeature("briefings", { state: "off", lastAt: "2026-11-25T01:00:00.000Z" }),
          activityFeature("rules", { state: "on", watched: 0 }),
          activityFeature("deliveries"),
        ],
      }),
    );
    renderLive(<ActivitySection />);
    const part = await region("What goes on by itself");
    const [reading, briefings, rules, factory] = lines(part) as [HTMLElement, HTMLElement, HTMLElement, HTMLElement];
    expect(reading).toHaveAccessibleName("GitHub and Azure DevOps");
    for (const text of ["On", "At work", "3 watched", /^Last Nov/, /^Next Nov/]) expect(within(reading).getByText(text)).toBeInTheDocument();
    expect(within(reading).getByRole("link", { name: "Open Settings › Connections: GitHub and Azure DevOps" })).toHaveAttribute("href", "#/?settings=connections");
    expect(within(briefings).getByText("Off")).toBeInTheDocument();
    expect(within(briefings).queryByText(/^Next/)).toBeNull();
    expect(within(rules).getByText("Not once yet")).toBeInTheDocument();
    expect(within(rules).getByRole("link", { name: "Open Automation rules: Automation rules" })).toHaveAttribute("href", "#/office/automation/rules");
    expect(within(factory).getByText("Not set up")).toBeInTheDocument();
    expect(within(factory).queryByText("Not once yet")).toBeNull();
    expect(await head()).toContain("Nothing needs you. Everything that is on goes on.");
  });

  test.each([
    ["nothing was set up", activityView(), "Nothing goes on by itself yet."],
    ["one thing is late", activityView({ features: [activityFeature("reading", { state: "on", lateMinutes: 12 })] }), "Nothing needs you, but GitHub and Azure DevOps is late."],
    ["one waits", activityView({ troubles: [activityTrouble({ remedy: "wait" })] }), "Nothing needs you. Orbit goes on with 1 thing by itself."],
    ["one needs its person, and one waits", activityView({ troubles: [activityTrouble(), activityTrouble({ key: "w", remedy: "wait" })] }), "1 thing needs you."],
  ])("in one sentence, when %s", async (_, view, said) => {
    serves(() => view);
    renderLive(<ActivitySection />);
    await region("What goes on by itself");
    expect(await head()).toContain(said);
  });

  test("how late a thing is, is said beside it", async () => {
    serves(() => activityView({ features: [activityFeature("reading", { state: "on", lateMinutes: 12 }), activityFeature("teams", { state: "on", lateMinutes: 150 })] }));
    renderLive(<ActivitySection />);
    const [reading, teams] = lines(await region("What goes on by itself")) as [HTMLElement, HTMLElement];
    expect(within(reading).getByText("12 minutes late")).toBeInTheDocument();
    expect(within(teams).getByText("2 hours late")).toBeInTheDocument();
  });

  test("of what the policy lets nobody read nothing is said but that, and where it is changed", async () => {
    serves(() => activityView({ withheld: ["reading", "ceo"], features: [activityFeature("rules")] }));
    renderLive(<ActivitySection />);
    expect(await screen.findByText(/Your policy does not let Orbit Today be read now, so nothing is said here of GitHub and Azure DevOps, Your CEO's plan\./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open your policy" })).toHaveAttribute("href", "#/governance/policy");
    expect(lines(await region("What goes on by itself"))).toHaveLength(1);
  });

  test("it is read again when something of it changed, with every minute, and when the policy did -- and what was read stays when that fails", async () => {
    let views = 0;
    let broken = false;
    const api = serves(() => {
      views += 1;
      return broken ? withStatus(503, { error: { code: "unavailable", message: "The database does not answer." } }) : activityView({ features: [activityFeature("reading", { state: views > 1 ? "off" : "on" })] });
    });
    const every = vi.spyOn(globalThis, "setInterval");
    renderLive(<ActivitySection />);
    const part = await region("What goes on by itself");
    pushApp("office.changed", { areas: ["today"], missionId: null, version: 3 });
    await within(part).findByText("Off");
    const minute = every.mock.calls.find(([, ms]) => ms === 60_000)?.[0] as () => void;
    const before = api.calls.filter((c) => c.path === "/api/activity").length;
    act(() => minute());
    await waitFor(() => expect(api.calls.filter((c) => c.path === "/api/activity").length).toBeGreaterThan(before));
    broken = true;
    pushApp("governance.changed", { area: "policy" });
    expect(await screen.findByText(/The database does not answer/)).toBeInTheDocument();
    expect(within(part).getByText("Off")).toBeInTheDocument();
    every.mockRestore();
  });

  test("when it cannot be read at all, that is what is said", async () => {
    serves(() => withStatus(503, { error: { code: "unavailable", message: "The database does not answer." } }));
    renderLive(<ActivitySection />);
    expect(await screen.findByText("The database does not answer.")).toBeInTheDocument();
    expect(screen.queryByRole("region")).toBeNull();
  });
});

describe("what stands in the way", () => {
  test("what is a person's to put right comes with what it stops, why, what to do and where; what Orbit goes on with comes after", async () => {
    serves(() =>
      activityView({
        troubles: [
          activityTrouble({ key: "connection:1", features: ["teams", "rules"], names: ["ann@contoso.example"], why: "Microsoft no longer accepts this sign-in.", since: "2026-11-26T01:00:00.000Z", remedy: "sign_in" }),
          activityTrouble({ names: ["acme/one", "acme/three", "acme/two"], more: 2 }),
          activityTrouble({ key: "ceo:blocked", features: ["ceo"], names: [], why: "Nobody holds the post of CEO.", remedy: "change", place: { page: "ceo_settings", id: null } }),
          activityTrouble({ key: "checks", features: ["deliveries"], names: ["acme/tools #4"], why: "GitHub refused: it needs access.", place: { page: "connectors", id: null } }),
          activityTrouble({ key: "wait:1", names: ["octo-ann"], why: "The provider asks to wait before it is read again.", remedy: "wait", tries: 1, nextAt: "2026-11-26T03:20:00.000Z" }),
        ],
      }),
    );
    renderLive(<ActivitySection />);
    const [signIn, access, ceo, checks] = lines(await region("Needs you")) as [HTMLElement, HTMLElement, HTMLElement, HTMLElement];
    for (const text of ["ann@contoso.example", /^Teams conversations, Automation rules · Since Nov 26, 2026/, "Microsoft no longer accepts this sign-in.", "Sign in there again."]) expect(within(signIn).getByText(text)).toBeInTheDocument();
    expect(within(signIn).getByRole("link", { name: "Open Settings › Connections: ann@contoso.example" })).toHaveAttribute("href", "#/?settings=connections");
    expect(access).toHaveAccessibleName("acme/one, acme/three, acme/two and 2 more");
    expect(within(access).getByText("Have your access there given back, or stop watching it.")).toBeInTheDocument();
    // One that names nothing is called by what it is of, and says that once.
    expect(ceo).toHaveAccessibleName("Your CEO's plan");
    expect(within(ceo).getAllByText(/Your CEO's plan/)).toHaveLength(1);
    expect(within(ceo).getByRole("link")).toHaveAttribute("href", "#/?settings=ceo");
    expect(within(checks).getByText("Give the sign-in your company's work uses its access there back.")).toBeInTheDocument();
    const [waits] = lines(await region("Orbit goes on with these by itself")) as [HTMLElement];
    expect(within(waits).getByText(/^GitHub and Azure DevOps · Tried once · Goes on Nov 26, 2026/)).toBeInTheDocument();
    expect(await head()).toContain("4 things need you.");
  });

  test("what Orbit gave up on is tried again right there, and the keyboard goes on at the next one", async () => {
    // The second names nothing, and is of nothing that goes on by itself: it goes by what kind of work it was.
    let troubles = [gaveUp, { ...gaveUp, key: "given_up:2", names: [], again: { kind: "delivery" as const, consumerId: "work.team", eventId: "e-1" }, work: "follow_up" as const, features: [] }];
    const api = serves(() => activityView({ troubles })).on("POST", "/api/office/dead-letters/requeue", () => {
      troubles = troubles.slice(1);
      return { requeued: true };
    });
    renderLive(<ActivitySection />);
    const [first] = lines(await region("Needs you")) as [HTMLElement];
    for (const text of ["Orbit gave up on starting what a rule asked for.", "The last error: the disk was full", /Tried 8 times$/, "Trying again starts it, if its grant still lets it."]) expect(within(first).getByText(text)).toBeInTheDocument();
    await userEvent.click(within(first).getByRole("button", { name: "Try again: Answer Lan" }));
    await waitFor(async () => expect(await head()).toContain("1 thing needs you.Taken up again: Answer Lan"));
    expect(api.calls.filter((c) => c.method === "POST").map((c) => c.body)).toEqual([{ kind: "job", jobId: JOB }]);
    const next = screen.getByRole("button", { name: "Try again: Follow-up work" });
    await waitFor(() => expect(next).toHaveFocus());
    expect(screen.getAllByText("Orbit gave up on what follows from something that happened in your office.")).toHaveLength(1);
    await userEvent.click(next);
    await waitFor(async () => expect(await head()).toContain("Taken up again: Follow-up work"));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Needs you" })).toBeNull());
    await waitFor(() => expect(screen.getByRole("heading", { name: "What goes on by itself" })).toHaveFocus());
  });

  test("what leaves Orbit is asked for once more, and a refusal is said where it was asked", async () => {
    let refuses = true;
    const api = serves(() => activityView({ troubles: [notSent] })).on("POST", "/api/office/dead-letters/requeue", () => (refuses ? withStatus(404, { error: { code: "not_found", message: "This job does not wait for you any more." } }) : { requeued: true }));
    renderLive(<ActivitySection />);
    const [mail] = lines(await region("Needs you")) as [HTMLElement];
    const again = within(mail).getByRole("button", { name: "Try again: Answer Acme" });
    await userEvent.click(again);
    const asks = await screen.findByRole("alertdialog", { name: "Send it now?" });
    expect(asks).toHaveTextContent("Answer Acme. Trying again sends it, as you approved it.");
    await userEvent.click(within(asks).getByRole("button", { name: "Not now" }));
    expect(api.calls.some((c) => c.method === "POST")).toBe(false);
    await waitFor(() => expect(again).toHaveFocus());
    await userEvent.click(again);
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Send it now" }));
    expect(await within(await screen.findByRole("alertdialog")).findByText("This job does not wait for you any more.")).toBeInTheDocument();
    refuses = false;
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Send it now" }));
    await waitFor(async () => expect(await head()).toContain("Taken up again: Answer Acme"));
    expect(api.calls.filter((c) => c.method === "POST")).toHaveLength(2);
  });
});

describe("what waits, and what an AI may be set to", () => {
  test("counts what waits and since when, and what of each allowance is used", async () => {
    serves(() =>
      activityView({
        queue: { waiting: 2, running: 1, retrying: 3, later: 4, oldestAt: "2026-11-26T02:51:00.000Z", ai: { running: 1, waiting: 2, oldestAt: "2026-11-26T02:55:00.000Z", atOnce: 4 } },
        allowances: [
          { grant: null, limits: [{ of: "ceo_day", used: 5, allowed: 5 }], place: { page: "ceo_settings", id: null } },
          { grant: "Answers", limits: [{ of: "per_hour", used: 1, allowed: 3 }, { of: "per_day", used: 1, allowed: null }, { of: "open", used: 0, allowed: 2 }], place: { page: "grant", id: "9e000000-0000-4000-8000-000000000001" } },
        ],
      }),
    );
    renderLive(<ActivitySection />);
    const waits = await region("What waits for its turn");
    const own = within(waits).getByRole("group", { name: "Orbit's own work" });
    for (const text of [/^2 waiting, the first since Nov 26/, "1 under way", "3 to be tried again", "4 for later"]) expect(within(own).getByText(text)).toBeInTheDocument();
    const ai = within(waits).getByRole("group", { name: "Runs of an AI" });
    expect(within(ai).getByText("1 of 4 at work")).toBeInTheDocument();
    expect(within(ai).getByText(/^2 waiting, the first since/)).toBeInTheDocument();
    const [ceo, grant] = lines(await region("What an AI may be set to by itself")) as [HTMLElement, HTMLElement];
    expect(within(ceo).getByText("Today: 5 of 5, used up")).toBeInTheDocument();
    for (const text of ["In the last hour: 1 of 3", "In the last day: 1, no limit", "Open at once: 0 of 2"]) expect(within(grant).getByText(text)).toBeInTheDocument();
    expect(within(grant).getByRole("link", { name: "Open the grant: Answers" })).toHaveAttribute("href", "#/office/automation/grants/9e000000-0000-4000-8000-000000000001");
  });

  test("where nothing waits and no AI ever ran, it says so; and what nobody allowed is no part of the page", async () => {
    serves(() => activityView());
    renderLive(<ActivitySection />);
    const waits = await region("What waits for its turn");
    expect(within(waits).getByText("Nothing waits.")).toBeInTheDocument();
    expect(within(waits).getByText("None ran yet.")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "What an AI may be set to by itself" })).toBeNull();
  });
});

describe("what ran", () => {
  const failed = activityEntry({ id: "5a000000-0000-4000-8000-000000000002", feature: "rules", kind: "event", provider: null, name: "Answer Lan", detail: null, result: "failed", code: "grant_expired", why: "The grant expired.", requests: null, place: { page: "execution", id: "x-1" }, correlationId: "event:e-1" });

  test("a line says what it was, why it was done, how it ended, how long it waited and took, and leads to all that was recorded with it", async () => {
    serves(() => activityView()).on("GET", "/api/activity/log", () => activityLog([activityEntry(), failed]));
    renderLive(<ActivitySection />);
    const list = await screen.findByRole("list", { name: "What ran" });
    const [read, rule] = lines(list) as [HTMLElement, HTMLElement];
    expect(read).toHaveAccessibleName("GitHub, octo-ann");
    expect(within(read).getByText(/^Nov 26, 2026.* · Read because it was due$/)).toBeInTheDocument();
    expect(within(read).getByText("5 of 5 read · Waited 2 seconds · Took 5 seconds · 12 requests")).toBeInTheDocument();
    expect(within(read).getByText("Done")).toBeInTheDocument();
    expect(within(read).getByRole("link", { name: "What was recorded with it: GitHub, octo-ann" })).toHaveAttribute("href", `#/governance/audit/${encodeURIComponent(`together:${CORRELATION_ONE}`)}`);
    // (The browser's clipboard is what userEvent put in its place.)
    const person = userEvent.setup();
    await person.click(within(read).getByRole("button", { name: "Copy its id: GitHub, octo-ann" }));
    expect(await navigator.clipboard.readText()).toBe(CORRELATION_ONE);
    expect(rule).toHaveAccessibleName("Rule: Answer Lan");
    expect(within(rule).getByText("The grant expired.")).toBeInTheDocument();
    expect(within(rule).getByRole("link", { name: "Open it in the history: Rule: Answer Lan" })).toHaveAttribute("href", "#/office/automation/history/x-1");
  });

  test("it is one thing's or one ending's when that is asked for, and goes on where the last page ended", async () => {
    const asked: string[] = [];
    const api = serves(() => activityView()).on("GET", "/api/activity/log", (_, url) => {
      asked.push(url.search);
      if (url.searchParams.get("result") === "failed") return activityLog([]);
      return url.searchParams.has("cursor") ? activityLog([failed]) : activityLog([activityEntry()], { nextCursor: `${ACTIVITY_AS_OF}|5a` });
    });
    renderLive(<ActivitySection />);
    await userEvent.click(await screen.findByRole("button", { name: "Load more" }));
    await waitFor(() => expect(lines(screen.getByRole("list", { name: "What ran" }))).toHaveLength(2));
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(asked.some((q) => new URLSearchParams(q).get("cursor") === `${ACTIVITY_AS_OF}|5a`)).toBe(true);
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "What" }), "Automation rules");
    await waitFor(() => expect(asked.at(-1)).toBe("?feature=rules&limit=20"));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "How it ended" }), "Failed");
    expect(await screen.findByText("Nothing like that ran.")).toBeInTheDocument();
    expect(asked.at(-1)).toBe("?feature=rules&result=failed&limit=20");
    expect(api.calls.every((c) => c.method === "GET")).toBe(true);
  });

  test("before anything ran it says that, and a list that cannot be read says why", async () => {
    const api = serves(() => activityView());
    const { unmount } = renderLive(<ActivitySection />);
    expect(await screen.findByText("Nothing ran yet.")).toBeInTheDocument();
    unmount();
    api.on("GET", "/api/activity/log", () => withStatus(503, { error: { code: "unavailable", message: "The database does not answer." } }));
    renderLive(<ActivitySection />);
    expect(await within(await region("What ran")).findByText("The database does not answer.")).toBeInTheDocument();
  });
});
