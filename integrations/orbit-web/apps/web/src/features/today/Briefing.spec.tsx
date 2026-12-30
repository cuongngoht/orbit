import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TodayBriefingView, TodayPreferences } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { browserTimeZone } from "../../components/TimeZoneSelect";
import { rememberSession } from "../../services/account";
import { pushApp } from "../../testing/events";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { renderLive } from "../../testing/render";
import { agendaEntry, BRIEFING, briefingLine, briefingSummary, briefingView, ceoDayView, DECISION, historyEntry, ITEM_ISSUE, orbitItem, reminderView, reviewItem, SOURCE_APP, SOURCE_DOCS, syncRun, syncRuns, TODAY_DAY, TODAY_NOW, todayBoard, todayItem, todayNotices, todayPreferences } from "../../testing/todayFixtures";
import { TodayBriefingPage } from "./Briefing";
import { TodayNoticesProvider } from "./Notices";
import { TodayPage } from "./TodayPage";
import { calendarDay } from "./words";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const region = (name: string) => screen.getByRole("region", { name });
const lines = (name: string) =>
  within(region(name))
    .getAllByRole("listitem")
    .map((li) => li.textContent!.replace(/\s+/g, " ").trim());
const at = `/api/today/briefings/${TODAY_DAY}`;

function openList() {
  const go = vi.fn();
  renderLive(
    <TodayNoticesProvider>
      <TodayPage params={null} go={go} keep={vi.fn()} />
    </TodayNoticesProvider>,
  );
  return go;
}

describe("the briefing, on Orbit Today", () => {
  const board = (over: Parameters<typeof todayBoard>[1]) =>
    fakeApi()
      .on("GET", "/api/today/sync-runs", () => syncRuns(syncRun()))
      .on("GET", "/api/today", () => todayBoard([todayItem()], over));

  test("one that was not read is there to be opened, with what happened since the one before; one that was is a link", async () => {
    let readAt: string | null = null;
    board({}).on("GET", "/api/today", () => todayBoard([todayItem()], { timezone: "UTC", briefing: briefingSummary({ timezone: "UTC", readAt, news: { new: 2, changed: 1, done: 0 } }) }));
    const go = openList();
    const card = await screen.findByRole("region", { name: "Your briefing of Friday, November 20 is ready" });
    expect(card.textContent!.replace(/\s+/g, " ")).toContain("Since yesterday, 8:00 AM: 2 new, 1 changed, 0 ended.");
    await userEvent.click(within(card).getByRole("button", { name: "Read it" }));
    expect(go).toHaveBeenLastCalledWith("today", `briefing:${TODAY_DAY}`);
    readAt = TODAY_NOW;
    pushApp("office.changed", { areas: ["today"], version: 2, missionId: null });
    const link = await screen.findByRole("link", { name: "Today's briefing" });
    expect(screen.queryByRole("region", { name: /is ready/ })).toBeNull();
    await userEvent.click(link);
    expect(go).toHaveBeenLastCalledWith("today", `briefing:${TODAY_DAY}`);
  });

  test("before they said how their day runs, what Orbit suggests is turned on with one press -- where they are, against what was read", async () => {
    let day = false;
    const saved: unknown[] = [];
    const a = board({})
      .on("GET", "/api/today", () => todayBoard([todayItem()], { setup: { company: false, connections: 1, day, certificateRunsOutAt: null } }))
      .on("GET", "/api/today/preferences", () => todayPreferences({ timezone: "UTC" }))
      .on("PUT", "/api/today/preferences", (body) => {
        saved.push(body);
        day = true;
        return todayPreferences({ ...(body as TodayPreferences), saved: true, version: 1, nextBriefing: { at: "2026-11-23T08:00:00.000Z", period: "2026-11-23" } });
      });
    openList();
    const offer = await screen.findByRole("region", { name: "Start each working day with a briefing" });
    expect(within(offer).getByRole("link", { name: "Choose the times…" })).toHaveAttribute("href", "#/?settings=today");
    await userEvent.click(within(offer).getByRole("button", { name: `Turn on at 08:00, in ${browserTimeZone()}` }));
    await waitFor(() => expect(screen.queryByRole("region", { name: /Start each working day/ })).toBeNull());
    expect(await screen.findByText(/^Your first briefing: Mon, Nov 23, /)).toBeInTheDocument();
    const { saved: _saved, nextBriefing: _next, updatedAt: _at, version: _version, ...suggested } = todayPreferences();
    expect(saved).toEqual([{ ...suggested, timezone: browserTimeZone() }]);
    expect(a.calls.find((c) => c.method === "PUT")!.headers["if-match"]).toBe('"0"');
  });

  test("with nothing connected and no company there is nothing to brief on, and nothing is offered", async () => {
    const a = board({ setup: { company: false, connections: 0, day: false, certificateRunsOutAt: null } });
    openList();
    expect(await screen.findByRole("heading", { name: "1 thing needs you" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /Start each working day/ })).toBeNull();
    expect(a.calls.map((c) => c.path)).not.toContain("/api/today/preferences");
  });

  test("the time they set aside is listed, the next first, with what runs into what; the first few, then all", async () => {
    const [one, two] = [todayItem(), reviewItem()];
    const more = [3, 4, 5, 6].map((n) => agendaEntry(todayItem({ key: `item:16000000-0000-4000-8000-00000000001${n}`, label: `#${n}`, title: `Number ${n}` }), `2026-11-2${n}T09:00:00.000Z`, `2026-11-2${n}T10:00:00.000Z`));
    board({ timezone: "UTC", agenda: [agendaEntry(one, "2026-11-20T10:00:00.000Z", "2026-11-20T11:00:00.000Z", [two.key]), agendaEntry(two, "2026-11-20T10:30:00.000Z", "2026-11-20T11:30:00.000Z", [one.key]), ...more] });
    const go = openList();
    const agenda = await screen.findByRole("region", { name: "Time you set aside" });
    expect(within(agenda).getAllByRole("listitem").map((li) => li.textContent!.replace(/\s+/g, " "))).toEqual([
      "10:00 AM–11:00 AM#12 Fix the loginRuns into “Rework the cache”",
      "10:30 AM–11:30 AM#34 Rework the cacheRuns into “Fix the login”",
      "Mon, Nov 23, 9:00 AM–10:00 AM#3 Number 3",
      "Tue, Nov 24, 9:00 AM–10:00 AM#4 Number 4",
      "Wed, Nov 25, 9:00 AM–10:00 AM#5 Number 5",
    ]);
    await userEvent.click(within(agenda).getByRole("button", { name: "Show all 6" }));
    expect(within(agenda).getAllByRole("listitem")).toHaveLength(6);
    await userEvent.click(within(agenda).getByRole("link", { name: "#12 Fix the login" }));
    expect(go).toHaveBeenLastCalledWith("today", ITEM_ISSUE);
  });
});

