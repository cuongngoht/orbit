// SETTINGS › CONNECTIONS › MICROSOFT TEAMS (0.9.0, F9): the installation's app in the order it can be set up in, and nothing
// of Teams before Microsoft said it works; whoever may not change the app is told to ask, and never whom. Then a person's
// own accounts, as many as they have: added and signed in to again at Microsoft, finished once when they come back, each
// checked and removed by itself, and let in to Orbit Web only with the password. Each says how Orbit Web hears of what is
// written to it, and which channels are watched beside its chats. Another certificate waits beside the one in use; another
// app, or none, says what it ends and is asked once more.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MICROSOFT_ANSWER_KEYS, type MicrosoftAppView, type TodayConnectionView, type TodaySourceView, type TodayTeamsAccount } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { pushApp } from "../../testing/events";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { renderLive } from "../../testing/render";
import { appWithCertificate, certificateView, chatsSource, CONN_TEAMS, CONN_TEAMS_TWO, connectionsOf, microsoftAppView, readyApp, scopePage, scopeView, SOURCE_DOCS, syncRun, syncRuns, teamsAccount, todayConnection, todayPreferences } from "../../testing/todayFixtures";
import { ConnectionsSection } from "./ConnectionsSection";
import { calendarDay } from "./words";

const APP = "/api/microsoft/app";
const CLIENT = "3f2a1c04-1111-4222-8333-444455559c1e";
const DIRECTORY = "7d1c2f4e-0000-4000-8000-00000000000a";
const OTHER = "aaaaaaaa-1111-4222-8333-444455550000";
const refusal = (status: number, code: string, message: string) => withStatus(status, { error: { code, message } });

// What the server knows, changed by what a test sends it.
function server(app: MicrosoftAppView, teams: TodayTeamsAccount[] = []) {
  const s = { app, teams, ended: [] as TodayConnectionView[], sources: teams.map((a, i) => chatsSource({ id: `50000000-0000-4000-8000-0000000000c${i}`, connectionId: a.connection.id, organization: a.connection.login })) as TodaySourceView[] };
  const api = fakeApi()
    .on("GET", "/api/today/connections", () => connectionsOf({}, {}, s.ended, s.teams))
    .on("GET", "/api/today/sources", () => s.sources)
    .on("GET", "/api/today/preferences", () => todayPreferences())
    .on("GET", "/api/today/sync-runs", () => syncRuns())
    .on("GET", APP, () => s.app);
  return { api, s };
}

const open = (go: (url: string) => void = vi.fn()) => renderLive(<ConnectionsSection go={go} />);
const card = () => screen.findByRole("region", { name: "Microsoft Teams" });
// Each account, without what is listed inside it.
const accounts = () => [...screen.getByRole("list", { name: "Your Teams accounts" }).children] as HTMLElement[];
const row = (login: string) => within(screen.getByRole("list", { name: "Your Teams accounts" })).getByRole("listitem", { name: login });
const sent = (api: ReturnType<typeof fakeApi>) => api.calls.filter((c) => c.method !== "GET").map((c) => ({ method: c.method, path: c.path, body: c.body, ifMatch: c.headers["if-match"] }));
const text = (el: HTMLElement) => el.textContent!.replace(/\s+/g, " ");

