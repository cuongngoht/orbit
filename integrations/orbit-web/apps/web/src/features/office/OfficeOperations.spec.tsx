// THE OPERATIONAL OFFICE, AS A PERSON SEES IT (0.8.2). Every number is the whole company's, read from records and said in
// its unit; a re-read never shows an older answer, never loses what a person was doing, and says when it could not read;
// the floor places figures from records alone, never counts from where a figure stands, and moves only when motion is
// wanted, possible and something has somewhere to go -- "Pause animation" stops the picture and touches nobody's work.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { EmployeeCard, OfficeArea, OfficeOperations } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { fakeApi, withStatus, type FakeApi } from "../../testing/fakeApi";
import { pushApp } from "../../testing/events";
import { FakeEventSource } from "../../testing/fakeEventSource";
import { authAccount, authSession } from "../../testing/fixtures";
import { AS_OF, DEPT_ACCOUNTING, DEPT_LEGAL, EMP_ANA, EMP_BAO, MISSION_ID, busyBao, connectionsView, employeeCard, employeeDetail, inbox, inboxItem, missionDetail, officeOperations, operationalFor, operationsCountsOf, resourceSummary, roster, scheduleView } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { FloorEngineContext, type FloorEngine } from "./floorMotion";
import type { WaypointMap } from "./officeSim";
import { OfficeView } from "./OfficeView";

const EMP_CLEO = "e1000000-0000-4000-8000-000000000031";
const EMP_DAN = "e1000000-0000-4000-8000-000000000032";
const READ_SETTLES_MS = 450;

const sleep = (ms: number): Promise<void> => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const reads = (api: FakeApi, path: string): number => api.calls.filter((c) => c.method === "GET" && c.path.startsWith(path)).length;
const commands = (api: FakeApi) => api.calls.filter((c) => c.method !== "GET");

const cleo = (over: Partial<EmployeeCard> = {}): EmployeeCard =>
  employeeCard({
    id: EMP_CLEO,
    name: "Cleo",
    title: "Auditor",
    availability: "busy",
    workLabel: "waiting_review",
    holding: { assignmentId: "b1000000-0000-4000-8000-000000000031", missionId: "a1000000-0000-4000-8000-000000000031", title: "Vendor audit", state: "AWAITING_ACCEPTANCE", since: "2026-11-21T08:00:00.000Z" },
    ...over,
  });

const dan = (over: Partial<EmployeeCard> = {}): EmployeeCard =>
  employeeCard({
    id: EMP_DAN,
    name: "Dan",
    title: "Clerk",
    departmentId: DEPT_LEGAL,
    availability: "busy",
    workLabel: "waiting_resources",
    holding: { assignmentId: "b1000000-0000-4000-8000-000000000032", missionId: "a1000000-0000-4000-8000-000000000032", title: "Archive index", state: "ASSIGNED", since: "2026-11-21T08:30:00.000Z" },
    queued: 2,
    ...over,
  });

// What Bao is doing at each office version a test steps through.
const baoAt = (version: number): EmployeeCard => (version >= 10 ? busyBao({ availability: "available", workLabel: "ready", holding: null, queued: 0 }) : version >= 8 ? busyBao({ workLabel: "waiting_resources" }) : busyBao());
const operationsAt = (version: number): OfficeOperations => officeOperations({ employees: [employeeCard(), baoAt(version)], version });

function show(page: "overview" | "workforce" | "inbox", params: Record<string, string> | null = null, engine: FloorEngine | null = null) {
  const go = vi.fn();
  const view = <OfficeView page={page} item={null} tab={null} params={params} go={go} account={authAccount()} />;
  renderLive(engine === null ? view : <FloorEngineContext.Provider value={engine}>{view}</FloorEngineContext.Provider>);
  return go;
}

