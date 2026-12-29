// THE COMPANY → DEPARTMENT → EMPLOYEE ACCESS HIERARCHY (0.8.2), end to end through HTTP on PostgreSQL. What an employee
// holds of a repository the company registered is decided by ONE resolver over the company's rules, its department's
// and its own -- read live every time, never copied into the employee -- and every reader asks it: the Access pages, a
// mission's repositories, the connector tools an attempt is offered, the watch that stops a live attempt.
//
//   - a new employee inherits its department's configuration (nothing is written for it);
//   - an existing employee holds its department's permissions the moment they change;
//   - an employee's restriction narrows what it inherits: its mode, its branches;
//   - a company's mandatory restriction is never overridden -- nothing below opens it, a setting that tries is refused --
//     and the company's ceiling caps whatever is below it;
//   - a transfer takes the old department's access away at once;
//   - a temporary assistant holds at most what its lead holds, and nobody gives it more;
//   - another account reads and changes none of it.
// And: a live attempt holding a repository its employee may no longer read is stopped, saying why; archiving a
// repository takes it from everybody; a rule changed since it was read is refused.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { branchAllowed, DEFAULT_PRESETS, type CompanyAccess, type Department, type DepartmentAccess, type EffectiveAccessView, type EmployeeAccess, type EmployeeDetail, type EmployeeRepositories, type MissionAccepted, type MissionDetail, type RepositoryCatalogEntry, type RuntimeConnection } from "@orbit-web/contracts";
import { AttemptInputs } from "../../src/contexts/execution/application/attempt-inputs.js";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { AccessHooks, type AccessChange } from "../../src/modules/governance/access-hooks.js";
import { MissionRepositoryGrants } from "../../src/modules/employee-access/mission-repositories.js";
import { program } from "../../src/testing/fake-process.js";
import { FakeSandboxProvider, scriptedEmployee, type ToolCaller } from "../../src/testing/fake-sandbox.js";
import { AZURE, AZURE_REPOSITORY, azureSignedIn, eventually, startHarness, type Browser, type Harness, type Reply } from "../../src/testing/harness.js";

const FAST = { ORBIT_WEB_SANDBOX_HOST: "127.0.0.1", ORBIT_WEB_WORKER_TICK_MS: "100", ORBIT_WEB_RUN_HEARTBEAT_MS: "300", ORBIT_WEB_RECOVERY_SWEEP_MS: "500", ORBIT_WEB_RUN_LEASE_MS: "2000", ORBIT_WEB_STOP_GRACE_MS: "300" };
const FULL_NAME = `${AZURE.organization}/${AZURE.project}/${AZURE.name}`;
const ifMatch = (v: number) => ({ "if-match": `"${v}"` });
const codeOf = (r: Reply): string | undefined => (r.body as { error?: { code?: string } } | null)?.error?.code;
const unitLines = (p: string, keys: string[]): string[] => p.split("\n").filter((l) => new RegExp(`^- (${keys.join("|")}): `).test(l));
const digestOf = (line: string): string | undefined => /digest ([0-9a-f]{64})/.exec(line)?.[1];
let n = 0;
const key = () => ({ "idempotency-key": `hierarchy-${Date.now()}-${(n += 1)}` });

async function toolNames(t: ToolCaller): Promise<string[]> {
  const res = await fetch(`${t.bridge.url}/list`, { method: "POST", headers: { "content-type": "application/json", "x-orbit-run-token": t.bridge.token, "x-orbit-web": "1" }, body: "{}" });
  return ((await res.json()) as { tools: { name: string }[] }).tools.map((x) => x.name).sort();
}

