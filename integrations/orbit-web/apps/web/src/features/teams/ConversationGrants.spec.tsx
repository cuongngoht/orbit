// WHAT SOMEBODY MAY READ OF A PERSON'S TEAMS (0.9.0, F9): nothing until the person turns an account on for them and chooses
// conversations, which are listed as Microsoft has them now; for a while unless the person says otherwise; proposing only
// where the account may send and a chat is chosen. An account whose sign-in does not work can only be turned off, and what
// one may read who left the office is only shown.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ConversationGrantView, DepartmentAccess, EmployeeAccess, UpdateConversationAccess } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { authAccount, authSession } from "../../testing/fixtures";
import { DEPT_ACCOUNTING, department, EMP_ANA, employeeDetail, roster } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { CHANNEL_SUPPORT, CHAT_BINH, CHAT_OLD, CHAT_RELEASE, conversationGrant, grantedTo, teamsChoices } from "../../testing/teamsFixtures";
import { CONN_TEAMS } from "../../testing/todayFixtures";
import { OfficeView } from "../office/OfficeView";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const ACCESS = `/api/employees/${EMP_ANA}/access`;
const CHOICES = `/api/teams/connections/${CONN_TEAMS}/conversations`;
const accessWith = (conversations: ConversationGrantView[]): EmployeeAccess => ({ employeeId: EMP_ANA, departmentId: null, assistantOf: null, rules: [], effective: [], mailboxes: [], conversations });

function office(start: ConversationGrantView, saved: ConversationGrantView = start) {
  return fakeApi()
    .on("GET", `/api/employees/${EMP_ANA}`, () => employeeDetail())
    .on("GET", ACCESS, () => accessWith([start]))
    .on("GET", CHOICES, () => teamsChoices())
    .on("PUT", ACCESS, () => accessWith([saved]));
}

const open = () => renderLive(<OfficeView page="employee" item={EMP_ANA} tab="access" go={vi.fn()} account={authAccount()} />);
const card = () => screen.findByRole("region", { name: "ann@contoso.example" });
const asked = (api: ReturnType<typeof fakeApi>) => api.calls.filter((c) => c.method === "PUT").map((c) => (c.body as { conversations: UpdateConversationAccess[] }).conversations[0]);
const can = (b: HTMLElement) => expect(b).not.toHaveAttribute("aria-disabled", "true");
const cannot = (b: HTMLElement) => expect(b).toHaveAttribute("aria-disabled", "true");

