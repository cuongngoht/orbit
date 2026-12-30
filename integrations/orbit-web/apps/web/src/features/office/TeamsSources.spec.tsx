// AUTOMATION ON A TEAMS CONVERSATION (0.9.0, F9), as the owner sees it: a source listens to one conversation, chosen among what
// one of their accounts has, made with no secret to show and fixed from then on; how it hears of it is said, and what is wrong
// with it; a rule can go by who wrote and whether it names the person -- never by what was written -- and starts work only for
// somebody who may read that conversation, which the form says before the server would.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { defaultSourceSettings, type EventSourceView, type MissionTemplateView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { automationGrant, eventSource } from "../../testing/automationFixtures";
import { missionTemplate, TEMPLATE_INVOICE, templateDocument } from "../../testing/enterpriseFixtures";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { ACCOUNT_ID, authAccount, authSession } from "../../testing/fixtures";
import { DEPT_ACCOUNTING, EMP_ANA, officeOperations } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { CHANNEL_SUPPORT, CHAT_RELEASE, listening, SOURCE_TEAMS, teamsChoices, teamsSource } from "../../testing/teamsFixtures";
import { CONN_TEAMS, CONN_TEAMS_TWO, connectionsOf, teamsAccount } from "../../testing/todayFixtures";
import { OfficeView } from "./OfficeView";

const A = "/api/automation";
const CHOICES = `/api/teams/connections/${CONN_TEAMS}/conversations`;
const ann = teamsAccount();
const stopped = teamsAccount({ id: CONN_TEAMS_TWO, login: "ann@fabrikam.example", state: "reauth_required" });

interface World {
  sources?: EventSourceView[];
  templates?: MissionTemplateView[];
  accounts?: ReturnType<typeof teamsAccount>[];
}

function office(w: World = {}) {
  const templates = w.templates ?? [missionTemplate()];
  const api = fakeApi()
    .on("GET", `${A}/sources`, () => w.sources ?? [eventSource(), teamsSource()])
    .on("GET", `${A}/rules`, () => [])
    .on("GET", `${A}/grants`, () => [automationGrant()])
    .on("GET", `${A}/templates`, () => templates)
    .on("GET", "/api/office/operations", () => officeOperations())
    .on("GET", `${A}/events`, () => ({ items: [], nextCursor: null }))
    .on("GET", `${A}/executions`, () => ({ items: [], nextCursor: null }))
    .on("GET", "/api/today/connections", () => connectionsOf({}, {}, [], w.accounts ?? [ann, stopped]))
    .on("GET", CHOICES, () => teamsChoices());
  for (const tpl of templates)
    api.on("GET", `${A}/templates/${tpl.id}/revisions`, () => [{ revision: tpl.revision, document: tpl.document, digest: tpl.digest, createdBy: `owner:${ACCOUNT_ID}`, createdAt: "2026-11-20T09:00:00.000Z" }]);
  return api;
}

const open = (item: string) => renderLive(<OfficeView page="automation" item={item} tab={null} params={null} go={vi.fn()} account={authAccount()} />);
const writes = (api: ReturnType<typeof fakeApi>) => api.calls.filter((c) => c.method !== "GET");
async function newSource(): Promise<HTMLElement> {
  await userEvent.click(await screen.findByRole("button", { name: "New source" }));
  const form = screen.getByRole("region", { name: "New event source" });
  await userEvent.type(within(form).getByRole("textbox", { name: /^Name/ }), "Release chat");
  await userEvent.selectOptions(within(form).getByRole("combobox", { name: "Kind" }), "Teams conversation");
  return form;
}

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

