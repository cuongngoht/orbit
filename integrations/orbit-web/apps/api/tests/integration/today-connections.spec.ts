// A PERSON'S OWN CONNECTIONS TO GITHUB AND AZURE DEVOPS (0.9.0, P02, F1), through HTTP, against real PostgreSQL and
// providers that answer as their CLIs print them (testing/fake-github.ts, fake-azure-devops.ts):
//   - each account signs in for itself, in a directory of its own; the installation's own sign-in is never borrowed, and
//     is never touched;
//   - who somebody is comes from the provider's stable ids: two people with one name stay two, a login that passed to
//     somebody else is somebody else, and another identity takes a connection's place only when a person says so --
//     inheriting nothing;
//   - what is watched is read at the provider first, with that connection, and gives no one any other right;
//   - a disconnect in the middle of a read, a sign-in that ended, one project lost, a provider that asks to wait: each is
//     said, and costs the rest nothing;
//   - no token, one-time code or sign-in directory is in a log, a record, a stream, a job, or another browser's answer.
// Discovery is off here, so that every request counted is one a person's action made; what is read by itself, and when, is
// today-sync.spec.ts's.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { Logger } from "@nestjs/common";
import { LOGIN_ACTIVE } from "@orbit-web/contracts";
import type { ChosenTodaySources, PolicyOverview, RevisionView, TodayConnectionsView, TodayConnectionView, TodayPreferencesView, TodayProvider, TodayProviderView, TodayScopePage, TodayScopeRef, TodaySignInView, TodaySourceView } from "@orbit-web/contracts";
import type { Constitution } from "@orbit-web/governance-core";
import { CLOCK } from "../../src/core/clock.js";
import { NodeProcessPort } from "../../src/infra/process/node-process.js";
import { FakeAzureDevOps, type AzureOrganization, type AzureTeamProject } from "../../src/testing/fake-azure-devops.js";
import { FakeGitHub, type GitHubPerson, type GitHubRepo } from "../../src/testing/fake-github.js";
import { FakeProcessPort, program } from "../../src/testing/fake-process.js";
import { filled, routesOf } from "../../src/testing/routes.js";
import { eventually, signedIn, startHarness, type Browser, type Harness, type OpenStream, type Reply } from "../../src/testing/harness.js";

const ifMatch = (v: number) => ({ "if-match": `"${v}"` });
const code = (r: Reply): string => (r.body as { error: { code: string } }).error.code;

function ok<T>(r: Reply): T {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body as T;
}

const clock = { ahead: 0, now: () => new Date(Date.now() + clock.ahead) };

