// The owner's day with their CEO, on Orbit Today: offered before anything is given, said while it is on its way, taken or put
// away in one press -- and, when there is none, why, with where that is put right.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CeoDayBlock, CeoDaySettings, CeoDayView, CeoPlanView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { pushApp } from "../../testing/events";
import { fakeApi, withStatus, type FakeApi } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { renderLive } from "../../testing/render";
import { CEO_PLAN, ceoDaySettings, ceoDayView, ceoPlanLine, ceoPlanView, ceoReviewLine, ITEM_ISSUE, ITEM_REVIEW, planOf, TODAY_DAY, TODAY_NOW, todayItem } from "../../testing/todayFixtures";
import { CeoDayCard } from "./CeoDay";
import { TodayNoticesProvider } from "./Notices";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const PLAN = `/api/executive/day/plans/${CEO_PLAN}`;
const M = { day: TODAY_DAY, timezone: "UTC", now: TODAY_NOW };
const utc = (over: Partial<CeoPlanView> = {}): CeoPlanView => ceoPlanView({ timezone: "UTC", ...over });

// The card, over a day that a command may change on the server.
function open(first: Partial<CeoDayView>) {
  const s = { d: ceoDayView({ timezone: "UTC", ...first }) };
  const a = fakeApi().on("GET", "/api/executive/day", () => s.d);
  const [go, onChanged] = [vi.fn(), vi.fn(async () => undefined)];
  renderLive(
    <TodayNoticesProvider>
      <CeoDayCard m={M} go={go} onChanged={onChanged} />
    </TodayNoticesProvider>,
  );
  const again = (over: Partial<CeoDayView>) => {
    s.d = ceoDayView({ timezone: "UTC", ...over });
    pushApp("office.changed", { areas: ["today"], version: 2, missionId: null });
  };
  return { s, a, go, onChanged, again };
}
const card = (name: string) => screen.findByRole("region", { name });
const reads = (a: FakeApi) => a.calls.filter((c) => c.path === "/api/executive/day").length;
const text = (el: Element) => el.textContent!.replace(/\s+/g, " ").trim();
const OFF = { code: "off", message: "Your CEO is given nothing of your day." } as const;

describe("before anything is given", () => {
  test("it is offered once, with what it would be; refused, nothing is given and it is not offered again", async () => {
    const { a, s } = open({ chosen: false, readsToday: false, plansDay: false, blocked: OFF });
    a.on("GET", "/api/executive/day/settings", () => ceoDaySettings()).on("PUT", "/api/executive/day/settings", (body) => {
      s.d = ceoDayView({ chosen: true, readsToday: false, plansDay: false, blocked: OFF });
      return ceoDaySettings({ ...(body as CeoDaySettings), saved: true, version: 1 });
    });
    const offer = await card("Let An plan your day with you");
    expect(within(offer).getByText(/Nothing is given until you allow it, and what comes back is advice\.$/)).toBeInTheDocument();
    expect(within(offer).getByRole("link", { name: "Choose what An is given" })).toHaveAttribute("href", "#/?settings=ceo");
    await userEvent.click(within(offer).getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: /plan your day/ })).toBeNull());
    expect(await screen.findByText("An is given nothing. You can change that in Settings, under Your CEO.")).toBeInTheDocument();
    const put = a.calls.find((c) => c.method === "PUT")!;
    expect(put.body).toEqual({ readsToday: false, providers: ["github", "azure_devops"], receiver: null, plansDay: false, planDays: [1, 2, 3, 4, 5], planAt: null, runsADay: 2, language: "en" });
    expect(put.headers["if-match"]).toBe('"0"');
  });

  test("with no CEO there is nothing to offer; they who said that nothing is given are not asked again", async () => {
    const { a, again } = open({ chosen: false, readsToday: false, plansDay: false, ceo: null, blocked: { code: "no_ceo", message: "Your company has no CEO yet." } });
    await waitFor(() => expect(reads(a)).toBe(1));
    expect(screen.queryByRole("region", { name: /day/ })).toBeNull();
    again({ chosen: true, readsToday: false, plansDay: false, blocked: OFF });
    await waitFor(() => expect(reads(a)).toBe(2));
    expect(screen.queryByRole("region", { name: /day/ })).toBeNull();
  });
});

