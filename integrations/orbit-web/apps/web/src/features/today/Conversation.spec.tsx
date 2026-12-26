// WHAT SOMEBODY WROTE TO THE PERSON (0.9.0, F9), on their list and on a page of its own: whom it is from, to which of their
// accounts, how much waits and how it begins; the conversation as it is in Teams now, with where it begins to wait; and the
// one thing said of it here, that they are done with it -- never with something they were not shown. When they come back,
// what waits is looked at again.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TodayChange, TodayEventType, TodayItemView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { pushApp } from "../../testing/events";
import { fakeApi, withStatus, type FakeApi } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { renderLive } from "../../testing/render";
import { conversationView, historyEntry, ITEM_TALK, itemDetail, messageView, reminderView, SOURCE_CHATS, syncRun, syncRuns, talkItem, todayBoard, todayItem, todayNotices } from "../../testing/todayFixtures";
import { TodayNoticesProvider } from "./Notices";
import { TodayItemPage } from "./TodayItemPage";
import { TodayPage } from "./TodayPage";

const AT = `/api/today/items/${encodeURIComponent(ITEM_TALK)}`;
const NOTHING_NEW = { looking: 0 };
const changed = () => pushApp("office.changed", { areas: ["today"], version: 2, missionId: null });
const talk = (over: Partial<NonNullable<TodayItemView["talk"]>> = {}): NonNullable<TodayItemView["talk"]> => ({ ...talkItem().talk!, ...over });
const posts = (a: FakeApi, path: string) => a.calls.filter((c) => c.method === "POST" && c.path === path).map((c) => c.body);
const text = (el: Element) => el.textContent!.replace(/\s+/g, " ");

beforeEach(() => rememberSession(authSession()));
afterEach(() => {
  vi.useRealTimers();
  rememberSession(null);
});

