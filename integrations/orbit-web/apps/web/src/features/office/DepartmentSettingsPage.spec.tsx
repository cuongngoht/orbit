// ONE DEPARTMENT'S SETTINGS (0.8.2): what it is for (its responsibilities, saved against the version read), who is in it,
// what its members hold of the company's repositories and MCP servers -- INHERIT or a mode of its own, read live by every
// member -- and the mailboxes its members read. It sets no mailbox rule and no ceiling: those are the company's.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DepartmentAccess, EffectiveAccessView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { MAIL_CONN, mailboxFolders, mailboxGrant } from "../../testing/emailFixtures";
import { fakeApi } from "../../testing/fakeApi";
import { authAccount, authSession } from "../../testing/fixtures";
import { DEPT_ACCOUNTING, DEPT_LEGAL, EMP_ANA, appointmentSummary, department, employeeCard, roster } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { OfficeView } from "./OfficeView";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const REPO = "7c000000-0000-4000-8000-000000000001";
const KB = "0b5e2a7c-4d1f-4b8e-9c3a-6f7d8e9a0b1c";
const ACCESS = `/api/departments/${DEPT_ACCOUNTING}/access`;

const holds = (over: Partial<EffectiveAccessView> & Pick<EffectiveAccessView, "kind" | "resourceId" | "name">): EffectiveAccessView => ({ mode: "NO_ACCESS", decidedBy: "company_default", branches: [], protectedBranches: [], ...over });
const access = (over: Partial<DepartmentAccess> = {}): DepartmentAccess => ({
  departmentId: DEPT_ACCOUNTING,
  name: "Accounting",
  rules: [],
  effective: [holds({ kind: "repository", resourceId: REPO, name: "octo/app", mode: "READ_ONLY", decidedBy: "company_default", protectedBranches: ["main"] }), holds({ kind: "mcp_server", resourceId: KB, name: "Team KB" })],
  mailboxes: [],
  conversations: [],
  ...over,
});
const accounting = department({ manager: appointmentSummary({ employeeId: EMP_ANA, name: "Ana" }), responsibilities: "Books and reconciles.", version: 4 });
const office = () =>
  roster({
    departments: [accounting, department({ id: DEPT_LEGAL, name: "Legal", position: 1 })],
    employees: [employeeCard(), employeeCard({ id: "e1000000-0000-4000-8000-000000000009", name: "Lan", departmentId: DEPT_LEGAL })],
  });

const open = (tab: string | null, go = vi.fn()) => renderLive(<OfficeView page="department" item={DEPT_ACCOUNTING} tab={tab} go={go} account={authAccount()} />);
const optionsOf = (select: HTMLElement): (string | null)[] => within(select).getAllByRole("option").map((o) => o.textContent);

