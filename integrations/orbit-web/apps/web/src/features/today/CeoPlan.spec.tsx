// A plan of the day on its own page: whose words are whose, what the person changes before they take it, what cannot be taken
// and why, and one of its things handed to the department the CEO names -- as anything is handed over.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ApplyCeoPlan, CeoPlanView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { pushApp } from "../../testing/events";
import { fakeApi, withStatus, type FakeApi } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { renderLive } from "../../testing/render";
import { agendaEntry, CEO_PLAN, ceoPlanLine, ceoPlanView, ceoReviewLine, conversationView, delegationChoices, ENGINEERING, FINANCE, ITEM_ISSUE, ITEM_REVIEW, ITEM_TALK, orbitItem, planOf, reviewItem, SOURCE_DOCS, talkItem, TODAY_DAY, TODAY_MISSION, TODAY_NOW, todayItem } from "../../testing/todayFixtures";
import { CeoPlanPage } from "./CeoPlan";
import { TodayNoticesProvider } from "./Notices";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const PLAN = `/api/executive/day/plans/${CEO_PLAN}`;
const RECORD = "1c000000-0000-4000-8000-000000000001";
const FIN = { id: FINANCE, name: "Finance" };
const utc = (over: Partial<CeoPlanView> = {}): CeoPlanView => ceoPlanView({ timezone: "UTC", ...over });
const slot = (from: string, until: string) => ({ day: TODAY_DAY, from, until });

function open(first: Partial<CeoPlanView> = {}) {
  const s = { p: utc(first) };
  const a = fakeApi().on("GET", PLAN, () => s.p);
  const go = vi.fn();
  renderLive(
    <TodayNoticesProvider>
      <CeoPlanPage id={CEO_PLAN} go={go} />
    </TodayNoticesProvider>,
  );
  const again = (over: Partial<CeoPlanView>) => {
    s.p = utc(over);
    pushApp("office.changed", { areas: ["today"], version: 2, missionId: null });
  };
  return { s, a, go, again };
}
const lines = async () => within(await screen.findByRole("region", { name: /^In this order/ })).getAllByRole("listitem");
const sent = (a: FakeApi) => a.calls.filter((c) => c.method === "POST" && c.path === `${PLAN}/apply`).map((c) => ({ ...(c.body as ApplyCeoPlan), version: c.headers["if-match"] }));
const from = (line: HTMLElement) => within(line).getByLabelText("From", { selector: "input" });
const until = (line: HTMLElement) => within(line).getByLabelText("Until", { selector: "input" });
const set = async (field: HTMLElement, value: string) => {
  await userEvent.clear(field);
  await userEvent.type(field, value);
};
const takes = (line: HTMLElement) => within(line).queryByRole("checkbox");
const text = (el: Element) => el.textContent!.replace(/\s+/g, " ").trim();

