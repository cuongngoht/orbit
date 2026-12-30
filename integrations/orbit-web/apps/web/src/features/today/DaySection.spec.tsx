import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TodayPreferences, TodayPreferencesView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { browserTimeZone } from "../../components/TimeZoneSelect";
import { rememberSession } from "../../services/account";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { renderLive } from "../../testing/render";
import { todayPreferences } from "../../testing/todayFixtures";
import { DaySection } from "./DaySection";
import { calendarDay } from "./words";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

// A day that is far ahead whenever this runs, and one that is long over.
const AHEAD = "2099-04-30";
const NEXT = { at: "2099-04-28T01:00:00.000Z", period: "2099-04-28" };

function server(first: TodayPreferencesView) {
  const s: { p: TodayPreferencesView; refuse?: unknown } = { p: first };
  const a = fakeApi()
    .on("GET", "/api/today/preferences", () => s.p)
    .on("PUT", "/api/today/preferences", (body) => {
      if (s.refuse !== undefined) {
        const said = s.refuse;
        s.refuse = undefined;
        return said;
      }
      const p = body as TodayPreferences;
      return (s.p = { ...p, saved: true, nextBriefing: p.briefingOn ? NEXT : null, updatedAt: "2026-11-20T09:30:00.000Z", version: s.p.version + 1 });
    });
  const saved = () => a.calls.filter((c) => c.method === "PUT").map((c) => ({ body: c.body as TodayPreferences, version: c.headers["if-match"] }));
  return { s, a, saved };
}

const open = async () => {
  renderLive(<DaySection />);
  await screen.findByRole("heading", { name: "Your days" });
};
const save = () => userEvent.click(screen.getByRole("button", { name: "Save" }));
const set = async (name: RegExp, value: string) => {
  const field = screen.getByLabelText(name, { selector: "input" });
  await userEvent.clear(field);
  await userEvent.type(field, value);
};

