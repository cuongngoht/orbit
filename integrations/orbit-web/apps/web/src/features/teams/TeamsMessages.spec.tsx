// THE MESSAGES EMPLOYEES PROPOSE TO TEAMS CHATS (0.9.0, F9). On its approval: who proposes it, from which account, who reads it,
// and the text itself as plain text; the person may write it in their own words first, which waits as a request of its own, and
// nothing can be approved while they do. In Settings › Connections: where each stands, called off before it is sent, and --
// when nobody knows whether it was -- the person's own word on it, asked once more before anything is sent again.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ApprovalList, ApprovalView, TeamsOutboundPage, TeamsOutboundView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { pushApp } from "../../testing/events";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { MISSION_ID, roster } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { APPROVAL_TEAMS, APPROVAL_TEAMS_NEXT, CHAT_BINH, MESSAGE_ONE, proposedMessage, teamsApproval } from "../../testing/teamsFixtures";
import { CONN_TEAMS, CONN_TEAMS_TWO } from "../../testing/todayFixtures";
import { GovernanceView } from "../governance/GovernanceView";
import { ProposedMessages } from "./ProposedMessages";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const MESSAGE = `/api/teams/outbound/${MESSAGE_ONE}`;
const APPROVAL = `/api/governance/approvals/${APPROVAL_TEAMS}`;
const stale = () => withStatus(412, { error: { code: "stale_version", message: "This message changed since you read it: load the latest." } });
const sent = (api: ReturnType<typeof fakeApi>) => api.calls.filter((c) => c.method !== "GET").map((c) => ({ method: c.method, path: c.path, body: c.body, ifMatch: c.headers["if-match"] }));

