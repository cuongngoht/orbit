// SETTINGS › CONNECTORS › MAILBOXES (0.8.2): each mailbox says what its sign-in may do and whether it works; connecting
// one starts a sign-in at the chosen provider, asking to send only when a person ticks it, and lets no employee read it;
// the answer the provider sent back is finished once, however often the section is drawn; a disconnect is made against
// the version read; and the mail employees proposed is never said to be delivered -- a person says what became of one
// whose sending is not known, and cancels one not yet handed over.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EMAIL_SIGN_IN_ANSWER_KEY, type EmailConnectionView, type EmailOutboundPage, type EmailSetupView } from "@orbit-web/contracts";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { emailConnection, emailSetup, MAIL_CONN, OUTBOUND_INTERRUPTED, OUTBOUND_ONE, OUTBOUND_UNKNOWN, outboundMail } from "../../testing/emailFixtures";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { renderLive } from "../../testing/render";
import { EmailConnections } from "./EmailConnections";

const CONN_PATH = `/api/email/connections/${MAIL_CONN}`;
const NONE: EmailOutboundPage = { items: [], nextCursor: null };

function mailboxes(connections: () => EmailConnectionView[] = () => [emailConnection()], outbound: (url: URL) => EmailOutboundPage = () => NONE) {
  return fakeApi()
    .on("GET", "/api/email/setup", () => emailSetup())
    .on("GET", "/api/email/connections", () => connections())
    .on("GET", "/api/email/outbound", (_, url) => outbound(url));
}