describe("what an employee may read of a Teams account", () => {
  test("nothing until the person turns it on and chooses a conversation, and then for a while", async () => {
    const api = office(conversationGrant(), grantedTo([CHAT_RELEASE], { expiresAt: new Date(Date.now() + 90 * 86_400_000).toISOString() }));
    open();
    const ann = await card();
    expect(screen.getByRole("region", { name: "Teams conversations" }).textContent).toContain("Ana reads nothing of your Teams accounts until you choose a conversation here");
    const on = within(ann).getByRole("switch", { name: "Let Ana read conversations of ann@contoso.example" });
    expect(on).not.toBeChecked();
    // Nothing was asked of Microsoft to show this.
    expect(api.calls.some((c) => c.path.startsWith(CHOICES))).toBe(false);
    await userEvent.click(on);
    const save = within(ann).getByRole("button", { name: "Save" });
    cannot(save);
    expect(ann.textContent).toContain("Nothing is chosen yet.");
    expect(within(ann).getByRole("combobox", { name: "How long it may" })).toHaveValue("90");
    await userEvent.click(within(ann).getByRole("button", { name: "Choose conversations" }));
    const list = await within(ann).findByRole("group", { name: "Conversations of ann@contoso.example" });
    expect(within(within(list).getByRole("group", { name: "Channels" })).getByRole("checkbox", { name: /Platform › Support/ })).not.toBeChecked();
    expect(within(list).getByRole("checkbox", { name: /Binh Tran.*nothing written yet/ })).toBeInTheDocument();
    await userEvent.click(within(list).getByRole("checkbox", { name: /Release 4.*last written/ }));
    await userEvent.click(within(list).getByRole("checkbox", { name: /Platform › Support/ }));
    expect(within(ann).getByRole("group", { name: "What they may read (2)" })).toBeInTheDocument();
    await userEvent.click(within(ann).getByRole("button", { name: "Take off Platform › Support" }));
    await waitFor(() => expect(within(ann).getByRole("button", { name: "Close the list" })).toHaveFocus());
    can(save);
    await userEvent.click(save);
    await waitFor(() => expect(asked(api)).toEqual([{ connectionId: CONN_TEAMS, enabled: true, conversations: [CHAT_RELEASE.key], propose: false, expiresInDays: 90 }]));
    expect(await within(ann).findByText("Saved.")).toBeInTheDocument();
    expect(ann.textContent).toContain("let read since");
    // What is saved keeps the end it has until the person chooses another.
    expect(within(ann).getByRole("combobox", { name: "How long it may" })).toHaveValue("keep");
  });

  test("proposing takes an account that may send, and a chat among what they read", async () => {
    const api = office(grantedTo([CHANNEL_SUPPORT], { canSend: true }), grantedTo([CHANNEL_SUPPORT, CHAT_BINH], { canSend: true, propose: true }));
    open();
    const ann = await card();
    const propose = within(ann).getByRole("checkbox", { name: "May propose messages to these chats" });
    expect(ann.textContent).toContain("once you approved its exact words");
    await userEvent.click(propose);
    expect(within(ann).getByText("Messages are proposed to chats only: choose one.")).toBeInTheDocument();
    cannot(within(ann).getByRole("button", { name: "Save" }));
    await userEvent.click(within(ann).getByRole("button", { name: "Choose conversations" }));
    await userEvent.click(await within(ann).findByRole("checkbox", { name: /Binh Tran/ }));
    await userEvent.click(within(ann).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(asked(api)).toEqual([{ connectionId: CONN_TEAMS, enabled: true, conversations: [CHANNEL_SUPPORT.key, CHAT_BINH.key], propose: true, expiresInDays: null }]));
  });

  test("an account that may not send says where that is allowed", async () => {
    office(grantedTo([CHAT_RELEASE]));
    open();
    const ann = await card();
    expect(within(ann).getByRole("checkbox", { name: "May propose messages to these chats" })).toBeDisabled();
    expect(within(ann).getByText(/sends no messages of employees yet/)).toBeInTheDocument();
    expect(within(ann).getByRole("link", { name: "Settings → Connections" })).toHaveAttribute("href", expect.stringContaining("settings=connections"));
  });

  test("a chat further down is found once more chats are read, and a name that is not there says so", async () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ ...CHAT_RELEASE, key: `${CHAT_RELEASE.key}${i}`, name: `Release ${i}`, lastAt: null }));
    const api = office(grantedTo([CHAT_RELEASE])).on("GET", CHOICES, (_body: unknown, url: URL) => (url.searchParams.get("cursor") === null ? teamsChoices({ chats: many, channels: [], nextCursor: "next" }) : teamsChoices({ chats: [{ ...CHAT_OLD, lastAt: null }], channels: [], nextCursor: null })));
    open();
    const ann = await card();
    await userEvent.click(within(ann).getByRole("button", { name: "Choose conversations" }));
    await userEvent.type(await within(ann).findByRole("searchbox", { name: "Find by name" }), "planning");
    expect(within(ann).getByText("No name matches so far: show more chats.")).toBeInTheDocument();
    await userEvent.click(within(ann).getByRole("button", { name: "Show more chats" }));
    expect(await within(ann).findByRole("checkbox", { name: /Planning 2025.*Meeting chat/ })).toBeInTheDocument();
    expect(api.calls.some((c) => c.path === `${CHOICES}?cursor=next`)).toBe(true);
    // No channel is watched with it: where one comes from is said.
    expect(within(ann).getByText(/A channel is listed once you watch it with this account/)).toBeInTheDocument();
  });

  test("a list Microsoft does not give now says why, and what was chosen stays", async () => {
    office(grantedTo([CHAT_RELEASE])).on("GET", CHOICES, () => withStatus(503, { error: { code: "provider_unavailable", message: "Microsoft Teams did not answer." } }));
    open();
    const ann = await card();
    await userEvent.click(within(ann).getByRole("button", { name: "Choose conversations" }));
    expect(await within(ann).findByText(/Microsoft Teams did not answer/)).toBeInTheDocument();
    expect(within(ann).getByRole("button", { name: "Take off Release 4" })).toBeInTheDocument();
  });

  test("what is refused is said, and stays to be changed", async () => {
    office(grantedTo([CHAT_RELEASE], { canSend: true })).on("PUT", ACCESS, () => withStatus(409, { error: { code: "connection_cannot_send", message: "ann@contoso.example was not let send messages through Orbit Web." } }));
    open();
    const ann = await card();
    await userEvent.click(within(ann).getByRole("checkbox", { name: "May propose messages to these chats" }));
    await userEvent.click(within(ann).getByRole("button", { name: "Save" }));
    expect(await within(ann).findByText(/was not let send messages through Orbit Web/)).toBeInTheDocument();
    can(within(ann).getByRole("button", { name: "Save" }));
  });

  test("while its sign-in does not work it can only be turned off", async () => {
    const api = office(grantedTo([CHAT_RELEASE, CHANNEL_SUPPORT], { connectionState: "reauth_required", propose: true }), conversationGrant({ connectionState: "reauth_required" }));
    open();
    const ann = await card();
    expect(within(ann).getByText("Sign in again")).toBeInTheDocument();
    expect(within(ann).getByText("Release 4")).toBeInTheDocument();
    expect(within(ann).queryByRole("button", { name: /Take off|Choose/ })).toBeNull();
    expect(ann.textContent).toContain("You can change it once the sign-in works again");
    expect(within(ann).getByRole("combobox", { name: "How long it may" })).toBeDisabled();
    const on = within(ann).getByRole("switch");
    await userEvent.click(on);
    await userEvent.click(within(ann).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(asked(api)).toEqual([{ connectionId: CONN_TEAMS, enabled: false, conversations: [], propose: false, expiresInDays: null }]));
    await waitFor(() => expect(on).toBeDisabled());
  });

  test("one that ran out is off as it was: turned on again it lets read the same, for a while", async () => {
    const api = office(conversationGrant({ conversations: [CHAT_RELEASE], expiresAt: "2026-01-01T00:00:00.000Z", grantedAt: "2025-12-01T00:00:00.000Z" }));
    open();
    const ann = await card();
    expect(ann.textContent).toContain("ran out");
    await userEvent.click(within(ann).getByRole("switch"));
    expect(within(ann).getByText("Release 4")).toBeInTheDocument();
    await userEvent.click(within(ann).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(asked(api)).toEqual([{ connectionId: CONN_TEAMS, enabled: true, conversations: [CHAT_RELEASE.key], propose: false, expiresInDays: 90 }]));
  });

  test("a temporary assistant is let read nothing by itself, and is told so", async () => {
    fakeApi()
      .on("GET", `/api/employees/${EMP_ANA}`, () => employeeDetail())
      .on("GET", ACCESS, () => ({ ...accessWith([]), assistantOf: { id: "e1000000-0000-4000-8000-000000000009", name: "Lan" } }));
    open();
    expect(await screen.findByText(/Ana reads a Teams conversation only through what Lan was let read/)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Teams conversations" })).toBeNull();
  });
});

