// AN EMPLOYEE'S REPOSITORIES TAB (0.8.2): each managed copy and its lines as the API says them; a sync and a removal that
// go through the API and show what it answered, or its refusal as it said it; and the moves the page already knows would be
// refused (the employee left, its sandbox is not ready, a sync is under way) not offered, saying why.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { authAccount, authSession } from "../../testing/fixtures";
import { EMP_ANA, MISSION_ID, REPO_APP, employeeDetail, employeeRepositories, managedRepository } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { OfficeView } from "./OfficeView";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const REPOS = `/api/employees/${EMP_ANA}/repositories`;
const SYNC = `${REPOS}/${REPO_APP}/sync`;
const ONE = `${REPOS}/${REPO_APP}`;

const open = (go = vi.fn()) => {
  const r = renderLive(<OfficeView page="employee" item={EMP_ANA} tab="repositories" go={go} account={authAccount()} />);
  return { go, ...r };
};

// The same view after something moved the copy of octo/app (its first line), or with it gone.
const withApp = (over: Parameters<typeof managedRepository>[0] | null) => {
  const all = employeeRepositories().repositories;
  const rest = all.filter((r) => r.repositoryId !== REPO_APP);
  return employeeRepositories({ repositories: over === null ? rest : [managedRepository(over), ...rest] });
};

