// What Orbit made of a thing, on the thing's own page: who has it before anything new is offered, each fact as what it is,
// what happened to it since put to its person, and every command as the server takes it.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FactoryRequirementView, MissionList, MissionSummary, TodayItemDetail, TodayLinkView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { fakeApi, withStatus, type FakeApi } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { renderLive } from "../../testing/render";
import { conversationView, delegationChoices, historyEntry, ITEM_ISSUE, ITEM_TALK, itemDetail, LINK_ONE, LINK_TWO, linkedMission, linkOf, MAI, messageView, namedMission, TODAY_MISSION, talkItem, todayItem } from "../../testing/todayFixtures";
import { TodayItemPage } from "./TodayItemPage";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const at = (key: string) => `/api/today/items/${encodeURIComponent(key)}`;

// The page of one thing, whose record on the server a command may change.
function open(first: TodayItemDetail) {
  const s = { d: first };
  const a = fakeApi().on("GET", at(first.item.key), () => s.d);
  const go = vi.fn();
  renderLive(<TodayItemPage itemKey={first.item.key} go={go} />);
  return { a, s, go };
}
const work = async () => within(await screen.findByRole("region", { name: "Work in Orbit" }));
const made = async () => within((await work()).getByRole("list", { name: "What was made of it" })).getAllByRole("listitem").filter((x) => x.parentElement?.getAttribute("aria-label") === "What was made of it");
const factOf = (card: HTMLElement, name: string) => within(card).getByText(name).closest("dt")!.nextElementSibling;
const sent = (a: FakeApi) => a.calls.filter((c) => c.method === "POST");
const reads = (a: FakeApi, key = ITEM_ISSUE) => a.calls.filter((c) => c.method === "GET" && c.path === at(key)).length;

const RECORD = { id: "1c000000-0000-4000-8000-000000000001", title: "Why the login fails", publication: "published", publishedAt: "2026-11-20T09:10:00.000Z" } as const;
const RESULT = { revision: 1, summary: "The session cookie is dropped after a redirect.", handedInAt: "2026-11-20T08:30:00.000Z", acceptedAt: "2026-11-20T09:00:00.000Z" };

