// EMAIL SOURCES (0.8.2): an email source watches ONE folder of a mailbox the account connected, chosen among that
// mailbox's own folders when the source is made -- never junk or deleted mail, never a mailbox whose sign-in does not
// work -- and fixed for ever after. Its card says which folder of which mailbox, whether that mailbox's sign-in works and
// how Orbit Web's reading of it stands; it has no address and nothing to sign, so no secret is ever shown. A rule on it
// starts work only through a template whose missions go to one employee by name, and the form says so before it is sent.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { defaultSourceSettings, type EmailConnectionView, type EventSourceView, type MissionTemplateView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { automationGrant, eventSource } from "../../testing/automationFixtures";
import { emailConnection, emailSource, FOLDER_CUSTOMERS, MAIL_CONN, MAIL_CONN_GOOGLE, mailboxFolders, SOURCE_EMAIL } from "../../testing/emailFixtures";
import { missionTemplate, TEMPLATE_INVOICE, templateDocument } from "../../testing/enterpriseFixtures";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { ACCOUNT_ID, authAccount, authSession } from "../../testing/fixtures";
import { EMP_ANA, officeOperations } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { OfficeView } from "./OfficeView";

const A = "/api/automation";
const SOURCE_EMAIL_OLD = "5e000000-0000-4000-8000-000000000005";

// The support mailbox, connected and readable, and an operations mailbox whose sign-in no longer works.
const connections = (): EmailConnectionView[] => [
  emailConnection(),
  emailConnection({ id: MAIL_CONN_GOOGLE, provider: "google", mailbox: "ops@fabrikam.example", displayName: "Ops", state: "reauth_required", lastError: "the sign-in was revoked" }),
];

// A template whose missions go to Ana by name -- the only kind a rule on mail can start.
const forAna = (): MissionTemplateView =>
  missionTemplate({ id: TEMPLATE_INVOICE, name: "Customer reply", document: templateDocument({ target: { kind: "employee", employeeId: EMP_ANA } }) });

interface World {
  sources?: EventSourceView[];
  templates?: MissionTemplateView[];
  mailboxes?: EmailConnectionView[];
}

function mail(w: World = {}) {
  const templates = w.templates ?? [missionTemplate()];
  const api = fakeApi()
    .on("GET", `${A}/sources`, () => w.sources ?? [eventSource(), emailSource()])
    .on("GET", `${A}/rules`, () => [])
    .on("GET", `${A}/grants`, () => [automationGrant()])
    .on("GET", `${A}/templates`, () => templates)
    .on("GET", "/api/office/operations", () => officeOperations())
    .on("GET", `${A}/events`, () => ({ items: [], nextCursor: null }))
    .on("GET", `${A}/executions`, () => ({ items: [], nextCursor: null }))
    .on("GET", "/api/email/connections", () => w.mailboxes ?? connections())
    .on("GET", `/api/email/connections/${MAIL_CONN}/folders`, () => mailboxFolders());
  for (const tpl of templates) {
    api.on("GET", `${A}/templates/${tpl.id}/revisions`, () => [{ revision: tpl.revision, document: tpl.document, digest: tpl.digest, createdBy: `owner:${ACCOUNT_ID}`, createdAt: "2026-11-20T09:00:00.000Z" }]);
  }
  return api;
}

const open = (item: string) => renderLive(<OfficeView page="automation" item={item} tab={null} params={null} go={vi.fn()} account={authAccount()} />);
const writes = (api: ReturnType<typeof fakeApi>) => api.calls.filter((c) => c.method !== "GET");

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

