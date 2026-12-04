// AUTOMATION › TEMPLATES (0.8.2): Automation holds its schedules and its templates, each at its own address; a template
// says in words what its mission is, who does it, what a request fills in and which service accounts may use it; a new one
// is held to the API's own rules before it is sent; a change is made against the version read (a stale answer shows the
// current one); retiring asks first; its revisions are listed; and one template has a page of its own.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { MissionTemplateRevisionView, MissionTemplateView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { missionTemplate, serviceAccount, TEMPLATE_INVOICE, TEMPLATE_TICKET, templateDocument } from "../../testing/enterpriseFixtures";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { authAccount, authSession } from "../../testing/fixtures";
import { DEPT_LEGAL, officeOperations } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { OfficeView } from "./OfficeView";

const DESTINATION = "7a1c2b3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

const ONE = `/api/automation/templates/${TEMPLATE_TICKET}`;

function office(templates: MissionTemplateView[] = [missionTemplate()]) {
  return fakeApi()
    .on("GET", "/api/automation/templates", () => templates)
    .on("GET", "/api/office/operations", () => officeOperations())
    .on("GET", "/api/enterprise/service-accounts", () => [serviceAccount()]);
}

const open = (item = "templates", tab: string | null = null, go = vi.fn()) => renderLive(<OfficeView page="automation" item={item} tab={tab} go={go} account={authAccount()} />);

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