describe("what a department's members may read of a Teams account", () => {
  const PATH = `/api/departments/${DEPT_ACCOUNTING}/access`;
  const start = (conversations: ConversationGrantView[]): DepartmentAccess => ({ departmentId: DEPT_ACCOUNTING, name: "Accounting", rules: [], effective: [], mailboxes: [], conversations });
  const openDepartment = () => renderLive(<OfficeView page="department" item={DEPT_ACCOUNTING} tab="conversations" go={vi.fn()} account={authAccount()} />);

  test("is changed in its own section, for all of them", async () => {
    const api = fakeApi()
      .on("GET", "/api/office/roster", () => roster({ departments: [department()] }))
      .on("GET", PATH, () => start([grantedTo([CHAT_RELEASE, CHAT_BINH])]))
      .on("PUT", PATH, () => start([grantedTo([CHAT_BINH])]));
    openDepartment();
    const ann = await card();
    expect(within(ann).getByRole("switch", { name: "Let Accounting's members read conversations of ann@contoso.example" })).toBeChecked();
    await userEvent.click(within(ann).getByRole("button", { name: "Take off Release 4" }));
    await userEvent.click(within(ann).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(asked(api)).toEqual([{ connectionId: CONN_TEAMS, enabled: true, conversations: [CHAT_BINH.key], propose: false, expiresInDays: null }]));
  });

  test("of one that is closed is only shown", async () => {
    fakeApi()
      .on("GET", "/api/office/roster", () => roster({ departments: [department({ archived: true })] }))
      .on("GET", PATH, () => start([grantedTo([CHAT_RELEASE])]));
    openDepartment();
    const ann = await card();
    expect(within(ann).getByRole("switch")).toBeDisabled();
    expect(within(ann).getByText("Release 4")).toBeInTheDocument();
    expect(within(ann).queryByRole("button")).toBeNull();
  });

  test("with no account connected it says where one is added", async () => {
    fakeApi()
      .on("GET", "/api/office/roster", () => roster({ departments: [department()] }))
      .on("GET", PATH, () => start([]));
    openDepartment();
    expect(await screen.findByText(/No Teams account is connected/)).toBeInTheDocument();
  });
});
