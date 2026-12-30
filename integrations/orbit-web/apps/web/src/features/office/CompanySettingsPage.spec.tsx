// COMPANY SETTINGS (0.8.2): what every employee may use, set once -- each resource's default and ceiling (No access closes
// it to everybody), a repository's protected branches, a mailbox's or a Teams account's ceiling alone -- each saved against
// the version read;
// and the repositories the company registered: one registered from what a connector lists now (granting nobody
// anything), one archived only after a confirmation.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AccessResource, AccessRule, CompanyAccess, RepositoryCatalogEntry } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { authAccount, authSession, githubRepository, sources } from "../../testing/fixtures";
import { renderLive } from "../../testing/render";
import { OfficeView } from "./OfficeView";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const REPO = "7c000000-0000-4000-8000-000000000001";
const KB = "0b5e2a7c-4d1f-4b8e-9c3a-6f7d8e9a0b1c";
const MAILBOX = "6d000000-0000-4000-8000-000000000001";
const TEAMS = "c0000000-0000-4000-8000-000000000003";

const resources: AccessResource[] = [
  { kind: "repository", id: REPO, name: "octo/app", detail: "GitHub", available: true },
  { kind: "mcp_server", id: KB, name: "Team KB", detail: "https://kb.example/mcp", available: true },
  { kind: "mailbox", id: MAILBOX, name: "support@contoso.example", detail: "Microsoft", available: true },
  { kind: "teams_account", id: TEAMS, name: "ann@contoso.example", detail: "Microsoft Teams · connected", available: true },
];
const repoRule: AccessRule = { kind: "repository", resourceId: REPO, mode: "READ_ONLY", ceiling: "READ_WRITE", branches: ["main"], setBy: "owner:x", setAt: "2026-11-22T00:00:00.000Z", version: 2 };
const entry = (over: Partial<RepositoryCatalogEntry> = {}): RepositoryCatalogEntry => ({
  id: REPO,
  source: "github",
  externalId: "octo/app",
  fullName: "octo/app",
  owner: "octo",
  project: null,
  name: "app",
  defaultBranch: "main",
  registeredBy: "owner:x",
  registeredAt: "2026-11-21T00:00:00.000Z",
  archivedAt: null,
  version: 1,
  ...over,
});
const company: CompanyAccess = { resources, rules: [repoRule], repositories: [entry()] };

const open = (item: string | null, go = vi.fn()) => renderLive(<OfficeView page="company" item={item} tab={null} go={go} account={authAccount()} />);
const optionsOf = (select: HTMLElement): (string | null)[] => within(select).getAllByRole("option").map((o) => o.textContent);

