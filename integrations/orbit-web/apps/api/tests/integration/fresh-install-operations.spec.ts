// A FRESH INSTALLATION, OPERATED END TO END (0.8.2 operational acceptance, P17): one Orbit Web started on an EMPTY
// PostgreSQL database and a clean data directory -- every migration applied by the start itself, nothing converted, no
// account -- taken the way an operator and a company's owner take it:
//
//   - the terminal prints the one-time code and a person sets up the first administrator with it;
//   - the owner activates the company, makes two departments and writes what each is responsible for, hires into them
//     and appoints a manager;
//   - access is configured once, for the company and its departments: a hire holds nothing by itself, Engineering's
//     members inherit read access to the registered repository, Finance's hold none and cannot be given work naming it;
//   - a mission given to Engineering is split by its manager, who reviews a part the moment it is handed in while the
//     other part is still being worked on (review first), and the owner accepts the whole: every acceptance is a record of
//     the company or of Engineering, published once its files were read back and verified;
//   - the member whose accepted part committed to the repository keeps it in its managed copy: its next mission reuses
//     the copy, carrying nothing while the upstream has not moved; another member's copy is its own;
//   - Orbit Web stops (the allocator and its volumes stay, as a container restart leaves them) with a review waiting for
//     a paused lead and a record whose publication could not read its file; started again on the same database and data
//     directory, the records are as they were, the interrupted publication completes once its file is back, the lead
//     resumed reviews what came while it was paused, the copy is reused again, and every audit chain still holds;
//   - runtime security stays off throughout, as a default deployment has it: nothing is claimed for an attempt.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";
import {
  DEFAULT_PRESETS,
  type AssignmentView,
  type AuthStatus,
  type Department,
  type EmployeeAccess,
  type EmployeeDetail,
  type EmployeeRepositories,
  type ManagedRepository,
  type MissionAccepted,
  type MissionDetail,
  type PendingReview,
  type PendingReviews,
  type RecordDetail,
  type RecordList,
  type RecordSummary,
  type RepositoryCatalogEntry,
  type RuntimeConnection,
  type RuntimeSecurityOverview,
} from "@orbit-web/contracts";
import { AttemptInputs } from "../../src/contexts/execution/application/attempt-inputs.js";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { ArtifactStore } from "../../src/contexts/execution/infrastructure/artifact-store.js";
import { EventDispatcher } from "../../src/contexts/shared/infrastructure/consumers.js";
import { MIGRATIONS } from "../../src/infra/db/migrations.js";
import { program } from "../../src/testing/fake-process.js";
import { FakeSandboxProvider, scriptedEmployee, type ToolCaller } from "../../src/testing/fake-sandbox.js";
import { browserAt, eventually, fixtureRepositoryAt, REPOSITORY, startHarness, type Browser, type Harness, type Reply } from "../../src/testing/harness.js";

