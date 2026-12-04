// ONE EMPLOYEE'S MAILBOXES (0.8.2): each of the account's mailboxes is off until a person lets the employee read it, and
// then only the folders chosen -- never junk or trash; replies and new mail only when the mailbox's sign-in may send, and
// only to an allow-list every recipient must be on; a grant may run out, and keeps its end date unless a person changes
// it; a mailbox whose sign-in does not work cannot be turned on.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { EmployeeAccess, MailboxGrantView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { FOLDER_CUSTOMERS, FOLDER_INBOX, MAIL_CONN, mailboxFolders, mailboxGrant } from "../../testing/emailFixtures";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { authAccount, authSession, sources } from "../../testing/fixtures";
import { EMP_ANA, employeeDetail } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { allowListOf } from "./EmployeeMailboxes";
import { OfficeView } from "./OfficeView";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const ACCESS_PATH = `/api/employees/${EMP_ANA}/access`;
const accessWith = (mailboxes: MailboxGrantView[]): EmployeeAccess => ({
  employeeId: EMP_ANA,
  connectors: [
    { connector: "github", enabled: false, repositories: null, write: false, grantedAt: null },
    { connector: "azure", enabled: false, repositories: null, write: false, grantedAt: null },
  ],
  knowledge: [],
  mailboxes,
});

function office(mailboxes: MailboxGrantView[], saved?: (body: unknown) => MailboxGrantView) {
  return fakeApi()
    .on("GET", `/api/employees/${EMP_ANA}`, () => employeeDetail())
    .on("GET", ACCESS_PATH, () => accessWith(mailboxes))
    .on("GET", "/api/sources", () => sources("not_connected", "not_connected"))
    .on("GET", `/api/email/connections/${MAIL_CONN}/folders`, () => mailboxFolders())
    .on("PUT", ACCESS_PATH, (body) => accessWith([saved === undefined ? mailboxes[0] : saved(body)]));
}

const open = () => renderLive(<OfficeView page="employee" item={EMP_ANA} tab="access" go={vi.fn()} account={authAccount()} />);