describe("the company's access", () => {
  test("each resource's default, its ceiling and -- a repository's -- the branches nobody writes to, saved against the version read", async () => {
    const api = fakeApi()
      .on("GET", "/api/company/access", () => company)
      .on("PUT", "/api/company/access", () => company);
    open(null);
    expect(screen.getByText(/Registered repositories and MCP servers are open by default until you restrict them here/)).toBeInTheDocument();
    const card = await screen.findByRole("region", { name: "Access" });
    const repo = within(within(card).getByRole("region", { name: "Repositories" })).getByRole("group", { name: "octo/app" });
    const def = within(repo).getByRole("combobox", { name: "Everybody holds (default)" });
    expect(optionsOf(def)).toEqual(["No access", "Read only", "Read & write"]);
    expect(def).toHaveValue("READ_ONLY");
    const ceiling = within(repo).getByRole("combobox", { name: /The most anybody may be given/ });
    expect(optionsOf(ceiling)).toEqual(["No access — closed to everybody", "Read only", "Read & write"]);
    expect(ceiling).toHaveValue("READ_WRITE");
    expect(within(repo).getByRole("textbox", { name: /Protected branches/ })).toHaveValue("main");
    // A default above its own ceiling is refused before anything is sent.
    await userEvent.selectOptions(def, "READ_WRITE");
    await userEvent.selectOptions(ceiling, "READ_ONLY");
    expect(within(repo).getByRole("button", { name: "Save the access to octo/app" })).toBeDisabled();
    expect(repo).toHaveTextContent("is above its own ceiling");
    await userEvent.selectOptions(ceiling, "READ_WRITE");
    await userEvent.type(within(repo).getByRole("textbox", { name: /Protected branches/ }), ", release/*");
    await userEvent.click(within(repo).getByRole("button", { name: "Save the access to octo/app" }));
    await waitFor(() => expect(api.calls.find((c) => c.method === "PUT")?.body).toEqual({ rules: [{ kind: "repository", resourceId: REPO, mode: "READ_WRITE", ceiling: "READ_WRITE", branches: ["main", "release/*"], version: 2 }] }));
    await waitFor(() => expect(api.calls.filter((c) => c.method === "GET" && c.path === "/api/company/access")).toHaveLength(2));
  });

  test("an MCP server is used or not; a mailbox and a Teams account have a ceiling alone -- and No access closes it to everybody", async () => {
    const api = fakeApi()
      .on("GET", "/api/company/access", () => company)
      .on("PUT", "/api/company/access", () => company);
    open("access");
    const card = await screen.findByRole("region", { name: "Access" });
    const kb = within(within(card).getByRole("region", { name: "MCP servers" })).getByRole("group", { name: "Team KB" });
    // Nothing set: closed by default, under the kind's own ceiling.
    expect(within(kb).getByRole("combobox", { name: "Everybody holds (default)" })).toHaveValue("NO_ACCESS");
    expect(optionsOf(within(kb).getByRole("combobox", { name: /The most anybody may be given/ }))).toEqual(["No access — closed to everybody", "Read only"]);
    const mailbox = within(within(card).getByRole("region", { name: "Mailbox limits" })).getByRole("group", { name: "support@contoso.example" });
    expect(within(mailbox).queryByRole("combobox", { name: "Everybody holds (default)" })).toBeNull();
    await userEvent.selectOptions(within(mailbox).getByRole("combobox", { name: /A mailbox grant may let at most/ }), "NO_ACCESS");
    await userEvent.click(within(mailbox).getByRole("button", { name: "Save the access to support@contoso.example" }));
    await waitFor(() => expect(api.calls.find((c) => c.method === "PUT")?.body).toEqual({ rules: [{ kind: "mailbox", resourceId: MAILBOX, mode: "NO_ACCESS", ceiling: "NO_ACCESS", version: 0 }] }));
    // What is let of a Teams account is let conversation by conversation: here only the most of it, to read or to propose.
    const account = within(within(card).getByRole("region", { name: "Teams account limits" })).getByRole("group", { name: "ann@contoso.example" });
    expect(within(account).queryByRole("combobox", { name: "Everybody holds (default)" })).toBeNull();
    const most = within(account).getByRole("combobox", { name: /What is let of this account may be at most/ });
    expect(optionsOf(most)).toEqual(["No access — closed to everybody", "Read only", "Read & write"]);
    await userEvent.selectOptions(most, "READ_ONLY");
    await userEvent.click(within(account).getByRole("button", { name: "Save the access to ann@contoso.example" }));
    await waitFor(() => expect(api.calls.filter((c) => c.method === "PUT")[1]?.body).toEqual({ rules: [{ kind: "teams_account", resourceId: TEAMS, mode: "NO_ACCESS", ceiling: "READ_ONLY", version: 0 }] }));
  });

  test("a policy that refuses the change is said as the API said it", async () => {
    fakeApi()
      .on("GET", "/api/company/access", () => company)
      .on("PUT", "/api/company/access", () => withStatus(403, { error: { code: "policy_denied", message: "Changing what employees may use needs a person." } }));
    open("access");
    const repo = within(await screen.findByRole("region", { name: "Repositories" })).getByRole("group", { name: "octo/app" });
    await userEvent.selectOptions(within(repo).getByRole("combobox", { name: "Everybody holds (default)" }), "NO_ACCESS");
    await userEvent.click(within(repo).getByRole("button", { name: "Save the access to octo/app" }));
    expect(await within(repo).findByText("Changing what employees may use needs a person.")).toBeInTheDocument();
  });

  test("its sections are tabs of their own address", async () => {
    fakeApi().on("GET", "/api/company/access", () => company);
    const go = vi.fn();
    open(null, go);
    await screen.findByRole("region", { name: "Access" });
    await userEvent.click(screen.getByRole("tab", { name: "Repositories" }));
    expect(go).toHaveBeenCalledWith("company", "repositories");
  });
});

