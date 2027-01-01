// SETTINGS › COMPANY (0.9.1, ADR 0068): what the company holds is said before anything is asked; nothing is sent until its
// own name is typed back, against the version read; then the page says how far it is, whoever asked and from wherever, and
// that nothing of it is left only once the API says so.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CompanyDeletion, CompanyDeletionView, CompanyHolds } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { pushApp } from "../../testing/events";
import { fakeApi, withStatus, type FakeApi } from "../../testing/fakeApi";
import { authAccount, authSession } from "../../testing/fixtures";
import { renderLive } from "../../testing/render";
import { OfficeView } from "../office/OfficeView";
import { CompanySection } from "./CompanySection";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const COMPANY = { id: "0ff1ce00-0000-4000-8000-000000000001", name: "Công ty An", version: 7 };
const holds = (over: Partial<CompanyHolds> = {}): CompanyHolds => ({ departments: 2, employees: 5, missions: 1240, openMissions: 3, records: 12, repositories: 0, databases: 0, automations: 4, storageMiB: 51200, ...over });
const standing = (over: Partial<CompanyHolds> = {}): CompanyDeletionView => ({ company: COMPANY, holds: holds(over), deletion: null });
const going = (over: Partial<CompanyDeletion> = {}): CompanyDeletionView => ({ company: { ...COMPANY, version: 8 }, holds: null, deletion: { step: "stopping", requestedAt: "2026-12-30T08:00:00.000Z", requestedBy: "owner:x", waiting: null, ...over } });
const NONE: CompanyDeletionView = { company: null, holds: null, deletion: null };

function open(first: CompanyDeletionView | (() => unknown)) {
  let now: () => unknown = typeof first === "function" ? first : () => first;
  const api = fakeApi().on("GET", "/api/office/deletion", () => now());
  renderLive(<CompanySection />);
  return { api, then: (v: CompanyDeletionView) => (now = () => v), tell: () => pushApp("office.changed", { version: 9, areas: ["roster"] }) };
}
const asked = (api: FakeApi) => api.calls.filter((c) => c.method === "DELETE");
const steps = () =>
  within(screen.getByRole("list", { name: "Steps" }))
    .getAllByRole("listitem")
    .map((li) => li.textContent);

