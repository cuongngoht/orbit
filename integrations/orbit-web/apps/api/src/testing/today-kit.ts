// ORBIT TODAY FOR TESTS: an Orbit Web whose GitHub, Azure DevOps and Microsoft are the fakes beside it, on a clock a test
// moves, with the connections and the sources of each person made as a page makes them. What Today kept is read from its tables where
// no route shows it.
//
// Nothing is read by itself unless a test turns discovery on: what was read, and when, is what the test asked for.
import assert from "node:assert/strict";
import {
  LOGIN_ACTIVE,
  type ChosenTodaySources,
  type MicrosoftAppView,
  type PolicyOverview,
  type RevisionView,
  type StartedMicrosoftSignIn,
  type TodayCliProvider,
  type TodayConnectionsView,
  type TodayConnectionView,
  type TodayItemDetail,
  type TodayPlanChanged,
  type TodayPreferences,
  type TodayPreferencesView,
  type TodayScopeRef,
  type TodaySignInView,
  type TodaySourceView,
  type TodaySyncAccepted,
  type TodaySyncRunView,
} from "@orbit-web/contracts";
import type { ActionKind, Constitution } from "@orbit-web/governance-core";
import { CLOCK } from "../core/clock.js";
import { PUBLIC_HTTPS } from "../core/tokens.js";
import { JobQueue } from "../contexts/shared/infrastructure/jobs.js";
import { DayPlanner } from "../contexts/executive/application/day-planner.js";
import { DeliveryChecks } from "../contexts/factory/application/delivery-checks.service.js";
import { PullRequestWorker } from "../contexts/factory/application/pull-request-worker.js";
import { PullReviewKeeper } from "../contexts/pull-reviews/application/review-keeper.js";
import { ConversationListener } from "../contexts/teams/application/conversation-listener.js";
import { OutboundSender } from "../contexts/teams/application/outbound-sender.js";
import { TodayDayKeeper } from "../contexts/today/application/day-keeper.js";
import type { Row } from "../infra/db/db.js";
import { NodeProcessPort } from "../infra/process/node-process.js";
import { FakeAzureDevOps, type AzureOrganization, type AzurePerson, type AzureRepo, type AzureTeamProject } from "./fake-azure-devops.js";
import { FakeGitHub, type GitHubPerson, type GitHubRepo } from "./fake-github.js";
import type { EntraApp, MicrosoftDirectory, MicrosoftPerson } from "./fake-microsoft.js";
import { FakeProcessPort } from "./fake-process.js";
import { FakeTeams, type TeamsChannelOf } from "./fake-teams.js";
import { eventually, signedIn, startHarness, type Browser, type Harness, type HarnessOptions, type Reply } from "./harness.js";

export const ifMatch = (v: number): Record<string, string> => ({ "if-match": `"${v}"` });
// The address Microsoft sends a browser back to: this installation's own. At the first one Microsoft cannot call it (it
// calls https addresses only); at the second it can.
export const PUBLIC_ORIGIN = "http://localhost:8799";
export const PUBLIC_HTTPS_ORIGIN = "https://orbit.example.com";
export const codeOf = (r: Reply): string => (r.body as { error: { code: string } }).error.code;
// Further than Orbit Today looks back for anything (90 days).
const FAR_AHEAD = 100 * 86_400_000;

// The answer's body, of a request that must have been taken.
export function ok<T>(r: Reply, status = 200): T {
  assert.equal(r.status, status, JSON.stringify(r.body));
  return r.body as T;
}

export class TodayKit {
  readonly github = new FakeGitHub();
  readonly azure = new FakeAzureDevOps();
  readonly microsoft = new FakeTeams();
  readonly fake: FakeProcessPort;
  // How far ahead of this machine's the clock is that Orbit Web and both providers go by.
  private ahead = 0;
  readonly now = (): Date => new Date(Date.now() + this.ahead);
  h!: Harness;

  constructor(readonly origin: typeof PUBLIC_ORIGIN | typeof PUBLIC_HTTPS_ORIGIN = PUBLIC_ORIGIN) {
    this.microsoft.reach = () => (origin === PUBLIC_HTTPS_ORIGIN ? this.h.url : null);
    this.fake = signedIn(new FakeProcessPort(new NodeProcessPort()));
    this.github.install(this.fake).now = this.now;
    this.azure.install(this.fake).now = this.now;
    this.microsoft.now = this.now;
  }

  later(minutes: number): void {
    this.ahead += minutes * 60_000;
  }

