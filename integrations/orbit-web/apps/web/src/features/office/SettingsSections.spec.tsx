// THE SETTINGS SECTIONS COMPANY AND DEPARTMENT SHARE (0.8.2), each from what the API says now: the company's
// integrations (AI connections, repository connectors, MCP servers, mailboxes and Teams accounts, as they stand and where each is
// connected), its execution defaults (edited in the workforce page's dialog against the version read, then read again),
// its resources and budgets and the policy it is held to; a department's execution defaults (what it leaves unset said as
// the company's), the budget it draws on with its employees' counts, and its policy. An archived department is read only:
// nothing that would change it is offered, and nothing is sent.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AccessResource, CompanyAccess, Department, DepartmentAccess, DepartmentPolicyOverview, ExecutionDefaults, OperationsCounts } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { MAIL_CONN, mailboxGrant } from "../../testing/emailFixtures";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { authAccount, authSession, departmentPolicyOverview, departmentRevisionView, governanceOverview, sources } from "../../testing/fixtures";
import { CONN_CLAUDE, CONN_CODEX, DEPT_ACCOUNTING, DEPT_LEGAL, EMP_ANA, appointmentSummary, connection, connectionsView, department, employeeCard, notSetUp, officeOperations, officeRecord, resourceSummary, roster } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { CONN_TEAMS } from "../../testing/todayFixtures";
import { OfficeView } from "./OfficeView";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const REPO = "7c000000-0000-4000-8000-000000000001";
const KB = "0b5e2a7c-4d1f-4b8e-9c3a-6f7d8e9a0b1c";
const OLD_KB = "0b5e2a7c-4d1f-4b8e-9c3a-6f7d8e9a0b1d";
const MAILBOX = "6d000000-0000-4000-8000-000000000001";
const LAN = "e1000000-0000-4000-8000-000000000009";
const ACCESS = `/api/departments/${DEPT_ACCOUNTING}/access`;

const companyAccess = (resources: AccessResource[]): CompanyAccess => ({ resources, rules: [], repositories: [] });
const openCompany = (section: string | null) => renderLive(<OfficeView page="company" item={section} tab={null} go={vi.fn()} account={authAccount()} />);
const openDepartment = (tab: string | null) => renderLive(<OfficeView page="department" item={DEPT_ACCOUNTING} tab={tab} go={vi.fn()} account={authAccount()} />);
// One fact of a facts list, as it is said beside its label.
const fact = (scope: HTMLElement, label: string): string | null => within(scope).getByText(label, { selector: "dt" }).nextElementSibling?.textContent ?? null;