describe("a conversation on the list", () => {
  const server = (items: () => TodayItemView[]) =>
    fakeApi()
      .on("GET", "/api/today/sync-runs", () => syncRuns(syncRun()))
      .on("GET", "/api/today", () => todayBoard(items()))
      .on("POST", "/api/today/visit", () => NOTHING_NEW);
  const open = () => {
    const go = vi.fn();
    renderLive(<TodayPage params={null} go={go} keep={vi.fn()} />);
    return go;
  };
  const row = (name: string) => screen.getByRole("link", { name }).closest("li")!;

  test("says who wrote, how it begins, how much waits and since when; it is answered in Teams", async () => {
    server(() => [talkItem(), todayItem()]);
    open();
    expect(await screen.findByRole("heading", { name: "2 things need you" })).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "What makes it pressing" })).getByText("1 conversation waits")).toBeInTheDocument();
    const lan = row("Lan");
    expect(text(lan)).toContain("Message");
    expect(text(lan)).toContain("“Can you look at the quote before ten?”");
    expect(text(lan)).toContain("2 messages, the last 5 minutes ago");
    // They are what it is called: said once.
    expect(text(lan)).not.toContain("Lan waits for this");
    expect(within(lan).getByText("Chat")).toBeInTheDocument();
    const out = within(lan).getByRole("link", { name: "Open in Teams: Lan" });
    expect([out.getAttribute("href"), out.getAttribute("target"), out.getAttribute("rel")]).toEqual([talkItem().url, "_blank", "noopener noreferrer"]);
  });

  test("with several accounts it says which it was written to; that they are named is more than that somebody wrote", async () => {
    server(() => [talkItem({ title: "Release 4", author: "Binh", waiting: { name: "Binh", employeeId: null }, talk: talk({ type: "group", account: "ann@fabrikam.example", messages: 50, mention: true }) }), talkItem({ key: "item:16000000-0000-4000-8000-000000000009", title: "Kept", waiting: null, talk: talk({ messages: 0, lastAt: null, excerpt: null }) })]);
    open();
    await screen.findByRole("heading", { name: "2 things need you" });
    const group = row("Release 4");
    expect(within(group).getByText("Mentions you")).toBeInTheDocument();
    expect(within(group).getByText("Group chat · to ann@fabrikam.example")).toBeInTheDocument();
    expect(text(group)).toContain("Binh waits for this · 50 messages or more, the last 5 minutes ago");
    // One they keep on the list themselves, in which nothing waits any more.
    expect(text(row("Kept"))).toContain("nothing waits there now");
    // An address that leads anywhere else is no way out.
    expect(within(row("Kept")).getByRole("button", { name: "Done: Kept" })).toBeInTheDocument();
  });

  test("one that is over stands with what ended for a day, and says how; how long that is is said", async () => {
    server(() => [talkItem({ group: "done", waiting: null, talk: talk({ messages: 0, lastAt: null, excerpt: null }), done: { at: "2026-11-20T09:25:00.000Z", how: "answered", said: null } })]);
    open();
    await screen.findByRole("heading", { name: "Nothing needs you now" });
    const handled = screen.getByRole("region", { name: "Handled" });
    expect(within(handled).getByText("What ended in the last 7 days; of conversations, the last 24 hours.")).toBeInTheDocument();
    expect(text(row("Lan"))).toContain("you answered, 5 minutes ago");
    expect(within(handled).queryByRole("button", { name: /^Done/ })).toBeNull();
  });

  test("done with it, up to what the list showed, it leaves; if more was written since, that is said and shown instead", async () => {
    let items = [talkItem(), todayItem()];
    const a = server(() => items).on("POST", `${AT}/handled`, (body) => {
      const { upTo } = body as { upTo: string };
      if (upTo === "2026-11-20T09:25:00.000Z") {
        items = [talkItem({ talk: talk({ messages: 3, lastAt: "2026-11-20T09:29:00.000Z", excerpt: "Never mind, before nine" }) }), todayItem()];
        return withStatus(409, { error: { code: "more_was_written", message: "Something more was written there since you read it: look at it first.", details: { lastAt: "2026-11-20T09:29:00.000Z" } } });
      }
      items = [todayItem()];
      return { key: ITEM_TALK, upTo };
    });
    open();
    await screen.findByRole("heading", { name: "2 things need you" });
    await userEvent.click(within(row("Lan")).getByRole("button", { name: "Done: Lan" }));
    await waitFor(() => expect(text(row("Lan"))).toContain("“Never mind, before nine”"));
    expect(text(row("Lan"))).toContain("Something more was written there since you read it: look at it first.");
    await userEvent.click(within(row("Lan")).getByRole("button", { name: "Done: Lan" }));
    expect(await screen.findByRole("heading", { name: "1 thing needs you" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Lan" })).toBeNull();
    expect(posts(a, `${AT}/handled`)).toEqual([{ upTo: "2026-11-20T09:25:00.000Z" }, { upTo: "2026-11-20T09:29:00.000Z" }]);
  });

  test("coming back to the page has what waits looked at again, once in a minute however often they come; with none of it, nothing is asked", async () => {
    const VISIT = "/api/today/visit";
    const a = server(() => [talkItem()]);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    open();
    await vi.waitFor(() => expect(posts(a, VISIT)).toHaveLength(1));
    const come = () => act(() => void window.dispatchEvent(new Event("focus")));
    come();
    come();
    await act(() => vi.advanceTimersByTimeAsync(59_000));
    expect(posts(a, VISIT)).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(1_500));
    expect(posts(a, VISIT)).toHaveLength(2);
    await act(() => vi.advanceTimersByTimeAsync(600_000));
    expect(posts(a, VISIT)).toHaveLength(2);
    // Away from it, nobody looks.
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    come();
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(posts(a, VISIT)).toHaveLength(2);
    hidden.mockReturnValue(false);
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(posts(a, VISIT)).toHaveLength(3);
    hidden.mockRestore();
  });

  test("a list without a conversation asks for no look", async () => {
    const a = server(() => [todayItem()]);
    open();
    await screen.findByRole("heading", { name: "1 thing needs you" });
    expect(posts(a, "/api/today/visit")).toEqual([]);
  });
});