  // Moves the clock to this instant. A test's days lie years ahead: what goes by the machine's own clock -- a mission, a
  // decision, an approval -- is then long past on them, whatever day the tests are run on.
  goTo(at: string): void {
    const ahead = Date.parse(at) - Date.now();
    assert.ok(ahead > FAR_AHEAD, `${at} is too near to today: what a test finds there would depend on the day it is run`);
    this.ahead = ahead;
  }

  // What Orbit Today does by the clock at this minute, done to its end -- by these servers at once (none: the one this kit
  // started) -- then what whoever listens to Teams conversations does, or looks for a message there, or carries out the
  // Factory's pull requests, and whoever prepares reviews (which may ask for something to be read first), and then what the
  // CEO's plans of the day do: a run any of them asks for goes on by itself. Twice: a round that was under way had looked at
  // the clock before it was moved.
  async minute(...servers: Harness[]): Promise<void> {
    const apps = (servers.length === 0 ? [this.h] : servers).map((h) => h.app);
    for (let i = 0; i < 2; i += 1) await Promise.all(apps.map((a) => a.get(TodayDayKeeper).tick()));
    const drained = (): Promise<unknown> => Promise.all(apps.map((a) => a.get(JobQueue).drained(30_000)));
    await drained();
    for (let i = 0; i < 2; i += 1) await Promise.all(apps.flatMap((a) => [a.get(ConversationListener).tick(), a.get(OutboundSender).tick(), a.get(PullRequestWorker).tick(), a.get(DeliveryChecks).tick()]));
    await drained();
    for (let i = 0; i < 2; i += 1) {
      await Promise.all(apps.map((a) => a.get(PullReviewKeeper).tick()));
      await drained();
    }
    for (let i = 0; i < 2; i += 1) await Promise.all(apps.map((a) => a.get(DayPlanner).tick()));
  }

  // Starts it, or -- of the directory and the database one kept -- starts it again.
  async start(o: HarnessOptions = {}): Promise<Harness> {
    this.h = await this.another(o);
    return this.h;
  }

  // Another server of the same installation, beside this one.
  another(o: HarnessOptions = {}): Promise<Harness> {
    const at = { ORBIT_WEB_PUBLIC_ORIGIN: this.origin, ORBIT_WEB_ALLOWED_HOSTS: new URL(this.origin).hostname };
    return startHarness({ fake: this.fake, account: { connect: false }, ...o, env: { ...at, ...o.env }, overrides: [[CLOCK, { now: this.now }], [PUBLIC_HTTPS, this.microsoft.http], ...(o.overrides ?? [])] });
  }

  async restart(o: HarnessOptions = {}): Promise<Harness> {
    const { dataDir, database } = this.h;
    await this.h.close(true);
    return this.start({ dataDir, database, ...o });
  }

  // ---- as a page does it ---------------------------------------------------------------------------------------------

  async prefer(b: Browser, change: Partial<TodayPreferences>): Promise<TodayPreferencesView> {
    const { saved: _saved, nextBriefing: _next, updatedAt: _at, version, ...now } = ok<TodayPreferencesView>(await b.get("/api/today/preferences"));
    return ok(await b.send("PUT", "/api/today/preferences", { ...now, ...change }, ifMatch(version)));
  }

  async connection(b: Browser, provider: TodayCliProvider): Promise<TodayConnectionView | null> {
    return ok<TodayConnectionsView>(await b.get("/api/today/connections")).providers.find((p) => p.provider === provider)?.connection ?? null;
  }

  // Signs `person` in at the provider for the browser's account.
  async connect(b: Browser, person: GitHubPerson | AzurePerson, body: unknown = {}): Promise<TodayConnectionView> {
    const provider: TodayCliProvider = "upn" in person ? "azure_devops" : "github";
    const path = `/api/today/connections/${provider}/sign-in`;
    const flow = async (): Promise<TodaySignInView> => ok(await b.get(path));
    ok(await b.send("POST", path, body), 201);
    const code = (await eventually(flow, (v) => v.flow.code !== null)).flow.code as string;
    if ("upn" in person) this.azure.approve(code, person);
    else this.github.approve(code, person);
    const done = await eventually(flow, (v) => !LOGIN_ACTIVE.includes(v.flow.state));
    assert.equal(done.flow.state, "connected", done.flow.message ?? "");
    return (await this.connection(b, provider)) as TodayConnectionView;
  }

  // ---- Microsoft -------------------------------------------------------------------------------------------------------

  app = async (b: Browser): Promise<MicrosoftAppView> => ok(await b.get("/api/microsoft/app"));

