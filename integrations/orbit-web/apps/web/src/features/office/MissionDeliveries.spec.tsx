// A MISSION'S DELIVERIES (0.8.2): where the accepted result of a mission goes. Each delivery says whom it goes to, through
// which destination (at the revision it was decided for, linked to it) or that its schedule names the recipient, how far
// it got, and only the words a person may say of it as it stands -- a schedule's outside address is never offered "send
// again", since nothing of Orbit Web sends to it. Its tries and exactly what it sends are read when asked for; a person's
// word is given with a reason, on the version of the delivery read, and the mission is read again after it.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DeliveryView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { APPROVAL_DELIVERY, DEST_HOOK, DEST_PEOPLE, DELIVERY_HOOK, WEBHOOK_BODY, delivery, deliveryDetail, mailDelivery } from "../../testing/deliveryFixtures";
import { pushApp } from "../../testing/events";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { authAccount, authSession } from "../../testing/fixtures";
import { MISSION_ID, missionDetail } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { OfficeView } from "./OfficeView";

const HOOK = "https://hooks.fabrikam.example";
const RESOLVE = `/api/deliveries/${DELIVERY_HOOK}/resolve`;

// Into the support leads' Needs me, received; and to an address its schedule names, which nothing of Orbit Web sends to.
const received = (): DeliveryView =>
  delivery({
    id: "d1000000-0000-4000-8000-000000000003",
    route: "inbox",
    recipient: "lead@contoso.example",
    destination: { id: DEST_PEOPLE, name: "Support leads", kind: "inbox", revision: 1 },
    payloadDigest: null,
    state: "SENT",
    attempts: 1,
    receipt: "Needs me item 7",
    detail: null,
    nextAttemptAt: null,
  });
const outside = (): DeliveryView =>
  delivery({ id: "d1000000-0000-4000-8000-000000000004", route: "external", recipient: "partner@fabrikam.example", destination: null, payloadDigest: null, state: "PENDING_CHANNEL", attempts: 0, detail: null, nextAttemptAt: null });

function mission(deliveries: DeliveryView[] = [delivery(), mailDelivery(), received(), outside()]) {
  return fakeApi().on("GET", `/api/missions/${MISSION_ID}`, () => missionDetail({ deliveries }));
}

const show = () => renderLive(<OfficeView page="mission" item={MISSION_ID} tab="overview" go={vi.fn()} account={authAccount()} />);

const reads = (api: ReturnType<typeof fakeApi>) => api.calls.filter((c) => c.method === "GET" && c.path === `/api/missions/${MISSION_ID}`).length;

const buttonsOf = (card: HTMLElement) =>
  within(card)
    .getAllByRole("button")
    .map((b) => b.textContent);

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