describe("the company's settings: integrations, execution defaults, resources and policies", () => {
  test("integrations: each AI connection, repository connector, MCP server, mailbox and Teams account as it stands, with where it is managed -- connecting grants nobody anything", async () => {
    const chatgpt = connection({ id: CONN_CODEX, runtime: "codex", label: "ChatGPT", isDefault: false, employees: 1, employeeReady: { ready: false, reason: "its CLI listed no model", reasonCode: "no_models" } });
    fakeApi()
      .on("GET", "/api/company/access", () =>
        companyAccess([
          { kind: "repository", id: REPO, name: "octo/app", detail: "GitHub", available: true },
          { kind: "mcp_server", id: KB, name: "Team KB", detail: "https://kb.example/mcp", available: true },
          { kind: "mcp_server", id: OLD_KB, name: "Old KB", detail: "https://old.example/mcp", available: false },
          { kind: "mailbox", id: MAILBOX, name: "support@contoso.example", detail: "Microsoft", available: true },
          { kind: "teams_account", id: CONN_TEAMS, name: "ann@contoso.example", detail: "Microsoft Teams · connected", available: true },
        ]),
      )
      .on("GET", "/api/connections", () => connectionsView({ connections: [connection(), chatgpt] }))
      .on("GET", "/api/sources", () => sources("connected", "expired"));
    openCompany("integrations");
    expect(await screen.findByText(/Registered repositories and MCP servers are open by default:/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "who may use it is set under Access." })).toHaveAttribute("href", "#/office/company/access");

    const ai = screen.getByRole("region", { name: "AI connections" });
    const claude = await within(ai).findByRole("listitem", { name: "Claude subscription" });
    expect(claude).toHaveTextContent("Claude Code · the account's default");
    expect(claude).toHaveTextContent("Can run employees");
    expect(claude).toHaveTextContent("2 employees run on it");
    const codex = within(ai).getByRole("listitem", { name: "ChatGPT" });
    expect(codex).toHaveTextContent("Cannot run employees now");
    expect(codex).toHaveTextContent("its CLI listed no model");
    expect(codex).toHaveTextContent("1 employee runs on it");
    expect(codex).not.toHaveTextContent("the account's default");
    expect(within(ai).getByRole("link", { name: "Settings → AI connections" })).toHaveAttribute("href", expect.stringContaining("settings=ai-connections"));

    const connectors = screen.getByRole("region", { name: "Repository connectors" });
    const github = await within(connectors).findByRole("listitem", { name: "GitHub" });
    expect(github).toHaveTextContent("Connected");
    expect(github).toHaveTextContent("as octo");
    const azure = within(connectors).getByRole("listitem", { name: "Azure DevOps" });
    expect(azure).toHaveTextContent("Expired");
    expect(azure).not.toHaveTextContent("as ");
    expect(within(connectors).getByRole("link", { name: "Settings → Connectors" })).toHaveAttribute("href", expect.stringContaining("settings=connectors"));

    // MCP servers, mailboxes and Teams accounts: each of its own kind, and one nobody can hold now says so.
    const mcp = screen.getByRole("region", { name: "MCP servers" });
    expect(within(mcp).getAllByRole("listitem").map((l) => l.getAttribute("aria-label"))).toEqual(["Team KB", "Old KB"]);
    expect(within(mcp).getByRole("listitem", { name: "Team KB" })).toHaveTextContent("https://kb.example/mcpAvailable");
    expect(within(mcp).getByRole("listitem", { name: "Old KB" })).toHaveTextContent("Unavailable: nobody holds it, whatever a rule says");
    expect(within(mcp).getByRole("link", { name: "Settings → MCP servers" })).toHaveAttribute("href", expect.stringContaining("settings=mcp-servers"));
    const mail = screen.getByRole("region", { name: "Mailboxes" });
    expect(within(mail).getAllByRole("listitem").map((l) => l.getAttribute("aria-label"))).toEqual(["support@contoso.example"]);
    expect(within(mail).getByRole("link", { name: "Automation → Sources" })).toHaveAttribute("href", "#/office/automation/sources");
    const teams = screen.getByRole("region", { name: "Microsoft Teams accounts" });
    expect(within(teams).getByRole("listitem", { name: "ann@contoso.example" })).toHaveTextContent("Microsoft Teams · connectedAvailable");
    expect(within(teams).getByRole("link", { name: "Settings → Connections" })).toHaveAttribute("href", expect.stringContaining("settings=connections"));
  });

  test("integrations with nothing connected say so, and a read that failed says why -- never an empty list that looks like nothing", async () => {
    fakeApi()
      .on("GET", "/api/company/access", () => companyAccess([]))
      .on("GET", "/api/connections", () => connectionsView({ connections: [] }))
      .on("GET", "/api/sources", () => withStatus(503, { error: { code: "sources_unavailable", message: "The connectors could not be read." } }));
    openCompany("integrations");
    expect(await within(await screen.findByRole("region", { name: "AI connections" })).findByText("No AI connection yet: no employee can run.")).toBeInTheDocument();
    expect(await within(screen.getByRole("region", { name: "Repository connectors" })).findByText("The connectors could not be read.")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Repository connectors" })).queryByRole("listitem")).toBeNull();
    expect(within(screen.getByRole("region", { name: "MCP servers" })).getByText("No MCP server is added to this account.")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Mailboxes" })).getByText("No mailbox is connected.")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Microsoft Teams accounts" })).getByText("No Teams account is connected.")).toBeInTheDocument();
  });

  test("execution defaults: per runtime what is set, changed in the workforce page's dialog against the version read, then read again", async () => {
    let office = officeRecord({ defaults: { claude: { connectionId: CONN_CLAUDE, model: "opus" } } });
    const api = fakeApi()
      .on("GET", "/api/company/access", () => companyAccess([]))
      .on("GET", "/api/connections", () => connectionsView())
      .on("GET", "/api/office/roster", () => roster({ office }))
      .on("PATCH", "/api/office/defaults", (body) => {
        office = officeRecord({ version: 8, defaults: (body as { defaults: ExecutionDefaults }).defaults });
        return office;
      });
    openCompany("execution");
    const section = await screen.findByRole("region", { name: "Execution defaults" });
    const claude = await within(section).findByRole("listitem", { name: "Claude Code" });
    await waitFor(() => expect(fact(claude, "AI connection")).toBe("Claude subscription"));
    expect(fact(claude, "Model")).toBe("Opus 5.5");
    expect(fact(claude, "Effort")).toBe("Not set");
    // Only the runtimes something is set for.
    expect(within(section).getAllByRole("listitem").map((l) => l.getAttribute("aria-label"))).toEqual(["Claude Code"]);

    await userEvent.click(within(section).getByRole("button", { name: "Edit execution defaults" }));
    const dialog = await screen.findByRole("dialog", { name: "Company execution defaults" });
    const group = await within(dialog).findByRole("group", { name: "Claude Code" });
    await userEvent.selectOptions(within(group).getByRole("combobox", { name: /^Effort/ }), "max");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save the defaults" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const patch = api.calls.filter((c) => c.method === "PATCH");
    expect(patch.map((c) => c.path)).toEqual(["/api/office/defaults"]);
    expect(patch[0]?.body).toEqual({ defaults: { claude: { connectionId: CONN_CLAUDE, model: "opus", effort: "max" } } });
    expect(patch[0]?.headers["if-match"]).toBe('"7"');
    // What was saved is what the API says when read again, never assumed by the page.
    await waitFor(() => expect(fact(within(screen.getByRole("region", { name: "Execution defaults" })).getByRole("listitem", { name: "Claude Code" }), "Effort")).toBe("Max"));
    expect(api.calls.filter((c) => c.method === "GET" && c.path.startsWith("/api/office/roster"))).toHaveLength(2);
  });

  test("execution defaults of a company not set up yet: nothing to edit, and why", async () => {
    fakeApi()
      .on("GET", "/api/company/access", () => companyAccess([]))
      .on("GET", "/api/connections", () => connectionsView())
      .on("GET", "/api/office/roster", () => notSetUp());
    openCompany("execution");
    expect(await screen.findByText("The company is not set up yet: activate it from the Overview first.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit execution defaults" })).toBeNull();
  });

  test("resources and budgets: the account's capacity, budget and storage, as Settings shows them", async () => {
    fakeApi()
      .on("GET", "/api/company/access", () => companyAccess([]))
      .on("GET", "/api/office/resources", () => resourceSummary());
    openCompany("resources");
    expect(await screen.findByRole("region", { name: "Infrastructure capacity" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Account budget" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Storage" })).toBeInTheDocument();
  });

  test("policies: the revision in effect and what waits on it, each kept in Governance -- and none in effect said as such", async () => {
    let overview = governanceOverview({ counts: { workspaces: 1, researchWorkspaces: 1, runningRuns: 0, pendingApprovals: 2, openFindings: 3, draftRevisions: 1, overrides: 4 } });
    fakeApi()
      .on("GET", "/api/company/access", () => companyAccess([]))
      .on("GET", "/api/governance/overview", () => overview);
    const { unmount } = openCompany("policies");
    const card = await screen.findByRole("region", { name: "Policies" });
    expect(await within(card).findByRole("status")).toHaveTextContent(/^Revision 1 in effect since .+ · The default policy Orbit Web published for your account$/);
    expect(fact(card, "Draft revisions")).toBe("1");
    expect(fact(card, "Overrides")).toBe("4");
    expect(fact(card, "Approvals waiting")).toBe("2");
    expect(fact(card, "Open findings")).toBe("3");
    expect(within(card).getAllByRole("link").map((l) => [l.textContent, l.getAttribute("href")])).toEqual([
      ["Open the company's policy", "#/governance/policy"],
      ["Department policies", "#/governance/departments"],
      ["Approvals", "#/governance/approvals"],
      ["Runtime security", "#/governance/runtime-security"],
      ["Audit record", "#/governance/audit"],
    ]);
    unmount();
    overview = governanceOverview({ effective: null });
    openCompany("policies");
    expect(await within(await screen.findByRole("region", { name: "Policies" })).findByRole("status")).toHaveTextContent("No policy is in effect: nothing a run asks is allowed until you publish one.");
  });
});