describe("where each part of Orbit Today stands", () => {
  const originalMatchMedia = window.matchMedia;
  afterEach(() => Object.defineProperty(window, "matchMedia", { writable: true, value: originalMatchMedia }));
  // A window this wide, for the queries a page asks about it.
  const wide = (px: number) =>
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: (query: string) => {
        const max = /max-width: (\d+)px/.exec(query);
        return { matches: max !== null && px <= Number(max[1]), media: query, onchange: null, addEventListener: () => {}, removeEventListener: () => {} };
      },
    });
  const regions = async (company = true) => {
    fakeApi()
      .on("GET", "/api/today/sync-runs", () => syncRuns(syncRun()))
      .on("GET", "/api/executive/day", () => ceoDayView())
      .on("GET", "/api/today/reminders", () => todayNotices({ reminders: [reminderView()] }))
      .on("GET", "/api/today", () => todayBoard([orbitItem(), todayItem()], { briefing: briefingSummary(), setup: { company, connections: 1, day: true, certificateRunsOutAt: null }, agenda: [agendaEntry(todayItem(), "2026-11-20T10:00:00.000Z", "2026-11-20T11:00:00.000Z")] }));
    openList();
    await screen.findByRole("region", { name: "Reminders" });
    if (company) await screen.findByRole("region", { name: CEO });
    return screen.getAllByRole("region").map((r) => r.getAttribute("aria-labelledby")!.split(" ").map((id) => document.getElementById(id)!.textContent).join(" "));
  };
  const BRIEFED = "Your briefing of Friday, November 20 is ready";
  const CEO = "Your day with An";

  test("on a wide window the things themselves come first, and what is told stands beside them", async () => {
    wide(1440);
    expect(await regions()).toEqual(["2 things need you", "Needs your decision", "Today", BRIEFED, CEO, "Reminders", "Time you set aside"]);
  });

  test("on a narrower one what is told comes before them, and the time set aside after", async () => {
    wide(390);
    expect(await regions()).toEqual(["2 things need you", BRIEFED, CEO, "Reminders", "Needs your decision", "Today", "Time you set aside"]);
  });

  test("with no company there is no CEO to speak of", async () => {
    wide(390);
    expect(await regions(false)).toEqual(["2 things need you", BRIEFED, "Reminders", "Needs your decision", "Today", "Time you set aside"]);
  });
});

