// SETTINGS › CONNECTIONS (0.9.0): each provider says as whom the person is connected and whether that works; the one-time
// code of a sign-in is shown where it was started and nowhere else, and the page follows it to its end; another account,
// and a disconnect, say what they end and are asked once more; what is watched is changed against the version shown, read
// when the person asks, and tried again where a reading failed; and several repositories or projects are chosen at once,
// each looked into first if the person wants, and each the server refuses said with why.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TodayConnectionsView, TodayScopePage, TodaySourceView, TodaySyncRunPage, TodaySyncRunView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { rememberSession } from "../../services/account";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { renderLive } from "../../testing/render";
import { azureConnection, CONN_AZURE, CONN_GITHUB, connectionsOf, loginFlow, previewItem, readingOf, scopePage, scopePreview, scopeView, signInView, SOURCE_APP, SOURCE_DOCS, syncRun, syncRuns, todayConnection, todayPreferences, todaySource } from "../../testing/todayFixtures";
import { when } from "../office/parts";
import { ConnectionsSection } from "./ConnectionsSection";
import { calendarDay } from "./words";

const SIGN_IN = "/api/today/connections/github/sign-in";

const page = (connections: () => TodayConnectionsView, sources: () => TodaySourceView[] = () => [], runs: () => TodaySyncRunPage = () => syncRuns()) =>
  fakeApi().on("GET", "/api/today/connections", connections).on("GET", "/api/today/sources", sources).on("GET", "/api/today/preferences", () => todayPreferences()).on("GET", "/api/today/sync-runs", runs);
const card = (name = "GitHub") => screen.findByRole("region", { name });
const sent = (api: ReturnType<typeof fakeApi>) => api.calls.filter((c) => c.method !== "GET").map((c) => ({ method: c.method, path: c.path, body: c.body, ifMatch: c.headers["if-match"] }));

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