describe("Personal Connections: a person's own sign-in at each provider", () => {
  const github = new FakeGitHub();
  const azure = new FakeAzureDevOps();
  const fake = signedIn(new FakeProcessPort(new NodeProcessPort()));
  github.install(fake);
  azure.install(fake);

  // Everything Orbit Web logged while the suite ran, and every frame its streams carried.
  const logged: string[] = [];
  const streams: OpenStream[] = [];
  // Every directory a sign-in was given.
  const directories = new Set<string>();

  let h: Harness;
  let ann: Browser;
  let bob: Browser;

  // Two people with one name, and a third.
  const annAtGitHub = github.person("ann-codes", { name: "An Nguyen" });
  const bobAtGitHub = github.person("bob-codes", { name: "An Nguyen" });
  const caraAtGitHub = github.person("cara-codes", { name: "Cara", scopes: ["public_repo", "read:org"] });
  const shared = github.repository("acme/shared", { readers: [annAtGitHub, bobAtGitHub, caraAtGitHub] });
  const app = github.repository("acme/app", { writers: [annAtGitHub] });
  const tools = github.repository("acme/tools", { readers: [annAtGitHub] });
  const secret = github.repository("bob-codes/secret", { writers: [bobAtGitHub] });

  const tenant = randomUUID();
  const elsewhere = randomUUID();
  const annAtAzure = azure.person("ann@fabrikam.example", "An Nguyen", { tenant });
  const bobAtAzure = azure.person("bob@fabrikam.example", "An Nguyen", { tenant });
  const fabrikam: AzureOrganization = azure.organization("fabrikam", { tenant, members: [annAtAzure, bobAtAzure] });
  const payments: AzureTeamProject = azure.project(fabrikam, "Payments", { repositories: ["ledger", "gateway"] });
  const hr: AzureTeamProject = azure.project(fabrikam, "HR portal", { readers: [annAtAzure], repositories: ["portal"] });
  const contoso: AzureOrganization = azure.organization("contoso", { tenant: elsewhere, members: [annAtAzure] });
  azure.project(contoso, "Partner");

  const connections = async (b: Browser): Promise<TodayConnectionsView> => ok(await b.get("/api/today/connections"));
  const at = async (b: Browser, provider: TodayProvider): Promise<TodayProviderView> => (await connections(b)).providers.find((p) => p.provider === provider) as TodayProviderView;
  const connection = async (b: Browser, provider: TodayProvider): Promise<TodayConnectionView> => (await at(b, provider)).connection as TodayConnectionView;
  const signIn = (b: Browser, provider: TodayProvider, body: unknown = {}) => b.send("POST", `/api/today/connections/${provider}/sign-in`, body);
  const flow = async (b: Browser, provider: TodayProvider): Promise<TodaySignInView> => ok(await b.get(`/api/today/connections/${provider}/sign-in`));
  const sources = async (b: Browser): Promise<TodaySourceView[]> => ok(await b.get("/api/today/sources"));
  const choose = (b: Browser, connectionId: string, scopes: TodayScopeRef[]) => b.send("POST", "/api/today/sources", { connectionId, scopes });
  const move = (b: Browser, s: TodaySourceView, what: string) => b.send("POST", `/api/today/sources/${s.id}/${what}`, undefined, ifMatch(s.version));
  const repo = (r: GitHubRepo, scopeKey: string | null = `github:repo:${r.id}`): TodayScopeRef => ({ kind: "github_repository", organization: r.owner, project: null, name: r.name, scopeKey });
  const project = (o: AzureOrganization, p: AzureTeamProject): TodayScopeRef => ({ kind: "azure_project", organization: o.name, project: null, name: p.name, scopeKey: `azure:project:${o.id}:${p.id}` });
  const named = (list: TodaySourceView[], name: string): TodaySourceView => list.find((s) => s.name === name) as TodaySourceView;
  const audited = async (b: Browser, where: string): Promise<number> => Number((await h.sql(`SELECT count(*) AS n FROM governance.audit_events WHERE account_id = $1 AND ${where}`, [b.accountId]))[0]?.n);

  // Starts a sign-in and waits for the code the provider's CLI prints.
  async function started(b: Browser, provider: TodayProvider, body: unknown = {}): Promise<TodaySignInView> {
    const r = await signIn(b, provider, body);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const shown = await eventually(() => flow(b, provider), (v) => v.flow.code !== null);
    for (const s of [...github.signIns(), ...azure.signIns()]) directories.add(s.dir);
    return shown;
  }
  const ended = (b: Browser, provider: TodayProvider): Promise<TodaySignInView> => eventually(() => flow(b, provider), (v) => !LOGIN_ACTIVE.includes(v.flow.state));

  async function connectGitHub(b: Browser, person: GitHubPerson, body: unknown = {}): Promise<TodayConnectionView> {
    github.approve((await started(b, "github", body)).flow.code as string, person);
    const done = await ended(b, "github");
    assert.equal(done.flow.state, "connected", done.flow.message ?? "");
    return connection(b, "github");
  }

  async function begin(o: { dataDir?: string; database?: Harness["database"] } = {}): Promise<void> {
    h = await startHarness({ fake, overrides: [[CLOCK, clock]], account: { connect: false }, ...o });
    const keep =
      (level: string) =>
      (...said: unknown[]): void =>
        void logged.push([level, ...said].map(String).join(" "));
    Logger.overrideLogger({ log: keep("log"), error: keep("error"), warn: keep("warn"), debug: keep("debug"), verbose: keep("verbose"), fatal: keep("fatal") });
    ann = h.owner as Browser;
    bob = await h.as("bob", { connect: false });
    streams.push(await ann.stream("/api/events"), await bob.stream("/api/events"));
  }
  const profilesOf = (b: Browser): string[] => {
    const room = join(h.config.data.control, "provider-profiles", String(b.accountId));
    return existsSync(room) ? readdirSync(room) : [];
  };

  async function readNothing(b: Browser): Promise<void> {
    const { saved: _saved, nextBriefing: _next, updatedAt: _at, version, ...now } = ok<TodayPreferencesView>(await b.get("/api/today/preferences"));
    ok(await b.send("PUT", "/api/today/preferences", { ...now, discoveryOn: false }, ifMatch(version)));
  }

  before(async () => {
    await begin();
    for (const b of [ann, bob]) await readNothing(b);
  });
  after(async () => {
    for (const s of streams) s.close();
    await h.close();
  });

  test("nobody is connected until they sign in themselves: the installation's own sign-in is not theirs", async () => {
    assert.equal(((await ann.get("/api/github")).body as { state?: string } | null)?.state ?? "connected", "connected", "the installation's GitHub CLI is signed in");
    const v = await connections(ann);
    assert.deepEqual(v.providers.map((p) => [p.provider, p.connection, p.signIn]), [["github", null, null], ["azure_devops", null, null]]);
    assert.deepEqual([v.ended, await sources(ann)], [[], []]);
    const r = await choose(ann, randomUUID(), [repo(app)]);
    assert.deepEqual([r.status, code(r)], [404, "not_found"]);
    assert.equal(github.exchanges.length + azure.exchanges.length, 0, "and nothing was asked of a provider");
    assert.equal((await signIn(ann, "gitlab" as TodayProvider)).status, 404);
    assert.equal((await signIn(ann, "github", { tenant })).status, 400, "a tenant is Azure DevOps's");
    assert.equal((await signIn(ann, "github", { scope: "admin:org" })).status, 400);
    assert.equal((await signIn(h.anonymous, "github")).status, 401);
  });

  test("two accounts sign in at once: each has its own directory and code, and is connected as whoever entered it", async () => {
    const [a, b] = await Promise.all([started(ann, "github"), started(bob, "github")]);
    assert.notEqual(a.flow.code, b.flow.code);
    assert.equal(a.flow.url, "https://github.com/login/device");
    assert.equal(github.signIns().length, 2);
    for (const s of github.signIns()) {
      assert.deepEqual(s.args, ["auth", "login", "--hostname", "github.com", "--git-protocol", "https", "--web", "--skip-ssh-key", "--insecure-storage"], "no scope is asked for beyond what GitHub CLI asks itself");
      assert.equal(statSync(s.dir).mode & 0o777, 0o700);
    }
    assert.equal(new Set(github.signIns().map((s) => s.dir)).size, 2);

    // Another browser of the same account is told that one is under way, never where or with which code.
    const second = await h.browser();
    const seen = await flow(second, "github");
    assert.deepEqual([seen.mine, seen.flow.url, seen.flow.code, seen.flow.state], [false, null, null, "awaiting_user"]);
    assert.equal(JSON.stringify((await connections(second)).providers).includes(String(a.flow.code)), false);
    const busy = await signIn(second, "github");
    assert.deepEqual([busy.status, code(busy)], [409, "sign_in_busy"]);

    // The one who asked last enters the code first.
    github.approve(b.flow.code as string, bobAtGitHub);
    github.approve(a.flow.code as string, annAtGitHub);
    assert.equal((await ended(bob, "github")).flow.message, "Connected to GitHub as An Nguyen (bob-codes).");
    assert.equal((await ended(ann, "github")).flow.message, "Connected to GitHub as An Nguyen (ann-codes).");

    const [mine, theirs] = [await connection(ann, "github"), await connection(bob, "github")];
    assert.deepEqual([mine.login, mine.displayName, mine.state, mine.generation, mine.canWrite], ["ann-codes", "An Nguyen", "connected", 1, true]);
    assert.deepEqual([theirs.login, theirs.displayName, theirs.state], ["bob-codes", "An Nguyen", "connected"]);
    assert.notEqual(mine.id, theirs.id);
    assert.deepEqual([profilesOf(ann).length, profilesOf(bob).length], [1, 1]);

    // Every request went out with the directory of the account that made it, and with no token of the server's.
    const calls = fake.callsOf((file, args) => program("gh", "api")(file, args) && args.includes("--include"));
    assert.ok(calls.length >= 2);
    assert.ok(calls.every((c) => directories.has(String(c.env.GH_CONFIG_DIR)) && c.env.GH_TOKEN === undefined && c.env.GITHUB_TOKEN === undefined));
    assert.equal(await audited(ann, "event_type = 'office.command' AND data->>'command' = 'today.connection.keep'"), 1);
  });

  test("two people with one name are two: each sees what they can read, and neither can choose the other's", async () => {
    const list = async (b: Browser): Promise<string[]> => ok<TodayScopePage>(await b.get(`/api/today/connections/${(await connection(b, "github")).id}/scopes`)).scopes.map((s) => `${s.organization}/${s.name}`);
    assert.deepEqual(await list(ann), ["acme/app", "acme/shared", "acme/tools"]);
    assert.deepEqual(await list(bob), ["acme/shared", "bob-codes/secret"]);
    const r = ok<ChosenTodaySources>(await choose(ann, (await connection(ann, "github")).id, [repo(secret), repo(app)]));
    assert.deepEqual(r.sources.map((s) => s.name), ["app"]);
    assert.deepEqual(r.refused.map((x) => [x.scope.name, x.code]), [["secret", "not_found"]]);
  });

  test("choosing: by id or by name, many at once, each once; it registers no repository and opens none to anybody", async () => {
    const c = await connection(ann, "github");
    const catalog = async (): Promise<unknown> => (await h.sql("SELECT count(*) AS n FROM workforce.repository_catalog"))[0]?.n;
    const before = await catalog();
    const r = ok<ChosenTodaySources>(await choose(ann, c.id, [repo(app), repo(tools, null), repo(tools), { ...repo(shared, null), name: "SHARED" }]));
    assert.deepEqual(r.sources.map((s) => s.scopeKey).sort(), [app, tools, shared].map((x) => `github:repo:${x.id}`).sort());
    assert.deepEqual(r.refused, []);
    const mine = await sources(ann);
    assert.equal(mine.length, 3, "chosen twice, watched once");
    assert.deepEqual(mine.map((s) => [s.name, s.state, s.url]), [["app", "active", "https://github.com/acme/app"], ["shared", "active", "https://github.com/acme/shared"], ["tools", "active", "https://github.com/acme/tools"]]);
    assert.ok(mine.every((s) => s.nextSyncAt !== null && s.lastSuccessAt === null && !s.complete));
    assert.deepEqual((await at(ann, "github")).sources, { active: 3, paused: 0, unconfirmed: 0, accessLost: 0, failing: 0 });
    assert.equal(await catalog(), before);
    assert.deepEqual(await sources(bob), []);
    const page = ok<TodayScopePage>(await ann.get(`/api/today/connections/${c.id}/scopes`));
    assert.equal(page.scopes.find((s) => s.name === "app")?.sourceId, named(mine, "app").id);
    // What a page says of a scope is never taken: its id must be the one GitHub gives for that name.
    const moved = ok<ChosenTodaySources>(await choose(ann, c.id, [{ ...repo(app), scopeKey: "github:repo:999999" }]));
    assert.deepEqual([moved.sources, moved.refused[0]?.code], [[], "scope_moved"]);
    assert.equal((await choose(ann, c.id, [project(fabrikam, payments)])).status, 400, "another provider's");
    assert.equal((await choose(ann, c.id, [])).status, 400);
  });

  test("a long list comes a page at a time, as GitHub pages it", async () => {
    for (let i = 0; i < 130; i += 1) github.repository(`big/r${String(i).padStart(3, "0")}`, { readers: [caraAtGitHub] });
    const cara = await h.as("cara", { connect: false });
    const c = await connectGitHub(cara, caraAtGitHub);
    assert.equal(c.canWrite, true, "public_repo can change public repositories");
    const first = ok<TodayScopePage>(await cara.get(`/api/today/connections/${c.id}/scopes`));
    assert.deepEqual([first.scopes.length, first.nextCursor], [100, "2"]);
    const last = ok<TodayScopePage>(await cara.get(`/api/today/connections/${c.id}/scopes?cursor=2`));
    assert.deepEqual([last.scopes.length, last.nextCursor], [31, null]);
    assert.equal((await cara.get(`/api/today/connections/${c.id}/scopes?cursor=2;x`)).status, 400);
  });

  test("Azure DevOps: a sign-in at one tenant, the person's id in each organization, several projects and repositories", async () => {
    const [a, b] = await Promise.all([started(ann, "azure_devops"), started(bob, "azure_devops", { tenant })]);
    assert.equal(a.flow.url, "https://microsoft.com/devicelogin");
    assert.deepEqual(azure.signIns().map((s) => s.args.includes("--tenant")).sort(), [false, true]);
    azure.approve(b.flow.code as string, bobAtAzure);
    azure.approve(a.flow.code as string, annAtAzure);
    assert.deepEqual([(await ended(ann, "azure_devops")).flow.state, (await ended(bob, "azure_devops")).flow.state], ["connected", "connected"]);
    const c = await connection(ann, "azure_devops");
    assert.deepEqual([c.login, c.tenant, c.canWrite], ["ann@fabrikam.example", tenant, null]);

    const top = ok<TodayScopePage>(await ann.get(`/api/today/connections/${c.id}/scopes`));
    assert.deepEqual([top.organizations, top.scopes], [[{ id: "fabrikam", name: "fabrikam" }], []]);
    const inside = ok<TodayScopePage>(await ann.get(`/api/today/connections/${c.id}/scopes?organization=fabrikam`));
    assert.deepEqual(inside.scopes.map((s) => [s.kind, s.project, s.name]), [["azure_project", null, "Payments"], ["azure_project", null, "HR portal"], ["azure_repository", "Payments", "ledger"], ["azure_repository", "Payments", "gateway"], ["azure_repository", "HR portal", "portal"]]);
    assert.equal(JSON.stringify(inside).includes(String(fabrikam.members.get(annAtAzure.id))), false, "her id there is not the page's business");

    const chosen = ok<ChosenTodaySources>(await choose(ann, c.id, [project(fabrikam, payments), project(fabrikam, hr), { kind: "azure_repository", organization: "Fabrikam", project: "payments", name: "Ledger", scopeKey: null }]));
    assert.deepEqual(chosen.sources.map((s) => s.name).sort(), ["HR portal", "Payments", "ledger"]);
    const members = await h.sql("SELECT DISTINCT s.member FROM today.sources s JOIN today.connections c ON c.id = s.connection_id WHERE c.id = $1", [c.id]);
    assert.deepEqual(members.map((m) => m.member), [fabrikam.members.get(annAtAzure.id)]);
    assert.equal(ok<TodayScopePage>(await bob.get(`/api/today/connections/${(await connection(bob, "azure_devops")).id}/scopes?organization=fabrikam`)).scopes.some((s) => s.name === "HR portal"), false);
  });

  test("an organization that does not take the sign-in is refused by itself: the sign-in is still good", async () => {
    const c = await connection(ann, "azure_devops");
    const r = await ann.get(`/api/today/connections/${c.id}/scopes?organization=contoso`);
    assert.deepEqual([r.status, code(r), (r.body as { error: { details: unknown } }).error.details], [403, "provider_forbidden", { reason: "organization_tenant" }]);
    const mixed = ok<ChosenTodaySources>(await choose(ann, c.id, [{ kind: "azure_project", organization: "contoso", project: null, name: "Partner", scopeKey: null }, project(fabrikam, payments)]));
    assert.deepEqual([mixed.sources.map((s) => s.name), mixed.refused.map((x) => x.code)], [["Payments"], ["organization_tenant"]]);
    assert.equal((await connection(ann, "azure_devops")).state, "connected");
  });

  test("a source is paused, resumed, paced and removed, each against the version that was read", async () => {
    const before = named(await sources(ann), "tools");
    assert.equal((await ann.send("POST", `/api/today/sources/${before.id}/pause`)).status, 428);
    const paused = ok<TodaySourceView>(await move(ann, before, "pause"));
    assert.deepEqual([paused.state, paused.nextSyncAt, paused.version], ["paused", null, before.version + 1]);
    const stale = await move(ann, before, "resume");
    assert.deepEqual([stale.status, code(stale)], [412, "stale_version"]);
    assert.equal(code(await move(ann, paused, "pause")), "source_state");
    const resumed = ok<TodaySourceView>(await move(ann, paused, "resume"));
    assert.equal(resumed.state, "active");
    const paced = ok<TodaySourceView>(await ann.send("PATCH", `/api/today/sources/${before.id}`, { syncMinutes: 5 }, ifMatch(resumed.version)));
    assert.equal(paced.syncMinutes, 5);
    assert.equal((await ann.send("PATCH", `/api/today/sources/${before.id}`, { syncMinutes: 1 }, ifMatch(paced.version))).status, 400);
    const both = await Promise.all([move(ann, paced, "remove"), move(ann, paced, "pause")]);
    assert.deepEqual(both.map((r) => r.status).filter((s) => s === 200).length, 1, "of two changes of one version, one is made");
    const left = (await sources(ann)).find((s) => s.name === "tools");
    if (left !== undefined) ok(await move(ann, left, "remove"));
    assert.equal((await sources(ann)).some((s) => s.name === "tools"), false);
    assert.equal((await move(ann, paced, "resume")).status, 404, "a removed source is gone");
    // Chosen again, it is watched again.
    assert.equal(ok<ChosenTodaySources>(await choose(ann, before.connectionId, [repo(tools)])).sources[0]?.state, "active");
  });

  test("another account's connection and sources answer as ones that do not exist", async () => {
    const c = await connection(ann, "github");
    const s = named(await sources(ann), "app");
    const under = [["/api/today/connections/:id", c.id, c.version], ["/api/today/sources/:id", s.id, s.version]] as const;
    const routes = routesOf(h).filter((r) => under.some(([prefix]) => r.path.startsWith(prefix)));
    assert.ok(routes.length >= 10, `every route under them was read (${routes.length})`);
    for (const r of routes) {
      const [, id, version] = under.find(([prefix]) => r.path.startsWith(prefix)) as (typeof under)[number];
      const query = r.path.endsWith("/preview") ? "?kind=github_repository&organization=acme&name=app" : "";
      const ask = (of: string): Promise<Reply> => (r.method === "GET" ? bob.get(filled(r.path, { id: of }) + query) : bob.send(r.method, filled(r.path, { id: of }), { syncMinutes: 60 }, ifMatch(version)));
      for (const of of [id, randomUUID(), "not-an-id"]) {
        const said = await ask(of);
        assert.deepEqual([said.status, code(said)], [404, "not_found"], `${r.method} ${r.path}`);
      }
    }
    assert.deepEqual([(await choose(bob, c.id, [repo(shared)])).status, code(await choose(bob, c.id, [repo(shared)]))], [404, "not_found"]);
    assert.deepEqual(named(await sources(ann), "app"), s);
    assert.equal((await connection(ann, "github")).state, "connected");
  });

  test("one project's access is lost, and comes back: the other sources go on", async () => {
    const c = await connection(ann, "azure_devops");
    hr.readers = new Set();
    const checked = ok<TodayConnectionView>(await ann.send("POST", `/api/today/connections/${c.id}/check`));
    assert.equal(checked.state, "connected");
    const lost = await sources(ann);
    assert.deepEqual([named(lost, "HR portal").state, named(lost, "HR portal").trouble?.code, named(lost, "HR portal").nextSyncAt], ["access_lost", "not_found", null]);
    assert.deepEqual([named(lost, "Payments").state, named(lost, "ledger").state], ["active", "active"]);
    assert.equal((await at(ann, "azure_devops")).sources.accessLost, 1);
    assert.equal(await audited(ann, "event_type = 'office.command' AND data->>'command' = 'today.source.access_lost'"), 1);

    hr.readers = new Set([annAtAzure.id]);
    hr.name = "People portal";
    ok(await ann.send("POST", `/api/today/connections/${c.id}/check`));
    const back = (await sources(ann)).find((s) => s.scopeKey === `azure:project:${fabrikam.id}:${hr.id}`);
    assert.deepEqual([back?.state, back?.name], ["active", "People portal"], "known by its id, called by its name now");
  });

  test("a provider that asks to wait is not asked again until then", async () => {
    const c = await connection(ann, "github");
    github.fault(/\/user\/repos/, { status: 429, headers: { "Retry-After": "120" }, body: { message: "You have exceeded a secondary rate limit." } });
    const limited = await ann.get(`/api/today/connections/${c.id}/scopes`);
    assert.deepEqual([limited.status, code(limited)], [429, "provider_throttled"]);
    const asked = github.exchanges.length;
    const again = await ann.get(`/api/today/connections/${c.id}/scopes`);
    assert.equal(again.status, 429);
    assert.equal(github.exchanges.length, asked, "the second question never left Orbit Web");
    const waiting = await connection(ann, "github");
    assert.deepEqual([waiting.state, waiting.trouble?.code], ["connected", "rate_limited"]);
    assert.ok(Math.abs(Date.parse(waiting.waitUntil as string) - Date.now() - 120_000) < 10_000);
    clock.ahead = 121_000;
    try {
      ok(await ann.get(`/api/today/connections/${c.id}/scopes`));
      assert.equal(ok<TodayConnectionView>(await ann.send("POST", `/api/today/connections/${c.id}/check`)).trouble, null);
    } finally {
      clock.ahead = 0;
    }
  });

  test("disconnected during a read: the read ends at once, its sign-in is deleted, and nothing it would have brought is kept", async () => {
    const c = await connection(bob, "github");
    const profile = String((await h.sql("SELECT profile FROM today.connections WHERE id = $1", [c.id]))[0]?.profile);
    const kept = profilesOf(bob);
    assert.deepEqual([kept.length, kept.includes(profile)], [2, true]);
    const held = github.hold(/^GET api\.github\.com\/repos\/acme\/shared/);
    const choosing = choose(bob, c.id, [repo(shared)]);
    await held.reached;
    const gone = ok<TodayConnectionView>(await bob.send("POST", `/api/today/connections/${c.id}/disconnect`, undefined, ifMatch(c.version)));
    assert.deepEqual([gone.state, gone.endedReason], ["ended", "disconnected"]);
    const cut = await choosing;
    held.release();
    assert.deepEqual([cut.status, code(cut)], [409, "connection_changed"]);
    assert.deepEqual(await sources(bob), []);
    assert.deepEqual((await h.sql("SELECT count(*) AS n FROM today.sources WHERE connection_id = $1", [c.id]))[0]?.n, 0);
    assert.deepEqual(profilesOf(bob), kept.filter((p) => p !== profile));
    // What the page still holds of it opens nothing.
    assert.deepEqual([code(await bob.get(`/api/today/connections/${c.id}/scopes`)), code(await choose(bob, c.id, [repo(shared)]))], ["connection_ended", "connection_ended"]);
    assert.deepEqual([(await at(bob, "github")).connection, (await connections(bob)).ended.map((e) => e.id)], [null, [c.id]]);
    assert.equal((await connection(bob, "azure_devops")).state, "connected", "his other connection is as it was");
    assert.equal((await connection(ann, "github")).state, "connected");
  });

  test("a sign-in that ended says so, and signing in again goes on where it was", async () => {
    const c = await connection(ann, "github");
    const watched = (await sources(ann)).filter((s) => s.provider === "github").map((s) => [s.id, s.state]);
    github.revoke(annAtGitHub);
    const r = await ann.send("POST", `/api/today/connections/${c.id}/check`);
    assert.deepEqual([r.status, code(r)], [409, "connection_reauth_required"]);
    const out = await connection(ann, "github");
    assert.deepEqual([out.state, out.trouble?.code, out.id], ["reauth_required", "sign_in_ended", c.id]);
    const asked = github.exchanges.length;
    assert.equal(code(await ann.get(`/api/today/connections/${c.id}/scopes`)), "connection_reauth_required");
    assert.equal(github.exchanges.length, asked);
    assert.equal(profilesOf(ann).length, 1, "only Azure DevOps's is left");

    const back = await connectGitHub(ann, annAtGitHub);
    assert.deepEqual([back.id, back.state, back.generation, back.trouble], [c.id, "connected", 1, null]);
    assert.deepEqual((await sources(ann)).filter((s) => s.provider === "github").map((s) => [s.id, s.state]), watched);
  });

  test("a sign-in that is cancelled, refused or never finished leaves the connection as it was, and no directory", async () => {
    const before = await connection(ann, "github");
    const kept = profilesOf(ann);
    await started(ann, "github");
    assert.equal(profilesOf(ann).length, kept.length + 1);
    assert.equal(ok<TodaySignInView>(await ann.send("POST", "/api/today/connections/github/sign-in/cancel")).provider, "github");
    assert.equal((await ended(ann, "github")).flow.state, "cancelled");

    github.expire((await started(ann, "github")).flow.code as string);
    const failed = await ended(ann, "github");
    assert.deepEqual([failed.flow.state, failed.flow.code, failed.flow.url], ["failed", null, null]);
    assert.match(failed.flow.message ?? "", /expired/);

    await started(ann, "azure_devops");
    assert.equal((await ended(ann, "azure_devops")).flow.state, "timed_out", "nobody entered the code before the time ran out");

    // Accepted by the CLI, and then GitHub cannot be asked who it is: not kept.
    github.fault(/api\.github\.com\/user$/, "drop");
    github.approve((await started(ann, "github")).flow.code as string, annAtGitHub);
    assert.equal((await ended(ann, "github")).flow.state, "failed");
    assert.deepEqual(await connection(ann, "github"), before);
    assert.deepEqual(profilesOf(ann).sort(), kept.sort());
  });

  test("another identity is refused, unless a person says it is what they want", async () => {
    const before = await connection(ann, "github");
    github.approve((await started(ann, "github")).flow.code as string, caraAtGitHub);
    const refused = await ended(ann, "github");
    assert.equal(refused.flow.state, "failed");
    assert.match(refused.flow.message ?? "", /signed in as Cara \(cara-codes\), and this account is connected as ann-codes/);
    assert.deepEqual(await connection(ann, "github"), before);
    // A login that passed to somebody else is somebody else.
    annAtGitHub.login = "ann-renamed";
    const taker = github.person("ann-codes", { name: "An Nguyen" });
    github.approve((await started(ann, "github")).flow.code as string, taker);
    assert.equal((await ended(ann, "github")).flow.state, "failed");
    // And the same person under a new login is the same.
    ok(await ann.send("POST", `/api/today/connections/${before.id}/check`));
    assert.deepEqual([(await connection(ann, "github")).id, (await connection(ann, "github")).login], [before.id, "ann-renamed"]);
  });

  test("an identity changed on purpose inherits nothing: what the old one watched waits for a person's word, and what it found is emptied", async () => {
    const old = await connection(ann, "github");
    const watched = (await sources(ann)).filter((s) => s.connectionId === old.id);
    assert.deepEqual(watched.map((s) => s.name), ["app", "shared", "tools"]);
    // Something the old identity had found, planned and was to be reminded of.
    const item = randomUUID();
    const orbitId = ann.accountId as string;
    await h.sql(
      `INSERT INTO today.items (id, account_id, connection_id, provider, object_key, kind, label, title, url, place, author, provider_state, revision, revision_order, asked_at, status, status_at, round, first_seen_at, last_seen_at, verified_at)
       VALUES ($1, $2, $3, 'github', $4, 'issue', '#7', 'Fix the ledger', 'https://github.com/acme/app/issues/7', 'acme/app', 'dave', 'open', '1', 1, now(), 'open', now(), 1, now(), now(), now())`,
      [item, orbitId, old.id, `github:issue:${app.id}:7`],
    );
    await h.sql("INSERT INTO today.rounds (account_id, item_id, number, reason, started_at, started_basis) VALUES ($1, $2, 1, 'assigned', now(), 'observed')", [orbitId, item]);
    await h.sql("INSERT INTO today.personal_states (account_id, subject, item_id, round, pinned, position, snoozed_until, updated_at, version) VALUES ($1, $2, $3, 1, true, 1, now() + interval '1 hour', now(), 1)", [orbitId, `item:${item}`, item]);

    const now = await connectGitHub(ann, caraAtGitHub, { replace: true });
    assert.deepEqual([now.login, now.generation, now.state], ["cara-codes", 2, "connected"]);
    assert.notEqual(now.id, old.id);
    const listed = (await connections(ann)).ended.find((e) => e.id === old.id);
    assert.deepEqual([listed?.state, listed?.endedReason], ["ended", "identity_changed"]);
    const waiting = (await sources(ann)).filter((s) => s.provider === "github");
    assert.deepEqual(waiting.map((s) => [s.name, s.state, s.connectionId, s.nextSyncAt]), ["app", "shared", "tools"].map((n) => [n, "unconfirmed", now.id, null]));
    assert.ok(waiting.every((s) => !watched.some((w) => w.id === s.id)));

    assert.deepEqual((await h.sql("SELECT label, title, url, place, author, emptied_at IS NOT NULL AS emptied FROM today.items WHERE id = $1", [item]))[0], { label: "", title: "", url: "", place: "", author: null, emptied: true });
    assert.deepEqual((await h.sql("SELECT ended_reason FROM today.rounds WHERE item_id = $1", [item]))[0], { ended_reason: "connection_ended" });
    assert.equal((await h.sql("SELECT count(*) AS n FROM today.personal_states WHERE item_id = $1", [item]))[0]?.n, 0);

    // Each is read with the new identity before it is watched: she can read one of the three.
    assert.equal(ok<TodaySourceView>(await move(ann, named(waiting, "shared"), "confirm")).state, "active");
    assert.equal(ok<TodaySourceView>(await move(ann, named(waiting, "app"), "confirm")).state, "access_lost");
    ok(await move(ann, named(waiting, "tools"), "remove"));
    const already = await move(ann, named(await sources(ann), "shared"), "confirm");
    assert.deepEqual([already.status, code(already)], [409, "source_state"]);
    assert.deepEqual([code(await ann.get(`/api/today/connections/${old.id}/scopes`)), (await move(ann, watched[0] as TodaySourceView, "resume")).status], ["connection_ended", 404]);
  });

  test("the policy decides: denied, nobody signs in, checks, chooses or ends one -- and it is on the record", async () => {
    const publish = async (rule: { id: string; action: string; effect: "deny" } | null): Promise<void> => {
      const effective = ((await ann.get("/api/governance/policy")).body as PolicyOverview).effective as RevisionView;
      const document = effective.document as Constitution;
      const draft = (await ann.send("POST", "/api/governance/revisions", { document: { ...document, rules: [...document.rules.filter((r) => r.id !== "test-rule"), ...(rule === null ? [] : [rule])] } })).body as RevisionView;
      ok(await ann.send("POST", `/api/governance/revisions/${draft.id}/validate`, {}));
      const seen = (await ann.get(`/api/governance/revisions/${draft.id}`)).body as RevisionView;
      ok(await ann.send("POST", `/api/governance/revisions/${draft.id}/publish`, { digest: seen.digest, base: effective.id, acknowledgedRisk: seen.impact?.risk ?? "high" }));
    };
    const c = await connection(ann, "github");
    const s = named(await sources(ann), "shared");
    await publish({ id: "test-rule", action: "today.source.manage", effect: "deny" });
    const asked = github.exchanges.length;
    const programs = fake.calls.length;
    const refused = [await signIn(ann, "github"), await ann.send("POST", `/api/today/connections/${c.id}/check`), await choose(ann, c.id, [repo(shared)]), await move(ann, s, "pause"), await ann.send("POST", `/api/today/connections/${c.id}/disconnect`, undefined, ifMatch(c.version))];
    assert.deepEqual(refused.map((r) => [r.status, code(r)]), refused.map(() => [403, "policy_denied"]));
    assert.deepEqual([github.exchanges.length, fake.calls.length], [asked, programs], "no program ran");
    assert.ok((await audited(ann, "event_type = 'policy.decision' AND outcome = 'deny' AND data->>'action' = 'today.source.manage'")) >= refused.length);
    assert.equal((await connection(ann, "github")).state, "connected");
    await publish(null);
  });

  test("a sign-in finished after its Orbit Web session ended is not kept: whoever still holds the code connects nobody", async () => {
    const other = await h.browser();
    const before = await connection(ann, "github");
    const kept = profilesOf(ann);
    const shown = await started(other, "github");
    assert.ok((await other.send("POST", "/api/auth/logout")).status < 300);
    github.approve(shown.flow.code as string, caraAtGitHub);
    const seen = await eventually(async () => (await at(ann, "github")).signIn, (v) => v?.flow.state === "failed");
    assert.match(seen?.flow.message ?? "", /session that started this sign-in has ended/);
    assert.deepEqual(await connection(ann, "github"), before);
    assert.deepEqual(profilesOf(ann).sort(), kept.sort());
  });

  test("after a restart the connections work as before, and a sign-in nobody finished is swept", async () => {
    const abandoned = join(h.config.data.control, "provider-profiles", String(ann.accountId), randomUUID());
    mkdirSync(abandoned, { mode: 0o700 });
    const long = new Date(Date.now() - 3 * 60 * 60_000);
    utimesSync(abandoned, long, long);
    const fresh = join(h.config.data.control, "provider-profiles", String(ann.accountId), randomUUID());
    mkdirSync(fresh, { mode: 0o700 });
    const before = [await connection(ann, "github"), await connection(ann, "azure_devops"), await sources(ann)];
    for (const s of streams) s.close();
    const { dataDir, database } = h;
    await h.close(true);
    await begin({ dataDir, database });
    assert.deepEqual([existsSync(abandoned), existsSync(fresh)], [false, true], "one that may still be under way is left");
    assert.deepEqual([await connection(ann, "github"), await connection(ann, "azure_devops"), await sources(ann)], before);
    ok(await ann.send("POST", `/api/today/connections/${(await connection(ann, "github")).id}/check`));
    ok(await ann.send("POST", `/api/today/connections/${(await connection(ann, "azure_devops")).id}/check`));
  });

  test("no token, code or sign-in directory is anywhere but where the provider's CLI keeps it", async () => {
    const secrets = [...github.secrets, ...azure.secrets, ...directories];
    assert.ok(secrets.length > 20 && logged.length > 0);
    const found = (text: string): string[] => secrets.filter((s) => text.includes(s));
    assert.deepEqual(found(logged.join("\n")), [], "a log");
    assert.deepEqual(found(JSON.stringify(streams.map((s) => s.events))), [], "a stream");
    assert.ok(streams.some((s) => JSON.stringify(s.events).includes("today")), "the streams did say that something changed");
    const tables = await h.sql("SELECT table_schema AS s, table_name AS t FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema')");
    for (const { s, t } of tables) {
      const rows = await h.sql(`SELECT x::text AS row FROM "${String(s)}"."${String(t)}" x`);
      assert.deepEqual(found(rows.map((r) => String(r.row)).join("\n")), [], `${String(s)}.${String(t)}`);
    }
    // Nor in what a program was started with, but the directory of the provider's own CLI.
    for (const c of fake.calls) {
      assert.deepEqual(found(JSON.stringify([c.args, c.input ?? ""])), [], c.file);
      const { GH_CONFIG_DIR, AZURE_CONFIG_DIR, ...rest } = c.env;
      assert.deepEqual(found(JSON.stringify(rest)), [], c.file);
      if ([GH_CONFIG_DIR, AZURE_CONFIG_DIR].some((d) => d !== undefined && directories.has(d))) assert.ok(/(^|\/)(gh|az)$/.test(c.file), c.file);
    }
  });
});