describe("one department's settings", () => {
  test("what it is for, saved against the version read; who is in it, each a link to their access", async () => {
    const api = fakeApi()
      .on("GET", "/api/office/roster", () => office())
      .on("GET", ACCESS, () => access())
      .on("PATCH", `/api/office/departments/${DEPT_ACCOUNTING}`, () => ({ ...accounting, responsibilities: "Books, reconciles and closes the month.", version: 5 }));
    open(null);
    const hero = await screen.findByRole("region", { name: "Accounting" });
    expect(hero).toHaveTextContent("Managed by Ana");
    expect(hero).toHaveTextContent("1 member");
    const what = screen.getByRole("textbox", { name: /Responsibilities/ });
    expect(what).toHaveValue("Books and reconciles.");
    const save = within(screen.getByRole("region", { name: "Responsibilities" })).getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    await userEvent.clear(what);
    await userEvent.type(what, "Books, reconciles and closes the month.");
    await userEvent.click(save);
    await waitFor(() => expect(api.calls.find((c) => c.method === "PATCH")?.body).toEqual({ responsibilities: "Books, reconciles and closes the month." }));
    expect(api.calls.find((c) => c.method === "PATCH")?.headers["if-match"]).toBe('"4"');
    // Its members only: Lan is Legal's.
    const members = screen.getByRole("region", { name: "Members" });
    expect(within(members).getAllByRole("link").map((l) => l.textContent)).toEqual(["Ana"]);
    expect(within(members).getByRole("link", { name: "Ana" })).toHaveAttribute("href", `#/office/employee/${EMP_ANA}/access`);
  });

  test("what its members hold: INHERIT keeps the company's default, a mode of its own replaces it -- never a mailbox rule or a ceiling", async () => {
    let now = access();
    const api = fakeApi()
      .on("GET", "/api/office/roster", () => office())
      .on("GET", ACCESS, () => now)
      .on("PUT", ACCESS, () => {
        now = access({ rules: [{ kind: "repository", resourceId: REPO, mode: "READ_WRITE", ceiling: null, branches: ["feature/*"], setBy: "owner:x", setAt: "2026-11-22T00:00:00.000Z", version: 1 }], effective: [holds({ kind: "repository", resourceId: REPO, name: "octo/app", mode: "READ_WRITE", decidedBy: "department", branches: [["feature/*"]], protectedBranches: ["main"] }), holds({ kind: "mcp_server", resourceId: KB, name: "Team KB" })] });
        return now;
      });
    open("access");
    const card = await screen.findByRole("region", { name: "Access" });
    expect(within(card).getByRole("link", { name: "Company settings → Access" })).toHaveAttribute("href", "#/office/company/access");
    expect(within(card).queryByRole("region", { name: "Mailbox limits" })).toBeNull();
    const repo = within(within(card).getByRole("region", { name: "Repositories" })).getByRole("group", { name: "octo/app" });
    expect(repo).toHaveTextContent("decided by the company's default");
    const mode = within(repo).getByRole("combobox", { name: "Its members hold" });
    expect(optionsOf(mode)).toEqual(["Inherit", "No access", "Read only", "Read & write"]);
    expect(mode).toHaveValue("INHERIT");
    expect(within(repo).queryByRole("combobox", { name: /The most anybody may be given/ })).toBeNull();
    expect(optionsOf(within(within(card).getByRole("region", { name: "MCP servers" })).getByRole("combobox", { name: "Its members hold" }))).toEqual(["Inherit", "No access", "Read only"]);
    await userEvent.selectOptions(mode, "READ_WRITE");
    await userEvent.type(within(repo).getByRole("textbox", { name: /Only these branches/ }), "feature/*");
    await userEvent.click(within(repo).getByRole("button", { name: "Save the access to octo/app" }));
    await waitFor(() => expect(api.calls.find((c) => c.method === "PUT")?.body).toEqual({ rules: [{ kind: "repository", resourceId: REPO, mode: "READ_WRITE", branches: ["feature/*"], version: 0 }] }));
    const after = await screen.findByRole("group", { name: "octo/app" });
    await waitFor(() => expect(after).toHaveTextContent("decided by its department"));
    expect(after).toHaveTextContent("never writes to main");
  });

  test("the mailboxes its members read: off until a person lets them, saved to the department", async () => {
    const api = fakeApi()
      .on("GET", "/api/office/roster", () => office())
      .on("GET", ACCESS, () => access({ mailboxes: [mailboxGrant()] }))
      .on("GET", `/api/email/connections/${MAIL_CONN}/folders`, () => mailboxFolders())
      .on("PUT", ACCESS, () => access({ mailboxes: [mailboxGrant()] }));
    open("mailboxes");
    const mailboxes = await screen.findByRole("region", { name: "Mailboxes" });
    expect(mailboxes).toHaveTextContent("Each is off until you let Accounting's members read it");
    const card = within(mailboxes).getByRole("region", { name: "support@contoso.example" });
    const toggle = within(card).getByRole("switch", { name: "Let Accounting's members read support@contoso.example" });
    await userEvent.click(toggle);
    await userEvent.click(await within(card).findByRole("checkbox", { name: "Inbox" }));
    await userEvent.click(within(card).getByRole("button", { name: "Save" }));
    await waitFor(() => expect((api.calls.find((c) => c.method === "PUT" && c.path === ACCESS)?.body as { mailboxes: { connectionId: string; enabled: boolean }[] }).mailboxes[0]).toMatchObject({ connectionId: MAIL_CONN, enabled: true }));
  });

  test("a department the company does not have says so", async () => {
    fakeApi()
      .on("GET", "/api/office/roster", () => roster({ departments: [department({ id: DEPT_LEGAL, name: "Legal" })] }))
      .on("GET", ACCESS, () => access());
    open(null);
    expect(await screen.findByText("This department is not in the company.")).toBeInTheDocument();
  });
});