describe("Settings → Today", () => {
  test("shows what Orbit suggests, where the person is, and says that nothing is made until it is saved; saved, it is against what was read", async () => {
    const { saved } = server(todayPreferences({ timezone: "UTC" }));
    await open();
    expect(screen.getByText(/^This is what Orbit suggests\. Until you save it, no briefing is made/)).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Time zone" })).toHaveValue(browserTimeZone());
    const week = within(screen.getByRole("group", { name: "Working days" }));
    expect(week.getAllByRole("checkbox").map((c) => (c as HTMLInputElement).checked)).toEqual([true, true, true, true, true, false, false]);
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Time zone" }), "Asia/Ho_Chi_Minh");
    await save();
    expect(await screen.findByText("Saved")).toBeInTheDocument();
    expect(screen.getByText(/^Your next briefing: Tue, Apr 28, 8:00\sAM\.$/)).toBeInTheDocument();
    const { saved: _saved, nextBriefing: _next, updatedAt: _at, version: _version, ...suggested } = todayPreferences();
    expect(saved()).toEqual([{ body: suggested, version: '"0"' }]);
    // A change of it is not saved yet, and says so by not saying it is.
    await userEvent.click(week.getByRole("checkbox", { name: "Saturday" }));
    expect(screen.queryByText("Saved")).toBeNull();
    await save();
    await waitFor(() => expect(saved().at(-1)).toEqual({ body: { ...suggested, workDays: [1, 2, 3, 4, 5, 6] }, version: '"1"' }));
  });

  test("every part of it is the person's: hours, days off, what is told and when, how often it is read", async () => {
    const { saved } = server(todayPreferences({ saved: true, version: 4, nextBriefing: NEXT, daysOff: ["2020-01-01", AHEAD] }));
    await open();
    // A day off that is over is no longer listed, nor saved again.
    const off = () => screen.getByRole("list", { name: "Days off" });
    expect(within(off()).getAllByRole("listitem").map((li) => li.textContent)).toEqual([calendarDay(AHEAD)]);
    await set(/^Days off$/, "2099-05-01");
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    await userEvent.click(screen.getByRole("button", { name: `Remove ${calendarDay(AHEAD)}` }));
    expect(within(off()).getAllByRole("listitem")).toHaveLength(1);

    await set(/^At/, "07:15");
    await set(/^Say what has not moved for/, "3");
    await set(/^A due date is near from/, "48");
    await set(/^A review waits long after/, "6");
    await set(/^Quiet from/, "18:00");
    await set(/^Quiet until/, "08:00");
    await set(/^Every/, "15");
    await save();
    await waitFor(() => expect(saved()).toHaveLength(1));
    const all = { ...todayPreferences(), daysOff: ["2099-05-01"], briefingAt: "07:15", staleDays: 3, dueSoonHours: 48, reviewWaitHours: 6, quietHours: { from: "18:00", until: "08:00" }, syncMinutes: 15 };
    const { saved: _saved, nextBriefing: _next, updatedAt: _at, version: _version, ...first } = all;
    expect(saved()[0]).toEqual({ body: first, version: '"4"' });

    // Off is off: what belongs to it is put away, and what it was is kept until the page is left.
    await userEvent.click(screen.getByRole("switch", { name: "Leave me alone for some hours of the day" }));
    expect(screen.queryByLabelText(/^Quiet from/)).toBeNull();
    await userEvent.click(screen.getByRole("switch", { name: "Read what I watch on a schedule" }));
    await userEvent.click(screen.getByRole("switch", { name: "Make a briefing" }));
    await save();
    await waitFor(() => expect(saved().at(-1)!.body).toEqual({ ...first, quietHours: null, discoveryOn: false, briefingOn: false }));
    expect(await screen.findByText("Briefings are off.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("switch", { name: /^Remind me of due dates/ }));
    expect(screen.queryByLabelText(/^A due date is near from/)).toBeNull();
  });

  test("what cannot be is said beside it, and is asked of nobody", async () => {
    const { saved } = server(todayPreferences({ workDays: [1] }));
    await open();
    await userEvent.click(screen.getByRole("checkbox", { name: "Monday" }));
    expect(screen.getByText("Choose at least one day.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    await userEvent.click(screen.getByRole("checkbox", { name: "Friday" }));
    await set(/^Quiet until/, "19:00");
    expect(screen.getByText("Choose two different times.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    await set(/^Quiet until/, "07:00");
    // A number no hour can be is held back by the field itself.
    await set(/^A review waits long after/, "900");
    await save();
    expect(saved()).toEqual([]);
    await set(/^A review waits long after/, "8");
    await save();
    await waitFor(() => expect(saved()).toHaveLength(1));
  });

  test("changed from another page meanwhile, the newest is offered, and saving goes on from it; a refusal is said", async () => {
    const { s, saved } = server(todayPreferences({ saved: true, version: 2, nextBriefing: NEXT }));
    await open();
    s.refuse = withStatus(412, { error: { code: "stale_version", message: "It was changed since." } });
    s.p = todayPreferences({ saved: true, version: 3, briefingAt: "09:45", nextBriefing: NEXT });
    await save();
    await userEvent.click(await screen.findByRole("button", { name: "Load the latest" }));
    await waitFor(() => expect(screen.getByLabelText(/^At/)).toHaveValue("09:45"));
    s.refuse = withStatus(403, { error: { code: "policy_denied", message: "The policy does not let you change how your day runs." } });
    await save();
    expect(await screen.findByText("The policy does not let you change how your day runs.")).toBeInTheDocument();
    await save();
    await waitFor(() => expect(saved().at(-1)!.version).toBe('"3"'));
    expect(await screen.findByText("Saved")).toBeInTheDocument();
  });

  test("what could not be read is said, and can be tried again", async () => {
    let down = true;
    fakeApi().on("GET", "/api/today/preferences", () => (down ? withStatus(503, { error: { code: "unavailable", message: "The database is starting." } }) : todayPreferences()));
    renderLive(<DaySection />);
    expect(await screen.findByText("The database is starting.")).toBeInTheDocument();
    down = false;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Daily briefing" })).toBeInTheDocument();
  });
});
