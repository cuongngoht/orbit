import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { pushApp } from "../../testing/events";
import { FakeEventSource } from "../../testing/fakeEventSource";
import { authAccount, authSession } from "../../testing/fixtures";
import { APPOINTMENT_ID, CONN_CLAUDE, CONN_CODEX, DEPT_ACCOUNTING, DEPT_LEGAL, EMP_ANA, EMP_BAO, appointmentSummary, appointmentView, busyBao, capabilities, connection, connectionsView, department, employeeCard, employeeDetail, notSetUp, officeOperations, officeRecord, roster } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { OfficeView } from "./OfficeView";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

function show(go = vi.fn()) {
  renderLive(<OfficeView page="workforce" item={null} tab={null} go={go} account={authAccount()} />);
  return go;
}

const rosterReads = (api: ReturnType<typeof fakeApi>) => api.calls.filter((c) => c.path.startsWith("/api/office/roster"));

async function streamOpen() {
  await waitFor(() => expect(FakeEventSource.instances.some((s) => s.url === "/api/events" && !s.closed)).toBe(true));
  await act(async () => undefined);
}

describe("the office: its workforce", () => {
  test("an account with no company and no AI connection: the company waits, saying why and where to connect -- nothing is preselected", async () => {
    const api = fakeApi()
      .on("GET", "/api/office/roster", () => notSetUp())
      .on("GET", "/api/connections", () => connectionsView({ connections: [], canHire: false }));
    show();
    const form = await screen.findByRole("form", { name: "Activate your company" });
    expect(within(form).getByRole("textbox", { name: /Company name/ })).toHaveValue("Octo & Co");
    expect(await within(form).findByText("No AI connection yet. Connect Claude Code, OpenAI Codex, or Google Antigravity first.")).toBeInTheDocument();
    expect(within(form).getByRole("link", { name: "Open Settings → AI Connections" })).toHaveAttribute("href", "#/?settings=ai-connections");
    expect(within(form).queryAllByRole("checkbox")).toHaveLength(0);
    expect(within(form).getByRole("status")).toHaveTextContent(/Connect an AI CLI first/);
    expect(within(form).getByRole("button", { name: "Activate the company" })).toBeDisabled();
    expect(api.calls.some((c) => c.path === "/api/office/setup")).toBe(false);
  });

  test("with a usable connection the company is activated EMPTY, by name -- what each connection can be used for is said, and an unsupported use is left out", async () => {
    let active = false;
    const api = fakeApi()
      .on("GET", "/api/office/roster", () => (active ? roster({ employees: [], departments: [] }) : notSetUp()))
      .on("GET", "/api/connections", () =>
        connectionsView({
          connections: [
            connection(),
            connection({ id: "c0de0000-0000-4000-8000-000000000002", runtime: "codex", label: "ChatGPT", isDefault: true, capabilities: capabilities({ toolPlaneSplit: "no" }) }),
            connection({ id: "c0de0000-0000-4000-8000-000000000003", runtime: "agy", label: "Gemini", isDefault: true }),
          ],
        }),
      )
      .on("POST", "/api/office/setup", () => ((active = true), { id: "0ff1ce00-0000-4000-8000-000000000001", name: "Octo & Co", version: 1, createdAt: "2026-11-21T00:00:00.000Z" }));
    show();
    const form = await screen.findByRole("form", { name: "Activate your company" });
    const claude = await within(form).findByRole("listitem", { name: "Claude subscription" });
    expect(within(claude).getByText("Chat: usable")).toBeInTheDocument();
    expect(within(claude).getByText("Research: usable")).toBeInTheDocument();
    expect(within(claude).getByText("AI employees: usable")).toBeInTheDocument();
    const codex = within(form).getByRole("listitem", { name: "ChatGPT" });
    expect(within(codex).getByText("Chat: usable")).toBeInTheDocument();
    expect(within(codex).queryByText(/^Research/)).toBeNull();
    expect(within(codex).getByText(/^AI employees: not usable — its model plane is not held/)).toBeInTheDocument();
    // Google Antigravity, signed in and observed held, is usable for all three.
    const gemini = within(form).getByRole("listitem", { name: "Gemini" });
    for (const use of ["Chat: usable", "Research: usable", "AI employees: usable"]) expect(within(gemini).getByText(use)).toBeInTheDocument();
    await userEvent.click(within(form).getByRole("button", { name: "Activate the company" }));
    await waitFor(() => expect(api.calls.find((c) => c.path === "/api/office/setup")?.body).toEqual({ name: "Octo & Co" }));
    expect(await screen.findByRole("heading", { name: "Workforce" })).toBeInTheDocument();
  });

  test("cards grouped by department, each with its work label in words, what it holds, what is queued, why it is not ready and its connection's warning", async () => {
    fakeApi()
      .on("GET", "/api/connections", () => connectionsView())
      .on("GET", "/api/office/roster", () =>
        roster({
          employees: [
            employeeCard(),
            busyBao(),
            employeeCard({ id: "e1000000-0000-4000-8000-000000000003", name: "Cam", title: "Researcher", departmentId: null, workLabel: "waiting_resources", connectionWarning: "The connection's login expired." }),
            employeeCard({ id: "e1000000-0000-4000-8000-000000000004", name: "Dee", title: "Clerk", departmentId: null, workLabel: "not_ready", availability: "ineligible", notReadyReason: "connection disconnected" }),
          ],
        }),
      );
    const go = show();
    const accounting = await screen.findByRole("region", { name: "Accounting" });
    const ana = within(accounting).getByRole("article", { name: "Ana" });
    expect(within(ana).getByText("Available")).toBeInTheDocument();
    const legal = screen.getByRole("region", { name: "Legal" });
    const bao = within(legal).getByRole("article", { name: "Bao" });
    // Executing is a live run, said with what it executes and for how long.
    expect(within(bao).getByText("Executing")).toBeInTheDocument();
    expect(within(bao).getByText("Executing its work")).toBeInTheDocument();
    expect(bao.textContent).toContain("Quarterly contracts review");
    expect(bao.textContent).toContain("1 queued behind it");
    const unassigned = screen.getByRole("region", { name: "Unassigned" });
    const cam = within(unassigned).getByRole("article", { name: "Cam" });
    // A wait says why: capacity, not the owner.
    expect(within(cam).getByText("Waiting")).toBeInTheDocument();
    expect(within(cam).getByText("Waiting for an execution slot")).toBeInTheDocument();
    expect(cam.textContent).toContain("Connection: The connection's login expired.");
    const dee = within(unassigned).getByRole("article", { name: "Dee" });
    expect(within(dee).getByText("Not ready")).toBeInTheDocument();
    expect(dee.textContent).toContain("Not ready: connection disconnected");
    // Company-wide counts, each in its unit; and what the floor shows, by state.
    expect(screen.getByText("4 employees in the company")).toBeInTheDocument();
    for (const name of ["Executing: 1 employee in the company. Show only them", "Waiting: 1 employee in the company. Show only them", "Available: 1 employee in the company. Show only them", "Not ready: 1 employee in the company. Show only them"])
      expect(screen.getByRole("button", { name })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Queued work: 1 assignments. Open Work" })).toBeInTheDocument();
    expect(screen.getByText("On the floor, 4 shown: 1 executing, 1 waiting, 1 available, 1 not ready.")).toBeInTheDocument();
    expect(screen.getByText(/^Data as of /)).toBeInTheDocument();
    await userEvent.click(within(bao).getByRole("button", { name: "Quarterly contracts review" }));
    expect(go).toHaveBeenCalledWith("mission", "a1000000-0000-4000-8000-000000000002");
    await userEvent.click(within(ana).getByRole("button", { name: "Ana" }));
    expect(go).toHaveBeenCalledWith("employee", EMP_ANA);
    await userEvent.click(within(ana).getByRole("button", { name: "Open Ana's profile" }));
    expect(go).toHaveBeenCalledTimes(3);
    expect(go).toHaveBeenLastCalledWith("employee", EMP_ANA);
    await userEvent.click(within(ana).getByRole("button", { name: "Assign work to Ana" }));
    expect(await screen.findByRole("dialog", { name: "Assign work" })).toBeInTheDocument();
  });

  test("hiring needs one connected AI CLI: without one, Hire is disabled and says where to connect one; departments still work", async () => {
    fakeApi()
      .on("GET", "/api/office/roster", () => roster())
      .on("GET", "/api/connections", () => connectionsView({ connections: [], canHire: false }));
    show();
    const hire = await screen.findByRole("button", { name: "Hire employee" });
    await waitFor(() => expect(screen.getByText(/Connect an AI CLI first/)).toBeInTheDocument());
    expect(hire).toBeDisabled();
    expect(screen.getByRole("link", { name: "Open Settings → AI Connections" })).toHaveAttribute("href", "#/?settings=ai-connections");
    await userEvent.click(screen.getByRole("button", { name: "Manage office settings and structure" }));
    expect(await screen.findByRole("menuitem", { name: "New department" })).toBeEnabled();
  });

  test("the department picker (with Unassigned), the search and the status filter ask the roster again", async () => {
    const api = fakeApi()
      .on("GET", "/api/office/roster", () => roster())
      .on("GET", "/api/connections", () => connectionsView());
    show();
    await screen.findByRole("region", { name: "Accounting" });
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Department" }), "none");
    await waitFor(() => expect(rosterReads(api).some((c) => c.path.includes("department=none"))).toBe(true));
    // The status filter speaks the operational states; who a wait is for is a filter of its own.
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Status" }), "waiting");
    await waitFor(() => expect(rosterReads(api).some((c) => c.path.includes("status=waiting") && c.path.includes("department=none"))).toBe(true));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Waiting for" }), "capacity");
    await waitFor(() => expect(rosterReads(api).some((c) => c.path.includes("waitingFor=capacity") && c.path.includes("status=waiting"))).toBe(true));
    await userEvent.type(screen.getByRole("searchbox", { name: "Search employees" }), "ana");
    await waitFor(() => expect(rosterReads(api).some((c) => c.path.includes("q=ana"))).toBe(true));
    expect(within(screen.getByRole("combobox", { name: "Status" })).getAllByRole("option").map((o) => o.textContent)).toEqual(["Any status", "Executing", "Waiting", "Available", "Not ready"]);
    expect(within(screen.getByRole("combobox", { name: "Waiting for" })).getAllByRole("option").map((o) => o.textContent)).toEqual(["Anyone", "You", "A colleague", "Their team", "Capacity", "Orbit"]);
  });

  test("a new department; a rename and an archive name the version read, and an archive with members asks where they go", async () => {
    const api = fakeApi()
      .on("GET", "/api/office/roster", () => roster())
      .on("GET", "/api/connections", () => connectionsView())
      .on("POST", "/api/office/departments", () => withStatus(201, department({ id: "d1000000-0000-4000-8000-000000000003", name: "Sales" })))
      .on("POST", `/api/office/departments/${DEPT_ACCOUNTING}/archive`, () => department({ archived: true }));
    show();
    await userEvent.click(await screen.findByRole("button", { name: "Manage office settings and structure" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "New department" }));
    let dialog = await screen.findByRole("dialog", { name: "New department" });
    await userEvent.type(within(dialog).getByRole("textbox", { name: /Name/ }), "Sales");
    await userEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    await waitFor(() => expect(api.calls.find((c) => c.path === "/api/office/departments")?.body).toEqual({ name: "Sales" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await userEvent.click(await screen.findByRole("button", { name: "Actions for Accounting" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Archive" }));
    dialog = await screen.findByRole("dialog", { name: "Archive Accounting?" });
    await userEvent.selectOptions(within(dialog).getByRole("combobox", { name: /Move its member to/ }), DEPT_LEGAL);
    await userEvent.click(within(dialog).getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(api.calls.some((c) => c.path === `/api/office/departments/${DEPT_ACCOUNTING}/archive`)).toBe(true));
    const archive = api.calls.find((c) => c.path === `/api/office/departments/${DEPT_ACCOUNTING}/archive`);
    expect(archive?.body).toEqual({ moveTo: DEPT_LEGAL });
    expect(archive?.headers["if-match"]).toBe('"1"');
  });

  test("office.changed is an invalidation: the roster is read again, and a lost stream says the data may be behind", async () => {
    const api = fakeApi()
      .on("GET", "/api/office/roster", () => roster())
      .on("GET", "/api/connections", () => connectionsView());
    show();
    await screen.findByRole("region", { name: "Accounting" });
    await streamOpen();
    const before = rosterReads(api).length;
    pushApp("office.changed", { areas: ["schedules"], missionId: null, version: 8 });
    pushApp("office.changed", { areas: ["roster"], missionId: null, version: 9 });
    await waitFor(() => expect(rosterReads(api).length).toBe(before + 1));
    expect(screen.getByText(/^Data as of /)).toBeInTheDocument();
    act(() => FakeEventSource.last("/api/events").onerror?.());
    // A lost stream says since when, and that what is shown was read before it and may be behind.
    expect(await screen.findByText(/^Connection lost at .+ — reconnecting\. What is shown was read at .+ and may be behind\.$/)).toBeInTheDocument();
  });
});

describe("the office: who leads it, and what its employees run on by default", () => {
  const CAM = "e1000000-0000-4000-8000-000000000003";
  const DEE = "e1000000-0000-4000-8000-000000000004";
  const EVE = "e1000000-0000-4000-8000-000000000005";
  const LEGAL_APPOINTMENT = "ab000000-0000-4000-8000-000000000002";
  const appointment = (path: string) => (api: ReturnType<typeof fakeApi>) => api.calls.find((c) => c.method === "POST" && c.path === path);

  test("Leadership: no CEO yet -- a company works without one -- and each department's manager, or none, a suspended one said so; a CEO is appointed among the employees on trial or active", async () => {
    let appointed = false;
    const api = fakeApi()
      .on("GET", "/api/connections", () => connectionsView())
      .on("GET", "/api/office/roster", () =>
        roster({
          ceo: appointed ? appointmentSummary() : null,
          employees: [employeeCard(), busyBao({ role: "manager" }), employeeCard({ id: CAM, name: "Cam", title: "Clerk", departmentId: DEPT_LEGAL, employment: "candidate" })],
          departments: [department(), department({ id: DEPT_LEGAL, name: "Legal", position: 1, manager: appointmentSummary({ appointmentId: LEGAL_APPOINTMENT, employeeId: EMP_BAO, name: "Bao", state: "suspended", slotRevision: 2, version: 5 }) })],
        }),
      )
      .on("POST", "/api/office/appointments", () => ((appointed = true), withStatus(201, appointmentView({ role: "ceo", departmentId: null, departmentName: null }))));
    show();
    const leadership = await screen.findByRole("region", { name: "Leadership" });
    const ceo = within(leadership).getByRole("listitem", { name: "CEO" });
    expect(ceo).toHaveTextContent("No CEO yet — a company works without one");
    expect(within(leadership).getByRole("listitem", { name: "Accounting" })).toHaveTextContent("No manager");
    const legal = within(leadership).getByRole("listitem", { name: "Legal" });
    expect(legal).toHaveTextContent("Manager: Bao");
    expect(within(legal).getByText("Suspended")).toBeInTheDocument();
    // A suspended manager is reinstated, never suspended again.
    await userEvent.click(within(legal).getByRole("button", { name: "Leadership actions for Legal" }));
    expect((await screen.findAllByRole("menuitem")).map((m) => m.textContent)).toEqual(["Replace", "Reinstate", "Revoke", "Department settings", "Execution defaults"]);
    await userEvent.keyboard("{Escape}");
    await userEvent.click(within(ceo).getByRole("button", { name: "CEO appointment actions" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Appoint" }));
    const dialog = await screen.findByRole("dialog", { name: "Appoint the CEO" });
    const who = await within(dialog).findByRole("combobox", { name: /^Employee/ });
    // On trial or active only (Cam is a candidate); one who holds another appointment is shown, and cannot be chosen.
    expect(within(who).getAllByRole("option").map((o) => o.textContent)).toEqual(["Choose an employee", "Ana — Accountant", "Bao — holds an appointment"]);
    expect(within(who).getByRole("option", { name: "Bao — holds an appointment" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Appoint" })).toBeDisabled();
    await userEvent.selectOptions(who, EMP_ANA);
    await userEvent.type(within(dialog).getByRole("textbox", { name: /Reason/ }), "Founder");
    await userEvent.click(within(dialog).getByRole("button", { name: "Appoint" }));
    await waitFor(() => expect(appointment("/api/office/appointments")(api)?.body).toEqual({ role: "ceo", employeeId: EMP_ANA, reason: "Founder" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // The roster is read again: the CEO now, with how the appointment stands.
    const now = await within(await screen.findByRole("region", { name: "Leadership" })).findByRole("listitem", { name: "CEO" });
    await waitFor(() => expect(within(now).getByRole("button", { name: "Ana" })).toBeInTheDocument());
    expect(within(now).getByText("Active")).toBeInTheDocument();
  });

  test("a manager is chosen among its department's own working members; a replace and a revoke name the version read; a refusal is said as the API said it", async () => {
    const api = fakeApi()
      .on("GET", "/api/connections", () => connectionsView())
      .on("GET", "/api/office/roster", () =>
        roster({
          ceo: appointmentSummary({ employeeId: EVE, name: "Eve", version: 3 }),
          employees: [
            employeeCard(),
            employeeCard({ id: DEE, name: "Dee", title: "Clerk", employment: "candidate" }),
            busyBao({ role: "manager" }),
            employeeCard({ id: CAM, name: "Cam", title: "Paralegal", departmentId: DEPT_LEGAL }),
            employeeCard({ id: EVE, name: "Eve", title: "Director", departmentId: null, role: "ceo" }),
          ],
          departments: [department(), department({ id: DEPT_LEGAL, name: "Legal", position: 1, manager: appointmentSummary({ appointmentId: LEGAL_APPOINTMENT, employeeId: EMP_BAO, name: "Bao", version: 5 }) })],
        }),
      )
      .on("POST", "/api/office/appointments", () => withStatus(409, { error: { code: "employee_appointed", message: "Ana holds another appointment (CEO): end it first." } }))
      .on("POST", `/api/office/appointments/${APPOINTMENT_ID}/replace`, () => appointmentView({ role: "ceo", departmentId: null, departmentName: null, employeeId: CAM, employeeName: "Cam" }))
      .on("POST", `/api/office/appointments/${LEGAL_APPOINTMENT}/revoke`, () => appointmentView({ id: LEGAL_APPOINTMENT, departmentId: DEPT_LEGAL, departmentName: "Legal", state: "revoked" }));
    show();
    const leadership = await screen.findByRole("region", { name: "Leadership" });
    // Accounting's manager: among its members on trial or active (Dee is a candidate; Bao and Cam are Legal's).
    await userEvent.click(within(leadership).getByRole("button", { name: "Leadership actions for Accounting" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Appoint" }));
    let dialog = await screen.findByRole("dialog", { name: "Appoint the manager of Accounting" });
    const who = await within(dialog).findByRole("combobox", { name: /^Employee/ });
    expect(within(who).getAllByRole("option").map((o) => o.textContent)).toEqual(["Choose an employee", "Ana — Accountant"]);
    await userEvent.selectOptions(who, EMP_ANA);
    await userEvent.click(within(dialog).getByRole("button", { name: "Appoint" }));
    expect(await within(dialog).findByText("Ana holds another appointment (CEO): end it first.")).toBeInTheDocument();
    expect(appointment("/api/office/appointments")(api)?.body).toEqual({ role: "manager", departmentId: DEPT_ACCOUNTING, employeeId: EMP_ANA });
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // The CEO replaced: anybody on trial or active but the incumbent, against the appointment's version. (The roster is
    // read again after each change: the card is found again, never held from before.)
    await userEvent.click(await within(await screen.findByRole("region", { name: "Leadership" })).findByRole("button", { name: "CEO appointment actions" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Replace" }));
    dialog = await screen.findByRole("dialog", { name: "Replace the CEO" });
    expect(dialog.textContent).toContain("Eve is the CEO now.");
    expect(dialog.textContent).toContain("Open work Eve holds stays with them until a person hands it over.");
    await userEvent.selectOptions(await within(dialog).findByRole("combobox", { name: /^Employee/ }), CAM);
    await userEvent.click(within(dialog).getByRole("button", { name: "Replace" }));
    await waitFor(() => expect(appointment(`/api/office/appointments/${APPOINTMENT_ID}/replace`)(api)).toBeDefined());
    expect(appointment(`/api/office/appointments/${APPOINTMENT_ID}/replace`)(api)?.body).toEqual({ employeeId: CAM });
    expect(appointment(`/api/office/appointments/${APPOINTMENT_ID}/replace`)(api)?.headers["if-match"]).toBe('"3"');
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // Legal's manager revoked: the slot is left empty.
    await userEvent.click(await within(await screen.findByRole("region", { name: "Leadership" })).findByRole("button", { name: "Leadership actions for Legal" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Revoke" }));
    dialog = await screen.findByRole("dialog", { name: "Revoke the manager of Legal" });
    expect(dialog.textContent).toContain("The slot is left empty");
    await userEvent.click(within(dialog).getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(appointment(`/api/office/appointments/${LEGAL_APPOINTMENT}/revoke`)(api)).toBeDefined());
    expect(appointment(`/api/office/appointments/${LEGAL_APPOINTMENT}/revoke`)(api)?.body).toEqual({});
    expect(appointment(`/api/office/appointments/${LEGAL_APPOINTMENT}/revoke`)(api)?.headers["if-match"]).toBe('"5"');
  });

  test("each department's room on the floor says who manages it; its menu changes that appointment, against the version read, beside renaming and archiving the room", async () => {
    const api = fakeApi()
      .on("GET", "/api/connections", () => connectionsView())
      .on("GET", "/api/office/roster", () => roster({ departments: [department(), department({ id: DEPT_LEGAL, name: "Legal", position: 1, manager: appointmentSummary({ appointmentId: LEGAL_APPOINTMENT, employeeId: EMP_BAO, name: "Bao", version: 5 }) })] }))
      .on("POST", `/api/office/appointments/${LEGAL_APPOINTMENT}/suspend`, () => appointmentView({ id: LEGAL_APPOINTMENT, departmentId: DEPT_LEGAL, departmentName: "Legal", employeeId: EMP_BAO, employeeName: "Bao", state: "suspended", version: 6 }));
    const go = show();
    const legal = await screen.findByRole("region", { name: "Legal" });
    expect(legal).toHaveTextContent("Manager: Bao");
    expect(screen.getByRole("region", { name: "Accounting" })).toHaveTextContent("No manager");
    // The manager's name opens the employee (the first "Bao" of the room is its header's; its desk comes after).
    await userEvent.click(within(legal).getAllByRole("button", { name: "Bao" })[0] as HTMLElement);
    expect(go).toHaveBeenCalledWith("employee", EMP_BAO);
    await userEvent.click(within(legal).getByRole("button", { name: "Actions for Legal" }));
    expect((await screen.findAllByRole("menuitem")).map((m) => m.textContent)).toEqual(["Replace", "Suspend", "Revoke", "Rename", "Archive"]);
    await userEvent.click(screen.getByRole("menuitem", { name: "Suspend" }));
    const dialog = await screen.findByRole("dialog", { name: "Suspend the manager of Legal" });
    expect(dialog.textContent).toContain("Bao is the manager of Legal now.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Suspend" }));
    await waitFor(() => expect(appointment(`/api/office/appointments/${LEGAL_APPOINTMENT}/suspend`)(api)).toBeDefined());
    expect(appointment(`/api/office/appointments/${LEGAL_APPOINTMENT}/suspend`)(api)?.body).toEqual({});
    expect(appointment(`/api/office/appointments/${LEGAL_APPOINTMENT}/suspend`)(api)?.headers["if-match"]).toBe('"5"');
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // An empty slot is appointed to from the same menu.
    await userEvent.click(within(await screen.findByRole("region", { name: "Accounting" })).getByRole("button", { name: "Actions for Accounting" }));
    expect((await screen.findAllByRole("menuitem")).map((m) => m.textContent)).toEqual(["Appoint", "Rename", "Archive"]);
  });

  test("execution defaults, the company's and a department's: per runtime, only what is set is sent, against the version read -- and a field a department leaves unset says what the company has", async () => {
    const codex = connection({ id: CONN_CODEX, runtime: "codex", label: "ChatGPT", isDefault: true, plugins: null, catalog: { ...connection().catalog, models: [{ id: "gpt-6.1-sol", label: "GPT-6.1-Sol", description: null, efforts: ["low", "medium", "high"], autoMode: true }], recommended: "gpt-6.1-sol" } });
    const api = fakeApi()
      .on("GET", "/api/connections", () => connectionsView({ connections: [connection(), codex] }))
      .on("GET", "/api/office/roster", () => roster({ office: officeRecord({ defaults: { claude: { model: "sonnet" } } }) }))
      .on("PATCH", "/api/office/defaults", () => officeRecord({ version: 8 }))
      .on("PATCH", `/api/office/departments/${DEPT_ACCOUNTING}`, () => department({ version: 2 }));
    show();
    await userEvent.click(await screen.findByRole("button", { name: "Manage office settings and structure" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Company defaults" }));
    let dialog = await screen.findByRole("dialog", { name: "Company execution defaults" });
    const claude = await within(dialog).findByRole("group", { name: "Claude Code" });
    // One group a runtime an employee can run on; nothing switches an employee to another runtime.
    expect(within(dialog).getByRole("group", { name: "OpenAI Codex" })).toBeInTheDocument();
    expect(within(dialog).queryByRole("group", { name: "Google Antigravity" })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Save the defaults" })).toBeDisabled();
    expect(within(claude).getByRole("combobox", { name: /^Model/ })).toHaveValue("sonnet");
    await userEvent.selectOptions(within(claude).getByRole("combobox", { name: /^AI connection/ }), CONN_CLAUDE);
    await userEvent.selectOptions(within(claude).getByRole("combobox", { name: /^Model/ }), "opus");
    const effort = within(claude).getByRole("combobox", { name: /^Effort/ });
    expect(within(effort).getAllByRole("option").map((o) => o.textContent)).toEqual(["Not set", "Low", "Medium", "High", "Max"]);
    await userEvent.selectOptions(effort, "max");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save the defaults" }));
    await waitFor(() => expect(api.calls.some((c) => c.method === "PATCH" && c.path === "/api/office/defaults")).toBe(true));
    const company = api.calls.find((c) => c.method === "PATCH" && c.path === "/api/office/defaults");
    expect(company?.body).toEqual({ defaults: { claude: { connectionId: CONN_CLAUDE, model: "opus", effort: "max" } } });
    expect(company?.headers["if-match"]).toBe('"7"');
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // A department's own: what it leaves unset falls to the company's.
    await userEvent.click(within(await screen.findByRole("region", { name: "Leadership" })).getByRole("button", { name: "Leadership actions for Accounting" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Execution defaults" }));
    dialog = await screen.findByRole("dialog", { name: "Execution defaults of Accounting" });
    const model = within(await within(dialog).findByRole("group", { name: "Claude Code" })).getByRole("combobox", { name: /^Model/ });
    expect(within(model).getAllByRole("option")[0]).toHaveTextContent("Not set (the company's: Sonnet 5.5)");
    await userEvent.selectOptions(model, "haiku");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save the defaults" }));
    await waitFor(() => expect(api.calls.some((c) => c.method === "PATCH" && c.path === `/api/office/departments/${DEPT_ACCOUNTING}`)).toBe(true));
    const accounting = api.calls.find((c) => c.method === "PATCH" && c.path === `/api/office/departments/${DEPT_ACCOUNTING}`);
    expect(accounting?.body).toEqual({ defaults: { claude: { model: "haiku" } } });
    expect(accounting?.headers["if-match"]).toBe('"1"');
  });

  test("an appointed CEO sits in Director's Office -- never in a department room or Unassigned -- with profile, mission, assign and appointment controls", async () => {
    const api = fakeApi()
      .on("GET", "/api/connections", () => connectionsView())
      .on("GET", "/api/office/roster", () =>
        roster({
          ceo: appointmentSummary({ appointmentId: APPOINTMENT_ID, employeeId: EVE, name: "Eve", version: 3 }),
          departments: [department({ members: 2 }), department({ id: DEPT_LEGAL, name: "Legal", position: 1 })],
          employees: [
            employeeCard(),
            busyBao(),
            employeeCard({
              id: EVE,
              name: "Eve",
              title: "Director",
              departmentId: DEPT_ACCOUNTING,
              role: "ceo",
              availability: "busy",
              workLabel: "working",
              holding: { assignmentId: "b1000000-0000-4000-8000-000000000010", missionId: "a1000000-0000-4000-8000-000000000010", title: "Annual plan", state: "RUNNING", since: "2026-11-21T07:00:00.000Z" },
            }),
          ],
        }),
      )
      .on("GET", "/api/office/operations", () => officeOperations())
      .on("POST", `/api/office/appointments/${APPOINTMENT_ID}/suspend`, () => appointmentView({ id: APPOINTMENT_ID, role: "ceo", departmentId: null, departmentName: null, employeeId: EVE, employeeName: "Eve", state: "suspended", version: 4 }));
    const go = show();
    const directorRoom = await screen.findByRole("region", { name: "Director's Office" });
    expect(directorRoom).toHaveTextContent("CEO: Eve");
    const eveCard = within(directorRoom).getByRole("article", { name: "Eve" });
    expect(within(eveCard).getByText("Executing")).toBeInTheDocument();
    expect(eveCard.textContent).toContain("Annual plan");
    const accountingRoom = screen.getByRole("region", { name: "Accounting" });
    expect(accountingRoom).toHaveTextContent("(1 member)");
    expect(within(accountingRoom).queryByRole("article", { name: "Eve" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Unassigned" })).toBeNull();

    await userEvent.click(within(eveCard).getByRole("button", { name: "Annual plan" }));
    expect(go).toHaveBeenCalledWith("mission", "a1000000-0000-4000-8000-000000000010");
    await userEvent.click(within(eveCard).getByRole("button", { name: "Open Eve's profile" }));
    expect(go).toHaveBeenLastCalledWith("employee", EVE);
    await userEvent.click(within(eveCard).getByRole("button", { name: "Assign work to Eve" }));
    expect(await screen.findByRole("dialog", { name: "Assign work" })).toBeInTheDocument();
    await userEvent.click(within(screen.getByRole("dialog", { name: "Assign work" })).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await userEvent.click(await within(directorRoom).findByRole("button", { name: "Actions for Director's Office" }));
    expect((await screen.findAllByRole("menuitem")).map((m) => m.textContent)).toEqual(["Replace", "Suspend", "Revoke"]);
    await userEvent.click(screen.getByRole("menuitem", { name: "Suspend" }));
    const dialog = await screen.findByRole("dialog", { name: "Suspend the CEO" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Suspend" }));
    await waitFor(() => expect(appointment(`/api/office/appointments/${APPOINTMENT_ID}/suspend`)(api)).toBeDefined());
  });

  test("with no departments and only a CEO, the floor still renders Director's Office; with no CEO, Director's Office says No CEO and offers Appoint", async () => {
    let hasCeo = true;
    fakeApi()
      .on("GET", "/api/connections", () => connectionsView())
      .on("GET", "/api/office/roster", () =>
        hasCeo
          ? roster({
              ceo: appointmentSummary({ appointmentId: APPOINTMENT_ID, employeeId: EVE, name: "Eve", version: 3 }),
              departments: [],
              employees: [employeeCard({ id: EVE, name: "Eve", title: "Director", departmentId: null, role: "ceo" })],
            })
          : roster({ ceo: null, departments: [], employees: [employeeCard({ id: EVE, name: "Eve", title: "Director", departmentId: null })] }),
      );
    show();
    const directorRoom = await screen.findByRole("region", { name: "Director's Office" });
    expect(within(directorRoom).getByRole("article", { name: "Eve" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Unassigned" })).toBeNull();
    expect(screen.queryByText("No departments or employees yet")).toBeNull();

    hasCeo = false;
    pushApp("office.changed", { areas: ["roster"], missionId: null, version: 8 });
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Director's Office" })).getByText("No CEO")).toBeInTheDocument());
    await userEvent.click(within(screen.getByRole("region", { name: "Director's Office" })).getByRole("button", { name: "Actions for Director's Office" }));
    expect((await screen.findAllByRole("menuitem")).map((m) => m.textContent)).toEqual(["Appoint"]);
  });

  test("switching between Floor and List views preserves employee profile and assign-work actions", async () => {
    fakeApi()
      .on("GET", "/api/connections", () => connectionsView())
      .on("GET", "/api/office/roster", () => roster())
      .on("GET", "/api/office/operations", () => officeOperations());
    const go = show();
    await screen.findByRole("region", { name: "Accounting" });
    const modeGroup = screen.getByRole("group", { name: "Office view mode" });
    const floorBtn = within(modeGroup).getByRole("button", { name: "Floor" });
    const listBtn = within(modeGroup).getByRole("button", { name: "List" });
    expect(floorBtn).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(listBtn);
    expect(listBtn).toHaveAttribute("aria-pressed", "true");
    const listRegion = await screen.findByRole("region", { name: "List" });
    expect(screen.queryByRole("region", { name: "Accounting" })).toBeNull();
    const anaRow = within(listRegion).getByText("Ana").closest("li") as HTMLElement;
    await userEvent.click(within(anaRow).getByRole("button", { name: "Profile" }));
    expect(go).toHaveBeenCalledWith("employee", EMP_ANA);
    await userEvent.click(within(anaRow).getByRole("button", { name: "Assign work" }));
    expect(await screen.findByRole("dialog", { name: "Assign work" })).toBeInTheDocument();
    await userEvent.click(within(screen.getByRole("dialog", { name: "Assign work" })).getByRole("button", { name: "Cancel" }));
    await userEvent.click(floorBtn);
    expect(await screen.findByRole("region", { name: "Accounting" })).toBeInTheDocument();
  });

  test("studio floor controls: density toggle, room collapse, team huddle, live pulse, room jump, and keyboard shortcuts", async () => {
    window.localStorage.clear();
    const sharedHolding = { assignmentId: "b1000000-0000-4000-8000-000000000020", missionId: "a1000000-0000-4000-8000-000000000020", title: "Launch Q4 Portal", state: "RUNNING" as const, since: "2026-11-21T08:00:00.000Z" };
    fakeApi()
      .on("GET", "/api/connections", () => connectionsView())
      .on("GET", "/api/inbox", () => ({ items: [], open: 0, nextCursor: null, asOf: "2026-11-21T09:00:00.000Z" }))
      .on("GET", "/api/office/roster", () =>
        roster({
          employees: [
            employeeCard({ workLabel: "working", availability: "busy", holding: sharedHolding }),
            busyBao({ holding: sharedHolding }),
          ],
          counts: { employees: 2, ready: 0, busy: 2, notReady: 0, queued: 1, inbox: 1 },
        }),
      );
    show();

    // Room Jump navigation and Team Huddle banner appear when ≥ 2 departments / shared mission exist
    expect(await screen.findByRole("navigation", { name: "Jump to room" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Team huddle" })).toHaveTextContent(/2 teammates collaborating on “Launch Q4 Portal”/);

    // Compact / Cozy density toggle
    const compactBtn = screen.getByRole("button", { name: "Compact view" });
    await userEvent.click(compactBtn);
    expect(screen.getByRole("button", { name: "Cozy view" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(screen.getByRole("button", { name: "Cozy view" }));

    // The pulse: what changed since this page was opened (it knows no earlier change)
    await userEvent.click(screen.getByRole("button", { name: "Since you opened this page" }));
    expect(screen.getByRole("region", { name: "Since you opened this page" })).toBeInTheDocument();

    // Collapse & expand Accounting room
    const accounting = screen.getByRole("region", { name: "Accounting" });
    expect(within(accounting).getByRole("article", { name: "Ana" })).toBeInTheDocument();
    await userEvent.click(within(accounting).getByRole("button", { name: "Collapse Accounting" }));
    expect(within(accounting).queryByRole("article", { name: "Ana" })).toBeNull();
    await userEvent.click(within(accounting).getByRole("button", { name: "Expand Accounting" }));
    expect(within(accounting).getByRole("article", { name: "Ana" })).toBeInTheDocument();

    // Review & answer button in Director's Office opens the Review & Q&A Lounge sheet
    await userEvent.click(within(screen.getByRole("region", { name: "Director's Office" })).getByRole("button", { name: /Review & answer/ }));
    expect(await screen.findByRole("dialog", { name: "Review & Q&A Lounge" })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Review & Q&A Lounge" })).toBeNull());

    // Keyboard shortcut 'v' switches between Floor and List views, and is ignored inside Search input
    await userEvent.keyboard("v");
    expect(await screen.findByRole("region", { name: "List" })).toBeInTheDocument();
    await userEvent.keyboard("v");
    expect(await screen.findByRole("region", { name: "Accounting" })).toBeInTheDocument();
  });

  test("when the company has no CEO, Hire CEO appears across the Hero bar, Director's Office, Leadership, Empty state, and Appoint CEO fallback — and disappears once a CEO exists", async () => {
    let hasCeo = false;
    fakeApi()
      .on("GET", "/api/connections", () => connectionsView())
      .on("GET", "/api/office/resources", () => ({ budget: { cpuMillis: 6000, memoryMiB: 12288, storageMiB: 102400, maxConcurrent: 4, perEmployee: { cpuMillis: 4000, memoryMiB: 4096, deskStorageMiB: 51200, scratchStorageMiB: 10240, cacheStorageMiB: 10240, pidsLimit: 512, timeoutMinutes: 120 } }, capacity: { total: { cpuMillis: 8000, memoryMiB: 16384 }, usable: { cpuMillis: 6000, memoryMiB: 12288 } }, available: { cpuMillis: 6000, memoryMiB: 12288 }, reserved: { cpuMillis: 0, memoryMiB: 0, running: 0 }, storage: { budgetMiB: 102400, committedMiB: 0, usedMiB: 0, breakdown: [] }, modelPlane: [] }))
      .on("GET", "/api/office/resource-presets", () => [])
      .on("GET", "/api/office/roster", () =>
        hasCeo
          ? roster({
              ceo: appointmentSummary({ appointmentId: APPOINTMENT_ID, employeeId: EVE, name: "Eve", version: 1 }),
              departments: [],
              employees: [employeeCard({ id: EVE, name: "Eve", title: "Chief Executive Officer", departmentId: null, role: "ceo" })],
            })
          : roster({ ceo: null, departments: [], employees: [] }),
      );
    show();
    expect(await screen.findByText("No departments or employees yet")).toBeInTheDocument();
    // Hero bar + Empty state + Leadership CEO row all offer Hire CEO when vacant.
    const hireCeoButtons = screen.getAllByRole("button", { name: "Hire CEO" });
    expect(hireCeoButtons.length).toBeGreaterThanOrEqual(3);
    // Appointing CEO when no employees exist offers "Hire a new CEO" fallback.
    const leadership = screen.getByRole("region", { name: "Leadership" });
    await userEvent.click(within(leadership).getByRole("button", { name: "CEO appointment actions" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Appoint" }));
    const appointDialog = await screen.findByRole("dialog", { name: "Appoint the CEO" });
    const hireInstead = await within(appointDialog).findByRole("button", { name: "Hire a new CEO" });
    await userEvent.click(hireInstead);
    const ceoWizard = await screen.findByRole("dialog", { name: "Hire CEO" });
    expect(ceoWizard).toBeInTheDocument();
    await userEvent.click(within(ceoWizard).getByRole("button", { name: "Cancel" }));
    // Once a CEO exists, all Hire CEO buttons vanish.
    hasCeo = true;
    pushApp("office.changed", { areas: ["roster"], missionId: null, version: 8 });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Hire CEO" })).toBeNull());
  });

  test("each agent card lets the owner switch its AI connection, model, and effort directly on the office floor", async () => {
    const codex = connection({
      id: CONN_CODEX,
      runtime: "codex",
      label: "ChatGPT",
      method: "subscription",
      plugins: null,
      isDefault: true,
      catalog: {
        ...connection().catalog,
        models: [{ id: "gpt-6.2-sol", label: "GPT-6.2-Sol", description: null, efforts: ["low", "medium", "high"], autoMode: true }],
        recommended: "gpt-6.2-sol",
      },
      capabilities: capabilities({ webSearch: "yes" }),
    });
    const api = fakeApi()
      .on("GET", "/api/connections", () => connectionsView({ connections: [connection(), codex] }))
      .on("GET", "/api/office/roster", () => roster())
      .on("GET", `/api/employees/${EMP_ANA}`, () => employeeDetail())
      .on("PATCH", `/api/employees/${EMP_ANA}`, () => employeeDetail({ profileRevision: 3 }));
    show();
    const modelChip = await screen.findByRole("button", { name: /: Change AI model for Ana$/ });
    // Its name starts with the words it shows, so a voice user can say what they see (WCAG 2.5.3).
    expect(modelChip.textContent).not.toBe("");
    expect(modelChip).toHaveAccessibleName(`${modelChip.textContent}: Change AI model for Ana`);
    await userEvent.click(modelChip);
    const dialog = await screen.findByRole("dialog", { name: "Change model — Ana" });
    await userEvent.selectOptions(await within(dialog).findByRole("combobox", { name: /^AI connection/ }), CONN_CODEX);
    await userEvent.selectOptions(within(dialog).getByRole("combobox", { name: /^Effort/ }), "high");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save model" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const patch = api.calls.find((c) => c.method === "PATCH" && c.path === `/api/employees/${EMP_ANA}`);
    expect(patch?.headers["if-match"]).toBe('"4"');
    expect(patch?.body).toMatchObject({
      profile: {
        execution: { runtime: "codex", connectionId: CONN_CODEX, model: "gpt-6.2-sol", effort: "high" },
      },
    });
  });

  test("Change models on the office toolbar switches all active agents at once (or a single department)", async () => {
    const codex = connection({
      id: CONN_CODEX,
      runtime: "codex",
      label: "ChatGPT",
      method: "subscription",
      plugins: null,
      isDefault: true,
      catalog: {
        ...connection().catalog,
        models: [{ id: "gpt-6.2-sol", label: "GPT-6.2-Sol", description: null, efforts: ["low", "medium", "high"], autoMode: true }],
        recommended: "gpt-6.2-sol",
      },
      capabilities: capabilities({ webSearch: "yes" }),
    });
    const baoDetail = { ...employeeDetail(), ...busyBao(), version: 7 };
    const api = fakeApi()
      .on("GET", "/api/connections", () => connectionsView({ connections: [connection(), codex] }))
      .on("GET", "/api/office/roster", () => roster())
      .on("GET", `/api/employees/${EMP_ANA}`, () => employeeDetail())
      .on("GET", `/api/employees/${EMP_BAO}`, () => baoDetail)
      .on("PATCH", `/api/employees/${EMP_ANA}`, () => employeeDetail({ profileRevision: 3 }))
      .on("PATCH", `/api/employees/${EMP_BAO}`, () => ({ ...baoDetail, profileRevision: 3 }));
    show();
    await userEvent.click(await screen.findByRole("button", { name: "Change models" }));
    const dialog = await screen.findByRole("dialog", { name: "Change AI model" });
    expect(await within(dialog).findByText("Updates 2 agent(s): Ana, Bao")).toBeInTheDocument();
    await userEvent.selectOptions(within(dialog).getByRole("combobox", { name: /^AI connection/ }), CONN_CODEX);
    await userEvent.selectOptions(within(dialog).getByRole("combobox", { name: /^Effort/ }), "low");
    await userEvent.click(within(dialog).getByRole("button", { name: "Apply to 2 agent(s)" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const patches = api.calls.filter((c) => c.method === "PATCH");
    expect(patches.map((p) => p.path)).toEqual([`/api/employees/${EMP_ANA}`, `/api/employees/${EMP_BAO}`]);
    expect(patches[0]?.body).toMatchObject({ profile: { execution: { runtime: "codex", connectionId: CONN_CODEX, model: "gpt-6.2-sol", effort: "low" } } });
    expect(patches[1]?.body).toMatchObject({ profile: { execution: { runtime: "codex", connectionId: CONN_CODEX, model: "gpt-6.2-sol", effort: "low" } } });
    expect(patches[1]?.headers["if-match"]).toBe('"7"');
  });

  test("no live run and one employee waiting for the owner's answer: Executing is 0, Waiting is 1, and each count agrees with what its filter shows", async () => {
    const waitingAna = employeeCard({
      availability: "busy",
      workLabel: "waiting_info",
      holding: {
        assignmentId: "b1000000-0000-4000-8000-000000000011",
        missionId: "a1000000-0000-4000-8000-000000000011",
        title: "Collect vendor quotes",
        state: "BLOCKED",
        since: "2026-11-21T08:00:00.000Z",
      },
      queued: 1,
    });
    const counts = {
      employees: 1,
      ready: 0,
      busy: 1,
      working: 0,
      waiting: 1,
      notReady: 0,
      queued: 1,
      inbox: 2,
      reviews: 1,
      clarifications: 1,
      otherInbox: 0,
    };
    const api = fakeApi()
      .on("GET", "/api/connections", () => connectionsView())
      .on("GET", "/api/office/roster", (_, url) => {
        const s = url.searchParams.get("status");
        const emps = s === "executing" ? [] : s === "waiting" || s === null ? [waitingAna] : [];
        return roster({ employees: emps, counts });
      });
    show();

    await screen.findByRole("region", { name: "Accounting" });
    // Company-wide counts, each in its own unit: nobody executes, one employee waits, two decisions are the owner's.
    const executingTile = screen.getByRole("button", { name: "Executing: 0 employees in the company. Show only them" });
    expect(screen.getByRole("button", { name: "Waiting: 1 employee in the company. Show only them" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Decisions for you: 2 decisions. Open Needs me" })).toBeInTheDocument();
    // The floor says the same of the employees it shows, by state -- never by where a figure stands.
    expect(screen.getByText("On the floor, 1 shown: 0 executing, 1 waiting, 0 available, 0 not ready.")).toBeInTheDocument();

    // Executing shows nobody (agrees with its count 0).
    await userEvent.click(executingTile);
    await waitFor(() => expect(rosterReads(api).some((c) => c.path.includes("status=executing"))).toBe(true));
    await waitFor(() => expect(screen.queryByRole("article", { name: "Ana" })).toBeNull());
    expect(screen.getAllByText(/No employee here matches/).length).toBeGreaterThan(0);

    // Waiting shows Ana (agrees with its count 1), saying who she waits for.
    await userEvent.click(screen.getByRole("button", { name: "Waiting: 1 employee in the company. Show only them" }));
    await waitFor(() => expect(rosterReads(api).some((c) => c.path.includes("status=waiting"))).toBe(true));
    const ana = await screen.findByRole("article", { name: "Ana" });
    expect(within(ana).getByText("Waiting for your answer")).toBeInTheDocument();
  });
});

describe("the company's and a department's settings (0.8.2)", () => {
  test("open from the office's menus: the company's from its settings menu, a department's from its leadership actions", async () => {
    fakeApi()
      .on("GET", "/api/connections", () => connectionsView())
      .on("GET", "/api/office/roster", () => roster());
    const go = show();
    await userEvent.click(await screen.findByRole("button", { name: "Manage office settings and structure" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Company settings" }));
    expect(go).toHaveBeenCalledWith("company");
    await userEvent.click(within(await screen.findByRole("region", { name: "Leadership" })).getByRole("button", { name: "Leadership actions for Accounting" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Department settings" }));
    expect(go).toHaveBeenCalledWith("department", DEPT_ACCOUNTING);
  });
});