describe("Automation › Templates", () => {
  test("Automation holds schedules and templates, each its own place; a template says its mission, who does it, what a request fills in and who may use it", async () => {
    office();
    const go = vi.fn();
    open("templates", null, go);
    expect(screen.getByRole("heading", { name: "Office · Automation · Templates" })).toBeInTheDocument();
    const places = screen.getByRole("navigation", { name: "Automation" });
    expect(within(places).getByRole("button", { name: "Templates" })).toHaveAttribute("aria-current", "page");
    await userEvent.click(within(places).getByRole("button", { name: "Schedules" }));
    expect(go).toHaveBeenCalledWith("automation", "schedules");

    const card = await screen.findByRole("listitem", { name: "Support ticket" });
    expect(card.textContent).toContain("Answer a support ticket");
    await waitFor(() => expect(card.textContent).toContain("Accounting (its manager in office)"));
    expect(card.textContent).toContain("ticket — text, required, at most 500 characters (The ticket's text)");
    expect(card.textContent).toContain("severity — whole number, optional, 1 to 5");
    expect(card.textContent).toContain("report.md");
    expect(card.textContent).toContain("priority 5 · due 24 hours after it is made");
    await waitFor(() => expect(card.textContent).toContain("Ticketing"));
    expect(within(card).getByText("Active")).toBeInTheDocument();
    expect(within(card).getByRole("link", { name: "Support ticket" })).toHaveAttribute("href", `#/office/automation/templates/${TEMPLATE_TICKET}`);
  });

  test("a new template is held to the API's rules before it is sent, then sent as the document the API keeps", async () => {
    const api = office([]).on("POST", "/api/automation/templates", (body) => {
      const b = body as { name: string; document: MissionTemplateView["document"] };
      return missionTemplate({ id: TEMPLATE_INVOICE, name: b.name, document: b.document });
    });
    open();
    expect(await screen.findByText("No template yet")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "New template" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "New template" }));
    const form = screen.getByRole("region", { name: "New template" });
    await userEvent.type(within(form).getByRole("textbox", { name: /^Name/ }), "Invoice check");
    await userEvent.type(within(form).getByRole("textbox", { name: /^Mission title/ }), "Check an invoice");
    await userEvent.type(within(form).getByRole("textbox", { name: /^Goal/ }), "Check the invoice in /input/request.json against the contract.");
    await userEvent.selectOptions(within(form).getByRole("combobox", { name: /Who does it/ }), "Legal");
    await userEvent.type(within(form).getByRole("textbox", { name: /Files it hands in/ }), "check.md");
    await userEvent.type(within(form).getByRole("textbox", { name: /Accepted when/ }), "Every line is checked");
    await userEvent.click(within(form).getByRole("button", { name: "Add a field" }));
    const field = within(form).getByRole("group", { name: "Field 1" });
    await userEvent.type(within(field).getByRole("textbox", { name: /Field name/ }), "1amount");
    await userEvent.selectOptions(within(field).getByRole("combobox", { name: "Type" }), "number");
    await userEvent.type(within(field).getByRole("textbox", { name: "Smallest" }), "0");
    await userEvent.click(within(field).getByRole("checkbox", { name: "Required" }));

    // A name the API would refuse is said here, and nothing is sent.
    await userEvent.click(within(form).getByRole("button", { name: "Create template" }));
    expect(await within(form).findByText(/a field's name is a letter/)).toBeInTheDocument();
    expect(api.calls.some((c) => c.method === "POST")).toBe(false);

    await userEvent.clear(within(field).getByRole("textbox", { name: /Field name/ }));
    await userEvent.type(within(field).getByRole("textbox", { name: /Field name/ }), "amount");
    await userEvent.click(within(form).getByRole("button", { name: "Create template" }));
    await waitFor(() =>
      expect(api.calls.find((c) => c.method === "POST")?.body).toEqual({
        name: "Invoice check",
        document: {
          title: "Check an invoice",
          goal: "Check the invoice in /input/request.json against the contract.",
          target: { kind: "department", departmentId: DEPT_LEGAL },
          deliverables: [{ name: "check.md", required: true }],
          acceptanceCriteria: ["Every line is checked"],
          priority: 5,
          deadlineHours: null,
          workspaceId: null,
          sourceRevisionIds: [],
          destinationIds: [],
          inputSchema: { type: "object", properties: { amount: { type: "number", minimum: 0 } }, required: ["amount"], additionalProperties: false },
        },
      }),
    );
    expect(await screen.findByRole("listitem", { name: "Invoice check" })).toBeInTheDocument();
  });

  test("a change is saved against the version read; a stale answer shows the current version, and the change is made again on it", async () => {
    let patches = 0;
    const current = missionTemplate({ name: "Support ticket (EU)", version: 2, revision: 2, document: templateDocument({ title: "Answer an EU support ticket" }) });
    const api = office()
      .on("GET", ONE, () => current)
      .on("PATCH", ONE, (body) => {
        patches += 1;
        if (patches === 1) return withStatus(412, { error: { code: "stale_version", message: "This template changed since you read it: load the latest.", details: { version: 2 } } });
        const b = body as { name: string; document: MissionTemplateView["document"] };
        return missionTemplate({ name: b.name, document: b.document, version: 3, revision: 3 });
      });
    open();
    const card = await screen.findByRole("listitem", { name: "Support ticket" });
    await userEvent.click(within(card).getByRole("button", { name: "Edit" }));
    const form = screen.getByRole("region", { name: "Edit Support ticket" });
    // Its fields come back as they are, to be changed.
    expect(within(within(form).getByRole("group", { name: "Field 1" })).getByRole("textbox", { name: /Field name/ })).toHaveValue("ticket");
    await userEvent.clear(within(form).getByRole("textbox", { name: /^Mission title/ }));
    await userEvent.type(within(form).getByRole("textbox", { name: /^Mission title/ }), "Answer a ticket today");
    await userEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(patches).toBe(1));
    expect(api.calls.find((c) => c.method === "PATCH")?.headers["if-match"]).toBe('"1"');

    const again = await screen.findByRole("region", { name: "Edit Support ticket (EU)" });
    expect(again.textContent).toContain("Someone changed this template meanwhile");
    expect(within(again).getByRole("textbox", { name: /^Mission title/ })).toHaveValue("Answer an EU support ticket");
    await userEvent.clear(within(again).getByRole("textbox", { name: /^Mission title/ }));
    await userEvent.type(within(again).getByRole("textbox", { name: /^Mission title/ }), "Answer a ticket today");
    await userEvent.click(within(again).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(patches).toBe(2));
    const second = api.calls.filter((c) => c.method === "PATCH")[1];
    expect(second?.headers["if-match"]).toBe('"2"');
    expect((second?.body as { name: string; document: { title: string } }).document.title).toBe("Answer a ticket today");
    expect((second?.body as { name: string }).name).toBe("Support ticket (EU)");
    const saved = await screen.findByRole("listitem", { name: "Support ticket (EU)" });
    expect(saved.textContent).toContain("revision 3");
  });

  test("a change keeps what the form does not change: an optional file stays optional, an allowed value with a comma stays whole, and where its results are delivered stays as it was", async () => {
    const tp = missionTemplate({
      document: templateDocument({
        deliverables: [
          { name: "report.md", required: true },
          { name: "draft.md", required: false },
        ],
        inputSchema: { type: "object", properties: { terms: { type: "string", enum: ["Net 30, EOM", "Net 60"] } }, required: ["terms"], additionalProperties: false },
        destinationIds: [DESTINATION],
      }),
    });
    const api = office([tp]).on("PATCH", ONE, (body) => {
      const b = body as { name: string; document: MissionTemplateView["document"] };
      return missionTemplate({ name: b.name, document: b.document, version: 2, revision: 2 });
    });
    open();
    const card = await screen.findByRole("listitem", { name: "Support ticket" });
    expect(card.textContent).toContain("report.md, draft.md (optional)");
    await userEvent.click(within(card).getByRole("button", { name: "Edit" }));
    const form = screen.getByRole("region", { name: "Edit Support ticket" });
    expect(within(within(form).getByRole("group", { name: "Field 1" })).getByRole("textbox", { name: /Allowed values/ })).toHaveValue("Net 30, EOM\nNet 60");
    await userEvent.type(within(form).getByRole("textbox", { name: /^Name/ }), " (EU)");
    await userEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.calls.some((c) => c.method === "PATCH")).toBe(true));
    const sent = api.calls.find((c) => c.method === "PATCH")?.body as { name: string; document: MissionTemplateView["document"] };
    expect(sent.name).toBe("Support ticket (EU)");
    expect(sent.document.deliverables).toEqual([
      { name: "report.md", required: true },
      { name: "draft.md", required: false },
    ]);
    expect(sent.document.inputSchema.properties.terms?.enum).toEqual(["Net 30, EOM", "Net 60"]);
    expect(sent.document.destinationIds).toEqual([DESTINATION]);
  });

  test("a template is retired only once the owner confirms, against its version -- and is activated again the same way", async () => {
    let version = 1;
    const api = office().on("PATCH", ONE, (body) => {
      version += 1;
      return missionTemplate({ state: (body as { state: MissionTemplateView["state"] }).state, version });
    });
    open();
    const card = await screen.findByRole("listitem", { name: "Support ticket" });
    await userEvent.click(within(card).getByRole("button", { name: "Retire…" }));
    const confirm = within(card).getByRole("region", { name: "Retire Support ticket?" });
    expect(confirm.textContent).toContain("Missions already made from it are not changed");
    expect(api.calls.some((c) => c.method === "PATCH")).toBe(false);
    await userEvent.click(within(confirm).getByRole("button", { name: "Retire Support ticket" }));
    expect(await within(card).findByText("Retired")).toBeInTheDocument();
    expect(api.calls.find((c) => c.method === "PATCH")?.body).toEqual({ state: "retired" });
    expect(api.calls.find((c) => c.method === "PATCH")?.headers["if-match"]).toBe('"1"');

    await userEvent.click(within(card).getByRole("button", { name: "Activate" }));
    expect(await within(card).findByText("Active")).toBeInTheDocument();
    expect(api.calls.filter((c) => c.method === "PATCH")[1]?.body).toEqual({ state: "active" });
    expect(api.calls.filter((c) => c.method === "PATCH")[1]?.headers["if-match"]).toBe('"2"');
  });

  test("its revisions are listed, newest first; one template has a page of its own, and a missing one says so", async () => {
    const revisions: MissionTemplateRevisionView[] = [
      { revision: 2, document: templateDocument({ title: "Answer a ticket (v2)" }), digest: "e".repeat(64), createdBy: "owner:x", createdAt: "2026-11-21T09:00:00.000Z" },
      { revision: 1, document: templateDocument(), digest: "d".repeat(64), createdBy: "owner:x", createdAt: "2026-11-20T09:00:00.000Z" },
    ];
    office([missionTemplate({ revision: 2, version: 2 })])
      .on("GET", `${ONE}/revisions`, () => revisions)
      .on("GET", ONE, () => missionTemplate({ revision: 2, version: 2 }))
      .on("GET", "/api/automation/templates/7e000000-0000-4000-8000-0000000000ff", () => withStatus(404, { error: { code: "not_found", message: "Mission template not found." } }));
    const { unmount } = open();
    const card = await screen.findByRole("listitem", { name: "Support ticket" });
    await userEvent.click(within(card).getByRole("button", { name: "Revisions" }));
    const list = await within(card).findByRole("list", { name: "Revisions of Support ticket" });
    const rows = within(list).getAllByRole("listitem").map((r) => r.textContent ?? "");
    expect(rows[0]).toMatch(/^Revision 2 · .* · Answer a ticket \(v2\)/);
    expect(rows[1]).toMatch(/^Revision 1 · .* · Answer a support ticket/);
    unmount();

    const one = open("templates", TEMPLATE_TICKET);
    expect(await screen.findByRole("listitem", { name: "Support ticket" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "All templates" })).toHaveAttribute("href", "#/office/automation/templates");
    one.unmount();
    open("templates", "7e000000-0000-4000-8000-0000000000ff");
    expect(await screen.findByText("No mission template of this account has this id.")).toBeInTheDocument();
  });
});
