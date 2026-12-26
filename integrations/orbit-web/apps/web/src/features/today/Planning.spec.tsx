import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { IF_MATCH_HEADER, NO_TODAY_PLAN, type ChangeTodayPlan, type TodayAgendaEntry, type TodayItemView, type TodayPlan } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { renderLive } from "../../testing/render";
import { agendaEntry, ITEM_ISSUE, ITEM_REVIEW, itemDetail, planOf, reviewItem, syncRun, syncRuns, todayBoard, todayItem } from "../../testing/todayFixtures";
import { TodayNoticesProvider } from "./Notices";
import { TodayItemPage } from "./TodayItemPage";
import { TodayPage } from "./TodayPage";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const THIRD = "item:16000000-0000-4000-8000-000000000003";
const group = (name: string) => screen.getByRole("region", { name });
const titles = (name: string) =>
  within(group(name))
    .getAllByRole("listitem")
    .map((li) => within(li).getAllByRole("link")[0]!.textContent);
const planOfKey = (key: string) => `/api/today/items/${encodeURIComponent(key)}/plan`;

interface Kept {
  items: TodayItemView[];
  // What the change of a plan is answered with instead, once.
  refuse?: unknown;
  overlaps?: TodayAgendaEntry[];
  now?: string;
}

// The server's side of it: each plan with its version, and the pinned first, in the person's order.
function server(first: TodayItemView[]) {
  const s: Kept = { items: first };
  const put = (key: string, over: Partial<TodayItemView>) => (s.items = s.items.map((i) => (i.key === key ? { ...i, ...over } : i)));
  const planned = (p: TodayPlan, c: ChangeTodayPlan): TodayPlan => {
    const snoozedUntil = c.snooze === undefined ? p.snoozedUntil : c.snooze === null ? null : "2026-11-23T01:00:00.000Z";
    const slot = c.slot === undefined ? p.slot : c.slot === null ? null : { start: `${c.slot.day}T${c.slot.from}:00.000Z`, end: `${c.slot.day}T${c.slot.until}:00.000Z` };
    const waitingOn = c.waitingOn === undefined ? p.waitingOn : c.waitingOn === null ? null : { who: c.waitingOn, since: "2026-11-20T09:30:00.000Z" };
    return { pinned: c.pinned ?? p.pinned, slot, snoozedUntil, waitingOn, version: p.version + 1 };
  };
  const api = fakeApi()
    .on("GET", "/api/today/sync-runs", () => syncRuns(syncRun()))
    .on("GET", "/api/today", () => todayBoard(s.items, { timezone: "UTC", ...(s.now === undefined ? {} : { asOf: s.now }) }))
    .on("PATCH", /\/plan$/, (body, url) => {
      if (s.refuse !== undefined) {
        const said = s.refuse;
        s.refuse = undefined;
        return said;
      }
      const key = decodeURIComponent(url.pathname.split("/").at(-2)!);
      const item = s.items.find((i) => i.key === key)!;
      const plan = planned(item.plan, body as ChangeTodayPlan);
      put(key, { plan, group: plan.snoozedUntil !== null || plan.waitingOn !== null ? "waiting" : "today" });
      return { key, plan, overlaps: s.overlaps ?? [] };
    })
    .on("PUT", "/api/today/pins", (body) => {
      const { keys } = body as { keys: string[] };
      s.items = [...keys.map((k) => s.items.find((i) => i.key === k)!), ...s.items.filter((i) => !keys.includes(i.key))];
      return { keys };
    });
  const changes = () => api.calls.filter((c) => c.method !== "GET").map((c) => [c.method, c.path, c.body, c.headers[IF_MATCH_HEADER] ?? null]);
  return { s, api, put, changes };
}

const openList = () =>
  renderLive(
    <TodayNoticesProvider>
      <TodayPage params={null} go={vi.fn()} keep={vi.fn()} />
    </TodayNoticesProvider>,
  );
const menuOf = (title: string) => screen.findByRole("button", { name: `Plan: ${title}` });
async function choose(title: string, what: string) {
  await userEvent.click(await menuOf(title));
  await userEvent.click(await screen.findByRole("menuitem", { name: what }));
}