beforeEach(() => {
  rememberSession(authSession());
  window.localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the Overview: the company's operations, read whole", () => {
  test("every number is the whole company's, from one operations read, each in its own unit -- never a roster page or the floor", async () => {
    const employees = [employeeCard(), busyBao(), cleo(), dan()];
    // The company is larger than the page read: the lists name the employees read, the counts are the company's.
    const counts = {
      ...operationsCountsOf(employees),
      employees: 40,
      executing: 12,
      waiting: 9,
      available: 15,
      notReady: 4,
      waitingFor: { owner: 3, employee: 1, team: 2, capacity: 3, orbit: 0 },
      heldAssignments: 21,
      queuedAssignments: 7,
      openMissions: 11,
      decisions: 5,
      reviews: 3,
      clarifications: 2,
      otherDecisions: 0,
      notices: 1,
      unassigned: operationsCountsOf([]),
    };
    const api = fakeApi()
      .on("GET", "/api/office/operations", () => officeOperations({ employees, nextCursor: "next-page", counts }))
      .on("GET", "/api/office/resources", () => resourceSummary())
      .on("GET", "/api/connections", () => connectionsView());
    const go = show("overview");

    expect(await screen.findByRole("heading", { name: "Octo office" })).toBeInTheDocument();
    expect(screen.getByText("40 employees · 2 departments")).toBeInTheDocument();
    expect(screen.getByText("Lists here name the first 4 employees; every count is the whole company's.")).toBeInTheDocument();

    // (1) Decisions are counted as decisions, notices as notices, employees as employees.
    const needsYou = screen.getByRole("region", { name: "Needs you" });
    expect(within(needsYou).getByText("5 decisions for you")).toBeInTheDocument();
    await userEvent.click(within(needsYou).getByRole("button", { name: "3 to review" }));
    expect(go).toHaveBeenLastCalledWith("inbox", null, null, { category: "reviews" });
    await userEvent.click(within(needsYou).getByRole("button", { name: "2 to answer" }));
    expect(go).toHaveBeenLastCalledWith("inbox", null, null, { category: "clarifications" });
    await userEvent.click(within(needsYou).getByRole("button", { name: "1 notice to read" }));
    expect(go).toHaveBeenLastCalledWith("inbox", null, null, { category: "notices" });
    await userEvent.click(within(needsYou).getByRole("button", { name: "3 employees waiting for you" }));
    expect(go).toHaveBeenLastCalledWith("workforce", null, null, { status: "waiting", waitingFor: "owner" });
    // Cleo waits for the owner's acceptance: she is named where the owner acts, saying why.
    const attention = within(needsYou).getByRole("list", { name: "Employees who need your attention" });
    expect(within(attention).getByText("Cleo")).toBeInTheDocument();
    expect(within(attention).getByText("Waiting for your acceptance")).toBeInTheDocument();

    // (2) Executing is a live run and nothing else; waiting is broken down by who must act.
    const now = screen.getByRole("region", { name: "Now" });
    expect(within(now).getByRole("heading", { name: "Executing: 12 employees" })).toBeInTheDocument();
    expect(within(now).getByText("Executing its work")).toBeInTheDocument();
    await userEvent.click(within(now).getByRole("button", { name: "Show all 12" }));
    expect(go).toHaveBeenLastCalledWith("workforce", null, null, { status: "executing" });
    expect(within(now).getByRole("heading", { name: "Waiting: 9 employees" })).toBeInTheDocument();
    const breakdown = within(now).getByRole("list", { name: "Who the waiting employees wait for" });
    expect(within(breakdown).getAllByRole("button").map((b) => b.textContent)).toEqual(["You: 3", "A colleague: 1", "Their team: 2", "Capacity: 3"]);
    await userEvent.click(within(breakdown).getByRole("button", { name: "Capacity: 3" }));
    expect(go).toHaveBeenLastCalledWith("workforce", null, null, { status: "waiting", waitingFor: "capacity" });
    // Dan waits for an execution slot -- capacity, not the owner -- so he is listed here, not under Needs you.
    expect(within(now).getByText("Dan")).toBeInTheDocument();
    expect(within(now).getByText("Waiting for an execution slot")).toBeInTheDocument();
    expect(within(now).queryByText("Cleo")).toBeNull();

    // (3) Each tile says its unit and scope, and opens the view that lists exactly what it counts.
    const capacity = screen.getByRole("region", { name: "Availability and capacity" });
    await userEvent.click(within(capacity).getByRole("button", { name: "Available: 15 employees in the company. Open them in the workforce" }));
    expect(go).toHaveBeenLastCalledWith("workforce", null, null, { status: "available" });
    await userEvent.click(within(capacity).getByRole("button", { name: "Not ready: 4 employees in the company. Open them in the workforce" }));
    expect(go).toHaveBeenLastCalledWith("workforce", null, null, { status: "not_ready" });
    await userEvent.click(within(capacity).getByRole("button", { name: "Held work: 21 assignments in the company. Open the work" }));
    expect(go).toHaveBeenLastCalledWith("work");
    expect(within(capacity).getByRole("button", { name: "Queued work: 7 assignments in the company. Open the work" })).toBeInTheDocument();
    expect(within(capacity).getByRole("button", { name: "Open missions: 11 missions in the company. Open the work" })).toBeInTheDocument();
    expect(await within(capacity).findByText(/^Runs at once: \d+ of 3 allowed/)).toBeInTheDocument();

    // (4) A department's card opens the workforce filtered to it.
    const departments = screen.getByRole("region", { name: "Departments" });
    await userEvent.click(within(departments).getByRole("button", { name: "Open Accounting in the workforce" }));
    expect(go).toHaveBeenLastCalledWith("workforce", null, null, { department: DEPT_ACCOUNTING });

    // Nothing on the Overview was counted from a roster page, a filter or the floor: it read the operations, once per change.
    expect(reads(api, "/api/office/roster")).toBe(0);
    expect(commands(api)).toEqual([]);
  });

  test("every waiting employee is named once -- the owner's own pause or suspension under Now -- and a list says how many it leaves out from the company's own count", async () => {
    const paused = cleo({ id: EMP_ANA, name: "Ana", workLabel: "paused" });
    const suspended = dan({ id: EMP_BAO, name: "Bao", employment: "suspended", operational: { ...operationalFor("waiting_resources"), waiting: { reason: "suspended", responsible: { kind: "owner", decisionId: null }, since: AS_OF, detail: null } } });
    const employees = [paused, suspended, cleo(), dan()];
    // Beyond the page read, 29 more employees need the owner's attention: the page's own rows never count them.
    const counts = { ...operationsCountsOf(employees), attention: 30, decisions: 1, reviews: 1, clarifications: 0, otherDecisions: 0, notices: 0, unassigned: operationsCountsOf([]) };
    fakeApi()
      .on("GET", "/api/office/operations", () => officeOperations({ employees, nextCursor: "next-page", counts }))
      .on("GET", "/api/office/resources", () => resourceSummary())
      .on("GET", "/api/connections", () => connectionsView());
    show("overview");

    const needsYou = await screen.findByRole("region", { name: "Needs you" });
    expect(within(within(needsYou).getByRole("list", { name: "Employees who need your attention" })).getAllByRole("listitem").map((li) => within(li).getAllByRole("button")[0]?.textContent)).toEqual(["Cleo"]);
    expect(within(needsYou).getByText("1 of 30 employees who need your attention are named here.")).toBeInTheDocument();
    // The owner's own holds are not new to act on, so Now names them -- with the capacity wait -- and with Cleo under
    // Needs you, all four waits are named: nothing is left for "Show all".
    const now = screen.getByRole("region", { name: "Now" });
    for (const name of ["Ana", "Bao", "Dan"]) expect(within(now).getByText(name)).toBeInTheDocument();
    expect(within(now).getByText("Paused")).toBeInTheDocument();
    expect(within(now).queryByText("Cleo")).toBeNull();
    expect(within(now).queryByRole("button", { name: /^Show all/ })).toBeNull();
  });

  test("a notification the page already shows reads nothing; a burst of newer ones reads once; a read under way is followed by exactly one more, and the newest answer is what shows", async () => {
    let version = 7;
    let slow: ReturnType<typeof deferred<OfficeOperations>> | null = null;
    const api = fakeApi()
      .on("GET", "/api/office/operations", () => (slow !== null ? slow.promise : operationsAt(version)))
      .on("GET", "/api/office/resources", () => resourceSummary())
      .on("GET", "/api/connections", () => connectionsView());
    show("overview");
    expect(await screen.findByRole("heading", { name: "Executing: 1 employee" })).toBeInTheDocument();
    // The first read, and the one after the app stream opened (nothing is replayed, so the page reads once it listens).
    await waitFor(() => expect(reads(api, "/api/office/operations")).toBe(2));
    await sleep(READ_SETTLES_MS);
    expect(reads(api, "/api/office/operations")).toBe(2);

    // A notification about the version shown, or an older one: what is shown already includes it.
    pushApp("office.changed", { areas: ["roster"], missionId: null, version: 7 });
    pushApp("office.changed", { areas: ["roster"], missionId: null, version: 6 });
    // One about an area the Overview does not show.
    pushApp("office.changed", { areas: ["schedules"], missionId: null, version: 8 });
    await sleep(READ_SETTLES_MS);
    expect(reads(api, "/api/office/operations")).toBe(2);

    // A newer version: read once, and while that read is under way, a burst of newer ones asks for ONE more read after it.
    slow = deferred<OfficeOperations>();
    const first = slow;
    pushApp("office.changed", { areas: ["roster"], missionId: null, version: 8 });
    await waitFor(() => expect(reads(api, "/api/office/operations")).toBe(3));
    slow = null;
    version = 10;
    pushApp("office.changed", { areas: ["roster"], missionId: null, version: 9 });
    pushApp("office.changed", { areas: ["missions"], missionId: null, version: 10 });
    await sleep(READ_SETTLES_MS);
    pushApp("office.changed", { areas: ["inbox"], missionId: null, version: 10 });
    await sleep(READ_SETTLES_MS);
    // The read under way is not abandoned, and nothing more is read until it ends.
    expect(reads(api, "/api/office/operations")).toBe(3);
    expect(screen.getByRole("heading", { name: "Executing: 1 employee" })).toBeInTheDocument();
    act(() => first.resolve(operationsAt(8)));
    // Its answer lands, then exactly one more read brings the newest.
    await waitFor(() => expect(reads(api, "/api/office/operations")).toBe(4));
    expect(await screen.findByRole("heading", { name: "Executing: 0 employees" })).toBeInTheDocument();
    expect(screen.getByText("Nobody is executing: no employee has a live run.")).toBeInTheDocument();
    await sleep(READ_SETTLES_MS);
    expect(reads(api, "/api/office/operations")).toBe(4);
  });

  test("a re-read that fails keeps what was read and says so; the next one that succeeds clears it", async () => {
    let fail = false;
    let version = 7;
    fakeApi()
      .on("GET", "/api/office/operations", () => (fail ? withStatus(503, { error: { code: "unavailable", message: "The database is restarting." } }) : operationsAt(version)))
      .on("GET", "/api/office/resources", () => resourceSummary())
      .on("GET", "/api/connections", () => connectionsView());
    show("overview");
    expect(await screen.findByRole("heading", { name: "Executing: 1 employee" })).toBeInTheDocument();
    await sleep(READ_SETTLES_MS);

    fail = true;
    pushApp("office.changed", { areas: ["roster"], missionId: null, version: 8 });
    expect(await screen.findByText(/^Could not read again \(.*The database is restarting.*\)\. Showing what was read at .+\.$/)).toBeInTheDocument();
    // What was read stays: nothing is emptied, nothing claims to be current.
    expect(screen.getByRole("heading", { name: "Executing: 1 employee" })).toBeInTheDocument();
    expect(screen.queryByText(/^Data as of/)).toBeNull();

    fail = false;
    version = 10;
    pushApp("office.changed", { areas: ["roster"], missionId: null, version: 10 });
    expect(await screen.findByRole("heading", { name: "Executing: 0 employees" })).toBeInTheDocument();
    expect(screen.queryByText(/^Could not read again/)).toBeNull();
    expect(screen.getByText(/^Data as of/)).toBeInTheDocument();
  });

  test("a detail page -- a mission, an employee, the schedules -- says when its re-read failed, and keeps what it showed", async () => {
    const pages: { page: "mission" | "employee" | "automation"; item: string | null; path: string; answer: () => unknown; shows: string; area: OfficeArea }[] = [
      { page: "mission", item: MISSION_ID, path: `/api/missions/${MISSION_ID}`, answer: () => missionDetail(), shows: "Q3 report", area: "missions" },
      { page: "employee", item: EMP_ANA, path: `/api/employees/${EMP_ANA}`, answer: () => employeeDetail(), shows: "Ana", area: "roster" },
      { page: "automation", item: "schedules", path: "/api/schedules", answer: () => [scheduleView()], shows: "Quarterly report", area: "schedules" },
    ];
    for (const p of pages) {
      let fail = false;
      fakeApi()
        .on("GET", p.path, () => (fail ? withStatus(503, { error: { code: "unavailable", message: "The database is restarting." } }) : p.answer()))
        .on("GET", "/api/office/resources", () => resourceSummary())
        .on("GET", "/api/connections", () => connectionsView());
      const { unmount } = renderLive(<OfficeView page={p.page} item={p.item} tab={null} go={vi.fn()} account={authAccount()} />);
      expect((await screen.findAllByText(p.shows)).length).toBeGreaterThan(0);
      await screen.findByText(/^Data as of/);
      fail = true;
      pushApp("office.changed", { areas: [p.area], missionId: p.page === "mission" ? MISSION_ID : null, version: 8 });
      expect(await screen.findByText(/^Could not read again \(.*The database is restarting.*\)\. Showing what was read at .+\.$/), p.page).toBeInTheDocument();
      expect(screen.getAllByText(p.shows).length, p.page).toBeGreaterThan(0);
      expect(screen.queryByText(/^Data as of/), p.page).toBeNull();
      unmount();
    }
  });

  test("while the app stream is lost the page says since when and that it may be behind; when it is back -- reconnected, or opened again after the browser gave up -- the page reads again and converges", async () => {
    let version = 7;
    fakeApi()
      .on("GET", "/api/office/operations", () => operationsAt(version))
      .on("GET", "/api/office/resources", () => resourceSummary())
      .on("GET", "/api/connections", () => connectionsView());
    show("overview");
    expect(await screen.findByRole("heading", { name: "Executing: 1 employee" })).toBeInTheDocument();
    await sleep(READ_SETTLES_MS);

    // Lost, and the browser reconnects on its own. Meanwhile the office moved on, and no notification was replayed.
    act(() => FakeEventSource.last("/api/events").fail("reconnecting"));
    expect(await screen.findByText(/^Connection lost at .+ — reconnecting\. What is shown was read at .+ and may be behind\.$/)).toBeInTheDocument();
    version = 8;
    act(() => FakeEventSource.last("/api/events").reopen());
    expect(await screen.findByRole("heading", { name: "Executing: 0 employees" })).toBeInTheDocument();
    expect(screen.getByText("Capacity: 1")).toBeInTheDocument();
    expect(screen.queryByText(/^Connection lost/)).toBeNull();

    // Closed for good (an answer that was no event stream): a new stream is opened after a back-off, and read again.
    const before = FakeEventSource.instances.length;
    act(() => FakeEventSource.last("/api/events").fail("closed"));
    expect(await screen.findByText(/^Connection lost at .+ — reconnecting\./)).toBeInTheDocument();
    version = 10;
    await sleep(1_200);
    await waitFor(() => expect(FakeEventSource.instances.length).toBe(before + 1));
    expect(await screen.findByRole("region", { name: "Now" })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(/^Connection lost/)).toBeNull());
    expect(screen.getByRole("heading", { name: "Waiting: 0 employees" })).toBeInTheDocument();
    expect(screen.getByText("Nobody is waiting.")).toBeInTheDocument();
  });
});