describe("a mission's deliveries", () => {
  test("each says whom it goes to, through which destination at the revision decided for, how far it got, and only the words a person may say of it now", async () => {
    mission();
    show();
    const section = await screen.findByRole("region", { name: "Deliveries" });
    const hook = within(section).getByRole("listitem", { name: `Delivery to ${HOOK}` });
    expect(within(hook).getByText("Waiting to try again")).toBeInTheDocument();
    expect(within(hook).getByRole("link", { name: "Ticketing hook" })).toHaveAttribute("href", `#/office/automation/destinations/${DEST_HOOK}`);
    expect(hook.textContent).toContain("(Webhook, revision 1)");
    expect(hook.textContent).toContain("Tries: 2. Next try");
    expect(hook.textContent).toContain("The webhook answered 503: it is tried again.");
    expect(buttonsOf(hook)).toEqual(["Cancel delivery", "Tries and what it sends"]);

    const mail = within(section).getByRole("listitem", { name: "Delivery to customer@fabrikam.example" });
    expect(within(mail).getByText("Awaiting approval")).toBeInTheDocument();
    expect(mail.textContent).toContain("Not tried yet.");
    expect(mail.textContent).toContain("Sending it waits for the owner's approval of exactly what goes.");
    expect(within(mail).getByRole("link", { name: "The approval it waits for" })).toHaveAttribute("href", `#/governance/approvals/${APPROVAL_DELIVERY}`);
    expect(buttonsOf(mail)).toEqual(["Cancel delivery", "Tries and what it sends"]);

    // Received: what says so is the receiver's own receipt, and nothing more is offered.
    const inbox = within(section).getByRole("listitem", { name: "Delivery to lead@contoso.example" });
    expect(within(inbox).getByText("Received")).toBeInTheDocument();
    expect(inbox.textContent).toContain("Receipt: Needs me item 7");
    expect(buttonsOf(inbox)).toEqual(["Tries and what it sends"]);

    // An address its schedule names: nothing of Orbit Web sends to it, so it is never offered "Send again".
    const away = within(section).getByRole("listitem", { name: "Delivery to partner@fabrikam.example" });
    expect(away.textContent).toContain("To an outside address its schedule names: nothing of Orbit Web sends to it.");
    expect(away.textContent).toContain("Delivered by a person");
    expect(away.textContent).toContain("Deliver it yourself, then mark it delivered -- or cancel it.");
    expect(away.textContent).not.toMatch(/send it again/i);
    expect(buttonsOf(away)).toEqual(["Mark delivered", "Cancel delivery", "Tries and what it sends"]);
  });

  test("its tries, newest first, and exactly what it sends are read only when asked for", async () => {
    const api = mission([delivery()]).on("GET", `/api/deliveries/${DELIVERY_HOOK}`, () => deliveryDetail());
    show();
    const hook = await screen.findByRole("listitem", { name: `Delivery to ${HOOK}` });
    expect(api.calls.some((c) => c.path === `/api/deliveries/${DELIVERY_HOOK}`)).toBe(false);
    await userEvent.click(within(hook).getByRole("button", { name: "Tries and what it sends" }));
    const tries = await within(hook).findByRole("region", { name: `Tries of the delivery to ${HOOK}` });
    const lines = within(tries)
      .getAllByRole("listitem")
      .map((x) => x.textContent ?? "");
    expect(lines[0]).toMatch(/^Try 2: .*The receiver answered HTTP 503\./);
    expect(lines[1]).toMatch(/^Try 1: /);
    expect(within(tries).getByLabelText("The body it posts").textContent).toBe(WEBHOOK_BODY);
    expect(within(hook).getByRole("button", { name: "Hide tries" })).toHaveAttribute("aria-expanded", "true");
  });

  test("a person's word is given with a reason, on the version read, and the mission is read again after it", async () => {
    const api = mission([delivery()]).on("POST", RESOLVE, () => delivery({ state: "CANCELLED", version: 5, updatedAt: "2026-11-21T11:00:00.000Z" }));
    show();
    const hook = await screen.findByRole("listitem", { name: `Delivery to ${HOOK}` });
    await userEvent.click(within(hook).getByRole("button", { name: "Cancel delivery" }));
    const ask = within(hook).getByRole("region", { name: `Cancel the delivery to ${HOOK}?` });
    expect(ask.textContent).toContain("the mission stays accepted");
    expect(within(ask).getByRole("button", { name: "Cancel delivery" })).toBeDisabled();
    await userEvent.type(within(ask).getByRole("textbox", { name: /Why \(recorded with it\)/ }), "The ticketing system is retired.");
    const before = reads(api);
    await userEvent.click(within(ask).getByRole("button", { name: "Cancel delivery" }));
    await waitFor(() => expect(api.calls.some((c) => c.method === "POST")).toBe(true));
    const sent = api.calls.find((c) => c.method === "POST");
    expect(sent?.path).toBe(RESOLVE);
    expect(sent?.body).toEqual({ outcome: "cancel", reason: "The ticketing system is retired." });
    expect(sent?.headers["if-match"]).toBe('"4"');
    await waitFor(() => expect(reads(api)).toBeGreaterThan(before));
  });

  test("a word on a delivery that moved meanwhile does nothing, says so, and reads the mission again", async () => {
    const api = mission([delivery({ state: "FAILED", attempts: 10, nextAttemptAt: null, detail: "Not sent: the webhook kept answering 503." })]).on("POST", RESOLVE, () =>
      withStatus(412, { error: { code: "stale_version", message: "This delivery changed since you read it.", details: { version: 6 } } }),
    );
    show();
    const hook = await screen.findByRole("listitem", { name: `Delivery to ${HOOK}` });
    expect(buttonsOf(hook)).toEqual(["Mark delivered", "Send again", "Cancel delivery", "Tries and what it sends"]);
    await userEvent.click(within(hook).getByRole("button", { name: "Send again" }));
    const ask = within(hook).getByRole("region", { name: `Send the result to ${HOOK} again?` });
    expect(ask.textContent).toContain("The receiver may get it twice.");
    await userEvent.type(within(ask).getByRole("textbox", { name: /Why \(recorded with it\)/ }), "The receiver is back.");
    const before = reads(api);
    await userEvent.click(within(ask).getByRole("button", { name: "Send again" }));
    expect(await screen.findByText(/This delivery moved since the page read it: nothing was done\./)).toBeInTheDocument();
    expect(api.calls.find((c) => c.method === "POST")?.body).toEqual({ outcome: "resend", reason: "The receiver is back." });
    await waitFor(() => expect(reads(api)).toBeGreaterThan(before));
    expect(within(hook).queryByRole("region", { name: `Send the result to ${HOOK} again?` })).toBeNull();
  });

  test("the card says what a person's word answered at once, even when the mission cannot be read again", async () => {
    let read = 0;
    fakeApi()
      .on("GET", `/api/missions/${MISSION_ID}`, () => (++read === 1 ? missionDetail({ deliveries: [delivery()] }) : withStatus(500, { error: { code: "internal", message: "The mission could not be read." } })))
      .on("POST", RESOLVE, () => delivery({ state: "CANCELLED", version: 5, detail: "Cancelled by a person of the account: The ticketing system is retired.", nextAttemptAt: null, updatedAt: "2026-11-21T11:00:00.000Z" }));
    show();
    const hook = await screen.findByRole("listitem", { name: `Delivery to ${HOOK}` });
    await userEvent.click(within(hook).getByRole("button", { name: "Cancel delivery" }));
    const ask = within(hook).getByRole("region", { name: `Cancel the delivery to ${HOOK}?` });
    await userEvent.type(within(ask).getByRole("textbox", { name: /Why \(recorded with it\)/ }), "The ticketing system is retired.");
    await userEvent.click(within(ask).getByRole("button", { name: "Cancel delivery" }));
    expect(await within(hook).findByText("Cancelled")).toBeInTheDocument();
    expect(hook.textContent).toContain("Cancelled by a person of the account: The ticketing system is retired.");
    // The words offered are those of what it is now: a cancelled delivery may still be said delivered, or sent again.
    expect(buttonsOf(hook)).toEqual(["Mark delivered", "Send again", "Tries and what it sends"]);
  });

  test("a word asked of a delivery that moves meanwhile is not given on what it became: it closes, says so, and is asked afresh", async () => {
    let now = delivery({ state: "FAILED", attempts: 10, nextAttemptAt: null, detail: "Not sent: the webhook kept answering 503." });
    const api = fakeApi().on("GET", `/api/missions/${MISSION_ID}`, () => missionDetail({ deliveries: [now] }));
    show();
    const hook = await screen.findByRole("listitem", { name: `Delivery to ${HOOK}` });
    await userEvent.click(within(hook).getByRole("button", { name: "Send again" }));
    const ask = within(hook).getByRole("region", { name: `Send the result to ${HOOK} again?` });
    await userEvent.type(within(ask).getByRole("textbox", { name: /Why \(recorded with it\)/ }), "The receiver is back.");
    // Meanwhile somebody else sent it again, and its try may have reached the receiver: "send again" is still a word that
    // may be said of it -- but not the one this person decided on.
    now = delivery({ state: "NEEDS_RECONCILIATION", attempts: 11, nextAttemptAt: null, detail: "The webhook did not answer in time: it may have it.", version: 7, updatedAt: "2026-11-21T10:30:00.000Z" });
    pushApp("office.changed", { areas: ["missions"], missionId: MISSION_ID, version: 9 });
    expect(await within(hook).findByText("This delivery moved while you decided: nothing was done. Look at where it stands now, then decide again.")).toBeInTheDocument();
    expect(within(hook).queryByRole("region", { name: `Send the result to ${HOOK} again?` })).toBeNull();
    expect(api.calls.some((c) => c.method === "POST")).toBe(false);
    await userEvent.click(within(hook).getByRole("button", { name: "Send again" }));
    const again = within(hook).getByRole("region", { name: `Send the result to ${HOOK} again?` });
    expect(within(again).getByRole("textbox", { name: /Why \(recorded with it\)/ })).toHaveValue("");
  });

  test("a word's question takes the focus, and gives it back to the card when it closes", async () => {
    mission([delivery()]);
    show();
    const hook = await screen.findByRole("listitem", { name: `Delivery to ${HOOK}` });
    await userEvent.click(within(hook).getByRole("button", { name: "Cancel delivery" }));
    const ask = within(hook).getByRole("region", { name: `Cancel the delivery to ${HOOK}?` });
    expect(within(ask).getByRole("textbox", { name: /Why \(recorded with it\)/ })).toHaveFocus();
    await userEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(within(hook).getByRole("button", { name: "Cancel delivery" })).toHaveFocus();
  });
});
