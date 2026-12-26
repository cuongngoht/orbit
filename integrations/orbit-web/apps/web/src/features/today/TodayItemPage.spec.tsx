import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TodayItemDetail } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { pushApp } from "../../testing/events";
import { fakeApi, withStatus, type FakeApi } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { renderLive } from "../../testing/render";
import { DECISION, historyEntry, ITEM_ISSUE, ITEM_REVIEW, itemDetail, orbitItem, REMINDER_ONE, REMINDER_TWO, reminderView, reviewItem, SOURCE_DOCS, TODAY_MISSION, todayItem, todayNotices } from "../../testing/todayFixtures";
import { TodayNoticesProvider } from "./Notices";
import { TodayItemPage } from "./TodayItemPage";
import { calendarDay } from "./words";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const at = (key: string) => `/api/today/items/${encodeURIComponent(key)}`;
const seen = (key: string) => `${at(key)}/seen`;
const changed = () => pushApp("office.changed", { areas: ["today"], version: 2, missionId: null });

function open(key: string) {
  const go = vi.fn();
  renderLive(<TodayItemPage itemKey={key} go={go} />);
  return go;
}

// What was said back about how far the person has seen it.
const told = (a: FakeApi) => a.calls.filter((c) => c.method === "POST").map((c) => [c.path, c.body]);
// The value beside a name in the list of what is known.
const known = (name: string) => within(screen.getByLabelText("About it")).getByText(name).closest("dt")!.nextElementSibling;
const happened = () => within(screen.getByRole("region", { name: "What happened" })).getAllByRole("listitem");

// The server's record of it: what was seen is seen from then on.
function kept(first: TodayItemDetail) {
  const s = { d: first };
  const a = fakeApi()
    .on("GET", at(first.item.key), () => s.d)
    .on("POST", seen(first.item.key), (body) => {
      const { upTo } = body as { upTo: number };
      s.d = { ...s.d, lookedAt: s.d.asOf, history: s.d.history.map((e) => ({ ...e, unseen: e.unseen && e.seq > upTo })), item: { ...s.d.item, look: { seen: true, changes: s.d.history.filter((e) => e.unseen && e.seq > upTo).length } } };
      return { upTo, lookedAt: s.d.lookedAt };
    });
  return { a, s };
}

