// AUTOMATION › DESTINATIONS (0.8.2): where an accepted result is delivered outside the office. A destination says where
// it delivers -- a webhook only by its origin -- and whether the mailbox a mail goes from can send now; a new one is held
// to the API's rules before it is sent, and a webhook's signing secret is shown once (or the receiver's own is given and
// never shown back); it is turned off and on, its secret replaced and it is retired against the version read. One
// destination's page lists what went through it, by state, with each delivery's tries and exactly what it sends, and a
// person's word on one is given with a reason, on the version of it they read.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DeliveryView, DestinationView, EmailConnectionView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { OfficeGo } from "../../hooks/useHashRoute";
import { rememberSession } from "../../services/account";
import { DEST_HOOK, DEST_MAIL, DELIVERY_HOOK, MADE_SECRET, WEBHOOK_BODY, delivery, deliveryDetail, inboxDestination, mailDestination, webhookDestination } from "../../testing/deliveryFixtures";
import { emailConnection, MAIL_CONN, MAIL_CONN_GOOGLE } from "../../testing/emailFixtures";
import { pushApp } from "../../testing/events";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { authAccount, authSession } from "../../testing/fixtures";
import { MISSION_ID, officeOperations } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { OfficeView } from "./OfficeView";

const A = "/api/automation/destinations";
const GIVEN = `receiver-own-${"s".repeat(32)}`;

interface World {
  destinations?: DestinationView[];
  deliveries?: DeliveryView[];
  connections?: EmailConnectionView[];
}

// An account with a ticketing webhook, the support leads' Needs me and a customer mail, the mailboxes it has connected,
// and the deliveries made -- each listed as the API lists it (destinations by name; deliveries by destination and state).
function world(w: World = {}) {
  const deliveries = w.deliveries ?? [delivery(), delivery({ id: "d1000000-0000-4000-8000-000000000009", state: "FAILED", attempts: 10, detail: "Not sent: the webhook kept answering 503.", nextAttemptAt: null, version: 12 })];
  return fakeApi()
    .on("GET", A, () => w.destinations ?? [mailDestination(), inboxDestination(), webhookDestination()])
    .on("GET", `${A}/${DEST_HOOK}`, () => (w.destinations ?? [webhookDestination()]).find((x) => x.id === DEST_HOOK))
    .on("GET", `${A}/${DEST_HOOK}/revisions`, () => [{ revision: 1, settings: webhookDestination().settings, createdBy: "owner", createdAt: "2026-11-20T09:00:00.000Z" }])
    .on("GET", "/api/email/connections", () => w.connections ?? [emailConnection({ canSend: true }), emailConnection({ id: MAIL_CONN_GOOGLE, provider: "google", mailbox: "sales@contoso.example", canSend: false })])
    .on("GET", "/api/office/operations", () => officeOperations())
    .on("GET", "/api/deliveries", (_, url) => {
      const destination = url.searchParams.get("destinationId");
      const state = url.searchParams.get("state");
      return { items: deliveries.filter((x) => (destination === null || x.destination?.id === destination) && (state === null || x.state === state)), nextCursor: null };
    })
    .on("GET", /^\/api\/deliveries\/[^/]+$/, (_, url) => deliveryDetail(deliveries.find((x) => url.pathname.endsWith(x.id)) ?? delivery()));
}

const open = (tab: string | null = null, go: OfficeGo = vi.fn()) => renderLive(<OfficeView page="automation" item="destinations" tab={tab} params={null} go={go} account={authAccount()} />);

const writes = (api: ReturnType<typeof fakeApi>) => api.calls.filter((c) => c.method !== "GET");

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

