// ONE EMPLOYEE'S ACCESS (0.8.2): what it holds of each of the company's repositories, MCP servers, mailboxes and Teams accounts, and
// which layer decided it -- read live from the company's and its department's settings -- with its OWN setting beside
// each: a restriction, or an exception a person authorizes up to the company's ceiling, saved against the version read.
// A temporary assistant is offered restrictions only, and reads a mailbox only through its lead's grant.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { EffectiveAccessView, EmployeeAccess } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { authAccount, authSession } from "../../testing/fixtures";
import { DEPT_ACCOUNTING, EMP_ANA, EMP_BAO, GRANT_ID, delegationGrant, employeeDetail, roster } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { OfficeView } from "./OfficeView";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const REPO = "7c000000-0000-4000-8000-000000000001";
const KB = "0b5e2a7c-4d1f-4b8e-9c3a-6f7d8e9a0b1c";
const MAILBOX = "6d000000-0000-4000-8000-000000000001";
const TEAMS = "c0000000-0000-4000-8000-000000000003";
const ACCESS = `/api/employees/${EMP_ANA}/access`;

const holds = (over: Partial<EffectiveAccessView> & Pick<EffectiveAccessView, "kind" | "resourceId" | "name">): EffectiveAccessView => ({ mode: "NO_ACCESS", decidedBy: "company_default", branches: [], protectedBranches: [], ...over });
const effective = (repo: Partial<EffectiveAccessView> = {}): EffectiveAccessView[] => [
  holds({ kind: "repository", resourceId: REPO, name: "octo/app", mode: "READ_ONLY", decidedBy: "department", branches: [["main", "release/*"]], ...repo }),
  holds({ kind: "mcp_server", resourceId: KB, name: "Team KB" }),
  holds({ kind: "mailbox", resourceId: MAILBOX, name: "support@contoso.example" }),
  holds({ kind: "teams_account", resourceId: TEAMS, name: "ann@contoso.example" }),
];
const off: EmployeeAccess = { employeeId: EMP_ANA, departmentId: DEPT_ACCOUNTING, assistantOf: null, rules: [], effective: effective(), mailboxes: [], conversations: [] };

const open = () => renderLive(<OfficeView page="employee" item={EMP_ANA} tab="access" go={vi.fn()} account={authAccount()} />);
const optionsOf = (select: HTMLElement): (string | null)[] => within(select).getAllByRole("option").map((o) => o.textContent);