describe("Automation › Event sources: a Teams conversation", () => {
  test("its card says which conversation of which account it listens to, how Orbit Web hears of it, and what is wrong with it", async () => {
    const troubled = teamsSource({
      id: "5e000000-0000-4000-8000-000000000006",
      name: "Support channel",
      conversation: listening({ ...CHANNEL_SUPPORT, account: "ann@fabrikam.example", connectionState: "reauth_required", hearing: { state: "off", lastAt: null, trouble: null }, lookedAt: null, lastError: null }),
    });
    const failing = teamsSource({
      id: "5e000000-0000-4000-8000-000000000008",
      name: "Not told yet",
      conversation: listening({ hearing: { state: "failing", lastAt: null, trouble: { code: "unavailable", message: "it answered 503" } }, lookedAt: null, lastError: "Microsoft Teams did not answer." }),
    });
    office({ sources: [teamsSource(), troubled, failing, teamsSource({ id: "5e000000-0000-4000-8000-000000000007", name: "Older chat", conversation: null })] });
    open("sources");
    const card = await screen.findByRole("listitem", { name: "Release chat" });
    expect(card.textContent).toContain("Teams conversation · revision 1");
    expect(card.textContent).toContain("Somebody wrote there");
    expect(card.textContent).toContain("Group chat: Release 4, read as ann@contoso.example");
    expect(card.textContent).toMatch(/at once, when Microsoft says so\. Looked there Nov 20, 2026/);
    expect(card.textContent).toContain("What you write yourself, and what an app or Orbit Web writes, starts nothing.");
    expect(card.textContent).toContain("but never what was written.");
    expect(within(card).queryByRole("button", { name: "Replace secret" })).toBeNull();
    const support = screen.getByRole("listitem", { name: "Support channel" });
    expect(support.textContent).toContain("Channel: Platform › Support, read as ann@fabrikam.example");
    // What only the person can put right stands by itself, and nothing beside it says how it hears of what it cannot read.
    expect(support.textContent).toContain("Its account's sign-in does not work: nothing is heard until you sign in to it again");
    expect(support.textContent).not.toContain("Hears of it");
    const unheard = screen.getByRole("listitem", { name: "Not told yet" });
    expect(unheard.textContent).toContain("once a day: Microsoft does not say now when something is written (it answered 503). Not looked there yet. It could not be read since: Microsoft Teams did not answer.");
    // Nothing is known of what it listens to: it says so, and nothing in its place.
    expect(screen.getByRole("listitem", { name: "Older chat" }).textContent).toContain("This source listens to no conversation.");
  });

  test("a new one listens to one conversation of an account that works, and is made with no secret to show", async () => {
    const api = office({ sources: [eventSource()] }).on("POST", `${A}/sources`, (body) => ({ source: teamsSource({ name: (body as { name: string }).name }), secret: null }));
    open("sources");
    await screen.findByRole("listitem", { name: "Help desk hook" });
    const form = await newSource();
    const accounts = await within(form).findByRole("combobox", { name: /^Teams account/ });
    // One whose sign-in does not work is not offered: nothing would be heard through it.
    expect(within(accounts).getAllByRole("option").map((x) => x.textContent)).toEqual(["Choose an account…", "ann@contoso.example"]);
    // A webhook's limits mean nothing to it: nothing here asks for them.
    expect(within(form).queryByRole("textbox", { name: "Largest event (KB)" })).toBeNull();
    expect(within(form).getByRole("button", { name: "Create source" })).toBeDisabled();
    await userEvent.selectOptions(accounts, "ann@contoso.example");
    const talk = within(form).getByRole("combobox", { name: /^Conversation it listens to/ });
    const release = await within(talk).findByRole("option", { name: /^Release 4 \(Group chat.*last written/ });
    expect(within(within(talk).getByRole("group", { name: "Channels" })).getByRole("option", { name: "Platform › Support (Channel)" })).toBeInTheDocument();
    expect(within(form).getByRole("button", { name: "Create source" })).toBeDisabled();
    await userEvent.selectOptions(talk, release);
    await userEvent.click(within(form).getByRole("button", { name: "Create source" }));
    expect(await screen.findByRole("listitem", { name: "Release chat" })).toBeInTheDocument();
    expect(writes(api).map((c) => c.body)).toEqual([{ name: "Release chat", description: "", kind: "microsoft_teams", settings: defaultSourceSettings("microsoft_teams"), conversation: { connectionId: CONN_TEAMS, key: CHAT_RELEASE.key } }]);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  test("with no account that works it says where one is added; when Microsoft does not answer it says why", async () => {
    const none = office({ sources: [eventSource()], accounts: [stopped] });
    const first = open("sources");
    await screen.findByRole("listitem", { name: "Help desk hook" });
    let form = await newSource();
    expect(await within(form).findByRole("link", { name: "Settings → Connections" })).toHaveAttribute("href", expect.stringContaining("settings=connections"));
    expect(within(form).queryByRole("combobox", { name: /^Teams account/ })).toBeNull();
    expect(within(form).getByRole("button", { name: "Create source" })).toBeDisabled();
    expect(writes(none)).toEqual([]);
    first.unmount();

    office({ sources: [eventSource()] }).on("GET", CHOICES, () => withStatus(502, { error: { code: "provider_failed", message: "Microsoft Teams did not answer." } }));
    open("sources");
    await screen.findByRole("listitem", { name: "Help desk hook" });
    form = await newSource();
    await userEvent.selectOptions(await within(form).findByRole("combobox", { name: /^Teams account/ }), "ann@contoso.example");
    expect(await within(form).findByText("Microsoft Teams did not answer.")).toBeInTheDocument();
    expect(within(form).getByRole("button", { name: "Create source" })).toBeDisabled();
  });

  test("what it listens to is fixed once it is made: an edit says which it is and sends none", async () => {
    const api = office().on("PATCH", `${A}/sources/${SOURCE_TEAMS}`, (body) => teamsSource({ name: (body as { name: string }).name, revision: 2, version: 2 }));
    open("sources");
    await userEvent.click(within(await screen.findByRole("listitem", { name: "Release chat" })).getByRole("button", { name: "Edit" }));
    const form = screen.getByRole("region", { name: "Edit Release chat" });
    expect(form.textContent).toContain("Listens to Release 4 of ann@contoso.example: that was fixed when the source was made.");
    expect(within(form).queryByRole("combobox", { name: /^Teams account/ })).toBeNull();
    await userEvent.type(within(form).getByRole("textbox", { name: /^Name/ }), " (EU)");
    await userEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes(api)).toHaveLength(1));
    expect(writes(api)[0]?.body).toEqual({ name: "Release chat (EU)", description: "", settings: teamsSource().settings });
    expect(api.calls.some((c) => c.path.startsWith("/api/teams/"))).toBe(false);
  });
});

describe("Automation › Trigger rules: on a Teams conversation", () => {
  const forAna = missionTemplate({ id: TEMPLATE_INVOICE, name: "Release answers", document: templateDocument({ target: { kind: "employee", employeeId: EMP_ANA } }) });
  const forCeo = missionTemplate({ id: "7a000000-0000-4000-8000-000000000009", name: "For the CEO", document: templateDocument({ target: { kind: "ceo" } }) });

  test("says whose work it may start, and leads to what they may read; work for the CEO would be refused", async () => {
    office({ templates: [missionTemplate(), forAna, forCeo] });
    open("rules");
    await waitFor(() => expect(screen.getByRole("button", { name: "New rule" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "New rule" }));
    const form = screen.getByRole("region", { name: "New trigger rule" });
    await userEvent.selectOptions(within(form).getByRole("combobox", { name: /^Event source/ }), "Release chat (Teams conversation)");
    expect(within(form).getByRole("checkbox", { name: "TeamsMessageReceived" })).toBeInTheDocument();
    expect(form.textContent).toContain("What is written in Release 4 starts work only for somebody who may read it");
    expect(within(form).queryByRole("link", { name: "See what they may read" })).toBeNull();
    const template = within(form).getByRole("combobox", { name: /^Mission template/ });
    await userEvent.selectOptions(template, "Support ticket");
    expect(within(form).getByRole("link", { name: "See what they may read" })).toHaveAttribute("href", `#/office/department/${DEPT_ACCOUNTING}/conversations`);
    await userEvent.selectOptions(template, "Release answers");
    expect(within(form).getByRole("link", { name: "See what they may read" })).toHaveAttribute("href", `#/office/employee/${EMP_ANA}/access`);
    await userEvent.selectOptions(template, "For the CEO");
    expect(await within(form).findByText(/This template's missions go to the CEO\. What is written in Release 4 starts work for a department or an employee/)).toBeInTheDocument();
    // A webhook's rule needs nothing of the kind.
    await userEvent.selectOptions(within(form).getByRole("combobox", { name: /^Event source/ }), "Help desk hook (Webhook)");
    expect(form.textContent).not.toContain("Release 4");
  });
});