  // The app a person registered in `directory`, set up here: its ids saved, its certificate put on it, and checked.
  async setUp(b: Browser, directory: MicrosoftDirectory, o: { severalOrganizations?: boolean } = {}): Promise<EntraApp> {
    const app = this.microsoft.register(directory, `${this.origin}/oauth/microsoft/callback.html`, o);
    const audience = app.severalOrganizations ? "organizations" : "tenant";
    ok(await b.send("PUT", "/api/microsoft/app", { clientId: app.clientId, tenantId: directory.id, audience }, ifMatch((await this.app(b)).version)));
    await this.certify(b, app);
    return app;
  }

  // Puts the certificate that waits on the app, and has it checked.
  async certify(b: Browser, app: EntraApp): Promise<MicrosoftAppView> {
    const waiting = (await this.app(b)).certificates.find((c) => c.state === "waiting");
    assert.ok(waiting !== undefined, "no certificate waits");
    this.microsoft.upload(app, await this.file(b, waiting.id));
    const view = ok<MicrosoftAppView>(await b.send("POST", "/api/microsoft/app/check"));
    assert.equal(view.state, "ready", JSON.stringify(view.certificates));
    return view;
  }

  // A certificate as a browser downloads it.
  async file(b: Browser, id: string): Promise<Buffer> {
    const r = await fetch(`${this.h.url}/api/microsoft/app/certificates/${id}/file`, { headers: { cookie: b.cookie } });
    assert.equal(r.status, 200);
    return Buffer.from(await r.arrayBuffer());
  }

  startTeams = async (b: Browser, body: unknown = {}): Promise<StartedMicrosoftSignIn> => ok(await b.send("POST", "/api/today/microsoft/sign-in", body), 201);
  finishTeams = (b: Browser, returned: unknown): Promise<Reply> => b.send("POST", "/api/today/microsoft/sign-in/finish", returned);

  // Adds one of the person's Teams accounts (or signs in to that one again, and with `channels` for its channels too, with
  // `sending` to let it send).
  async teams(b: Browser, person: MicrosoftPerson, connectionId: string | null = null, channels = false, sending = false): Promise<TodayConnectionView> {
    const { authorizationUrl } = await this.startTeams(b, { connectionId, channels, sending });
    return ok(await this.finishTeams(b, this.microsoft.signIn(authorizationUrl, person)));
  }

  // ---- what is watched ---------------------------------------------------------------------------------------------------

  // Watches these with a connection. Returns them as they are kept.
  async watch(b: Browser, c: TodayConnectionView, ...scopes: TodayScopeRef[]): Promise<TodaySourceView[]> {
    const chosen = ok<ChosenTodaySources>(await b.send("POST", "/api/today/sources", { connectionId: c.id, scopes }));
    assert.deepEqual(chosen.refused, []);
    return scopes.map((s) => chosen.sources.find((x) => x.name === s.name && x.kind === s.kind) as TodaySourceView);
  }

  async source(b: Browser, id: string): Promise<TodaySourceView> {
    return ok<TodaySourceView[]>(await b.get("/api/today/sources")).find((s) => s.id === id) as TodaySourceView;
  }

  async move(b: Browser, s: TodaySourceView, what: "pause" | "resume" | "confirm" | "remove" | "retry"): Promise<Reply> {
    return b.send("POST", `/api/today/sources/${s.id}/${what}`, undefined, ifMatch((await this.source(b, s.id)).version));
  }

  // Plans something with one thing on the browser's list, against the plan it has now.
  async plan(b: Browser, key: string, change: Record<string, unknown>): Promise<TodayPlanChanged> {
    const { item } = ok<TodayItemDetail>(await b.get(`/api/today/items/${key}`));
    return ok(await b.send("PATCH", `/api/today/items/${key}/plan`, change, ifMatch(item.plan.version)));
  }

  // Asks for these sources of one connection to be read now. Returns the run, which may be under way.
  async ask(b: Browser, ...sources: TodaySourceView[]): Promise<TodaySyncRunView> {
    const accepted = ok<TodaySyncAccepted>(await b.send("POST", "/api/today/sync", { sourceIds: sources.map((s) => s.id) }), 202);
    assert.deepEqual([accepted.runs.length, accepted.refused], [1, []]);
    return accepted.runs[0] as TodaySyncRunView;
  }

  // Reads them now, and waits until that is over.
  async read(b: Browser, ...sources: TodaySourceView[]): Promise<TodaySyncRunView> {
    return this.over(b, (await this.ask(b, ...sources)).id);
  }