describe("Employee → Repositories", () => {
  test("each copy and its lines: the state and what it means, the revisions and their distance, history, storage, access at the last sync, provenance, the last error and the promoted versions", async () => {
    fakeApi()
      .on("GET", `/api/employees/${EMP_ANA}`, () => employeeDetail())
      .on("GET", REPOS, () => employeeRepositories());
    const { go } = open();
    const app = await screen.findByRole("region", { name: "octo/app" });
    expect(screen.getByRole("tab", { name: "Repositories" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("4 MiB of 4 GiB used by its copies.")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Share of the repositories area used" })).toBeInTheDocument();
    expect(app.textContent).toContain("GitHub · 2 lines");

    const main = within(app).getByRole("group", { name: "Line main" });
    expect(within(main).getByText("Holds accepted work")).toBeInTheDocument();
    expect(main.textContent).toContain("It holds accepted commits the upstream does not, and the upstream merges into them.");
    expect(main.textContent).toContain(`Upstream commit${"a".repeat(12)}`);
    expect(main.textContent).toContain(`Local line${"b".repeat(12)}`);
    expect(main.textContent).toContain("Ahead / behind2 ahead · 1 behind");
    expect(main.textContent).toContain("HistoryBounded depth (shallow)");
    expect(main.textContent).toContain("Storage3 MiB");
    expect(main.textContent).toMatch(/Access at its last syncRead & write on a branch in \[main, release\/\*\] · checked /);
    expect(main.textContent).toMatch(/Brought in.*, for assignment b1000000/);
    expect(within(main).queryByRole("list")).toBeNull();
    await userEvent.click(within(main).getByRole("button", { name: "Show 2 promoted versions" }));
    const versions = within(main).getByRole("list", { name: "Promoted versions of main" });
    const [second, first] = within(versions).getAllByRole("listitem");
    expect(second.textContent).toContain("Version 2");
    expect(second.textContent).toContain("Conflicted");
    expect(second.textContent).toContain(`commit ${"c".repeat(12)} · line ${"b".repeat(12)} → ${"b".repeat(12)}`);
    expect(second.textContent).toContain("Kept aside until a later line holds it.");
    expect(first.textContent).toContain("Version 1");
    expect(first.textContent).toContain("Fast-forwarded");
    await userEvent.click(within(first).getByRole("button", { name: "Open its mission" }));
    expect(go).toHaveBeenCalledWith("mission", MISSION_ID);

    const release = within(app).getByRole("group", { name: "Line release/1" });
    expect(within(release).getByText("Ready")).toBeInTheDocument();
    expect(release.textContent).toContain("Its local line is the upstream's, as of its last sync.");
    expect(release.textContent).toContain("No accepted work promoted into it yet.");

    const docs = screen.getByRole("region", { name: "octo/docs" });
    expect(docs.textContent).toContain("Azure DevOps · 1 line");
    expect(within(docs).getByText("Access revoked")).toBeInTheDocument();
    expect(docs.textContent).toContain("It may no longer read this: nothing is fetched, mounted or cloned, and its bytes are kept until a person removes them.");
    expect(docs.textContent).toContain("Last error: the upstream could not be fetched: authentication failed");
    expect(docs.textContent).toMatch(/Access at its last syncRead only on every branch · checked /);
    expect(docs.textContent).toContain("HistoryComplete");
    expect(docs.textContent).not.toContain("for assignment");
  });

  test("Sync now goes through the API and shows the copy as it answered", async () => {
    const api = fakeApi()
      .on("GET", `/api/employees/${EMP_ANA}`, () => employeeDetail())
      .on("GET", REPOS, () => employeeRepositories())
      .on("POST", SYNC, () => withApp({ state: "READY", localRevision: "a".repeat(40), ahead: 0, behind: 0 }));
    open();
    const app = await screen.findByRole("region", { name: "octo/app" });
    await userEvent.click(within(app).getByRole("button", { name: "Sync now" }));
    const main = within(app).getByRole("group", { name: "Line main" });
    expect(await within(main).findByText("Ready")).toBeInTheDocument();
    expect(main.textContent).toContain("Ahead / behind0 ahead · 0 behind");
    expect(api.calls.filter((c) => c.method === "POST" && c.path === SYNC)).toHaveLength(1);
  });

  test("a refused sync says what the API said, and the copy stays as it was", async () => {
    fakeApi()
      .on("GET", `/api/employees/${EMP_ANA}`, () => employeeDetail())
      .on("GET", REPOS, () => employeeRepositories())
      .on("POST", SYNC, () => withStatus(409, { error: { code: "repository_busy", message: "Another sync, promotion or removal of this repository is in progress: try again once it has ended." } }));
    open();
    const app = await screen.findByRole("region", { name: "octo/app" });
    await userEvent.click(within(app).getByRole("button", { name: "Sync now" }));
    expect(await within(app).findByText("Another sync, promotion or removal of this repository is in progress: try again once it has ended.")).toBeInTheDocument();
    expect(within(within(app).getByRole("group", { name: "Line main" })).getByText("Holds accepted work")).toBeInTheDocument();
  });

  test("what the page knows would be refused is not offered, and says why", async () => {
    const cases = [
      { detail: employeeDetail({ employment: "archived" }), view: employeeRepositories(), sync: "Ana has left the office: its copies are kept as they were, never synced.", remove: true },
      { detail: employeeDetail({ sandbox: { ...employeeDetail().sandbox, state: "PROVISIONING" } }), view: employeeRepositories(), sync: "Its copies cannot be synced until its sandbox is ready (now: Being prepared).", remove: true },
      { detail: employeeDetail(), view: withApp({ state: "SYNCING" }), sync: "A sync is under way: try again once it has ended.", remove: false },
    ];
    for (const c of cases) {
      const api = fakeApi()
        .on("GET", `/api/employees/${EMP_ANA}`, () => c.detail)
        .on("GET", REPOS, () => c.view);
      const { unmount } = open();
      const app = await screen.findByRole("region", { name: "octo/app" });
      expect(within(app).getByRole("button", { name: "Sync now" })).toBeDisabled();
      expect(within(app).getByText(c.sync)).toBeInTheDocument();
      expect(within(app).getByRole("button", { name: "Remove copy" }).hasAttribute("disabled")).toBe(!c.remove);
      expect(api.calls.some((x) => x.method !== "GET")).toBe(false);
      unmount();
    }
  });

  test("Remove copy is confirmed first, says what goes with it, and is sent only once confirmed", async () => {
    const api = fakeApi()
      .on("GET", `/api/employees/${EMP_ANA}`, () => employeeDetail())
      .on("GET", REPOS, () => employeeRepositories())
      .on("DELETE", ONE, () => withApp(null));
    open();
    const app = await screen.findByRole("region", { name: "octo/app" });
    await userEvent.click(within(app).getByRole("button", { name: "Remove copy" }));
    let dialog = await screen.findByRole("dialog", { name: "Remove Ana's copy of octo/app?" });
    expect(dialog.textContent).toContain("Its lines hold 2 accepted local commits the upstream does not: they are deleted with the copy (nothing was pushed).");
    expect(dialog.textContent).toContain("The company's repository and its upstream are not touched");
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.calls.some((c) => c.method === "DELETE")).toBe(false);

    // Behind a dialog the page is out of reach (aria-hidden) until the dialog has gone: what is asked of the page waits for
    // that, or a region that is merely hidden would read as one that was removed.
    await userEvent.click(await within(app).findByRole("button", { name: "Remove copy" }));
    dialog = await screen.findByRole("dialog", { name: "Remove Ana's copy of octo/app?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Remove copy" }));
    expect(await screen.findByRole("region", { name: "octo/docs" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "octo/app" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.calls.filter((c) => c.method === "DELETE" && c.path === ONE)).toHaveLength(1);
  });

  test("a refused removal keeps the dialog open with the API's reason, and the copy stays", async () => {
    fakeApi()
      .on("GET", `/api/employees/${EMP_ANA}`, () => employeeDetail())
      .on("GET", REPOS, () => employeeRepositories())
      .on("DELETE", ONE, () => withStatus(409, { error: { code: "repository_in_use", message: "Work of an assignment holds a clone of this repository: it can be removed once that work has ended." } }));
    open();
    const app = await screen.findByRole("region", { name: "octo/app" });
    await userEvent.click(within(app).getByRole("button", { name: "Remove copy" }));
    const dialog = await screen.findByRole("dialog", { name: "Remove Ana's copy of octo/app?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Remove copy" }));
    expect(await within(dialog).findByText("Work of an assignment holds a clone of this repository: it can be removed once that work has ended.")).toBeInTheDocument();
    // Still there, behind the dialog that is open over it.
    expect(screen.getByRole("region", { name: "octo/app", hidden: true })).toBeInTheDocument();
    expect(dialog).toBeInTheDocument();
  });

  test("no copy yet: says when one is made; Read again reads the API again", async () => {
    const api = fakeApi()
      .on("GET", `/api/employees/${EMP_ANA}`, () => employeeDetail())
      .on("GET", REPOS, () => employeeRepositories({ usedBytes: null, repositories: [] }));
    open();
    expect(await screen.findByText("No repository yet")).toBeInTheDocument();
    expect(screen.getByText("A copy is made the first time work given to Ana names a company repository it may read.")).toBeInTheDocument();
    expect(screen.getByText("No copy made yet. The area holds up to 4 GiB.")).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).toBeNull();
    const reads = () => api.calls.filter((c) => c.method === "GET" && c.path === REPOS).length;
    const before = reads();
    await userEvent.click(screen.getByRole("button", { name: "Read again" }));
    await waitFor(() => expect(reads()).toBe(before + 1));
  });
});