describe("the Workforce and Needs me: a re-read never loses what a person was doing", () => {
  test("the previous filter's answer never shows under the next filter, however late it arrives", async () => {
    const late = deferred<unknown>();
    const api = fakeApi()
      .on("GET", "/api/connections", () => connectionsView())
      .on("GET", "/api/office/roster", (_, url) => {
        const status = url.searchParams.get("status");
        if (status === "executing") return late.promise;
        return roster({ employees: status === "available" ? [employeeCard()] : [employeeCard(), busyBao()] });
      });
    show("workforce");
    await screen.findByRole("region", { name: "Accounting" });

    await userEvent.click(screen.getByRole("button", { name: "Executing: 1 employee in the company. Show only them" }));
    await waitFor(() => expect(api.calls.some((c) => c.path.includes("status=executing"))).toBe(true));
    await userEvent.click(screen.getByRole("button", { name: "Available: 1 employee in the company. Show only them" }));
    await waitFor(() => expect(api.calls.some((c) => c.path.includes("status=available"))).toBe(true));
    expect(await screen.findByRole("article", { name: "Ana" })).toBeInTheDocument();
    // The executing read answers only now: it was asked for a filter nobody shows any more.
    act(() => late.resolve(roster({ employees: [busyBao()] })));
    await sleep(READ_SETTLES_MS);
    expect(screen.getByRole("article", { name: "Ana" })).toBeInTheDocument();
    expect(screen.queryByRole("article", { name: "Bao" })).toBeNull();
  });

  test("a re-read keeps the rows 'Load more' brought (read again after the new first page, each once) and the open preview", async () => {
    let version = 7;
    const api = fakeApi()
      .on("GET", "/api/connections", () => connectionsView())
      .on("GET", "/api/office/roster", (_, url) => {
        const cursor = url.searchParams.get("cursor");
        if (cursor !== null) return roster({ employees: [cleo()], nextCursor: null, version });
        return roster({ employees: [employeeCard(), busyBao(version >= 8 ? { workLabel: "waiting_resources" } : {})], nextCursor: `after-bao-${version}`, version });
      });
    reducedMotion(false);
    show("workforce", { view: "floor" }, testEngine().engine);
    await screen.findByRole("region", { name: "Accounting" });
    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(await screen.findByRole("article", { name: "Cleo" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Quick preview Ana" }));
    expect(screen.getByRole("complementary", { name: "Ana quick preview" })).toBeInTheDocument();
    const firstReads = reads(api, "/api/office/roster");

    version = 8;
    pushApp("office.changed", { areas: ["roster"], missionId: null, version: 8 });
    // The first page is read again, then the page after it from the NEW first page's cursor.
    await waitFor(() => expect(api.calls.some((c) => c.path.includes("cursor=after-bao-8"))).toBe(true));
    await waitFor(() => expect(within(screen.getByRole("article", { name: "Bao" })).getByText("Waiting")).toBeInTheDocument());
    expect(reads(api, "/api/office/roster")).toBe(firstReads + 2);
    expect(screen.getAllByRole("article", { name: "Cleo" })).toHaveLength(1);
    expect(screen.getByRole("complementary", { name: "Ana quick preview" })).toBeInTheDocument();
  });

  test("an answer being typed in Needs me survives a re-read, with its focus", async () => {
    let version = 7;
    const question = inboxItem({ id: "1b000000-0000-4000-8000-000000000004", kind: "information", title: "Which ledger?", reason: "Ana asks which ledger to use." });
    const api = fakeApi().on("GET", "/api/inbox", () => inbox([question, ...(version >= 8 ? [inboxItem({ id: "1b000000-0000-4000-8000-000000000005", kind: "acceptance", title: "Review the Q3 report" })] : [])], { version }));
    show("inbox");
    const item = await screen.findByRole("listitem", { name: "Which ledger?" });
    const box = within(item).getByRole("textbox", { name: /Your answer/ });
    await userEvent.type(box, "The 2026 ledger");
    const before = reads(api, "/api/inbox");

    version = 8;
    pushApp("office.changed", { areas: ["inbox"], missionId: null, version: 8 });
    expect(await screen.findByRole("listitem", { name: "Review the Q3 report" })).toBeInTheDocument();
    expect(reads(api, "/api/inbox")).toBeGreaterThan(before);
    const again = within(screen.getByRole("listitem", { name: "Which ledger?" })).getByRole("textbox", { name: /Your answer/ });
    expect(again).toHaveValue("The 2026 ledger");
    expect(again).toHaveFocus();
  });
});

// A floor engine a test drives: a laid-out floor (every anchor at a point of its own), frames that run only when the test
// runs them, and a clock the test moves.
function testEngine() {
  const pending = new Map<number, FrameRequestCallback>();
  const clock = { now: 0, handle: 0 };
  const engine: FloorEngine = {
    measure: (root) => {
      const waypoints: WaypointMap = {};
      root.querySelectorAll<HTMLElement>("[data-wp]").forEach((el, i) => {
        if (el.dataset.wp) waypoints[el.dataset.wp] = { x: 80 + (i % 12) * 70, y: 60 + Math.floor(i / 12) * 110 };
      });
      return { width: 1200, waypoints };
    },
    requestFrame: vi.fn((callback: FrameRequestCallback) => {
      clock.handle += 1;
      pending.set(clock.handle, callback);
      return clock.handle;
    }),
    cancelFrame: vi.fn((handle: number) => {
      pending.delete(handle);
    }),
    now: () => clock.now,
  };
  // Runs the frames asked for, one after another, until none is asked for or `max` ran.
  const run = (max: number, stepMs = 48): number => {
    let ran = 0;
    act(() => {
      while (pending.size > 0 && ran < max) {
        const [handle, callback] = [...pending.entries()][0]!;
        pending.delete(handle);
        clock.now += stepMs;
        callback(clock.now);
        ran += 1;
      }
    });
    return ran;
  };
  return { engine, run, pending };
}

const figureOf = (id: string): HTMLElement | null => document.querySelector<HTMLElement>(`[data-walker="${id}"]`);

function reducedMotion(on: boolean): void {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: on && query.includes("prefers-reduced-motion"), media: query, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false }));
}

