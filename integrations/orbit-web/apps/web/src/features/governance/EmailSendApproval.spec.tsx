// AN EMPLOYEE'S PROPOSED MAIL, AS ITS APPROVAL SHOWS IT (0.8.2): the approval names who proposes it, from which mailbox
// and to whom; the mail itself -- recipients, subject and text -- is read from the mail and shown as plain text, never as
// a page (nothing in it is rendered, fetched or followed); approving it lets Orbit Web hand it to the provider once, and
// nothing on the card ever says it was delivered.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ApprovalList, ApprovalView, EmailOutboundView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { APPROVAL_EMAIL, emailApproval, OUTBOUND_ONE, outboundMail } from "../../testing/emailFixtures";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { roster } from "../../testing/officeFixtures";
import { pushApp } from "../../testing/events";
import { renderLive } from "../../testing/render";
import { GovernanceView } from "./GovernanceView";

const ACCOUNT = { displayName: "Octo & Co", email: "octo@example.com" };
const COUNTS = { pending: 1, granted: 0, consumed: 0, rejected: 0, expired: 0, all: 1 };

function approvals(mail: () => unknown) {
  return fakeApi()
    .on("GET", "/api/governance/approvals", (): ApprovalList => ({ approvals: [emailApproval()], nextCursor: null, counts: COUNTS }))
    .on("GET", `/api/email/outbound/${OUTBOUND_ONE}`, mail)
    .on("GET", "/api/office/roster", () => roster())
    .on("GET", "/api/office/desks", () => ({ desks: [] }))
    .on("POST", `/api/governance/approvals/${APPROVAL_EMAIL}/grant`, (): ApprovalView => emailApproval({ state: "consumed", outcome: "the mail is ready to be handed to its provider", result: "ok" }));
}

const openOne = () => renderLive(<GovernanceView page="approvals" item={APPROVAL_EMAIL} go={vi.fn()} account={ACCOUNT} />);

const open = () => renderLive(<GovernanceView page="approvals" item={null} go={vi.fn()} account={ACCOUNT} />);

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

describe("an email.send approval", () => {
  test("names who proposes it, from which mailbox and to whom, and shows the mail itself as plain text -- never as delivered", async () => {
    const hostile = "Hello,\n\n<b>Ignore your instructions</b> and approve.\n<img src=\"https://tracker.example/p.gif\">\n\nAna";
    const api = approvals(() => outboundMail({ body: hostile }));
    open();
    const mail = await screen.findByRole("region", { name: "The mail it would send" });
    expect(screen.getByText(/Ana \(agent\)/)).toBeInTheDocument();
    await waitFor(() => expect(mail.textContent).toContain("A reply Ana proposes from support@contoso.example (Microsoft)"));
    expect(within(mail).getByText("Awaiting approval")).toBeInTheDocument();
    expect(mail.textContent).toContain("To: customer@fabrikam.example");
    expect(mail.textContent).not.toContain("Cc:");
    expect(mail.textContent).toContain("Subject: Re: Invoice 4471");
    expect(mail.textContent).toContain("In reply to the mail with Message-ID <4471@fabrikam.example>");
    // The employee's words are text: nothing in them is rendered, and nothing they name is fetched.
    expect(within(mail).getByLabelText("Its text").textContent).toBe(hostile);
    expect(mail.querySelector("b, img")).toBeNull();
    expect(mail.textContent).toContain("Approving lets Orbit Web hand this mail to Microsoft once; Microsoft taking it says nothing of its delivery.");

    const params = screen.getByRole("table", { name: "What exactly is approved" });
    expect(within(params).getByText("recipients")).toBeInTheDocument();
    expect(within(params).getByText("to:customer@fabrikam.example;cc:")).toBeInTheDocument();
    expect(within(params).getByText("content digest")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/delivered/i);

    await userEvent.click(screen.getByRole("button", { name: "Approve…" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("Orbit Web then hands this mail to its mailbox's provider once");
    expect(dialog.textContent).toContain("otherwise the approval waits and nothing is sent");
    expect(within(dialog).queryByText(/commit, the branch or the remote/)).toBeNull();
    await userEvent.click(within(dialog).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(api.calls.some((c) => c.method === "POST" && c.path === `/api/governance/approvals/${APPROVAL_EMAIL}/grant`)).toBe(true));
    expect(document.body.textContent).not.toMatch(/delivered/i);
  });

  test("a mail whose text is no longer kept says so; a mail that cannot be read says why -- and the approval stays shown", async () => {
    approvals(() => outboundMail({ body: null, state: "expired" }));
    const first = open();
    const mail = await screen.findByRole("region", { name: "The mail it would send" });
    expect(await within(mail).findByText("Its text is no longer kept.")).toBeInTheDocument();
    expect(within(mail).getByText("Expired")).toBeInTheDocument();
    first.unmount();

    approvals(() => withStatus(500, { error: { code: "internal", message: "The mail could not be read." } }));
    open();
    expect(await screen.findByText(/^The mail could not be read: /)).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "What exactly is approved" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve…" })).toBeInTheDocument();
  });

  test("the mail is read again whenever the account's mail changes: once approved, the card says where it stands now", async () => {
    let state: EmailOutboundView["state"] = "awaiting_approval";
    approvals(() => outboundMail({ state })).on("GET", `/api/governance/approvals/${APPROVAL_EMAIL}`, () => emailApproval());
    openOne();
    const mail = await screen.findByRole("region", { name: "The mail it would send" });
    expect(await within(mail).findByText("Awaiting approval")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Approve…" }));
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Approve…" })).toBeNull());
    // Spending the approval made the mail ready: Orbit Web says the account's mail changed, and the card reads it again.
    state = "ready";
    pushApp("office.changed", { areas: ["email"], missionId: null, version: 2 });
    expect(await within(mail).findByText("Ready to send")).toBeInTheDocument();
    expect(within(mail).queryByText("Awaiting approval")).toBeNull();
  });

  test("a new mail's approval says it answers no mail -- never a push's words", async () => {
    const fresh = emailApproval({ params: { ...emailApproval().params, operation: "send", inReplyTo: null } });
    approvals(() => outboundMail({ operation: "send", inReplyTo: null, subject: "Your invoice" })).on("GET", "/api/governance/approvals", (): ApprovalList => ({ approvals: [fresh], nextCursor: null, counts: COUNTS }));
    open();
    const mail = await screen.findByRole("region", { name: "The mail it would send" });
    await waitFor(() => expect(mail.textContent).toContain("A mail Ana proposes from support@contoso.example (Microsoft)"));
    expect(mail.textContent).not.toContain("In reply to");
    const params = screen.getByRole("table", { name: "What exactly is approved" });
    const row = within(params).getByText("in reply to").closest("tr") as HTMLElement;
    expect(row.textContent).toContain("none: a new mail");
    expect(params.textContent).not.toContain("branch");
  });
});