  run = async (b: Browser, id: string): Promise<TodaySyncRunView> => ok(await b.get(`/api/today/sync-runs/${id}`));
  over = (b: Browser, id: string): Promise<TodaySyncRunView> => eventually(() => this.run(b, id), (r) => r.finishedAt !== null, 20_000);

  // Publishes the account's policy with this effect for an action. Returns what puts it back.
  policy = (b: Browser, action: ActionKind, effect: "allow" | "deny" | "require_approval"): Promise<() => Promise<void>> =>
    this.publishes(b, (c) => ({ ...c, rules: [...c.rules.filter((r) => r.action !== action), { id: `test-${action.replace(/[^a-z0-9]+/g, "-")}`, action, effect }] }));
  // Publishes it changed in any way.
  async publishes(b: Browser, change: (c: Constitution) => Constitution): Promise<() => Promise<void>> {
    const effective = async (): Promise<RevisionView> => ok<PolicyOverview>(await b.get("/api/governance/policy")).effective as RevisionView;
    const publish = async (document: Constitution): Promise<void> => {
      const base = (await effective()).id;
      const { id } = ok<RevisionView>(await b.send("POST", "/api/governance/revisions", { document }), 201);
      ok(await b.send("POST", `/api/governance/revisions/${id}/validate`));
      const made = ok<RevisionView>(await b.get(`/api/governance/revisions/${id}`));
      ok(await b.send("POST", `/api/governance/revisions/${id}/publish`, { digest: made.digest, base, acknowledgedRisk: made.impact?.risk ?? "high" }));
    };
    const before = (await effective()).document as Constitution;
    await publish(change(before));
    return () => publish(before);
  }

  repo = (r: GitHubRepo): TodayScopeRef => ({ kind: "github_repository", organization: r.owner, project: null, name: r.name, scopeKey: `github:repo:${r.id}` });
  project = (o: AzureOrganization, p: AzureTeamProject): TodayScopeRef => ({ kind: "azure_project", organization: o.name, project: null, name: p.name, scopeKey: `azure:project:${o.id}:${p.id}` });
  teamsChannel = (c: TeamsChannelOf): TodayScopeRef => ({ kind: "teams_channel", organization: c.team.name, project: null, name: c.name, scopeKey: `teams:channel:${c.team.directory.id}:${c.team.id}:${c.id}` });
  azureRepo = (o: AzureOrganization, p: AzureTeamProject, name: string): TodayScopeRef => ({ kind: "azure_repository", organization: o.name, project: p.name, name, scopeKey: `azure:repo:${o.id}:${(p.repositories.find((r) => r.name === name) as AzureRepo).id}` });

  // ---- as it is kept ---------------------------------------------------------------------------------------------------

  // What was found for the browser's account in these sources (none: anywhere), each with its last round.
  async items(b: Browser, ...sources: TodaySourceView[]): Promise<Row[]> {
    const where = sources.length === 0 ? "" : "AND EXISTS (SELECT 1 FROM today.item_matches m WHERE m.account_id = i.account_id AND m.item_id = i.id AND m.source_id = ANY($2::uuid[]))";
    return this.h.sql(
      `SELECT i.*, r.reason, r.started_at, r.started_basis, r.requested_by, r.ended_at, r.ended_reason FROM today.items i JOIN today.rounds r ON r.account_id = i.account_id AND r.item_id = i.id AND r.number = i.round
        WHERE i.account_id = $1 ${where} ORDER BY i.object_key`,
      [b.accountId, ...(sources.length === 0 ? [] : [sources.map((s) => s.id)])],
    );
  }

  // One of them, by what the provider calls it (#12, !34).
  async item(b: Browser, s: TodaySourceView, label: string): Promise<Row> {
    const found = (await this.items(b, s)).filter((i) => i.label === label);
    assert.equal(found.length, 1, `${label} is kept once`);
    return found[0] as Row;
  }

  // What happened to one, in order: what is told of it.
  async told(item: Row): Promise<string[]> {
    return (await this.h.sql("SELECT type FROM today.item_events WHERE item_id = $1 ORDER BY seq", [String(item.id)])).map((e) => String(e.type));
  }

  // What nobody may have done because something was found: no mission, no run of an employee or of a model, and no
  // request that changes anything at a provider.
  async assertOnlyRead(): Promise<void> {
    for (const table of ["workforce.missions", "workforce.runs", "workforce.conversation_runs", "executive.turns"]) assert.equal(Number((await this.h.sql(`SELECT count(*) AS n FROM ${table}`))[0]?.n), 0, table);
    assert.deepEqual([...this.github.writes(), ...this.azure.writes()].map((x) => `${x.method} ${x.url.pathname}`), []);
  }
}