describe("who has it", () => {
  test("a mission says who has it, how far it is, whom it waits for and what it brought; it cannot be given a second time", async () => {
    const { go } = open(itemDetail({ links: [linkOf({ mission: linkedMission({ stage: "BLOCKED", waitingOn: "information", deadline: "2026-11-21T10:00:00.000Z" }) })], history: [historyEntry(11)] }));
    const [card] = await made();
    expect(within(card!).getByText("Given away")).toBeInTheDocument();
    expect(within(card!).getByText("2 hours ago")).toBeInTheDocument();
    expect(factOf(card!, "Who has it")).toHaveTextContent("Mai, Engineering");
    expect(factOf(card!, "Where it stands")).toHaveTextContent("Blockedwaits for your answer");
    expect(factOf(card!, "Result")).toHaveTextContent("nothing was handed in yet");
    expect(within(card!).queryByText("Company record")).toBeNull();
    await userEvent.click(within(card!).getByRole("link", { name: "Look into acme/app #12" }));
    expect(go).toHaveBeenLastCalledWith("mission", TODAY_MISSION);
    await userEvent.click(within(card!).getByRole("link", { name: "Mai" }));
    expect(go).toHaveBeenLastCalledWith("employee", MAI);
    // It is said before what is known of the thing; a second mission is not offered while this one is at work.
    const page = await work();
    expect(page.queryByRole("button", { name: "Give it to a department" })).toBeNull();
    expect(page.getByRole("button", { name: "Link a mission" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Work in Orbit" }).compareDocumentPosition(screen.getByLabelText("About it")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // What was given away is not unlinked: it is what came of it.
    expect(within(card!).queryByRole("button", { name: /^Unlink/ })).toBeNull();
  });

  test("an accepted result, the company's record of it and the thing at its provider are said as three facts", async () => {
    open(itemDetail({ links: [linkOf({ mission: linkedMission({ state: "completed", stage: "COMPLETED", result: RESULT, record: { ...RECORD } }) })] }));
    const [card] = await made();
    expect(factOf(card!, "Result")).toHaveTextContent("The session cookie is dropped after a redirect.handed in 1 hour ago, accepted 30 minutes ago");
    expect(factOf(card!, "Company record")).toHaveTextContent("published 20 minutes ago: Why the login fails");
    expect(within(card!).getByRole("link", { name: "Why the login fails" })).toHaveAttribute("href", `#/ceo/desk/records/${RECORD.id}`);
    expect(within(card!).getByText("The mission is done. At GitHub this is still open: close it there when you are done with it.")).toBeInTheDocument();
    // What it came to may be worth another look: it can be given again.
    expect((await work()).getByRole("button", { name: "Give it to a department" })).toBeInTheDocument();
  });

  test("a result nobody accepted yet says so, and says nothing of a record there is none of", async () => {
    open(itemDetail({ links: [linkOf({ mission: linkedMission({ stage: "AWAITING_ACCEPTANCE", result: { ...RESULT, acceptedAt: null } }) })] }));
    const [card] = await made();
    expect(factOf(card!, "Result")).toHaveTextContent("handed in 1 hour ago, not accepted yet");
    expect(within(card!).queryByText(/still open/)).toBeNull();
  });

  test("with nothing made of it that is said, after what is known of it; without a company, what needs one is said", async () => {
    open(itemDetail({ company: false }));
    const page = await work();
    expect(page.getByText("Nothing in Orbit is at work on it.")).toBeInTheDocument();
    expect(page.getByText("What becomes of it here changes nothing at GitHub: it stays yours until it ends there.")).toBeInTheDocument();
    expect(page.getByText(/need a company\.$/, { exact: false })).toBeInTheDocument();
    expect(page.getByRole("link", { name: "Create a company" })).toHaveAttribute("href", "#/office");
    expect(page.queryByRole("group", { name: "What you can do with it" })).toBeNull();
    expect(screen.getByLabelText("About it").compareDocumentPosition(screen.getByRole("region", { name: "Work in Orbit" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("one that is over offers nothing more: what was made of it stays, and with nothing made there is nothing to say", async () => {
    const over = todayItem({ group: "done", done: { at: "2026-11-20T08:30:00.000Z", how: "closed", said: null } });
    open(itemDetail({ item: over, links: [linkOf()], named: [namedMission()] }));
    const page = await work();
    expect(page.getAllByRole("listitem").length).toBeGreaterThan(0);
    expect(page.queryByRole("button")).toBeNull();
    expect(page.queryByText("Missions that name it")).toBeNull();
  });
});

describe("what happened to it since", () => {
  const changes = [historyEntry(14, { type: "title", detail: { from: "Fix the login" } }), historyEntry(15, { type: "due", detail: { from: null, to: "2026-11-24" } })];
  const asks = (over: Partial<TodayLinkView> = {}) => linkOf({ asks: true, changes, version: 3, ...over });

  test("a change the work was not told of is put to its person, who says that it goes on, up to what they were shown", async () => {
    const { a, s } = open(itemDetail({ links: [asks()], upTo: 15, history: [historyEntry(15, { type: "due", detail: { from: null, to: "2026-11-24" } })] }));
    a.on("POST", `/api/today/links/${LINK_ONE}/confirm`, () => {
      s.d = { ...s.d, links: [linkOf({ version: 4 })] };
      return { linkId: LINK_ONE, version: 4 };
    });
    const page = await work();
    expect(page.getByText("It changed since")).toBeInTheDocument();
    expect(page.getByText("Renamed; was “Fix the login”")).toBeInTheDocument();
    expect(page.getAllByRole("link", { name: "Open the mission" })[0]).toHaveAttribute("href", `#/office/mission/${TODAY_MISSION}`);
    await userEvent.click(page.getByRole("button", { name: "It goes on as it is" }));
    await waitFor(() => expect(page.queryByText("It changed since")).toBeNull());
    const [confirmed] = sent(a);
    expect(confirmed).toMatchObject({ path: `/api/today/links/${LINK_ONE}/confirm`, body: { upTo: 15 } });
    expect(confirmed!.headers["if-match"]).toBe('"3"');
    // What had the keyboard is gone: it goes on from what is there.
    await waitFor(() => expect(screen.getByRole("link", { name: "Look into acme/app #12" })).toHaveFocus());
  });

  test("a change the work says nothing about is only said", async () => {
    open(itemDetail({ links: [linkOf({ changes: [historyEntry(14, { type: "assignee", detail: { from: "ann-codes", to: "bob" } })] })] }));
    const [card] = await made();
    expect(within(card!).getByText("Since then: Assigned to bob, was ann-codes")).toBeInTheDocument();
    expect(within(card!).queryByRole("button")).toBeNull();
  });

  test("of a conversation they say how far they read: when the last message they were shown was written", async () => {
    const written = [messageView("m1"), messageView("m2", { at: "2026-11-20T09:20:00.000Z", text: "And the new price, please." })];
    const { a } = open(itemDetail({ item: talkItem({ mission: { id: TODAY_MISSION, title: "Prepare my answer", state: "open", purpose: "delegation", asks: true } }), links: [asks({ changes: [historyEntry(16, { type: "message", detail: { by: "Lan Pham", wroteAt: "2026-11-20T09:20:00.000Z" } })] })] }));
    a.on("GET", `${at(ITEM_TALK)}/messages`, () => conversationView({ messages: written, upTo: "2026-11-20T09:20:00.000Z" })).on("POST", `/api/today/links/${LINK_ONE}/confirm`, () => ({ linkId: LINK_ONE, version: 4 }));
    const page = await work();
    expect(page.getByText("Somebody wrote since")).toBeInTheDocument();
    await screen.findByText("And the new price, please.");
    await userEvent.click(page.getByRole("button", { name: "It goes on as it is" }));
    await waitFor(() => expect(sent(a).map((c) => c.body)).toContainEqual({ upTo: "2026-11-20T09:20:00.000Z" }));
  });

  test("refused because it moved meanwhile, that is said and the page is read again", async () => {
    const { a } = open(itemDetail({ links: [asks()], upTo: 15 }));
    a.on("POST", `/api/today/links/${LINK_ONE}/confirm`, () => withStatus(412, { error: { code: "stale_version", message: "It changed meanwhile." } }));
    const page = await work();
    const before = reads(a);
    await userEvent.click(page.getByRole("button", { name: "It goes on as it is" }));
    expect(await page.findByText("This changed since the page read it: nothing was done.")).toBeInTheDocument();
    await waitFor(() => expect(reads(a)).toBeGreaterThan(before));
  });
});

describe("missions that are there already", () => {
  const summary = (id: string, title: string, over: Partial<MissionSummary> = {}): MissionSummary => ({ id, title, goal: "", state: "open", assignment: { id: `${id}-a`, employeeName: "Binh", state: "RUNNING" }, ...over }) as unknown as MissionSummary;
  const page = (missions: MissionSummary[], nextCursor: string | null = null): MissionList => ({ missions, nextCursor, version: 1, asOf: "2026-11-20T09:30:00.000Z" }) as MissionList;

  test("one that names it is said with who has it, and linked by one press", async () => {
    const other = namedMission();
    const { a, s, go } = open(itemDetail({ named: [other] }));
    a.on("POST", `${at(ITEM_ISSUE)}/link`, () => {
      s.d = { ...s.d, named: [], links: [linkOf({ id: LINK_TWO, purpose: "mission", mission: linkedMission({ id: other.id, title: other.title }) })] };
      return { linkId: LINK_TWO, version: 1 };
    });
    const section = await work();
    const row = within(section.getByRole("list", { name: "Missions that name it" })).getByRole("listitem");
    expect(row).toHaveTextContent("Tidy the sign-inBinh, Engineering · Working");
    await userEvent.click(within(row).getByRole("link", { name: "Tidy the sign-in" }));
    expect(go).toHaveBeenLastCalledWith("mission", other.id);
    await userEvent.click(within(row).getByRole("button", { name: "Link: Tidy the sign-in" }));
    expect(await within(await screen.findByRole("list", { name: "What was made of it" })).findByText("Linked")).toBeInTheDocument();
    expect(sent(a)).toMatchObject([{ path: `${at(ITEM_ISSUE)}/link`, body: { missionId: other.id } }]);
    expect(screen.queryByRole("list", { name: "Missions that name it" })).toBeNull();
  });

  test("any other is looked up, under way or finished; what is linked already and what came to nothing is not offered", async () => {
    const { a } = open(itemDetail({ links: [linkOf({ purpose: "mission" })] }));
    a.on("GET", "/api/missions", (_, url) =>
      url.searchParams.get("state") === "closed"
        ? page([summary("m-3", "The old login", { state: "completed" }), summary("m-4", "Given up", { state: "cancelled" })])
        : url.searchParams.get("cursor") === null
          ? page([summary(TODAY_MISSION, "Look into acme/app #12"), summary("m-1", "Tidy the sign-in")], "next")
          : page([summary("m-2", "Measure the sign-in")]),
    ).on("POST", `${at(ITEM_ISSUE)}/link`, () => ({ linkId: LINK_TWO, version: 1 }));
    await userEvent.click((await work()).getByRole("button", { name: "Link a mission" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Link a mission" }));
    expect(await dialog.findByRole("radio", { name: "Tidy the sign-in Binh · Working" })).toBeInTheDocument();
    expect(dialog.getAllByRole("radio")).toHaveLength(1);
    await userEvent.click(dialog.getByRole("button", { name: "Show more" }));
    expect(await dialog.findByRole("radio", { name: /^Measure the sign-in/ })).toBeInTheDocument();
    await userEvent.type(dialog.getByRole("searchbox", { name: "Search by title or name" }), "tidy");
    expect(dialog.getAllByRole("radio")).toHaveLength(1);
    await userEvent.click(dialog.getByRole("tab", { name: "Finished" }));
    expect(await dialog.findByText("No mission here matches.")).toBeInTheDocument();
    await userEvent.clear(dialog.getByRole("searchbox", { name: "Search by title or name" }));
    await userEvent.click(await dialog.findByRole("radio", { name: /^The old login/ }));
    expect(dialog.queryByRole("radio", { name: /Given up/ })).toBeNull();
    await userEvent.click(dialog.getByRole("button", { name: "Link" }));
    await waitFor(() => expect(sent(a)).toMatchObject([{ path: `${at(ITEM_ISSUE)}/link`, body: { missionId: "m-3" } }]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("a link that was a mistake is taken away; the mission is not touched", async () => {
    const { a, s } = open(itemDetail({ links: [linkOf({ purpose: "mission", version: 2 })] }));
    a.on("POST", `/api/today/links/${LINK_ONE}/end`, () => {
      s.d = { ...s.d, links: [] };
      return { linkId: LINK_ONE, version: 3 };
    });
    await userEvent.click((await work()).getByRole("button", { name: "Unlink: Look into acme/app #12" }));
    expect(await screen.findByText("Nothing in Orbit is at work on it.")).toBeInTheDocument();
    expect(sent(a)).toHaveLength(1);
    expect(sent(a)[0]!.headers["if-match"]).toBe('"2"');
  });
});

describe("a software requirement", () => {
  const revision = (over: Partial<FactoryRequirementView["current"]> = {}): FactoryRequirementView["current"] =>
    ({ id: "rev-1", requirementId: "req-1", revisionNo: 1, digest: "f".repeat(64), state: "draft", sourceKind: "direct", conversationId: null, proposalId: null, sourceMissionIds: [], sourceRecordIds: [], handoffHashes: [], fileHashes: [], objective: "Settle acme/app #12: keep the session over a redirect", functionalRequirements: [], nonFunctionalRequirements: [], acceptanceCriteria: [{ id: "AC-1", description: "The session survives" }], constraints: [], exclusions: [], risks: [], deliverables: [{ name: "delivery-report.md", required: true }], projectBindingId: null, ...over }) as FactoryRequirementView["current"];
  const requirement = (over: Partial<FactoryRequirementView> = {}): FactoryRequirementView => ({ id: "req-1", state: "draft", version: 1, revisionId: "rev-1", revisionNo: 1, digest: "f".repeat(64), current: revision(), createdAt: "2026-11-20T09:00:00.000Z", updatedAt: "2026-11-20T09:00:00.000Z", ...over }) as FactoryRequirementView;
  const drafted = (over: Partial<TodayLinkView> = {}) => linkOf({ id: LINK_TWO, purpose: "requirement", mission: null, requirement: { id: "req-1", state: "draft", revisionNo: 1, objective: "Settle acme/app #12: keep the session over a redirect" }, ...over });

  test("it is drafted as this thing's, by one command; kept as a draft it is there to go on with, and nobody works on it", async () => {
    const { a, s } = open(itemDetail());
    a.on("GET", `${at(ITEM_ISSUE)}/delegation`, () => delegationChoices({ factory: { ready: true, reads: true } })).on("POST", `${at(ITEM_ISSUE)}/requirement`, () => {
      s.d = { ...s.d, links: [drafted()] };
      return { linkId: LINK_TWO, requirement: requirement() };
    });
    await userEvent.click((await work()).getByRole("button", { name: "Draft a software requirement" }));
    const dialog = within(await screen.findByRole("dialog"));
    const objective = dialog.getByRole("textbox", { name: /^What should be done/ });
    // Named, because the Factory may read the place it is in.
    expect(objective).toHaveValue("Settle acme/app #12: ");
    await userEvent.type(objective, "keep the session over a redirect");
    await userEvent.type(dialog.getByRole("textbox", { name: /^What makes it good enough/ }), "The session survives");
    await userEvent.click(dialog.getByRole("button", { name: "Save as a draft" }));
    const [card] = await made();
    expect(card).toHaveTextContent("A draft, revision 1. Nobody works on it.");
    const [draft] = sent(a);
    expect(draft!.path).toBe(`${at(ITEM_ISSUE)}/requirement`);
    expect(draft!.body).toMatchObject({ sourceKind: "direct", objective: "Settle acme/app #12: keep the session over a redirect" });
    expect(draft!.headers["idempotency-key"]).toBeTruthy();
    // There is one now: what is offered is to go on with it.
    const page = await work();
    expect(page.queryByRole("button", { name: "Draft a software requirement" })).toBeNull();
    expect(page.getByRole("button", { name: "Go on with it" })).toBeInTheDocument();
  });

  test("the place is not named to a Factory that may not read it", async () => {
    const { a } = open(itemDetail());
    a.on("GET", `${at(ITEM_ISSUE)}/delegation`, () => delegationChoices({ factory: { ready: true, reads: false } }));
    await userEvent.click((await work()).getByRole("button", { name: "Draft a software requirement" }));
    expect(within(await screen.findByRole("dialog")).getByRole("textbox", { name: /^What should be done/ })).toHaveValue("");
  });

  test("gone on with, it opens where it stands: an accepted one at its transfer, and nothing is drafted again", async () => {
    const accepted = requirement({ state: "accepted", version: 2, current: revision({ state: "accepted" }) });
    const { a } = open(itemDetail({ links: [drafted({ requirement: { id: "req-1", state: "accepted", revisionNo: 1, objective: "Keep the session" } })] }));
    a.on("GET", "/api/factory/requirements/req-1", () => accepted);
    const page = await work();
    expect(page.getByText("Accepted, revision 1. The Software Factory was not given it yet.")).toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "Go on with it" }));
    expect(await screen.findByRole("heading", { name: "Give it to the Software Factory" })).toBeInTheDocument();
    expect(sent(a)).toEqual([]);
  });

  test("with an order it is the Factory's: its mission is told of, and it is neither gone on with nor unlinked", async () => {
    open(itemDetail({ links: [drafted({ orderId: "ord-1", mission: linkedMission({ holder: { name: "Factory Engineer", employeeId: null, department: "Software Factory" } }) })] }));
    const [card] = await made();
    expect(card).toHaveTextContent("Revision 1 is with the Software Factory.");
    expect(factOf(card!, "Who has it")).toHaveTextContent("Factory Engineer, Software Factory");
    expect(within(card!).queryByRole("button")).toBeNull();
  });
});

test("the CEO is asked about it in a conversation of its own", async () => {
  open(itemDetail());
  expect((await work()).getByRole("link", { name: "Ask the CEO" })).toHaveAttribute("href", `#/ceo?about=${encodeURIComponent(ITEM_ISSUE)}`);
});
