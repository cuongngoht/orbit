// Boots Orbit Web the way its integration tests do -- the real Nest application on a real PostgreSQL with pgvector,
// the employees' sandboxes and CLIs replaced by the test fakes -- and serves the BUILT web app beside it, so a real
// browser can be pointed at the result. Nothing here talks to a model or a provider: every employee is scripted, and
// GitHub and Azure DevOps are the tests' own, answering as their CLIs print them (`github`, `azure`).
//
// It needs what the deterministic tier builds: the API's compiled tests (`npm run test:compile -w @orbit-web/api`) and
// the web app's production build (`npm run build -w @orbit-web/web`), and ORBIT_WEB_TEST_DATABASE_URL naming a server
// a test may create databases on (`node scripts/test-db.mjs` starts one in Docker).
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SPEC = join(ROOT, "apps", "api", ".spec-dist");
export const WEB_DIST = join(ROOT, "apps", "web", "dist");

// The integration tests' fast clocks: a worker that looks every 100 ms, quick heartbeats and recovery.
const FAST = { ORBIT_WEB_SANDBOX_HOST: "127.0.0.1", ORBIT_WEB_WORKER_TICK_MS: "100", ORBIT_WEB_RUN_HEARTBEAT_MS: "300", ORBIT_WEB_RECOVERY_SWEEP_MS: "500", ORBIT_WEB_RUN_LEASE_MS: "2000", ORBIT_WEB_STOP_GRACE_MS: "300" };

const load = (rel) => import(pathToFileURL(join(SPEC, rel)).href);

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
  const { SANDBOX_PROVIDER } = await load("src/contexts/execution/application/sandbox.port.js");
  const { AttemptInputs } = await load("src/contexts/execution/application/attempt-inputs.js");
  const sandbox = new FakeSandboxProvider();
  if (o.host) sandbox.host = { ...o.host };
  const fake = signedIn(new FakeProcessPort(new NodeProcessPort()));
  const github = new FakeGitHub().install(fake);
  const azure = new FakeAzureDevOps().install(fake);
  const h = await startHarness({ fake, overrides: [[SANDBOX_PROVIDER, sandbox]], env: { ...FAST, ORBIT_WEB_STATIC_DIR: WEB_DIST, ...(o.env ?? {}) } });
  sandbox.readInput = (p) => h.app.get(AttemptInputs).read(p);
  return { h, sandbox, github, azure, eventually, scriptedEmployee, program };
}