describe("whose words, whose facts", () => {
  test("the CEO's reason is said as the CEO's, beside what the thing is; what it stands on is a link to each", async () => {
    const evidence = [
      { kind: "work" as const, id: ITEM_REVIEW, title: "Rework the cache" },
      { kind: "record" as const, id: RECORD, title: "Why the login fails" },
      { kind: "mission" as const, id: TODAY_MISSION, title: "Market plan" },
      { kind: "work" as const, id: ITEM_TALK, title: null },
    ];
    const { go } = open({ lines: [ceoPlanLine({ item: todayItem({ tier: "overdue", due: { day: "2026-11-19", at: null, from: "Milestone v2" } }), department: { id: ENGINEERING, name: "Engineering" }, evidence })] });
    expect(await screen.findByRole("heading", { level: 2, name: "An's plan for Friday, November 20" })).toBeInTheDocument();
    expect(screen.getByText("The login first: it holds everybody up.")).toBeInTheDocument();
    expect(screen.getByText(/^This is advice\. Taking it sets times aside in your own day, and nothing else/)).toBeInTheDocument();
    const [one] = await lines();
    expect(within(one!).getByText("An: Nobody can sign in until it is fixed.")).toBeInTheDocument();
    expect(within(one!).getByText("About 30 minutes. Engineering could take it on.")).toBeInTheDocument();
    expect(within(one!).getByText("Overdue")).toBeInTheDocument();
    expect(text(one!)).toContain("Stands on: Rework the cache, Why the login fails, Market plan, something Orbit may not show now");
    expect(within(one!).getByRole("link", { name: "Why the login fails" })).toHaveAttribute("href", `#/ceo/desk/records/${RECORD}`);
    await userEvent.click(within(one!).getByRole("link", { name: "Rework the cache" }));
    expect(go).toHaveBeenLastCalledWith("today", ITEM_REVIEW);
    await userEvent.click(within(one!).getByRole("link", { name: "Market plan" }));
    expect(go).toHaveBeenLastCalledWith("mission", TODAY_MISSION);
    await userEvent.click(within(one!).getByRole("link", { name: "#12 Fix the login" }));
    expect(go).toHaveBeenLastCalledWith("today", ITEM_ISSUE);
  });

  test("what the CEO was not given, could not know and what Orbit left out of its answer are said", async () => {
    open({
      given: 30,
      waited: 45,
      withheld: ["microsoft_teams"],
      unclear: ["Whether the release is still today."],
      notes: ["An named a department this company does not have: it was left out."],
      sources: { watched: 2, updated: 1, paused: 0, hidden: 0, behind: [{ sourceId: SOURCE_DOCS, provider: "github", title: "acme/docs", standing: "failing", trouble: null, lastSuccessAt: "2026-11-20T06:30:00.000Z" }] },
      complete: false,
    });
    expect(await screen.findByText(/^1 of 2 sources were up to date\./)).toHaveTextContent("acme/docs: could not be read. Last read 6:30");
    expect(within(screen.getByRole("region", { name: "What An does not know" })).getByText("Whether the release is still today.")).toBeInTheDocument();
    const had = within(screen.getByRole("region", { name: "What An was given" }));
    expect(had.getByText("The first 30 of the 45 things that waited for you as far as Orbit knew, the most pressing first.")).toBeInTheDocument();
    expect(had.getByText(/^Kept back, as you chose: Microsoft Teams\./)).toBeInTheDocument();
    expect(had.getByRole("link", { name: "Open Your CEO" })).toHaveAttribute("href", "#/?settings=ceo");
    expect(had.getByText("An named a department this company does not have: it was left out.")).toBeInTheDocument();
  });

  test.each([
    [{ given: 1, waited: 1, complete: true }, "The 1 thing that waited for you."],
    [{ given: 1, waited: 1, complete: false }, "The 1 thing that waited for you as far as Orbit knew."],
    [{ given: 2, waited: 2, complete: true }, "All 2 things that waited for you."],
    [{ given: 2, waited: 2, complete: false }, "The 2 things that waited for you as far as Orbit knew."],
    [{ given: 30, waited: 45, complete: true }, "The first 30 of the 45 things that waited for you, the most pressing first."],
  ])("that this was all of it, is said only where everything watched was read: %o", async (over, said) => {
    open(over);
    expect(within(await screen.findByRole("region", { name: "What An was given" })).getByText(said)).toBeInTheDocument();
  });

  test("asked for in CEO Chat it leads back there; whose words went with their work shows Orbit's part alone", async () => {
    open({ conversationId: "c1000000-0000-4000-8000-000000000001", summary: null, lines: [ceoPlanLine({ why: null }), ceoReviewLine({ item: null, why: null, standing: "hidden", slot: null })] });
    expect(await screen.findByRole("link", { name: "Asked for in CEO Chat" })).toHaveAttribute("href", "#/ceo/c1000000-0000-4000-8000-000000000001");
    expect(screen.getByText("What An wrote is not shown: something it was written from may not be shown now.")).toBeInTheDocument();
    const [one, two] = await lines();
    expect(within(one!).queryByText(/^An:/)).toBeNull();
    expect(text(two!)).toContain("Something Orbit may not show now");
    expect(within(two!).getByText("Not shown now")).toBeInTheDocument();
    expect(takes(two!)).toBeNull();
  });
});

