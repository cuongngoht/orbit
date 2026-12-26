import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TodayNotices, TodayReminderView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { pushApp } from "../../testing/events";
import { fakeApi, withStatus, type FakeApi } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { renderLive } from "../../testing/render";
import { BRIEFING, historyEntry, ITEM_ISSUE, ITEM_REVIEW, REMINDER_TWO, reminderView, sourceBehind, TODAY_DAY, TODAY_NOW, todayNotices } from "../../testing/todayFixtures";
import { Reminders, TodayNoticesProvider, useTodayNotices } from "./Notices";
import { calendarDay } from "./words";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const M = { day: TODAY_DAY, timezone: "UTC", now: TODAY_NOW };
const changed = () => pushApp("office.changed", { areas: ["today"], version: 2, missionId: null });
const id = (n: number) => `4e000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const reads = (a: FakeApi) => a.calls.filter((c) => c.method === "GET" && c.path === "/api/today/reminders").length;

function Count() {
  return <output aria-label="to read">{useTodayNotices().count}</output>;
}

function open() {
  const go = vi.fn();
  renderLive(
    <TodayNoticesProvider>
      <Count />
      <Reminders m={M} go={go} />
    </TodayNoticesProvider>,
  );
  return go;
}

// The server's side: what is read is gone from the list.
function server(first: Partial<TodayNotices>) {
  const s = { view: todayNotices({ timezone: "UTC", ...first }) };
  const say = (over: Partial<TodayNotices>) => (s.view = todayNotices({ timezone: "UTC", ...over }));
  const a = fakeApi()
    .on("GET", "/api/today/reminders", () => s.view)
    .on("POST", "/api/today/reminders/read", (body) => {
      const { ids } = body as { ids: string[] };
      const reminders = s.view.reminders.filter((r) => !ids.includes(r.id));
      return say({ ...s.view, reminders, unread: s.view.unread - ids.length });
    });
  return { a, s, say };
}

const listed = () => within(screen.getByRole("list", { name: "Reminders" })).getAllByRole("listitem");
const OVERDUE = reminderView({ id: REMINDER_TWO, kind: "overdue", key: ITEM_REVIEW, label: "#34", title: "Rework the cache", at: null, due: { day: "2026-11-19", at: null, from: "Milestone v2" } });

describe("what the person was reminded of", () => {
  test("each says what it is about, why it is said now and by which time -- until they say they know; the first few, then all", async () => {
    const one = (n: number, over: Partial<TodayReminderView>) => reminderView({ id: id(n), key: `item:16000000-0000-4000-8000-00000000010${n}`, at: null, ...over });
    const kinds: TodayReminderView[] = [
      reminderView({ id: id(1) }),
      one(2, { kind: "slot", at: "2026-11-20T13:30:00.000Z", title: "Two" }),
      one(3, { kind: "due_soon", due: { day: "2026-11-21", at: null, from: null }, title: "Three" }),
      { ...OVERDUE, id: id(4) },
      one(5, { kind: "review_wait", at: "2026-11-19T05:00:00.000Z", title: "Five" }),
      one(6, { kind: "changed", change: historyEntry(9, { type: "due", detail: { from: "2026-11-30", to: "2026-11-24" } }), title: "Six" }),
    ];
    const { a } = server({ reminders: kinds, unread: 27 });
    const go = open();
    await waitFor(() => expect(screen.getByLabelText("to read")).toHaveTextContent("27"));
    expect(listed()).toHaveLength(3);
    await userEvent.click(screen.getByRole("button", { name: "Show all 6" }));
    expect(listed().map((li) => li.textContent!.replace(/\s+/g, " "))).toEqual([
      "#12 Fix the loginBack again you put it off until 9:30 AMGot it",
      "#12 TwoNow you set aside 1:30 PM for itGot it",
      "#12 ThreeDue soon due tomorrowGot it",
      "#34 Rework the cacheOverdue was due yesterday (Milestone v2)Got it",
      "#12 FiveReview waits your review has been asked for since yesterday, 5:00 AMGot it",
      `#12 SixChanged Due ${calendarDay("2026-11-24")}, was ${calendarDay("2026-11-30")}Got it`,
    ]);
    expect(screen.getByText("And 21 more.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("link", { name: "#12 Fix the login" }));
    expect(go).toHaveBeenLastCalledWith("today", ITEM_ISSUE);

    await userEvent.click(screen.getByRole("button", { name: "Got it: Fix the login" }));
    await waitFor(() => expect(listed()).toHaveLength(5));
    await waitFor(() => expect(screen.getByRole("button", { name: "Got it: Two" })).toHaveFocus());
    expect(screen.getByLabelText("to read")).toHaveTextContent("26");
    await userEvent.click(screen.getByRole("button", { name: "Got all of them" }));
    await waitFor(() => expect(screen.queryByRole("list", { name: "Reminders" })).toBeNull());
    expect(a.calls.filter((c) => c.method === "POST").map((c) => c.body)).toEqual([{ ids: [id(1)] }, { ids: [2, 3, 4, 5, 6].map(id) }]);
  });

  test("what was told of one thing is one entry, and one to say they know", async () => {
    const moved = reminderView({ id: id(8), key: ITEM_REVIEW, kind: "changed", at: null, label: "#34", title: "Rework the cache", change: historyEntry(9, { type: "due", detail: { from: "2026-11-30", to: "2026-11-19" } }) });
    const { a } = server({ reminders: [{ ...OVERDUE, id: id(7) }, reminderView({ id: id(1) }), moved], unread: 2 });
    open();
    await waitFor(() => expect(screen.getByLabelText("to read")).toHaveTextContent("2"));
    expect(listed().map((li) => li.textContent!.replace(/\s+/g, " "))).toEqual([
      `#34 Rework the cacheOverdue was due yesterday (Milestone v2)Changed Due ${calendarDay("2026-11-19")}, was ${calendarDay("2026-11-30")}Got it`,
      "#12 Fix the loginBack again you put it off until 9:30 AMGot it",
    ]);
    await userEvent.click(screen.getByRole("button", { name: "Got it: Rework the cache" }));
    await waitFor(() => expect(listed()).toHaveLength(1));
    expect(a.calls.filter((c) => c.method === "POST").map((c) => c.body)).toEqual([{ ids: [id(7), id(8)] }]);
  });

  test("one whose source does not answer is not told as if it held: what is behind is said, and what may not be shown is not named", async () => {
    server({
      unchecked: [
        reminderView({ toldAt: null, behind: sourceBehind({ title: "acme/app" }) }),
        reminderView({ id: REMINDER_TWO, toldAt: null, title: null, label: null, place: "acme/secret", behind: sourceBehind({ title: "acme/secret", standing: "access_lost" }) }),
      ],
    });
    open();
    expect(await screen.findByText("Reminders Orbit could not check.")).toBeInTheDocument();
    const [one, two] = screen.getAllByRole("listitem");
    expect(one!.textContent!.replace(/\s+/g, " ")).toBe("#12 Fix the login: you put it off until 9:30 AM. acme/app: could not be read.");
    expect(two!.textContent!.replace(/\s+/g, " ")).toBe("Something in acme/secret: you put it off until 9:30 AM. acme/secret: no longer readable with your account.");
    expect(within(two!).queryByRole("link")).toBeNull();
    // They are not among what there is to read: nothing says yet that they hold.
    expect(screen.getByLabelText("to read")).toHaveTextContent("0");
    expect(screen.queryByRole("button", { name: /Got it/ })).toBeNull();
  });

  test("with nothing to tell there is nothing on the page; a refusal of Got it is said beside it", async () => {
    const { a, say } = server({});
    open();
    await waitFor(() => expect(reads(a)).toBe(1));
    expect(screen.queryByRole("heading", { name: "Reminders" })).toBeNull();
    say({ reminders: [reminderView()] });
    changed();
    const got = await screen.findByRole("button", { name: "Got it: Fix the login" });
    a.on("POST", "/api/today/reminders/read", () => withStatus(503, { error: { code: "unavailable", message: "The database is starting." } }));
    await userEvent.click(got);
    expect(await screen.findByText("The database is starting.")).toBeInTheDocument();
    expect(listed()).toHaveLength(1);
  });
});