describe("Automation › Event sources: a mailbox folder", () => {
  test("its card says which folder of which mailbox it watches, how Orbit Web's reading of it stands, and that it has nothing to sign", async () => {
    const troubled = emailSource({
      id: SOURCE_EMAIL_OLD,
      name: "Ops mail",
      mailbox: { ...emailSource().mailbox!, connectionId: MAIL_CONN_GOOGLE, provider: "google", mailbox: "ops@fabrikam.example", connectionState: "reauth_required", folderName: "Escalations", failures: 2, lastError: "the provider refused the sign-in", resyncs: 1, passedOver: 2, lastPassedOver: "Reading the mail that arrived: Gmail failed (500)" },
    });
    mail({ sources: [emailSource(), troubled] });
    open("sources");
    const card = await screen.findByRole("listitem", { name: "Customer mail" });
    expect(card.textContent).toContain("Mailbox folder · revision 1");
    expect(card.textContent).toContain("Mail received · up to 3 rules per event");
    expect(card.textContent).toContain("Inbox/Customers of support@contoso.example (Microsoft)");
    expect(card.textContent).toContain("Read through");
    expect(card.textContent).toContain("Mail received in Inbox/Customers of support@contoso.example from when the source was made");
    expect(card.textContent).not.toContain("/api/v1/hooks");
    expect(card.textContent).not.toContain("Its sign-in does not work");
    expect(card.textContent).not.toContain("passed over");
    // Nothing signs mail: there is no secret to replace.
    expect(within(card).queryByRole("button", { name: "Replace secret" })).toBeNull();

    const ops = screen.getByRole("listitem", { name: "Ops mail" });
    expect(ops.textContent).toContain("Escalations of ops@fabrikam.example (Google)");
    expect(ops.textContent).toContain("Its sign-in does not work: it takes no mail until a person signs in to the mailbox again");
    expect(ops.textContent).toContain("Could not read it the last 2 times: the provider refused the sign-in");
    expect(ops.textContent).toContain("lost its place 1 time(s)");
    expect(ops.textContent).toContain("2 mail(s) its provider would not give, or kept failing to give, were passed over and started nothing (the last: Reading the mail that arrived: Gmail failed (500)).");
  });

  test("a new one watches one folder of a mailbox that may be read -- never junk -- and is made with no secret to show", async () => {
    const api = mail({ sources: [eventSource()] }).on("POST", `${A}/sources`, (body) => {
      const b = body as { name: string; settings: EventSourceView["settings"] };
      return { source: emailSource({ name: b.name, settings: b.settings, eventsLastDay: 0, ignoredLastDay: 0, lastEventAt: null }), secret: null };
    });
    open("sources");
    await screen.findByRole("listitem", { name: "Help desk hook" });
    await userEvent.click(screen.getByRole("button", { name: "New source" }));
    const form = screen.getByRole("region", { name: "New event source" });
    await userEvent.type(within(form).getByRole("textbox", { name: /^Name/ }), "Customer mail");
    await userEvent.selectOptions(within(form).getByRole("combobox", { name: "Kind" }), "Mailbox folder");
    const mailbox = await within(form).findByRole("combobox", { name: /^Mailbox/ });
    // A mailbox whose sign-in does not work is not offered: its folders could not be read.
    expect(within(mailbox).getAllByRole("option").map((x) => x.textContent)).toEqual(["Choose a mailbox…", "support@contoso.example (Microsoft)"]);
    // A webhook's limits mean nothing to mail: nothing here asks for them.
    expect(within(form).queryByRole("textbox", { name: "Largest event (KB)" })).toBeNull();
    expect(within(form).getByRole("button", { name: "Create source" })).toBeDisabled();

    await userEvent.selectOptions(mailbox, "support@contoso.example (Microsoft)");
    const folder = within(form).getByRole("combobox", { name: /^Folder it watches/ });
    await within(folder).findByRole("option", { name: "Inbox/Customers" });
    expect(within(folder).getByRole("option", { name: "Junk Email (never)" })).toBeDisabled();
    // A mailbox chosen with no folder is nothing to watch: nothing to make yet.
    expect(within(form).getByRole("button", { name: "Create source" })).toBeDisabled();
    await userEvent.selectOptions(folder, "Inbox/Customers");
    await userEvent.click(within(form).getByRole("button", { name: "Create source" }));

    expect(await screen.findByRole("listitem", { name: "Customer mail" })).toBeInTheDocument();
    expect(writes(api).map((c) => c.body)).toEqual([{ name: "Customer mail", description: "", kind: "email", settings: defaultSourceSettings("email"), mailbox: { connectionId: MAIL_CONN, folderId: FOLDER_CUSTOMERS } }]);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByRole("region", { name: "New event source" })).toBeNull();
  });

  test("when the chosen mailbox's folders cannot be read, the form says why -- never that it is still reading them", async () => {
    mail({ sources: [eventSource()] }).on("GET", `/api/email/connections/${MAIL_CONN}/folders`, () => withStatus(502, { error: { code: "provider_failed", message: "Microsoft did not answer." } }));
    open("sources");
    await screen.findByRole("listitem", { name: "Help desk hook" });
    await userEvent.click(screen.getByRole("button", { name: "New source" }));
    const form = screen.getByRole("region", { name: "New event source" });
    await userEvent.selectOptions(within(form).getByRole("combobox", { name: "Kind" }), "Mailbox folder");
    await userEvent.selectOptions(await within(form).findByRole("combobox", { name: /^Mailbox/ }), "support@contoso.example (Microsoft)");
    expect(await within(form).findByText("Microsoft did not answer.")).toBeInTheDocument();
    const folder = within(form).getByRole("combobox", { name: /^Folder it watches/ });
    expect(folder).toBeDisabled();
    expect(within(folder).getAllByRole("option").map((x) => x.textContent)).toEqual(["No folder can be chosen"]);
    expect(within(form).getByRole("button", { name: "Create source" })).toBeDisabled();
  });

  test("with no mailbox that may be read, the form says where one is connected, and nothing can be made", async () => {
    const api = mail({ mailboxes: [emailConnection({ state: "reauth_required" })] });
    open("sources");
    await screen.findByRole("listitem", { name: "Help desk hook" });
    await userEvent.click(screen.getByRole("button", { name: "New source" }));
    const form = screen.getByRole("region", { name: "New event source" });
    await userEvent.type(within(form).getByRole("textbox", { name: /^Name/ }), "Customer mail");
    await userEvent.selectOptions(within(form).getByRole("combobox", { name: "Kind" }), "Mailbox folder");
    expect(await within(form).findByText(/The account has no connected mailbox that may be read/)).toBeInTheDocument();
    expect(within(form).getByRole("link", { name: "Settings → Connectors" })).toHaveAttribute("href", expect.stringContaining("settings=connectors"));
    expect(within(form).getByRole("button", { name: "Create source" })).toBeDisabled();
    expect(writes(api)).toEqual([]);
  });

  test("its folder is fixed once it is made: an edit says which one it watches and never sends a mailbox", async () => {
    const api = mail().on("PATCH", `${A}/sources/${SOURCE_EMAIL}`, (body) => emailSource({ name: (body as { name: string }).name, revision: 2, version: 2 }));
    open("sources");
    const card = await screen.findByRole("listitem", { name: "Customer mail" });
    await userEvent.click(within(card).getByRole("button", { name: "Edit" }));
    // The form takes the card's place while it is open.
    const form = screen.getByRole("region", { name: "Edit Customer mail" });
    expect(within(form).getByRole("combobox", { name: "Kind" })).toBeDisabled();
    expect(form.textContent).toContain("Watches Inbox/Customers of support@contoso.example: fixed when the source was made.");
    expect(within(form).queryByRole("combobox", { name: /^Folder it watches/ })).toBeNull();
    const name = within(form).getByRole("textbox", { name: /^Name/ });
    await userEvent.clear(name);
    await userEvent.type(name, "Customer mail (EU)");
    await userEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes(api)).toHaveLength(1));
    expect(writes(api)[0]).toMatchObject({ method: "PATCH", body: { name: "Customer mail (EU)", description: "", settings: emailSource().settings } });
    expect(writes(api)[0]?.body).not.toHaveProperty("mailbox");
    expect(writes(api)[0]?.headers["if-match"]).toBe('"1"');
    // The email kind's folder picker reads no mailbox for an edit.
    expect(api.calls.some((c) => c.path.startsWith("/api/email/"))).toBe(false);
  });
});

