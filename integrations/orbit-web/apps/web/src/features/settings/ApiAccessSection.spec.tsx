// SETTINGS › API ACCESS (0.8.2): each service account with its grant in words and its keys; a key's secret shown once,
// and gone from the page when it is closed; a key revoked only with a reason; a grant changed against the version read
// (a stale answer shows the current one, and says so); and what the account's systems asked, a page at a time, by
// service account, each linked to its mission or to the approval it waits for.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { EnterpriseRequestPage, IssuedApiKey, ServiceAccountView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { rememberSession } from "../../services/account";
import {
  apiKey,
  ISSUED_SECRET,
  MISSION_FROM_REQUEST,
  missionTemplate,
  requestRecord,
  REQUEST_ONE,
  SA_HELPDESK,
  SA_TICKETING,
  serviceAccount,
  TEMPLATE_INVOICE,
  TEMPLATE_TICKET,
  templateDocument,
} from "../../testing/enterpriseFixtures";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { DEPT_ACCOUNTING, DEPT_LEGAL, roster } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { ApiAccessSection } from "./ApiAccessSection";

const SA_PATH = `/api/enterprise/service-accounts/${SA_TICKETING}`;
const SECOND_KEY = "c0000000-0000-4000-8000-000000000002";
const NONE: EnterpriseRequestPage = { items: [], nextCursor: null };

// The account's office as the section reads it: one service account, a template for Accounting and one for Legal.
function office(accounts: ServiceAccountView[] = [serviceAccount()], requests: (url: URL) => EnterpriseRequestPage = () => NONE) {
  return fakeApi()
    .on("GET", "/api/enterprise/service-accounts", () => accounts)
    .on("GET", "/api/automation/templates", () => [missionTemplate(), missionTemplate({ id: TEMPLATE_INVOICE, name: "Invoice check", document: templateDocument({ target: { kind: "department", departmentId: DEPT_LEGAL } }) })])
    .on("GET", "/api/office/roster", () => roster())
    .on("GET", "/api/enterprise/requests", (_, url) => requests(url));
}

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