describe("one thing of Orbit Today", () => {
  test("says why it is the person's, since when, until when, where it is kept, and leads to that page and no other", async () => {
    kept(itemDetail({ item: todayItem({ due: { day: "2026-11-24", at: null, from: "Milestone v2" }, tier: "new" }), foundIn: [{ sourceId: "s1", title: "acme/app" }, { sourceId: SOURCE_DOCS, title: "acme/docs" }] }));
    open(ITEM_ISSUE);
    expect(await screen.findByRole("heading", { name: "#12 Fix the login" })).toBeInTheDocument();
    expect(known("Why it is here")).toHaveTextContent("assigned to you");
    expect(known("Since")).toHaveTextContent(/^assigned 2 days ago \(/);
    expect(known("Due")).toHaveTextContent(`due ${calendarDay("2026-11-24")} (Milestone v2)`);
    expect(known("Kind")).toHaveTextContent("Bug");
    expect(known("State")).toHaveTextContent("open");
    expect(known("Where")).toHaveTextContent("acme/app, acme/docs");
    expect(known("Author")).toHaveTextContent("bob");
    expect(known("Assigned to")).toHaveTextContent("ann-codes");
    expect(known("Last read")).toHaveTextContent(/^30 minutes ago \(/);
    expect(screen.getByRole("link", { name: "Open in GitHub: Fix the login" })).toHaveAttribute("href", "https://github.com/acme/app/issues/12");
    expect(screen.getByRole("link", { name: "github.com/acme/app/issues/12" })).toHaveAttribute("rel", "noopener noreferrer");
    // It was theirs once and still is: nothing more to say about that, and no mission of Orbit's is on it.
    expect(screen.queryByRole("region", { name: "Each time it was yours" })).toBeNull();
    expect(screen.queryByRole("region", { name: "In Orbit" })).toBeNull();
  });

  test("a pull request says what it goes into and its newest commit; one whose date nobody gave says so; one that could not be read since, that", async () => {
    kept(itemDetail({ item: reviewItem({ draft: true, unsure: true }), baseRef: "main", headSha: "a".repeat(40), fork: true }));
    open(ITEM_REVIEW);
    expect(await screen.findByRole("heading", { name: "#34 Rework the cache" })).toBeInTheDocument();
    expect(known("Why it is here")).toHaveTextContent("asks for your review");
    expect(known("Kind")).toHaveTextContent("Draft pull request, from a fork");
    expect(known("Goes into")).toHaveTextContent("main");
    expect(known("Newest commit")).toHaveTextContent(/^a{12}$/);
    expect(known("Due")).toHaveTextContent("none was given");
    expect(known("Who waits")).toHaveTextContent("bob");
    expect(known("Last read")).toHaveTextContent("last seen 30 minutes ago; it could not be read since");
    expect(within(screen.getByLabelText("About it")).queryByText("Assigned to")).toBeNull();
  });

  test("what changed since the person last looked is marked, and said back once; it stays marked while the page is open", async () => {
    const history = [historyEntry(14, { type: "due", detail: { from: null, to: "2026-11-24" }, at: "2026-11-20T09:00:00.000Z", unseen: true }), historyEntry(13, { type: "assignee", detail: { from: "bob", to: "ann-codes" }, at: "2026-11-20T08:30:00.000Z", unseen: true }), historyEntry(11)];
    const { a, s } = kept(itemDetail({ item: todayItem({ look: { seen: true, changes: 2 } }), history, upTo: 14 }));
    open(ITEM_ISSUE);
    expect(await screen.findByText("2 changes since you looked 1 day ago.")).toBeInTheDocument();
    expect(happened().map((li) => li.textContent)).toEqual([`Due ${calendarDay("2026-11-24")}; it had no date beforenew to you30 minutes ago`, "Assigned to ann-codes, was bobnew to you1 hour ago", "Found: assigned to you1 day ago"]);
    await waitFor(() => expect(told(a)).toEqual([[seen(ITEM_ISSUE), { upTo: 14 }]]));
    // Read again, the server says it was all seen: the page still shows what was new when it was opened, and says nothing twice.
    changed();
    await waitFor(() => expect(a.calls.filter((c) => c.path === at(ITEM_ISSUE)).length).toBe(2));
    expect(screen.getByText("2 changes since you looked 1 day ago.")).toBeInTheDocument();
    expect(screen.getAllByText("new to you")).toHaveLength(2);
    // What comes while it is open is new too, and seen as it is shown.
    s.d = { ...s.d, history: [historyEntry(17, { type: "title", detail: { from: "Fix the login" }, at: s.d.asOf, unseen: true }), ...s.d.history], upTo: 17, item: { ...s.d.item, title: "Fix the sign-in", look: { seen: true, changes: 1 } } };
    changed();
    expect(await screen.findByText("Renamed; was “Fix the login”")).toBeInTheDocument();
    expect(screen.getByText("3 changes since you looked 1 day ago.")).toBeInTheDocument();
    await waitFor(() => expect(told(a)).toEqual([[seen(ITEM_ISSUE), { upTo: 14 }], [seen(ITEM_ISSUE), { upTo: 17 }]]));
  });

  test("opened for the first time it says so, marks nothing, and is opened from then on; one with nothing new is not said back", async () => {
    const first = kept(itemDetail({ item: todayItem({ look: { seen: false, changes: 0 } }), lookedAt: null, history: [historyEntry(11, { unseen: true })] }));
    open(ITEM_ISSUE);
    expect(await screen.findByText("You have not opened this before.")).toBeInTheDocument();
    expect(screen.queryByText("new to you")).toBeNull();
    await waitFor(() => expect(told(first.a)).toEqual([[seen(ITEM_ISSUE), { upTo: 11 }]]));
  });

  test("opening it reads what was reminded of it, and of nothing else", async () => {
    let reminders = [reminderView(), reminderView({ id: REMINDER_TWO, key: ITEM_REVIEW, title: "Rework the cache" })];
    const { a } = kept(itemDetail());
    a.on("GET", "/api/today/reminders", () => todayNotices({ reminders })).on("POST", "/api/today/reminders/read", () => {
      reminders = reminders.slice(1);
      return todayNotices({ reminders });
    });
    renderLive(
      <TodayNoticesProvider>
        <TodayItemPage itemKey={ITEM_ISSUE} go={vi.fn()} />
      </TodayNoticesProvider>,
    );
    await waitFor(() => expect(told(a)).toEqual([["/api/today/reminders/read", { ids: [REMINDER_ONE] }]]));
    changed();
    await waitFor(() => expect(a.calls.filter((c) => c.path === "/api/today/reminders").length).toBe(2));
    expect(told(a)).toHaveLength(1);
  });

  test("one that nothing happened to since says that, and nothing is said back", async () => {
    const { a } = kept(itemDetail());
    open(ITEM_ISSUE);
    expect(await screen.findByText("Nothing changed since you looked 1 day ago.")).toBeInTheDocument();
    changed();
    await waitFor(() => expect(a.calls.filter((c) => c.path === at(ITEM_ISSUE)).length).toBe(2));
    expect(told(a)).toEqual([]);
  });

  test("one that ended and came back tells each time; a mission of Orbit's keeps its own state beside the provider's", async () => {
    const item = todayItem({ since: { at: "2026-11-20T08:30:00.000Z", basis: "observed" }, group: "delegated", mission: { id: TODAY_MISSION, title: "Fix it for good", state: "completed", purpose: "delegation" } });
    kept(
      itemDetail({
        item,
        rounds: [
          { number: 2, reason: "assigned", since: { at: "2026-11-20T08:30:00.000Z", basis: "observed" }, requestedBy: null, endedAt: null, ended: null },
          { number: 1, reason: "assigned", since: { at: "2026-11-15T09:30:00.000Z", basis: "provider" }, requestedBy: null, endedAt: "2026-11-18T09:30:00.000Z", ended: "closed" },
        ],
        history: [historyEntry(13, { round: 2, type: "round_started" }), historyEntry(12, { type: "round_ended", detail: { reason: "closed" } }), historyEntry(11)],
        links: [
          { id: "l2", purpose: "delegation", round: 2, mission: { id: TODAY_MISSION, title: "Fix it for good", state: "completed" }, requirementId: null, orderId: null, linkedAt: "2026-11-20T09:00:00.000Z", changedSince: true },
          { id: "l1", purpose: "requirement", round: 1, mission: null, requirementId: "r1", orderId: null, linkedAt: "2026-11-16T09:00:00.000Z", changedSince: false },
        ],
      }),
    );
    const go = open(ITEM_ISSUE);
    const times = within(await screen.findByRole("region", { name: "Each time it was yours" })).getAllByRole("listitem");
    expect(times.map((li) => li.textContent)).toEqual(["assigned to you, noticed by Orbit 1 hour ago", "assigned to you, assigned 5 days ago; closed, 2 days ago"]);
    expect(happened().slice(0, 2).map((li) => li.textContent)).toEqual([expect.stringMatching(/^Yours again: assigned to you/), expect.stringMatching(/^Ended: closed/)]);
    const linked = within(screen.getByRole("region", { name: "In Orbit" }));
    expect(linked.getByText("What becomes of a mission changes nothing at the provider: this stays yours until it ends there.")).toBeInTheDocument();
    const [mission, asked] = linked.getAllByRole("listitem");
    expect(mission).toHaveTextContent("handed over");
    expect(mission).toHaveTextContent("It changed since it was linked.");
    expect(asked).toHaveTextContent("A software requirement");
    expect(asked).not.toHaveTextContent("It changed since it was linked.");
    // Completed in Orbit, and still open at GitHub.
    expect(known("State")).toHaveTextContent("open");
    await userEvent.click(linked.getByRole("link", { name: "Fix it for good: completed" }));
    expect(go).toHaveBeenLastCalledWith("mission", TODAY_MISSION);
  });

  test("a decision inside Orbit is decided where it always was; it has no history here, and nothing is said back", async () => {
    const a = fakeApi().on("GET", at(DECISION), () => itemDetail({ item: orbitItem(), createdAt: null, foundIn: [], rounds: [], history: [], upTo: 0, lookedAt: null }));
    const go = open(DECISION);
    expect(await screen.findByRole("heading", { name: "Which market comes first?" })).toBeInTheDocument();
    expect(screen.getByText("The plan names two, and only one can be paid for.")).toBeInTheDocument();
    expect(known("Kind")).toHaveTextContent("Provide information");
    expect(known("Whose move")).toHaveTextContent("yours");
    expect(known("Mission")).toHaveTextContent("Market plan: open");
    expect(screen.queryByRole("region", { name: "What happened" })).toBeNull();
    await userEvent.click(screen.getByRole("link", { name: "Answer: Which market comes first?" }));
    expect(go).toHaveBeenLastCalledWith("inbox", null, null, { category: "clarifications" });
    expect(told(a)).toEqual([]);
  });

  test("an approval says what it is for and until when; what was settled says how", async () => {
    const approval = orbitItem({ key: "orbit:approval:a1", kind: "approval", type: "connector.write", title: "Comment as Orbit", mission: null, waiting: null, due: { day: "2026-11-21", at: "2026-11-21T09:30:00.000Z", from: null } });
    let item = approval;
    fakeApi().on("GET", at(approval.key), () => itemDetail({ item, createdAt: null, foundIn: [], rounds: [], history: [], upTo: 0, lookedAt: null }));
    open(approval.key);
    expect(await screen.findByRole("heading", { name: "Comment as Orbit" })).toBeInTheDocument();
    expect(known("Kind")).toHaveTextContent("Approval");
    expect(known("What for")).toHaveTextContent(/connectors/i);
    expect(known("Due")).toHaveTextContent(`due ${calendarDay("2026-11-21")}, when it expires`);
    item = { ...approval, group: "done", done: { at: "2026-11-20T09:20:00.000Z", how: "settled", said: "rejected" } };
    pushApp("approval.changed", { approvalId: "a1", state: "rejected" });
    await waitFor(() => expect(known("How it ended")).toHaveTextContent(/^settled: rejected, 10 minutes ago \(/));
    expect(within(screen.getByLabelText("About it")).queryByText("Whose move")).toBeNull();
    expect(screen.getByRole("link", { name: "Open Approvals: Comment as Orbit" })).toHaveAttribute("href", "#/governance/approvals");
  });
});

describe("one thing that cannot be shown", () => {
  test("not on the list -- it ended, was never theirs, or nothing proves they may see it: said, with the way back", async () => {
    fakeApi().on("GET", at(ITEM_ISSUE), () => withStatus(404, { error: { code: "not_found", message: "The item is not found." } }));
    const go = open(ITEM_ISSUE);
    expect(await screen.findByText("This is not on your list any more")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Back to Today" }));
    expect(go).toHaveBeenLastCalledWith("today");
  });

  test("the right to see it is withdrawn while it is open: nothing of it stays", async () => {
    let answer: "it" | "gone" | "denied" = "it";
    fakeApi().on("GET", at(ITEM_ISSUE), () => (answer === "it" ? itemDetail() : answer === "gone" ? withStatus(404, { error: { code: "not_found", message: "The item is not found." } }) : withStatus(403, { error: { code: "policy_denied", message: "The policy does not let you see Orbit Today." } })));
    open(ITEM_ISSUE);
    await screen.findByRole("heading", { name: "#12 Fix the login" });
    answer = "gone";
    changed();
    expect(await screen.findByText("This is not on your list any more")).toBeInTheDocument();
    expect(screen.queryByText("Fix the login")).toBeNull();
    answer = "denied";
    pushApp("governance.changed", { area: "policy", id: "rev-2" });
    expect(await screen.findByText("Orbit may not show this")).toBeInTheDocument();
    expect(screen.queryByText("Fix the login")).toBeNull();
  });

  test("a first read that fails says why, and can be tried again", async () => {
    let down = true;
    fakeApi().on("GET", at(ITEM_ISSUE), () => (down ? withStatus(503, { error: { code: "unavailable", message: "The database is starting." } }) : itemDetail()));
    open(ITEM_ISSUE);
    expect(await screen.findByText("The database is starting.")).toBeInTheDocument();
    down = false;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "#12 Fix the login" })).toBeInTheDocument();
  });
});