beforeEach(() => rememberSession(authSession()));
afterEach(() => {
  rememberSession(null);
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("Settings › Mailboxes", () => {
  test("a mailbox says what its sign-in may do and whether it works; connecting one lets no employee read it", async () => {
    mailboxes();
    renderLive(<EmailConnections go={vi.fn()} />);
    const card = await screen.findByRole("region", { name: "support@contoso.example" });
    expect(card.textContent).toContain("Microsoft · Contoso Support · reads mail");
    expect(within(card).getByText("Connected")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Let it send mail too" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Mailboxes" }).textContent).toContain("Connecting a mailbox lets no employee read it");
  });

  test("connecting starts a sign-in at the chosen provider -- asking to send only when ticked -- and goes where it says", async () => {
    const go = vi.fn();
    const api = mailboxes(() => []).on("POST", "/api/email/sign-ins", () => ({ authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=s", expiresAt: "2026-11-21T09:10:00.000Z" }));
    renderLive(<EmailConnections go={go} />);
    const connect = await screen.findByRole("region", { name: "Connect a mailbox" });
    await userEvent.click(within(connect).getByRole("radio", { name: "Google" }));
    await userEvent.click(within(connect).getByRole("button", { name: "Sign in at Google" }));
    await waitFor(() => expect(go).toHaveBeenCalledWith("https://accounts.google.com/o/oauth2/v2/auth?state=s"));
    expect(api.calls.find((c) => c.method === "POST")?.body).toEqual({ provider: "google", send: false, connectionId: null });

    await userEvent.click(within(connect).getByRole("checkbox", { name: /Also let it send mail/ }));
    await userEvent.click(within(connect).getByRole("button", { name: "Sign in at Google" }));
    await waitFor(() => expect(api.calls.filter((c) => c.method === "POST")).toHaveLength(2));
    expect(api.calls.filter((c) => c.method === "POST")[1]?.body).toEqual({ provider: "google", send: true, connectionId: null });
  });

  test("with no provider this installation can reach, nothing can be connected, and the page says what each waits for", async () => {
    const setup = emailSetup({ providers: [{ provider: "microsoft", available: false, approval: null }, { provider: "google", available: false, approval: null }] });
    let told = setup;
    mailboxes(() => []).on("GET", "/api/email/setup", () => told);
    const page = renderLive(<EmailConnections go={vi.fn()} />);
    expect(await screen.findByText(/No mailbox can be connected here yet/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Set it up in Settings › Connections" })).toHaveAttribute("href", expect.stringContaining("settings=connections"));
    expect(screen.getByText(/https:\/\/orbit\.example\.com\/oauth\/email\/callback\.html/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Sign in at/ })).toBeNull();
    page.unmount();

    told = { ...setup, redirectUri: null };
    renderLive(<EmailConnections go={vi.fn()} />);
    expect(await screen.findByText(/it has none: whoever runs the server sets ORBIT_WEB_PUBLIC_ORIGIN/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Set it up/ })).toBeNull();
  });

  test("with Gmail alone, the page says how Outlook is set up; with the app, an administrator's link is there to pass on, for what is asked", async () => {
    const written: string[] = [];
    let microsoft: EmailSetupView["providers"][number] = { provider: "microsoft", available: false, approval: null };
    mailboxes(() => []).on("GET", "/api/email/setup", () => emailSetup({ providers: [microsoft, { provider: "google", available: true, approval: null }] }));
    const page = renderLive(<EmailConnections go={vi.fn()} />);
    const connect = await screen.findByRole("region", { name: "Connect a mailbox" });
    expect(within(connect).getByRole("button", { name: "Sign in at Google" })).toBeInTheDocument();
    expect(within(connect).getByText(/Outlook mailboxes go through this installation's Microsoft app, which is not set up yet/)).toBeInTheDocument();
    expect(within(connect).queryByRole("button", { name: "Copy the approval link" })).toBeNull();
    page.unmount();

    microsoft = { provider: "microsoft", available: true, approval: { read: "https://login.example/read", send: "https://login.example/send" } };
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, "writeText").mockImplementation((text) => {
      written.push(text);
      return Promise.resolve();
    });
    renderLive(<EmailConnections go={vi.fn()} />);
    const both = await screen.findByRole("region", { name: "Connect a mailbox" });
    expect(within(both).queryByText(/which is not set up yet/)).toBeNull();
    await user.click(within(both).getByRole("button", { name: "Copy the approval link" }));
    expect(await within(both).findByRole("button", { name: "Copied" })).toBeInTheDocument();
    await user.click(within(both).getByRole("checkbox", { name: /Also let it send mail/ }));
    await user.click(within(both).getByRole("button", { name: /Copied|Copy the approval link/ }));
    await waitFor(() => expect(written).toEqual(["https://login.example/read", "https://login.example/send"]));
    // Gmail has no such link.
    await user.click(within(both).getByRole("radio", { name: "Google" }));
    expect(within(both).queryByText(/Does Microsoft ask for an administrator/)).toBeNull();
  });

  test("the provider's answer is finished once, however often the section is drawn", async () => {
    window.sessionStorage.setItem(EMAIL_SIGN_IN_ANSWER_KEY, JSON.stringify({ state: "st-1", code: "code-1" }));
    const api = mailboxes().on("POST", "/api/email/sign-ins/finish", () => emailConnection({ canSend: true }));
    const first = renderLive(<EmailConnections go={vi.fn()} />);
    expect(await screen.findByText(/support@contoso\.example is connected: Orbit Web may read its mail and send mail from it/)).toBeInTheDocument();
    expect(window.sessionStorage.getItem(EMAIL_SIGN_IN_ANSWER_KEY)).toBeNull();
    expect(api.calls.find((c) => c.path === "/api/email/sign-ins/finish")?.body).toEqual({ state: "st-1", code: "code-1", error: null });
    first.unmount();
    renderLive(<EmailConnections go={vi.fn()} />);
    await screen.findByRole("region", { name: "support@contoso.example" });
    expect(api.calls.filter((c) => c.path === "/api/email/sign-ins/finish")).toHaveLength(1);
  });

  test("the provider's answer is finished once when React draws the section twice on purpose", async () => {
    window.sessionStorage.setItem(EMAIL_SIGN_IN_ANSWER_KEY, JSON.stringify({ state: "st-2", code: "code-2" }));
    const api = mailboxes().on("POST", "/api/email/sign-ins/finish", () => emailConnection());
    renderLive(
      <StrictMode>
        <EmailConnections go={vi.fn()} />
      </StrictMode>,
    );
    expect(await screen.findByText(/support@contoso\.example is connected/)).toBeInTheDocument();
    await screen.findByRole("region", { name: "support@contoso.example" });
    expect(api.calls.filter((c) => c.path === "/api/email/sign-ins/finish")).toHaveLength(1);
    expect(window.sessionStorage.getItem(EMAIL_SIGN_IN_ANSWER_KEY)).toBeNull();
  });

  test("an answer that cannot be read finishes nothing, and says so", async () => {
    window.sessionStorage.setItem(EMAIL_SIGN_IN_ANSWER_KEY, "{not json");
    const api = mailboxes();
    renderLive(<EmailConnections go={vi.fn()} />);
    expect(await screen.findByText(/The provider's answer could not be read, so no mailbox was connected/)).toBeInTheDocument();
    expect(api.calls.some((c) => c.path === "/api/email/sign-ins/finish")).toBe(false);
  });

  test("a mailbox whose sign-in no longer works says so, and signs in again to that same mailbox", async () => {
    const go = vi.fn();
    const api = mailboxes(() => [emailConnection({ state: "reauth_required", lastError: "The sign-in was revoked." })]).on("POST", "/api/email/sign-ins", () => ({ authorizationUrl: "https://login.microsoftonline.com/x", expiresAt: "2026-11-21T09:10:00.000Z" }));
    renderLive(<EmailConnections go={go} />);
    const card = await screen.findByRole("region", { name: "support@contoso.example" });
    expect(card.textContent).toContain("The provider no longer honours this sign-in");
    expect(card.textContent).toContain("Last said: The sign-in was revoked.");
    expect(within(card).queryByRole("button", { name: "Check" })).toBeNull();
    await userEvent.click(within(card).getByRole("button", { name: "Sign in again" }));
    await waitFor(() => expect(go).toHaveBeenCalledWith("https://login.microsoftonline.com/x"));
    expect(api.calls.find((c) => c.method === "POST")?.body).toEqual({ provider: "microsoft", send: false, connectionId: MAIL_CONN });
  });

  test("a disconnect is made against the version read: a stale answer shows the mailbox as it is now, and says so", async () => {
    let version = 1;
    const api = mailboxes(() => [emailConnection({ version })]).on("POST", `${CONN_PATH}/disconnect`, () => {
      if (version === 1) {
        version = 2;
        return withStatus(412, { error: { code: "stale_version", message: "The connection changed." } });
      }
      return emailConnection({ state: "disconnected", disconnectedAt: "2026-11-21T09:30:00.000Z", version: 3 });
    });
    renderLive(<EmailConnections go={vi.fn()} />);
    const card = await screen.findByRole("region", { name: "support@contoso.example" });
    await userEvent.click(within(card).getByRole("button", { name: "Disconnect" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Disconnect support@contoso.example?" });
    expect(dialog.textContent).toContain("takes back every employee's access to it");
    await userEvent.click(within(dialog).getByRole("button", { name: "Disconnect" }));
    expect(await within(dialog).findByText(/changed since you read it/)).toBeInTheDocument();
    await waitFor(() => expect(api.calls.filter((c) => c.path === "/api/email/connections").length).toBeGreaterThan(1));
    await userEvent.click(within(dialog).getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(within(card).getByText("Disconnected")).toBeInTheDocument());
    const sent = api.calls.filter((c) => c.path === `${CONN_PATH}/disconnect`);
    expect(sent.map((c) => c.headers["if-match"])).toEqual(['"1"', '"2"']);
  });

  test("a proposed mail is never said delivered: one whose sending is not known waits for a person to say what became of it", async () => {
    const unknown = outboundMail({ id: OUTBOUND_UNKNOWN, state: "unknown", approvalId: null, attempts: 1, messageId: "<orbit-1@contoso.example>", version: 4 });
    const accepted = outboundMail({ state: "accepted_by_provider", acceptedAt: "2026-11-21T08:40:00.000Z", attempts: 1, version: 3 });
    const interrupted = outboundMail({ id: OUTBOUND_INTERRUPTED, state: "needs_reconciliation", approvalId: null, attempts: 1, messageId: "<orbit-2@contoso.example>", reason: "Orbit Web handed it to its provider and stopped before it heard the answer.", version: 3 });
    const api = mailboxes(undefined, () => ({ items: [unknown, accepted, interrupted], nextCursor: null })).on("POST", `/api/email/outbound/${OUTBOUND_UNKNOWN}/reconcile`, () => ({ ...unknown, state: "accepted_by_provider", acceptedAt: "2026-11-21T09:31:00.000Z", version: 5 }));
    renderLive(<EmailConnections go={vi.fn()} />);
    const list = await screen.findByRole("list", { name: "Mail employees proposed" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows[0]?.textContent).toContain("Not known whether sent");
    expect(rows[0]?.textContent).toContain("<orbit-1@contoso.example>");
    expect(rows[1]?.textContent).toContain("Accepted by the provider");
    expect(rows[1]?.textContent).toContain("which says nothing of its delivery");
    expect(within(rows[1] as HTMLElement).queryByRole("button", { name: "It was sent" })).toBeNull();
    // A try that never came back waits for a person's word too, in words of its own.
    expect(rows[2]?.textContent).toContain("Interrupted: not known whether sent");
    expect(rows[2]?.textContent).toContain("<orbit-2@contoso.example>");
    expect(within(rows[2] as HTMLElement).getByRole("button", { name: "It was not sent: send it again" })).toBeEnabled();
    expect(list.textContent).not.toMatch(/delivered/i);
    // Sending it again could put a second copy in front of someone outside: asked first, and keeping it sends nothing.
    await userEvent.click(within(rows[2] as HTMLElement).getByRole("button", { name: "It was not sent: send it again" }));
    const again = await screen.findByRole("alertdialog", { name: "Send this mail again?" });
    expect(again.textContent).toContain("its recipients get it twice");
    await userEvent.click(within(again).getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(api.calls.some((c) => c.method === "POST")).toBe(false);
    // A person's word on what became of it is asked once more too: it settles the mail for good.
    await userEvent.click(within(rows[0] as HTMLElement).getByRole("button", { name: "It was sent" }));
    const sent = await screen.findByRole("alertdialog", { name: "Say this mail was sent?" });
    await userEvent.click(within(sent).getByRole("button", { name: "It was sent" }));
    await waitFor(() => expect(api.calls.some((c) => c.path === `/api/email/outbound/${OUTBOUND_UNKNOWN}/reconcile`)).toBe(true));
    const said = api.calls.find((c) => c.path === `/api/email/outbound/${OUTBOUND_UNKNOWN}/reconcile`);
    expect(said?.body).toEqual({ outcome: "sent" });
    expect(said?.headers["if-match"]).toBe('"4"');
    await waitFor(() => expect(within(list).getAllByRole("listitem")[0]?.textContent).toContain("Accepted by the provider"));
  });

  test("a mail not yet handed over is cancelled against its version; the list filters by state", async () => {
    const waiting = outboundMail();
    const api = mailboxes(undefined, (url) => (url.searchParams.get("state") === "unknown" ? NONE : { items: [waiting], nextCursor: null })).on("POST", `/api/email/outbound/${OUTBOUND_ONE}/cancel`, () => ({ ...waiting, state: "cancelled", version: 2 }));
    renderLive(<EmailConnections go={vi.fn()} />);
    const list = await screen.findByRole("list", { name: "Mail employees proposed" });
    const row = within(list).getAllByRole("listitem")[0] as HTMLElement;
    expect(row.textContent).toContain("Awaiting approval");
    expect(within(row).getByRole("link", { name: "Approval" })).toBeInTheDocument();
    await userEvent.click(within(row).getByRole("button", { name: "Show its text" }));
    expect(row.textContent).toContain("The invoice was paid on 18 November.");
    await userEvent.click(within(row).getByRole("button", { name: "Cancel it" }));
    const sure = await screen.findByRole("alertdialog", { name: "Cancel this mail?" });
    expect(sure.textContent).toContain("never handed to its provider");
    await userEvent.click(within(sure).getByRole("button", { name: "Cancel it" }));
    await waitFor(() => expect(row.textContent).toContain("Cancelled"));
    expect(api.calls.find((c) => c.path === `/api/email/outbound/${OUTBOUND_ONE}/cancel`)?.headers["if-match"]).toBe('"1"');

    const outbound = screen.getByRole("region", { name: "Mail employees proposed" });
    await userEvent.selectOptions(within(outbound).getByRole("combobox", { name: "State" }), "unknown");
    await waitFor(() => expect(api.calls.some((c) => c.path === "/api/email/outbound?state=unknown")).toBe(true));
    expect(await within(outbound).findByText("No mail here.")).toBeInTheDocument();
  });
});