describe("a conversation on a page of its own", () => {
  const detail = (item: TodayItemView, over = {}) => itemDetail({ item, foundIn: [{ sourceId: SOURCE_CHATS, title: "Chats · ann@contoso.example" }], history: [historyEntry(21, { type: "message", detail: { by: "Lan", wroteAt: "2026-11-20T09:25:00.000Z", mention: false, thereAt: null } }), historyEntry(20, { detail: { reason: "messaged", at: "2026-11-20T09:10:00.000Z", basis: "provider", by: "Lan", wroteAt: "2026-11-20T09:10:00.000Z", mention: false, thereAt: null } })], upTo: 21, rounds: [{ number: 1, reason: "messaged", since: item.since, requestedBy: "Lan", endedAt: null, ended: null }], ...over });
  const open = () => renderLive(<TodayItemPage itemKey={ITEM_TALK} go={vi.fn()} />);
  const written = () => screen.getByRole("region", { name: "What was written" });
  const known = (name: string) => within(screen.getByLabelText("About it")).queryByText(name)?.closest("dt")?.nextElementSibling ?? null;

  test("shows what was written there, the oldest first, and where it begins to wait; what only Teams has is said", async () => {
    const a = fakeApi()
      .on("GET", AT, () => detail(talkItem()))
      .on("GET", `${AT}/messages`, () =>
        conversationView({
          more: true,
          messages: [
            messageView("1", { by: "Ann Nguyen", mine: true, waits: false, text: "Send it when it is ready." }),
            messageView("2", { waits: false, text: null }),
            messageView("3", { text: "The quote is\n  in the folder.", attachments: 2, cut: true }),
            messageView("4", { by: null, mention: true, text: "", attachments: 1 }),
          ],
        }),
      )
      .on("POST", "/api/today/visit", () => NOTHING_NEW);
    open();
    expect(await screen.findByRole("heading", { name: "Lan", level: 2 })).toBeInTheDocument();
    await waitFor(() => expect(within(written()).getAllByRole("listitem")).toHaveLength(4));
    const [mine, deleted, first, last] = within(written()).getAllByRole("listitem") as [HTMLElement, HTMLElement, HTMLElement, HTMLElement];
    expect(within(written()).getByText("What was written before is in Teams.")).toBeInTheDocument();
    expect(text(mine)).toMatch(/^You.*Send it when it is ready\.$/);
    expect(text(deleted)).toContain("This message was deleted.");
    expect(within(written()).getAllByText("Waiting for you from here on")).toHaveLength(1);
    expect(text(first)).toMatch(/^Waiting for you from here on.*The rest of it is in Teams\. 2 attachments, in Teams$/);
    expect(within(first).getByText(/The quote is/).textContent).toBe("The quote is\n  in the folder.");
    expect(text(last)).toMatch(/^Somebody.*names you1 attachment, in Teams$/);
    // What a conversation has: no state, no assignee, no due date.
    expect([known("State"), known("Assigned to"), known("Due"), known("Written to")]).toEqual([null, null, null, null]);
    expect(known("Kind")).toHaveTextContent("Chat");
    expect(known("Where")).toHaveTextContent("Chats · ann@contoso.example");
    expect(known("Last from")).toHaveTextContent("Lan");
    expect(known("Why it is here")).toHaveTextContent("somebody wrote to you");
    expect(known("Since")).toHaveTextContent(/^2 messages, the last 5 minutes ago \(/);
    expect(within(screen.getByRole("region", { name: "What happened" })).getAllByRole("listitem").map((li) => text(li))).toEqual([expect.stringMatching(/^Lan wrote to you/), expect.stringMatching(/^Found: Lan wrote to you/)]);
    // They came to look: whether it still waits is asked for too.
    await waitFor(() => expect(posts(a, "/api/today/visit")).toHaveLength(1));
  });

  test("what comes while it is open is read; done is said up to the last of what was shown, and then it says how it ended", async () => {
    const s = { item: talkItem(), view: conversationView() };
    const a = fakeApi()
      .on("GET", AT, () => detail(s.item))
      .on("GET", `${AT}/messages`, () => s.view)
      .on("POST", "/api/today/visit", () => NOTHING_NEW)
      .on("POST", `${AT}/handled`, (body) => {
        s.item = talkItem({ group: "done", waiting: null, author: null, talk: talk({ messages: 0, lastAt: null, excerpt: null }), done: { at: "2026-11-20T09:30:00.000Z", how: "handled", said: null } });
        return { key: ITEM_TALK, ...(body as { upTo: string }) };
      });
    open();
    await waitFor(() => expect(within(written()).getAllByRole("listitem")).toHaveLength(3));
    // Nothing of it changed: the conversation is not asked for again with every change of the office.
    changed();
    await waitFor(() => expect(a.calls.filter((c) => c.path === AT).length).toBe(2));
    expect(a.calls.filter((c) => c.path === `${AT}/messages`)).toHaveLength(1);
    s.item = talkItem({ talk: talk({ messages: 3, lastAt: "2026-11-20T09:29:00.000Z" }) });
    s.view = conversationView({ messages: [...s.view.messages, messageView("4", { at: "2026-11-20T09:29:00.000Z", text: "Or call me" })], upTo: "2026-11-20T09:29:00.000Z" });
    changed();
    expect(await within(written()).findByText("Or call me")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Done: Lan" }));
    await waitFor(() => expect(known("How it ended")).toHaveTextContent(/^you said you are done with it, just now/));
    expect(posts(a, `${AT}/handled`)).toEqual([{ upTo: "2026-11-20T09:29:00.000Z" }]);
    expect(screen.queryByRole("button", { name: "Done: Lan" })).toBeNull();
  });

  test("one that names them says so as the reason, whatever it began with", async () => {
    fakeApi()
      .on("GET", AT, () => detail(talkItem({ talk: talk({ type: "group", account: "ann@fabrikam.example", mention: true }) })))
      .on("GET", `${AT}/messages`, () => conversationView())
      .on("POST", "/api/today/visit", () => NOTHING_NEW);
    open();
    await screen.findByRole("heading", { name: "Lan", level: 2 });
    expect(known("Why it is here")).toHaveTextContent("you are named there");
    expect(known("Written to")).toHaveTextContent("ann@fabrikam.example");
    expect(screen.getByText("Mentions you")).toBeInTheDocument();
  });

  test("that it cannot be read now is said there; the rest of the page stands, and it is tried again", async () => {
    let works = false;
    fakeApi()
      .on("GET", AT, () => detail(talkItem()))
      .on("GET", `${AT}/messages`, () => (works ? conversationView() : withStatus(503, { error: { code: "provider_unavailable", message: "Microsoft Teams gave no answer." } })))
      .on("POST", "/api/today/visit", () => NOTHING_NEW);
    open();
    expect(await screen.findByText("Microsoft Teams gave no answer.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open in Teams: Lan" })).toBeInTheDocument();
    works = true;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(within(written()).getAllByRole("listitem")).toHaveLength(3));
  });

  test("something at another provider is no conversation: nothing is read of one, and there is no Done", async () => {
    const item = todayItem();
    const a = fakeApi().on("GET", `/api/today/items/${encodeURIComponent(item.key)}`, () => itemDetail({ item }));
    renderLive(<TodayItemPage itemKey={item.key} go={vi.fn()} />);
    await screen.findByRole("heading", { name: "#12 Fix the login" });
    expect(screen.queryByRole("region", { name: "What was written" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Done/ })).toBeNull();
    expect(a.calls.filter((c) => c.path.endsWith("/messages") || c.path.endsWith("/visit"))).toEqual([]);
  });
});