describe("one employee's mailboxes", () => {
  test("off until a person lets the employee read it -- then only the folders chosen, never junk", async () => {
    const api = office([mailboxGrant()], () => mailboxGrant({ enabled: true, folders: [{ id: FOLDER_CUSTOMERS, name: "Inbox/Customers" }], grantedAt: "2026-11-22T00:00:00.000Z", grantedBy: "owner:x" }));
    open();
    const card = await screen.findByRole("region", { name: "support@contoso.example" });
    expect(screen.getByRole("region", { name: "Mailboxes" }).textContent).toContain("Each is off until you let Ana read it");
    const toggle = within(card).getByRole("switch", { name: "Let Ana read support@contoso.example" });
    expect(toggle).not.toBeChecked();
    expect(within(card).getByRole("button", { name: "Save" })).toBeDisabled();
    await userEvent.click(toggle);
    const junk = await within(card).findByRole("checkbox", { name: "Junk Email (never)" });
    expect(junk).toBeDisabled();
    // On, with no folder chosen, there is nothing it could read: nothing to save.
    expect(within(card).getByRole("button", { name: "Save" })).toBeDisabled();
    await userEvent.click(within(card).getByRole("checkbox", { name: "Inbox/Customers" }));
    await userEvent.click(within(card).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.calls.find((c) => c.method === "PUT")?.body).toEqual({ mailboxes: [{ connectionId: MAIL_CONN, enabled: true, folders: [FOLDER_CUSTOMERS], attachments: false, reply: false, send: false, recipients: [], expiresInDays: null }] }));
    expect(await within(card).findByText("Saved.")).toBeInTheDocument();
    expect(card.textContent).toContain("let read since");
  });

  test("replies and new mail only when its sign-in may send, and only to an allow-list every recipient must be on", async () => {
    const granted = mailboxGrant({ enabled: true, canSend: true, folders: [{ id: FOLDER_INBOX, name: "Inbox" }], grantedAt: "2026-11-22T00:00:00.000Z", grantedBy: "owner:x" });
    const api = office([granted], () => ({ ...granted, reply: true, recipients: ["@fabrikam.example", "ops@contoso.example"] }));
    open();
    const card = await screen.findByRole("region", { name: "support@contoso.example" });
    await within(card).findByRole("checkbox", { name: "Inbox" });
    await userEvent.click(within(card).getByRole("checkbox", { name: /Propose replies/ }));
    const allow = within(card).getByRole("textbox", { name: /Whom its mail may go to/ });
    // A reply with no one it may go to could go nowhere: nothing to save.
    expect(within(card).getByRole("button", { name: "Save" })).toBeDisabled();
    await userEvent.type(allow, "@Fabrikam.example, ops@contoso.example; *@evil.example");
    expect(await within(card).findByText(/Not an address or an @domain: \*@evil\.example/)).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Save" })).toBeDisabled();
    await userEvent.clear(allow);
    await userEvent.type(allow, "@Fabrikam.example, ops@contoso.example");
    await userEvent.click(within(card).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.calls.find((c) => c.method === "PUT")?.body).toEqual({ mailboxes: [{ connectionId: MAIL_CONN, enabled: true, folders: [FOLDER_INBOX], attachments: false, reply: true, send: false, recipients: ["@fabrikam.example", "ops@contoso.example"], expiresInDays: null }] }));
  });

  test("a mailbox whose sign-in cannot send offers neither replies nor new mail, and says why", async () => {
    office([mailboxGrant({ enabled: true, folders: [{ id: FOLDER_INBOX, name: "Inbox" }], grantedAt: "2026-11-22T00:00:00.000Z" })]);
    open();
    const card = await screen.findByRole("region", { name: "support@contoso.example" });
    expect(within(card).getByRole("checkbox", { name: /Propose replies/ })).toBeDisabled();
    expect(within(card).getByRole("checkbox", { name: /Propose new mail/ })).toBeDisabled();
    expect(card.textContent).toContain("does not let Orbit Web send mail");
  });

  test("a grant that runs out keeps its end date unless a person changes it", async () => {
    const until = new Date(Date.now() + 10 * 86_400_000).toISOString();
    const granted = mailboxGrant({ enabled: true, folders: [{ id: FOLDER_INBOX, name: "Inbox" }], expiresAt: until, grantedAt: "2026-11-22T00:00:00.000Z" });
    const api = office([granted], () => ({ ...granted, attachments: true }));
    open();
    const card = await screen.findByRole("region", { name: "support@contoso.example" });
    const expiry = within(card).getByRole("combobox", { name: "How long it may" });
    expect(expiry).toHaveValue("keep");
    await userEvent.click(within(card).getByRole("checkbox", { name: /Also read their attachments/ }));
    await userEvent.click(within(card).getByRole("button", { name: "Save" }));
    // Kept as it is -- to the second, by the API -- not as a count of days that would move it.
    await waitFor(() => expect((api.calls.find((c) => c.method === "PUT")?.body as { mailboxes: { expiresInDays: unknown }[] }).mailboxes[0]?.expiresInDays).toBe("keep"));
  });

  test("a mailbox whose sign-in does not work cannot be turned on, and says where to sign in to it again", async () => {
    office([mailboxGrant({ connectionState: "reauth_required" })]);
    open();
    const card = await screen.findByRole("region", { name: "support@contoso.example" });
    expect(within(card).getByRole("switch")).toBeDisabled();
    expect(within(card).getByText("Sign in again")).toBeInTheDocument();
    expect(within(card).getByRole("link", { name: /Settings → Connectors/ })).toHaveAttribute("href", expect.stringContaining("settings=connectors"));
  });

  test("a grant on a mailbox whose sign-in stopped working shows what it lets read, as it is, and may only be turned off", async () => {
    const granted = mailboxGrant({ connectionState: "reauth_required", enabled: true, attachments: true, folders: [{ id: FOLDER_CUSTOMERS, name: "Inbox/Customers" }], grantedAt: "2026-11-22T00:00:00.000Z" });
    const api = office([granted], () => mailboxGrant({ connectionState: "reauth_required" }));
    open();
    const card = await screen.findByRole("region", { name: "support@contoso.example" });
    // What it lets read is said, never a wait for folders nobody can read now -- and none is asked of the mailbox.
    const folder = await within(card).findByRole("checkbox", { name: "Inbox/Customers" });
    expect(folder).toBeChecked();
    expect(folder).toBeDisabled();
    expect(within(card).queryByText("Reading the mailbox's folders…")).toBeNull();
    expect(card.textContent).toContain("can be changed once its sign-in works again");
    expect(within(card).getByRole("checkbox", { name: /Also read their attachments/ })).toBeDisabled();
    expect(within(card).getByRole("combobox", { name: "How long it may" })).toBeDisabled();
    expect(api.calls.some((c) => c.path.endsWith("/folders"))).toBe(false);
    // Taking it back needs nothing of the mailbox.
    const toggle = within(card).getByRole("switch", { name: "Let Ana read support@contoso.example" });
    expect(toggle).toBeEnabled();
    await userEvent.click(toggle);
    await userEvent.click(within(card).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.calls.find((c) => c.method === "PUT")?.body).toEqual({ mailboxes: [{ connectionId: MAIL_CONN, enabled: false, folders: [], attachments: false, reply: false, send: false, recipients: [], expiresInDays: null }] }));
  });

  test("when the mailbox's folders cannot be read, it says why and still shows the folders the grant lets read", async () => {
    office([mailboxGrant({ enabled: true, folders: [{ id: FOLDER_CUSTOMERS, name: "Inbox/Customers" }], grantedAt: "2026-11-22T00:00:00.000Z" })]).on("GET", `/api/email/connections/${MAIL_CONN}/folders`, () =>
      withStatus(502, { error: { code: "provider_failed", message: "Microsoft did not answer." } }),
    );
    open();
    const card = await screen.findByRole("region", { name: "support@contoso.example" });
    expect(await within(card).findByText(/Microsoft did not answer\./)).toBeInTheDocument();
    const folder = within(card).getByRole("checkbox", { name: "Inbox/Customers" });
    expect(folder).toBeChecked();
    expect(folder).toBeDisabled();
    expect(within(card).queryByText("Reading the mailbox's folders…")).toBeNull();
  });

  test("a grant names at most 50 folders, and says so before anything is sent", async () => {
    const many = Array.from({ length: 51 }, (_, i) => ({ id: `AAMkAGI2-f${i}`, name: `Folder ${i}` }));
    const granted = mailboxGrant({ enabled: true, folders: many.slice(0, 50), grantedAt: "2026-11-22T00:00:00.000Z" });
    const api = office([granted]).on("GET", `/api/email/connections/${MAIL_CONN}/folders`, () => mailboxFolders({ folders: many.map((f) => ({ ...f, kind: "other" as const, grantable: true })) }));
    open();
    const card = await screen.findByRole("region", { name: "support@contoso.example" });
    await userEvent.click(await within(card).findByRole("checkbox", { name: "Folder 50" }));
    expect(await within(card).findByText("At most 50 folders: take some off.")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Save" })).toBeDisabled();
    await userEvent.click(within(card).getByRole("checkbox", { name: "Folder 0" }));
    expect(within(card).queryByText("At most 50 folders: take some off.")).toBeNull();
    expect(within(card).getByRole("button", { name: "Save" })).toBeEnabled();
    expect(api.calls.some((c) => c.method === "PUT")).toBe(false);
  });

  test("a grant that never runs out offers no end to keep, and a count of days is sent as one", async () => {
    const granted = mailboxGrant({ enabled: true, folders: [{ id: FOLDER_INBOX, name: "Inbox" }], grantedAt: "2026-11-22T00:00:00.000Z" });
    const api = office([granted], () => ({ ...granted, expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString() }));
    open();
    const card = await screen.findByRole("region", { name: "support@contoso.example" });
    const expiry = within(card).getByRole("combobox", { name: "How long it may" });
    expect(within(expiry).getAllByRole("option").map((x) => x.textContent)).toEqual(["Until you turn it off", "7 days from now", "30 days from now", "90 days from now", "365 days from now"]);
    await userEvent.selectOptions(expiry, "30 days from now");
    await userEvent.click(within(card).getByRole("button", { name: "Save" }));
    await waitFor(() => expect((api.calls.find((c) => c.method === "PUT")?.body as { mailboxes: { expiresInDays: unknown }[] }).mailboxes[0]?.expiresInDays).toBe(30));
  });

  test("a grant whose end has come while the page was open keeps nothing: it says it ran out and asks how long", async () => {
    const ended = new Date(Date.now() - 60_000).toISOString();
    const granted = mailboxGrant({ enabled: true, folders: [{ id: FOLDER_INBOX, name: "Inbox" }], expiresAt: ended, grantedAt: "2026-11-22T00:00:00.000Z" });
    const api = office([granted], () => ({ ...granted, expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString() }));
    open();
    const card = await screen.findByRole("region", { name: "support@contoso.example" });
    expect(card.textContent).toContain("ran out");
    expect(card.textContent).not.toMatch(/· until /);
    const expiry = within(card).getByRole("combobox", { name: "How long it may" });
    // Nothing is chosen for the person: an end that passed is kept by nobody, and "until you turn it off" would widen it.
    expect(expiry).toHaveValue("");
    expect(within(expiry).queryByRole("option", { name: /as now/ })).toBeNull();
    expect(within(card).getByRole("button", { name: "Save" })).toBeDisabled();
    await userEvent.selectOptions(expiry, "7 days from now");
    await userEvent.click(within(card).getByRole("button", { name: "Save" }));
    await waitFor(() => expect((api.calls.find((c) => c.method === "PUT")?.body as { mailboxes: { expiresInDays: unknown }[] }).mailboxes[0]?.expiresInDays).toBe(7));
  });

  test("when Orbit Web finds no end to keep, the page says so and stops offering to keep it", async () => {
    const until = new Date(Date.now() + 10 * 86_400_000).toISOString();
    const granted = mailboxGrant({ enabled: true, folders: [{ id: FOLDER_INBOX, name: "Inbox" }], expiresAt: until, grantedAt: "2026-11-22T00:00:00.000Z" });
    office([granted]).on("PUT", ACCESS_PATH, () => withStatus(409, { error: { code: "nothing_to_keep", message: "Ana holds no grant on support@contoso.example that runs out later: there is no end to keep. Choose when it ends." } }));
    open();
    const card = await screen.findByRole("region", { name: "support@contoso.example" });
    const expiry = within(card).getByRole("combobox", { name: "How long it may" });
    expect(expiry).toHaveValue("keep");
    await userEvent.click(within(card).getByRole("checkbox", { name: /Also read their attachments/ }));
    await userEvent.click(within(card).getByRole("button", { name: "Save" }));
    expect(await within(card).findByText(/there is no end to keep/)).toBeInTheDocument();
    expect(expiry).toHaveValue("");
    expect(within(expiry).queryByRole("option", { name: /as now/ })).toBeNull();
    expect(within(card).getByRole("button", { name: "Save" })).toBeDisabled();
  });

  test("an allow-list is read as addresses or @domains, each once, in lower case", () => {
    expect(allowListOf(" Ops@Contoso.example,@FABRIKAM.example ;ops@contoso.example\n\nnot-an-address ")).toEqual({ entries: ["ops@contoso.example", "@fabrikam.example"], wrong: ["not-an-address"] });
  });
});