describe("before anything is asked", () => {
  test("what the company holds is counted -- what it has none of is left out --, and what goes and what stays is said", async () => {
    const { api } = open(standing());
    const facts = await screen.findByLabelText("What Công ty An holds");
    expect([...facts.children].map((f) => f.textContent)).toEqual(["Employees5", "Departments2", "Missions1,240", "Records12", "Automations4", "Storage50 GiB"]);
    const card = screen.getByRole("region", { name: "Delete this company" });
    expect(within(within(card).getByRole("list", { name: "Deleted with it" })).getAllByRole("listitem")[0]).toHaveTextContent("The CEO, managers, employees and departments");
    expect(within(card).getByRole("list", { name: "Kept" }).textContent).toMatch(/Your policy and the audit log/);
    expect(within(card).getByText(/What already left Orbit stays where it is: pull requests, emails/)).toBeInTheDocument();
    expect(within(card).getByText("3 missions are still open. They are stopped.")).toBeInTheDocument();
    expect(asked(api)).toEqual([]);
  });

  test("one nobody worked in yet says so, and has no open work to warn of", async () => {
    open(standing({ departments: 0, employees: 0, missions: 0, openMissions: 0, records: 0, automations: 0, storageMiB: 0 }));
    expect(await screen.findByText("It holds nothing yet.")).toBeInTheDocument();
    expect(screen.queryByText(/still open/)).toBeNull();
  });

  test("with no company there is nothing to delete, and it says where one is created", async () => {
    open(NONE);
    expect(await screen.findByText("You have no company")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Create a company" })).toHaveAttribute("href", "#/office");
    expect(screen.queryByRole("button")).toBeNull();
  });

  test("what could not be read is said, and nothing is offered on it", async () => {
    open(() => withStatus(503, { error: { code: "unavailable", message: "The database does not answer." } }));
    expect(await screen.findByText("The database does not answer.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("deleting it", () => {
  test("its name is typed back first, however it is spaced; then it is asked once, against the version read", async () => {
    const { api } = open(standing());
    api.on("DELETE", "/api/office", () => withStatus(202, going()));
    await userEvent.click(await screen.findByRole("button", { name: "Delete Công ty An…" }));
    const ask = screen.getByRole("region", { name: "Delete Công ty An?" });
    const name = within(ask).getByRole("textbox", { name: /Company name/ });
    // The keyboard is where the name goes, and the way on is shut until it is the company's own.
    expect(name).toHaveFocus();
    const confirm = within(ask).getByRole("button", { name: "Delete for good" });
    expect(confirm).toBeDisabled();
    await userEvent.type(name, "Công ty");
    expect(confirm).toBeDisabled();
    await userEvent.type(name, "  An ");
    expect(confirm).toBeEnabled();
    await userEvent.click(confirm);
    // What was pressed is gone from the page: what took its place has the keyboard.
    expect(await screen.findByRole("region", { name: "Công ty An is being deleted" })).toHaveFocus();
    expect(asked(api)).toHaveLength(1);
    expect(asked(api)[0]).toMatchObject({ path: "/api/office", body: { confirmName: "Công ty  An " } });
    expect(asked(api)[0]?.headers["if-match"]).toBe('"7"');
    expect(steps()).toEqual(["Stop its work: under way", "Remove its employees' desks: to do", "Remove its files: to do", "Remove its records: to do"]);
  });

  test("the accents a keyboard types apart are the same name", async () => {
    open(standing());
    await userEvent.click(await screen.findByRole("button", { name: "Delete Công ty An…" }));
    await userEvent.click(screen.getByRole("textbox", { name: /Company name/ }));
    await userEvent.paste("Công ty An".normalize("NFD"));
    expect(screen.getByRole("button", { name: "Delete for good" })).toBeEnabled();
  });

  test("left alone, nothing is asked: what was typed is forgotten, and the keyboard is back where it was", async () => {
    const { api } = open(standing());
    await userEvent.click(await screen.findByRole("button", { name: "Delete Công ty An…" }));
    await userEvent.type(screen.getByRole("textbox", { name: /Company name/ }), "Công ty An");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByRole("button", { name: "Delete Công ty An…" })).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "Delete Công ty An…" }));
    expect(screen.getByRole("textbox", { name: /Company name/ })).toHaveValue("");
    expect(asked(api)).toEqual([]);
  });

  test("a company that changed meanwhile is not deleted over it: the latest is offered, and read", async () => {
    const { api, then } = open(standing());
    api.on("DELETE", "/api/office", () => withStatus(412, { error: { code: "stale_version", message: "The company changed." } }));
    await userEvent.click(await screen.findByRole("button", { name: "Delete Công ty An…" }));
    await userEvent.type(screen.getByRole("textbox", { name: /Company name/ }), "Công ty An");
    await userEvent.click(screen.getByRole("button", { name: "Delete for good" }));
    then({ ...standing(), company: { ...COMPANY, name: "Công ty Bảo An", version: 9 } });
    await userEvent.click(await screen.findByRole("button", { name: "Load the latest" }));
    // Another name now: what was typed is not it.
    expect(await screen.findByRole("region", { name: "Delete Công ty Bảo An?" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete for good" })).toBeDisabled();
  });

  test("what the API refuses is said, and it can be asked again", async () => {
    const { api } = open(standing());
    api.on("DELETE", "/api/office", () => withStatus(409, { error: { code: "conflict", message: "Try again in a moment." } }));
    await userEvent.click(await screen.findByRole("button", { name: "Delete Công ty An…" }));
    await userEvent.type(screen.getByRole("textbox", { name: /Company name/ }), "Công ty An");
    await userEvent.click(screen.getByRole("button", { name: "Delete for good" }));
    expect(await screen.findByText("Try again in a moment.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete for good" })).toBeEnabled();
  });
});

describe("while it goes on", () => {
  test("opened in the middle, it says how far it is and what it waits for; told that it moved on, it says that; and it is gone only when it is", async () => {
    const { then, tell, api } = open(going({ step: "volumes", waiting: "The sandbox service does not answer." }));
    expect(await screen.findByRole("region", { name: "Công ty An is being deleted" })).toBeInTheDocument();
    expect(steps()).toEqual(["Stop its work: done", "Remove its employees' desks: under way", "Remove its files: to do", "Remove its records: to do"]);
    expect(within(screen.getByRole("list", { name: "Steps" })).getAllByRole("listitem")[1]).toHaveAttribute("aria-current", "step");
    expect(screen.getByRole("status")).toHaveTextContent("The sandbox service does not answer. Orbit checks again by itself.");
    // It can't be stopped, nor asked for twice, from here.
    expect(screen.queryByRole("button")).toBeNull();
    then(going({ step: "records" }));
    tell();
    await waitFor(() => expect(steps()[3]).toBe("Remove its records: under way"));
    expect(screen.queryByText(/does not answer/)).toBeNull();
    then(NONE);
    tell();
    expect(await screen.findByText("Công ty An is deleted")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Create a company" })).toHaveAttribute("href", "#/office");
    expect(asked(api)).toEqual([]);
  });

  test("the office says so in place of every page of the company's; Today is the person's own", async () => {
    const api = fakeApi().on("GET", "/api/office/deletion", () => going({ step: "files" }));
    const office = (page: "overview" | "workforce" | "automation" | "company" | "today") => renderLive(<OfficeView page={page} item={null} tab={null} go={vi.fn()} account={authAccount()} deleting />);
    for (const page of ["overview", "workforce", "automation", "company"] as const) {
      const { unmount } = office(page);
      expect(await screen.findByRole("region", { name: "Công ty An is being deleted" })).toBeInTheDocument();
      unmount();
    }
    // Nothing of the company is read for a page that is not shown.
    expect([...new Set(api.calls.map((c) => c.path.split("?")[0]))]).toEqual(["/api/office/deletion"]);
    office("today");
    await waitFor(() => expect(api.calls.some((c) => c.path.startsWith("/api/today"))).toBe(true));
    expect(screen.queryByRole("region", { name: "Công ty An is being deleted" })).toBeNull();
  });
});