describe("a plan of the day", () => {
  test("is asked for in one press; on its way it says so, and why it waits, and is not asked for twice", async () => {
    const { a, s, again } = open({});
    a.on("POST", "/api/executive/day/prepare", () => (s.d = ceoDayView({ preparing: { askedAt: TODAY_NOW, running: false, waiting: "An is answering you in CEO Chat now." }, runs: { used: 1, allowed: 2 } })));
    const day = await card("Your day with An");
    await userEvent.click(within(day).getByRole("button", { name: "Plan my day now" }));
    expect(await within(day).findByText("An will write a plan of your day…")).toBeInTheDocument();
    expect(within(day).getByText("An is answering you in CEO Chat now.")).toBeInTheDocument();
    expect(within(day).queryByRole("button", { name: /plan/ })).toBeNull();
    // What was pressed is gone, and the keyboard goes on from the card.
    await waitFor(() => expect(day).toHaveFocus());
    again({ preparing: { askedAt: TODAY_NOW, running: true, waiting: null } });
    expect(await within(day).findByText("An is writing a plan of your day…")).toBeInTheDocument();
    expect(a.calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });

  test("is the CEO's words and Orbit's facts, and is taken as it stands: every time that is free, each against what was read", async () => {
    const theirs = planOf({ slot: { start: "2026-11-20T14:00:00.000Z", end: "2026-11-20T14:30:00.000Z" }, version: 4 });
    const lines = [
      ceoPlanLine({ item: todayItem({ plan: planOf({ version: 3 }) }) }),
      ceoReviewLine(),
      ceoPlanLine({ key: "item:16000000-0000-4000-8000-000000000014", item: todayItem({ key: "item:16000000-0000-4000-8000-000000000014", label: "#14", title: "Tidy the docs", plan: theirs }), standing: "planned", slot: { day: TODAY_DAY, from: "14:00", until: "14:30" } }),
    ];
    const { a, s, onChanged } = open({ plan: utc({ lines, sources: { watched: 4, updated: 3, paused: 0, hidden: 0, behind: [] }, complete: false }) });
    a.on("POST", `${PLAN}/apply`, () => {
      const settled = utc({ lines, open: false, settled: { how: "applied", at: TODAY_NOW }, version: 2 });
      s.d = ceoDayView({ timezone: "UTC", plan: settled });
      return settled;
    });
    const day = await card("An's plan for today");
    expect(within(day).getByText("The login first: it holds everybody up.")).toBeInTheDocument();
    expect(within(within(day).getByRole("list", { name: "In this order" })).getAllByRole("listitem").map(text)).toEqual(["10:00 AM–10:30 AM#12 Fix the login", "10:30 AM–11:15 AM#34 Rework the cache", "You set aside 2:00 PM–2:30 PM#14 Tidy the docs"]);
    expect(within(day).getByText("3 of 4 sources were up to date.")).toBeInTheDocument();
    expect(within(day).getByText("Advice: nothing is set aside until you take it.")).toBeInTheDocument();
    await userEvent.click(within(day).getByRole("button", { name: "Set 2 times aside" }));
    // Taken, it is one line: the times are in the person's day, which the page reads again.
    expect(await within(day).findByText(/^You took this plan: 9:30\sAM\./)).toBeInTheDocument();
    expect(within(day).queryByRole("list")).toBeNull();
    expect(onChanged).toHaveBeenCalled();
    await waitFor(() => expect(day).toHaveFocus());
    const sent = a.calls.find((c) => c.method === "POST")!;
    expect(sent.body).toEqual({
      lines: [
        { key: ITEM_ISSUE, version: 3, slot: { day: TODAY_DAY, from: "10:00", until: "10:30" } },
        { key: ITEM_REVIEW, version: 0, slot: { day: TODAY_DAY, from: "10:30", until: "11:15" } },
      ],
    });
    expect(sent.headers["if-match"]).toBe('"1"');
  });

  test("is looked at closer, or put away; the day may have another", async () => {
    const { a, s, go } = open({ plan: utc(), runs: { used: 1, allowed: 2 } });
    a.on("POST", `${PLAN}/dismiss`, () => {
      const settled = utc({ open: false, settled: { how: "dismissed", at: TODAY_NOW }, version: 2 });
      s.d = ceoDayView({ timezone: "UTC", plan: settled, runs: { used: 1, allowed: 2 }, next: { at: "2026-11-23T08:00:00.000Z", period: "2026-11-23" } });
      return settled;
    });
    const day = await card("An's plan for today");
    expect(within(day).queryByText(/writes your next plan/)).toBeNull();
    await userEvent.click(within(day).getByRole("button", { name: "Change it first" }));
    expect(go).toHaveBeenLastCalledWith("today", `plan:${CEO_PLAN}`);
    await userEvent.click(within(day).getByRole("button", { name: "Put it away" }));
    expect(await within(day).findByText(/^You put this plan away: 9:30\sAM\./)).toBeInTheDocument();
    expect(a.calls.find((c) => c.method === "POST")!.headers["if-match"]).toBe('"1"');
    await userEvent.click(within(day).getByRole("link", { name: "Look closer" }));
    expect(go).toHaveBeenCalledTimes(2);
    expect(within(day).getByRole("button", { name: "Write another plan" })).toBeInTheDocument();
    expect(within(day).getByText("1 of 2 runs used today")).toBeInTheDocument();
    expect(within(day).getByText(/^An writes your next plan: Mon, Nov 23, 8:00\sAM\.$/)).toBeInTheDocument();
  });

  test("a long one is shown whole before it can be taken", async () => {
    const lines = [1, 2, 3, 4, 5, 6].map((n) => {
      const key = `item:16000000-0000-4000-8000-00000000002${n}`;
      return ceoPlanLine({ key, item: todayItem({ key, label: `#${n}`, title: `Number ${n}` }), slot: { day: TODAY_DAY, from: `1${n}:00`, until: `1${n}:30` } });
    });
    open({ plan: utc({ lines }) });
    const day = await card("An's plan for today");
    expect(within(day).getAllByRole("listitem")).toHaveLength(5);
    expect(within(day).queryByRole("button", { name: /aside/ })).toBeNull();
    await userEvent.click(within(day).getByRole("button", { name: "Show all 6" }));
    expect(within(day).getAllByRole("listitem")).toHaveLength(6);
    expect(within(day).getByRole("button", { name: "Set 6 times aside" })).toBeInTheDocument();
  });

  test("changed meanwhile, nothing is taken of it, and the latest is there to be read", async () => {
    const { a, s } = open({ plan: utc() });
    a.on("POST", `${PLAN}/apply`, () => withStatus(412, { error: { code: "stale_version", message: "This changed since you read it." } }));
    const day = await card("An's plan for today");
    await userEvent.click(within(day).getByRole("button", { name: "Set 2 times aside" }));
    expect(await within(day).findByText("This changed since the page read it: nothing was done.")).toBeInTheDocument();
    s.d = ceoDayView({ timezone: "UTC", plan: utc({ lines: [ceoPlanLine()], version: 2 }) });
    await userEvent.click(within(day).getByRole("button", { name: "Load the latest" }));
    expect(await within(day).findByRole("button", { name: "Set 1 time aside" })).toBeInTheDocument();
  });

  test("whose words may not be shown any more shows none of them", async () => {
    open({ plan: utc({ summary: null, lines: [ceoPlanLine({ item: null, why: null, standing: "hidden", slot: null }), ceoPlanLine({ key: ITEM_REVIEW, item: null, why: null, standing: "over", slot: null })] }) });
    const day = await card("An's plan for today");
    expect(within(day).getByText("What An wrote is not shown: something it was written from may not be shown now.")).toBeInTheDocument();
    expect(within(day).getAllByRole("listitem").map(text)).toEqual(["Not shown nowSomething Orbit may not show now", "Over by nowSomething that is over by now"]);
    expect(within(day).queryByRole("button", { name: /aside/ })).toBeNull();
  });
});

describe("when there is none", () => {
  const cases: [CeoDayBlock, string | null, string | null][] = [
    ["runtime_not_allowed", "Open Your CEO", "#/?settings=ceo"],
    ["budget_used", "Open Your CEO", "#/?settings=ceo"],
    ["briefing_off", "Open Today's settings", "#/?settings=today"],
    ["no_briefing", "Open Today's settings", "#/?settings=today"],
    ["no_company", "Create a company", "#/office"],
    ["no_ceo", "Open the Office", "#/office"],
    ["ceo_unavailable", "Open the Office", "#/office"],
    ["runtime_unsupported", "Open the Office", "#/office"],
    ["policy", "Open the policy", "#/governance/policy"],
    ["day_over", null, null],
    ["nothing_to_do", null, null],
  ];
  test.each(cases)("%s: what is in the way is said, with where it is put right", async (code, link, href) => {
    open({ blocked: { code, message: "This is why." } });
    const day = await card("Your day with An");
    expect(within(day).getByText(/^This is why\./)).toBeInTheDocument();
    expect(within(day).queryByRole("button", { name: /plan/i })).toBeNull();
    if (link === null) expect(within(day).queryByRole("link")).toBeNull();
    else expect(within(day).getByRole("link", { name: link })).toHaveAttribute("href", href);
  });

  test("a run that came to nothing says why, and another can be asked for", async () => {
    open({ failed: { code: "unusable", message: "An answered, but not with a plan Orbit could read.", at: TODAY_NOW }, runs: { used: 1, allowed: 2 } });
    const day = await card("Your day with An");
    expect(within(day).getByText("No plan came of it. An answered, but not with a plan Orbit could read.")).toBeInTheDocument();
    expect(within(day).getByRole("button", { name: "Write another plan" })).toBeInTheDocument();
  });

  test("a refusal says why, once what is in the way was read", async () => {
    const { a, s } = open({});
    a.on("POST", "/api/executive/day/prepare", () => {
      s.d = ceoDayView({ blocked: { code: "budget_used", message: "The 2 runs a day you allow are used." } });
      return withStatus(409, { error: { code: "budget_used", message: "The 2 runs a day you allow are used." } });
    });
    const day = await card("Your day with An");
    await userEvent.click(within(day).getByRole("button", { name: "Plan my day now" }));
    await waitFor(() => expect(within(day).queryByRole("button", { name: "Plan my day now" })).toBeNull());
    expect(within(day).getAllByText(/^The 2 runs a day you allow are used\./).length).toBeGreaterThan(0);
  });

  test("a day that could not be read can be read again; one the policy keeps back is the page's to say", async () => {
    let answer: unknown = withStatus(500, { error: { code: "internal", message: "Something went wrong on the server." } });
    fakeApi().on("GET", "/api/executive/day", () => answer);
    renderLive(
      <TodayNoticesProvider>
        <CeoDayCard m={M} go={vi.fn()} onChanged={vi.fn(async () => undefined)} />
      </TodayNoticesProvider>,
    );
    const broken = await card("Your day with your CEO");
    answer = withStatus(403, { error: { code: "policy_denied", message: "The policy denies today.read." } });
    await userEvent.click(within(broken).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: /day/ })).toBeNull());
  });
});

test("the questions of a day are at hand while the CEO is given it, and only then", async () => {
  const { again } = open({});
  const day = await card("Your day with An");
  await userEvent.click(within(day).getByRole("button", { name: "Ask An" }));
  const items = await screen.findAllByRole("menuitem");
  expect(items.map((x) => [x.textContent, x.getAttribute("href")])).toEqual([
    ["What should I handle before 10:00?", "#/ceo?ask=before"],
    ["Who is waiting for me?", "#/ceo?ask=waiting"],
    ["Which of my work already has a mission?", "#/ceo?ask=missions"],
    ["Plan my afternoon", "#/ceo?ask=afternoon"],
  ]);
  await userEvent.keyboard("{Escape}");
  again({ readsToday: false, blocked: { code: "runtime_not_allowed", message: "An runs on another AI now." } });
  await waitFor(() => expect(within(day).queryByRole("button", { name: "Ask An" })).toBeNull());
});
