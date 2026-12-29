import { act, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NO_TODAY_FILTER, type TodayItemView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { OfficeParams } from "../../hooks/useHashRoute";
import { rememberSession } from "../../services/account";
import { pushApp } from "../../testing/events";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { FakeEventSource } from "../../testing/fakeEventSource";
import { authSession } from "../../testing/fixtures";
import { renderLive } from "../../testing/render";
import { CONN_AZURE, DECISION, ITEM_ISSUE, ITEM_REVIEW, orbitItem, reviewItem, SOURCE_APP, sourceBehind, syncRun, syncRuns, talkItem, TODAY_MISSION, TODAY_NOW, todayBoard, todayCoverage, todayItem } from "../../testing/todayFixtures";
import { useMoment } from "./reads";
import { filterOf, TodayPage } from "./TodayPage";
import { calendarDay } from "./words";

beforeEach(() => rememberSession(authSession()));
afterEach(() => {
  vi.useRealTimers();
  rememberSession(null);
});

const LAN = "e1000000-0000-4000-8000-000000000062";
const id = (n: number) => `item:16000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function open(params: OfficeParams | null = null) {
  const go = vi.fn();
  const keep = vi.fn();
  renderLive(<TodayPage params={params} go={go} keep={keep} />);
  return { go, keep };
}

const group = (name: string) => screen.getByRole("region", { name });
// A thing's own row, by its link: what the link is called is its number and its title.
const row = (name: string) => screen.getByRole("link", { name }).closest("li")!;
const changed = (areas: string[]) => pushApp("office.changed", { areas, version: 2, missionId: null });
const api = () => fakeApi().on("GET", "/api/today/sync-runs", () => syncRuns(syncRun()));

const WORK_ITEM = todayItem({ key: id(3), tier: "due_today", origin: "azure_devops", kind: "work_item", type: "Task", label: "#101", title: "Reconcile the payments", place: "fabrikam/Orders", url: "https://dev.azure.com/fabrikam/Orders/_workitems/edit/101", state: "Doing", author: "Cuong Le", due: { day: "2026-11-20", at: null, from: "Due Date" }, since: { at: "2026-11-20T08:30:00.000Z", basis: "observed" }, look: { seen: false, changes: 0 } });
const LEAD_REVIEW = orbitItem({ key: "orbit:review:b1000000-0000-4000-8000-000000000001", group: "waiting", tier: "review", kind: "review", type: "waiting_for_resources", title: "Market draft", said: null, turn: { name: "Mai", employeeId: "e1000000-0000-4000-8000-000000000061" }, needs: [{ key: DECISION, type: "information", title: "Which market comes first?" }] });

describe("Orbit Today", () => {
  test("says what needs the person before anything else -- how many, what presses, who waits, how much of it was read -- and then each thing once, with why and until when", async () => {
    const overdue = todayItem({ key: id(4), tier: "overdue", title: "Renew the certificate", label: "#9", due: { day: "2026-11-18", at: null, from: "Milestone v2" }, look: { seen: true, changes: 2 } });
    api().on("GET", "/api/today", () => todayBoard([orbitItem(), overdue, WORK_ITEM, reviewItem(), LEAD_REVIEW]));
    open();
    expect(await screen.findByRole("heading", { name: "4 things need you" })).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "What makes it pressing" })).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["1 blocks work", "1 overdue", "1 due today", "1 review waits"]);
    expect(screen.getByText(/^Waiting for you:/)).toHaveTextContent("Waiting for you: Lan, bob");
    expect(screen.getByRole("status")).toHaveTextContent("All 2 sources are up to date. Last read 30 minutes ago.");

    // Each thing is in one group, and only what is the person's own is in the first two.
    expect(within(group("Needs your decision")).getAllByRole("listitem")).toHaveLength(1);
    const mine = within(group("Today"));
    expect(mine.getAllByRole("listitem").map((li) => within(li).getAllByRole("link")[0]!.textContent)).toEqual(["#9 Renew the certificate", "#101 Reconcile the payments", "#34 Rework the cache"]);
    expect(within(group("Waiting")).getAllByRole("listitem")).toHaveLength(1);
    expect(screen.queryByRole("region", { name: "Handed over" })).toBeNull();

    // The question: what it is, whose mission, why it waits, who waits and since when.
    const question = row("Which market comes first?");
    expect(question).toHaveTextContent("Blocks work");
    expect(question).toHaveTextContent("Provide information · Mission: Market plan");
    expect(question).toHaveTextContent("The plan names two, and only one can be paid for.");
    expect(question).toHaveTextContent("Lan waits for this · opened 2 hours ago");
    // A date from what gave it, what changed since the person looked, and when the provider last said so.
    const late = row("#9 Renew the certificate");
    expect(late).toHaveTextContent("2 changes since you looked");
    expect(late).toHaveTextContent("Overdue");
    expect(late).toHaveTextContent("acme/app · Bug · open · assigned to you · by bob");
    expect(late).toHaveTextContent(`was due ${calendarDay("2026-11-18")} (Milestone v2) · assigned 2 days ago`);
    expect(late).toHaveTextContent("read at GitHub 30 minutes ago");
    // Only noticed by Orbit: it says that, never that it was assigned then. Not opened yet: a dot, said in words.
    const todo = row("#101 Reconcile the payments");
    expect(todo).toHaveTextContent("due today (Due Date) · noticed by Orbit 1 hour ago");
    expect(within(todo).getByRole("img", { name: "Not opened yet" })).toBeInTheDocument();
    expect(row("#34 Rework the cache")).toHaveTextContent("bob waits for this · asked 2 days ago");
  });

  test("each thing is dealt with where it is kept: its page at the provider -- only ever at that provider -- or the place in Orbit that decides it", async () => {
    const decision = (n: number, over: Partial<TodayItemView>) => orbitItem({ key: `orbit:decision:de000000-0000-4000-8000-${String(n).padStart(12, "0")}`, ...over });
    api().on("GET", "/api/today", () =>
      todayBoard([
        orbitItem(),
        decision(2, { type: "acceptance", title: "Review revision 2" }),
        decision(3, { type: "blocked", title: "A blocked part" }),
        orbitItem({ key: "orbit:approval:a1", kind: "approval", type: "connector.write", title: "Comment as Orbit", mission: null, due: { day: "2026-11-21", at: "2026-11-21T09:30:00.000Z", from: null } }),
        orbitItem({ key: "orbit:email:m1", kind: "email", type: null, title: "Offer to Contoso", mission: null }),
        orbitItem({ key: "orbit:message:m2", kind: "message", type: "unknown", title: "Release 4", reason: null, said: "Orbit Web looked in the chat twice, and it was not there.", waiting: { name: "Mai", employeeId: "e1000000-0000-4000-8000-000000000063" }, mission: null }),
        decision(4, { group: "today", tier: "follow_up", type: "report", title: "Weekly summary", notice: true, waiting: null }),
        decision(5, { type: "reconciliation", title: "Say what becomes of a pull request: orbit/totals on acme/tools" }),
        todayItem(),
        WORK_ITEM,
        reviewItem({ url: "https://github.com.evil.example/acme/app/pull/34" }),
        LEAD_REVIEW,
      ]),
    );
    const { go } = open();
    await screen.findByRole("heading", { name: "10 things need you" });
    const goes = (name: string) => screen.getByRole("link", { name }).getAttribute("href");
    expect(goes("Answer: Which market comes first?")).toBe("#/office/inbox?category=clarifications");
    expect(goes("Review the result: Review revision 2")).toBe(`#/office/mission/${TODAY_MISSION}/handoffs`);
    expect(goes("Decide: A blocked part")).toBe("#/office/inbox?category=other");
    // What was sent outside and nobody can tell the fate of is dealt with on its own mission.
    expect(goes("Say what becomes of it: Say what becomes of a pull request: orbit/totals on acme/tools")).toBe(`#/office/mission/${TODAY_MISSION}`);
    expect(goes("Decide: Comment as Orbit")).toBe("#/governance/approvals");
    expect(goes("Say what became of it: Offer to Contoso")).toBe("#/?settings=connectors");
    // A message to a Teams chat nobody knows the fate of: what Orbit Web saw, and where the person says what they saw.
    expect(goes("Say whether it was sent: Release 4")).toBe("#/?settings=connections");
    expect(row("Release 4")).toHaveTextContent("Teams message");
    expect(row("Release 4")).toHaveTextContent("Orbit Web looked in the chat twice, and it was not there.");
    expect(goes("Read it: Weekly summary")).toBe("#/office/inbox?category=notices");
    expect(goes("See the review: Market draft")).toBe("#/office/work/reviews");
    // An approval nobody gives in time is no longer asked: that is its date.
    expect(row("Comment as Orbit")).toHaveTextContent("due tomorrow, when it expires");
    // What was only delivered to be read presses nothing.
    expect(row("Weekly summary")).not.toHaveTextContent("Blocks work");

    const outside = screen.getByRole("link", { name: "Open in GitHub: Fix the login" });
    expect(outside).toHaveAttribute("href", "https://github.com/acme/app/issues/12");
    expect(outside).toHaveAttribute("target", "_blank");
    expect(outside).toHaveAttribute("rel", "noopener noreferrer");
    expect(goes("Open in Azure DevOps: Reconcile the payments")).toBe("https://dev.azure.com/fabrikam/Orders/_workitems/edit/101");
    // An address that is not the provider's own is no link at all.
    expect(within(row("#34 Rework the cache")).queryByRole("link", { name: /Open in/ })).toBeNull();

    // Inside the office a press goes there in the page, so its Back comes back here; a thing opens by its own address.
    await userEvent.click(screen.getByRole("link", { name: "Answer: Which market comes first?" }));
    expect(go).toHaveBeenLastCalledWith("inbox", null, null, { category: "clarifications" });
    await userEvent.click(screen.getByRole("link", { name: "#12 Fix the login" }));
    expect(go).toHaveBeenLastCalledWith("today", todayItem().key);
  });

  test("a lead's review is the lead's: it waits under the others, and only the decision it needs is the person's", async () => {
    api().on("GET", "/api/today", () => todayBoard([orbitItem(), LEAD_REVIEW], { waitingForYou: [{ name: "Lan", employeeId: LAN, origin: "orbit", items: 2 }] }));
    const { go } = open();
    expect(await screen.findByRole("heading", { name: "1 thing needs you" })).toBeInTheDocument();
    const review = within(group("Waiting"));
    expect(review.getByRole("listitem")).toHaveTextContent("Lan waits for this · Mai's move");
    expect(review.getByRole("listitem")).toHaveTextContent("Waiting for resources");
    await userEvent.click(review.getByRole("link", { name: "First decide: Which market comes first?" }));
    expect(go).toHaveBeenLastCalledWith("today", DECISION);
    await userEvent.click(screen.getByRole("link", { name: "Lan (2)" }));
    expect(go).toHaveBeenLastCalledWith("employee", LAN);
  });

  test("a result whose checks still run is their provider's move, though the decision on it will be the person's", async () => {
    const result = orbitItem({ group: "waiting", type: "acceptance", title: "Review revision 1", waiting: { name: "Fae", employeeId: LAN }, turn: { name: "GitHub", employeeId: null } });
    api().on("GET", "/api/today", () => todayBoard([result]));
    const { go } = open();
    const waits = await screen.findByRole("region", { name: "Waiting" });
    expect(within(waits).getByRole("listitem")).toHaveTextContent("Fae waits for this · GitHub's move");
    expect(within(group("Needs your decision")).queryByRole("listitem")).toBeNull();
    await userEvent.click(within(waits).getByRole("link", { name: "Review the result: Review revision 1" }));
    expect(go).toHaveBeenLastCalledWith("mission", result.mission?.id, "handoffs");
  });

  test("people of one name at two places are said with where they wait, and a name there once is only the name", async () => {
    api()
      .on("GET", "/api/today", () => todayBoard([reviewItem({ waiting: { name: "Lan", employeeId: null } }), reviewItem({ key: id(7), waiting: { name: "Lan", employeeId: null } }), talkItem(), WORK_ITEM, { ...WORK_ITEM, key: id(8), waiting: { name: "Cuong Le", employeeId: null } }]))
      .on("POST", "/api/today/visit", () => ({ looking: 0 }));
    open();
    expect(await screen.findByText(/^Waiting for you:/)).toHaveTextContent("Waiting for you: Lan at GitHub (2), Lan at Microsoft Teams, Cuong Le");
  });

  test("a thing with a mission of Orbit's keeps both states apart; what ended is said with how, and presses nothing", async () => {
    const handed = todayItem({ group: "delegated", mission: { id: TODAY_MISSION, title: "Fix the login for good", state: "completed", purpose: "delegation", asks: false } });
    const reviewed = reviewItem({ group: "done", tier: "review", done: { at: "2026-11-20T08:30:00.000Z", how: "reviewed", said: null } });
    const answered = orbitItem({ group: "done", done: { at: "2026-11-19T08:30:00.000Z", how: "settled", said: "accepted" } });
    api().on("GET", "/api/today", () => todayBoard([handed, reviewed, answered]));
    open();
    expect(await screen.findByRole("heading", { name: "Nothing needs you now" })).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "What makes it pressing" })).toBeNull();
    const kept = within(group("Handed over")).getByRole("listitem");
    expect(kept).toHaveTextContent("acme/app · Bug · open");
    expect(within(kept).getByRole("link", { name: "Mission: Fix the login for good (completed)" })).toHaveAttribute("href", `#/office/mission/${TODAY_MISSION}`);
    const over = within(group("Handled")).getAllByRole("listitem");
    expect(over[0]).toHaveTextContent("you reviewed it, 1 hour ago");
    expect(over[0]).not.toHaveTextContent("ReviewRework");
    expect(over[1]).toHaveTextContent("settled: accepted, 1 day ago");
    expect(within(over[1]!).getByRole("link", { name: "Open the mission: Which market comes first?" })).toHaveAttribute("href", `#/office/mission/${TODAY_MISSION}`);
    // Nothing is the person's: the two groups that are theirs stay, and say so.
    expect(group("Needs your decision")).toHaveTextContent("No decision waits for you.");
    expect(group("Today")).toHaveTextContent("Nothing else is yours to do.");
  });

  test("one that changed since work was made of it is put to its person again, on its own page; a conversation only says that somebody wrote", async () => {
    const mission = { id: TODAY_MISSION, title: "Look into it", state: "open", purpose: "delegation", asks: true } as const;
    api().on("GET", "/api/today", () => todayBoard([todayItem({ group: "decide", mission }), talkItem({ mission })])).on("POST", "/api/today/visit", () => ({ looking: 0 }));
    const { go } = open();
    const row = within(await screen.findByRole("region", { name: "Needs your decision" })).getByRole("listitem");
    expect(row).toHaveTextContent("It changed since. Does the work go on as it is?");
    const look = within(row).getByRole("link", { name: "See what changed: Fix the login" });
    expect(look).toHaveAttribute("href", `#/office/today/${encodeURIComponent(ITEM_ISSUE)}`);
    await userEvent.click(look);
    expect(go).toHaveBeenLastCalledWith("today", ITEM_ISSUE);
    // Where it is at its provider is still one press away.
    expect(within(row).getByRole("link", { name: "Open in GitHub: Fix the login" })).toBeInTheDocument();
    const talk = within(group("Today")).getByRole("listitem");
    expect(talk).toHaveTextContent("Somebody wrote since you gave it away.");
    expect(within(talk).queryByRole("link", { name: /^See what changed/ })).toBeNull();
  });

  test("a choice is asked of the server and kept in the address; the counts stay those of everything; one press shows everything again", async () => {
    const choices = { origins: ["github", "azure_devops"] as const, sources: [{ id: SOURCE_APP, provider: "github" as const, title: "acme/app" }], kinds: ["issue", "work_item"] as const, states: ["open", "Doing"] };
    const all = todayBoard([todayItem(), WORK_ITEM], { choices: { origins: [...choices.origins], sources: choices.sources, kinds: [...choices.kinds], states: choices.states } });
    const none = { items: [], total: 0, nextCursor: null };
    const a = api().on("GET", "/api/today", (_, url) => (url.searchParams.get("origin") === "azure_devops" ? { ...all, groups: { ...all.groups, today: { items: url.searchParams.get("kind") === "issue" ? [] : [WORK_ITEM], total: url.searchParams.get("kind") === "issue" ? 0 : 1, nextCursor: null }, decide: none } } : all));
    const { keep } = open({ source: SOURCE_APP, state: "open" });
    // What the address chose is asked for, and shown as chosen.
    const from = await screen.findByRole("combobox", { name: "From" });
    expect(a.calls.map((c) => c.path)).toContain(`/api/today?source=${SOURCE_APP}&state=open`);
    expect(screen.getByRole("combobox", { name: "Source" })).toHaveValue(SOURCE_APP);
    expect(screen.getByRole("combobox", { name: "State" })).toHaveValue("open");
    await userEvent.click(screen.getByRole("button", { name: "Show everything" }));
    await waitFor(() => expect(keep).toHaveBeenLastCalledWith({ origin: undefined, source: undefined, kind: undefined, state: undefined }));
    await waitFor(() => expect(a.calls.at(-1)!.path).toBe("/api/today"));

    await userEvent.selectOptions(from, "Azure DevOps");
    await waitFor(() => expect(keep).toHaveBeenLastCalledWith(expect.objectContaining({ origin: "azure_devops" })));
    await waitFor(() => expect(screen.queryByRole("link", { name: "#12 Fix the login" })).toBeNull());
    expect(within(group("Today")).getByText("1 of 2")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "2 things need you" })).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Kind" }), "Issue");
    expect(await screen.findByText("Nothing here matches what you chose to show.")).toBeInTheDocument();
    expect(a.calls.at(-1)!.path).toBe("/api/today?origin=azure_devops&kind=issue");
  });

  test("an address that names nothing there is chooses nothing", () => {
    expect(filterOf(null)).toEqual(NO_TODAY_FILTER);
    expect(filterOf({ origin: "gitlab", source: "not-an-id", kind: "epic", state: "" })).toEqual(NO_TODAY_FILTER);
    expect(filterOf({ origin: "orbit", source: SOURCE_APP, kind: "approval", state: "Doing" })).toEqual({ origin: "orbit", source: SOURCE_APP, kind: "approval", state: "Doing" });
    expect(filterOf({ state: "x".repeat(81) })).toEqual(NO_TODAY_FILTER);
  });

  test("a group goes on by its own cursor, with what was chosen, and shows nothing twice", async () => {
    const many = Array.from({ length: 3 }, (_, i) => todayItem({ key: id(20 + i), title: `Issue ${i + 1}`, label: `#${i + 1}` }));
    const board = todayBoard(many);
    board.groups.today = { items: many.slice(0, 2), total: 3, nextCursor: "after-two" };
    const a = api()
      .on("GET", "/api/today", () => board)
      .on("GET", "/api/today/items", () => ({ items: many.slice(1), total: 3, nextCursor: null, asOf: TODAY_NOW }));
    open({ kind: "issue" });
    const more = await screen.findByRole("button", { name: "Show more: Today" });
    expect(within(group("Today")).getAllByRole("listitem")).toHaveLength(2);
    await userEvent.click(more);
    await waitFor(() => expect(within(group("Today")).getAllByRole("listitem")).toHaveLength(3));
    expect(a.calls.at(-1)!.path).toBe("/api/today/items?group=today&kind=issue&cursor=after-two");
    expect(screen.queryByRole("button", { name: "Show more: Today" })).toBeNull();
  });
});