describe("the company → department → employee access hierarchy", () => {
  let h: Harness;
  let b: Browser;
  let accountId: string;
  let connection: RuntimeConnection;
  let repository: RepositoryCatalogEntry;
  const sandbox = new FakeSandboxProvider();
  const ids: Record<string, string> = {};
  const dept: Record<string, Department> = {};
  const said: Record<string, string[]> = {};
  const note = (k: string, v: string) => (said[k] ??= []).push(v);
  // Let go of the assistant's part, which waits while its access is looked at.
  let letAssistantGo = false;

  const hire = async (name: string, departmentId: string | null, maxAssistants = 0): Promise<string> => {
    const model = connection.catalog.models[0] as { id: string; efforts: string[] };
    const r = await b.send("POST", "/api/employees", {
      name,
      ...(departmentId !== null ? { departmentId } : {}),
      profile: { title: "Engineer", duties: "Works on repositories.", instructions: "", skills: [], languages: ["en"], knowledge: [], execution: { runtime: "claude", connectionId: connection.id, model: model.id, effort: model.efforts[0] ?? null, webSearch: false, orbitPlugin: false }, handoffStandard: "", reportingRule: "", canDelegate: false, maxAssistants, canHirePermanent: false },
      resources: DEFAULT_PRESETS[0]?.profile,
      skipProbation: true,
      skipReason: "a test employee",
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    ids[name] = (await eventually(async () => (await b.get(`/api/employees/${(r.body as EmployeeDetail).id}`)).body as EmployeeDetail, (x) => x.sandbox.state === "READY")).id;
    return ids[name] as string;
  };
  const accessOf = async (name: string): Promise<EmployeeAccess> => {
    const r = await b.get(`/api/employees/${ids[name]}/access`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body as EmployeeAccess;
  };
  // What one employee holds of the registered repository: [mode, the layer that decided it].
  const held = async (name: string): Promise<[string, string] | undefined> => {
    const e = (await accessOf(name)).effective.find((x) => x.kind === "repository" && x.resourceId === repository.id);
    return e === undefined ? undefined : [e.mode, e.decidedBy];
  };
  const heldView = async (name: string): Promise<EffectiveAccessView | undefined> => (await accessOf(name)).effective.find((x) => x.kind === "repository" && x.resourceId === repository.id);
  const rule = (mode: string, extra: Record<string, unknown> = {}) => ({ rules: [{ kind: "repository", resourceId: repository.id, mode, ...extra }] });
  const setDepartment = (name: string, mode: string, extra: Record<string, unknown> = {}) => b.send("PUT", `/api/departments/${dept[name]?.id}/access`, rule(mode, extra));
  const setOwn = (name: string, mode: string, extra: Record<string, unknown> = {}) => b.send("PUT", `/api/employees/${ids[name]}/access`, rule(mode, extra));
  const setCompany = (mode: string, extra: Record<string, unknown> = {}) => b.send("PUT", "/api/company/access", rule(mode, extra));
  const ok = (r: Reply, status = 200): void => assert.equal(r.status, status, JSON.stringify(r.body));
  // Whether a mission given to `name` may bring the repository in at `branch` -- what mission creation asks.
  const mayBring = async (name: string, branch: string | null): Promise<string> => {
    const asked = [{ source: "azure" as const, id: AZURE_REPOSITORY, branch }];
    const grants = h.app.get(MissionRepositoryGrants);
    try {
      await grants.resolve(accountId, ids[name] as string, asked, [], await grants.refusals(accountId, asked));
      return "brought";
    } catch (err) {
      return (err as { code?: string }).code ?? String(err);
    }
  };
  const mission = async (id: string): Promise<MissionDetail> => (await b.get(`/api/missions/${id}`)).body as MissionDetail;
  const root = (m: MissionDetail) => m.assignments.find((a) => a.parentId === null) as MissionDetail["assignments"][number];
  const until = (id: string, done: (m: MissionDetail) => boolean, ms = 30_000) => eventually(() => mission(id), done, ms);

  before(async () => {
    h = await startHarness({ overrides: [[SANDBOX_PROVIDER, sandbox]], env: FAST });
    sandbox.readInput = (p) => h.app.get(AttemptInputs).read(p);
    azureSignedIn(h.fake);
    b = h.owner as Browser;
    accountId = h.accountId as string;
    ok(await b.send("POST", "/api/office/setup", { name: "Hierarchy Co" }));
    connection = ((await b.get("/api/connections")).body as { connections: RuntimeConnection[] }).connections.find((c) => c.runtime === "claude" && c.auth === "connected") as RuntimeConnection;
    for (const name of ["Engineering", "Support"]) dept[name] = (await b.send("POST", "/api/office/departments", { name })).body as Department;
    sandbox.cli.on(program("claude"), {
      spawn: scriptedEmployee(async (t: ToolCaller) => {
        const p = t.prompt;
        // An attempt holding a repository: it reads slowly until it is stopped.
        if (p.includes("[hold-repo]")) {
          note("hold:repos", (sandbox.attemptOfRun(t.bridge.token)?.spec.repositories ?? []).map((r) => r.leaf).join(","));
          for (let i = 0; i < 600 && t.child.signals.length === 0; i += 1) {
            await t.call("list_files", { path: "/work" });
            await sleep(25);
          }
          return;
        }
        // Minh, Engineering's manager: engages an assistant for this mission and gives it a part; then reviews it.
        if (p.includes("[engage]")) {
          if (!p.includes("The parts you gave your team")) {
            note("engage:plan", (await t.call("delegate", { parts: [{ key: "help", hire: { name: "Tam", title: "Assistant", duties: "Tam helps with this mission.", skills: ["writing"], languages: ["en"] }, title: "Help", goal: "[asst:help] Help with the repository.", deliverables: ["help.md"] }] })).text);
            return;
          }
          for (const l of unitLines(p, ["help"]).filter((x) => x.includes("awaiting acceptance"))) await t.call("review_unit", { part: "help", decision: "accept", digest: digestOf(l) });
          await t.call("write_file", { path: "/output/report.md", content: "Done.\n" });
          await t.call("submit_handoff", { summary: "Done with the assistant's help." });
          return;
        }
        // Tam, the assistant: says what it is offered, then waits while its access is looked at.
        if (p.includes("[asst:help]")) {
          note("asst:tools", (await toolNames(t)).join(","));
          for (let i = 0; i < 1200 && !letAssistantGo && t.child.signals.length === 0; i += 1) await sleep(25);
          await t.call("write_file", { path: "/output/help.md", content: "Helped.\n" });
          await t.call("submit_handoff", { summary: "Helped." });
        }
      }),
    });
    await hire("Nam", dept.Engineering?.id as string);
    await hire("Minh", dept.Engineering?.id as string, 1);
    ok(await b.send("POST", "/api/office/appointments", { role: "manager", departmentId: dept.Engineering?.id, employeeId: ids.Minh, reason: "Engineering's lead" }), 201);
    const registered = await b.send("POST", "/api/company/repositories", { source: "azure", id: AZURE_REPOSITORY });
    ok(registered, 201);
    repository = registered.body as RepositoryCatalogEntry;
  });
  after(async () => {
    await h?.close();
    sandbox.disposeRepositories();
  });

  test("a new employee inherits its department's configuration -- read live, nothing written for it", async () => {
    assert.deepEqual(await held("Nam"), ["READ_WRITE", "company_default"], "registering opens company read-write by default");
    assert.deepEqual((await heldView("Nam"))?.protectedBranches, ["main"], "default branch is protected by default");
    // Narrow company default to NO_ACCESS so department inheritance can be verified from a closed baseline.
    ok(await setCompany("NO_ACCESS"));
    assert.deepEqual(await held("Nam"), ["NO_ACCESS", "company_default"]);
    const set = await setDepartment("Engineering", "READ_ONLY");
    ok(set);
    assert.deepEqual((set.body as DepartmentAccess).effective.map((e) => [e.resourceId, e.mode, e.decidedBy]), [[repository.id, "READ_ONLY", "department"]]);
    await hire("Lan", dept.Engineering?.id as string);
    assert.deepEqual(await held("Lan"), ["READ_ONLY", "department"]);
    assert.deepEqual((await accessOf("Lan")).rules, []);
    assert.deepEqual(await h.sql("SELECT id FROM workforce.access_rules WHERE account_id = $1 AND employee_id = $2", [accountId, ids.Lan as string]), [], "nothing was copied into the new employee");
    assert.equal(await mayBring("Lan", null), "brought");
  });

  test("an existing employee holds its department's permissions the moment they change -- mode and branches", async () => {
    // Nam was hired before Engineering had any access: it holds what Engineering holds now.
    assert.deepEqual(await held("Nam"), ["READ_ONLY", "department"]);
    ok(await setDepartment("Engineering", "READ_WRITE", { branches: ["main", "release/*"] }));
    for (const name of ["Nam", "Lan", "Minh"]) {
      const v = await heldView(name);
      assert.deepEqual([v?.mode, v?.decidedBy, v?.branches], ["READ_WRITE", "department", [["main", "release/*"]]], name);
    }
    assert.equal(await mayBring("Nam", "release/1.2"), "brought");
    assert.equal(await mayBring("Nam", "feature/x"), "repository_not_granted", "a branch its department does not let");
  });

  test("an employee's restriction narrows what it inherits -- its branches, its mode -- and nobody else's", async () => {
    ok(await setOwn("Nam", "INHERIT", { branches: ["release/*"] }));
    const v = await heldView("Nam");
    assert.deepEqual([v?.mode, v?.decidedBy, v?.branches], ["READ_WRITE", "department", [["main", "release/*"], ["release/*"]]]);
    assert.equal(await mayBring("Nam", "main"), "repository_not_granted");
    assert.equal(await mayBring("Nam", "release/2"), "brought");
    ok(await setOwn("Nam", "READ_ONLY"));
    assert.deepEqual(await held("Nam"), ["READ_ONLY", "employee"]);
    assert.deepEqual(await held("Lan"), ["READ_WRITE", "department"], "a restriction is the employee's own");
    ok(await setOwn("Nam", "INHERIT"));
    assert.deepEqual(await held("Nam"), ["READ_WRITE", "department"]);
    assert.deepEqual(await h.sql("SELECT id FROM workforce.access_rules WHERE account_id = $1 AND employee_id = $2", [accountId, ids.Nam as string]), [], "a rule set back to inheriting is removed");
  });

  test("the company's ceiling caps what is below it, and its mandatory restriction is never overridden", async () => {
    // A ceiling: Engineering's READ_WRITE is capped, and a setting above it is refused.
    ok(await setCompany("NO_ACCESS", { ceiling: "READ_ONLY" }));
    assert.deepEqual(await held("Nam"), ["READ_ONLY", "company_ceiling"]);
    const above = await setOwn("Lan", "READ_WRITE");
    assert.deepEqual([above.status, codeOf(above)], [422, "above_ceiling"], JSON.stringify(above.body));
    const deptAbove = await setDepartment("Support", "READ_WRITE");
    assert.deepEqual([deptAbove.status, codeOf(deptAbove)], [422, "above_ceiling"]);
    // A mandatory restriction: nobody holds it, whatever is set below, and nothing below may open it.
    ok(await setCompany("NO_ACCESS", { ceiling: "NO_ACCESS" }));
    for (const name of ["Nam", "Lan", "Minh"]) assert.deepEqual(await held(name), ["NO_ACCESS", "company_mandatory"], name);
    for (const r of [await setDepartment("Engineering", "READ_ONLY"), await setOwn("Nam", "READ_ONLY")]) {
      assert.deepEqual([r.status, codeOf(r)], [422, "above_ceiling"]);
      assert.match(JSON.stringify(r.body), /closed .* to everybody/);
    }
    assert.equal(await mayBring("Nam", null), "repository_not_granted");
    assert.deepEqual(((await b.get(`/api/departments/${dept.Engineering?.id}/access`)).body as DepartmentAccess).rules.map((r) => r.mode), ["READ_WRITE"], "what Engineering set is kept, and does not hold");
    // Protected branches: what the company protects nobody writes to, whatever they may read.
    ok(await setCompany("NO_ACCESS", { branches: ["main"] }));
    const v = (await heldView("Nam")) as EffectiveAccessView;
    assert.deepEqual([v.mode, v.decidedBy, v.protectedBranches], ["READ_WRITE", "department", ["main"]]);
    assert.equal(branchAllowed(v, "main"), true, "a protected branch is read");
    assert.equal(branchAllowed(v, "main", true), false, "and never written");
    assert.equal(branchAllowed(v, "release/1.2", true), true);
    // The company's rule set back to its default is removed: nothing is kept that says nothing.
    ok(await setCompany("NO_ACCESS"));
    assert.deepEqual(((await b.get("/api/company/access")).body as CompanyAccess).rules, []);
    const v2 = await heldView("Nam");
    assert.deepEqual([v2?.mode, v2?.protectedBranches], ["READ_WRITE", []]);
  });

  test("a live attempt holding a repository its employee may no longer read is stopped, saying why", async () => {
    const given = await b.send("POST", "/api/missions", { title: "Hold the repository", goal: "[hold-repo] Read the repository slowly.", targetEmployeeId: ids.Nam, whenBusy: "enqueue", repositories: [{ source: "azure", id: AZURE_REPOSITORY, branch: null }], deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: [] }, key());
    ok(given, 201);
    const id = (given.body as MissionAccepted).missionId;
    await until(id, (m) => root(m)?.state === "RUNNING");
    // It works in Nam's own managed copy of it, mounted (P13).
    await eventually(async () => said["hold:repos"] ?? [], (x) => x.length > 0);
    assert.equal(said["hold:repos"]?.[0], AZURE.name);
    // Engineering no longer reads it: the attempt that holds it is stopped, and its work blocked saying why.
    ok(await setDepartment("Engineering", "NO_ACCESS"));
    const m = await until(id, (x) => root(x)?.state === "BLOCKED");
    assert.match(root(m).reason ?? "", /no longer its to read/);
    const audit = await h.sql("SELECT data->>'cause' AS cause FROM governance.audit_events WHERE account_id = $1 AND event_type = 'office.access.revoked'", [accountId]);
    assert.ok(audit.some((a) => String(a.cause).includes(`the repository ${FULL_NAME} is no longer its employee's to read at main (Engineering's access changed)`)), JSON.stringify(audit));
    // Nam's copy of it is quarantined: kept, never mounted or synced again while it may not read it.
    const copies = await eventually(async () => ((await b.get(`/api/employees/${ids.Nam}/repositories`)).body as EmployeeRepositories).repositories, (x) => x[0]?.state === "ACCESS_REVOKED");
    assert.deepEqual(copies.map((c) => [c.repositoryId, c.state]), [[repository.id, "ACCESS_REVOKED"]]);
    ok(await b.send("POST", `/api/assignments/${root(m).id}/cancel`, { reason: "done with it" }, ifMatch(root(m).version)));
    await until(id, (x) => root(x)?.state === "CANCELLED");
    ok(await setDepartment("Engineering", "READ_WRITE"));
  });

  test("a transfer takes the old department's access away at once, and its new department's applies", async () => {
    const told: AccessChange[] = [];
    h.app.get(AccessHooks).on((a, change) => void (a === accountId && told.push(change)));
    assert.deepEqual(await held("Lan"), ["READ_WRITE", "department"]);
    const lan = (await b.get(`/api/employees/${ids.Lan}`)).body as EmployeeDetail;
    ok(await b.send("POST", `/api/employees/${ids.Lan}/department`, { departmentId: dept.Support?.id }, ifMatch(lan.version)));
    assert.deepEqual(await held("Lan"), ["NO_ACCESS", "company_default"], "Engineering's access left with it");
    assert.equal((await accessOf("Lan")).departmentId, dept.Support?.id);
    assert.equal(await mayBring("Lan", null), "repository_not_granted");
    await eventually(async () => told, (x) => x.some((c) => c.employeeId === ids.Lan && c.cause === "the employee moved to another department"));
    ok(await setDepartment("Support", "READ_ONLY"));
    assert.deepEqual(await held("Lan"), ["READ_ONLY", "department"]);
  });

  test("a temporary assistant holds at most what its lead holds, and nobody gives it more", async () => {
    // Engineering reads and writes; its manager is restricted to reading.
    ok(await setOwn("Minh", "READ_ONLY"));
    const given = await b.send("POST", "/api/missions", { title: "Engage help", goal: "[engage] Write the report with help.", target: { kind: "department", departmentId: dept.Engineering?.id }, whenBusy: "enqueue", deliverables: [{ name: "report.md", required: true }], acceptanceCriteria: ["Done"] }, key());
    assert.ok(given.status === 201 || given.status === 202, JSON.stringify(given.body));
    const id = (given.body as MissionAccepted).missionId;
    await eventually(async () => said["asst:tools"] ?? [], (x) => x.length > 0, 60_000);
    assert.match(said["engage:plan"]?.[0] ?? "", /Gave 1 part\(s\) to your team.*Tam/s);
    ids.Tam = String((await h.sql("SELECT id FROM workforce.employees WHERE account_id = $1 AND mission_scope = $2 AND kind = 'assistant'", [accountId, id]))[0]?.id);
    const tam = await accessOf("Tam");
    assert.deepEqual([tam.assistantOf, tam.departmentId], [{ employeeId: ids.Minh, name: "Minh" }, dept.Engineering?.id]);
    assert.deepEqual(await held("Tam"), ["READ_ONLY", "lead"], "its department writes; its lead only reads -- so it only reads");
    // What its attempt was offered: reading Azure DevOps, never writing to it.
    const tools = (said["asst:tools"]?.[0] ?? "").split(",");
    assert.ok(tools.includes("azure_devops_work_item"), tools.join(","));
    assert.equal(tools.includes("azure_devops_comment"), false, tools.join(","));
    // Nobody gives it more than its lead holds: its own setting may only restrict.
    const more = await setOwn("Tam", "READ_WRITE");
    assert.deepEqual([more.status, codeOf(more)], [422, "assistant_restricts_only"], JSON.stringify(more.body));
    assert.deepEqual(await held("Tam"), ["READ_ONLY", "lead"]);
    // Its lead's access is read live: lifted, the assistant holds its department's; restricted, it holds nothing.
    ok(await setOwn("Minh", "INHERIT"));
    assert.deepEqual(await held("Tam"), ["READ_WRITE", "department"]);
    ok(await setOwn("Tam", "NO_ACCESS"));
    assert.deepEqual(await held("Tam"), ["NO_ACCESS", "employee"]);
    // The mission ends: the assistant is released, and holds nothing at all.
    letAssistantGo = true;
    const m = await until(id, (x) => root(x)?.state === "AWAITING_ACCEPTANCE", 60_000);
    const h1 = m.handoffs.find((x) => x.assignmentId === root(m).id && x.status === "submitted");
    ok(await b.send("POST", `/api/assignments/${root(m).id}/accept`, { handoffDigest: h1?.digest }, ifMatch(root(m).version)));
    await eventually(async () => (await h.sql("SELECT employment FROM workforce.employees WHERE account_id = $1 AND id = $2", [accountId, ids.Tam as string]))[0]?.employment, (e) => e === "deleted", 30_000);
    assert.deepEqual(await held("Tam"), ["NO_ACCESS", "inactive"]);
  });

  test("a rule changed since it was read is refused, and nothing is written", async () => {
    const read = ((await b.get(`/api/departments/${dept.Engineering?.id}/access`)).body as DepartmentAccess).rules.find((r) => r.resourceId === repository.id);
    assert.ok(read !== undefined && read.version >= 1);
    const stale = await setDepartment("Engineering", "READ_ONLY", { version: read.version - 1 });
    assert.deepEqual([stale.status, codeOf(stale)], [409, "stale_rule"], JSON.stringify(stale.body));
    assert.deepEqual(await held("Nam"), ["READ_WRITE", "department"]);
    ok(await setDepartment("Engineering", "READ_WRITE", { version: read.version }));
  });

  test("another account reads and changes none of it", async () => {
    const other = await h.as("intruder");
    for (const [method, path, body] of [
      ["GET", `/api/employees/${ids.Nam}/access`, undefined],
      ["PUT", `/api/employees/${ids.Nam}/access`, rule("READ_WRITE")],
      ["GET", `/api/departments/${dept.Engineering?.id}/access`, undefined],
      ["PUT", `/api/departments/${dept.Engineering?.id}/access`, rule("NO_ACCESS")],
      ["PUT", "/api/company/access", rule("NO_ACCESS", { ceiling: "NO_ACCESS" })],
      ["DELETE", `/api/company/repositories/${repository.id}`, undefined],
    ] as const) {
      const r = await other.send(method, path, body);
      assert.equal(r.status, 404, `${method} ${path}: ${JSON.stringify(r.body)}`);
    }
    assert.deepEqual(((await other.get("/api/company/access")).body as CompanyAccess).resources, [], "it sees nothing of this company");
    assert.deepEqual(((await other.get("/api/company/repositories")).body as { repositories: unknown[] }).repositories, []);
    assert.deepEqual(await held("Nam"), ["READ_WRITE", "department"], "and changed nothing");
  });

  test("archiving a repository takes it from everybody: its rules at every scope go, each recorded; registered again, nobody holds it", async () => {
    ok(await setOwn("Nam", "READ_ONLY"));
    // Every rule naming it now, at every scope (a released assistant's own included): each goes, and is recorded.
    const set = (await h.sql("SELECT scope FROM workforce.access_rules WHERE account_id = $1 AND resource_kind = 'repository' AND resource_id = $2", [accountId, repository.id])).map((r) => String(r.scope));
    assert.ok(set.includes("department") && set.includes("employee"), JSON.stringify(set));
    const before = Number((await h.sql("SELECT count(*)::int AS n FROM governance.audit_events WHERE account_id = $1 AND event_type = 'office.access.changed'", [accountId]))[0]?.n);
    const archived = await b.send("DELETE", `/api/company/repositories/${repository.id}`);
    ok(archived);
    assert.notEqual((archived.body as RepositoryCatalogEntry).archivedAt, null);
    assert.equal(await held("Nam"), undefined, "an archived repository is nobody's");
    assert.equal(await mayBring("Nam", null), "repository_not_registered");
    assert.deepEqual(await h.sql("SELECT scope FROM workforce.access_rules WHERE account_id = $1 AND resource_kind = 'repository' AND resource_id = $2", [accountId, repository.id]), []);
    const records = await h.sql("SELECT data FROM governance.audit_events WHERE account_id = $1 AND event_type = 'office.access.changed' ORDER BY seq", [accountId]);
    const dropped = records.slice(before).map((r) => r.data as { scope: string; after: string });
    assert.deepEqual(dropped.map((d) => [d.scope, d.after]).sort(), [["company", "archived"], ...set.map((scope) => [scope, "not set"])].sort(), JSON.stringify(dropped));
    // Registered again: the same entry, with default company READ_WRITE (protecting main) and its old dept/employee rules gone.
    const again = await b.send("POST", "/api/company/repositories", { source: "azure", id: AZURE_REPOSITORY });
    ok(again, 201);
    assert.equal((again.body as RepositoryCatalogEntry).id, repository.id);
    assert.deepEqual(await held("Nam"), ["READ_WRITE", "company_default"]);
    assert.deepEqual((await heldView("Nam"))?.protectedBranches, ["main"]);
  });
});