describe("the plan of a thing, from its row", () => {
  test("pinned, it comes first, against the plan that was read; unpinned, it goes back -- and the keyboard stays with it", async () => {
    const { changes, s } = server([reviewItem(), todayItem()]);
    openList();
    await choose("Fix the login", "Pin to the top");
    s.items = [...s.items].reverse();
    await waitFor(() => expect(within(group("Today")).getByRole("img", { name: "Pinned" })).toBeInTheDocument());
    expect(changes()).toEqual([["PATCH", planOfKey(ITEM_ISSUE), { pinned: true }, '"0"']]);
    // One alone among the pinned has nowhere to move to.
    await userEvent.click(await menuOf("Fix the login"));
    expect(await screen.findByRole("menuitem", { name: "Move up" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("menuitem", { name: "Move down" })).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(screen.getByRole("menuitem", { name: "Unpin" }));
    await waitFor(() => expect(within(group("Today")).queryByRole("img", { name: "Pinned" })).toBeNull());
    expect(changes().at(-1)).toEqual(["PATCH", planOfKey(ITEM_ISSUE), { pinned: false }, '"1"']);
    await waitFor(async () => expect(await menuOf("Fix the login")).toHaveFocus());
  });

  test("the pinned change places with the one shown next to them, and the whole of the order is sent", async () => {
    const pinned = (item: TodayItemView) => ({ ...item, plan: planOf({ pinned: true }) });
    // One of them is in another group: it keeps its place in the order.
    const elsewhere = pinned(todayItem({ key: THIRD, group: "waiting", title: "Ask for the logo", label: "#50" }));
    const { changes } = server([pinned(todayItem()), elsewhere, pinned(reviewItem())]);
    openList();
    expect(await screen.findByRole("region", { name: "Today" })).toBeInTheDocument();
    expect(titles("Today")).toEqual(["#12 Fix the login", "#34 Rework the cache"]);
    await choose("Rework the cache", "Move up");
    await waitFor(() => expect(titles("Today")).toEqual(["#34 Rework the cache", "#12 Fix the login"]));
    expect(changes()).toEqual([["PUT", "/api/today/pins", { keys: [ITEM_REVIEW, ITEM_ISSUE, THIRD] }, null]]);
    await choose("Rework the cache", "Move down");
    await waitFor(() => expect(titles("Today")).toEqual(["#12 Fix the login", "#34 Rework the cache"]));
    expect(changes().at(-1)).toEqual(["PUT", "/api/today/pins", { keys: [ITEM_ISSUE, ITEM_REVIEW, THIRD] }, null]);
  });

  test("a time is set aside by the person's own clock, from the next half hour; one that runs into another is kept, and said, and can be moved at once", async () => {
    const { changes, s } = server([todayItem(), reviewItem()]);
    openList();
    await choose("Fix the login", "Set aside a time…");
    const dialog = await screen.findByRole("dialog", { name: "Set aside a time" });
    const field = (name: string) => within(dialog).getByLabelText(new RegExp(`^${name}`));
    // It is half past nine for them: the next half hour begins at ten.
    expect(field("Day")).toHaveValue("2026-11-20");
    expect(field("From")).toHaveValue("10:00");
    expect(field("Until")).toHaveValue("10:30");
    // An end before the start is said here, and asked of nobody.
    await userEvent.clear(field("From"));
    await userEvent.type(field("From"), "11:00");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByText("Choose an end 5 minutes to 12 hours after the start, on the same day.")).toBeInTheDocument();
    expect(changes()).toEqual([]);

    s.overlaps = [agendaEntry(reviewItem(), "2026-11-20T11:00:00.000Z", "2026-11-20T12:00:00.000Z", [ITEM_ISSUE])];
    await userEvent.clear(field("Until"));
    await userEvent.type(field("Until"), "11:30");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByText(/Saved, but it runs into “Rework the cache”\./)).toBeInTheDocument();
    expect(changes()).toEqual([["PATCH", planOfKey(ITEM_ISSUE), { slot: { day: "2026-11-20", from: "11:00", until: "11:30" } }, '"0"']]);
    // The next save is against what the first one made.
    s.overlaps = [];
    await userEvent.clear(field("From"));
    await userEvent.type(field("From"), "10:30");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(changes().at(-1)).toEqual(["PATCH", planOfKey(ITEM_ISSUE), { slot: { day: "2026-11-20", from: "10:30", until: "11:30" } }, '"1"']);
    expect(await screen.findByText(/^Time set aside: 10:30\sAM–11:30\sAM$/)).toBeInTheDocument();
    await waitFor(async () => expect(await menuOf("Fix the login")).toHaveFocus());
    await choose("Fix the login", "Take back the time");
    await waitFor(() => expect(screen.queryByText(/^Time set aside/)).toBeNull());
  });

  test("late in the day the time offered is the next morning's", async () => {
    const { s } = server([todayItem()]);
    s.now = "2026-11-20T23:10:00.000Z";
    openList();
    await choose("Fix the login", "Set aside a time…");
    const dialog = await screen.findByRole("dialog", { name: "Set aside a time" });
    expect(within(dialog).getByLabelText(/^Day/)).toHaveValue("2026-11-21");
    expect(within(dialog).getByLabelText(/^From/)).toHaveValue("09:00");
  });

  test("put off, it leaves for Waiting, and that is said with when it comes back; brought back, it is the person's again", async () => {
    const { changes } = server([todayItem(), reviewItem()]);
    openList();
    await choose("Fix the login", "Until the next working day");
    await waitFor(() => expect(titles("Waiting")).toEqual(["#12 Fix the login"]));
    expect(within(group("Waiting")).getByText(/^Put off until Mon, Nov 23, 1:00\sAM$/)).toBeInTheDocument();
    expect(await screen.findByText(/^“Fix the login” is put off until Mon, Nov 23, 1:00\sAM\.$/)).toBeInTheDocument();
    // What it was is where it was: the keyboard goes on from its group.
    await waitFor(() => expect(group("Today")).toHaveFocus());
    await choose("Fix the login", "Bring it back now");
    await waitFor(() => expect(titles("Today")).toHaveLength(2));
    await choose("Fix the login", "For an hour");
    await waitFor(() => expect(titles("Waiting")).toHaveLength(1));
    expect(changes().map((c) => c[2])).toEqual([{ snooze: { next: "work_day" } }, { snooze: null }, { snooze: { minutes: 60 } }]);
    expect(changes().map((c) => c[3])).toEqual(['"0"', '"1"', '"2"']);
  });

  test("until a time of their own, or for somebody: each asks for what it needs, and says where the thing went", async () => {
    const { changes } = server([todayItem(), reviewItem()]);
    openList();
    await choose("Fix the login", "Until a time…");
    const until = await screen.findByRole("dialog", { name: "Put off until a time" });
    expect(within(until).getByLabelText(/^Day/)).toHaveValue("2026-11-21");
    expect(within(until).getByLabelText(/^Time/)).toHaveValue("09:00");
    await userEvent.clear(within(until).getByLabelText(/^Time/));
    await userEvent.type(within(until).getByLabelText(/^Time/), "13:30");
    await userEvent.click(within(until).getByRole("button", { name: "Put off" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText(/^“Fix the login” is put off until/)).toBeInTheDocument();

    await choose("Rework the cache", "Waiting for somebody…");
    const who = await screen.findByRole("dialog", { name: "Waiting for somebody" });
    await userEvent.type(within(who).getByRole("textbox", { name: /^Whom do you wait for/ }), "Contoso's legal team");
    await userEvent.click(within(who).getByRole("button", { name: "Save" }));
    expect(await screen.findByText("“Rework the cache” is under Waiting: you wait for Contoso's legal team.")).toBeInTheDocument();
    await waitFor(() => expect(titles("Waiting")).toHaveLength(2));
    expect(within(group("Waiting")).getByText(/^Waiting for Contoso's legal team since 9:30\sAM$/)).toBeInTheDocument();
    expect(changes().map((c) => c[2])).toEqual([{ snooze: { day: "2026-11-21", time: "13:30" } }, { waitingOn: "Contoso's legal team" }]);
    await choose("Rework the cache", "No longer waiting");
    await waitFor(() => expect(titles("Today")).toEqual(["#34 Rework the cache"]));
  });

  test("a refusal is said where it was asked: under the row, or in the dialog; one made against an old plan offers the newest", async () => {
    const { s, put, changes } = server([todayItem()]);
    openList();
    s.refuse = withStatus(422, { error: { code: "no_work_day", message: "None of the next 60 days is a working day." } });
    await choose("Fix the login", "Until the next working day");
    expect(await within(group("Today")).findByText("None of the next 60 days is a working day.")).toBeInTheDocument();
    expect(titles("Today")).toEqual(["#12 Fix the login"]);

    s.refuse = withStatus(412, { error: { code: "stale_version", message: "It was changed since." } });
    await choose("Fix the login", "Set aside a time…");
    const dialog = await screen.findByRole("dialog", { name: "Set aside a time" });
    put(ITEM_ISSUE, { plan: planOf({ pinned: true, version: 7 }) });
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await userEvent.click(await within(dialog).findByRole("button", { name: "Load the latest" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await within(group("Today")).findByRole("img", { name: "Pinned" })).toBeInTheDocument();
    await choose("Fix the login", "Unpin");
    await waitFor(() => expect(changes().at(-1)).toEqual(["PATCH", planOfKey(ITEM_ISSUE), { pinned: false }, '"7"']));
  });

  test("what ended has no plan to make", async () => {
    server([todayItem({ group: "done", done: { at: "2026-11-20T08:30:00.000Z", how: "closed", said: null }, plan: planOf({ pinned: true, snoozedUntil: "2026-11-23T01:00:00.000Z" }) })]);
    openList();
    expect(await screen.findByRole("region", { name: "Handled" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Plan/ })).toBeNull();
    expect(screen.queryByRole("img", { name: "Pinned" })).toBeNull();
    expect(screen.queryByText(/Put off until/)).toBeNull();
  });
});

describe("the plan of a thing, on its page", () => {
  test("says what is planned, or that nothing is, and is changed there", async () => {
    let plan = NO_TODAY_PLAN;
    const api = fakeApi()
      .on("GET", `/api/today/items/${encodeURIComponent(ITEM_ISSUE)}`, () => itemDetail({ timezone: "Asia/Ho_Chi_Minh", item: todayItem({ plan }) }))
      .on("PATCH", planOfKey(ITEM_ISSUE), (body) => {
        plan = planOf({ ...(body as { pinned: boolean }), slot: { start: "2026-11-21T06:30:00.000Z", end: "2026-11-21T07:00:00.000Z" } });
        return { key: ITEM_ISSUE, plan, overlaps: [] };
      });
    renderLive(<TodayItemPage itemKey={ITEM_ISSUE} go={vi.fn()} />);
    const mine = await screen.findByRole("region", { name: "Your plan" });
    expect(mine).toHaveTextContent("Nothing is planned with it yet.");
    await choose("Fix the login", "Pin to the top");
    expect(await within(mine).findByText("Pinned: it comes first in its group.")).toBeInTheDocument();
    // Half past six in London is half past one in Ho Chi Minh City, which is where they are.
    expect(within(mine).getByText(/^Time set aside: tomorrow, 1:30\sPM–2:00\sPM$/)).toBeInTheDocument();
    expect(api.calls.filter((c) => c.method === "PATCH")).toHaveLength(1);
    // Its place among the pinned is chosen on the list, where they are seen together.
    await userEvent.click(await menuOf("Fix the login"));
    expect(await screen.findByRole("menuitem", { name: "Unpin" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Move up" })).toBeNull();
    await userEvent.click(screen.getByRole("menuitem", { name: "Change the time set aside…" }));
    const dialog = await screen.findByRole("dialog", { name: "Set aside a time" });
    expect(within(dialog).getByLabelText(/^From/)).toHaveValue("13:30");
    expect(within(dialog).getByText("Times are in Asia/Ho_Chi_Minh.")).toBeInTheDocument();
  });
});
