// Boots Orbit Web the way its integration tests do -- the real Nest application on a real PostgreSQL with pgvector,
// the employees' sandboxes and CLIs replaced by the test fakes -- and serves the BUILT web app beside it, so a real
// browser can be pointed at the result. Nothing here talks to a model or a provider: every employee is scripted, GitHub
// and Azure DevOps are the tests' own, answering as their CLIs print them (`github`, `azure`), and so is Microsoft with its
// Teams, in place of the public internet (`microsoft`; what a browser meets there is lib/microsoft.mjs). It calls this
// Orbit Web too, as things are written there. A CEO's AI answers what the flow says it does (`ceo`, lib/ceo.mjs). Code is
// fetched with git from repositories of the moment on this machine (`git`, lib/reviews.mjs), never from github.com.
//
// It needs what the deterministic tier builds: the API's compiled tests (`npm run test:compile -w @orbit-web/api`) and
// the web app's production build (`npm run build -w @orbit-web/web`), and ORBIT_WEB_TEST_DATABASE_URL naming a server
// a test may create databases on (`node scripts/test-db.mjs` starts one in Docker).
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SPEC = join(ROOT, "apps", "api", ".spec-dist");
export const WEB_DIST = join(ROOT, "apps", "web", "dist");
// The address this installation says it has: where Microsoft sends a browser back to, and where it calls. Nobody looks it
// up: both are led to where this really listens.
const PUBLIC_ORIGIN = "https://orbit.example.com";

// The integration tests' fast clocks: a worker that looks every 100 ms, quick heartbeats and recovery.
const FAST = { ORBIT_WEB_SANDBOX_HOST: "127.0.0.1", ORBIT_WEB_WORKER_TICK_MS: "100", ORBIT_WEB_RUN_HEARTBEAT_MS: "300", ORBIT_WEB_RECOVERY_SWEEP_MS: "500", ORBIT_WEB_RUN_LEASE_MS: "2000", ORBIT_WEB_STOP_GRACE_MS: "300" };

// A module of the API's compiled tests.
export const load = (rel) => import(pathToFileURL(join(SPEC, rel)).href);