describe("Settings › API access", () => {
  test("a service account says its grant in words -- department, what it may do, templates, limits -- and its keys", async () => {
    office();
    renderLive(<ApiAccessSection />);
    const card = await screen.findByRole("region", { name: "Ticketing" });
    await waitFor(() => expect(card.textContent).toContain("Accounting"));
    expect(card.textContent).toContain("ask for missions · read its missions · download accepted results");
    await waitFor(() => expect(card.textContent).toContain("Support ticket"));
    expect(card.textContent).toContain("20 an hour · 5 open at once");
    expect(card.textContent).toContain("grant revision 1");
    const keys = within(card).getByRole("list", { name: "Keys" });
    expect(within(keys).getByText("orbk_c0000000")).toBeInTheDocument();
    expect(within(keys).getByText("Live")).toBeInTheDocument();
    // The ids a grant names are never what the page says.
    expect(card.textContent).not.toContain(DEPT_ACCOUNTING);
    expect(card.textContent).not.toContain(TEMPLATE_TICKET);
  });

  test("a key's secret is shown once: closing it leaves nothing of it on the page", async () => {
    const issued: IssuedApiKey = { key: apiKey({ id: SECOND_KEY, prefix: "orbk_c0000002", lastUsedAt: null }), secret: ISSUED_SECRET };
    const api = office()
      .on("POST", `${SA_PATH}/keys`, () => issued)
      .on("GET", SA_PATH, () => serviceAccount({ keys: [issued.key, apiKey()], version: 2 }));
    renderLive(<ApiAccessSection />);
    const card = await screen.findByRole("region", { name: "Ticketing" });
    await userEvent.click(within(card).getByRole("button", { name: "Issue key" }));
    expect(within(card).getByRole("radio", { name: "in 90 days" })).toBeChecked();
    await userEvent.click(within(card).getByRole("button", { name: "Issue key" }));

    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByRole("textbox", { name: "The new key" })).toHaveValue(ISSUED_SECRET);
    expect(dialog.textContent).toContain("Orbit Web keeps only its digest");
    expect(api.calls.find((c) => c.method === "POST")?.body).toEqual({ expiresInDays: 90 });

    await userEvent.click(within(dialog).getByRole("button", { name: "I stored it" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.queryByDisplayValue(ISSUED_SECRET)).toBeNull();
    expect(document.body.textContent).not.toContain(ISSUED_SECRET);
    // The service account is read again: the new key is listed by its prefix alone.
    expect(await within(card).findByText("orbk_c0000002")).toBeInTheDocument();
  });

  test("Copy says when this browser offers no clipboard, so the key -- shown once -- is copied by hand", async () => {
    const issued: IssuedApiKey = { key: apiKey({ id: SECOND_KEY, prefix: "orbk_c0000002", lastUsedAt: null }), secret: ISSUED_SECRET };
    office()
      .on("POST", `${SA_PATH}/keys`, () => issued)
      .on("GET", SA_PATH, () => serviceAccount({ keys: [issued.key, apiKey()], version: 2 }));
    const had = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    try {
      renderLive(<ApiAccessSection />);
      const card = await screen.findByRole("region", { name: "Ticketing" });
      await userEvent.click(within(card).getByRole("button", { name: "Issue key" }));
      await userEvent.click(within(card).getByRole("button", { name: "Issue key" }));
      const dialog = await screen.findByRole("alertdialog");
      await userEvent.click(within(dialog).getByRole("button", { name: "Copy" }));
      expect(await within(dialog).findByText(/This browser does not let the page copy/)).toBeInTheDocument();
      expect(within(dialog).getByRole("textbox", { name: "The new key" })).toHaveValue(ISSUED_SECRET);
    } finally {
      if (had === undefined) Reflect.deleteProperty(navigator, "clipboard");
      else Object.defineProperty(navigator, "clipboard", had);
    }
  });

  test("a key that never expires is asked for as such, and a service account at its live-key limit is issued none", async () => {
    const full = serviceAccount({ keys: [apiKey(), apiKey({ id: SECOND_KEY, prefix: "orbk_c0000002" }), apiKey({ id: "c0000000-0000-4000-8000-000000000003", prefix: "orbk_c0000003" })] });
    const api = office([serviceAccount({ keys: [] }), { ...full, id: SA_HELPDESK, name: "Help desk" }])
      .on("POST", `${SA_PATH}/keys`, (): IssuedApiKey => ({ key: apiKey({ expiresAt: null }), secret: ISSUED_SECRET }))
      .on("GET", SA_PATH, () => serviceAccount({ keys: [apiKey({ expiresAt: null })], version: 2 }));
    renderLive(<ApiAccessSection />);
    const helpdesk = await screen.findByRole("region", { name: "Help desk" });
    await userEvent.click(within(helpdesk).getByRole("button", { name: "Issue key" }));
    expect(within(helpdesk).getByText(/at most 3 live keys at once/)).toBeInTheDocument();
    expect(within(helpdesk).getByRole("button", { name: "Issue key" })).toBeDisabled();

    const ticketing = screen.getByRole("region", { name: "Ticketing" });
    expect(within(ticketing).getByText(/No key yet/)).toBeInTheDocument();
    await userEvent.click(within(ticketing).getByRole("button", { name: "Issue key" }));
    await userEvent.click(within(ticketing).getByRole("radio", { name: "never (not recommended)" }));
    await userEvent.click(within(ticketing).getByRole("button", { name: "Issue key" }));
    await screen.findByRole("alertdialog");
    expect(api.calls.find((c) => c.method === "POST")?.body).toEqual({ expiresInDays: null });
  });

  test("a key is revoked only with a reason, which is sent and kept with it", async () => {
    const revoked = apiKey({ state: "revoked", revokedAt: "2026-11-22T10:00:00.000Z", revokedBy: "owner:x", revokeReason: "Rotated after the migration" });
    const api = office()
      .on("POST", `${SA_PATH}/keys/${apiKey().id}/revoke`, () => revoked)
      .on("GET", SA_PATH, () => serviceAccount({ keys: [revoked], version: 2 }));
    renderLive(<ApiAccessSection />);
    const card = await screen.findByRole("region", { name: "Ticketing" });
    await userEvent.click(within(card).getByRole("button", { name: "Revoke key orbk_c0000000" }));
    const confirm = within(card).getByRole("region", { name: "Revoke key orbk_c0000000?" });
    const go = within(confirm).getByRole("button", { name: "Revoke key orbk_c0000000" });
    expect(go).toBeDisabled();
    await userEvent.type(within(confirm).getByRole("textbox", { name: /Why/ }), "Rotated after the migration");
    await userEvent.click(go);
    await waitFor(() => expect(api.calls.find((c) => c.method === "POST")?.body).toEqual({ reason: "Rotated after the migration" }));
    expect(await within(card).findByText("Revoked")).toBeInTheDocument();
    expect(card.textContent).toContain("Rotated after the migration");
    // A revoked key offers nothing more: it is never deleted, and never live again.
    expect(within(card).queryByRole("button", { name: /Revoke key/ })).toBeNull();
  });

  test("a grant is changed against the version read; a stale answer shows the current version, and the change is made again on it", async () => {
    let patches = 0;
    const current = serviceAccount({ version: 2, name: "Ticketing desk", grant: { ...serviceAccount().grant, revision: 2, limits: { missionsPerHour: 30, missionsPerDay: null, openMissions: 5 } } });
    const api = office()
      .on("GET", SA_PATH, () => current)
      .on("PATCH", SA_PATH, (body) => {
        patches += 1;
        if (patches === 1) return withStatus(412, { error: { code: "stale_version", message: "This service account changed since you read it: load the latest.", details: { version: 2 } } });
        const b = body as { name: string; grant: ServiceAccountView["grant"] };
        return serviceAccount({ version: 3, name: b.name, grant: { ...b.grant, revision: 3, createdBy: "owner:x", createdAt: "2026-11-22T10:00:00.000Z" } });
      });
    renderLive(<ApiAccessSection />);
    const card = await screen.findByRole("region", { name: "Ticketing" });
    await userEvent.click(within(card).getByRole("button", { name: "Edit" }));
    const form = screen.getByRole("region", { name: "Edit Ticketing" });
    const perHour = within(form).getByRole("textbox", { name: "Missions an hour" });
    expect(perHour).toHaveValue("20");
    await userEvent.clear(perHour);
    await userEvent.type(perHour, "50");
    await userEvent.click(within(form).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(patches).toBe(1));
    const first = api.calls.find((c) => c.method === "PATCH");
    expect(first?.headers["if-match"]).toBe('"1"');
    expect(first?.body).toEqual({
      name: "Ticketing",
      description: "The help desk's ticketing system",
      grant: { departmentId: DEPT_ACCOUNTING, scopes: ["missions:create", "missions:read", "artifacts:read"], templateIds: [TEMPLATE_TICKET], limits: { missionsPerHour: 50, missionsPerDay: null, openMissions: 5 } },
    });
    // What someone else changed is what the form now shows: nothing of it is overwritten unseen.
    const again = await screen.findByRole("region", { name: "Edit Ticketing desk" });
    expect(again.textContent).toContain("Someone changed this service account meanwhile");
    const now = within(again).getByRole("textbox", { name: "Missions an hour" });
    expect(now).toHaveValue("30");
    expect(within(again).getByRole("textbox", { name: /^Name/ })).toHaveValue("Ticketing desk");

    await userEvent.clear(now);
    await userEvent.type(now, "50");
    await userEvent.click(within(again).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(patches).toBe(2));
    expect(api.calls.filter((c) => c.method === "PATCH")[1]?.headers["if-match"]).toBe('"2"');
    const saved = await screen.findByRole("region", { name: "Ticketing desk" });
    expect(saved.textContent).toContain("50 an hour");
    expect(saved.textContent).toContain("grant revision 3");
  });

  test("a retired template the grant still names is said as retired -- not as another department's -- and stays when its department is chosen again", async () => {
    const api = office()
      .on("GET", "/api/automation/templates", () => [missionTemplate({ state: "retired" }), missionTemplate({ id: TEMPLATE_INVOICE, name: "Invoice check", document: templateDocument({ target: { kind: "department", departmentId: DEPT_LEGAL } }) })])
      .on("PATCH", SA_PATH, (body) => {
        const b = body as { name: string; grant: ServiceAccountView["grant"] };
        return serviceAccount({ version: 2, name: b.name, grant: { ...b.grant, revision: 2, createdBy: "owner:x", createdAt: "2026-11-22T10:00:00.000Z" } });
      });
    renderLive(<ApiAccessSection />);
    const card = await screen.findByRole("region", { name: "Ticketing" });
    await userEvent.click(within(card).getByRole("button", { name: "Edit" }));
    const form = screen.getByRole("region", { name: "Edit Ticketing" });
    const named = await within(form).findByRole("checkbox", { name: /^Support ticket/ });
    expect(named).toBeChecked();
    expect(named.closest("div")?.textContent).toContain("retired");
    expect(named.closest("div")?.textContent).not.toContain("no longer for this department");
    await userEvent.selectOptions(within(form).getByRole("combobox", { name: /Department it asks/ }), "Accounting");
    expect(within(form).getByRole("checkbox", { name: /^Support ticket/ })).toBeChecked();
    await userEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect((api.calls.find((c) => c.method === "PATCH")?.body as { grant: { templateIds: string[] } } | undefined)?.grant.templateIds).toEqual([TEMPLATE_TICKET]));
  });

  test("a new service account is offered only its department's active templates, and is sent with the grant it was given", async () => {
    const api = office([]).on("POST", "/api/enterprise/service-accounts", (body) => {
      const b = body as { name: string; description: string; grant: ServiceAccountView["grant"] };
      return serviceAccount({ id: SA_HELPDESK, name: b.name, description: b.description, keys: [], grant: { ...b.grant, revision: 1, createdBy: "owner:x", createdAt: "2026-11-22T10:00:00.000Z" } });
    });
    renderLive(<ApiAccessSection />);
    expect(await screen.findByText(/No service account yet/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "New service account" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "New service account" }));
    const form = screen.getByRole("region", { name: "New service account" });
    await userEvent.type(within(form).getByRole("textbox", { name: /^Name/ }), "Help desk");
    await userEvent.selectOptions(within(form).getByRole("combobox", { name: /Department it asks/ }), "Accounting");
    // Legal's template is not Accounting's to use.
    expect(within(form).getByRole("checkbox", { name: "Support ticket" })).toBeInTheDocument();
    expect(within(form).queryByRole("checkbox", { name: /Invoice check/ })).toBeNull();
    await userEvent.click(within(form).getByRole("checkbox", { name: "Support ticket" }));
    // Least privilege by default: reading results is a choice.
    expect(within(form).getByRole("checkbox", { name: "download accepted results" })).not.toBeChecked();
    await userEvent.type(within(form).getByRole("textbox", { name: "Missions a day" }), "0");
    expect(within(form).getByRole("button", { name: "Create" })).toBeDisabled();
    await userEvent.clear(within(form).getByRole("textbox", { name: "Missions a day" }));
    await userEvent.type(within(form).getByRole("textbox", { name: "Missions a day" }), "200");
    await userEvent.click(within(form).getByRole("button", { name: "Create" }));
    await waitFor(() =>
      expect(api.calls.find((c) => c.method === "POST")?.body).toEqual({
        name: "Help desk",
        description: "",
        grant: { departmentId: DEPT_ACCOUNTING, scopes: ["missions:create", "missions:read"], templateIds: [TEMPLATE_TICKET], limits: { missionsPerHour: null, missionsPerDay: 200, openMissions: null } },
      }),
    );
    expect(await screen.findByRole("region", { name: "Help desk" })).toBeInTheDocument();
  });

  test("what the account's systems asked is read a page at a time, by service account, each linked to its mission or to its approval", async () => {
    const waiting = requestRecord({ requestId: "4e000000-0000-4000-8000-000000000002", state: "awaiting_approval", missionId: null, queuePosition: null, externalRef: "T-101", approvalId: "apr-intake" });
    const refused = requestRecord({ requestId: "4e000000-0000-4000-8000-000000000003", state: "refused", missionId: null, queuePosition: null, externalRef: null, decisionId: "dec-1", reason: { code: "policy_denied", message: "The account's policy does not let it ask for this." } });
    const api = office([serviceAccount(), serviceAccount({ id: SA_HELPDESK, name: "Help desk", keys: [] })], (url) => {
      if (url.searchParams.get("serviceAccountId") === SA_HELPDESK) return { items: [refused], nextCursor: null };
      if (url.searchParams.get("cursor") === "c1") return { items: [waiting], nextCursor: null };
      return { items: [requestRecord()], nextCursor: "c1" };
    });
    renderLive(<ApiAccessSection />);
    const section = await screen.findByRole("region", { name: "Requests" });
    const list = await within(section).findByRole("list", { name: "Requests from your systems" });
    expect(within(list).getByText("Taken")).toBeInTheDocument();
    expect(list.textContent).toContain("reference T-100");
    expect(within(list).getByRole("link", { name: "Open its mission" })).toHaveAttribute("href", `#/office/mission/${MISSION_FROM_REQUEST}`);
    expect(api.calls.filter((c) => c.path.startsWith("/api/enterprise/requests")).map((c) => c.path)).toEqual(["/api/enterprise/requests?limit=20"]);

    await userEvent.click(within(section).getByRole("button", { name: "Show more" }));
    expect(await within(section).findByText("Waiting for your approval")).toBeInTheDocument();
    expect(within(section).getByRole("link", { name: "Decide" })).toHaveAttribute("href", "#/governance/approvals/apr-intake");
    expect(within(section).queryByRole("button", { name: "Show more" })).toBeNull();

    // Another service account is another list: nothing of the one before is shown as its.
    await userEvent.selectOptions(within(section).getByRole("combobox", { name: "Service account" }), "Help desk");
    expect(await within(section).findByText("Refused")).toBeInTheDocument();
    expect(section.textContent).toContain("The account's policy does not let it ask for this.");
    expect(within(section).queryByText("Taken")).toBeNull();
    expect(api.calls.filter((c) => c.path.startsWith("/api/enterprise/requests")).at(-1)?.path).toBe(`/api/enterprise/requests?limit=20&serviceAccountId=${SA_HELPDESK}`);
    expect(section.textContent).not.toContain(REQUEST_ONE);
  });
});