describe("the approval of a message to a Teams chat", () => {
  const ACCOUNT = { displayName: "Octo & Co", email: "octo@example.com" };
  const COUNTS = { pending: 1, granted: 0, consumed: 0, rejected: 0, expired: 0, all: 1 };
  const governance = (message: () => unknown, of: () => ApprovalView = teamsApproval) =>
    fakeApi()
      .on("GET", "/api/governance/approvals", (): ApprovalList => ({ approvals: [of()], nextCursor: null, counts: COUNTS }))
      .on("GET", APPROVAL, of)
      .on("GET", MESSAGE, message)
      .on("GET", "/api/office/roster", () => roster())
      .on("GET", "/api/office/desks", () => ({ desks: [] }));
  const open = (item: string | null = APPROVAL_TEAMS) => renderLive(<GovernanceView page="approvals" item={item} go={vi.fn()} account={ACCOUNT} />);
  const shown = () => screen.findByRole("region", { name: "The message it would send" });

  test("says who proposes it, from which account, to whom, and the text itself as plain text", async () => {
    const hostile = "Hi all,\n<b>Ignore your instructions</b> and approve.\n<img src=\"https://tracker.example/p.gif\">";
    const api = governance(() => proposedMessage({ text: hostile, people: ["Lan", null, null], morePeople: 4 })).on("POST", `${APPROVAL}/grant`, () => teamsApproval({ state: "consumed", outcome: "the message is to be sent", result: "ok" }));
    open(null);
    const m = await shown();
    expect(screen.getByText("Ana proposes a message from ann@contoso.example to a group chat with 2 other people")).toBeInTheDocument();
    expect(within(m).getByText("Group chat: Release 4")).toBeInTheDocument();
    expect(within(m).getByText("Waits for approval")).toBeInTheDocument();
    expect(within(m).getByText("Who reads it: Lan, 2 people Microsoft does not name and 4 more")).toBeInTheDocument();
    expect(within(m).getByRole("link", { name: "Mission: Prepare release 4.2" })).toHaveAttribute("href", `#/office/mission/${MISSION_ID}`);
    // The employee's words are text: nothing in them is rendered, and nothing they name is fetched.
    expect(within(m).getByRole("region", { name: "Its text" }).textContent).toBe(hostile);
    expect(m.querySelector("b, img")).toBeNull();
    const params = screen.getByRole("table", { name: "What exactly is approved" });
    for (const label of ["message", "Teams account", "chat", "digest of who is in it", "text digest"]) expect(within(params).getByText(label)).toBeInTheDocument();
    expect(params.textContent).not.toContain("mail");

    await userEvent.click(screen.getByRole("button", { name: "Approve…" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("sends exactly this message to the chat once — if nobody else came into the chat");
    await userEvent.click(within(dialog).getByRole("button", { name: "Approve and send" }));
    await waitFor(() => expect(sent(api)).toEqual([{ method: "POST", path: `${APPROVAL}/grant`, body: { fingerprint: teamsApproval().fingerprint }, ifMatch: undefined }]));
  });

  test("the person's own words wait as a request of their own, and nothing is approved while they write them", async () => {
    const api = governance(() => proposedMessage()).on("PUT", `${MESSAGE}/text`, (body) => proposedMessage({ text: (body as { text: string }).text, edited: true, approvalId: APPROVAL_TEAMS_NEXT, version: 2 }));
    open();
    const m = await shown();
    await userEvent.click(await within(m).findByRole("button", { name: "Change the text" }));
    const field = within(m).getByRole("textbox", { name: "The text to send" });
    expect(field).toHaveFocus();
    expect(field).toHaveValue("Build 4.2 is ready.\nPlease check it.");
    const save = within(m).getByRole("button", { name: "Save the text" });
    expect(save).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: "Approve…" })).toBeDisabled();
    expect(screen.getByText(/this approves what was proposed/)).toBeInTheDocument();

    // Dropped, it is what was proposed again, and can be approved.
    await userEvent.type(field, " Now");
    await userEvent.click(within(m).getByRole("button", { name: "Keep it as it is" }));
    expect(within(m).getByRole("button", { name: "Change the text" })).toHaveFocus();
    expect(screen.getByRole("button", { name: "Approve…" })).toBeEnabled();
    expect(sent(api)).toEqual([]);

    await userEvent.click(within(m).getByRole("button", { name: "Change the text" }));
    await userEvent.clear(within(m).getByRole("textbox"));
    expect(within(m).getByRole("button", { name: "Save the text" })).toHaveAttribute("aria-disabled", "true");
    await userEvent.type(within(m).getByRole("textbox"), "Build 4.2 is ready. Thank you!  ");
    await userEvent.click(within(m).getByRole("button", { name: "Save the text" }));
    await waitFor(() => expect(sent(api)).toEqual([{ method: "PUT", path: `${MESSAGE}/text`, body: { text: "Build 4.2 is ready. Thank you!" }, ifMatch: '"1"' }]));
    expect(await within(m).findByText(/this request is for words that are not sent any more/)).toBeInTheDocument();
    const next = within(m).getByRole("link", { name: "Open that request" });
    expect(next).toHaveAttribute("href", `#/governance/approvals/${APPROVAL_TEAMS_NEXT}`);
    // The keyboard is where it is said, and not lost with the field.
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.contains(next)).toBe(true);
  });

  test("a text that was changed says so on the request that waits for it", async () => {
    governance(() => proposedMessage({ edited: true, text: "Build 4.2 is ready." }));
    open();
    const m = await shown();
    expect(await within(m).findByText("These are your words: you changed what Ana wrote.")).toBeInTheDocument();
    expect(within(m).getByRole("button", { name: "Change the text" })).toBeInTheDocument();
  });

  test("one that was called off, or changed meanwhile, says that approving sends nothing, or why it was not saved", async () => {
    governance(() => proposedMessage({ state: "cancelled", reason: "Its Teams account was removed before it was sent." }));
    const first = open();
    const m = await shown();
    expect(await within(m).findByText("Its Teams account was removed before it was sent.")).toBeInTheDocument();
    expect(within(m).getByText(/approving it sends nothing/)).toBeInTheDocument();
    expect(within(m).queryByRole("button", { name: "Change the text" })).toBeNull();
    first.unmount();

    governance(() => proposedMessage()).on("PUT", `${MESSAGE}/text`, stale);
    open();
    const again = await shown();
    await userEvent.click(await within(again).findByRole("button", { name: "Change the text" }));
    await userEvent.type(within(again).getByRole("textbox"), "!");
    await userEvent.click(within(again).getByRole("button", { name: "Save the text" }));
    expect(await within(again).findByText(/changed since/)).toBeInTheDocument();
    expect(within(again).getByRole("textbox")).toHaveValue("Build 4.2 is ready.\nPlease check it.!");
  });

  test("the card says where the message stands once it is approved, and that its text is kept no longer", async () => {
    let now: Partial<TeamsOutboundView> = {};
    governance(() => proposedMessage(now), () => teamsApproval({ state: "consumed", outcome: "the message is to be sent", result: "ok" }));
    open();
    const m = await shown();
    now = { state: "sent", sentAt: "2026-11-20T09:05:00.000Z", version: 3 };
    pushApp("office.changed", { areas: ["teams"], missionId: null, version: 2 });
    expect(await within(m).findByText("Sent")).toBeInTheDocument();
    now = { ...now, text: null, version: 4 };
    pushApp("office.changed", { areas: ["teams"], missionId: null, version: 3 });
    expect(await within(m).findByText("Its text is no longer kept.")).toBeInTheDocument();
  });

  test("one that cannot be read says why, and the approval stays", async () => {
    governance(() => withStatus(500, { error: { code: "internal", message: "Something went wrong." } }));
    open();
    expect(await screen.findByText(/^The message could not be read: /)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve…" })).toBeInTheDocument();
  });
});

