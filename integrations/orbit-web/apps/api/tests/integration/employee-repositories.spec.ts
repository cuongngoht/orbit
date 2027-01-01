// AN EMPLOYEE'S MANAGED REPOSITORIES (P13), through the real API against a real upstream (a bare repository the
// operator named as GitHub's place: ORBIT_WEB_GITHUB_URL=file://…). An employee keeps its own copy of a repository its
// work brings in, across its missions: made once from the upstream's own commits, synced by carrying only what it lacks
// (nothing while the upstream has not moved), cloned into each attempt's work tree, and given only the work a reviewer
// ACCEPTED -- never work that was cancelled, never anything pushed. A conflicting upstream is said, nothing overwritten. A
// copy its employee may no longer read is quarantined: never synced or brought in again, its bytes kept until a person
// removes them. An employee that leaves keeps its copies archived. A temporary assistant keeps a copy of its own, never
// its lead's, and holds it only while its lead may read it too; it goes with the assistant. Nothing of the source's
// sign-in reaches the sandbox. The control plane keeps one commit of the upstream's history here
// (ORBIT_WEB_REPOSITORY_DEPTH=1): every move of the upstream reaches past it, and the accepted work must still stand on
// the upstream's history -- the mirror is fetched deeper, as far as that takes, and no further.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { DEFAULT_PRESETS, type Department, type EmployeeDetail, type EmployeeRepositories, type ManagedRepository, type MissionAccepted, type MissionDetail, type RepositoryCatalogEntry, type RuntimeConnection } from "@orbit-web/contracts";
import { AttemptInputs } from "../../src/contexts/execution/application/attempt-inputs.js";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { program } from "../../src/testing/fake-process.js";
import { FakeSandboxProvider, scriptedEmployee, type ToolCaller } from "../../src/testing/fake-sandbox.js";
import { eventually, fixtureRepositoryAt, REPOSITORY, startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

const FAST = { ORBIT_WEB_SANDBOX_HOST: "127.0.0.1", ORBIT_WEB_WORKER_TICK_MS: "100", ORBIT_WEB_RUN_HEARTBEAT_MS: "300", ORBIT_WEB_RECOVERY_SWEEP_MS: "500", ORBIT_WEB_RUN_LEASE_MS: "2000", ORBIT_WEB_STOP_GRACE_MS: "300" };
const LEAF = "sum-fixture";
const ENV = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const gitOut = (dir: string, ...args: string[]): string => {
  const r = spawnSync("git", ["-c", "user.name=Upstream Dev", "-c", "user.email=dev@upstream.example", "-c", "core.hooksPath=/dev/null", ...args], { cwd: dir, encoding: "utf8", env: ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
const short = (sha: string): string => sha.slice(0, 12);

// What one attempt found in its work tree when it started.
interface Seen {
  tag: string;
  assignmentId: string;
  mounts: string[];
  head: string | null;
  upstream: string | null;
  files: string[];
  remote: string | null;
  // The copy its clone borrows objects from (objects/info/alternates).
  alternates: string | null;
}

describe("an employee's managed repositories", () => {
  let h: Harness;
  let b: Browser;
  let connection: RuntimeConnection;
  let nam: EmployeeDetail;
  let repository: RepositoryCatalogEntry;
  let remotes: string;
  let work: string;
  let bare: string;
  let upstream0 = "";
  const sandbox = new FakeSandboxProvider();
  const prompts: string[] = [];
  const seen: Seen[] = [];
  const commits = new Map<string, string>();
  // Every repository operation's and attempt's arguments as the sandbox provider was handed them (a pack by its head).
  const handed: string[] = [];
  // What a lead's `delegate` answered.
  const delegated: string[] = [];

  const syncs = () => sandbox.repositoryCalls.filter((c) => c.op === "sync");
  const managed = (): string => sandbox.managedRepository(nam.sandbox.id as string, repository.id);
  const copies = async (employeeId = nam.id): Promise<EmployeeRepositories> => {
    const r = await b.get(`/api/employees/${employeeId}/repositories`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body as EmployeeRepositories;
  };
  const line = async (employeeId = nam.id): Promise<ManagedRepository> => (await copies(employeeId)).repositories[0] as ManagedRepository;
  // The depths the control plane fetched the upstream at, from its `from`th process call on.
  const fetchedAt = (from: number): string[] => h.fake.calls.slice(from).filter((c) => c.args.includes("fetch") && c.args.includes(`file://${remotes}/octo/sum-fixture.git`)).map((c) => c.args.find((a) => a.startsWith("--depth=")) ?? "no depth");
  // The upstream moved: a commit of its own, pushed to the bare repository the source names.
  const pushUpstream = (files: Record<string, string>, message: string): string => {
    for (const [p, c] of Object.entries(files)) writeFileSync(join(work, p), c);
    gitOut(work, "add", "-A");
    gitOut(work, "commit", "-q", "-m", message);
    gitOut(work, "push", "-q", bare, "main");
    return gitOut(bare, "rev-parse", "main");
  };
  const give = async (goal: string, target: EmployeeDetail = nam): Promise<string> => {
    const r = await b.send("POST", "/api/missions", { title: goal, goal, targetEmployeeId: target.id, whenBusy: "enqueue", repositories: [{ source: "github", id: REPOSITORY }], deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: [] }, { "Idempotency-Key": `k-${goal.replace(/[^A-Za-z0-9]/g, "-")}` });
    assert.ok(r.status === 201 || r.status === 202, JSON.stringify(r.body));
    return (r.body as MissionAccepted).missionId;
  };
  const handedIn = (missionId: string) => eventually(async () => (await b.get(`/api/missions/${missionId}`)).body as MissionDetail, (m) => m.handoffs.length === 1 && m.assignments[0]?.state === "AWAITING_ACCEPTANCE", 20_000);
  const accept = async (missionId: string): Promise<void> => {
    const m = await handedIn(missionId);
    const root = m.assignments[0] as MissionDetail["assignments"][number];
    const r = await b.send("POST", `/api/assignments/${root.id}/accept`, { handoffDigest: m.handoffs.at(-1)?.digest }, { "if-match": `"${root.version}"` });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  };
  const setOwn = async (employeeId: string, mode: string): Promise<void> => {
    const r = await b.send("PUT", `/api/employees/${employeeId}/access`, { rules: [{ kind: "repository", resourceId: repository.id, mode }] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  };
  const hire = async (name: string, place: { departmentId?: string; maxAssistants?: number } = {}): Promise<EmployeeDetail> => {
    const model = connection.catalog.models[0] as { id: string; efforts: string[] };
    const hired = await b.send("POST", "/api/employees", {
      name,
      ...(place.departmentId !== undefined ? { departmentId: place.departmentId } : {}),
      profile: { title: "Developer", duties: "Works on the code.", instructions: "", skills: [], languages: ["en"], knowledge: [], execution: { runtime: "claude", connectionId: connection.id, model: model.id, effort: model.efforts[0] ?? null, webSearch: false, orbitPlugin: false }, handoffStandard: "A summary.", reportingRule: "Say what was done.", canDelegate: false, maxAssistants: place.maxAssistants ?? 0, canHirePermanent: false },
      resources: DEFAULT_PRESETS[0]?.profile,
      skipProbation: true,
      skipReason: "a test employee",
    });
    assert.equal(hired.status, 201, JSON.stringify(hired.body));
    return eventually(async () => (await b.get(`/api/employees/${(hired.body as EmployeeDetail).id}`)).body as EmployeeDetail, (d) => d.sandbox.state === "READY");
  };
  const audited = async (): Promise<{ transition: string; before: string | null; after: string | null; employee: string }[]> =>
    (await h.sql("SELECT data->>'transition' AS transition, data->>'before' AS before, data->>'after' AS after, data->>'employeeId' AS employee FROM governance.audit_events WHERE account_id = $1 AND event_type = 'office.repository.changed' ORDER BY seq", [h.accountId as string])).map((r) => ({ transition: String(r.transition), before: r.before === null ? null : String(r.before), after: r.after === null ? null : String(r.after), employee: String(r.employee) }));

  before(async () => {
    // The upstream: a repository of the source's own, its history real (its commits, its author).
    remotes = mkdtempSync(join(tmpdir(), "orbit-web-remotes-"));
    work = join(remotes, "work");
    bare = join(remotes, "octo", "sum-fixture.git");
    mkdirSync(join(remotes, "octo"), { recursive: true });
    fixtureRepositoryAt(work);
    gitOut(remotes, "clone", "-q", "--bare", work, bare);
    upstream0 = gitOut(bare, "rev-parse", "main");

    h = await startHarness({ overrides: [[SANDBOX_PROVIDER, sandbox]], env: { ...FAST, ORBIT_WEB_GITHUB_URL: `file://${remotes}`, ORBIT_WEB_REPOSITORY_DEPTH: "1" } });
    sandbox.readInput = (p) => h.app.get(AttemptInputs).read(p);
    b = h.owner as Browser;
    assert.equal((await b.send("POST", "/api/office/setup", { name: "Repositories office" })).status, 200);

    // Every call the provider is handed, as it was handed (a pack by its first bytes and its size).
    const provider = sandbox as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
    for (const op of ["syncRepository", "cloneRepositories", "promoteRepository", "removeRepository", "startAttempt", "prepareWorkspace"]) {
      const real = (provider[op] as (...a: unknown[]) => Promise<unknown>).bind(sandbox);
      provider[op] = (...a: unknown[]) => {
        handed.push(JSON.stringify(a.map((x) => (op === "syncRepository" && typeof x === "object" && x !== null && "pack" in x ? { ...x, pack: `${(x as { pack: Buffer }).pack.subarray(0, 4).toString("latin1")}:${(x as { pack: Buffer }).pack.length}` } : x))));
        return real(...a);
      };
    }

    connection = ((await b.get("/api/connections")).body as { connections: RuntimeConnection[] }).connections.find((c) => c.runtime === "claude" && c.auth === "connected") as RuntimeConnection;
    // An employee: reads what its work tree holds when it starts; `[commit:<name>]` commits <name>.md in its clone. A lead
    // (`[engage:lead]`) engages an assistant for its mission, sharing the mission's repositories with its part, and waits
    // for it; the assistant (`[assistant:help]`) reads its clone until it is stopped.
    sandbox.cli.on(program("claude"), {
      spawn: scriptedEmployee(async (t: ToolCaller) => {
        prompts.push(t.prompt);
        const running = sandbox.attemptOfRun(t.bridge.token);
        const assignmentId = running?.spec.assignmentId ?? "";
        const tag = /\[(commit|read):([A-Za-z-]+)\]/.exec(t.prompt);
        const assistant = t.prompt.includes("[assistant:help]") && !t.prompt.includes("The parts you gave your team");
        const lead = !assistant && t.prompt.includes("[engage:lead]");
        const clone = sandbox.clonePath(assignmentId, LEAF);
        const there = existsSync(join(clone, ".git"));
        seen.push({
          tag: assistant ? "help" : lead ? "lead" : (tag?.[2] ?? ""),
          assignmentId,
          mounts: (running?.spec.repositories ?? []).map((r) => r.leaf),
          head: there ? gitOut(clone, "rev-parse", "HEAD") : null,
          upstream: there ? gitOut(clone, "rev-parse", "upstream/main") : null,
          files: there ? readdirSync(clone).filter((n) => n !== ".git").sort() : [],
          remote: there ? readFileSync(join(clone, ".git", "config"), "utf8") : null,
          alternates: there ? readFileSync(join(clone, ".git", "objects", "info", "alternates"), "utf8").trim() : null,
        });
        if (assistant) {
          for (let i = 0; i < 1200 && t.child.signals.length === 0; i += 1) {
            await t.call("list_files", { path: "/work" });
            await sleep(25);
          }
          return;
        }
        if (lead) {
          if (!t.prompt.includes("The parts you gave your team")) delegated.push((await t.call("delegate", { parts: [{ key: "help", hire: { name: "Tam", title: "Assistant", duties: "Tam helps with this mission.", skills: ["writing"], languages: ["en"] }, title: "Help", goal: "[assistant:help] Help with the repository.", deliverables: ["help.md"], share_repositories: true }] })).text);
          return;
        }
        if (tag?.[1] === "commit") commits.set(tag[2] as string, sandbox.commitInClone(assignmentId, LEAF, { [`${tag[2]}.md`]: `${tag[2]} by its employee\n` }, `the employee's ${tag[2]}`));
        await t.call("write_file", { path: "/output/summary.md", content: "Done.\n" });
        await t.call("submit_handoff", { summary: "Done." });
      }),
    });
    nam = await hire("Nam");
    const registered = await b.send("POST", "/api/company/repositories", { source: "github", id: REPOSITORY });
    assert.equal(registered.status, 201, JSON.stringify(registered.body));
    repository = registered.body as RepositoryCatalogEntry;
    await setOwn(nam.id, "READ_ONLY");
  });
  after(async () => {
    await h?.close();
    sandbox.disposeRepositories();
    rmSync(remotes, { recursive: true, force: true });
  });

  test("first use: its copy is made from the upstream's own commits and cloned into the attempt's work tree -- nothing of the source's sign-in in the sandbox", async () => {
    assert.deepEqual((await copies()).repositories, [], "a hire holds no copy until work brings one in");
    const m = await give("[commit:NOTES] Write the notes");
    const detail = await handedIn(m);
    const run = detail.assignments[0]?.lastRun;
    assert.equal(run?.sandbox?.state, "attested", "managed repository mounts must be passed to attest so tool_plane_mounts succeeds");
    assert.equal(run?.sandbox?.shell, true, "shell must remain granted when managed repositories are mounted");
    const s = seen.at(-1) as Seen;
    assert.deepEqual([s.mounts, s.head, s.upstream], [[LEAF], upstream0, upstream0], "the upstream's own commit, never one Orbit made");
    assert.ok(s.files.includes("README.md") && s.files.includes("sum.mjs"), JSON.stringify(s.files));
    assert.match(prompts.at(-1) ?? "", new RegExp(`- /work/repos/${LEAF}: ${REPOSITORY} at main -- upstream ${short(upstream0)}, your local line ${short(upstream0)}: its local line is the upstream's\\.`));
    const l = await line();
    assert.deepEqual([l.repositoryId, l.source, l.fullName, l.branch, l.state, l.upstreamRevision, l.localRevision, l.ahead, l.behind, l.versions.length], [repository.id, "github", REPOSITORY, "main", "READY", upstream0, upstream0, 0, 0, 0]);
    assert.equal(l.authorization.mode, "READ_ONLY");
    assert.ok(l.storageBytes > 0 && l.lastSyncedAt !== null && l.lastError === null);
    assert.equal(l.provenance.firstAssignmentId, s.assignmentId);
    // One sync, of the upstream's history; the control plane fetched it into a mirror of its own, through the source.
    assert.equal(syncs().length, 1);
    assert.ok((syncs()[0]?.packObjects ?? 0) >= 3, "a commit, its tree and its files");
    const fetch = h.fake.calls.find((c) => c.args.includes("fetch") && c.args.includes(`file://${remotes}/octo/sum-fixture.git`));
    assert.ok(fetch !== undefined, "fetched by the control plane");
    assert.ok(fetch.cwd.startsWith(join(h.config.data.control, "repo-mirrors")), fetch.cwd);
    for (const flag of ["protocol.allow=never", "protocol.file.allow=always", "transfer.fsckObjects=true"]) assert.ok(fetch.args.includes(flag), flag);
    assert.ok(fetch.args.includes("--depth=1") && fetch.args.includes("--no-tags") && fetch.args.includes("--no-recurse-submodules"));
    assert.equal(fetch.env.GIT_CONFIG_KEY_0, "credential.https://github.com.helper", "the source's sign-in, on the control plane's side");
    // The clone names only the employee's own copy: no URL of the source, no credential.
    assert.match(s.remote ?? "", /\[remote "managed"\]/);
    assert.doesNotMatch(s.remote ?? "", /credential|github|https?:|file:\/\/|helper/i);
    // Nothing the provider was handed carries the source, its place or its sign-in; a sync carries git's own objects.
    assert.ok(handed.length > 0);
    for (const x of handed) {
      for (const secret of [h.config.data.github, remotes, "credential", "repo-mirrors", "GH_CONFIG_DIR", "gh auth"]) assert.equal(x.includes(secret), false, `${secret} in ${x.slice(0, 300)}`);
    }
    assert.ok(handed.some((x) => x.includes('"pack":"PACK:')), "a pack");
  });

  test("accepted work is promoted into the copy as a new version -- the upstream untouched, nothing pushed", async () => {
    const s = seen.at(-1) as Seen;
    const notes = commits.get("NOTES") as string;
    assert.ok(notes !== undefined);
    const m = (await h.sql("SELECT mission_id FROM workforce.assignments WHERE account_id = $1 AND id = $2", [h.accountId as string, s.assignmentId]))[0]?.mission_id as string;
    await accept(m);
    const l = await eventually(line, (x) => x.versions.length === 1, 20_000);
    assert.deepEqual([l.state, l.upstreamRevision, l.localRevision, l.ahead, l.behind], ["LOCAL_CHANGES", upstream0, notes, 1, 0]);
    assert.deepEqual(l.versions.map((v) => [v.version, v.assignmentId, v.missionId, v.commit, v.previous, v.local, v.upstream, v.how, v.handoffId !== null]), [[1, s.assignmentId, m, notes, upstream0, notes, upstream0, "fast-forward", true]]);
    assert.equal(gitOut(bare, "rev-parse", "main"), upstream0, "nothing pushed: a change reaches its source only as a pull request a person approves");
    assert.deepEqual([gitOut(managed(), "rev-parse", "refs/heads/main"), gitOut(managed(), "rev-parse", "refs/orbit/versions/1"), gitOut(managed(), "rev-parse", `refs/orbit/accepted/${s.assignmentId}`)], [notes, upstream0, notes]);
    assert.equal(gitOut(managed(), "log", "-1", "--format=%an", notes), "Nam", "committed as its employee");
    const promoted = (await audited()).filter((a) => a.transition === "promoted");
    assert.deepEqual(promoted.map((a) => [a.before, a.after]), [["READY", "LOCAL_CHANGES"]]);
  });

  test("a second mission reuses the copy: nothing is carried while the upstream has not moved, and its clone holds the accepted work", async () => {
    const before = syncs().length;
    const m = await give("[read:again] Read the notes again");
    await handedIn(m);
    const s = seen.at(-1) as Seen;
    const notes = commits.get("NOTES") as string;
    assert.deepEqual([s.head, s.upstream], [notes, upstream0]);
    assert.ok(s.files.includes("NOTES.md"), JSON.stringify(s.files));
    assert.deepEqual(syncs().slice(before).map((c) => [c.packBytes, c.packObjects]), [[0, 0]], "an unchanged upstream: nothing carried");
    assert.match(prompts.at(-1) ?? "", new RegExp(`your local line ${short(notes)}: it holds 1 accepted local commit\\(s\\) the upstream does not\\.`));
    await accept(m);
  });

  test("the upstream moved: a person syncs the copy now (no container runs for it), and only what it lacks is carried -- the accepted work still standing on the upstream's history", async () => {
    const notes = commits.get("NOTES") as string;
    const upstream1 = pushUpstream({ "CHANGELOG.md": "## 1.0.1\n" }, "a changelog");
    await eventually(async () => [...sandbox.attempts.values()].filter((a) => a.running && !a.removed).length, (n) => n === 0);
    // (What was accepted just before is taken into the copy beside everything else: until that is settled, somebody is at it.)
    await eventually(
      async () => h.sql("SELECT 1 AS at FROM workforce.employee_repositories WHERE account_id = $1 AND claim IS NOT NULL UNION ALL SELECT 1 FROM workforce.assignment_repositories WHERE account_id = $1 AND outcome IS NULL", [h.accountId as string]),
      (rows) => rows.length === 0,
    );
    const before = syncs().length;
    const calls = h.fake.calls.length;
    const r = await b.send("POST", `/api/employees/${nam.id}/repositories/${repository.id}/sync`, {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const l = (r.body as EmployeeRepositories).repositories[0] as ManagedRepository;
    assert.deepEqual([l.state, l.upstreamRevision, l.localRevision, l.ahead, l.behind], ["LOCAL_CHANGES", upstream1, notes, 1, 1], "the accepted work kept; the upstream's new commit beside it");
    assert.deepEqual(syncs().slice(before).map((c) => c.packObjects), [3], "one commit, its tree and its new file: nothing the copy holds");
    // The last commit alone would not reach the revision the accepted work stands on: fetched deeper, as far as it took.
    assert.deepEqual(fetchedAt(calls), ["--depth=1", "--depth=2"]);
    assert.equal(gitOut(managed(), "merge-base", notes, upstream1), upstream0, "one history: the accepted work and the upstream share its commit");
    assert.equal([...sandbox.attempts.values()].filter((a) => a.running && !a.removed).length, 0);
    const synced = (await audited()).filter((a) => a.transition === "synced");
    assert.deepEqual(synced.map((a) => a.after), ["LOCAL_CHANGES"]);
  });

  test("work that is not accepted is never promoted: a cancelled assignment's commits stay out of the copy", async () => {
    const notes = commits.get("NOTES") as string;
    const m = await give("[commit:cancelled] Work that will be cancelled");
    const detail = await handedIn(m);
    assert.match(prompts.at(-1) ?? "", /it holds 1 accepted local commit\(s\) the upstream does not, and the upstream has 1 new commit\(s\): merge `upstream\/main` when your work needs them/);
    const s = seen.at(-1) as Seen;
    assert.equal(s.head, notes);
    const root = detail.assignments[0] as MissionDetail["assignments"][number];
    assert.equal((await b.send("POST", `/api/assignments/${root.id}/cancel`, { reason: "not wanted" }, { "if-match": `"${root.version}"` })).status, 200);
    const decided = await eventually(async () => h.sql("SELECT outcome, reason FROM workforce.assignment_repositories WHERE account_id = $1 AND assignment_id = $2", [h.accountId as string, s.assignmentId]), (rows) => rows[0]?.outcome === "not_promoted", 20_000);
    assert.equal(decided[0]?.reason, "the assignment was cancelled: its work was not accepted");
    const l = await line();
    assert.deepEqual([l.localRevision, l.versions.length], [notes, 1]);
    assert.notEqual(spawnSync("git", ["--git-dir", managed(), "cat-file", "-e", commits.get("cancelled") as string], { env: ENV }).status, 0, "nothing of it reached the copy");
  });

  test("an upstream that does not merge with the accepted work: CONFLICTED, nothing overwritten, and the next attempt told what to do", async () => {
    const notes = commits.get("NOTES") as string;
    pushUpstream({ LICENSE: "MIT\n" }, "a license");
    const upstream2 = pushUpstream({ "NOTES.md": "the upstream's own notes\n" }, "the upstream's notes");
    const calls = h.fake.calls.length;
    const m = await give("[read:conflict] Look at the notes");
    await handedIn(m);
    // Two commits past the copy's upstream: fetched twice as deep, then four times, until its history reaches it.
    assert.deepEqual(fetchedAt(calls), ["--depth=1", "--depth=2", "--depth=4"]);
    assert.equal(gitOut(managed(), "merge-base", notes, upstream2), upstream0, "a conflict of the two lines' own changes, on one history");
    assert.match(prompts.at(-1) ?? "", /its accepted local commits and the upstream do not merge cleanly: nothing was overwritten -- merge `upstream\/main` into your branch yourself, resolve the conflicts and commit/);
    const s = seen.at(-1) as Seen;
    assert.deepEqual([s.head, s.upstream], [notes, upstream2], "its own line, and the upstream beside it to merge");
    const l = await line();
    assert.deepEqual([l.state, l.upstreamRevision, l.localRevision, l.ahead, l.behind], ["CONFLICTED", upstream2, notes, 1, 3]);
    assert.equal(gitOut(managed(), "show", `${notes}:NOTES.md`), "NOTES by its employee", "the accepted work as it was");
    await accept(m);
  });

  test("a copy its employee may no longer read is quarantined: never synced or brought in again, its bytes kept", async () => {
    await setOwn(nam.id, "NO_ACCESS");
    const l = await eventually(line, (x) => x.state === "ACCESS_REVOKED");
    assert.ok(l.storageBytes > 0, "kept: nothing claims to erase what was already read");
    assert.ok(existsSync(managed()));
    const sync = await b.send("POST", `/api/employees/${nam.id}/repositories/${repository.id}/sync`, {});
    assert.equal(sync.status, 409, JSON.stringify(sync.body));
    assert.equal((sync.body as { error?: { code?: string } }).error?.code, "access_revoked");
    const refused = await b.send("POST", "/api/missions", { title: "Read it anyway", goal: "[read:refused] Read it anyway", targetEmployeeId: nam.id, whenBusy: "enqueue", repositories: [{ source: "github", id: REPOSITORY }], deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: [] }, { "Idempotency-Key": "k-read-anyway" });
    assert.equal(refused.status, 403, JSON.stringify(refused.body));
    assert.equal((refused.body as { error?: { code?: string } }).error?.code, "repository_not_granted");
    const revoked = (await audited()).filter((a) => a.transition === "revoked");
    assert.deepEqual(revoked.map((a) => [a.before, a.after]), [["CONFLICTED", "ACCESS_REVOKED"]]);
  });

  test("a person removes the quarantined copy: its bytes and its record gone, audited", async () => {
    // Once no work tree of its employee holds a clone of it (each went with its assignment).
    await eventually(async () => [...sandbox.cloned.keys()].length, (n) => n === 0, 20_000);
    const r = await b.send("DELETE", `/api/employees/${nam.id}/repositories/${repository.id}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual((r.body as EmployeeRepositories).repositories, []);
    assert.equal(existsSync(managed()), false);
    assert.equal(sandbox.repositoryCalls.filter((c) => c.op === "remove").length, 1);
    const removed = (await audited()).filter((a) => a.transition === "removed");
    assert.deepEqual(removed.map((a) => a.before), ["ACCESS_REVOKED"]);
    const used = await h.sql("SELECT used_mib FROM workforce.storage_usage WHERE account_id = $1 AND category = 'repositories' AND owner_ref = $2", [h.accountId as string, nam.id]);
    assert.deepEqual(used.map((u) => Number(u.used_mib)), [0]);
    // A person's removal is recorded as theirs.
    const recorded = await h.sql("SELECT principal_type FROM governance.audit_events WHERE account_id = $1 AND event_type = 'office.repository.changed' AND data->>'transition' = 'removed'", [h.accountId as string]);
    assert.notEqual(recorded[0]?.principal_type, "system");
  });

  test("an employee that leaves keeps its copies archived: never synced again", async () => {
    const linh = await hire("Linh");
    await setOwn(linh.id, "READ_ONLY");
    const m = await give("[read:linh] Read it for Linh", linh);
    await accept(m);
    assert.equal((await line(linh.id)).state, "READY");
    assert.equal((await copies(nam.id)).repositories.length, 0, "one employee's copy is never another's");
    await eventually(async () => (await h.sql("SELECT count(*)::int AS n FROM workforce.desk_publications WHERE account_id = $1 AND employee_id = $2 AND state = 'published'", [h.accountId as string, linh.id]))[0]?.n, (n) => Number(n) === 1, 20_000);
    const detail = (await b.get(`/api/employees/${linh.id}`)).body as EmployeeDetail;
    const left = await b.send("POST", `/api/employees/${linh.id}/employment`, { command: "archive", reason: "left the company" }, { "if-match": `"${detail.version}"` });
    assert.equal(left.status, 200, JSON.stringify(left.body));
    const l = await eventually(() => line(linh.id), (x) => x.state === "ARCHIVED");
    assert.ok(l.storageBytes > 0, "its copy kept, as its desk is");
    const sync = await b.send("POST", `/api/employees/${linh.id}/repositories/${repository.id}/sync`, {});
    assert.equal(sync.status, 409, JSON.stringify(sync.body));
    assert.equal((sync.body as { error?: { code?: string } }).error?.code, "employee_left");
    const archived = (await audited()).filter((a) => a.transition === "archived");
    assert.deepEqual(archived.map((a) => [a.employee, a.before]), [[linh.id, "READY"]]);
  });

  test("a temporary assistant keeps a copy of its own, bounded by its lead: what its lead may no longer read is quarantined for it too, and its copy goes with it", async () => {
    // Engineering reads the repository; its manager engages an assistant for a mission that brings it in.
    const made = await b.send("POST", "/api/office/departments", { name: "Engineering" });
    assert.ok(made.status === 200 || made.status === 201, JSON.stringify(made.body));
    const engineering = made.body as Department;
    const ruled = await b.send("PUT", `/api/departments/${engineering.id}/access`, { rules: [{ kind: "repository", resourceId: repository.id, mode: "READ_ONLY" }] });
    assert.equal(ruled.status, 200, JSON.stringify(ruled.body));
    const minh = await hire("Minh", { departmentId: engineering.id, maxAssistants: 1 });
    const appointed = await b.send("POST", "/api/office/appointments", { role: "manager", departmentId: engineering.id, employeeId: minh.id, reason: "Engineering's lead" });
    assert.equal(appointed.status, 201, JSON.stringify(appointed.body));
    const m = await give("[engage:lead] Write it with an assistant", minh);
    const s = (await eventually(async () => seen.find((x) => x.tag === "help"), (x) => x !== undefined, 60_000)) as Seen;
    assert.match(delegated.join(" "), /Gave 1 part\(s\) to your team.*Tam/s);
    const tamId = String((await h.sql("SELECT id FROM workforce.employees WHERE account_id = $1 AND mission_scope = $2 AND kind = 'assistant'", [h.accountId as string, m]))[0]?.id);
    const tam = (await b.get(`/api/employees/${tamId}`)).body as EmployeeDetail;
    // A copy of its own -- never its lead's -- made from the upstream, mounted and cloned into its work tree, its clone
    // borrowing objects from that copy alone.
    const own = sandbox.managedRepository(tam.sandbox.id as string, repository.id);
    const leads = sandbox.managedRepository(minh.sandbox.id as string, repository.id);
    assert.notEqual(own, leads);
    const synced = JSON.stringify(sandbox.repositoryCalls.filter((c) => c.op === "sync").map((c) => c.sandboxId));
    assert.ok(existsSync(own), `the assistant's own copy at ${own} (synced: ${synced})`);
    assert.ok(existsSync(leads), `its lead's own copy at ${leads} (synced: ${synced})`);
    assert.deepEqual([s.mounts, s.head, s.upstream, s.alternates], [[LEAF], gitOut(bare, "rev-parse", "main"), gitOut(bare, "rev-parse", "main"), join(own, "objects")]);
    const first = await line(tamId);
    assert.deepEqual([first.state, first.authorization.mode, (await line(minh.id)).state], ["READY", "READ_ONLY", "READY"]);
    // Its lead may no longer read it, so neither may the assistant: its copy quarantined at once (kept), its live attempt
    // stopped and its part blocked saying why -- though only the lead's own access was changed.
    await setOwn(minh.id, "NO_ACCESS");
    const quarantined = await eventually(() => line(tamId), (l) => l.state === "ACCESS_REVOKED", 20_000);
    assert.ok(quarantined.storageBytes > 0 && existsSync(own), "kept until a person removes it");
    assert.equal((await line(minh.id)).state, "ACCESS_REVOKED");
    const part = await eventually(async () => ((await b.get(`/api/missions/${m}`)).body as MissionDetail).assignments.find((a) => a.parentId !== null), (a) => a?.state === "BLOCKED", 20_000);
    assert.match(part?.reason ?? "", /no longer its to read/);
    // The mission ends: the assistant is released and its copy goes with its sandbox -- its line kept, archived.
    const detail = (await b.get(`/api/missions/${m}`)).body as MissionDetail;
    const root = detail.assignments.find((a) => a.parentId === null) as MissionDetail["assignments"][number];
    const cancelled = await b.send("POST", `/api/assignments/${root.id}/cancel`, { reason: "done with it" }, { "if-match": `"${root.version}"` });
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
    await eventually(async () => h.sql("SELECT state, storage_bytes FROM workforce.employee_repositories WHERE account_id = $1 AND employee_id = $2", [h.accountId as string, tamId]), (rows) => rows.length === 1 && rows[0]?.state === "ARCHIVED" && Number(rows[0]?.storage_bytes) === 0, 30_000);
    assert.equal(existsSync(own), false);
    assert.deepEqual(
      (await audited()).filter((a) => a.employee === tamId).map((a) => [a.transition, a.before]),
      [["cloned", "NOT_CLONED"], ["revoked", "READY"], ["archived", "ACCESS_REVOKED"], ["deleted", "ARCHIVED"]],
    );
  });
});