describe("Automation › Trigger rules: on a mailbox folder", () => {
  test("a rule on mail says its template's missions must go to one employee by name, and warns when the chosen one's go to a department", async () => {
    mail({ templates: [missionTemplate(), forAna()] });
    open("rules");
    await waitFor(() => expect(screen.getByRole("button", { name: "New rule" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "New rule" }));
    const form = screen.getByRole("region", { name: "New trigger rule" });
    await userEvent.selectOptions(within(form).getByRole("combobox", { name: /^Event source/ }), "Customer mail (Mailbox folder)");
    expect(within(form).getByRole("checkbox", { name: "MailReceived" })).toBeInTheDocument();
    // Before a template is chosen, what it needs is said.
    expect(form.textContent).toContain("Mail from this source starts work only through a template whose missions go to one employee by name, who you let read Inbox/Customers of support@contoso.example");

    await userEvent.selectOptions(within(form).getByRole("combobox", { name: /^Mission template/ }), "Support ticket");
    expect(await within(form).findByText(/This template's missions go to a department: work that mail from Inbox\/Customers of support@contoso\.example starts goes to one employee by name/)).toBeInTheDocument();

    await userEvent.selectOptions(within(form).getByRole("combobox", { name: /^Mission template/ }), "Customer reply");
    await waitFor(() => expect(within(form).queryByText(/This template's missions go to a department/)).toBeNull());
    expect(form.textContent).toContain("Mail from this source starts work only through a template whose missions go to one employee by name");

    // A webhook's rule needs nothing of the kind.
    await userEvent.selectOptions(within(form).getByRole("combobox", { name: /^Event source/ }), "Help desk hook (Webhook)");
    expect(form.textContent).not.toContain("Mail from this source");
  });

  test("a template whose missions go to the CEO is refused for mail too, and said so", async () => {
    mail({ templates: [missionTemplate({ document: templateDocument({ target: { kind: "ceo" } }) })] });
    open("rules");
    await waitFor(() => expect(screen.getByRole("button", { name: "New rule" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "New rule" }));
    const form = screen.getByRole("region", { name: "New trigger rule" });
    await userEvent.selectOptions(within(form).getByRole("combobox", { name: /^Event source/ }), "Customer mail (Mailbox folder)");
    await userEvent.selectOptions(within(form).getByRole("combobox", { name: /^Mission template/ }), "Support ticket");
    expect(await within(form).findByText(/This template's missions go to the CEO/)).toBeInTheDocument();
  });
});