export async function boot(o = {}) {
  if (!existsSync(join(SPEC, "src", "testing", "harness.js"))) throw new Error("The API's tests are not compiled: npm run test:compile -w @orbit-web/api");
  if (!existsSync(join(WEB_DIST, "index.html"))) throw new Error("The web app is not built: npm run build -w @orbit-web/web");
  if (!process.env.ORBIT_WEB_TEST_DATABASE_URL) throw new Error("Set ORBIT_WEB_TEST_DATABASE_URL (node scripts/test-db.mjs starts a server in Docker).");
  const { startHarness, eventually, signedIn } = await load("src/testing/harness.js");
  const { FakeSandboxProvider, scriptedEmployee } = await load("src/testing/fake-sandbox.js");
  const { FakeProcessPort, program } = await load("src/testing/fake-process.js");
  const { NodeProcessPort } = await load("src/infra/process/node-process.js");
  const { FakeGitHub } = await load("src/testing/fake-github.js");
  const { FakeAzureDevOps } = await load("src/testing/fake-azure-devops.js");
  const { FakeTeams } = await load("src/testing/fake-teams.js");
  const { executiveAnswer, executiveRun } = await load("src/testing/executive-fixtures.js");
  const { SANDBOX_PROVIDER } = await load("src/contexts/execution/application/sandbox.port.js");
  const { AttemptInputs } = await load("src/contexts/execution/application/attempt-inputs.js");
  const { CLOCK } = await load("src/core/clock.js");
  const { PUBLIC_HTTPS } = await load("src/core/tokens.js");
  const { JobQueue } = await load("src/contexts/shared/infrastructure/jobs.js");
  const { TodayDayKeeper } = await load("src/contexts/today/application/day-keeper.js");
  const { DayPlanner } = await load("src/contexts/executive/application/day-planner.js");
  const { PullReviewKeeper } = await load("src/contexts/pull-reviews/application/review-keeper.js");
  const { ConversationListener } = await load("src/contexts/teams/application/conversation-listener.js");
  const { OutboundSender } = await load("src/contexts/teams/application/outbound-sender.js");
  const { PullRequestWorker } = await load("src/contexts/factory/application/pull-request-worker.js");
  const { DeliveryChecks } = await load("src/contexts/factory/application/delivery-checks.service.js");
  const { GitRepository } = await load("src/testing/git-repository.js");
  const { TodaySyncRunner } = await load("src/contexts/today/application/sync-runner.js");
  const sandbox = new FakeSandboxProvider();
  if (o.host) sandbox.host = { ...o.host };
  const fake = signedIn(new FakeProcessPort(new NodeProcessPort()));
  // The clock Orbit Today and the providers go by: this machine's, `ahead` of it. A seed sets it back to make what
  // happened before now, and ends with it at 0.
  const clock = { ahead: 0, now: () => new Date(Date.now() + clock.ahead) };
  const github = new FakeGitHub().install(fake);
  const azure = new FakeAzureDevOps().install(fake);
  const microsoft = new FakeTeams();
  github.now = azure.now = microsoft.now = clock.now;
  // What a CEO's AI is asked, what it answers, and what it waits for half-way.
  const ceo = { asked: [], answer: () => "I have nothing to say.", waits: async () => undefined };
  const answerOf = (prompt) => {
    ceo.asked.push(prompt);
    return ceo.answer(prompt);
  };
  fake.on(executiveRun, { spawn: executiveAnswer(answerOf, { gate: () => ceo.waits() }) });
  const code = mkdtempSync(join(tmpdir(), "orbit-ui-git-"));
  const git = (name) => new GitRepository(name, code);
  const env = { ...FAST, ORBIT_WEB_STATIC_DIR: WEB_DIST, ORBIT_WEB_PUBLIC_ORIGIN: PUBLIC_ORIGIN, ORBIT_WEB_ALLOWED_HOSTS: new URL(PUBLIC_ORIGIN).hostname, ORBIT_WEB_GITHUB_URL: pathToFileURL(code).href };
  // `h`: the server as it runs now (`restart` puts another one in its place).
  let h = null;
  const start = async (more = {}) => {
    const next = await startHarness({ fake, overrides: [[SANDBOX_PROVIDER, sandbox], [CLOCK, clock], [PUBLIC_HTTPS, microsoft.http]], env: { ...env, ...(o.env ?? {}) }, ...more });
    const close = next.close.bind(next);
    next.close = async (keep) => {
      await close(keep);
      if (!keep) rmSync(code, { recursive: true, force: true });
    };
    return next;
  };
  h = await start();
  microsoft.reach = () => h.url;
  microsoft.atOnce = true;
  sandbox.readInput = (p) => h.app.get(AttemptInputs).read(p);
  // The repositories the installation's own GitHub sign-in lists beside the two it always does: a company registers what it
  // lists. (A person's own sign-in asks with --include, and is the fake GitHub's to answer.)
  const installationLists = (...names) => {
    const line = (full_name) => JSON.stringify({ full_name, name: full_name.split("/")[1], owner: full_name.split("/")[0], private: true, default_branch: "main", updated_at: "2026-11-01T00:00:00Z", archived: false, fork: false });
    fake.on((file, args) => program("gh", "api")(file, args) && !args.includes("--include") && args.some((a) => a.startsWith("user/repos?")), { run: { stdout: ["octo/sum-fixture", "acme/tools", ...names].map(line).join("\n") } });
  };
  // What Orbit Today does by the clock at this minute, done to its end; then what whoever listens to Teams conversations does,
  // or looks for a message there, or carries out the Factory's pull requests, whoever prepares reviews, and the CEO's plan of the
  // day: a run one of them asks for goes on by itself. Twice: a round that was under way had looked at the clock before it was
  // moved.
  const minute = async () => {
    for (let i = 0; i < 2; i += 1) await h.app.get(TodayDayKeeper).tick();
    await h.app.get(JobQueue).drained(30_000);
    for (let i = 0; i < 2; i += 1) await Promise.all([h.app.get(ConversationListener).tick(), h.app.get(OutboundSender).tick(), h.app.get(PullRequestWorker).tick(), h.app.get(DeliveryChecks).tick()]);
    await h.app.get(JobQueue).drained(30_000);
    for (let i = 0; i < 2; i += 1) {
      await h.app.get(PullReviewKeeper).tick();
      await h.app.get(JobQueue).drained(30_000);
    }
    for (let i = 0; i < 2; i += 1) await h.app.get(DayPlanner).tick();
  };
  // So many minutes later: what has come due to be read meanwhile is read.
  const later = async (minutes) => {
    clock.ahead += minutes * 60_000;
    await h.app.get(TodaySyncRunner).tick();
    await h.app.get(JobQueue).drained(30_000);
  };
  const ctx = { h, sandbox, fake, github, azure, microsoft, ceo, git, publicOrigin: PUBLIC_ORIGIN, installationLists, clock, minute, later, eventually, scriptedEmployee, program };
  // The server stops, `meanwhile` happens, and it is started again as whoever runs it does: on its own files and its own
  // database, at the address the pages that are open know. (`ctx.h` is the new one.)
  ctx.restart = async (meanwhile = async () => undefined) => {
    const { dataDir, database, url } = h;
    await h.close(true);
    await meanwhile();
    h = await start({ dataDir, database, port: Number(new URL(url).port) });
    ctx.h = h;
  };
  return ctx;
}