const CLI = fileURLToPath(new URL("../../src/cli/governance.js", import.meta.url));
// A host with room for every attempt at once: what holds them is what the account's budget derives from it.
const ENV = { ORBIT_WEB_SANDBOX_HOST: "127.0.0.1", ORBIT_WEB_WORKER_TICK_MS: "100", ORBIT_WEB_RUN_HEARTBEAT_MS: "300", ORBIT_WEB_RECOVERY_SWEEP_MS: "500", ORBIT_WEB_RUN_LEASE_MS: "2000", ORBIT_WEB_STOP_GRACE_MS: "300", ORBIT_WEB_CAPACITY_CPU: "16", ORBIT_WEB_CAPACITY_MEMORY: "64g", ORBIT_WEB_CAPACITY_RESERVE_CPU: "0%", ORBIT_WEB_CAPACITY_RESERVE_MEMORY: "0%" };
const ADMIN = { username: "admin", password: "a long first password", fullName: "Ada Admin", companyName: "Acme", timezone: "UTC" };
const LEAF = "sum-fixture";
const ifMatch = (v: number) => ({ "if-match": `"${v}"` });
let n = 0;
const key = () => ({ "idempotency-key": `fresh-install-${Date.now()}-${(n += 1)}` });
const codeOf = (r: Reply): string | undefined => (r.body as { error?: { code?: string } } | null)?.error?.code;
const sha256 = (b: Buffer): string => createHash("sha256").update(b).digest("hex");
// The code a terminal printed: the indented line of six groups.
const codeIn = (stdout: string): string => /^ {4}([0-9A-Z]{4}(?:-[0-9A-Z]{4}){5})$/m.exec(stdout)?.[1] ?? "";
const GIT_ENV = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const gitOut = (dir: string, ...args: string[]): string => {
  const r = spawnSync("git", ["-c", "user.name=Upstream Dev", "-c", "user.email=dev@upstream.example", "-c", "core.hooksPath=/dev/null", ...args], { cwd: dir, encoding: "utf8", env: GIT_ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
// A lead's view of its team: one line per part ("- <key>: … awaiting acceptance … digest <sha256>").
const unitLines = (p: string): string[] => p.split("\n").filter((l) => /^- [a-d]: /.test(l));
const digestOf = (line: string): string | undefined => /digest ([0-9a-f]{64})/.exec(line)?.[1];

// Each part waits at its gate until the test lets it hand in.
class Gates {
  private readonly open = new Map<string, () => void>();
  private readonly waits = new Map<string, Promise<void>>();

  wait(name: string): Promise<void> {
    let w = this.waits.get(name);
    if (w === undefined) {
      w = new Promise<void>((resolve) => this.open.set(name, resolve));
      this.waits.set(name, w);
    }
    return w;
  }

  release(name: string): void {
    void this.wait(name);
    this.open.get(name)?.();
  }
}

// What one attempt found in its clone of the repository when it started.
interface Seen {
  tag: string;
  assignmentId: string;
  head: string | null;
  files: string[];
  config: string | null;
}

describe("a fresh installation, operated end to end: set up, staffed, given access once, worked review first, recorded, restarted and recovered", () => {
  let h: Harness;
  let b: Browser;
  let accountId: string;
  let connection: RuntimeConnection;
  let repository: RepositoryCatalogEntry;
  let remotes: string;
  let upstream0 = "";
  const sandbox = new FakeSandboxProvider();
  const gates = new Gates();
  const ids: Record<string, string> = {};
  const sandboxes: Record<string, string> = {};
  const dept: Record<string, Department> = {};
  const seen: Seen[] = [];
  const commits = new Map<string, string>();
  const problems: string[] = [];
  const missions: Record<string, string> = {};
  let firstRecords: RecordSummary[] = [];

  const run = (...args: string[]) => spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", CLI, ...args], { env: { PATH: process.env.PATH, ORBIT_WEB_DATA_DIR: h.dataDir, ORBIT_WEB_DATABASE_URL: h.database.url }, encoding: "utf8" });
  const start = async (o: { dataDir?: string; database?: Harness["database"] } = {}): Promise<Harness> => {
    const made = await startHarness({ ...o, signIn: false, overrides: [[SANDBOX_PROVIDER, sandbox]], env: { ...ENV, ORBIT_WEB_GITHUB_URL: `file://${remotes}` } });
    sandbox.readInput = (p) => made.app.get(AttemptInputs).read(p);
    return made;
  };
  const hire = async (name: string, departmentId: string): Promise<void> => {
    const model = connection.catalog.models[0];
    assert.ok(model !== undefined);
    const r = await b.send("POST", "/api/employees", {
      name,
      departmentId,
      profile: { title: "Staff", duties: "Works for the company.", instructions: "", skills: [], languages: ["en"], knowledge: [], execution: { runtime: "claude", connectionId: connection.id, model: model.id, effort: model.efforts[0] ?? null, webSearch: false, orbitPlugin: false }, handoffStandard: "", reportingRule: "", canDelegate: false, maxAssistants: 0, canHirePermanent: false },
      resources: DEFAULT_PRESETS[0]?.profile,
      skipProbation: true,
      skipReason: "a test employee",
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const ready = await eventually(async () => (await b.get(`/api/employees/${(r.body as EmployeeDetail).id}`)).body as EmployeeDetail, (x) => x.sandbox.state === "READY");
    ids[name] = ready.id;
    sandboxes[name] = ready.sandbox.id as string;
  };
  const mission = async (id: string): Promise<MissionDetail> => (await b.get(`/api/missions/${id}`)).body as MissionDetail;
  const root = (m: MissionDetail): AssignmentView => m.assignments.find((a) => a.parentId === null) as AssignmentView;
  const part = (m: MissionDetail, unit: string): AssignmentView | undefined => m.assignments.find((a) => a.unitKey === unit);
  const until = (id: string, done: (m: MissionDetail) => boolean, ms = 30_000) => eventually(() => mission(id), done, ms);
  const give = async (goal: string, target: Record<string, unknown>, withRepository: boolean): Promise<Reply> =>
    b.send("POST", "/api/missions", { title: goal.replace(/\[[^\]]*\]\s*/g, "").slice(0, 60), goal, target, whenBusy: "enqueue", ...(withRepository ? { repositories: [{ source: "github", id: REPOSITORY }] } : {}), deliverables: [{ name: "report.md", required: true }], acceptanceCriteria: ["Done"] }, key());
  const given = async (goal: string, target: Record<string, unknown>, withRepository: boolean): Promise<string> => {
    const r = await give(goal, target, withRepository);
    assert.ok(r.status === 201 || r.status === 202, JSON.stringify(r.body));
    return (r.body as MissionAccepted).missionId;
  };
  const accept = async (id: string): Promise<void> => {
    const m = await until(id, (x) => root(x).state === "AWAITING_ACCEPTANCE");
    const handed = m.handoffs.filter((x) => x.assignmentId === root(m).id && x.status === "submitted").at(-1);
    const r = await b.send("POST", `/api/assignments/${root(m).id}/accept`, { handoffDigest: handed?.digest }, ifMatch(root(m).version));
    assert.equal(r.status, 200, JSON.stringify(r.body));
  };
  const recordsOf = async (missionId: string): Promise<RecordSummary[]> => {
    const r = await b.get(`/api/records?missionId=${missionId}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return (r.body as RecordList).records;
  };
  const published = (missionId: string, count: number) => eventually(() => recordsOf(missionId), (rs) => rs.length === count && rs.every((x) => x.publication.state === "published"), 30_000);
  // Each record's scope, its department's name and who accepted it, in a stable order.
  const shapeOf = (rs: RecordSummary[]): string[] => rs.map((r) => `${r.scope}:${r.departmentName ?? "-"}:${r.acceptedBy.kind}:${r.unitKey ?? "root"}`).sort();
  // A record's files as a browser downloads them, each held to the hash its record keeps.
  const verifiedDownload = async (recordId: string): Promise<void> => {
    const d = (await b.get(`/api/records/${recordId}`)).body as RecordDetail;
    assert.ok(d.files.length > 0);
    for (const f of d.files) {
      const r = await fetch(`${h.url}/api/records/${recordId}/files/${f.id}/content`, { headers: { cookie: b.cookie } });
      assert.equal(r.status, 200);
      assert.equal(sha256(Buffer.from(await r.arrayBuffer())), f.sha256);
      assert.ok(f.verifiedAt !== null);
    }
  };
  const runsOf = async (assignmentId: string): Promise<string[]> => (await h.sql("SELECT purpose, scheduling_class FROM workforce.runs WHERE account_id = $1 AND assignment_id = $2 ORDER BY attempt_no", [accountId, assignmentId])).map((r) => `${String(r.purpose)}:${String(r.scheduling_class)}`);
  // Nothing of the account running or asked to run.
  const quiet = () => eventually(() => h.sql("SELECT count(*)::int AS n FROM workforce.runs WHERE account_id = $1 AND state IN ('requested', 'waiting_for_resources', 'starting', 'running', 'unknown')", [accountId]), (rows) => rows[0]?.n === 0, 30_000);
  const copies = async (name: string): Promise<ManagedRepository[]> => {
    const r = await b.get(`/api/employees/${ids[name]}/repositories`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return (r.body as EmployeeRepositories).repositories;
  };
  const syncsOf = (name: string) => sandbox.repositoryCalls.filter((c) => c.op === "sync" && c.sandboxId === sandboxes[name]);
  const held = async (name: string): Promise<string> => {
    const r = await b.get(`/api/employees/${ids[name]}/access`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const e = (r.body as EmployeeAccess).effective.find((x) => x.kind === "repository" && x.resourceId === repository.id);
    return e === undefined ? "none" : `${e.mode}:${e.decidedBy}`;
  };
  const pendingReviews = async (): Promise<PendingReviews> => {
    const r = await b.get("/api/reviews/pending");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body as PendingReviews;
  };
  // The reviews a mission's hand-ins wait for: [producer, reviewer, revision, standing].
  const reviewsOf = (p: PendingReviews, missionId: string): string[] =>
    p.reviews
      .filter((r: PendingReview) => r.missionId === missionId)
      .map((r) => `${r.producer.name}:${r.reviewer.kind === "employee" ? r.reviewer.name : "owner"}:${r.handoff?.revision ?? "-"}:${r.status.code}`)
      .sort();

  before(async () => {
    // The upstream: a repository of the source's own (the operator names it as GitHub's place: ORBIT_WEB_GITHUB_URL).
    remotes = mkdtempSync(join(tmpdir(), "orbit-web-remotes-"));
    const work = join(remotes, "work");
    const bare = join(remotes, "octo", "sum-fixture.git");
    mkdirSync(join(remotes, "octo"), { recursive: true });
    fixtureRepositoryAt(work);
    gitOut(remotes, "clone", "-q", "--bare", work, bare);
    upstream0 = gitOut(bare, "rev-parse", "main");
    // A default deployment: no runtime security backend on the allocator either.
    sandbox.runtimeBackend = "disabled";
    h = await start();
    sandbox.cli.on(program("claude"), {
      spawn: scriptedEmployee(async (t: ToolCaller) => {
        const p = t.prompt;
        const assignmentId = sandbox.attemptOfRun(t.bridge.token)?.spec.assignmentId ?? "";
        const clone = sandbox.clonePath(assignmentId, LEAF);
        const there = existsSync(join(clone, ".git"));
        const look = (tag: string) => seen.push({ tag, assignmentId, head: there ? gitOut(clone, "rev-parse", "HEAD") : null, files: there ? readdirSync(clone).filter((f) => f !== ".git").sort() : [], config: there ? readFileSync(join(clone, ".git", "config"), "utf8") : null });
        // ---- Engineering's manager reviewing its team: every part handed in is accepted (by its digest); once none
        // is still being worked on, the whole is integrated and handed in.
        if (p.includes("The parts you gave your team")) {
          const lines = unitLines(p);
          for (const l of lines.filter((x) => x.includes("awaiting acceptance"))) {
            const r = await t.call("review_unit", { part: (/^- ([a-d]):/.exec(l) as RegExpExecArray)[1], decision: "accept", digest: digestOf(l) });
            if (r.isError) problems.push(r.text);
          }
          if (lines.some((l) => !l.includes("awaiting acceptance") && !l.includes(", completed"))) return;
          await t.call("write_file", { path: "/output/report.md", content: "# Report\nIntegrated the parts.\n" });
          await t.call("submit_handoff", { summary: "Integrated the parts." });
          return;
        }
        // ---- A member's part: `a` commits its notes to its clone of the repository and hands in at once; the others
        // wait at their gate.
        const unit = /\[part:([a-d]):(m[0-9])\]/.exec(p);
        if (unit !== null) {
          const [, k, round] = unit as unknown as [string, string, string];
          look(`part:${k}:${round}`);
          if (k === "a") commits.set("NOTES", sandbox.commitInClone(assignmentId, LEAF, { "NOTES.md": "Notes by Engineering\n" }, "the notes"));
          else await gates.wait(`${k}:${round}`);
          await t.call("write_file", { path: `/output/${k}.md`, content: `# Part ${k}\n` });
          await t.call("submit_handoff", { summary: `Part ${k}.` });
          return;
        }
        // ---- Engineering's manager given the department's mission: splits it between two members, sharing the
        // mission's repository with each.
        const plan = /\[eng:(m[0-9])\]/.exec(p);
        if (plan !== null) {
          const round = plan[1] as string;
          const [first, second] = round === "m1" ? ["a", "b"] : ["c", "d"];
          const r = await t.call("delegate", {
            parts: [
              { key: first, employee: "Lan", title: `Part ${first}`, goal: `[part:${first}:${round}] Work on the repository.`, deliverables: [`${first}.md`], share_repositories: true },
              { key: second, employee: "Hoa", title: `Part ${second}`, goal: `[part:${second}:${round}] Work on the repository.`, deliverables: [`${second}.md`], share_repositories: true },
            ],
          });
          if (r.isError) problems.push(r.text);
          return;
        }
        // ---- Anybody's own mission: one report, handed in (what its clone holds, looked at first).
        look(/\[own:(m[0-9])\]/.exec(p)?.[1] ?? "own");
        await t.call("write_file", { path: "/output/report.md", content: "# Report\nDone.\n" });
        await t.call("submit_handoff", { summary: "Done." });
      }),
    });
  });

  after(async () => {
    await h?.close();
    sandbox.disposeRepositories();
    rmSync(remotes, { recursive: true, force: true });
  });

  test("an empty database and a clean data directory: every migration applied by the start, nothing of anybody's -- and a person sets up the first administrator from the code the terminal prints", async () => {
    const applied = (await h.sql("SELECT version FROM orbit.schema_migrations ORDER BY version")).map((r) => Number(r.version));
    assert.deepEqual(applied, MIGRATIONS.map((m) => m.version).sort((x, y) => x - y), "every migration this build carries, and only those");
    assert.equal((await h.sql("SELECT count(*)::int AS n FROM accounts WHERE kind = 'customer'"))[0]?.n, 0);
    assert.equal((await h.sql("SELECT count(*)::int AS n FROM workforce.employees"))[0]?.n, 0);
    const store = h.app.get(ArtifactStore).root;
    assert.deepEqual(existsSync(store) ? readdirSync(store) : [], [], "the artifact store holds nobody's bytes");
    assert.equal(((await h.anonymous.get("/api/auth/status")).body as AuthStatus).state, "setup_required");

    const printed = run("owner", "setup-code");
    assert.equal(printed.status, 0, printed.stderr);
    const browser = browserAt(h.url);
    const made = await browser.send("POST", "/api/auth/setup", { ...ADMIN, code: codeIn(printed.stdout) });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    const status = made.body as AuthStatus;
    assert.deepEqual([status.state, status.user?.username, status.account?.companyName], ["signed_in", ADMIN.username, ADMIN.companyName]);
    accountId = status.account?.orbitId as string;
    // ... and signs in with the password just chosen, as the page does next.
    b = await h.signIn(ADMIN.username, ADMIN.password);
    connection = await h.connect(b, { orbitPlugin: false });
    assert.equal(connection.auth, "connected");
  });

  test("the company: its office, two departments that say what they are responsible for, a manager, and members hired into them", async () => {
    assert.equal((await b.send("POST", "/api/office/setup", { name: ADMIN.companyName })).status, 200);
    const said = { Engineering: "Builds and maintains the product's code.", Finance: "Keeps the books and pays the invoices." };
    for (const [name, responsibilities] of Object.entries(said)) {
      const made = await b.send("POST", "/api/office/departments", { name });
      assert.equal(made.status, 201, JSON.stringify(made.body));
      const d = made.body as Department;
      const set = await b.send("PATCH", `/api/office/departments/${d.id}`, { responsibilities }, ifMatch(d.version));
      assert.equal(set.status, 200, JSON.stringify(set.body));
      dept[name] = set.body as Department;
    }
    const eng = dept.Engineering as Department;
    for (const name of ["Mai", "Lan", "Hoa"]) await hire(name, eng.id);
    await hire("Binh", (dept.Finance as Department).id);
    const appointed = await b.send("POST", "/api/office/appointments", { role: "manager", departmentId: eng.id, employeeId: ids.Mai, reason: "leads Engineering" });
    assert.equal(appointed.status, 201, JSON.stringify(appointed.body));
    const roster = (await b.get("/api/office/roster")).body as { departments: Department[] };
    const read = (name: string) => roster.departments.find((d) => d.name === name) as Department;
    assert.deepEqual([read("Engineering").responsibilities, read("Engineering").manager?.employeeId, read("Engineering").members], [said.Engineering, ids.Mai, 3]);
    assert.deepEqual([read("Finance").responsibilities, read("Finance").manager, read("Finance").members], [said.Finance, null, 1]);
  });

  test("access is configured once: registering opens company access by default; narrowing company default lets Engineering keep READ_ONLY while Finance holds nothing", async () => {
    const registered = await b.send("POST", "/api/company/repositories", { source: "github", id: REPOSITORY });
    assert.equal(registered.status, 201, JSON.stringify(registered.body));
    repository = registered.body as RepositoryCatalogEntry;
    for (const name of ["Mai", "Lan", "Hoa", "Binh"]) assert.equal(await held(name), "READ_WRITE:company_default", `${name}: registering opens company default`);
    assert.equal((await b.send("PUT", "/api/company/access", { rules: [{ kind: "repository", resourceId: repository.id, mode: "NO_ACCESS" }] })).status, 200);
    for (const name of ["Mai", "Lan", "Hoa", "Binh"]) assert.equal(await held(name), "NO_ACCESS:company_default", `${name}: company narrowed default`);
    const set = await b.send("PUT", `/api/departments/${dept.Engineering?.id}/access`, { rules: [{ kind: "repository", resourceId: repository.id, mode: "READ_ONLY" }] });
    assert.equal(set.status, 200, JSON.stringify(set.body));
    for (const name of ["Mai", "Lan", "Hoa"]) assert.equal(await held(name), "READ_ONLY:department", `${name} inherits Engineering's`);
    assert.equal(await held("Binh"), "NO_ACCESS:company_default");
    const refused = await give("[own:m0] Read the repository.", { kind: "employee", employeeId: ids.Binh }, true);
    assert.deepEqual([refused.status, codeOf(refused)], [403, "repository_not_granted"]);
  });

  test("the first mission, given to Engineering: its manager reviews a part the moment it is handed in -- the other still being worked on -- and every acceptance becomes a record, published once verified", async () => {
    const id = await given("[eng:m1] Improve the sum module.", { kind: "department", departmentId: dept.Engineering?.id }, true);
    missions.m1 = id;
    // a is handed in at once and reviewed while b is still being worked on.
    const m = await until(id, (x) => part(x, "a")?.state === "COMPLETED");
    assert.deepEqual(problems, []);
    assert.equal(part(m, "b")?.state, "RUNNING", "b never held a's review back");
    assert.equal(root(m).employeeName, "Mai", "the department's mission went to its manager");
    assert.deepEqual(await runsOf(root(m).id), ["work:NEW_WORK", "review:REVIEW"], "the manager's review ran as a review");
    gates.release("b:m1");
    await accept(id);
    // The manager's acceptance of each part is Engineering's record; the owner's acceptance of the whole is the
    // company's, and Engineering's as its producer's.
    const rs = await published(id, 4);
    assert.deepEqual(shapeOf(rs), ["company:-:owner:root", "department:Engineering:manager:a", "department:Engineering:manager:b", "department:Engineering:owner:root"]);
    for (const r of rs) await verifiedDownload(r.id);
    firstRecords = rs;
    // The part that committed to the repository: its accepted work promoted into Lan's managed copy, on the upstream's
    // own history -- and Hoa's copy is Hoa's, holding none of it.
    const notes = commits.get("NOTES") as string;
    assert.equal((seen.find((s) => s.tag === "part:a:m1") as Seen).head, upstream0, "the clone started from the upstream's own commit");
    const lan = await eventually(async () => (await copies("Lan"))[0], (c) => c?.versions.length === 1, 20_000);
    assert.deepEqual([lan?.state, lan?.upstreamRevision, lan?.localRevision, lan?.ahead], ["LOCAL_CHANGES", upstream0, notes, 1]);
    const hoa = (await copies("Hoa"))[0] as ManagedRepository;
    assert.deepEqual([hoa.state, hoa.localRevision, hoa.versions.length], ["READY", upstream0, 0]);
    assert.notEqual(sandbox.managedRepository(sandboxes.Lan as string, repository.id), sandbox.managedRepository(sandboxes.Hoa as string, repository.id));
    // Nothing of the source's sign-in in any clone.
    for (const s of seen.filter((x) => x.config !== null)) assert.doesNotMatch(s.config as string, /credential|github|https?:|file:\/\/|helper/i);
    await quiet();
  });

  test("a second mission reuses the member's copy: nothing is carried while the upstream has not moved, and its work tree holds the work Engineering accepted", async () => {
    const before = syncsOf("Lan").length;
    const id = await given("[own:m2] Read the notes again.", { kind: "employee", employeeId: ids.Lan }, true);
    missions.m2 = id;
    await accept(id);
    const s = seen.find((x) => x.tag === "m2") as Seen;
    assert.equal(s.head, commits.get("NOTES"));
    assert.ok(s.files.includes("NOTES.md"), JSON.stringify(s.files));
    assert.deepEqual(syncsOf("Lan").slice(before).map((c) => c.packBytes), [0], "an unchanged upstream: nothing carried");
    assert.deepEqual(shapeOf(await published(id, 2)), ["company:-:owner:root", "department:Engineering:owner:root"]);
    const used = await h.sql("SELECT used_mib FROM workforce.storage_usage WHERE account_id = $1 AND category = 'repositories' AND owner_ref = $2", [accountId, ids.Lan]);
    assert.ok(used.length === 1 && Number(used[0]?.used_mib) >= 0, "the copy's storage is accounted to its employee");
    await quiet();
  });

  test("Orbit Web stops with a review waiting for its paused lead and a publication that cannot read its file -- nothing running -- and starts again on the same database and data directory with all of it as it was", async () => {
    // A third mission to Engineering: both parts handed in while their manager is paused.
    const id = await given("[eng:m3] Tidy the module.", { kind: "department", departmentId: dept.Engineering?.id }, true);
    missions.m3 = id;
    const m = await until(id, (x) => part(x, "c")?.state === "RUNNING" && part(x, "d")?.state === "RUNNING" && root(x).state === "WAITING_FOR_SUBORDINATES");
    const paused = await b.send("POST", `/api/assignments/${root(m).id}/pause`, { reason: "the owner holds it over the restart" }, ifMatch(root(m).version));
    assert.equal(paused.status, 200, JSON.stringify(paused.body));
    await until(id, (x) => root(x).state === "PAUSED");
    gates.release("c:m3");
    gates.release("d:m3");
    await until(id, (x) => part(x, "c")?.state === "AWAITING_ACCEPTANCE" && part(x, "d")?.state === "AWAITING_ACCEPTANCE");
    await h.app.get(EventDispatcher).drained();
    assert.deepEqual(reviewsOf(await pendingReviews(), id), ["Hoa:Mai:1:lead_paused", "Lan:Mai:1:lead_paused"]);

    // Finance's report, accepted while its file cannot be read: accepted at once, its publication tried and waiting.
    const report = await given("[own:m4] Total the invoices.", { kind: "employee", employeeId: ids.Binh }, false);
    missions.m4 = report;
    const handedIn = await until(report, (x) => root(x).state === "AWAITING_ACCEPTANCE");
    const handed = handedIn.handoffs.filter((x) => x.assignmentId === root(handedIn).id).at(-1);
    assert.ok(handed !== undefined);
    const art = (await h.sql("SELECT sha256 FROM workforce.artifacts WHERE account_id = $1 AND handoff_id = $2", [accountId, handed.id]))[0];
    const sha = String(art?.sha256);
    const blob = join(h.app.get(ArtifactStore).root, accountId, "objects", sha.slice(0, 2), sha);
    renameSync(blob, `${blob}.away`);
    await accept(report);
    const waiting = await eventually(() => h.sql("SELECT r.id, r.publication, r.attempts, r.last_error, j.state FROM records.documents r JOIN workforce.jobs j ON j.account_id = r.account_id AND j.kind = 'records.publish' AND j.payload->>'recordId' = r.id::text WHERE r.account_id = $1 AND r.mission_id = $2", [accountId, report]), (rows) => rows.length === 2 && rows.every((r) => Number(r.attempts) >= 1 && r.state === "retry_wait"), 30_000);
    assert.ok(waiting.every((r) => r.publication === "pending" && /missing from the artifact store/.test(String(r.last_error))), JSON.stringify(waiting));
    await quiet();

    // The stop: the allocator and its volumes stay (the same provider), Orbit Web goes; its file comes back meanwhile.
    const kept = { dataDir: h.dataDir, database: h.database };
    await h.close(true);
    renameSync(`${blob}.away`, blob);
    h = await start(kept);
    b = await h.signIn(ADMIN.username, ADMIN.password);

    // The records are as they were: the same ones, published, their bytes still matching their hashes.
    const again = await recordsOf(missions.m1 as string);
    assert.deepEqual(again.map((r) => [r.id, r.publication.state]).sort(), firstRecords.map((r) => [r.id, "published"]).sort());
    for (const r of again) await verifiedDownload(r.id);
    // The review still waits for its paused lead, its hand-ins and their revisions as they were.
    assert.deepEqual(reviewsOf(await pendingReviews(), id), ["Hoa:Mai:1:lead_paused", "Lan:Mai:1:lead_paused"]);
  });

  test("after the restart: the interrupted publication completes once its file is back, the resumed lead reviews what came while it was paused, the copy is reused again, and every audit chain holds", async () => {
    // The publication's next try (its backoff spent): it reads the file back, verifies it, and publishes.
    await h.sql("UPDATE workforce.jobs SET run_at = now() WHERE account_id = $1 AND kind = 'records.publish' AND state = 'retry_wait'", [accountId]);
    const finance = await published(missions.m4 as string, 2);
    assert.deepEqual(shapeOf(finance), ["company:-:owner:root", "department:Finance:owner:root"]);
    // The try that could not read the file stays counted (a record counts the tries that did not publish it); its
    // error does not stay. One job per record, and each ended done.
    assert.ok(finance.every((r) => r.publication.lastError === null && r.publication.attempts >= 1 && r.publication.publishedAt !== null), JSON.stringify(finance.map((r) => r.publication)));
    const jobs = await eventually(() => h.sql("SELECT state FROM workforce.jobs WHERE account_id = $1 AND kind = 'records.publish' AND payload->>'recordId' = ANY($2)", [accountId, finance.map((r) => r.id)]), (js) => js.every((j) => j.state !== "leased"));
    assert.deepEqual(jobs.map((j) => String(j.state)), ["done", "done"]);
    for (const r of finance) await verifiedDownload(r.id);

    // The lead, resumed by the owner, reviews both hand-ins that came while it was paused and integrates.
    const id = missions.m3 as string;
    let m = await mission(id);
    const resumed = await b.send("POST", `/api/assignments/${root(m).id}/resume`, undefined, ifMatch(root(m).version));
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    m = await until(id, (x) => root(x).state === "AWAITING_ACCEPTANCE");
    assert.deepEqual([part(m, "c")?.state, part(m, "d")?.state], ["COMPLETED", "COMPLETED"]);
    assert.deepEqual(problems, []);
    assert.deepEqual(reviewsOf(await pendingReviews(), id), ["Mai:owner:1:owner_review"], "what waits now is the owner's own review of the whole");
    await accept(id);
    assert.deepEqual(shapeOf(await published(id, 4)), ["company:-:owner:root", "department:Engineering:manager:c", "department:Engineering:manager:d", "department:Engineering:owner:root"]);
    await quiet();

    // Lan's copy, across the restart: reused, nothing carried, the accepted work still there.
    const before = syncsOf("Lan").length;
    const own = await given("[own:m5] Read the notes once more.", { kind: "employee", employeeId: ids.Lan }, true);
    await accept(own);
    const s = seen.find((x) => x.tag === "m5") as Seen;
    assert.equal(s.head, commits.get("NOTES"));
    assert.deepEqual(syncsOf("Lan").slice(before).map((c) => c.packBytes), [0]);
    await quiet();

    // Every audit chain still holds, as the installation's terminal verifies it.
    const verified = run("verify-audit", `--account=${accountId}`);
    assert.equal(verified.status, 0, verified.stderr);
    assert.match(verified.stdout, /the chain holds/);
  });

  test("runtime security stayed off, as a default deployment has it: the account's policy is disabled, no attempt was protected or refused for it, and the host runs no backend", async () => {
    const o = (await b.get("/api/governance/runtime-security")).body as RuntimeSecurityOverview;
    assert.deepEqual([o.effective.mode, o.host.backend], ["disabled", "disabled"]);
    const runs = await h.sql("SELECT state, sandbox->'protection'->>'mode' AS mode, sandbox->'protection'->>'state' AS protection FROM workforce.runs WHERE account_id = $1", [accountId]);
    assert.ok(runs.length > 0);
    assert.deepEqual([...new Set(runs.map((r) => `${String(r.mode)}:${String(r.protection)}`))], ["disabled:UNREGISTERED"]);
    assert.equal(runs.filter((r) => r.state === "failed").length, 0, "nothing refused for want of a protection");
  });
});