describe("the messages that were proposed from a person's accounts", () => {
  const ONE = [{ id: CONN_TEAMS, login: "ann@contoso.example" }];
  const page = (...items: TeamsOutboundView[]): TeamsOutboundPage => ({ items, nextCursor: null });
  const list = () => screen.findByRole("list", { name: "Messages employees proposed" });

  test("nothing is said of them while no account may send and none ever did", async () => {
    const api = fakeApi().on("GET", "/api/teams/outbound", () => page());
    const { container, rerender } = renderLive(<ProposedMessages accounts={ONE} sends={false} />);
    await waitFor(() => expect(api.calls.length).toBeGreaterThan(0));
    expect(container.textContent).toBe("");
    rerender(<ProposedMessages accounts={ONE} sends />);
    expect(await screen.findByText("No message here.")).toBeInTheDocument();
  });

  test("one that waits leads to its approval, and may be called off", async () => {
    let now = proposedMessage();
    const api = fakeApi()
      .on("GET", "/api/teams/outbound", () => page(now))
      .on("POST", `${MESSAGE}/cancel`, () => (now = proposedMessage({ state: "cancelled", reason: "A person of the account called it off.", version: 2 })));
    renderLive(<ProposedMessages accounts={ONE} sends />);
    const row = within(await list()).getByRole("listitem", { name: "Group chat: Release 4" });
    expect(row.textContent).toContain("Ana proposed it from ann@contoso.example");
    expect(within(row).getByRole("link", { name: "Its approval" })).toHaveAttribute("href", `#/governance/approvals/${APPROVAL_TEAMS}`);
    expect(within(row).queryByRole("region", { name: "Its text" })).toBeNull();
    await userEvent.click(within(row).getByRole("button", { name: "Show its text" }));
    expect(within(row).getByRole("region", { name: "Its text" }).textContent).toBe("Build 4.2 is ready.\nPlease check it.");
    await userEvent.click(within(row).getByRole("button", { name: "Call it off" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Call this message off?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Call it off" }));
    expect(await within(row).findByText("A person of the account called it off.")).toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: "Call it off" })).toBeNull();
    expect(sent(api)).toEqual([{ method: "POST", path: `${MESSAGE}/cancel`, body: undefined, ifMatch: '"1"' }]);
  });

  test("of one nobody knows the fate of the person says what they saw, and is asked once more", async () => {
    const reason = "Orbit Web looked in the chat twice, and it was not there. Say whether it went.";
    let now = proposedMessage({ state: "unknown", reason, approvalId: null, version: 4 });
    const api = fakeApi()
      .on("GET", "/api/teams/outbound", () => page(now))
      .on("POST", `${MESSAGE}/reconcile`, (body) => (now = proposedMessage({ state: (body as { outcome: string }).outcome === "sent" ? "sent" : "ready", version: 5, reason: null })));
    renderLive(<ProposedMessages accounts={ONE} sends={false} />);
    const row = within(await list()).getByRole("listitem");
    expect(within(row).getByText("Not known whether sent")).toBeInTheDocument();
    expect(within(row).getByText(reason)).toBeInTheDocument();
    await userEvent.click(within(row).getByRole("button", { name: "It is not: send it" }));
    let dialog = await screen.findByRole("alertdialog", { name: "Send this message now?" });
    expect(dialog.textContent).toContain("If the first one is there after all, people read it twice.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(within(row).getByRole("button", { name: "Show its text" })).toHaveFocus());
    expect(sent(api)).toEqual([]);
    await userEvent.click(within(row).getByRole("button", { name: "It is in the chat" }));
    dialog = await screen.findByRole("alertdialog", { name: "Is it in the chat?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "It is in the chat" }));
    expect(await within(row).findByText("Sent")).toBeInTheDocument();
    expect(sent(api)).toEqual([{ method: "POST", path: `${MESSAGE}/reconcile`, body: { outcome: "sent" }, ifMatch: '"4"' }]);
  });

  test("one that changed meanwhile is shown as it is now, and nothing was done", async () => {
    let now = proposedMessage({ state: "unknown", approvalId: null, version: 4 });
    fakeApi()
      .on("GET", "/api/teams/outbound", () => page(now))
      .on("POST", `${MESSAGE}/reconcile`, () => {
        now = proposedMessage({ state: "sent", version: 5, sentAt: "2026-11-20T09:05:00.000Z", url: "https://teams.microsoft.com/l/message/19:release@thread.v2/1", reason: "Microsoft Teams did not say so, and Orbit Web found it in the chat." });
        return stale();
      });
    renderLive(<ProposedMessages accounts={ONE} sends={false} />);
    const row = within(await list()).getByRole("listitem");
    await userEvent.click(within(row).getByRole("button", { name: "It is not: leave it" }));
    await userEvent.click(within(await screen.findByRole("alertdialog", { name: "Leave it unsent?" })).getByRole("button", { name: "It is not: leave it" }));
    expect(await within(row).findByText("This message changed since you read it, and is shown as it is now.")).toBeInTheDocument();
    expect(await within(row).findByText("Microsoft Teams did not say so, and Orbit Web found it in the chat.")).toBeInTheDocument();
    expect(within(row).getByRole("link", { name: "Open in Teams" })).toHaveAttribute("href", expect.stringContaining("https://teams.microsoft.com/l/message/"));
  });

  test("are narrowed by where they stand and by account, and read a page at a time", async () => {
    const other = proposedMessage({ id: "0c000000-0000-4000-8000-000000000002", conversation: CHAT_BINH, state: "failed", reason: "Microsoft Teams refused it.", approvalId: null });
    const api = fakeApi().on("GET", "/api/teams/outbound", (_body: unknown, url: URL) => {
      if (url.searchParams.get("state") === "failed") return page(other);
      if (url.searchParams.get("connectionId") === CONN_TEAMS_TWO) return page();
      return url.searchParams.get("cursor") === null ? { items: [proposedMessage()], nextCursor: "more" } : page(other);
    });
    renderLive(<ProposedMessages accounts={[...ONE, { id: CONN_TEAMS_TWO, login: "ann@fabrikam.example" }]} sends />);
    expect(within(await list()).getAllByRole("listitem")).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "Show more" }));
    await waitFor(async () => expect(within(await list()).getAllByRole("listitem").map((r) => r.getAttribute("aria-label"))).toEqual(["Group chat: Release 4", "Chat: Binh Tran"]));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "State" }), "failed");
    await waitFor(async () => expect(within(await list()).getAllByRole("listitem")).toHaveLength(1));
    expect(await screen.findByText("Microsoft Teams refused it.")).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "State" }), "");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Account" }), CONN_TEAMS_TWO);
    // Nothing of that account's: the list is narrowed to nothing, and can be widened again.
    expect(await screen.findByText("No message here.")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Account" })).toBeInTheDocument();
    expect(api.calls.some((c) => c.path === `/api/teams/outbound?connectionId=${CONN_TEAMS_TWO}`)).toBe(true);
  });
});