describe("Settings › Connections", () => {
  test("a sign-in: the code where it was started, followed to its end, and then who the person is", async () => {
    let done = false;
    const api = page(() => (done ? connectionsOf({ connection: todayConnection() }) : connectionsOf()))
      .on("POST", SIGN_IN, () => signInView({ flow: loginFlow({ state: "starting", url: null, code: null }) }))
      .on("GET", SIGN_IN, () => (done ? signInView({ flow: loginFlow({ state: "connected", url: null, code: null, message: "Connected to GitHub as Ann Nguyen (ann-codes).", updatedAt: "2026-11-20T09:03:00.000Z" }) }) : signInView({ flow: loginFlow({ updatedAt: "2026-11-20T09:02:00.000Z" }) })));
    renderLive(<ConnectionsSection />);
    const github = await card();
    expect(within(github).getByText("Not connected")).toBeInTheDocument();
    expect(screen.getByText(/separate from the sign-in under Connectors/)).toBeInTheDocument();
    await userEvent.click(within(github).getByRole("button", { name: "Connect GitHub" }));
    expect(sent(api)).toEqual([{ method: "POST", path: SIGN_IN, body: { tenant: null, replace: false }, ifMatch: undefined }]);
    const panel = await within(github).findByRole("region", { name: "Signing in at GitHub" });
    expect(panel).toHaveFocus();
    expect(await within(panel).findByLabelText("One-time code", undefined, { timeout: 4_000 })).toHaveTextContent("ABCD-1234");
    expect(within(panel).getByRole("link", { name: "https://github.com/login/device" })).toHaveAttribute("href", "https://github.com/login/device");
    done = true;
    expect(await within(github).findByText("Connected to GitHub as Ann Nguyen (ann-codes).", undefined, { timeout: 4_000 })).toBeInTheDocument();
    expect(await within(github).findByText("Ann Nguyen (ann-codes)")).toBeInTheDocument();
    expect(within(github).queryByLabelText("One-time code")).toBeNull();
    expect(within(github).getByText(/may change things at GitHub. Orbit only reads with it/)).toBeInTheDocument();
  });

  test("another browser's sign-in shows who started it and no code, and can be cancelled", async () => {
    const api = page(() => connectionsOf({ signIn: signInView({ mine: false, startedBy: "Ann Nguyen", flow: loginFlow({ url: null, code: null }) }) }))
      .on("GET", SIGN_IN, () => signInView({ mine: false, flow: loginFlow({ url: null, code: null }) }))
      .on("POST", `${SIGN_IN}/cancel`, () => signInView({ mine: false, flow: loginFlow({ state: "cancelled", url: null, code: null, updatedAt: "2026-11-20T09:05:00.000Z" }) }));
    renderLive(<ConnectionsSection />);
    const github = await card();
    expect(await within(github).findByText("Ann Nguyen is signing in at GitHub from another browser. The code is shown only there.")).toBeInTheDocument();
    expect(within(github).queryByRole("button", { name: "Connect GitHub" })).toBeNull();
    await userEvent.click(within(github).getByRole("button", { name: "Cancel that sign-in" }));
    expect(sent(api).map((c) => c.path)).toEqual([`${SIGN_IN}/cancel`]);
    expect(await within(github).findByRole("button", { name: "Connect GitHub" })).toBeInTheDocument();
  });

  test("a sign-in the server no longer knows is over: the page offers to begin again", async () => {
    let known = true;
    page(() => connectionsOf(known ? { signIn: signInView() } : {})).on("GET", SIGN_IN, () => {
      known = false;
      return withStatus(404, { error: { code: "not_found", message: "A sign-in under way was not found" } });
    });
    renderLive(<ConnectionsSection />);
    const github = await card();
    expect(within(github).getByLabelText("One-time code")).toBeInTheDocument();
    expect(await within(github).findByRole("button", { name: "Connect GitHub" }, { timeout: 4_000 })).toBeInTheDocument();
  });

  test("a sign-in that ended is said, with the way back: again at the same tenant, as the same person", async () => {
    const trouble = { code: "sign_in_ended", message: "Azure DevOps no longer accepts this sign-in: sign in again." };
    const api = page(() => connectionsOf({}, { connection: azureConnection({ state: "reauth_required", trouble }) })).on("POST", "/api/today/connections/azure_devops/sign-in", () => signInView({ provider: "azure_devops", flow: loginFlow({ state: "starting", url: null, code: null }) }));
    renderLive(<ConnectionsSection />);
    const azure = await card("Azure DevOps");
    expect(within(azure).getByText(trouble.message)).toBeInTheDocument();
    expect(within(azure).queryByRole("button", { name: "Check now" })).toBeNull();
    expect(within(azure).queryByRole("button", { name: "Choose projects and repositories" })).toBeNull();
    await userEvent.click(within(azure).getByRole("button", { name: "Sign in again" }));
    expect(sent(api)[0]?.body).toEqual({ tenant: "fabrikam-tenant", replace: false });
  });

  test("another account ends the one connected: it is said, asked once more, and only then begun", async () => {
    const api = page(() => connectionsOf({ connection: todayConnection() })).on("POST", SIGN_IN, () => signInView({ replace: true }));
    renderLive(<ConnectionsSection />);
    const github = await card();
    await userEvent.click(within(github).getByRole("button", { name: "Use another account…" }));
    const ask = await screen.findByRole("alertdialog", { name: "Use another GitHub account?" });
    expect(ask.textContent).toContain("You are connected as ann-codes. Signing in as somebody else ends that connection");
    await userEvent.click(within(ask).getByRole("button", { name: "Keep it" }));
    expect(sent(api)).toEqual([]);
    await userEvent.click(await within(github).findByRole("button", { name: "Use another account…" }));
    await userEvent.click(within(await screen.findByRole("alertdialog", { name: "Use another GitHub account?" })).getByRole("button", { name: "Sign in with another account" }));
    await waitFor(() => expect(sent(api)).toEqual([{ method: "POST", path: SIGN_IN, body: { tenant: null, replace: true }, ifMatch: undefined }]));
    expect(await within(github).findByLabelText("One-time code")).toBeInTheDocument();
    // Until it is finished, the connection is the one it was.
    expect(within(github).getByText("Ann Nguyen (ann-codes)")).toBeInTheDocument();
  });

  test("a disconnect says what it ends, is made against the version read, and stays as history", async () => {
    let version = 3;
    let ended = false;
    const gone = todayConnection({ state: "ended", endedAt: "2026-11-21T08:00:00.000Z", endedReason: "disconnected" });
    const api = page(() => (ended ? connectionsOf({}, {}, [gone]) : connectionsOf({ connection: todayConnection({ version }) }))).on("POST", `/api/today/connections/${CONN_GITHUB}/disconnect`, () => {
      if (version === 3) {
        version = 4;
        return withStatus(412, { error: { code: "stale_version", message: "This connection changed since you read it." } });
      }
      ended = true;
      return gone;
    });
    renderLive(<ConnectionsSection />);
    const github = await card();
    await userEvent.click(within(github).getByRole("button", { name: "Disconnect" }));
    const ask = await screen.findByRole("alertdialog", { name: "Disconnect ann-codes from GitHub?" });
    expect(ask.textContent).toContain("what was found there leaves Today");
    await userEvent.click(within(ask).getByRole("button", { name: "Disconnect" }));
    expect(await within(ask).findByText(/This changed since the page read it: nothing was done/)).toBeInTheDocument();
    await waitFor(() => expect(api.calls.filter((c) => c.method === "GET" && c.path === "/api/today/connections").length).toBeGreaterThan(1));
    await userEvent.click(within(ask).getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(sent(api).map((c) => c.ifMatch)).toEqual(['"3"', '"4"']));
    expect(await within(await card()).findByRole("button", { name: "Connect GitHub" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Earlier connections" }).textContent).toContain("GitHub as ann-codes: disconnected");
  });

  test("what is watched: read or not, why not, and each change against the version shown", async () => {
    const lost = todaySource({ id: SOURCE_DOCS, name: "docs", state: "access_lost", trouble: { code: "not_found", message: "GitHub shows this account nothing there." }, version: 2 });
    let app = todaySource();
    const api = page(
      () => connectionsOf({ connection: todayConnection() }),
      () => [app, lost],
    )
      .on("POST", `/api/today/sources/${SOURCE_APP}/pause`, () => (app = todaySource({ state: "paused", version: 6 })))
      .on("PATCH", `/api/today/sources/${SOURCE_APP}`, () => (app = todaySource({ syncMinutes: 60, version: 6 })));
    renderLive(<ConnectionsSection />);
    const list = await screen.findByRole("list", { name: "Watched as ann-codes" });
    const [first, second] = within(list).getAllByRole("listitem") as [HTMLElement, HTMLElement];
    expect(within(first).getByRole("link", { name: "acme/app" })).toHaveAttribute("href", "https://github.com/acme/app");
    expect(first.textContent).toContain("Issues and pull requests · last read");
    expect(within(second).getByText("No access")).toBeInTheDocument();
    expect(within(second).getByText("GitHub shows this account nothing there.")).toBeInTheDocument();
    expect(within(second).queryByRole("button", { name: /Pause/ })).toBeNull();
    const pace = within(first).getByRole("combobox", { name: "How often acme/app is read" });
    expect(await within(pace).findByRole("option", { name: "Default: every 30 minutes" })).toBeInTheDocument();
    await userEvent.selectOptions(pace, "every hour");
    await waitFor(() => expect(sent(api)).toEqual([{ method: "PATCH", path: `/api/today/sources/${SOURCE_APP}`, body: { syncMinutes: 60 }, ifMatch: '"5"' }]));
    await waitFor(() => expect(within(first).getByRole("combobox")).toHaveValue("60"));
    await userEvent.click(within(first).getByRole("button", { name: "Pause acme/app" }));
    expect(await within(first).findByRole("button", { name: "Resume acme/app" })).toBeInTheDocument();
    expect(sent(api)[1]?.ifMatch).toBe('"6"');
  });

  test("read now: every source of the connection, followed to its end, and then what it found", async () => {
    let run: TodaySyncRunView | null = null;
    const sources = [todaySource(), todaySource({ id: SOURCE_DOCS, name: "docs", scopeKey: "github:repo:43" })];
    const api = page(
      () => connectionsOf({ connection: todayConnection() }),
      () => sources,
      () => (run === null ? syncRuns() : syncRuns(run)),
    ).on("POST", "/api/today/sync", () => {
      run = syncRun({ state: "running", finishedAt: null, sources: [readingOf({ state: "running", finishedAt: null }), readingOf({ sourceId: SOURCE_DOCS, title: "acme/docs", state: "queued", startedAt: null, finishedAt: null })] });
      return { runs: [run], refused: [] };
    });
    renderLive(<ConnectionsSection />);
    const github = await card();
    await userEvent.click(await within(github).findByRole("button", { name: "Read now" }));
    expect(sent(api)).toEqual([{ method: "POST", path: "/api/today/sync", body: { connectionId: CONN_GITHUB }, ifMatch: undefined }]);
    expect(await within(github).findByText("Reading… 0 done so far.")).toBeInTheDocument();
    expect(within(github).getByRole("button", { name: "Read now" })).toHaveAttribute("aria-disabled", "true");
    const [app, docs] = within(within(github).getByRole("list", { name: "Watched as ann-codes" })).getAllByRole("listitem") as [HTMLElement, HTMLElement];
    expect(app.textContent).toContain("being read now");
    expect(docs.textContent).toContain("about to be read");
    // The page asks again by itself: nothing says that one source of a reading is done.
    run = syncRun({ sources: [readingOf({ changed: 2 }), readingOf({ sourceId: SOURCE_DOCS, title: "acme/docs", state: "failed", trouble: { code: "provider_unavailable", message: "GitHub gave no answer." } })] });
    expect(await within(github).findByText(`Read ${when(run.finishedAt)}: one of 2 could not be read, as said beside it. 2 items are new or changed.`, undefined, { timeout: 4_000 })).toBeInTheDocument();
    expect(app.textContent).toContain("last read");
    expect(within(github).getByRole("button", { name: "Read now" })).toBeEnabled();
  });

  test("read now, refused: why is said, and nothing is offered where nothing is read", async () => {
    const wait = "GitHub asks to wait before the next request: ask again in a few minutes.";
    const api = page(
      () => connectionsOf({ connection: todayConnection() }, { connection: azureConnection() }),
      () => [todaySource(), todaySource({ connectionId: CONN_AZURE, provider: "azure_devops", kind: "azure_project", state: "paused", organization: "fabrikam", name: "Payments" })],
    ).on("POST", "/api/today/sync", () => withStatus(429, { error: { code: "provider_throttled", message: wait } }));
    renderLive(<ConnectionsSection />);
    const github = await card();
    await userEvent.click(await within(github).findByRole("button", { name: "Read now" }));
    expect(await within(github).findByText(wait)).toBeInTheDocument();
    expect(sent(api)).toHaveLength(1);
    expect(within(await card("Azure DevOps")).queryByRole("button", { name: "Read now" })).toBeNull();
  });

  test("a source whose reading failed: when Orbit tries again, and trying now; one whose access was lost too", async () => {
    const at = "2026-11-20T10:00:00.000Z";
    const failing = todaySource({ failures: 2, nextSyncAt: at, trouble: { code: "provider_unavailable", message: "GitHub gave no answer." } });
    const lost = todaySource({ id: SOURCE_DOCS, name: "docs", state: "access_lost", trouble: { code: "not_found", message: "GitHub shows this account nothing there." }, version: 2 });
    let sources = [failing, lost];
    const api = page(
      () => connectionsOf({ connection: todayConnection() }),
      () => sources,
    ).on("POST", /\/api\/today\/sources\/.*\/retry/, (_, url) => {
      sources = url.pathname.includes(SOURCE_APP) ? [todaySource({ version: 6 }), lost] : sources;
      return url.pathname.includes(SOURCE_APP) ? { source: sources[0], run: syncRun() } : withStatus(403, { error: { code: "provider_forbidden", message: "GitHub still shows this account nothing there." } });
    });
    renderLive(<ConnectionsSection />);
    const github = await card();
    expect(await within(github).findByText(`GitHub gave no answer. Orbit tries again ${when(at)}.`)).toBeInTheDocument();
    await userEvent.click(within(github).getByRole("button", { name: "Try again: acme/app" }));
    await waitFor(() => expect(within(github).queryByRole("button", { name: "Try again: acme/app" })).toBeNull());
    expect(within(github).queryByText(/GitHub gave no answer/)).toBeNull();
    await userEvent.click(within(github).getByRole("button", { name: "Try again: acme/docs" }));
    expect(await within(github).findByText("GitHub still shows this account nothing there.")).toBeInTheDocument();
    expect(sent(api).map((c) => [c.path, c.ifMatch])).toEqual([[`/api/today/sources/${SOURCE_APP}/retry`, '"5"'], [`/api/today/sources/${SOURCE_DOCS}/retry`, '"2"']]);
  });

  test("a connection that no longer works offers no reading: only the sign-in brings it back", async () => {
    const trouble = { code: "sign_in_ended", message: "GitHub no longer accepts this sign-in: sign in again." };
    page(
      () => connectionsOf({ connection: todayConnection({ state: "reauth_required", trouble }) }),
      () => [todaySource({ failures: 1, trouble })],
      () => syncRuns(syncRun({ state: "failed", trouble })),
    );
    renderLive(<ConnectionsSection />);
    const github = await card();
    expect(await within(github).findByRole("button", { name: "Pause acme/app" })).toBeInTheDocument();
    expect(within(github).queryByRole("button", { name: /Read now|Try again/ })).toBeNull();
    expect(within(github).queryByText(/did not finish/)).toBeNull();
    expect(within(github).queryByText(/tries again/)).toBeNull();
  });

  test("a look before choosing: what is the person's there now, one at a time, and nothing is watched by it", async () => {
    const app = scopeView("app", { scopeKey: "github:repo:1" });
    const docs = scopeView("docs", { scopeKey: "github:repo:2" });
    const due = { day: "2026-11-27", at: null, from: "Milestone v2" };
    const api = page(() => connectionsOf({ connection: todayConnection() }))
      .on("GET", `/api/today/connections/${CONN_GITHUB}/scopes`, () => scopePage([app, docs]))
      .on("GET", `/api/today/connections/${CONN_GITHUB}/preview`, (_, url) =>
        url.searchParams.get("scopeKey") === "github:repo:2"
          ? scopePreview(docs, [])
          : scopePreview(app, [previewItem({ due }), previewItem({ kind: "pull_request", label: "#9", title: "Add the page", url: "https://github.com/acme/app/pull/9", reason: "review_requested", author: null })], true),
      );
    renderLive(<ConnectionsSection />);
    const github = await card();
    await userEvent.click(within(github).getByRole("button", { name: "Choose repositories" }));
    const picker = await within(github).findByRole("region", { name: "Choose what to watch" });
    const look = await within(picker).findByRole("button", { name: "Preview acme/app" });
    expect(look).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(look);
    const list = await within(picker).findByRole("list", { name: "Yours in acme/app now" });
    expect(look).toHaveAttribute("aria-expanded", "true");
    const [issue, pull] = within(list).getAllByRole("listitem") as [HTMLElement, HTMLElement];
    expect(within(issue).getByRole("link", { name: "#7 Fix the login" })).toHaveAttribute("href", "https://github.com/acme/app/issues/7");
    expect(issue.textContent).toContain(`assigned to you · open · by bob · due ${calendarDay(due.day)} (Milestone v2)`);
    expect(pull.textContent).toContain("asks for your review · open");
    expect(within(picker).getByText("There is more than is shown here.")).toBeInTheDocument();
    await userEvent.click(within(picker).getByRole("button", { name: "Preview acme/docs" }));
    expect(await within(picker).findByText("Nothing of yours is open there now.")).toBeInTheDocument();
    expect(within(picker).queryByRole("list", { name: "Yours in acme/app now" })).toBeNull();
    expect(api.calls.filter((c) => c.path.includes("/preview")).map((c) => c.path.split("?")[1])).toEqual(["app", "docs"].map((name, i) => `kind=github_repository&organization=acme&name=${name}&scopeKey=github%3Arepo%3A${i + 1}`));
    expect(sent(api)).toEqual([]);
    expect(within(picker).getByRole("button", { name: "Watch" })).toBeDisabled();
  });

  test("what another account had chosen waits: confirmed one by one, or all, and one refused stops nothing else", async () => {
    const waiting = [todaySource({ state: "unconfirmed" }), todaySource({ id: SOURCE_DOCS, name: "docs", state: "unconfirmed", version: 7 })];
    const api = page(
      () => connectionsOf({ connection: todayConnection({ login: "cara-codes", generation: 2 }) }),
      () => waiting,
    ).on("POST", /\/api\/today\/sources\/.*\/confirm/, () => todaySource());
    renderLive(<ConnectionsSection />);
    const github = await card();
    expect(await within(github).findByText(/These were chosen with another account. Nothing is read of them until you confirm each one for cara-codes/)).toBeInTheDocument();
    await userEvent.click(within(github).getByRole("button", { name: "Watch as this account: acme/docs" }));
    await waitFor(() => expect(sent(api)).toEqual([{ method: "POST", path: `/api/today/sources/${SOURCE_DOCS}/confirm`, body: undefined, ifMatch: '"7"' }]));
    await userEvent.click(within(github).getByRole("button", { name: "Confirm all 2" }));
    await waitFor(() => expect(sent(api).map((c) => c.path)).toEqual([SOURCE_DOCS, SOURCE_APP, SOURCE_DOCS].map((id) => `/api/today/sources/${id}/confirm`)));
  });

  test("choosing repositories: filtered, paged, several at once, and one refused is said with why", async () => {
    const names = ["app", "docs", "tools", "gateway", "payments", "mobile-app", "site-search", "data-warehouse", "identity-provider"];
    const scopes = names.map((n, i) => scopeView(n, { scopeKey: `github:repo:${i + 1}`, sourceId: n === "app" ? SOURCE_APP : null, archived: n === "tools" }));
    const more = scopeView("zebra", { scopeKey: "github:repo:99" });
    const api = page(() => connectionsOf({ connection: todayConnection() }), () => [todaySource()])
      .on("GET", `/api/today/connections/${CONN_GITHUB}/scopes`, (_, url) => (url.searchParams.get("cursor") === "2" ? scopePage([more]) : scopePage(scopes, { nextCursor: "2" })))
      .on("POST", "/api/today/sources", () => ({ sources: [todaySource({ id: SOURCE_DOCS, name: "docs" })], refused: [{ scope: { kind: "github_repository", organization: "acme", project: null, name: "zebra", scopeKey: "github:repo:99" }, code: "not_found", message: "GitHub shows this account nothing there." }] }));
    renderLive(<ConnectionsSection />);
    const github = await card();
    await userEvent.click(within(github).getByRole("button", { name: "Choose repositories" }));
    const picker = await within(github).findByRole("region", { name: "Choose what to watch" });
    expect(picker).toHaveFocus();
    expect(await within(picker).findByRole("checkbox", { name: "acme/app" })).toBeDisabled();
    expect(within(picker).getByRole("checkbox", { name: "acme/app" })).toBeChecked();
    expect(within(picker).getByText("archived")).toBeInTheDocument();
    await userEvent.type(within(picker).getByRole("searchbox", { name: "Filter by name" }), "zeb");
    expect(within(picker).getByText("No name matches so far: show more, or name it below.")).toBeInTheDocument();
    await userEvent.click(within(picker).getByRole("button", { name: "Show more" }));
    await userEvent.click(await within(picker).findByRole("checkbox", { name: "acme/zebra" }));
    await userEvent.clear(within(picker).getByRole("searchbox", { name: "Filter by name" }));
    await userEvent.click(within(picker).getByRole("checkbox", { name: "acme/docs" }));
    await userEvent.click(within(picker).getByRole("button", { name: "Watch 2" }));
    await waitFor(() => expect(sent(api)).toHaveLength(1));
    expect(sent(api)[0]?.body).toEqual({ connectionId: CONN_GITHUB, scopes: [99, 2].map((id) => ({ kind: "github_repository", organization: "acme", project: null, name: id === 99 ? "zebra" : "docs", scopeKey: `github:repo:${id}` })) });
    expect(await within(picker).findByText(/Not watched: acme\/zebra: GitHub shows this account nothing there\./)).toBeInTheDocument();
    // One the list does not hold is named by hand, and the server finds which it is.
    const name = within(picker).getByRole("textbox", { name: "Another repository" });
    await userEvent.type(name, "octo");
    expect(within(picker).getByRole("button", { name: "Watch it" })).toBeDisabled();
    await userEvent.type(name, "/hello{Enter}");
    await waitFor(() => expect(sent(api)[1]?.body).toEqual({ connectionId: CONN_GITHUB, scopes: [{ kind: "github_repository", organization: "octo", project: null, name: "hello", scopeKey: null }] }));
  });

  test("Azure DevOps: an organization, then its projects and repositories, together", async () => {
    const inside: Record<string, TodayScopePage> = {
      fabrikam: scopePage([scopeView("Payments", { kind: "azure_project", organization: "fabrikam", scopeKey: "azure:project:o:p" }), scopeView("ledger", { kind: "azure_repository", organization: "fabrikam", project: "Payments", scopeKey: "azure:repo:o:r" })], { connectionId: CONN_AZURE, organization: "fabrikam" }),
      contoso: scopePage([], { connectionId: CONN_AZURE, organization: "contoso" }),
    };
    const api = page(() => connectionsOf({}, { connection: azureConnection() }))
      .on("GET", `/api/today/connections/${CONN_AZURE}/scopes`, (_, url) => inside[url.searchParams.get("organization") ?? ""] ?? scopePage([], { connectionId: CONN_AZURE, organizations: [{ id: "contoso", name: "contoso" }, { id: "fabrikam", name: "fabrikam" }] }))
      .on("POST", "/api/today/sources", () => ({ sources: [], refused: [] }));
    renderLive(<ConnectionsSection />);
    const azure = await card("Azure DevOps");
    expect(within(azure).getByText("Nothing yet. Choose the repositories or projects your work is in.")).toBeInTheDocument();
    await userEvent.click(within(azure).getByRole("button", { name: "Choose projects and repositories" }));
    const picker = await within(azure).findByRole("region", { name: "Choose what to watch" });
    await userEvent.selectOptions(await within(picker).findByRole("combobox", { name: "Organization" }), "fabrikam");
    const projects = await within(picker).findByRole("group", { name: "Projects (Boards)" });
    await userEvent.click(within(projects).getByRole("checkbox", { name: "Payments" }));
    await userEvent.click(within(within(picker).getByRole("group", { name: "Repositories (Repos)" })).getByRole("checkbox", { name: "Payments/ledger" }));
    await userEvent.click(within(picker).getByRole("button", { name: "Watch 2" }));
    await waitFor(() => expect(sent(api)[0]?.body).toEqual({ connectionId: CONN_AZURE, scopes: [{ kind: "azure_project", organization: "fabrikam", project: null, name: "Payments", scopeKey: "azure:project:o:p" }, { kind: "azure_repository", organization: "fabrikam", project: "Payments", name: "ledger", scopeKey: "azure:repo:o:r" }] }));
    // All of them are watched: the picker is done.
    await waitFor(() => expect(within(azure).queryByRole("region", { name: "Choose what to watch" })).toBeNull());
    expect(within(azure).getByRole("button", { name: "Choose projects and repositories" })).toHaveFocus();
  });

  test("a page that cannot be read says why, and offers nothing", async () => {
    page(() => withStatus(403, { error: { code: "policy_denied", message: "The policy does not allow reading Orbit Today." } }) as unknown as TodayConnectionsView);
    renderLive(<ConnectionsSection />);
    expect(await screen.findByText("The policy does not allow reading Orbit Today.")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "GitHub" })).toBeNull();
  });
});