test("that somebody wrote is told as it comes: who, and never what", async () => {
  const at = "2026-11-20T09:25:00.000Z";
  const wrote = (n: number, title: string, type: TodayEventType, detail: TodayChange["detail"]) =>
    reminderView({ id: `50000000-0000-4000-8000-0000000000e${n}`, kind: "message", key: `${ITEM_TALK.slice(0, -1)}${n}`, origin: "microsoft_teams", label: null, title, place: null, at, change: { at, seq: 20 + n, round: 1, type, detail: { by: "Lan", wroteAt: at, mention: false, thereAt: null, ...detail } } });
  // What a conversation began with, and what was written in one that waits already, are told alike.
  const told = wrote(1, "Lan", "found", { reason: "messaged", at, basis: "provider" });
  const named = wrote(2, "Release 4", "message", { mention: true });
  let notices = todayNotices();
  fakeApi().on("GET", "/api/today/reminders", () => notices);
  renderLive(
    <TodayNoticesProvider>
      <span>page</span>
    </TodayNoticesProvider>,
  );
  await waitFor(() => expect(screen.getByText("page")).toBeInTheDocument());
  notices = todayNotices({ reminders: [told] });
  await act(async () => changed());
  expect(await screen.findByText("Message: Lan")).toBeInTheDocument();
  expect(screen.getByText("Lan wrote to you")).toBeInTheDocument();
  notices = todayNotices({ reminders: [named, told] });
  await act(async () => changed());
  expect(await screen.findByText("Message: Release 4")).toBeInTheDocument();
  expect(screen.getByText("Lan mentioned you")).toBeInTheDocument();
});