describe("Orbit Today while it is open", () => {
  test("what the stream says changed is read again: from a source, Needs me, a mission, an approval -- and nothing else", async () => {
    let board = todayBoard([todayItem()]);
    const a = api().on("GET", "/api/today", () => board);
    open();
    await screen.findByRole("heading", { name: "1 thing needs you" });
    const reads = () => a.calls.filter((c) => c.path === "/api/today").length;
    board = todayBoard([todayItem(), reviewItem()]);
    changed(["today"]);
    expect(await screen.findByRole("heading", { name: "2 things need you" })).toBeInTheDocument();
    board = todayBoard([todayItem(), reviewItem(), orbitItem()]);
    changed(["inbox"]);
    expect(await screen.findByRole("heading", { name: "3 things need you" })).toBeInTheDocument();
    board = todayBoard([todayItem(), orbitItem()]);
    pushApp("approval.changed", { approvalId: "a1", state: "granted" });
    expect(await screen.findByRole("heading", { name: "2 things need you" })).toBeInTheDocument();
    const before = reads();
    changed(["schedules"]);
    pushApp("governance.changed", { area: "audit", id: null });
    await new Promise((r) => setTimeout(r, 400));
    expect(reads()).toBe(before);
  });

  test("a policy that no longer lets the person read it leaves nothing of it on the page", async () => {
    let allowed = true;
    api().on("GET", "/api/today", () => (allowed ? todayBoard([todayItem(), orbitItem()]) : withStatus(403, { error: { code: "policy_denied", message: "The policy does not let you see Orbit Today." } })));
    open();
    await screen.findByRole("link", { name: "#12 Fix the login" });
    allowed = false;
    pushApp("governance.changed", { area: "policy", id: "rev-2" });
    expect(await screen.findByText("Orbit may not show this")).toBeInTheDocument();
    expect(screen.getByText("The policy does not let you see Orbit Today.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the policy" })).toHaveAttribute("href", "#/governance/policy");
    expect(screen.queryByText(/Fix the login/)).toBeNull();
    expect(screen.queryByText(/Which market comes first/)).toBeNull();
    // And it is back when the policy lets them again.
    allowed = true;
    pushApp("governance.changed", { area: "policy", id: "rev-3" });
    expect(await screen.findByRole("link", { name: "#12 Fix the login" })).toBeInTheDocument();
  });

  test("a re-read that fails, or a lost connection, keeps what was read and says how old it is; a first read that fails says why, and can be tried again", async () => {
    let down = true;
    api().on("GET", "/api/today", () => (down ? withStatus(503, { error: { code: "unavailable", message: "The database is starting." } }) : todayBoard([todayItem()])));
    open();
    expect(await screen.findByText("The database is starting.")).toBeInTheDocument();
    expect(screen.queryByText("Nothing waits for you")).toBeNull();
    down = false;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("link", { name: "#12 Fix the login" })).toBeInTheDocument();
    down = true;
    changed(["today"]);
    expect(await screen.findByText(/The database is starting\./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "#12 Fix the login" })).toBeInTheDocument();
    FakeEventSource.last("/api/events").fail("reconnecting");
    expect(await screen.findByText(/connection lost/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "#12 Fix the login" })).toBeInTheDocument();
  });

  test("the time goes on without a read: a minute later it is a minute more, and a page left open is read again", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
    const reload = vi.fn(async () => undefined);
    const { result } = renderHook(() => useMoment(TODAY_NOW, reload));
    expect(result.current).toBe(TODAY_NOW);
    act(() => void vi.advanceTimersByTime(3 * 60_000));
    expect(result.current).toBe("2026-11-20T09:33:00.000Z");
    expect(reload).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(7 * 60_000));
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("how much of it was read", () => {
  const BEHIND = [
    sourceBehind(),
    sourceBehind({ sourceId: "s2", connectionId: CONN_AZURE, provider: "azure_devops", title: "fabrikam/People", standing: "access_lost", trouble: { code: "not_found", message: "Azure DevOps has nothing there that this sign-in can see." }, lastSuccessAt: null }),
    sourceBehind({ sourceId: "s3", title: "acme/old", standing: "late", trouble: null }),
    sourceBehind({ sourceId: "s4", title: "acme/new", standing: "reading", trouble: null, lastSuccessAt: null }),
  ];
  const PARTIAL = todayCoverage({ sources: 5, updated: 1, behind: BEHIND, paused: 1, hidden: 2, complete: false });

  test("a source that is behind is named with why, and an empty list is never a day that is done", async () => {
    api().on("GET", "/api/today", () => todayBoard([], { coverage: PARTIAL }));
    open();
    expect(await screen.findByRole("heading", { name: "Nothing found so far needs you" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("1 of 5 sources are up to date. Last read 30 minutes ago. 1 more is paused. 2 things found earlier are not shown: Orbit cannot tell now whether you may still see them.");
    const behind = screen.getByRole("list", { name: "Sources that are behind" });
    expect(within(behind).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "acme/docs: could not be read. GitHub gave no answer: the connection failed. Last read 3 hours ago.",
      "fabrikam/People: no longer readable with your account. Azure DevOps has nothing there that this sign-in can see.",
      "acme/old: not read for longer than usual. Last read 3 hours ago.",
    ]);
    await userEvent.click(screen.getByRole("button", { name: "Show all 4" }));
    expect(within(behind).getAllByRole("listitem").at(-1)).toHaveTextContent("acme/new: not read to the end yet.");
    expect(screen.getByText("Nothing found so far")).toBeInTheDocument();
    expect(screen.queryByText("Nothing waits for you")).toBeNull();
    expect(screen.queryByText("Nothing needs you now")).toBeNull();
    expect(screen.getByRole("link", { name: "Connections" })).toHaveAttribute("href", "#/?settings=connections");
  });

  test("with something else on the list, the group that holds nothing says it is only what was found so far", async () => {
    api().on("GET", "/api/today", () => todayBoard([LEAD_REVIEW], { coverage: PARTIAL }));
    open();
    expect(await screen.findByRole("heading", { name: "Nothing found so far needs you" })).toBeInTheDocument();
    expect(group("Today")).toHaveTextContent("Nothing else was found so far.");
  });

  test("with everything paused nothing was read, so nothing is said to be done", async () => {
    let things: TodayItemView[] = [];
    api().on("GET", "/api/today", () => todayBoard(things, { coverage: todayCoverage({ sources: 0, updated: 0, paused: 3, complete: false }) }));
    open();
    expect(await screen.findByRole("heading", { name: "Nothing found so far needs you" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Everything you watch is paused.");
    expect(screen.getByText("Not everything you watch is up to date, so something may still wait for you.")).toBeInTheDocument();
    things = [LEAD_REVIEW];
    changed(["today"]);
    await screen.findByRole("region", { name: "Waiting" });
    expect(group("Today")).toHaveTextContent("Nothing else was found so far.");
    expect(screen.getByRole("heading", { name: "Nothing found so far needs you" })).toBeInTheDocument();
  });

  test("with nothing watched it knows of what is Orbit's own, and speaks of that alone", async () => {
    let things: TodayItemView[] = [];
    api().on("GET", "/api/today", () => todayBoard(things, { coverage: todayCoverage({ sources: 0, updated: 0, complete: false, lastReadAt: null }) }));
    open();
    expect(await screen.findByRole("heading", { name: "Nothing in Orbit needs you now" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Nothing is watched yet.");
    expect(screen.queryByText("Nothing needs you now")).toBeNull();
    things = [LEAD_REVIEW];
    changed(["today"]);
    await screen.findByRole("region", { name: "Waiting" });
    expect(group("Today")).toHaveTextContent("Nothing else in Orbit is yours to do.");
  });

  test("Read now asks for a reading, says it reads until that ends, and says who refused", async () => {
    let state: "running" | "completed" = "completed";
    const a = fakeApi()
      .on("GET", "/api/today", () => todayBoard([todayItem()]))
      .on("GET", "/api/today/sync-runs", () => syncRuns(syncRun({ state })))
      .on("POST", "/api/today/sync", () => {
        state = "running";
        return withStatus(202, { runs: [syncRun({ state: "queued" })], refused: [{ connectionId: CONN_AZURE, provider: "azure_devops", code: "connection_reauth_required", message: "Sign in again." }] });
      });
    open();
    await userEvent.click(await screen.findByRole("button", { name: "Read now" }));
    expect(await screen.findByRole("button", { name: "Reading…" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText("Azure DevOps: Sign in again.")).toBeInTheDocument();
    expect(a.calls.filter((c) => c.method === "POST").map((c) => [c.path, c.body])).toEqual([["/api/today/sync", {}]]);
    state = "completed";
    changed(["today"]);
    expect(await screen.findByRole("button", { name: "Read now" })).toBeEnabled();
  });

  test("everything read and nothing there: only then does nothing wait", async () => {
    api().on("GET", "/api/today", () => todayBoard([]));
    open();
    expect(await screen.findByRole("heading", { name: "Nothing needs you now" })).toBeInTheDocument();
    expect(screen.getByText("Nothing waits for you")).toBeInTheDocument();
    expect(screen.getByText("Everything you watch is up to date, and nothing in Orbit needs a decision.")).toBeInTheDocument();
  });

  test("its header says when the page was read by the person's own clock, whatever zone the browser is in", async () => {
    let timezone = "Asia/Ho_Chi_Minh";
    api().on("GET", "/api/today", () => todayBoard([todayItem()], { timezone }));
    open();
    const said = () => screen.getByText(/^Data as of/).textContent!.replace(/\s+/g, " ");
    // The same moment, 09:30 UTC, in two places.
    await screen.findByText(/^Data as of/);
    expect(said()).toContain("4:30 PM");
    timezone = "America/New_York";
    changed(["today"]);
    await waitFor(() => expect(said()).toContain("4:30 AM"));
  });

  test("the certificate everything of Microsoft's is read with: said while there is time, and once it ran out", async () => {
    let certificateRunsOutAt: string | null = "2026-12-05T09:00:00.000Z";
    api().on("GET", "/api/today", () => todayBoard([todayItem()], { setup: { company: true, connections: 1, day: true, certificateRunsOutAt } }));
    open();
    const said = async (what: RegExp) => (await screen.findByText(what)).closest(".fui-MessageBar") as HTMLElement;
    expect(within(await said(/runs out on .*Dec 5/)).getByRole("link", { name: "Open Connections" })).toHaveAttribute("href", "#/?settings=connections");
    certificateRunsOutAt = "2026-11-19T09:00:00.000Z";
    changed(["today"]);
    await said(/ran out on .*Nov 19.*: nothing of Microsoft's is read/);
    certificateRunsOutAt = null;
    changed(["today"]);
    await waitFor(() => expect(screen.queryByText(/The certificate Orbit Web uses/)).toBeNull());
  });

  test("before anything is set up it says what to do first, and what a company would add -- and makes none", async () => {
    const nothing = todayCoverage({ sources: 0, updated: 0, complete: false, lastReadAt: null });
    let connections = 0;
    const a = api().on("GET", "/api/today", () => todayBoard([], { coverage: nothing, setup: { company: false, connections, day: false, certificateRunsOutAt: null } }));
    const { go } = open();
    expect(await screen.findByText("Connect where your work is")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Nothing in Orbit needs you now" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open Connections" })).toHaveAttribute("href", "#/?settings=connections");
    expect(screen.getByText(/need a company\. Everything else here works without one\./)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("link", { name: "Create a company" }));
    expect(go).toHaveBeenLastCalledWith("overview");
    connections = 1;
    changed(["today"]);
    expect(await screen.findByText("Choose what to watch")).toBeInTheDocument();
    expect(a.calls.filter((c) => c.method !== "GET")).toEqual([]);
  });
});

describe("the key of a thing", () => {
  test("its link is an address of its own", async () => {
    api().on("GET", "/api/today", () => todayBoard([reviewItem()]));
    open();
    expect(await screen.findByRole("link", { name: "#34 Rework the cache" })).toHaveAttribute("href", `#/office/today/${encodeURIComponent(ITEM_REVIEW)}`);
  });
});