describe("Automation › Destinations", () => {
  test("each destination says where it delivers -- a webhook only by its origin -- and a mailbox that cannot send now says so", async () => {
    world({ destinations: [mailDestination({ settings: { ...mailDestination().settings, connectionState: "reauth_required" } as DestinationView["settings"] }), inboxDestination(), webhookDestination()] });
    open();
    expect(screen.getByRole("heading", { name: "Office · Automation · Destinations" })).toBeInTheDocument();
    const hook = await screen.findByRole("listitem", { name: "Ticketing hook" });
    expect(hook.textContent).toContain("Webhook · revision 1");
    expect(hook.textContent).toContain("Posted to https://hooks.fabrikam.example (the rest of its address is kept sealed).");
    expect(hook.textContent).toContain("Signing secret");
    expect(within(hook).getByText("On")).toBeInTheDocument();
    expect(within(hook).getByRole("link", { name: "Ticketing hook" })).toHaveAttribute("href", `#/office/automation/destinations/${DEST_HOOK}`);
    expect(screen.getByRole("listitem", { name: "Support leads" }).textContent).toContain("Into the Needs me of lead@contoso.example.");
    const mail = screen.getByRole("listitem", { name: "Customer mail" });
    expect(mail.textContent).toContain("Mailed from support@contoso.example to customer@fabrikam.example.");
    expect(mail.textContent).toContain("Its mailbox waits for someone to sign in to it again");
    // Only a webhook has a secret to replace.
    expect(within(mail).queryByRole("button", { name: "Replace secret" })).toBeNull();
    expect(within(hook).getByRole("button", { name: "Replace secret" })).toBeInTheDocument();
  });

  test("a new webhook is held to the API's rules before it is sent; its signing secret is shown once, and closing it leaves nothing of it", async () => {
    const api = world().on("POST", A, (body) => {
      const b = body as { name: string; description: string };
      return { destination: webhookDestination({ id: "de000000-0000-4000-8000-00000000000a", name: b.name, description: b.description, settings: { kind: "webhook", origin: "https://ops.fabrikam.example", private: false } }), secret: MADE_SECRET };
    });
    open();
    await screen.findByRole("listitem", { name: "Ticketing hook" });
    await userEvent.click(screen.getByRole("button", { name: "New destination" }));
    const form = screen.getByRole("region", { name: "New destination" });
    await userEvent.type(within(form).getByRole("textbox", { name: /^Name/ }), "Ops hook");
    await userEvent.selectOptions(within(form).getByRole("combobox", { name: "Kind" }), "Webhook");
    expect(form.textContent).toContain("Orbit Web makes its signing secret when you create it, and shows it once.");
    const address = within(form).getByRole("textbox", { name: /^Address/ });
    await userEvent.type(address, "http://ops.fabrikam.example/orbit");
    await userEvent.click(within(form).getByRole("button", { name: "Create destination" }));
    expect(await within(form).findByText(/settings\.url must be an https address/)).toBeInTheDocument();
    expect(writes(api)).toEqual([]);

    await userEvent.clear(address);
    await userEvent.type(address, "https://ops.fabrikam.example/orbit");
    await userEvent.click(within(form).getByRole("button", { name: "Create destination" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(writes(api).map((c) => c.body)).toEqual([{ name: "Ops hook", description: "", settings: { kind: "webhook", url: "https://ops.fabrikam.example/orbit", private: false } }]);
    expect(dialog.textContent).toContain("Signing secret of Ops hook");
    expect(within(dialog).getByRole("textbox", { name: "Signing secret" })).toHaveValue(MADE_SECRET);
    expect(dialog.textContent).toContain("shows it only this once");
    await userEvent.click(within(dialog).getByRole("button", { name: "I have copied it" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(document.body.textContent).not.toContain(MADE_SECRET);
    expect(screen.queryByDisplayValue(MADE_SECRET)).toBeNull();
    // It takes its place among the others by name.
    const names = within(screen.getByRole("list", { name: "Destinations" }))
      .getAllByRole("listitem")
      .map((li) => li.getAttribute("aria-label"));
    expect(names).toEqual(["Customer mail", "Ops hook", "Support leads", "Ticketing hook"]);
  });

  test("a receiver's own secret goes with a new webhook, is held to its rules first, and is never shown back", async () => {
    const api = world().on("POST", A, () => ({ destination: webhookDestination({ id: "de000000-0000-4000-8000-00000000000b", name: "Peer Orbit" }), secret: null }));
    open();
    await screen.findByRole("listitem", { name: "Ticketing hook" });
    await userEvent.click(screen.getByRole("button", { name: "New destination" }));
    const form = screen.getByRole("region", { name: "New destination" });
    await userEvent.type(within(form).getByRole("textbox", { name: /^Name/ }), "Peer Orbit");
    await userEvent.selectOptions(within(form).getByRole("combobox", { name: "Kind" }), "Webhook");
    await userEvent.type(within(form).getByRole("textbox", { name: /^Address/ }), "https://peer.fabrikam.example/api/v1/hooks/x");
    await userEvent.click(within(form).getByRole("checkbox", { name: "Use a secret the receiver gave" }));
    const given = within(form).getByLabelText(/The receiver's secret/);
    expect(given).toHaveAttribute("type", "password");
    await userEvent.type(given, "too short");
    expect(within(form).getByText("32 to 256 printable characters, without spaces.")).toBeInTheDocument();
    await userEvent.click(within(form).getByRole("button", { name: "Create destination" }));
    expect(await within(form).findByText(/secret must be 32-256 printable characters/)).toBeInTheDocument();
    expect(writes(api)).toEqual([]);

    await userEvent.clear(given);
    await userEvent.type(given, GIVEN);
    await userEvent.click(within(form).getByRole("button", { name: "Create destination" }));
    await screen.findByRole("listitem", { name: "Peer Orbit" });
    expect(writes(api).map((c) => c.body)).toEqual([{ name: "Peer Orbit", description: "", settings: { kind: "webhook", url: "https://peer.fabrikam.example/api/v1/hooks/x", private: false }, secret: GIVEN }]);
    // Nothing shows it back: no dialog, and no field holds it any more.
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByDisplayValue(GIVEN)).toBeNull();
  });

  test("a mail goes only from a connected mailbox that may send; the form says where to connect one when none may", async () => {
    const api = world().on("POST", A, (body) => ({ destination: mailDestination({ id: "de000000-0000-4000-8000-00000000000c", name: (body as { name: string }).name, revision: 1, version: 1 }), secret: null }));
    open();
    await screen.findByRole("listitem", { name: "Ticketing hook" });
    await userEvent.click(screen.getByRole("button", { name: "New destination" }));
    const form = screen.getByRole("region", { name: "New destination" });
    await userEvent.type(within(form).getByRole("textbox", { name: /^Name/ }), "Answers by mail");
    await userEvent.selectOptions(within(form).getByRole("combobox", { name: "Kind" }), "Mail");
    const from = await within(form).findByRole("combobox", { name: /Send from/ });
    // The mailbox that may not send is not offered.
    expect(within(from).getAllByRole("option").map((x) => x.textContent)).toEqual(["Choose a mailbox", "support@contoso.example (Microsoft)"]);
    await userEvent.selectOptions(from, "support@contoso.example (Microsoft)");
    await userEvent.type(within(form).getByRole("textbox", { name: /^Recipients/ }), "customer@fabrikam.example\nCUSTOMER@fabrikam.example\n@fabrikam.example");
    await userEvent.click(within(form).getByRole("button", { name: "Create destination" }));
    expect(await within(form).findByText(/"@fabrikam.example" is not an email address/)).toBeInTheDocument();
    expect(writes(api)).toEqual([]);
    const recipients = within(form).getByRole("textbox", { name: /^Recipients/ });
    await userEvent.clear(recipients);
    await userEvent.type(recipients, "customer@fabrikam.example, CUSTOMER@fabrikam.example");
    await userEvent.click(within(form).getByRole("button", { name: "Create destination" }));
    await screen.findByRole("listitem", { name: "Answers by mail" });
    expect(writes(api).map((c) => c.body)).toEqual([{ name: "Answers by mail", description: "", settings: { kind: "email", connectionId: MAIL_CONN, recipients: ["customer@fabrikam.example"] } }]);
  });

  test("with no mailbox that may send, a mail destination's form says where one is connected -- and offers one once it is", async () => {
    let connections = [emailConnection({ canSend: false })];
    world({ connections }).on("GET", "/api/email/connections", () => connections);
    open();
    await screen.findByRole("listitem", { name: "Ticketing hook" });
    await userEvent.click(screen.getByRole("button", { name: "New destination" }));
    const form = screen.getByRole("region", { name: "New destination" });
    await userEvent.selectOptions(within(form).getByRole("combobox", { name: "Kind" }), "Mail");
    expect(await within(form).findByText(/No connected mailbox may send yet/)).toBeInTheDocument();
    expect(within(form).getByRole("link", { name: "Settings → Connectors" })).toHaveAttribute("href", expect.stringContaining("settings=connectors"));
    // Sending allowed in Settings meanwhile: the form reads the mailboxes again.
    connections = [emailConnection({ canSend: true })];
    pushApp("office.changed", { areas: ["email"], missionId: null, version: 9 });
    const from = await within(form).findByRole("combobox", { name: /Send from/ });
    expect(within(from).getAllByRole("option").map((x) => x.textContent)).toEqual(["Choose a mailbox", "support@contoso.example (Microsoft)"]);
  });

  test("turning a destination off and on and replacing its secret are made against the version read; retiring asks first", async () => {
    let version = 1;
    const ONE = `${A}/${DEST_HOOK}`;
    let rotations = 0;
    const api = world()
      .on("PATCH", ONE, (body) => {
        version += 1;
        return webhookDestination({ state: (body as { state: DestinationView["state"] }).state, version });
      })
      .on("POST", `${ONE}/secret`, () => {
        version += 1;
        rotations += 1;
        // The first replacement is the receiver's own (never shown back); the second one Orbit Web makes (shown once).
        const d = webhookDestination({ version, secretSetAt: "2026-11-21T09:00:00.000Z", previousSecretUntil: new Date(Date.now() + 24 * 3_600_000).toISOString() });
        return { destination: d, secret: rotations === 1 ? null : MADE_SECRET };
      });
    open();
    const card = await screen.findByRole("listitem", { name: "Ticketing hook" });
    await userEvent.click(within(card).getByRole("button", { name: "Turn off" }));
    expect(await within(card).findByText("Off")).toBeInTheDocument();
    expect(card.textContent).toContain("Turned off: what would go through it now fails, saying why.");
    await userEvent.click(within(card).getByRole("button", { name: "Turn on" }));
    await within(card).findByRole("button", { name: "Turn off" });
    expect(writes(api).map((c) => [c.body, c.headers["if-match"]])).toEqual([
      [{ state: "disabled" }, '"1"'],
      [{ state: "enabled" }, '"2"'],
    ]);

    await userEvent.click(within(card).getByRole("button", { name: "Replace secret" }));
    let rotate = within(card).getByRole("region", { name: "Replace the signing secret of Ticketing hook" });
    const hours = within(rotate).getByRole("textbox", { name: /Keep signing with the old secret too/ });
    expect(hours).toHaveValue("24");
    await userEvent.clear(hours);
    await userEvent.type(hours, "169");
    expect(within(rotate).getByText("A whole number of hours, 0 to 168.")).toBeInTheDocument();
    expect(within(rotate).getByRole("button", { name: "Replace secret" })).toBeDisabled();
    await userEvent.clear(hours);
    await userEvent.type(hours, "12");
    await userEvent.click(within(rotate).getByRole("checkbox", { name: "Use a secret the receiver gave" }));
    await userEvent.type(within(rotate).getByLabelText(/The receiver's secret/), GIVEN);
    await userEvent.click(within(rotate).getByRole("button", { name: "Replace secret" }));
    expect(await within(card).findByText(/The secret you gave signs what goes from now on/)).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(writes(api)[2]).toMatchObject({ method: "POST", path: `${ONE}/secret`, body: { keepPreviousHours: 12, secret: GIVEN } });
    expect(card.textContent).toContain("The one it replaced still signs beside it until");

    await userEvent.click(within(card).getByRole("button", { name: "Replace secret" }));
    rotate = within(card).getByRole("region", { name: "Replace the signing secret of Ticketing hook" });
    await userEvent.click(within(rotate).getByRole("button", { name: "Replace secret" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByRole("textbox", { name: "Signing secret" })).toHaveValue(MADE_SECRET);
    expect(writes(api)[3]).toMatchObject({ method: "POST", body: { keepPreviousHours: 24 } });
    await userEvent.click(within(dialog).getByRole("button", { name: "I have copied it" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(document.body.textContent).not.toContain(MADE_SECRET);
    expect(document.body.textContent).not.toContain(GIVEN);

    await userEvent.click(within(card).getByRole("button", { name: "Retire" }));
    const confirm = within(card).getByRole("region", { name: "Retire Ticketing hook?" });
    expect(confirm.textContent).toContain("Nothing is delivered to a retired destination again, for ever.");
    expect(writes(api)).toHaveLength(4);
    await userEvent.click(within(confirm).getByRole("button", { name: "Retire Ticketing hook" }));
    expect(await within(card).findByText("Retired")).toBeInTheDocument();
    expect(writes(api)[4]).toMatchObject({ method: "PATCH", body: { state: "retired" }, headers: { "if-match": '"5"' } });
    // A retired destination is done with: nothing on it is changed again.
    for (const name of ["Edit", "Turn on", "Turn off", "Replace secret", "Retire"]) expect(within(card).queryByRole("button", { name })).toBeNull();
  });

  test("an edit leaves a webhook's address out when it is left empty; one against a version that moved reads the destination again", async () => {
    let reads = 0;
    const api = world()
      .on("GET", `${A}/${DEST_HOOK}`, () => {
        reads += 1;
        return webhookDestination({ name: "Ticketing hook", revision: 2, version: 2 });
      })
      .on("PATCH", `${A}/${DEST_HOOK}`, (_, url) => (writes(api).length === 1 ? withStatus(412, { error: { code: "stale_version", message: "This destination changed since you read it: load the latest.", details: { version: 2, path: url.pathname } } }) : webhookDestination({ name: "Tickets", revision: 2, version: 3 })));
    open();
    const card = await screen.findByRole("listitem", { name: "Ticketing hook" });
    await userEvent.click(within(card).getByRole("button", { name: "Edit" }));
    let form = screen.getByRole("region", { name: "Edit Ticketing hook" });
    expect(form.textContent).toContain("Leave it empty to keep the address it has, at https://hooks.fabrikam.example");
    expect(within(form).getByRole("combobox", { name: "Kind" })).toBeDisabled();
    const name = within(form).getByRole("textbox", { name: /^Name/ });
    await userEvent.clear(name);
    await userEvent.type(name, "Tickets");
    await userEvent.click(within(form).getByRole("button", { name: "Save" }));
    // It moved meanwhile: nothing was changed, the form now holds the destination as it is.
    expect(await within(form).findByText("This destination changed since the page read it: nothing was done. Read it again and try again.")).toBeInTheDocument();
    expect(reads).toBe(1);
    form = screen.getByRole("region", { name: "Edit Ticketing hook" });
    expect(within(form).getByRole("textbox", { name: /^Name/ })).toHaveValue("Ticketing hook");
    await userEvent.clear(within(form).getByRole("textbox", { name: /^Name/ }));
    await userEvent.type(within(form).getByRole("textbox", { name: /^Name/ }), "Tickets");
    await userEvent.click(within(form).getByRole("button", { name: "Save" }));
    await screen.findByRole("listitem", { name: "Tickets" });
    expect(writes(api).map((c) => [c.body, c.headers["if-match"]])).toEqual([
      [{ name: "Tickets", description: "Posts each accepted answer to the ticketing system.", settings: { kind: "webhook", private: false } }, '"1"'],
      [{ name: "Tickets", description: "Posts each accepted answer to the ticketing system.", settings: { kind: "webhook", private: false } }, '"2"'],
    ]);
  });
});

describe("One destination's deliveries", () => {
  test("its page lists what went through it, newest first, each with whom it went to, its state and the mission it carries", async () => {
    const go = vi.fn();
    world();
    open(DEST_HOOK, go);
    const card = await screen.findByRole("listitem", { name: "Ticketing hook" });
    // Its own page: its name is no link to itself.
    expect(within(card).queryByRole("link", { name: "Ticketing hook" })).toBeNull();
    expect(screen.getByRole("link", { name: "All destinations" })).toHaveAttribute("href", "#/office/automation/destinations");
    const list = await screen.findByRole("list", { name: "Deliveries through this destination" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain("Waiting to try again");
    expect(items[0]?.textContent).toContain("Tries: 2. Next try");
    expect(items[0]?.textContent).toContain("The webhook answered 503: it is tried again.");
    expect(within(items[0] as HTMLElement).getByRole("link", { name: "Answer ticket 4471" })).toHaveAttribute("href", `#/office/mission/${MISSION_ID}`);
    // What may be said of it as it stands: a delivery waiting to try again can only be cancelled.
    expect(within(items[0] as HTMLElement).getAllByRole("button").map((b) => b.textContent)).toEqual(["Cancel delivery", "Tries and what it sends"]);
    expect(items[1]?.textContent).toContain("Failed");
    expect(within(items[1] as HTMLElement).getAllByRole("button").map((b) => b.textContent)).toEqual(["Mark delivered", "Send again", "Cancel delivery", "Tries and what it sends"]);
  });

  test("its deliveries are filtered by state, and another state is another list read anew", async () => {
    const api = world();
    open(DEST_HOOK);
    await screen.findByRole("list", { name: "Deliveries through this destination" });
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "State" }), "Failed");
    await waitFor(() => expect(within(screen.getByRole("list", { name: "Deliveries through this destination" })).getAllByRole("listitem")).toHaveLength(1));
    expect(api.calls.filter((c) => c.path.startsWith("/api/deliveries?")).map((c) => c.path)).toEqual([`/api/deliveries?destinationId=${DEST_HOOK}`, `/api/deliveries?destinationId=${DEST_HOOK}&state=FAILED`]);
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "State" }), "Received");
    expect(await screen.findByText("No delivery in this state.")).toBeInTheDocument();
    // A delivery being made is not a state a person filters by.
    expect(within(screen.getByRole("combobox", { name: "State" })).queryByRole("option", { name: "Being made" })).toBeNull();
  });

  test("its tries and exactly what it sends are read when asked for", async () => {
    const api = world();
    open(DEST_HOOK);
    const list = await screen.findByRole("list", { name: "Deliveries through this destination" });
    const first = within(list).getAllByRole("listitem")[0] as HTMLElement;
    expect(api.calls.some((c) => c.path === `/api/deliveries/${DELIVERY_HOOK}`)).toBe(false);
    await userEvent.click(within(first).getByRole("button", { name: "Tries and what it sends" }));
    const tries = await within(first).findByRole("region", { name: "Tries of the delivery to https://hooks.fabrikam.example" });
    expect(tries.textContent).toContain("Try 2: it did not reach the receiver, started");
    expect(tries.textContent).toContain("The receiver answered HTTP 503.");
    expect(within(tries).getByLabelText("The body it posts").textContent).toBe(WEBHOOK_BODY);
  });

  test("a person's word on a delivery waits for its reason and is given on the version read; the answer shows until the list catches up", async () => {
    const failed = delivery({ id: "d1000000-0000-4000-8000-000000000009", state: "FAILED", attempts: 10, detail: "Not sent: the webhook kept answering 503.", nextAttemptAt: null, version: 12 });
    const api = world({ deliveries: [failed] }).on("POST", `/api/deliveries/${failed.id}/resolve`, (body) => ({ ...failed, state: "READY", detail: null, version: 13, updatedAt: "2026-11-21T11:00:00.000Z", reason: (body as { reason: string }).reason }));
    open(DEST_HOOK);
    const list = await screen.findByRole("list", { name: "Deliveries through this destination" });
    const item = within(list).getByRole("listitem");
    await userEvent.click(within(item).getByRole("button", { name: "Send again" }));
    const confirm = within(item).getByRole("region", { name: "Send the result to https://hooks.fabrikam.example again?" });
    expect(confirm.textContent).toContain("The receiver may get it twice.");
    const go = within(confirm).getByRole("button", { name: "Send again" });
    expect(go).toBeDisabled();
    await userEvent.type(within(confirm).getByRole("textbox", { name: /Why/ }), "  The receiver is back up ");
    await userEvent.click(go);
    expect(await within(item).findByText("Ready to send")).toBeInTheDocument();
    expect(writes(api)).toMatchObject([{ method: "POST", path: `/api/deliveries/${failed.id}/resolve`, body: { outcome: "resend", reason: "The receiver is back up" }, headers: { "if-match": '"12"' } }]);
    // The words offered follow the state it is in now.
    expect(within(item).queryByRole("button", { name: "Send again" })).toBeNull();
    expect(within(item).getByRole("button", { name: "Cancel delivery" })).toBeInTheDocument();
  });

  test("a word on a delivery that moved meanwhile does nothing: the page says so and reads the list again", async () => {
    let reads = 0;
    const api = world()
      .on("GET", "/api/deliveries", () => {
        reads += 1;
        return { items: [delivery({ state: reads === 1 ? "RETRY_WAIT" : "SENT", receipt: reads === 1 ? null : "HTTP 202", version: reads === 1 ? 4 : 6 })], nextCursor: null };
      })
      .on("POST", `/api/deliveries/${DELIVERY_HOOK}/resolve`, () => withStatus(412, { error: { code: "stale_version", message: "This delivery changed since you read it: load the latest.", details: { version: 6 } } }));
    open(DEST_HOOK);
    const list = await screen.findByRole("list", { name: "Deliveries through this destination" });
    let item = within(list).getByRole("listitem");
    await userEvent.click(within(item).getByRole("button", { name: "Cancel delivery" }));
    const confirm = within(item).getByRole("region", { name: "Cancel the delivery to https://hooks.fabrikam.example?" });
    await userEvent.type(within(confirm).getByRole("textbox", { name: /Why/ }), "Not needed any more");
    await userEvent.click(within(confirm).getByRole("button", { name: "Cancel delivery" }));
    await waitFor(() => expect(reads).toBe(2));
    item = within(await screen.findByRole("list", { name: "Deliveries through this destination" })).getByRole("listitem");
    expect(await within(item).findByText("Received")).toBeInTheDocument();
    expect(item.textContent).toContain("Receipt: HTTP 202");
    expect(writes(api)).toHaveLength(1);
    expect(screen.getByText("This delivery moved since the page read it: nothing was done. It has been read again.")).toBeInTheDocument();
  });

  test("a destination that is not the account's says so, and leads back to all of them", async () => {
    world().on("GET", `${A}/${DEST_MAIL}`, () => withStatus(404, { error: { code: "not_found", message: "The destination was not found." } }));
    open(DEST_MAIL);
    expect(await screen.findByText("No such destination in this account.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "All destinations" })).toHaveAttribute("href", "#/office/automation/destinations");
  });
});