describe("the floor: placed from records, counted from records, moving only when it should", () => {
  // From version 8 on, Ana's work waits for the owner's acceptance (her place: the Director's Office).
  const anaWaitsAt8 = (version: number): EmployeeCard[] => [version >= 8 ? cleo({ id: EMP_ANA, name: "Ana", title: "Accountant" }) : employeeCard(), busyBao()];
  const floorApi = (state: { version: number }, employeesAt: (version: number) => EmployeeCard[] = anaWaitsAt8) =>
    fakeApi()
      .on("GET", "/api/connections", () => connectionsView())
      .on("GET", "/api/office/resources", () => resourceSummary())
      .on("GET", "/api/office/roster", () => roster({ employees: employeesAt(state.version), version: state.version }));

  test("with motion wanted, frames are asked for only while a figure has somewhere to go; the director's count is the records' from the moment they change", async () => {
    reducedMotion(false);
    const state = { version: 7 };
    const api = floorApi(state);
    const floor = testEngine();
    show("workforce", { view: "floor" }, floor.engine);
    await screen.findByRole("region", { name: "Accounting" });
    await waitFor(() => expect(figureOf(EMP_ANA)).not.toBeNull());
    // The capacity pill is named by the words it shows, first (WCAG 2.5.3).
    const capacity = await screen.findByRole("link", { name: /\. Account compute capacity: open Compute & storage$/ });
    expect(capacity.textContent).toMatch(/active/);
    expect(capacity).toHaveAccessibleName(`${capacity.textContent}. Account compute capacity: open Compute & storage`);
    // Ana is available, Bao executes: both are at their desks, and nothing has anywhere to go.
    expect(figureOf(EMP_ANA)?.dataset.zone).toBe("desk");
    expect(figureOf(EMP_BAO)?.dataset.zone).toBe("desk");
    expect(floor.engine.requestFrame).not.toHaveBeenCalled();
    expect(screen.getByText("Nobody waits for you or the CEO")).toBeInTheDocument();

    // Ana's work now waits for the owner's acceptance: her place is the Director's Office.
    state.version = 8;
    pushApp("office.changed", { areas: ["roster"], missionId: null, version: 8 });
    await waitFor(() => expect(floor.engine.requestFrame).toHaveBeenCalled());
    // Counted from her record at once, while her figure is still at her desk.
    expect(screen.getByText("1 waiting for you or the CEO")).toBeInTheDocument();
    expect(screen.getByText("On the floor, 2 shown: 1 executing, 1 waiting, 0 available, 0 not ready.")).toBeInTheDocument();
    expect(floor.run(5)).toBe(5);
    expect(figureOf(EMP_ANA)?.dataset.zone).not.toBe("director");
    // She walks there, and once she has arrived nothing asks for a frame any more.
    floor.run(2_000);
    expect(floor.pending.size).toBe(0);
    await waitFor(() => expect(figureOf(EMP_ANA)?.dataset.zone).toBe("director"));
    expect(figureOf(EMP_BAO)?.dataset.zone).toBe("desk");
    expect(screen.getByText("1 waiting for you or the CEO")).toBeInTheDocument();
    expect(commands(api)).toEqual([]);
  });

  test("the capacity pill counts what admission counts: a CEO's answer in CEO Chat holds a slot like an attempt", async () => {
    reducedMotion(false);
    fakeApi()
      .on("GET", "/api/connections", () => connectionsView())
      .on("GET", "/api/office/resources", () => resourceSummary({ running: 1, waiting: 0, conversations: { running: 1, waiting: 1 }, budget: { ...resourceSummary().budget, maxConcurrent: 2 } }))
      .on("GET", "/api/office/roster", () => roster({ employees: [employeeCard(), busyBao()], version: 7 }));
    show("workforce", { view: "floor" }, testEngine().engine);
    const pill = await screen.findByRole("link", { name: /\. Account compute capacity: open Compute & storage$/ });
    expect(pill.textContent).toMatch(/^2\/2 active · .* · 1 waiting$/);
  });

  test("with reduced motion no frame is ever asked for: a figure is placed where its record says at once", async () => {
    reducedMotion(true);
    const state = { version: 7 };
    floorApi(state);
    const floor = testEngine();
    show("workforce", { view: "floor" }, floor.engine);
    await screen.findByRole("region", { name: "Accounting" });
    await waitFor(() => expect(figureOf(EMP_ANA)).not.toBeNull());
    expect(screen.getByText("Motion reduced by your system")).toBeInTheDocument();
    // Reduced motion is the system's: nothing to pause.
    expect(screen.queryByRole("button", { name: "Pause animation" })).toBeNull();

    state.version = 8;
    pushApp("office.changed", { areas: ["roster"], missionId: null, version: 8 });
    await waitFor(() => expect(figureOf(EMP_ANA)?.dataset.zone).toBe("director"));
    expect(screen.getByText("1 waiting for you or the CEO")).toBeInTheDocument();
    // Even the illustrated floor, whose available employees stroll, asks for no frame.
    await userEvent.click(screen.getByRole("button", { name: "Illustrated floor" }));
    await sleep(100);
    expect(floor.engine.requestFrame).not.toHaveBeenCalled();
  });

  test("the operational floor runs no decorative loop -- no floating bubble, typing dots or spinning pen, which no record says -- and the illustrated floor, a person's choice, does", async () => {
    reducedMotion(false);
    floorApi({ version: 7 });
    show("workforce", { view: "floor" }, testEngine().engine);
    await screen.findByRole("region", { name: "Accounting" });
    await waitFor(() => expect(figureOf(EMP_ANA)).not.toBeNull());
    expect(document.querySelector(".orbit-floor-still")).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Illustrated floor" }));
    expect(document.querySelector(".orbit-floor-still")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Illustrated floor" }));
    expect(document.querySelector(".orbit-floor-still")).not.toBeNull();
  });

  test("on the illustrated floor a stroll is never counted, and 'Pause animation' stops every frame and every CSS animation and sends nothing", async () => {
    reducedMotion(false);
    const state = { version: 7 };
    const api = floorApi(state, (version) => [employeeCard(), version >= 9 ? busyBao({ workLabel: "waiting_resources" }) : busyBao()]);
    const floor = testEngine();
    show("workforce", { view: "floor" }, floor.engine);
    await screen.findByRole("region", { name: "Accounting" });
    await waitFor(() => expect(figureOf(EMP_ANA)).not.toBeNull());
    const summary = "On the floor, 2 shown: 1 executing, 0 waiting, 1 available, 0 not ready.";
    expect(screen.getByText(summary)).toBeInTheDocument();

    // The illustration: Ana (available) strolls between her desk and the Pantry. It says it is one.
    const illustrated = screen.getByRole("button", { name: "Illustrated floor" });
    await userEvent.click(illustrated);
    expect(illustrated).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Illustrated")).toBeInTheDocument();
    await waitFor(() => expect(floor.engine.requestFrame).toHaveBeenCalled());
    floor.run(400);
    await waitFor(() => expect(figureOf(EMP_ANA)?.dataset.zone).toBe("pantry"));
    // Where she stands changes no number and no state: she is available, in the Pantry only as an illustration.
    expect(screen.getByText(summary)).toBeInTheDocument();
    expect(screen.getByText("Nobody waits for you or the CEO")).toBeInTheDocument();
    expect(within(screen.getByRole("article", { name: "Ana" })).getByText("Available")).toBeInTheDocument();
    expect(within(screen.getByRole("article", { name: "Ana" })).getByText("In the Pantry ☕ (illustration)")).toBeInTheDocument();

    // Pause animation: the frame asked for is cancelled, none is asked for again, CSS animations stand still.
    expect(floor.pending.size).toBe(1);
    const asked = vi.mocked(floor.engine.requestFrame).mock.calls.length;
    await userEvent.click(screen.getByRole("button", { name: "Pause animation" }));
    expect(floor.engine.cancelFrame).toHaveBeenCalled();
    expect(floor.pending.size).toBe(0);
    await sleep(100);
    expect(vi.mocked(floor.engine.requestFrame).mock.calls.length).toBe(asked);
    expect(screen.getByText("Animation paused")).toBeInTheDocument();
    expect(document.querySelector(".orbit-floor-still")).not.toBeNull();
    // A re-read while paused places, and asks for no frame either.
    state.version = 9;
    pushApp("office.changed", { areas: ["roster"], missionId: null, version: 9 });
    await waitFor(() => expect(screen.getByText("On the floor, 2 shown: 0 executing, 1 waiting, 1 available, 0 not ready.")).toBeInTheDocument());
    await sleep(100);
    expect(vi.mocked(floor.engine.requestFrame).mock.calls.length).toBe(asked);

    // Resume: the picture moves again.
    await userEvent.click(screen.getByRole("button", { name: "Resume animation" }));
    await waitFor(() => expect(vi.mocked(floor.engine.requestFrame).mock.calls.length).toBeGreaterThan(asked));
    expect(document.querySelector(".orbit-floor-still")).toBeNull();
    // Nobody's work was touched: every request the floor made was a read.
    expect(commands(api)).toEqual([]);
  });

  test("a hidden page asks for no frame, and asks again once it is shown", async () => {
    reducedMotion(false);
    const state = { version: 7 };
    floorApi(state);
    const floor = testEngine();
    show("workforce", { view: "floor" }, floor.engine);
    await screen.findByRole("region", { name: "Accounting" });
    await waitFor(() => expect(figureOf(EMP_ANA)).not.toBeNull());
    await userEvent.click(screen.getByRole("button", { name: "Illustrated floor" }));
    await waitFor(() => expect(floor.pending.size).toBe(1));

    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(floor.pending.size).toBe(0);
    const asked = vi.mocked(floor.engine.requestFrame).mock.calls.length;
    await sleep(100);
    expect(vi.mocked(floor.engine.requestFrame).mock.calls.length).toBe(asked);

    visibility.mockReturnValue("visible");
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    await waitFor(() => expect(floor.pending.size).toBe(1));
  });
});
