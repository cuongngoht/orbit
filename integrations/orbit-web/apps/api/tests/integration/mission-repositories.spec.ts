// A MISSION'S REPOSITORIES, through the real API: work given to an employee may bring repositories the company registered
// and the employee may read (0.8.2: its department's access, or a person's exception for it) -- never another. Each
// attempt works in its employee's OWN managed copy of each (P13): synced from the upstream by Orbit Web, with the
// installation's sign-in on its own side (nothing of it reaches the sandbox), mounted read-only and cloned into the work
// tree -- the upstream's own commits, never a snapshot Orbit made.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { DEFAULT_PRESETS, type Department, type EmployeeAccess, type EmployeeDetail, type EmployeeRepositories, type MissionAccepted, type MissionDetail, type MissionTargetPreview, type RepositoryCatalogEntry, type RuntimeConnection } from "@orbit-web/contracts";
import { AttemptInputs } from "../../src/contexts/execution/application/attempt-inputs.js";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { AzureAuthService } from "../../src/modules/azure-auth/azure-auth.service.js";
import { program } from "../../src/testing/fake-process.js";
import { FakeSandboxProvider, scriptedEmployee, type ToolCaller } from "../../src/testing/fake-sandbox.js";
import { AZURE, AZURE_REPOSITORY, azureSignedIn, azureUpstreamPath, eventually, startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

const FULL_NAME = `${AZURE.organization}/${AZURE.project}/${AZURE.name}`;
const gitOut = (dir: string, ...args: string[]): string => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" }).stdout.trim();

const FAST = { ORBIT_WEB_SANDBOX_HOST: "127.0.0.1", ORBIT_WEB_WORKER_TICK_MS: "100", ORBIT_WEB_RUN_HEARTBEAT_MS: "300", ORBIT_WEB_RECOVERY_SWEEP_MS: "500", ORBIT_WEB_RUN_LEASE_MS: "2000", ORBIT_WEB_STOP_GRACE_MS: "300" };

describe("a mission's repositories", () => {
  let h: Harness;
  let b: Browser;
  let employee: EmployeeDetail;
  let repository: RepositoryCatalogEntry;
  const sandbox = new FakeSandboxProvider();
  const prompts: string[] = [];

  before(async () => {
    h = await startHarness({ overrides: [[SANDBOX_PROVIDER, sandbox]], env: FAST });
    sandbox.readInput = (p) => h.app.get(AttemptInputs).read(p);
    azureSignedIn(h.fake);
    b = h.owner as Browser;
    assert.equal((await b.send("POST", "/api/office/setup", { name: "Repository office" })).status, 200);
    const connection = ((await b.get("/api/connections")).body as { connections: RuntimeConnection[] }).connections.find((c) => c.runtime === "claude" && c.auth === "connected") as RuntimeConnection;
    const model = connection.catalog.models[0] as { id: string; efforts: string[] };
    sandbox.cli.on(program("claude"), {
      spawn: scriptedEmployee(async (t: ToolCaller) => {
        prompts.push(`${t.prompt}\n${t.args.join("\n")}`);
        await t.call("write_file", { path: "/output/summary.md", content: "Read.\n" });
        await t.call("submit_handoff", { summary: "Read the repository." });
      }),
    });
    const hired = await b.send("POST", "/api/employees", {
      name: "Nam",
      profile: { title: "Developer", duties: "Read the code.", instructions: "", skills: [], languages: ["en"], knowledge: [], execution: { runtime: "claude", connectionId: connection.id, model: model.id, effort: model.efforts[0] ?? null, webSearch: false, orbitPlugin: false }, handoffStandard: "A summary.", reportingRule: "Say what was read.", canDelegate: false, maxAssistants: 0, canHirePermanent: false },
      resources: DEFAULT_PRESETS[0]?.profile,
      skipProbation: true,
      skipReason: "a test employee",
    });
    assert.equal(hired.status, 201, JSON.stringify(hired.body));
    employee = await eventually(async () => (await b.get(`/api/employees/${(hired.body as EmployeeDetail).id}`)).body as EmployeeDetail, (d) => d.sandbox.state === "READY");
  });
  after(async () => {
    await h?.close();
    sandbox.disposeRepositories();
  });

  const give = (goal: string, repositories: unknown) =>
    b.send("POST", "/api/missions", { title: goal, goal, targetEmployeeId: employee.id, whenBusy: "enqueue", repositories, deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: [] }, { "Idempotency-Key": `k-${goal.replace(/[^A-Za-z0-9]/g, "-")}` });

  // The employee's own setting of the registered repository (a person's exception or restriction).
  const setOwn = async (mode: string): Promise<void> => {
    const r = await b.send("PUT", `/api/employees/${employee.id}/access`, { rules: [{ kind: "repository", resourceId: repository.id, mode }] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  };
  // What a person is offered before giving it the work (GET /api/missions/target).
  const preview = async (): Promise<MissionTargetPreview> => (await b.get(`/api/missions/target?kind=employee&employeeId=${employee.id}`)).body as MissionTargetPreview;

  test("a repository the company has not registered, or one the employee may not read, is refused when work is given -- a hire holds nothing by itself", async () => {
    const unregistered = await give("Read the unregistered web app", [{ source: "azure", id: AZURE_REPOSITORY }]);
    assert.equal(unregistered.status, 403, JSON.stringify(unregistered.body));
    assert.equal((unregistered.body as { error?: { code?: string } }).error?.code, "repository_not_registered");
    const registered = await b.send("POST", "/api/company/repositories", { source: "azure", id: AZURE_REPOSITORY });
    assert.equal(registered.status, 201, JSON.stringify(registered.body));
    repository = registered.body as RepositoryCatalogEntry;
    // Registering opens it to the whole company; the owner closes the company's default, and the hire holds nothing.
    const closed = await b.send("PUT", "/api/company/access", { rules: [{ kind: "repository", resourceId: repository.id, mode: "NO_ACCESS" }] });
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
    const r = await give("Read the web app", [{ source: "azure", id: AZURE_REPOSITORY }]);
    assert.equal(r.status, 403, JSON.stringify(r.body));
    assert.equal((r.body as { error?: { code?: string } }).error?.code, "repository_not_granted");
    assert.match(JSON.stringify(r.body), /This employee may not read Fabrikam\/Fiber\/Web at main/);
    // What the person is offered before giving the work is what giving it would hold it to: nothing yet.
    assert.deepEqual((await preview()).repositories, []);
  });

  test("a readable repository reaches the attempt as its employee's own managed copy, cloned into its work tree: the upstream's own commit, Orbit Web's sign-in nowhere", async () => {
    await setOwn("READ_ONLY");
    assert.deepEqual((await preview()).repositories, [{ source: "azure", id: AZURE_REPOSITORY, fullName: FULL_NAME, defaultBranch: "main", readableBy: "employee" }]);
    const given = await give("Read the web app now", [{ source: "azure", id: AZURE_REPOSITORY }]);
    assert.equal(given.status, 201, JSON.stringify(given.body));
    const missionId = (given.body as MissionAccepted).missionId;
    const m = await eventually(async () => (await b.get(`/api/missions/${missionId}`)).body as MissionDetail, (x) => x.handoffs.length === 1, 15_000);
    assert.deepEqual(m.repositories, [{ source: "azure", fullName: FULL_NAME, branch: null }]);
    const attempt = [...sandbox.attempts.values()].at(-1);
    const assignmentId = attempt?.spec.assignmentId as string;
    // A mount of its own copy (read-only, by the provider), never a file of /input.
    assert.deepEqual(attempt?.spec.repositories, [{ id: repository.id, leaf: AZURE.name }]);
    assert.equal(attempt?.spec.inputs.some((i) => i.name.startsWith("repos/") || i.name.endsWith(".bundle")), false);
    // What it was handed is recorded as used (0.8.2, intelligence.grant_uses): the registered repository it read.
    const uses = await h.sql("SELECT scope FROM intelligence.grant_uses WHERE account_id = $1 AND assignment_id = $2", [h.accountId as string, assignmentId]);
    assert.deepEqual(uses.map((u) => u.scope), [`repository:${repository.id}`]);
    // Its clone in the work tree holds the upstream's own commit -- never one Orbit made -- with the upstream beside it.
    const upstream = gitOut(azureUpstreamPath(), "rev-parse", "main");
    const clone = sandbox.clonePath(assignmentId, AZURE.name);
    assert.equal(readFileSync(join(clone, "README.md"), "utf8"), "# sum fixture\n");
    assert.equal(gitOut(clone, "rev-parse", "HEAD"), upstream);
    assert.equal(gitOut(clone, "rev-parse", "upstream/main"), upstream);
    assert.equal(gitOut(clone, "log", "-1", "--format=%s"), "fixture");
    // The employee is told where it is, where it stands, and how to work in it.
    assert.match(prompts.at(-1) ?? "", new RegExp(`- /work/repos/${AZURE.name}: ${FULL_NAME} at main -- upstream ${upstream.slice(0, 12)}, your local line ${upstream.slice(0, 12)}: its local line is the upstream's`));
    assert.match(prompts.at(-1) ?? "", /Only COMMITTED work in \/work\/repos is kept, and only once your work is accepted/);
    // The copy, as a person sees it: synced, at the upstream's revision, with the access it was synced under.
    const view = (await b.get(`/api/employees/${employee.id}/repositories`)).body as EmployeeRepositories;
    assert.deepEqual(view.repositories.map((r) => [r.repositoryId, r.branch, r.state, r.upstreamRevision, r.localRevision, r.authorization.mode, r.provenance.firstAssignmentId]), [[repository.id, "main", "READY", upstream, upstream, "READ_ONLY", assignmentId]]);
    // Orbit Web fetched it into its own mirror, through the source's sign-in, on its own side -- the sandbox was handed
    // only git's own objects (a pack of the upstream's commits).
    const fetch = h.fake.calls.find((c) => c.args.includes("fetch") && c.args.includes(`https://dev.azure.com/${AZURE.organization}/${AZURE.project}/_git/${AZURE.name}`));
    assert.ok(fetch !== undefined, "fetched by the control plane");
    assert.ok(fetch.cwd.startsWith(join(h.config.data.control, "repo-mirrors")), fetch.cwd);
    assert.ok(fetch.args.some((a) => a.startsWith("credential.helper=") && a.length > "credential.helper=".length), "through the source's own credential helper");
    assert.ok(fetch.args.includes("--depth=50") && fetch.args.includes("--no-tags") && fetch.args.includes("--no-recurse-submodules"), JSON.stringify(fetch.args));
    const syncs = sandbox.repositoryCalls.filter((c) => c.op === "sync");
    assert.equal(syncs.length, 1);
    assert.ok((syncs[0]?.packObjects ?? 0) > 0, "the copy's first sync carries the upstream's history");
    assert.equal(JSON.stringify(attempt?.spec).includes(h.config.binaries.azureGitHelper), false);
    assert.equal(JSON.stringify(attempt?.spec).includes("dev.azure.com"), false, "the source is never named to the sandbox");
    // Nothing of the old snapshots: no room for bundles in the control plane.
    const room = join(h.config.data.control, "repo-bundles");
    assert.deepEqual(existsSync(room) ? readdirSync(room) : [], []);
    first = missionId;
  });

  let first = "";

  test("a repository the employee may no longer use is not brought in, and the employee is told so", async () => {
    // Given while the last work still waits for review: it waits its turn.
    const queued = await give("Read the web app later", [{ source: "azure", id: AZURE_REPOSITORY }]);
    assert.equal(queued.status, 202, JSON.stringify(queued.body));
    await setOwn("NO_ACCESS");
    const done = (await b.get(`/api/missions/${first}`)).body as MissionDetail;
    const root = done.assignments[0] as { id: string; version: number };
    assert.equal((await b.send("POST", `/api/assignments/${root.id}/accept`, { handoffDigest: done.handoffs.at(-1)?.digest }, { "if-match": `"${root.version}"` })).status, 200);
    const later = (queued.body as MissionAccepted).missionId;
    await eventually(async () => (await b.get(`/api/missions/${later}`)).body as MissionDetail, (x) => x.handoffs.length === 1, 15_000);
    const attempt = [...sandbox.attempts.values()].at(-1);
    assert.equal(attempt?.spec.repositories, undefined, "nothing mounted");
    assert.match(prompts.at(-1) ?? "", /not brought in -- you may no longer read it/);
    assert.deepEqual(await h.sql("SELECT scope FROM intelligence.grant_uses WHERE account_id = $1 AND assignment_id = $2", [h.accountId as string, attempt?.spec.assignmentId as string]), [], "a repository not brought in was not used");
    // Its copy is quarantined, kept as it was (nothing claims to erase what was read), and said so.
    const view = await eventually(async () => (await b.get(`/api/employees/${employee.id}/repositories`)).body as EmployeeRepositories, (v) => v.repositories[0]?.state === "ACCESS_REVOKED");
    assert.deepEqual(view.repositories.map((r) => [r.state, r.storageBytes > 0]), [["ACCESS_REVOKED", true]]);
    assert.ok(existsSync(sandbox.managedRepository(employee.sandbox.id as string, repository.id)));
    const revoked = await h.sql("SELECT data->>'before' AS before FROM governance.audit_events WHERE account_id = $1 AND event_type = 'office.repository.changed' AND data->>'transition' = 'revoked'", [h.accountId as string]);
    assert.deepEqual(revoked.map((r) => r.before), ["READY"]);
  });

  test("a repository URL mentioned in the brief is never auto-attached or staged even when the employee has Access", async () => {
    // Let Nam read the repository again and accept the prior mission so Nam is free.
    await setOwn("READ_ONLY");
    const prev = (await b.get(`/api/missions/${first}`)).body as MissionDetail;
    const prevOpen = ((await b.get("/api/missions?state=open")).body as { missions: { id: string }[] }).missions;
    for (const openM of prevOpen) {
      const detail = (await b.get(`/api/missions/${openM.id}`)).body as MissionDetail;
      const root = detail.assignments[0];
      if (root && detail.handoffs.length > 0 && root.state === "AWAITING_ACCEPTANCE") {
        await b.send("POST", `/api/assignments/${root.id}/accept`, { handoffDigest: detail.handoffs[0]?.digest }, { "if-match": `"${root.version}"` });
      }
    }
    assert.ok(prev.id.length > 0);

    const urlInBrief = `Inspect https://dev.azure.com/${AZURE.organization}/${AZURE.project}/_git/${AZURE.name} for bugs.`;
    const given = await b.send(
      "POST",
      "/api/missions",
      { title: "Brief URL without attachment", goal: urlInBrief, targetEmployeeId: employee.id, whenBusy: "enqueue", deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: [] },
      { "Idempotency-Key": "k-brief-url-unattached" },
    );
    assert.equal(given.status, 201, JSON.stringify(given.body));
    const missionId = (given.body as MissionAccepted).missionId;
    const m = await eventually(async () => (await b.get(`/api/missions/${missionId}`)).body as MissionDetail, (x) => x.handoffs.length === 1, 15_000);
    assert.deepEqual(m.repositories, []);
    const attempt = [...sandbox.attempts.values()].at(-1);
    assert.equal(attempt?.spec.repositories, undefined, "must never silently mount an unattached repository");
    const root = m.assignments[0]!;
    assert.equal((await b.send("POST", `/api/assignments/${root.id}/accept`, { handoffDigest: m.handoffs[0]?.digest }, { "if-match": `"${root.version}"` })).status, 200);
  });
});

describe("CEO-routed repository attachment and per-assignee authorization (Issue #4)", () => {
  let h: Harness;
  let b: Browser;
  const sandbox = new FakeSandboxProvider();
  let engineering = "";
  let linh = "";
  const attemptMeta = new Map<string, { prompt: string; mounts: { id: string; leaf: string }[]; assignmentId: string; readme: string | null }>();
  const unitLines = (p: string, keys: string[]): string[] => p.split("\n").filter((l) => new RegExp(`^- (${keys.join("|")}): `).test(l));
  const digestOf = (line: string): string | undefined => /digest ([0-9a-f]{64})/.exec(line)?.[1];

  before(async () => {
    h = await startHarness({ overrides: [[SANDBOX_PROVIDER, sandbox]], env: FAST });
    sandbox.readInput = (p) => h.app.get(AttemptInputs).read(p);
    azureSignedIn(h.fake);
    b = h.owner as Browser;
    assert.equal((await b.send("POST", "/api/office/setup", { name: "Delegated Repo Co" })).status, 200);
    const connection = ((await b.get("/api/connections")).body as { connections: RuntimeConnection[] }).connections.find((c) => c.runtime === "claude" && c.auth === "connected") as RuntimeConnection;
    const model = connection.catalog.models[0] as { id: string; efforts: string[] };
    const dept = ((await b.send("POST", "/api/office/departments", { name: "Engineering" })).body as Department).id;
    engineering = dept;

    const hire = async (name: string, departmentId: string | null, title: string): Promise<EmployeeDetail> => {
      const r = await b.send("POST", "/api/employees", {
        name,
        ...(departmentId !== null ? { departmentId } : {}),
        profile: { title, duties: "Work on repositories.", instructions: "", skills: [], languages: ["en"], knowledge: [], execution: { runtime: "claude", connectionId: connection.id, model: model.id, effort: model.efforts[0] ?? null, webSearch: false, orbitPlugin: false }, handoffStandard: "", reportingRule: "", canDelegate: false, maxAssistants: 0, canHirePermanent: false },
        resources: DEFAULT_PRESETS[0]?.profile,
        skipProbation: true,
        skipReason: "test",
      });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      return eventually(async () => (await b.get(`/api/employees/${(r.body as EmployeeDetail).id}`)).body as EmployeeDetail, (d) => d.sandbox.state === "READY");
    };

    const ceo = await hire("Eve", null, "CEO");
    const manager = await hire("Mai", dept, "Engineering Manager");
    const permitted = await hire("Nam", dept, "Permitted Engineer");
    const unauthorized = await hire("Linh", dept, "Unauthorized Engineer");
    linh = unauthorized.id;

    assert.equal((await b.send("POST", "/api/office/appointments", { role: "ceo", employeeId: ceo.id })).status, 201);
    assert.equal((await b.send("POST", "/api/office/appointments", { role: "manager", departmentId: dept, employeeId: manager.id })).status, 201);
    // The company registers the repository, closes its default (registering opens it to everyone) and lets Engineering
    // read it; a person restricts the manager and Linh, so of Engineering only Nam may read it -- and the CEO, in no
    // department, holds nothing of it.
    const registered = await b.send("POST", "/api/company/repositories", { source: "azure", id: AZURE_REPOSITORY });
    assert.equal(registered.status, 201, JSON.stringify(registered.body));
    const repositoryId = (registered.body as RepositoryCatalogEntry).id;
    assert.equal((await b.send("PUT", "/api/company/access", { rules: [{ kind: "repository", resourceId: repositoryId, mode: "NO_ACCESS" }] })).status, 200);
    assert.equal((await b.send("PUT", `/api/departments/${dept}/access`, { rules: [{ kind: "repository", resourceId: repositoryId, mode: "READ_ONLY" }] })).status, 200);
    for (const emp of [manager, unauthorized]) {
      assert.equal((await b.send("PUT", `/api/employees/${emp.id}/access`, { rules: [{ kind: "repository", resourceId: repositoryId, mode: "NO_ACCESS" }] })).status, 200);
    }
    const held = async (id: string) => ((await b.get(`/api/employees/${id}/access`)).body as EmployeeAccess).effective.map((e) => [e.mode, e.decidedBy]);
    assert.deepEqual(await held(ceo.id), [["NO_ACCESS", "company_default"]]);
    assert.deepEqual(await held(permitted.id), [["READ_ONLY", "department"]]);
    assert.deepEqual(await held(unauthorized.id), [["NO_ACCESS", "employee"]]);

    const recordAttempt = (tag: string, t: ToolCaller) => {
      const running = sandbox.attemptOfRun(t.bridge.token);
      const assignmentId = running?.spec.assignmentId ?? "";
      // What its work tree's clone holds, read while the attempt runs (the work tree goes with its assignment).
      const readme = join(sandbox.clonePath(assignmentId, AZURE.name), "README.md");
      attemptMeta.set(tag, { prompt: t.prompt, mounts: running?.spec.repositories ?? [], assignmentId, readme: existsSync(readme) ? readFileSync(readme, "utf8") : null });
    };

    // The permitted and unauthorized parts may run side by side: each stays open until the other has been looked at
    // (at most 5 s), so what one attempt was given is read while the other may still run.
    const meanwhile = async (other: string): Promise<void> => {
      for (let i = 0; i < 50 && !attemptMeta.has(other); i += 1) await new Promise((r) => setTimeout(r, 100));
    };

    sandbox.cli.on(program("claude"), {
      spawn: scriptedEmployee(async (t: ToolCaller) => {
        const p = t.prompt;
        if (p.includes("[ceo-repo-flow]")) {
          const lines = unitLines(p, ["eng"]);
          if (lines.length === 0) {
            recordAttempt("ceo", t);
            await t.call("delegate", {
              parts: [{ key: "eng", department: "Engineering", title: "Audit repo", goal: "[mgr-repo-flow] Delegate repo audit.", deliverables: ["summary.md"], share_repositories: true }],
            });
            return;
          }
          for (const l of lines.filter((x) => x.includes("awaiting acceptance"))) {
            await t.call("review_unit", { part: "eng", decision: "accept", digest: digestOf(l) });
          }
          await t.call("write_file", { path: "/output/summary.md", content: "CEO synthesis.\n" });
          await t.call("submit_handoff", { summary: "CEO done." });
          return;
        }
        if (p.includes("[mgr-repo-flow]")) {
          const lines = unitLines(p, ["permitted", "unauthorized", "unshared"]);
          if (lines.length === 0) {
            recordAttempt("manager", t);
            await t.call("delegate", {
              parts: [
                { key: "permitted", employee: "Nam", title: "Permitted audit", goal: "[part-permitted] Read repo snapshot.", deliverables: ["p.md"], share_repositories: true },
                { key: "unauthorized", employee: "Linh", title: "Unauthorized audit", goal: "[part-unauthorized] Attempt to read repo.", deliverables: ["u.md"], share_repositories: true },
                { key: "unshared", employee: "Nam", title: "Unshared audit", goal: "[part-unshared] No repo shared.", deliverables: ["n.md"], waits_for: ["permitted"] },
              ],
            });
            return;
          }
          for (const l of lines.filter((x) => x.includes("awaiting acceptance"))) {
            const key = /^- ([a-z]+): /.exec(l)?.[1];
            if (key) await t.call("review_unit", { part: key, decision: "accept", digest: digestOf(l) });
          }
          const stillOpen = unitLines(p, ["permitted", "unauthorized", "unshared"]).some((l) => !l.includes(", completed") && !l.includes("awaiting acceptance"));
          if (stillOpen) return;
          // Once all three are done (permitted + unauthorized accepted, then unshared accepted), hand in.
          if (lines.length === 3 && lines.every((l) => l.includes(", completed") || l.includes("awaiting acceptance"))) {
            await t.call("write_file", { path: "/output/summary.md", content: "Manager synthesis.\n" });
            await t.call("submit_handoff", { summary: "Manager done." });
          }
          return;
        }
        if (p.includes("[part-permitted]")) {
          recordAttempt("permitted", t);
          await meanwhile("unauthorized");
          await t.call("write_file", { path: "/output/p.md", content: "Permitted done.\n" });
          await t.call("submit_handoff", { summary: "Permitted done." });
          return;
        }
        if (p.includes("[part-unauthorized]")) {
          recordAttempt("unauthorized", t);
          await meanwhile("permitted");
          await t.call("write_file", { path: "/output/u.md", content: "Unauthorized done.\n" });
          await t.call("submit_handoff", { summary: "Unauthorized done." });
          return;
        }
        if (p.includes("[part-unshared]")) {
          recordAttempt("unshared", t);
          await t.call("write_file", { path: "/output/n.md", content: "Unshared done.\n" });
          await t.call("submit_handoff", { summary: "Unshared done." });
        }
      }),
    });
  });

  after(async () => {
    await h?.close();
    sandbox.disposeRepositories();
  });

  test("explicitly attached repository reaches only the permitted delegated assignee and is never silently staged for unauthorized or unshared assignees", async () => {
    const preview = (await b.get("/api/missions/target?kind=ceo")).body as MissionTargetPreview;
    assert.ok(preview.responsible !== null);
    // The CEO holds nothing of it, Engineering does: the CEO's work may bring it, for the department it passes it to --
    // and so may Engineering's (its manager restricted, the department not).
    const offer = { source: "azure", id: AZURE_REPOSITORY, fullName: `${AZURE.organization}/${AZURE.project}/${AZURE.name}`, defaultBranch: "main", readableBy: "department" };
    assert.deepEqual(preview.repositories, [offer]);
    assert.deepEqual(((await b.get(`/api/missions/target?kind=department&departmentId=${engineering}`)).body as MissionTargetPreview).repositories, [offer]);
    const given = await b.send(
      "POST",
      "/api/missions",
      {
        title: "CEO delegated repo audit",
        goal: `[ceo-repo-flow] Audit https://dev.azure.com/${AZURE.organization}/${AZURE.project}/_git/${AZURE.name}`,
        target: { kind: "ceo" },
        expectedAssignee: { employeeId: preview.responsible.employeeId, appointmentId: preview.responsible.appointmentId, appointmentRevision: preview.responsible.appointmentRevision },
        whenBusy: "enqueue",
        repositories: [{ source: "azure", id: AZURE_REPOSITORY, branch: null }],
        deliverables: [{ name: "summary.md", required: true }],
        acceptanceCriteria: [],
      },
      { "Idempotency-Key": "k-ceo-delegated-repo" },
    );
    assert.equal(given.status, 201, JSON.stringify(given.body));
    const missionId = (given.body as MissionAccepted).missionId;
    const m = await eventually(async () => (await b.get(`/api/missions/${missionId}`)).body as MissionDetail, (x) => x.assignment.state === "AWAITING_ACCEPTANCE", 20_000);
    assert.deepEqual(m.repositories, [{ source: "azure", fullName: `${AZURE.organization}/${AZURE.project}/${AZURE.name}`, branch: null }]);

    // The CEO sees the attached repository listed for delegation, and is handed no copy of it.
    const ceoMeta = attemptMeta.get("ceo");
    assert.ok(ceoMeta !== undefined);
    assert.deepEqual(ceoMeta.mounts, []);
    assert.match(ceoMeta.prompt, new RegExp(FULL_NAME));

    // The manager, restricted below its department's access, is handed none either.
    const mgrMeta = attemptMeta.get("manager");
    assert.ok(mgrMeta !== undefined);
    assert.deepEqual(mgrMeta.mounts, []);

    // The permitted engineer (Nam, reading through its department, share_repositories: true) works in its own copy.
    const permittedMeta = attemptMeta.get("permitted");
    assert.ok(permittedMeta !== undefined);
    assert.deepEqual(permittedMeta.mounts.map((r) => r.leaf), [AZURE.name]);
    assert.equal(permittedMeta.readme, "# sum fixture\n");

    // The unauthorized engineer (Linh, restricted to no access, even with share_repositories: true) NEVER gets a copy.
    const unauthMeta = attemptMeta.get("unauthorized");
    assert.ok(unauthMeta !== undefined);
    assert.deepEqual([unauthMeta.mounts, unauthMeta.readme], [[], null]);
    assert.match(unauthMeta.prompt, /not brought in -- you may no longer read it/);

    // The permitted engineer on a part its lead did NOT share the repositories with gets no copy either.
    const unsharedMeta = attemptMeta.get("unshared");
    assert.ok(unsharedMeta !== undefined);
    assert.deepEqual([unsharedMeta.mounts, unsharedMeta.readme], [[], null]);
    // Copies were made for Nam alone: one employee's, never shared with another.
    const copies = await h.sql("SELECT DISTINCT employee_id FROM workforce.employee_repositories WHERE account_id = $1", [h.accountId as string]);
    assert.equal(copies.length, 1);
  });

  test("a repository its connector does not list, or cannot be asked about, comes with no work, whichever way it is given -- after what the company itself has against it -- and a request that was answered asks nobody", async () => {
    const seen = ((await b.get("/api/missions/target?kind=ceo")).body as MissionTargetPreview).responsible;
    const expectedAssignee = { employeeId: seen?.employeeId, appointmentId: seen?.appointmentId, appointmentRevision: seen?.appointmentRevision };
    const bringing = (repository: string) => ({ goal: "Look into the web app.", deliverables: [], acceptanceCriteria: [], repositories: [{ source: "azure", id: repository, branch: null }] });
    const talk = await b.send("POST", "/api/executive/conversations", { mission: { ...bringing(AZURE_REPOSITORY), title: "Said first" }, expectedAssignee }, { "Idempotency-Key": "k-said-first" });
    assert.equal(talk.status, 201, JSON.stringify(talk.body));
    const { conversationId } = talk.body as { conversationId: string };
    // Every way a person gives work that brings a repository, each under a key of its own.
    const roads: Record<string, (key: string, repository?: string) => ReturnType<Browser["send"]>> = {
      given: (key, repository = AZURE_REPOSITORY) => b.send("POST", "/api/missions", { ...bringing(repository), title: "Given", target: { kind: "ceo" }, expectedAssignee, whenBusy: "enqueue" }, { "Idempotency-Key": `k-given-${key}` }),
      "a conversation begun with it": (key, repository = AZURE_REPOSITORY) => b.send("POST", "/api/executive/conversations", { mission: { ...bringing(repository), title: "Begun" }, expectedAssignee }, { "Idempotency-Key": `k-begun-${key}` }),
      "in a conversation": (key, repository = AZURE_REPOSITORY) => b.send("POST", `/api/executive/conversations/${conversationId}/missions`, { proposalMessageId: null, mission: { ...bringing(repository), title: "Said" }, expectedAssignee }, { "Idempotency-Key": `k-said-${key}` }),
    };
    const answers = async (key: string, repository?: string): Promise<(string | number | undefined)[][]> => {
      const out = [];
      for (const [road, ask] of Object.entries(roads)) {
        const r = await ask(key, repository);
        out.push([road, r.status, (r.body as { error?: { code?: string } }).error?.code]);
      }
      return out;
    };
    const everyRoad = (status: number, code: string): (string | number)[][] => Object.keys(roads).map((road) => [road, status, code]);
    const missions = async (): Promise<number> => Number((await h.sql("SELECT count(*) AS n FROM workforce.missions WHERE account_id = $1", [h.accountId as string]))[0]?.n);
    const listed = (value: unknown[]) => h.fake.on((file, args) => program("az", "rest")(file, args) && !args.includes("--debug") && args.some((a) => a.includes("/_apis/git/repositories?")), { run: { stdout: JSON.stringify({ value }) } });

    const first = [];
    for (const ask of Object.values(roads)) first.push(await ask("once"));
    assert.ok(first.every((r) => r.status === 201 || r.status === 202), JSON.stringify(first.map((r) => r.body)));
    const before = await missions();

    // Azure DevOps does not list it any more.
    listed([]);
    assert.equal((await b.get("/api/repositories?source=azure&refresh=1")).status, 200);
    assert.deepEqual(await answers("not-listed"), everyRoad(403, "repository_not_listed"));

    // The operator signs Azure DevOps out of the installation. What the company itself has against a repository is said first.
    azureSignedIn(h.fake);
    h.fake.on(program("az", "logout"), { run: {} }).on(program("az", "account", "show"), { run: { code: 1, stderr: "Please run 'az login' to setup account.\n" } });
    assert.equal((await b.send("POST", "/api/azure/logout")).status, 200);
    assert.deepEqual(await answers("signed-out"), everyRoad(409, "azure_not_connected"));
    assert.deepEqual(await answers("unknown", `${AZURE.organization}/00000000-0000-4000-8000-00000000abcd`), everyRoad(403, "repository_not_registered"));
    const ungranted = await b.send("POST", "/api/missions", { ...bringing(AZURE_REPOSITORY), title: "Linh's", targetEmployeeId: linh, whenBusy: "enqueue" }, { "Idempotency-Key": "k-given-to-linh" });
    assert.deepEqual([ungranted.status, (ungranted.body as { error?: { code?: string } }).error?.code], [403, "repository_not_granted"]);
    assert.equal(await missions(), before);

    // What was answered before is answered as it was, and nobody is asked for it.
    const asked = h.fake.callsOf(program("az")).length;
    const again = [];
    for (const ask of Object.values(roads)) again.push(await ask("once"));
    assert.deepEqual(again.map((r) => [r.status, r.body]), first.map((r) => [r.status, r.body]));
    assert.deepEqual([h.fake.callsOf(program("az")).length, await missions()], [asked, before]);

    // Signed in and listed again, a request that was refused goes through as it was sent.
    azureSignedIn(h.fake);
    assert.equal((await h.app.get(AzureAuthService).connection(true)).state, "connected");
    for (const [road, ask] of Object.entries(roads)) {
      const r = await ask("signed-out");
      assert.ok(r.status === 201 || r.status === 202, `${road}: ${JSON.stringify(r.body)}`);
    }
    assert.equal(await missions(), before + Object.keys(roads).length);
  });
});