describe("what they change before they take it", () => {
  test("a thing left out and a time moved: only what they take is sent, as they left it, against the plan they read", async () => {
    const { a, s } = open({ lines: [ceoPlanLine({ item: todayItem({ plan: planOf({ version: 7 }) }) }), ceoReviewLine()] });
    a.on("POST", `${PLAN}/apply`, () => (s.p = utc({ open: false, settled: { how: "applied", at: TODAY_NOW }, version: 2 })));
    const [one, two] = await lines();
    expect(screen.getByRole("button", { name: "Set 2 times aside" })).toBeEnabled();
    await userEvent.click(takes(two!)!);
    expect(within(two!).queryByLabelText("From")).toBeNull();
    // Another start keeps how long it is.
    await set(from(one!), "13:15");
    expect(until(one!)).toHaveValue("13:45");
    await set(until(one!), "14:30");
    await userEvent.click(screen.getByRole("button", { name: "Set 1 time aside" }));
    expect(await screen.findByText(/^You took this plan: 9:30\sAM\.$/)).toBeInTheDocument();
    expect(sent(a)).toEqual([{ lines: [{ key: ITEM_ISSUE, version: 7, slot: slot("13:15", "14:30") }], version: '"1"' }]);
    expect(screen.getAllByText("1 time is set aside today.").length).toBeGreaterThan(0);
  });

  test("a time that runs into another of theirs is said, and is theirs to keep; read again, what they typed stays", async () => {
    const standUp = agendaEntry(todayItem({ key: "item:16000000-0000-4000-8000-000000000031", label: null, title: "Stand-up" }), "2026-11-20T10:15:00.000Z", "2026-11-20T10:45:00.000Z");
    const { again } = open({ busy: [standUp] });
    let [one, two] = await lines();
    expect(within(one!).getByText("Runs into “Stand-up”")).toBeInTheDocument();
    expect(within(two!).getByText("Runs into “Stand-up”")).toBeInTheDocument();
    await set(from(one!), "10:40");
    expect(within(one!).getByText("Runs into “Rework the cache”, “Stand-up”")).toBeInTheDocument();
    // What the person did is kept while the day around it is read again.
    again({ busy: [], version: 2 });
    await waitFor(() => expect(screen.queryByText(/Stand-up/)).toBeNull());
    [one, two] = await lines();
    expect(from(one!)).toHaveValue("10:40");
    expect(within(two!).getByText("Runs into “Fix the login”")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Set 2 times aside" })).toBeEnabled();
  });

  test("a time that is none stops there, and says so where it is", async () => {
    const { a } = open();
    const [, two] = await lines();
    await set(until(two!), "10:30");
    await userEvent.click(screen.getByRole("button", { name: "Set 2 times aside" }));
    expect(within(two!).getByRole("alert")).toHaveTextContent("Choose an end 5 minutes to 12 hours after the start, on the same day.");
    expect(from(two!)).toHaveFocus();
    expect(sent(a)).toEqual([]);
    await set(until(two!), "10:45");
    expect(within(two!).queryByRole("alert")).toBeNull();
  });

  test("one there is no time left for is theirs to make a time for", async () => {
    const { a, s } = open({ lines: [ceoPlanLine({ standing: "no_room", slot: null })] });
    a.on("POST", `${PLAN}/apply`, () => (s.p = utc({ open: false, settled: { how: "applied", at: TODAY_NOW }, version: 2 })));
    const [one] = await lines();
    expect(within(one!).getByText("No time left for it today")).toBeInTheDocument();
    expect(takes(one!)).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Nothing is chosen" })).toBeDisabled();
    await userEvent.click(within(one!).getByRole("checkbox", { name: "Set a time aside for “Fix the login”" }));
    await set(from(one!), "18:00");
    await set(until(one!), "18:30");
    await userEvent.click(screen.getByRole("button", { name: "Set 1 time aside" }));
    await waitFor(() => expect(sent(a)).toEqual([{ lines: [{ key: ITEM_ISSUE, version: 0, slot: slot("18:00", "18:30") }], version: '"1"' }]));
  });

  test("what they set aside already stands, and what is over is not taken", async () => {
    const theirs = planOf({ slot: { start: "2026-11-20T14:00:00.000Z", end: "2026-11-20T14:30:00.000Z" }, version: 2 });
    open({ lines: [ceoPlanLine({ item: todayItem({ plan: theirs }), standing: "planned", slot: slot("14:00", "14:30") }), ceoReviewLine({ standing: "over", slot: null, item: reviewItem({ group: "done", done: { at: TODAY_NOW, how: "reviewed", said: null } }) }), ceoPlanLine({ key: ITEM_TALK, item: null, why: null, standing: "over", slot: null })] });
    const [one, two, three] = await lines();
    expect(within(one!).getByText("You set aside 2:00 PM–2:30 PM")).toBeInTheDocument();
    expect(within(two!).getByText("Over by now")).toBeInTheDocument();
    expect(within(three!).getByText("Something that is over by now")).toBeInTheDocument();
    for (const l of [one, two, three]) expect(takes(l!)).toBeNull();
    expect(screen.getByRole("button", { name: "Nothing is chosen" })).toBeDisabled();
  });

  test("changed meanwhile, nothing is done; the latest is read, and what they typed is still there", async () => {
    const { a, s } = open();
    a.on("POST", `${PLAN}/apply`, () => withStatus(412, { error: { code: "stale_version", message: "This changed since you read it." } }));
    const [one] = await lines();
    await set(from(one!), "15:00");
    await userEvent.click(screen.getByRole("button", { name: "Set 2 times aside" }));
    expect(await screen.findByText("This changed since the page read it: nothing was done.")).toBeInTheDocument();
    s.p = utc({ version: 5 });
    await userEvent.click(screen.getByRole("button", { name: "Load the latest" }));
    a.on("POST", `${PLAN}/apply`, () => (s.p = utc({ open: false, settled: { how: "applied", at: TODAY_NOW }, version: 6 })));
    await waitFor(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Set 2 times aside" }));
      expect(sent(a).at(-1)?.version).toBe('"5"');
    });
    expect(sent(a).at(-1)?.lines[0]?.slot).toEqual(slot("15:00", "15:30"));
  });
});