const accounting = (over: Partial<Department> = {}): Department => department({ manager: appointmentSummary({ employeeId: EMP_ANA, name: "Ana" }), responsibilities: "Books and reconciles.", version: 4, defaults: { claude: { effort: "high" } }, ...over });
const officeWith = (d: Department) =>
  roster({
    office: officeRecord({ defaults: { claude: { model: "sonnet" } } }),
    departments: [d, department({ id: DEPT_LEGAL, name: "Legal", position: 1 })],
    employees: [employeeCard(), employeeCard({ id: LAN, name: "Lan", departmentId: DEPT_LEGAL })],
  });
const departmentAccess = (over: Partial<DepartmentAccess> = {}): DepartmentAccess => ({
  departmentId: DEPT_ACCOUNTING,
  name: "Accounting",
  rules: [],
  effective: [{ kind: "repository", resourceId: REPO, name: "octo/app", mode: "READ_ONLY", decidedBy: "company_default", branches: [], protectedBranches: ["main"] }],
  mailboxes: [],
  conversations: [],
  ...over,
});
const counts = (over: Partial<OperationsCounts> = {}): OperationsCounts => ({
  employees: 3,
  executing: 1,
  waiting: 1,
  available: 1,
  notReady: 0,
  waitingFor: { owner: 0, employee: 0, team: 0, capacity: 1, orbit: 0 },
  attention: 0,
  heldAssignments: 2,
  queuedAssignments: 4,
  openMissions: 2,
  ...over,
});