beforeEach(() => rememberSession(authSession()));
afterEach(() => {
  rememberSession(null);
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("setting up Microsoft Teams", () => {
  test("three steps in the order they can be done, and nothing of Teams before Microsoft said the app works", async () => {
    let onTheApp = false;
    const { api, s } = server(microsoftAppView());
    api
      .on("PUT", APP, () => (s.app = appWithCertificate()))
      .on("POST", `${APP}/check`, () => {
        const trouble = { code: "certificate_missing", message: "Microsoft does not know this certificate on the app: upload it, then check again." };
        return (s.app = onTheApp ? readyApp() : appWithCertificate({ certificates: [certificateView({ checkedAt: "2026-11-20T09:10:00.000Z", trouble })] }));
      });
    open();
    const teams = await card();
    const steps = await within(teams).findByRole("list", { name: "Setting up Microsoft Teams" });
    expect(within(teams).getByText("Step 1 of 3")).toBeInTheDocument();
    expect(within(steps).getAllByRole("heading").map((h) => h.textContent)).toEqual(["Your app", "Certificate", "Teams accounts"]);
    expect(within(teams).getByText("https://orbit.example.com/oauth/microsoft/callback.html")).toBeInTheDocument();
    expect(within(teams).queryByRole("button", { name: "Add account at Microsoft" })).toBeNull();

    // 1. The two IDs: what cannot be one is said before anything is sent.
    const save = within(teams).getByRole("button", { name: "Save and make the certificate" });
    await userEvent.type(within(teams).getByRole("textbox", { name: "Application (client) ID" }), "my app");
    await userEvent.click(save);
    expect(within(teams).getAllByText(/This is not an ID/)).toHaveLength(2);
    await userEvent.clear(within(teams).getByRole("textbox", { name: /Application/ }));
    await userEvent.type(within(teams).getByRole("textbox", { name: /Application/ }), ` ${CLIENT.toUpperCase()} `);
    await userEvent.type(within(teams).getByRole("textbox", { name: /Directory/ }), CLIENT);
    expect(within(teams).getByText(/This is the Application ID again/)).toBeInTheDocument();
    await userEvent.click(save);
    expect(sent(api)).toEqual([]);
    await userEvent.clear(within(teams).getByRole("textbox", { name: /Directory/ }));
    await userEvent.type(within(teams).getByRole("textbox", { name: /Directory/ }), DIRECTORY);
    await userEvent.click(save);
    await waitFor(() => expect(sent(api)).toEqual([{ method: "PUT", path: APP, body: { clientId: CLIENT, tenantId: DIRECTORY, audience: "organizations" }, ifMatch: '"0"' }]));

    // 2. The certificate: the public part, to be put on the app. The keyboard is there.
    expect(await within(teams).findByText("Step 2 of 3")).toBeInTheDocument();
    await waitFor(() => expect(within(teams).getByRole("heading", { name: "Certificate" })).toHaveFocus());
    expect(within(teams).getByRole("heading", { name: "Your app (done)" })).toBeInTheDocument();
    const file = within(teams).getByRole("link", { name: "Download orbit-3f2a1c04.cer" });
    expect([file.getAttribute("href"), file.getAttribute("download")]).toEqual([`${APP}/certificates/${certificateView().id}/file`, "orbit-3f2a1c04.cer"]);
    expect(within(teams).getByText(`Valid until ${calendarDay("2027-11-20")}`)).toBeInTheDocument();
    expect(within(teams).getByRole("link", { name: "Open that page" })).toHaveAttribute("href", expect.stringContaining(CLIENT));
    expect(within(teams).getByText(certificateView().thumbprint)).toBeInTheDocument();
    await userEvent.click(within(teams).getByRole("button", { name: "I uploaded it: check" }));
    expect(await within(teams).findByText(/Microsoft does not know this certificate on the app/)).toBeInTheDocument();
    expect(within(teams).queryByRole("button", { name: "Add account at Microsoft" })).toBeNull();

    // 3. Microsoft has it: only now are there accounts to add, and that is where the keyboard is.
    onTheApp = true;
    await userEvent.click(within(teams).getByRole("button", { name: "I uploaded it: check" }));
    expect(await within(teams).findByText("Ready")).toBeInTheDocument();
    expect(within(teams).queryByRole("list", { name: "Setting up Microsoft Teams" })).toBeNull();
    expect(within(teams).getByRole("button", { name: "Add account at Microsoft" })).toBeInTheDocument();
    expect(within(teams).getByRole("heading", { name: "Your Teams accounts" })).toHaveFocus();
  });

  test("an app that was changed meanwhile is not written over: the latest is loaded, and the person decides again", async () => {
    const { api, s } = server(appWithCertificate({ version: 1 }));
    api.on("PUT", APP, () => refusal(412, "stale_version", "The Microsoft app changed since you read it: load the latest."));
    open();
    const teams = await card();
    await userEvent.click(await within(teams).findByRole("button", { name: "Change your app" }));
    const id = within(teams).getByRole("textbox", { name: "Application (client) ID" });
    expect(id).toHaveFocus();
    expect(id).toHaveValue(CLIENT);
    await userEvent.click(within(teams).getByRole("radio", { name: "Only people of this organization" }));
    await userEvent.click(within(teams).getByRole("button", { name: "Save" }));
    expect(await within(teams).findByText(/nothing was done/)).toBeInTheDocument();
    s.app = appWithCertificate({ version: 4 });
    api.on("PUT", APP, () => (s.app = appWithCertificate({ audience: "tenant", version: 5 })));
    await userEvent.click(within(teams).getByRole("button", { name: "Load the latest" }));
    await userEvent.click(within(teams).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent(api).map((c) => [(c.body as { audience: string }).audience, c.ifMatch])).toEqual([["tenant", '"1"'], ["tenant", '"4"']]));
    expect(await within(teams).findByText(`${CLIENT} · Only people of this organization`)).toBeInTheDocument();
    expect(within(teams).getByRole("button", { name: "Change your app" })).toHaveFocus();
  });

  test("anybody else is told to ask whoever set Orbit Web up; once it works they add their own accounts, and see no app", async () => {
    const others = { mayEdit: false, clientId: null, tenantId: null, audience: null, certificates: [], uses: null, runsOutAt: null };
    const { s } = server(microsoftAppView(others));
    const page = open();
    let teams = await card();
    expect(await within(teams).findByText(/Whoever set Orbit Web up enters it in their own Settings: ask them/)).toBeInTheDocument();
    expect(within(teams).getByText("Not set up")).toBeInTheDocument();
    expect(within(teams).queryByRole("textbox")).toBeNull();
    expect(within(teams).queryByRole("button")).toBeNull();
    page.unmount();

    s.app = readyApp(others);
    open();
    teams = await card();
    expect(await within(teams).findByRole("button", { name: "Add account at Microsoft" })).toBeInTheDocument();
    expect(within(teams).queryByRole("button", { name: "Manage the Microsoft app" })).toBeNull();
    expect(text(teams)).not.toContain("3f2a1c04");
  });

  test("where Microsoft could send nobody back to, that is said and nothing is asked for", async () => {
    const { s } = server(microsoftAppView({ unavailable: "public_origin", redirectUri: null }));
    const page = open();
    expect(await within(await card()).findByText(/Whoever runs the server sets ORBIT_WEB_PUBLIC_ORIGIN/)).toBeInTheDocument();
    expect(within(await card()).queryByRole("textbox")).toBeNull();
    page.unmount();
    s.app = microsoftAppView({ unavailable: "trial", redirectUri: null });
    open();
    expect(await within(await card()).findByText(/A trial of Orbit Web cannot connect Microsoft Teams/)).toBeInTheDocument();
  });

  test("a card that could not be read says so, and the rest of the page stands", async () => {
    const { api } = server(readyApp());
    api.on("GET", APP, () => refusal(500, "internal", "Something went wrong."));
    open();
    expect(await within(await card()).findByText(/Something went wrong/)).toBeInTheDocument();
    expect(await screen.findByRole("region", { name: "GitHub" })).toBeInTheDocument();
  });
});

describe("a person's Teams accounts", () => {
  test("one is added at Microsoft, with the address offered there if they gave one; an administrator's link is there to pass on", async () => {
    const go = vi.fn();
    const { api } = server(readyApp());
    const user = userEvent.setup();
    const written: string[] = [];
    vi.spyOn(navigator.clipboard, "writeText").mockImplementation((link) => Promise.resolve(void written.push(link)));
    let asked = 0;
    api.on("POST", "/api/today/microsoft/sign-in", () => (asked++ === 0 ? refusal(429, "sign_in_limit", "Five sign-ins at Microsoft are open: finish one, or wait ten minutes.") : { authorizationUrl: "https://login.example/authorize", expiresAt: "2026-11-20T09:40:00.000Z" }));
    open(go);
    const teams = await card();
    await user.type(await within(teams).findByRole("textbox", { name: "E-mail (optional)" }), " ann@contoso.example ");
    await user.click(within(teams).getByRole("button", { name: "Add account at Microsoft" }));
    expect(await within(teams).findByText(/Five sign-ins at Microsoft are open/)).toBeInTheDocument();
    expect(go).not.toHaveBeenCalled();
    await user.click(within(teams).getByRole("button", { name: "Add account at Microsoft" }));
    await waitFor(() => expect(go).toHaveBeenCalledWith("https://login.example/authorize"));
    await user.clear(within(teams).getByRole("textbox", { name: "E-mail (optional)" }));
    await user.click(within(teams).getByRole("button", { name: "Add account at Microsoft" }));
    await waitFor(() => expect(go).toHaveBeenCalledTimes(2));
    expect(sent(api).map((c) => c.body)).toEqual(["ann@contoso.example", "ann@contoso.example", null].map((loginHint) => ({ loginHint, connectionId: null, channels: false, sending: false })));
    await user.click(within(teams).getByRole("button", { name: "Copy the approval link" }));
    expect(written).toEqual([readyApp().approvalUrl]);
  });

  test("back from Microsoft it is finished once, and what came of it is said", async () => {
    window.sessionStorage.setItem(MICROSOFT_ANSWER_KEYS.teams, JSON.stringify({ state: "teams.abc", code: "1.AVoA", error: null }));
    const { api, s } = server(readyApp());
    api.on("POST", "/api/today/microsoft/sign-in/finish", () => {
      s.teams = [teamsAccount()];
      return teamsAccount().connection;
    });
    const page = open();
    const teams = await card();
    expect(await within(teams).findByText("Ann Nguyen (ann@contoso.example) is connected.")).toBeInTheDocument();
    expect(await within(teams).findByRole("listitem", { name: "ann@contoso.example" })).toBeInTheDocument();
    expect(sent(api)).toEqual([{ method: "POST", path: "/api/today/microsoft/sign-in/finish", body: { state: "teams.abc", code: "1.AVoA", error: null }, ifMatch: undefined }]);
    page.unmount();
    open();
    expect(await within(await card()).findByRole("listitem", { name: "ann@contoso.example" })).toBeInTheDocument();
    expect(sent(api)).toHaveLength(1);
  });

  test("a sign-in that came to nothing says why, and one that cannot be read says to start again", async () => {
    window.sessionStorage.setItem(MICROSOFT_ANSWER_KEYS.teams, JSON.stringify({ state: "teams.abc", code: null, error: "access_denied" }));
    const { api } = server(readyApp());
    api.on("POST", "/api/today/microsoft/sign-in/finish", () => refusal(409, "sign_in_declined", "Microsoft did not let you allow this. If it asked for an administrator, send them the approval link."));
    const page = open();
    expect(await within(await card()).findByText(/send them the approval link/)).toBeInTheDocument();
    page.unmount();
    window.sessionStorage.setItem(MICROSOFT_ANSWER_KEYS.teams, "{}");
    open();
    expect(await within(await card()).findByText(/could not be read, so no account was added: start again/)).toBeInTheDocument();
    expect(sent(api)).toHaveLength(1);
  });

  test("each stands by itself: one that ended is signed in to again as the same account, and two of one name say which directory they are of", async () => {
    const go = vi.fn();
    const ended = { code: "sign_in_ended", message: "Microsoft no longer accepts this sign-in: sign in again." };
    const { api } = server(readyApp(), [teamsAccount(), teamsAccount({ id: CONN_TEAMS_TWO, login: "ann@contoso.example", displayName: null, tenant: "0b0b0b0b-0000-4000-8000-00000000000b", state: "reauth_required", trouble: ended })]);
    api.on("POST", "/api/today/microsoft/sign-in", () => ({ authorizationUrl: "https://login.example/again", expiresAt: "2026-11-20T09:40:00.000Z" }));
    open(go);
    await card();
    await waitFor(() => expect(accounts()).toHaveLength(2));
    const [works, stopped] = accounts() as [HTMLElement, HTMLElement];
    expect(text(works)).toContain("Directory 7d1c2f4e-0000-4000-8000-00000000000a");
    expect(text(stopped)).toContain("Directory 0b0b0b0b-0000-4000-8000-00000000000b");
    expect(within(works).queryByRole("button", { name: "Sign in again" })).toBeNull();
    expect(within(stopped).getByText(ended.message)).toBeInTheDocument();
    // What does not work cannot let anybody in either.
    expect(within(stopped).queryByRole("switch")).toBeNull();
    await userEvent.click(within(stopped).getByRole("button", { name: "Sign in again" }));
    await waitFor(() => expect(go).toHaveBeenCalledWith("https://login.example/again"));
    expect(sent(api).map((c) => c.body)).toEqual([{ loginHint: null, connectionId: CONN_TEAMS_TWO, channels: false, sending: false }]);
  });

  test("a check says what Microsoft said; one is removed only when asked for twice, against the version read, and the keyboard comes back", async () => {
    const { api, s } = server(readyApp(), [teamsAccount({ version: 3 }), teamsAccount({ id: CONN_TEAMS_TWO, login: "ann@fabrikam.example" }, { signsIn: true })]);
    api
      .on("POST", `/api/today/connections/${CONN_TEAMS}/check`, () => {
        s.teams = [teamsAccount({ version: 4, checkedAt: "2026-11-20T09:20:00.000Z", trouble: { code: "provider_unavailable", message: "Microsoft could not be reached." } }), s.teams[1]!];
        return s.teams[0]!.connection;
      })
      .on("POST", `/api/today/connections/${CONN_TEAMS_TWO}/disconnect`, () => {
        const gone = { ...s.teams[1]!.connection, state: "ended" as const, endedAt: "2026-11-20T09:30:00.000Z", endedReason: "disconnected" as const };
        s.teams = s.teams.slice(0, 1);
        s.ended = [gone];
        return gone;
      });
    open();
    await card();
    await screen.findByRole("list", { name: "Your Teams accounts" });
    await userEvent.click(within(row("ann@contoso.example")).getByRole("button", { name: "More for ann@contoso.example" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Check now" }));
    await waitFor(() => expect(within(row("ann@contoso.example")).getByText("Microsoft could not be reached.")).toBeInTheDocument());

    const more = () => within(row("ann@fabrikam.example")).getByRole("button", { name: "More for ann@fabrikam.example" });
    await userEvent.click(more());
    await userEvent.click(await screen.findByRole("menuitem", { name: "Remove…" }));
    let ask = await screen.findByRole("alertdialog", { name: "Remove ann@fabrikam.example?" });
    expect(text(ask)).toContain("It no longer signs you in to Orbit Web either: your password does.");
    await userEvent.click(within(ask).getByRole("button", { name: "Keep it" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(more()).toHaveFocus());
    await userEvent.click(more());
    await userEvent.click(await screen.findByRole("menuitem", { name: "Remove…" }));
    ask = await screen.findByRole("alertdialog", { name: "Remove ann@fabrikam.example?" });
    await userEvent.click(within(ask).getByRole("button", { name: "Remove the account" }));
    expect(text(await screen.findByRole("region", { name: "Earlier connections" }))).toContain("Microsoft Teams as ann@fabrikam.example: disconnected");
    expect(accounts()).toHaveLength(1);
    expect(sent(api).map((c) => [c.path.split("/").at(-1), c.ifMatch])).toEqual([["check", undefined], ["disconnect", '"3"']]);
  });

  test("one signs its person in to Orbit Web only once they gave their password; it stops at once", async () => {
    const { api, s } = server(readyApp(), [teamsAccount()]);
    const at = `/api/today/connections/${CONN_TEAMS}/orbit-sign-in`;
    api.on("POST", at, (body) => {
      const asked = body as { on: boolean; password?: string };
      if (asked.on && asked.password !== "violet harbour lantern") return refusal(401, "invalid_credentials", "The password is not right.");
      s.teams = [teamsAccount({}, { signsIn: asked.on })];
      return connectionsOf({}, {}, [], s.teams);
    });
    open();
    await card();
    await screen.findByRole("list", { name: "Your Teams accounts" });
    const way = () => within(row("ann@contoso.example")).getByRole("switch", { name: "Also signs me in to Orbit Web: ann@contoso.example" });
    expect(way()).not.toBeChecked();
    await userEvent.click(way());
    const ask = await screen.findByRole("dialog", { name: "Let ann@contoso.example sign you in to Orbit Web?" });
    expect(within(ask).getByLabelText("Your Orbit Web password")).toHaveFocus();
    expect(sent(api)).toEqual([]);
    await userEvent.type(within(ask).getByLabelText("Your Orbit Web password"), "not it{Enter}");
    expect(await within(ask).findByText("The password is not right.")).toBeInTheDocument();
    await userEvent.clear(within(ask).getByLabelText("Your Orbit Web password"));
    await userEvent.type(within(ask).getByLabelText("Your Orbit Web password"), "violet harbour lantern");
    await userEvent.click(within(ask).getByRole("button", { name: "Let it sign me in" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(way()).toBeChecked());
    await waitFor(() => expect(way()).toHaveFocus());
    await userEvent.click(way());
    await waitFor(() => expect(way()).not.toBeChecked());
    expect(sent(api).map((c) => c.body)).toEqual([{ on: true, password: "not it" }, { on: true, password: "violet harbour lantern" }, { on: false }]);
  });
});

describe("what is written to an account", () => {
  const HEARS = "Microsoft says so as soon as somebody writes to you.";

  test("each account says how Orbit hears of it: as it is written, or only when it is looked for, and why", async () => {
    const wait = { code: "not_reached", message: "Microsoft called and got no answer." };
    const { s } = server(readyApp(), [
      teamsAccount(),
      teamsAccount({ id: CONN_TEAMS_TWO, login: "ann@fabrikam.example" }, { hearing: { state: "told", lastAt: "2026-11-20T09:25:00.000Z", trouble: null } }),
      teamsAccount({ id: "c0000000-0000-4000-8000-000000000005", login: "ann@third.example" }, { hearing: { state: "failing", lastAt: null, trouble: wait } }),
      teamsAccount({ id: "c0000000-0000-4000-8000-000000000006", login: "ann@fourth.example" }, { hearing: { state: "unreachable", lastAt: null, trouble: null } }),
      teamsAccount({ id: "c0000000-0000-4000-8000-000000000007", login: "ann@fifth.example" }, { hearing: { state: "off", lastAt: null, trouble: null } }),
    ]);
    open();
    await card();
    await screen.findByRole("list", { name: "Your Teams accounts" });
    expect(s.teams).toHaveLength(5);
    expect(within(row("ann@contoso.example")).getByText(HEARS)).toBeInTheDocument();
    expect(text(row("ann@fabrikam.example"))).toMatch(/as soon as somebody writes to you, the last time .*2026/);
    expect(text(row("ann@third.example"))).toContain("Microsoft called and got no answer. Until it does, this account is read once a day");
    expect(text(row("ann@fourth.example"))).toContain("let Microsoft in at /api/v1/hooks/");
    expect(text(row("ann@fifth.example"))).toContain("Nothing is read of this account now");
  });

  test("its chats are watched with it: they are paused by themselves, have no pace to choose, and are not removed without it", async () => {
    const { api, s } = server(readyApp(), [teamsAccount()]);
    const [chats] = s.sources as [TodaySourceView];
    api.on("POST", `/api/today/sources/${chats.id}/pause`, () => (s.sources = [{ ...chats, state: "paused", version: 6 }])[0]).on("POST", "/api/today/sync", () => ({ runs: [syncRun()], refused: [] }));
    open();
    await card();
    const watched = within(await within(await screen.findByRole("listitem", { name: "ann@contoso.example" })).findByRole("list", { name: "Watched as ann@contoso.example" }));
    expect(watched.getByRole("link", { name: "Chats" })).toHaveAttribute("href", "https://teams.microsoft.com/l/chat/");
    expect(text(watched.getByRole("listitem"))).toContain("What is written to you · last read");
    expect(watched.queryByRole("combobox")).toBeNull();
    expect(watched.queryByRole("button", { name: /^Remove/ })).toBeNull();
    await userEvent.click(within(row("ann@contoso.example")).getByRole("button", { name: "More for ann@contoso.example" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Read now" }));
    await waitFor(() => expect(sent(api).map((c) => [c.path, c.body])).toEqual([["/api/today/sync", { connectionId: CONN_TEAMS }]]));
    await userEvent.click(watched.getByRole("button", { name: "Pause Chats · ann@contoso.example" }));
    await waitFor(() => expect(watched.getByText("Paused")).toBeInTheDocument());
    expect(sent(api).at(-1)).toMatchObject({ path: `/api/today/sources/${chats.id}/pause`, ifMatch: '"5"' });
  });

  test("channels take more than chats: what that is is said first, with a link for whoever allows it, and asked for by the person", async () => {
    const go = vi.fn();
    const { api } = server(readyApp(), [teamsAccount()]);
    api.on("POST", "/api/today/microsoft/sign-in", () => ({ authorizationUrl: "https://login.example/channels", expiresAt: "2026-11-20T09:40:00.000Z" }));
    open(go);
    await card();
    const user = userEvent.setup();
    const copied = vi.spyOn(navigator.clipboard, "writeText");
    const channels = () => within(row("ann@contoso.example")).getByRole("button", { name: "Watch channels: ann@contoso.example" });
    await screen.findByRole("list", { name: "Your Teams accounts" });
    await user.click(channels());
    const ask = within(row("ann@contoso.example")).getByRole("group", { name: "Watch channels" });
    expect(ask).toHaveFocus();
    expect(text(ask)).toContain("an administrator of your organization allows it once");
    await user.click(within(ask).getByRole("button", { name: "Copy the approval link for channels" }));
    expect(copied).toHaveBeenCalledWith(readyApp().channelsApprovalUrl);
    // Not now: the keyboard goes back to where it came from.
    await user.click(within(ask).getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(channels()).toHaveFocus());
    await user.click(channels());
    await user.click(within(row("ann@contoso.example")).getByRole("button", { name: "Sign in for channels" }));
    await waitFor(() => expect(go).toHaveBeenCalledWith("https://login.example/channels"));
    expect(sent(api).map((c) => c.body)).toEqual([{ loginHint: null, connectionId: CONN_TEAMS, channels: true, sending: false }]);
  });

  test("an account sends what employees propose once its person let it at Microsoft: what that means is said first, and it stops here", async () => {
    const go = vi.fn();
    const { api, s } = server(readyApp(), [teamsAccount()]);
    api.on("POST", "/api/today/microsoft/sign-in", () => ({ authorizationUrl: "https://login.example/sending", expiresAt: "2026-11-20T09:40:00.000Z" }));
    open(go);
    await card();
    const user = userEvent.setup();
    const copied = vi.spyOn(navigator.clipboard, "writeText");
    const sends = () => within(row("ann@contoso.example")).getByRole("switch", { name: "Send messages employees propose: ann@contoso.example" });
    await screen.findByRole("list", { name: "Your Teams accounts" });
    expect(sends()).not.toBeChecked();
    await user.click(sends());
    const ask = within(row("ann@contoso.example")).getByRole("group", { name: "Send messages employees propose" });
    expect(ask).toHaveFocus();
    expect(text(ask)).toContain("once you approved its exact words");
    await user.click(within(ask).getByRole("button", { name: "Copy the approval link for sending" }));
    expect(copied).toHaveBeenCalledWith(readyApp().sendingApprovalUrl);
    await user.click(within(ask).getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(sends()).toHaveFocus());
    expect(sends()).not.toBeChecked();
    expect(sent(api)).toEqual([]);
    await user.click(sends());
    await user.click(within(row("ann@contoso.example")).getByRole("button", { name: "Sign in to allow it" }));
    await waitFor(() => expect(go).toHaveBeenCalledWith("https://login.example/sending"));
    expect(sent(api).map((c) => c.body)).toEqual([{ loginHint: null, connectionId: CONN_TEAMS, channels: false, sending: true }]);

    // Back from Microsoft it may: it is stopped with one press, against what the page showed.
    s.teams = [teamsAccount({ canWrite: true, version: 4 })];
    pushApp("office.changed", { areas: ["today"], missionId: null, version: 9 });
    await waitFor(() => expect(sends()).toBeChecked());
    api.on("POST", `/api/today/connections/${CONN_TEAMS}/stop-sending`, () => {
      s.teams = [teamsAccount({ canWrite: false, version: 5 })];
      return s.teams[0]!.connection;
    });
    await user.click(sends());
    await waitFor(() => expect(sends()).not.toBeChecked());
    expect(sent(api).at(-1)).toMatchObject({ path: `/api/today/connections/${CONN_TEAMS}/stop-sending`, ifMatch: '"4"' });
  });

  test("an account whose sign-in does not work may still be stopped, and lets nobody be let", async () => {
    server(readyApp(), [teamsAccount({ state: "reauth_required", canWrite: true }), teamsAccount({ id: CONN_TEAMS_TWO, login: "ann@fabrikam.example", state: "reauth_required", canWrite: false })]);
    open();
    await card();
    await screen.findByRole("list", { name: "Your Teams accounts" });
    expect(within(row("ann@contoso.example")).getByRole("switch", { name: "Send messages employees propose: ann@contoso.example" })).toBeChecked();
    expect(within(row("ann@fabrikam.example")).queryByRole("switch")).toBeNull();
  });

  test("once they may be read, a channel is chosen in its team; two teams of one name are two; nothing written there is shown before", async () => {
    const [one, two] = ["11111111-0000-4000-8000-000000000001", "11111111-0000-4000-8000-000000000002"];
    const channel = (name: string, over = {}) => scopeView(name, { kind: "teams_channel", organization: "Platform", scopeKey: `teams:channel:t:${two}:19:${name}@thread.tacv2`, ...over });
    const { api, s } = server(readyApp(), [teamsAccount({}, { channels: true })]);
    api
      .on("GET", `/api/today/connections/${CONN_TEAMS}/scopes`, (_, url) => (url.searchParams.get("organization") === two ? scopePage([channel("General"), channel("Support")], { connectionId: CONN_TEAMS, organization: two }) : scopePage([], { connectionId: CONN_TEAMS, organizations: [{ id: one, name: "Platform" }, { id: two, name: "Platform" }] })))
      .on("POST", "/api/today/sources", () => {
        s.sources = [...s.sources, chatsSource({ id: SOURCE_DOCS, kind: "teams_channel", organization: "Platform", name: "Support" })];
        return { sources: [], refused: [] };
      });
    open();
    await card();
    await screen.findByRole("list", { name: "Your Teams accounts" });
    await userEvent.click(within(row("ann@contoso.example")).getByRole("button", { name: "Watch channels: ann@contoso.example" }));
    const picker = await within(row("ann@contoso.example")).findByRole("region", { name: "Choose what to watch" });
    expect(text(picker)).toContain("In each one, Orbit finds what names you.");
    await userEvent.selectOptions(await within(picker).findByRole("combobox", { name: "Team" }), two);
    const list = await within(picker).findByRole("group", { name: "Channels" });
    expect(within(list).getAllByRole("checkbox").map((c) => c.getAttribute("type"))).toHaveLength(2);
    expect(within(picker).queryByRole("button", { name: /^Preview/ })).toBeNull();
    expect(within(picker).queryByRole("textbox")).toBeNull();
    await userEvent.click(within(list).getByRole("checkbox", { name: "Support" }));
    await userEvent.click(within(picker).getByRole("button", { name: "Watch 1" }));
    const watched = await within(row("ann@contoso.example")).findByRole("link", { name: "Platform/Support" });
    expect(text(watched.closest("li")!)).toContain("What names you");
    expect(within(watched.closest("li")!).getByRole("button", { name: "Remove Platform/Support" })).toBeInTheDocument();
    expect(sent(api).map((c) => c.body)).toEqual([{ connectionId: CONN_TEAMS, scopes: [{ kind: "teams_channel", organization: "Platform", project: null, name: "Support", scopeKey: `teams:channel:t:${two}:19:Support@thread.tacv2` }] }]);
  });
});

describe("the app once it works", () => {
  test("another certificate waits beside the one in use, and takes its place when Microsoft has it", async () => {
    const soon = certificateView({ state: "in_use", notAfter: "2026-12-05T09:00:00.000Z" });
    const next = certificateView({ id: "ce000000-0000-4000-8000-000000000002", thumbprint: "B".repeat(40) });
    const { api, s } = server(readyApp({ certificates: [soon], runsOutAt: soon.notAfter }), [teamsAccount()]);
    api
      .on("POST", `${APP}/certificates`, () => (s.app = readyApp({ certificates: [soon, next], runsOutAt: soon.notAfter, version: 3 })))
      .on("POST", `${APP}/check`, () => (s.app = readyApp({ certificates: [{ ...next, state: "in_use" }], version: 4 })));
    open();
    const teams = await card();
    expect(await within(teams).findByText(`The app's certificate runs out on ${calendarDay("2026-12-05")}. Make another one and upload it: the one in use goes on working meanwhile, and nobody signs in again.`)).toBeInTheDocument();
    await userEvent.click(within(teams).getByRole("button", { name: "Make another certificate" }));
    const another = await within(teams).findByRole("region", { name: "Another certificate" });
    expect(within(another).getByText("B".repeat(40))).toBeInTheDocument();
    expect(within(teams).getByText("Ready")).toBeInTheDocument();
    expect(within(teams).getByRole("listitem", { name: "ann@contoso.example" })).toBeInTheDocument();
    await userEvent.click(within(another).getByRole("button", { name: "I uploaded it: check" }));
    await waitFor(() => expect(within(teams).queryByRole("region", { name: "Another certificate" })).toBeNull());
    expect(within(teams).queryByText(/runs out on/)).toBeNull();
    expect(sent(api).map((c) => [c.path, c.ifMatch])).toEqual([[`${APP}/certificates`, '"2"'], [`${APP}/check`, undefined]]);
  });

  test("another app, or none, says how many it touches and is asked once more", async () => {
    const uses = { teamsAccounts: 2, mailboxes: 1, signIns: 0 };
    const { api, s } = server(readyApp({ uses }), [teamsAccount()]);
    api
      .on("PUT", APP, () => (s.app = appWithCertificate({ clientId: OTHER, version: 3 })))
      .on("DELETE", APP, () => {
        s.teams = [];
        s.ended = [todayConnection({ id: CONN_TEAMS, provider: "microsoft_teams", login: "ann@contoso.example", state: "ended", endedAt: "2026-11-20T09:30:00.000Z", endedReason: "app_removed" })];
        return (s.app = microsoftAppView({ version: 3 }));
      });
    open();
    const teams = await card();
    expect(await within(teams).findByText(`App 3f2a1c04…9c1e · People of several organizations · certificate valid until ${calendarDay("2027-11-20")}`)).toBeInTheDocument();
    await userEvent.click(within(teams).getByRole("button", { name: "Manage the Microsoft app" }));
    const manage = await within(teams).findByRole("region", { name: "Manage the Microsoft app" });
    expect(within(manage).getByText("This app is used by 2 Teams accounts, 1 mailbox.")).toBeInTheDocument();

    await userEvent.click(within(manage).getByRole("button", { name: "Change the IDs" }));
    expect(within(manage).getByRole("textbox", { name: "Application (client) ID" })).toHaveFocus();
    await userEvent.clear(within(manage).getByRole("textbox", { name: "Application (client) ID" }));
    await userEvent.type(within(manage).getByRole("textbox", { name: "Application (client) ID" }), OTHER);
    await userEvent.click(within(manage).getByRole("button", { name: "Save" }));
    let ask = await screen.findByRole("alertdialog", { name: "Use another app?" });
    expect(text(ask)).toContain("This app is used by 2 Teams accounts, 1 mailbox. Another app is another consent");
    await userEvent.click(within(ask).getByRole("button", { name: "Keep it" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(sent(api)).toEqual([]);
    await userEvent.click(await within(manage).findByRole("button", { name: "Keep it" }));
    expect(within(manage).getByRole("button", { name: "Change the IDs" })).toHaveFocus();

    await userEvent.click(within(manage).getByRole("button", { name: "Remove the app…" }));
    ask = await screen.findByRole("alertdialog", { name: "Remove the Microsoft app?" });
    expect(text(ask)).toContain("This app is used by 2 Teams accounts, 1 mailbox. The Teams accounts are removed with what was found through them");
    await userEvent.click(within(ask).getByRole("button", { name: "Remove the app" }));
    expect(await within(teams).findByText("Step 1 of 3")).toBeInTheDocument();
    expect(sent(api)).toEqual([{ method: "DELETE", path: APP, body: undefined, ifMatch: '"2"' }]);
    expect(within(teams).queryByRole("list", { name: "Your Teams accounts" })).toBeNull();
    expect(text(await screen.findByRole("region", { name: "Earlier connections" }))).toContain("Microsoft Teams as ann@contoso.example: ended with this installation's Microsoft app");
    await waitFor(() => expect(within(teams).getByRole("heading", { name: "Your app" })).toHaveFocus());
  });

  test("another app starts over: its certificate is put on it before anybody signs in through it", async () => {
    const { api, s } = server(readyApp({ uses: { teamsAccounts: 1, mailboxes: 0, signIns: 1 } }), [teamsAccount()]);
    const told = { code: "app_changed", message: "The installation's Microsoft app is another one now: sign in again through it." };
    api.on("PUT", APP, () => {
      s.teams = [teamsAccount({ state: "reauth_required", trouble: told })];
      return (s.app = appWithCertificate({ clientId: OTHER, version: 3, uses: { teamsAccounts: 1, mailboxes: 0, signIns: 1 } }));
    });
    open();
    const teams = await card();
    await userEvent.click(await within(teams).findByRole("button", { name: "Manage the Microsoft app" }));
    await userEvent.click(within(teams).getByRole("button", { name: "Change the IDs" }));
    await userEvent.clear(within(teams).getByRole("textbox", { name: "Application (client) ID" }));
    await userEvent.type(within(teams).getByRole("textbox", { name: "Application (client) ID" }), OTHER);
    await userEvent.click(within(teams).getByRole("button", { name: "Save" }));
    await userEvent.click(within(await screen.findByRole("alertdialog", { name: "Use another app?" })).getByRole("button", { name: "Use the other app" }));
    expect(await within(teams).findByText("Step 2 of 3")).toBeInTheDocument();
    await waitFor(() => expect(within(teams).getByRole("heading", { name: "Certificate" })).toHaveFocus());
    // The account is still there, says what it waits for, and offers no sign-in that could not work yet.
    await waitFor(() => expect(within(row("ann@contoso.example")).getByText(told.message)).toBeInTheDocument());
    expect(within(teams).queryByRole("button", { name: "Sign in again" })).toBeNull();
    expect(within(teams).queryByRole("button", { name: "Add account at Microsoft" })).toBeNull();
  });
});