describe("the company's repositories", () => {
  test("registered from what a connector lists now -- one already registered is not offered again -- granting nobody anything", async () => {
    let catalog = [entry()];
    const api = fakeApi()
      .on("GET", "/api/company/access", () => ({ ...company, repositories: catalog }))
      .on("GET", "/api/sources", () => sources("connected", "not_connected"))
      .on("GET", "/api/repositories", () => ({ source: "github", repositories: [githubRepository({ id: "octo/app", fullName: "octo/app", name: "app" }), githubRepository({ id: "octo/web", fullName: "octo/web", name: "web" })], fetchedAt: "2026-11-22T00:00:00.000Z", partial: false }))
      .on("POST", "/api/company/repositories", () => {
        const made = entry({ id: "7c000000-0000-4000-8000-000000000002", externalId: "octo/web", fullName: "octo/web", name: "web" });
        catalog = [...catalog, made];
        return withStatus(201, made);
      });
    open("repositories");
    const listed = await screen.findByRole("list", { name: "Registered repositories" });
    const app = within(listed).getByRole("listitem", { name: "octo/app" });
    expect(app).toHaveTextContent("GitHub");
    expect(app).toHaveTextContent("default branch main");
    const register = screen.getByRole("region", { name: "Register a repository" });
    // A connector not connected lists nothing.
    expect(within(register).getByRole("button", { name: "Azure DevOps" })).toBeDisabled();
    await userEvent.click(await within(register).findByRole("button", { name: "GitHub" }));
    await within(register).findByRole("button", { name: "Register octo/web" });
    expect(within(register).queryByRole("button", { name: "Register octo/app" })).toBeNull();
    await userEvent.click(within(register).getByRole("button", { name: "Register octo/web" }));
    await waitFor(() => expect(api.calls.find((c) => c.method === "POST")?.body).toEqual({ source: "github", id: "octo/web" }));
    expect(await within(listed).findByRole("listitem", { name: "octo/web" })).toBeInTheDocument();
    // Registering wrote no rule.
    expect(api.calls.some((c) => c.method === "PUT")).toBe(false);
  });

  test("archived only after a confirmation", async () => {
    let catalog = [entry()];
    const api = fakeApi()
      .on("GET", "/api/company/access", () => ({ ...company, repositories: catalog }))
      .on("GET", "/api/sources", () => sources("connected", "connected"))
      .on("DELETE", `/api/company/repositories/${REPO}`, () => {
        catalog = [entry({ archivedAt: "2026-11-23T00:00:00.000Z", version: 2 })];
        return catalog[0];
      });
    open("repositories");
    const app = await screen.findByRole("listitem", { name: "octo/app" });
    await userEvent.click(within(app).getByRole("button", { name: "Archive octo/app" }));
    expect(app).toHaveTextContent("Nobody holds it any more");
    expect(api.calls.some((c) => c.method === "DELETE")).toBe(false);
    await userEvent.click(within(app).getByRole("button", { name: "Archive octo/app now" }));
    await waitFor(() => expect(api.calls.some((c) => c.method === "DELETE" && c.path === `/api/company/repositories/${REPO}`)).toBe(true));
    await waitFor(() => expect(within(screen.getByRole("listitem", { name: "octo/app" })).getByText("Archived")).toBeInTheDocument());
    expect(within(screen.getByRole("listitem", { name: "octo/app" })).queryByRole("button", { name: /Archive/ })).toBeNull();
  });

  test("with no connector connected, it says where to connect one", async () => {
    fakeApi()
      .on("GET", "/api/company/access", () => ({ ...company, repositories: [] }))
      .on("GET", "/api/sources", () => sources());
    open("repositories");
    expect(await screen.findByText("No repository is registered yet.")).toBeInTheDocument();
    const register = screen.getByRole("region", { name: "Register a repository" });
    expect(await within(register).findByRole("link", { name: /Settings → Connectors/ })).toHaveAttribute("href", expect.stringContaining("settings=connectors"));
  });
});