describe("one department's execution defaults, resources and policy", () => {
  test("execution defaults: what it leaves unset is said as the company's, and a change is saved against its own version, then read again", async () => {
    let now = accounting();
    const api = fakeApi()
      .on("GET", "/api/connections", () => connectionsView())
      .on("GET", "/api/office/roster", () => officeWith(now))
      .on("GET", ACCESS, () => departmentAccess())
      .on("PATCH", `/api/office/departments/${DEPT_ACCOUNTING}`, (body) => {
        now = accounting({ version: 5, defaults: (body as { defaults: ExecutionDefaults }).defaults });
        return now;
      });
    openDepartment("execution");
    const section = await screen.findByRole("region", { name: "Execution defaults" });
    expect(section).toHaveTextContent("What Accounting's employees run on");
    const claude = within(section).getByRole("listitem", { name: "Claude Code" });
    await waitFor(() => expect(fact(claude, "Model")).toBe("Not set (the company's: Sonnet 5.5)"));
    expect(fact(claude, "AI connection")).toBe("Not set (the account's default connection)");
    expect(fact(claude, "Effort")).toBe("High");

    await userEvent.click(within(section).getByRole("button", { name: "Edit execution defaults" }));
    const dialog = await screen.findByRole("dialog", { name: "Execution defaults of Accounting" });
    await userEvent.selectOptions(within(await within(dialog).findByRole("group", { name: "Claude Code" })).getByRole("combobox", { name: /^Model/ }), "opus");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save the defaults" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const patch = api.calls.filter((c) => c.method === "PATCH");
    expect(patch.map((c) => c.path)).toEqual([`/api/office/departments/${DEPT_ACCOUNTING}`]);
    expect(patch[0]?.body).toEqual({ defaults: { claude: { model: "opus", effort: "high" } } });
    expect(patch[0]?.headers["if-match"]).toBe('"4"');
    await waitFor(() => expect(fact(within(screen.getByRole("region", { name: "Execution defaults" })).getByRole("listitem", { name: "Claude Code" }), "Model")).toBe("Opus 5.5"));
  });

  test("resources: the company's budget it draws on (it holds none of its own), what its employees are doing now, and each member's sandbox one link away", async () => {
    fakeApi()
      .on("GET", "/api/office/roster", () => officeWith(accounting()))
      .on("GET", ACCESS, () => departmentAccess())
      .on("GET", "/api/office/resources", () => resourceSummary())
      .on("GET", "/api/office/operations", () => officeOperations({ departments: [{ ...accounting(), counts: counts() }, { ...department({ id: DEPT_LEGAL, name: "Legal", position: 1 }), counts: counts({ executing: 7 }) }] }));
    openDepartment("resources");
    const budget = await screen.findByRole("region", { name: "The budget it draws on" });
    expect(await within(budget).findByRole("note")).toHaveTextContent(
      "A department holds no budget of its own: Accounting's employees' attempts draw on the company's (6 vCPU, 12 GiB and 3 attempts at once), of which work running now across the company reserves 2.5 vCPU and 5 GiB.",
    );
    expect(within(budget).getByRole("link", { name: "Company settings → Resources & budgets" })).toHaveAttribute("href", "#/office/company/resources");
    // Its own counts, never Legal's or the company's.
    const now = screen.getByRole("region", { name: "Its employees now" });
    await waitFor(() => expect(fact(now, "Executing")).toBe("1"));
    expect(fact(now, "Waiting")).toBe("1");
    expect(fact(now, "Waiting for capacity")).toBe("1");
    expect(fact(now, "Available")).toBe("1");
    expect(fact(now, "Not ready")).toBe("0");
    expect(fact(now, "Assignments held")).toBe("2");
    expect(fact(now, "Assignments queued")).toBe("4");
    expect(fact(now, "Open missions")).toBe("2");
    const members = screen.getByRole("region", { name: "Each member's sandbox and resources" });
    expect(within(members).getAllByRole("link").map((l) => [l.textContent, l.getAttribute("href")])).toEqual([["Ana", `#/office/employee/${EMP_ANA}/resources`]]);
  });

  test("policy: the company's revision, its own and what it answers, may not loosen or had held to the delegation, its models and runtime security -- kept in Governance", async () => {
    const base = departmentPolicyOverview(departmentRevisionView({ revision: 2 }));
    const [a, b, c] = base.rows;
    if (a === undefined || b === undefined || c === undefined) throw new Error("the fixture has fewer than three rows");
    const overview: DepartmentPolicyOverview = {
      ...base,
      rows: [
        { ...a, department: a.effective, locked: null, capped: false },
        { ...b, department: null, locked: "mandatory", capped: false },
        { ...c, department: c.effective, locked: null, capped: true },
      ],
      models: { allow: ["claude:sonnet", "claude:opus"], capped: false },
      runtimeSecurity: base.runtimeSecurity === null ? null : { ...base.runtimeSecurity, effective: { ...base.runtimeSecurity.effective, mode: "observe", from: { mode: "department" } } },
    };
    fakeApi()
      .on("GET", "/api/office/roster", () => officeWith(accounting()))
      .on("GET", ACCESS, () => departmentAccess())
      .on("GET", `/api/governance/departments/${DEPT_ACCOUNTING}/policy`, () => overview);
    openDepartment("policy");
    const card = await screen.findByRole("region", { name: "Policy" });
    expect(within(card).getByRole("link", { name: "Open Accounting's policy" })).toHaveAttribute("href", `#/governance/departments/${DEPT_ACCOUNTING}`);
    expect(await within(card).findByRole("status")).toHaveTextContent(/^The company's revision 1 is in effect\. The department's own revision 2 holds since .+\.$/);
    expect(fact(card, "Actions it answers itself")).toBe("2");
    expect(fact(card, "Actions it may not loosen")).toBe("1");
    expect(fact(card, "Answers held to the delegation")).toBe("1");
    expect(fact(card, "Models")).toBe("claude:sonnet, claude:opus");
    expect(fact(card, "Runtime security")).toBe("observe, set by the department");
  });

  test("policy of a department with no revision of its own, under a company with none in effect", async () => {
    fakeApi()
      .on("GET", "/api/office/roster", () => officeWith(accounting()))
      .on("GET", ACCESS, () => departmentAccess())
      .on("GET", `/api/governance/departments/${DEPT_ACCOUNTING}/policy`, () => ({ ...departmentPolicyOverview(null), companyRevision: null, runtimeSecurity: null, models: { allow: null, capped: false } }));
    openDepartment("policy");
    const card = await screen.findByRole("region", { name: "Policy" });
    expect(await within(card).findByRole("status")).toHaveTextContent("No company policy is in effect. It has no revision of its own: it holds the company's policy as it is.");
    expect(fact(card, "Models")).toBe("Every model the company allows");
    expect(fact(card, "Runtime security")).toBe("No company policy holds it");
  });

  test("an archived department is read only: its responsibilities, access, mailboxes and execution defaults are shown with nothing to save, and nothing is sent", async () => {
    const archived = accounting({ archived: true });
    const api = fakeApi()
      .on("GET", "/api/connections", () => connectionsView())
      .on("GET", "/api/office/roster", () => officeWith(archived))
      .on("GET", ACCESS, () => departmentAccess({ mailboxes: [mailboxGrant({ enabled: true, folders: [{ id: "inbox", name: "Inbox" }], expiresAt: null, grantedAt: "2026-11-20T00:00:00.000Z" })] }))
      .on("GET", `/api/email/connections/${MAIL_CONN}/folders`, () => ({ folders: [], truncated: false }));
    let view = openDepartment(null);
    expect(await screen.findByText("Accounting is archived: it takes no work, and nothing here changes any more. Each section shows what it was left with.")).toBeInTheDocument();
    const what = screen.getByRole("textbox", { name: /Responsibilities/ });
    expect(what).toHaveValue("Books and reconciles.");
    expect(what).toHaveAttribute("readonly");
    await userEvent.type(what, " And closes the month.");
    expect(what).toHaveValue("Books and reconciles.");
    expect(within(screen.getByRole("region", { name: "Responsibilities" })).queryByRole("button", { name: "Save" })).toBeNull();
    view.unmount();

    view = openDepartment("access");
    const repo = await screen.findByRole("group", { name: "octo/app" });
    expect(within(repo).getByRole("combobox")).toBeDisabled();
    expect(within(repo).getByRole("textbox")).toHaveAttribute("readonly");
    expect(within(repo).queryByRole("button", { name: /Save/ })).toBeNull();
    view.unmount();

    view = openDepartment("mailboxes");
    const mailbox = await screen.findByRole("region", { name: "support@contoso.example" });
    expect(within(mailbox).getByRole("switch")).toBeDisabled();
    expect(within(mailbox).getByRole("checkbox", { name: "Inbox" })).toBeDisabled();
    expect(within(mailbox).queryByRole("button", { name: /Save/ })).toBeNull();
    view.unmount();

    openDepartment("execution");
    const section = await screen.findByRole("region", { name: "Execution defaults" });
    await waitFor(() => expect(fact(within(section).getByRole("listitem", { name: "Claude Code" }), "Effort")).toBe("High"));
    expect(within(section).queryByRole("button", { name: "Edit execution defaults" })).toBeNull();
    expect(api.calls.filter((c) => c.method !== "GET")).toEqual([]);
    // The mailbox is not asked for its folders: there is nothing to choose.
    expect(api.calls.some((c) => c.path.includes("/folders"))).toBe(false);
  });
});