describe("handing one of them over", () => {
  test("the dialog of giving work away opens with the department the CEO named; closed, the keyboard is where it was", async () => {
    const { a } = open({ lines: [ceoPlanLine({ department: FIN })] });
    a.on("GET", `/api/today/items/${encodeURIComponent(ITEM_ISSUE)}/delegation`, () => delegationChoices());
    const [one] = await lines();
    const give = within(one!).getByRole("button", { name: "Give it to Finance: “Fix the login”" });
    await userEvent.click(give);
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByRole("radio", { name: "Finance" })).toBeChecked();
    // Nothing is given by looking.
    expect(a.calls.filter((c) => c.method === "POST")).toEqual([]);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(give).toHaveFocus());
  });

  test("a conversation comes with its messages; a department that cannot take the work is not chosen for it", async () => {
    const { a } = open({ lines: [ceoPlanLine({ key: ITEM_TALK, item: talkItem(), department: FIN })] });
    const choices = delegationChoices({ key: ITEM_TALK, place: null, registered: false });
    choices.departments[1]!.closed = { code: "no_manager", message: "Finance has no manager." };
    a.on("GET", `/api/today/items/${encodeURIComponent(ITEM_TALK)}/delegation`, () => choices).on("GET", `/api/today/items/${encodeURIComponent(ITEM_TALK)}/messages`, () => conversationView());
    const [one] = await lines();
    await userEvent.click(within(one!).getByRole("button", { name: "Give it to Finance: “Lan”" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByRole("radio", { name: "Engineering" })).toBeChecked();
    expect(dialog.getByRole("radio", { name: "Finance" })).toBeDisabled();
    expect(dialog.getByRole("checkbox", { name: /Can you look at the quote before ten\?$/ })).not.toBeChecked();
  });

  test("what is Orbit's own is decided where it is; what has a mission says whose, and what is over is not given", async () => {
    const mission = { id: TODAY_MISSION, title: "Look into it", state: "open" as const, purpose: "delegation" as const, asks: false };
    open({ lines: [ceoPlanLine({ item: orbitItem(), department: FIN }), ceoReviewLine({ item: reviewItem({ mission }), department: FIN }), ceoPlanLine({ key: ITEM_TALK, item: todayItem({ key: ITEM_TALK, group: "done", done: { at: TODAY_NOW, how: "closed", said: null } }), standing: "over", slot: null, department: FIN })] });
    const [one, two, three] = await lines();
    for (const l of [one, two, three]) expect(within(l!).queryByRole("button", { name: /^Give it/ })).toBeNull();
    expect(within(two!).getByRole("link", { name: "Mission: Look into it (open)" })).toBeInTheDocument();
  });
});

describe("a plan that is not theirs to take", () => {
  test("put away, or its day over, it is there to be read", async () => {
    const { a, s, again } = open();
    a.on("POST", `${PLAN}/dismiss`, () => (s.p = utc({ open: false, settled: { how: "dismissed", at: TODAY_NOW }, version: 2 })));
    await lines();
    await userEvent.click(screen.getByRole("button", { name: "Put it away" }));
    expect(await screen.findByText(/^You put this plan away: 9:30\sAM\.$/)).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /aside|Put it away/ })).toBeNull();
    await waitFor(() => expect(screen.getByRole("heading", { level: 2, name: /^An's plan/ })).toHaveFocus());
    again({ open: false, lines: [ceoPlanLine({ slot: null })] });
    expect(await screen.findByText("The day it was for is over.")).toBeInTheDocument();
    expect(within((await lines())[0]!).getByText("No time set aside")).toBeInTheDocument();
  });

  test("one that is not kept any more says how long they are; one the policy keeps back says so", async () => {
    const go = vi.fn();
    const a = fakeApi();
    const { unmount } = renderLive(<CeoPlanPage id={CEO_PLAN} go={go} />);
    expect(await screen.findByText("This plan is not kept any more")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Back to Today" }));
    expect(go).toHaveBeenLastCalledWith("today");
    unmount();
    a.on("GET", PLAN, () => withStatus(403, { error: { code: "policy_denied", message: "The policy denies today.read." } }));
    renderLive(<CeoPlanPage id={CEO_PLAN} go={go} />);
    expect(await screen.findByText("Orbit may not show this")).toBeInTheDocument();
  });
});