describe("one employee's access to the company's resources", () => {
  test("what it holds of each, and which layer decided it -- read live, with links to where the company and its department set it", async () => {
    fakeApi()
      .on("GET", `/api/employees/${EMP_ANA}`, () => employeeDetail())
      .on("GET", ACCESS, () => off);
    open();
    const card = await screen.findByRole("region", { name: "What it may use" });
    expect(screen.getByRole("link", { name: "Company settings → Access" })).toHaveAttribute("href", "#/office/company/access");
    expect(screen.getByRole("link", { name: "Its department's access" })).toHaveAttribute("href", `#/office/department/${DEPT_ACCOUNTING}/access`);
    const repo = within(within(card).getByRole("region", { name: "Repositories" })).getByRole("group", { name: "octo/app" });
    expect(repo).toHaveTextContent("Read only");
    expect(repo).toHaveTextContent("decided by its department");
    expect(repo).toHaveTextContent("only main | release/*");
    // Its own setting: inherit, or a mode of its own -- a restriction or an authorized exception.
    expect(optionsOf(within(repo).getByRole("combobox", { name: "Its own setting" }))).toEqual(["Inherit", "No access", "Read only", "Read & write"]);
    // Nothing to save until something changed.
    expect(within(repo).getByRole("button", { name: "Save the access to octo/app" })).toBeDisabled();
    // An MCP server is used or not: never written to.
    const kb = within(within(card).getByRole("region", { name: "MCP servers" })).getByRole("group", { name: "Team KB" });
    expect(kb).toHaveTextContent("decided by the company's default");
    expect(optionsOf(within(kb).getByRole("combobox", { name: "Its own setting" }))).toEqual(["Inherit", "No access", "Read only"]);
    // A mailbox rule only ever restricts what a grant lets.
    const mailbox = within(within(card).getByRole("region", { name: "Mailbox limits" })).getByRole("group", { name: "support@contoso.example" });
    expect(optionsOf(within(mailbox).getByRole("combobox", { name: "Its own setting" }))).toEqual(["Inherit", "No access", "Read only"]);
    const teams = within(within(card).getByRole("region", { name: "Teams account limits" })).getByRole("group", { name: "ann@contoso.example" });
    expect(optionsOf(within(teams).getByRole("combobox", { name: "Its own setting" }))).toEqual(["Inherit", "No access", "Read only"]);
    // Its own grants on mailboxes and on Teams conversations are cards of their own.
    expect(screen.getByRole("region", { name: "Mailboxes" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Teams conversations" })).toBeInTheDocument();
  });

  test("a restriction is saved against the version read, and what it then holds is read again", async () => {
    let now = off;
    const api = fakeApi()
      .on("GET", `/api/employees/${EMP_ANA}`, () => employeeDetail())
      .on("GET", ACCESS, () => now)
      .on("PUT", ACCESS, () => {
        now = { ...off, rules: [{ kind: "repository", resourceId: REPO, mode: "NO_ACCESS", ceiling: null, branches: [], setBy: "owner:x", setAt: "2026-11-22T00:00:00.000Z", version: 1 }], effective: effective({ mode: "NO_ACCESS", decidedBy: "employee", branches: [] }) };
        return now;
      });
    open();
    const repo = within(await screen.findByRole("region", { name: "Repositories" })).getByRole("group", { name: "octo/app" });
    await userEvent.selectOptions(within(repo).getByRole("combobox", { name: "Its own setting" }), "No access");
    await userEvent.click(within(repo).getByRole("button", { name: "Save the access to octo/app" }));
    await waitFor(() => expect(api.calls.find((c) => c.method === "PUT")?.body).toEqual({ rules: [{ kind: "repository", resourceId: REPO, mode: "NO_ACCESS", branches: [], version: 0 }] }));
    const after = await screen.findByRole("group", { name: "octo/app" });
    await waitFor(() => expect(after).toHaveTextContent("decided by its own setting"));
    expect(within(after).getByRole("combobox", { name: "Its own setting" })).toHaveValue("NO_ACCESS");
    expect(api.calls.filter((c) => c.method === "GET" && c.path === ACCESS)).toHaveLength(2);
  });

  test("an exception narrowed to some branches; a branch that is not one is refused before anything is sent", async () => {
    const api = fakeApi()
      .on("GET", `/api/employees/${EMP_ANA}`, () => employeeDetail())
      .on("GET", ACCESS, () => off)
      .on("PUT", ACCESS, () => off);
    open();
    const repo = within(await screen.findByRole("region", { name: "Repositories" })).getByRole("group", { name: "octo/app" });
    // By its value: the option's "&" is escaped in its markup.
    await userEvent.selectOptions(within(repo).getByRole("combobox", { name: "Its own setting" }), "READ_WRITE");
    const branches = within(repo).getByRole("textbox", { name: /Only these branches/ });
    await userEvent.type(branches, "../main");
    expect(within(repo).getByRole("button", { name: "Save the access to octo/app" })).toBeDisabled();
    expect(repo).toHaveTextContent(/branches must be/);
    await userEvent.clear(branches);
    await userEvent.type(branches, "feature/*, main");
    await userEvent.click(within(repo).getByRole("button", { name: "Save the access to octo/app" }));
    await waitFor(() => expect(api.calls.find((c) => c.method === "PUT")?.body).toEqual({ rules: [{ kind: "repository", resourceId: REPO, mode: "READ_WRITE", branches: ["feature/*", "main"], version: 0 }] }));
  });

  test("a rule changed meanwhile is refused as stale: said as the API said it, and what is set now is read again", async () => {
    const api = fakeApi()
      .on("GET", `/api/employees/${EMP_ANA}`, () => employeeDetail())
      .on("GET", ACCESS, () => off)
      .on("PUT", ACCESS, () => withStatus(409, { error: { code: "stale_rule", message: "Ana's rule for octo/app changed since it was read: read it again." } }));
    open();
    const repo = within(await screen.findByRole("region", { name: "Repositories" })).getByRole("group", { name: "octo/app" });
    await userEvent.selectOptions(within(repo).getByRole("combobox", { name: "Its own setting" }), "No access");
    await userEvent.click(within(repo).getByRole("button", { name: "Save the access to octo/app" }));
    expect(await within(repo).findByText(/changed since it was read/)).toBeInTheDocument();
    await waitFor(() => expect(api.calls.filter((c) => c.method === "GET" && c.path === ACCESS)).toHaveLength(2));
  });

  test("a temporary assistant is offered restrictions only, and reads a mailbox only through its lead's grant", async () => {
    fakeApi()
      .on("GET", `/api/employees/${EMP_ANA}`, () => employeeDetail())
      .on("GET", ACCESS, () => ({ ...off, assistantOf: { employeeId: EMP_BAO, name: "Bao" }, effective: effective({ decidedBy: "lead" }) }));
    open();
    const card = await screen.findByRole("region", { name: "What it may use" });
    expect(screen.getByText(/temporary assistant of Bao/)).toBeInTheDocument();
    const repo = within(within(card).getByRole("region", { name: "Repositories" })).getByRole("group", { name: "octo/app" });
    expect(repo).toHaveTextContent("decided by the lead that engaged it");
    expect(optionsOf(within(repo).getByRole("combobox", { name: "Its own setting" }))).toEqual(["Inherit", "No access", "Read only"]);
    const kb = within(within(card).getByRole("region", { name: "MCP servers" })).getByRole("group", { name: "Team KB" });
    expect(optionsOf(within(kb).getByRole("combobox", { name: "Its own setting" }))).toEqual(["Inherit", "No access"]);
    // No mailbox grant of its own.
    expect(screen.queryByRole("region", { name: "Mailboxes" })).toBeNull();
    expect(screen.getByText(/only through the grant Bao reads it through/)).toBeInTheDocument();
  });
});

describe("whom one employee may give work to without an appointment", () => {
  test("each delegation grant said with its kind and state; one revoked against its version, one granted to a colleague -- and the list read again", async () => {
    let grants = [delegationGrant()];
    const api = fakeApi()
      .on("GET", `/api/employees/${EMP_ANA}`, () => employeeDetail({ delegationGrants: grants }))
      .on("GET", `/api/employees/${EMP_ANA}/access`, () => off)
      .on("GET", "/api/office/roster", () => roster())
      .on("POST", `/api/delegation-grants/${GRANT_ID}/revoke`, () => {
        grants = [delegationGrant({ state: "revoked", revokedBy: "Ann Owner", revokedAt: "2026-11-21T09:00:00.000Z", version: 3 })];
        return { ok: true };
      })
      .on("POST", `/api/employees/${EMP_ANA}/delegation-grants`, () => {
        const made = delegationGrant({ id: "6a000000-0000-4000-8000-000000000002", target: { kind: "employee", employeeId: EMP_BAO, name: "Bao" }, note: "For the audit", version: 1 });
        grants = [...grants, made];
        return withStatus(201, made);
      });
    renderLive(<OfficeView page="employee" item={EMP_ANA} tab="access" go={vi.fn()} account={authAccount()} />);
    const card = await screen.findByRole("region", { name: "May give work to (without an appointment)" });
    expect(card.textContent).toContain("A title or the team-lead switch grants none.");
    const legal = within(card).getByRole("listitem", { name: "Legal" });
    expect(within(legal).getByText("Department")).toBeInTheDocument();
    expect(within(legal).getByText("Active")).toBeInTheDocument();
    await userEvent.click(within(legal).getByRole("button", { name: "Revoke the grant to Legal" }));
    await waitFor(() => expect(api.calls.some((c) => c.path === `/api/delegation-grants/${GRANT_ID}/revoke`)).toBe(true));
    expect(api.calls.find((c) => c.path === `/api/delegation-grants/${GRANT_ID}/revoke`)?.headers["if-match"]).toBe('"2"');
    await waitFor(() => expect(within(within(card).getByRole("listitem", { name: "Legal" })).getByText("Revoked")).toBeInTheDocument());
    expect(within(within(card).getByRole("listitem", { name: "Legal" })).queryByRole("button", { name: /Revoke/ })).toBeNull();
    // A colleague now: anybody of the office but itself.
    await userEvent.click(within(card).getByRole("button", { name: "Let it give work to…" }));
    const form = await within(card).findByRole("form", { name: "New delegation grant" });
    const colleague = await within(form).findByRole("combobox", { name: /^Colleague/ });
    expect(within(colleague).getAllByRole("option").map((o) => o.textContent)).toEqual(["Choose…", "Bao"]);
    await userEvent.selectOptions(colleague, EMP_BAO);
    await userEvent.type(within(form).getByRole("textbox", { name: /Note/ }), "For the audit");
    await userEvent.click(within(form).getByRole("button", { name: "Grant" }));
    await waitFor(() => expect(api.calls.find((c) => c.method === "POST" && c.path === `/api/employees/${EMP_ANA}/delegation-grants`)?.body).toEqual({ target: { kind: "employee", employeeId: EMP_BAO }, note: "For the audit" }));
    const bao = await within(card).findByRole("listitem", { name: "Bao" });
    expect(bao).toHaveTextContent("Colleague");
    expect(bao).toHaveTextContent("For the audit");
  });

  test("a department's members, too; a refusal is said as the API said it", async () => {
    const api = fakeApi()
      .on("GET", `/api/employees/${EMP_ANA}`, () => employeeDetail())
      .on("GET", `/api/employees/${EMP_ANA}/access`, () => off)
      .on("GET", "/api/office/roster", () => roster())
      .on("POST", `/api/employees/${EMP_ANA}/delegation-grants`, () => withStatus(409, { error: { code: "delegation_exists", message: "Ana may give work to Accounting already." } }));
    renderLive(<OfficeView page="employee" item={EMP_ANA} tab="access" go={vi.fn()} account={authAccount()} />);
    const card = await screen.findByRole("region", { name: "May give work to (without an appointment)" });
    expect(card).toHaveTextContent("No grant: without an appointment it gives work to nobody.");
    await userEvent.click(within(card).getByRole("button", { name: "Let it give work to…" }));
    const form = await within(card).findByRole("form", { name: "New delegation grant" });
    await userEvent.click(within(form).getByRole("radio", { name: "A department's members" }));
    const department = await within(form).findByRole("combobox", { name: /^Department/ });
    expect(within(department).getAllByRole("option").map((o) => o.textContent)).toEqual(["Choose…", "Accounting", "Legal"]);
    await userEvent.selectOptions(department, DEPT_ACCOUNTING);
    await userEvent.click(within(form).getByRole("button", { name: "Grant" }));
    expect(await within(card).findByText("Ana may give work to Accounting already.")).toBeInTheDocument();
    expect(api.calls.find((c) => c.method === "POST")?.body).toEqual({ target: { kind: "department", departmentId: DEPT_ACCOUNTING } });
  });
});