describe("a briefing, on its page", () => {
  function open(first: TodayBriefingView, period = first.period) {
    const s = { b: first };
    const go = vi.fn();
    const a = fakeApi()
      .on("GET", `/api/today/briefings/${period}`, () => s.b)
      .on("GET", "/api/today/briefings", () => ({ briefings: [briefingSummary()], nextCursor: null, asOf: TODAY_NOW }))
      .on("POST", `/api/today/briefings/${period}/read`, () => ((s.b = { ...s.b, readAt: TODAY_NOW }), briefingSummary({ readAt: TODAY_NOW })));
    renderLive(<TodayBriefingPage period={period} go={go} />);
    return { a, go, s };
  }

  test("says how things stood when it was made: what came first and why, each section with its number, what happened to a thing since the one before -- and is read by being opened, once", async () => {
    const moved = briefingLine(todayItem({ key: "item:16000000-0000-4000-8000-000000000009", title: "Renew the certificate", label: "#9" }), { changes: [historyEntry(21, { type: "due", detail: { from: null, to: "2026-11-24" } }), historyEntry(20, { type: "state", detail: { from: "New", to: "Active" } })] });
    const ended = briefingLine(reviewItem({ key: "item:16000000-0000-4000-8000-00000000000a", title: "Drop the old API", label: "#31", group: "done", done: { at: "2026-11-19T15:00:00.000Z", how: "reviewed", said: null } }), { ended: { at: "2026-11-19T15:00:00.000Z", how: "reviewed", said: null } });
    const still = briefingLine(todayItem({ key: "item:16000000-0000-4000-8000-00000000000b", title: "Tidy the docs", label: "#5" }), { stillSince: "2026-11-10T08:00:00.000Z" });
    const { a, go } = open(
      briefingView({
        timezone: "UTC",
        top: [briefingLine(orbitItem()), briefingLine(todayItem(), { pinned: true, due: { day: "2026-11-20", at: null, from: "Milestone v2" }, tier: "due_today" })],
        parts: [
          { section: "decide", total: 1, lines: [briefingLine(orbitItem())] },
          { section: "changed", total: 14, lines: [moved] },
          { section: "done", total: 1, lines: [ended] },
          { section: "stale", total: 1, lines: [still] },
        ],
      }),
    );
    expect(await screen.findByRole("heading", { name: "Briefing of Friday, November 20" })).toBeInTheDocument();
    expect(screen.getByText("2 things needed you.")).toBeInTheDocument();
    expect(screen.getByText(/^Since yesterday, 8:00\sAM: 1 new, 1 changed, 0 ended\.$/)).toBeInTheDocument();
    expect(lines("What came first")).toEqual(["Which market comes first?Provide information · Market planBlocks work", "#12 Fix the loginacme/app · BugPinned by you · due today (Milestone v2)"]);
    expect(lines("Changed")).toEqual([`#9 Renew the certificateacme/app · BugDue ${calendarDay("2026-11-24")}; it had no date before · State: New → Active`]);
    expect(within(region("Changed")).getByText("14")).toBeInTheDocument();
    expect(within(region("Changed")).getByText("And 13 more.")).toBeInTheDocument();
    expect(lines("Ended")).toEqual(["#31 Drop the old APIacme/app · Pull requestyou reviewed it, yesterday, 3:00 PM"]);
    expect(lines("Not moving")).toEqual(["#5 Tidy the docsacme/app · BugOrbit saw nothing happen to it since Tue, Nov 10, 8:00 AM"]);
    await userEvent.click(within(region("Needs your decision")).getByRole("link", { name: "Which market comes first?" }));
    expect(go).toHaveBeenLastCalledWith("today", DECISION);
    await waitFor(() => expect(a.calls.filter((c) => c.method === "POST").map((c) => c.path)).toEqual([`${at}/read`]));
    pushApp("office.changed", { areas: ["today"], version: 2, missionId: null });
    await waitFor(() => expect(a.calls.filter((c) => c.path === at).length).toBe(2));
    expect(a.calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });

  test("what became of a thing since is said beside it; what the person may not see now is not named; Orbit's own keeps what it was called", async () => {
    open(
      briefingView({
        timezone: "UTC",
        top: [],
        parts: [
          { section: "review", total: 2, lines: [briefingLine(reviewItem({ group: "done", done: { at: "2026-11-20T09:00:00.000Z", how: "closed", said: null } })), { ...briefingLine(todayItem()), item: null }] },
          { section: "decide", total: 1, lines: [{ ...briefingLine(orbitItem()), item: null, title: "Which market comes first?" }] },
        ],
      }),
    );
    await screen.findByRole("heading", { name: "Briefing of Friday, November 20" });
    expect(lines("Waiting for your review")).toEqual(["#34 Rework the cacheacme/app · Pull requestSince then: closed, 9:00 AM", "Something Orbit may not show now"]);
    expect(lines("Needs your decision")).toEqual(["Which market comes first?"]);
    expect(within(region("Needs your decision")).queryByRole("link")).toBeNull();
    expect(screen.queryByText(/Fix the login/)).toBeNull();
  });

  test("one made while something could not be read says so, and never that nothing needed them; the first one says it is the first", async () => {
    const behind = { sourceId: SOURCE_DOCS, provider: "github" as const, title: "acme/docs", standing: "failing" as const, trouble: null, lastSuccessAt: "2026-11-19T08:30:00.000Z" };
    open(
      briefingView({
        timezone: "UTC",
        needsYou: 0,
        first: true,
        since: null,
        complete: false,
        top: [],
        parts: [],
        sources: { watched: 3, updated: 1, paused: 1, hidden: 2, behind: [behind, { ...behind, sourceId: SOURCE_APP, title: null, provider: null, standing: "access_lost", lastSuccessAt: null }] },
      }),
    );
    expect(await screen.findByText("As far as Orbit knew, nothing needed you.")).toBeInTheDocument();
    expect(screen.queryByText("Nothing needed you.")).toBeNull();
    expect(screen.getByText("The first one: how things stood when it was made.")).toBeInTheDocument();
    expect(screen.getByText(/1 of 3 sources were up to date\. 1 source was paused\. 2 things were left out/)).toBeInTheDocument();
    const said = screen.getAllByRole("listitem").map((li) => li.textContent!.replace(/\s+/g, " "));
    expect(said).toContain("acme/docs: could not be read. Last read yesterday, 8:30 AM.");
    expect(said).toContain("A source you no longer watch: no longer readable with your account.");
  });

  test.each([
    ["everything watched was read", { complete: true }, "Nothing needed you.", "Nothing happened since yesterday, 8:00 AM."],
    ["everything watched was paused", { complete: false, sources: { watched: 0, updated: 0, paused: 2, hidden: 0, behind: [] } }, "As far as Orbit knew, nothing needed you.", "As far as Orbit knew, nothing happened since yesterday, 8:00 AM."],
    ["nothing was watched", { complete: false, sources: { watched: 0, updated: 0, paused: 0, hidden: 0, behind: [] } }, "As far as Orbit knew, nothing needed you.", "As far as Orbit knew, nothing happened since yesterday, 8:00 AM."],
  ])("a quiet day is told by what was known of it: %s", async (_, over, needed, happened) => {
    open(briefingView({ timezone: "UTC", needsYou: 0, news: { new: 0, changed: 0, done: 0 }, top: [], parts: [], ...over }));
    expect(await screen.findByText(needed)).toBeInTheDocument();
    expect(screen.getByText(happened)).toBeInTheDocument();
  });

  test("the others are listed, the newest first, and go on by their cursor; this one is not among them", async () => {
    const other = (day: string, over = {}) => briefingSummary({ id: `${BRIEFING.slice(0, -2)}${day.slice(-2)}`, period: day, readAt: TODAY_NOW, needsYou: 4, ...over });
    const { a, go } = open(briefingView());
    a.on("GET", "/api/today/briefings", (_, url) => (url.searchParams.get("cursor") === null ? { briefings: [briefingSummary(), other("2026-11-19")], nextCursor: "2026-11-19", asOf: TODAY_NOW } : { briefings: [other("2026-11-18", { readAt: null })], nextCursor: null, asOf: TODAY_NOW }));
    const list = await screen.findByRole("region", { name: "Other briefings" });
    expect(lines("Other briefings")).toEqual(["Thursday, November 194 needed you"]);
    await userEvent.click(within(list).getByRole("button", { name: "Show more" }));
    await waitFor(() => expect(lines("Other briefings")).toEqual(["Thursday, November 194 needed you", "Wednesday, November 184 needed you · not read yet"]));
    await userEvent.click(within(list).getByRole("link", { name: "Thursday, November 19" }));
    expect(go).toHaveBeenLastCalledWith("today", "briefing:2026-11-19");
  });

  test("a day without one leads back to the list; a policy that refuses it says so", async () => {
    const go = vi.fn();
    const a = fakeApi();
    renderLive(<TodayBriefingPage period="2026-11-21" go={go} />);
    expect(await screen.findByText("There is no briefing for this day")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Back to Today" }));
    expect(go).toHaveBeenLastCalledWith("today");
    a.on("GET", "/api/today/briefings/2026-11-21", () => withStatus(403, { error: { code: "policy_denied", message: "The policy does not let you see Orbit Today." } }));
    pushApp("governance.changed", { area: "policy", id: "rev-2" });
    expect(await screen.findByText("Orbit may not show this")).toBeInTheDocument();
  });
});