describe("a reminder as it comes, on whatever page is open", () => {
  const passing = (text: string | RegExp) => screen.queryByText(text, { selector: "[class*=fui-ToastTitle] *, [class*=fui-ToastTitle]" });

  test("what was there when the page was opened is only counted; what comes after is said, once, with a way to it", async () => {
    const { a, say } = server({ reminders: [OVERDUE], unread: 1 });
    open();
    await waitFor(() => expect(screen.getByLabelText("to read")).toHaveTextContent("1"));
    expect(passing(/Rework the cache/)).toBeNull();
    say({ reminders: [reminderView(), OVERDUE], unread: 2 });
    changed();
    expect(await screen.findByText("Back again: Fix the login")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open" })).toHaveAttribute("href", `#/office/today/${encodeURIComponent(ITEM_ISSUE)}`);
    expect(passing(/Rework the cache/)).toBeNull();
    // Read again with nothing new, nothing is said again.
    changed();
    await waitFor(() => expect(reads(a)).toBe(3));
    expect(screen.getAllByText("Back again: Fix the login")).toHaveLength(1);
  });

  test("the briefing of the day is said when it is made, and counts until it is read; many reminders at once are said in one", async () => {
    const { say } = server({});
    open();
    await waitFor(() => expect(screen.getByLabelText("to read")).toHaveTextContent("0"));
    say({ briefing: { id: BRIEFING, period: TODAY_DAY }, reminders: [1, 2, 3, 4].map((n) => reminderView({ id: id(n), key: `item:16000000-0000-4000-8000-00000000010${n}`, title: `Number ${n}` })) });
    changed();
    expect(await screen.findByText("4 new reminders")).toBeInTheDocument();
    expect(await screen.findByText("Your briefing of Friday, November 20 is ready")).toBeInTheDocument();
    expect(passing(/Number 1/)).toBeNull();
    expect(screen.getByLabelText("to read")).toHaveTextContent("5");
    expect(screen.getAllByRole("link", { name: "Open" }).map((l) => l.getAttribute("href")).sort()).toEqual(["#/office/today", `#/office/today/${encodeURIComponent(`briefing:${TODAY_DAY}`)}`]);
  });

  test("refused by the account's own rules, it asks no more until they change", async () => {
    let allowed = false;
    const a = fakeApi().on("GET", "/api/today/reminders", () => (allowed ? todayNotices({ reminders: [reminderView()] }) : withStatus(403, { error: { code: "policy_denied", message: "The policy does not let you see Orbit Today." } })));
    open();
    await waitFor(() => expect(reads(a)).toBe(1));
    changed();
    changed();
    await new Promise((r) => setTimeout(r, 400));
    expect(reads(a)).toBe(1);
    allowed = true;
    pushApp("governance.changed", { area: "policy", id: "rev-2" });
    await waitFor(() => expect(screen.getByLabelText("to read")).toHaveTextContent("1"));
    expect(reads(a)).toBe(2);
    // And what they take back is gone from the page at once.
    allowed = false;
    pushApp("governance.changed", { area: "policy", id: "rev-3" });
    await waitFor(() => expect(reads(a)).toBe(3));
    await waitFor(() => expect(screen.getByLabelText("to read")).toHaveTextContent("0"));
    expect(screen.queryByRole("link", { name: "#12 Fix the login" })).toBeNull();
  });
});
