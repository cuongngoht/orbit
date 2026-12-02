// RESOURCES THAT CAN START (ADR 0061, admission), end to end through HTTP on PostgreSQL with a scripted CLI, on a host
// like a laptop's container runtime: 3044 MiB usable for employees, where an attempt's model plane takes 1024 MiB beside
// the employee's own limits -- so the Lightweight preset as written (2048 MiB) could never start there.
//
//   - the presets offered are fitted to what one attempt can be given here, on any runtime;
//   - a hire whose attempts could never start is refused at the door, in admission's words -- and so is a change of
//     resources that would make it so -- instead of being accepted and then held unschedulable;
//   - an employee hired on the offered preset runs, and the assistant it engages for a mission is fitted to its runtime
//     and runs too: Orbit chose those resources, so Orbit chooses ones that can start.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { DEFAULT_PRESETS, type Department, type EmployeeDetail, type EmployeeProfile, type MissionAccepted, type MissionDetail, type ResourcePreset, type ResourceProfile, type RuntimeConnection } from "@orbit-web/contracts";
import { AttemptInputs } from "../../src/contexts/execution/application/attempt-inputs.js";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { program } from "../../src/testing/fake-process.js";
import { FakeSandboxProvider, scriptedEmployee, type ToolCaller } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness, type Reply } from "../../src/testing/harness.js";

// The host: 4 vCPU and 3044 MiB, nothing held back -- what a 8 GB laptop's runtime leaves once Orbit's own containers,
// the sensor and the OS reserve are taken.
const LAPTOP = { ORBIT_WEB_CAPACITY_CPU: "4", ORBIT_WEB_CAPACITY_MEMORY: "3044m", ORBIT_WEB_CAPACITY_RESERVE_CPU: "0%", ORBIT_WEB_CAPACITY_RESERVE_MEMORY: "0%" };
const FAST = { ORBIT_WEB_SANDBOX_HOST: "127.0.0.1", ORBIT_WEB_WORKER_TICK_MS: "100", ORBIT_WEB_RUN_HEARTBEAT_MS: "300", ORBIT_WEB_RECOVERY_SWEEP_MS: "500", ORBIT_WEB_RUN_LEASE_MS: "2000", ORBIT_WEB_STOP_GRACE_MS: "300" };
const ifMatch = (v: number) => ({ "if-match": `"${v}"` });
let n = 0;
const key = () => ({ "idempotency-key": `resources-fit-${Date.now()}-${(n += 1)}` });
const errorOf = (r: Reply): { code?: string; message?: string } => (r.body as { error?: { code?: string; message?: string } } | null)?.error ?? {};
const unitLines = (p: string, keys: string[]): string[] => p.split("\n").filter((l) => new RegExp(`^- (${keys.join("|")}): `).test(l));
const digestOf = (line: string): string | undefined => /digest ([0-9a-f]{64})/.exec(line)?.[1];

describe("on a laptop-sized host, nothing Orbit offers or chooses is unschedulable, and what could never start is refused at hire", () => {
  let h: Harness;
  let b: Browser;
  let accountId: string;
  let connection: RuntimeConnection;
  let research: Department;
  let offered: ResourcePreset[] = [];
  const sandbox = new FakeSandboxProvider();
  const light = (): ResourceProfile => offered.find((p) => p.id === "lightweight")?.profile as ResourceProfile;

  const profileOf = (maxAssistants: number): EmployeeProfile => {
    const model = connection.catalog.models[0];
    assert.ok(model !== undefined);
    return { title: "Lead", duties: "Leads.", instructions: "", skills: [], languages: ["en"], knowledge: [], execution: { runtime: "claude", connectionId: connection.id, model: model.id, effort: model.efforts[0] ?? null, webSearch: false, orbitPlugin: false }, handoffStandard: "", reportingRule: "", canDelegate: false, maxAssistants, canHirePermanent: false };
  };
  const hire = (name: string, resources: ResourceProfile, maxAssistants = 0, departmentId: string | null = null): Promise<Reply> =>
    b.send("POST", "/api/employees", { name, ...(departmentId !== null ? { departmentId } : {}), profile: profileOf(maxAssistants), resources, skipProbation: true, skipReason: "a test employee" });
  const ready = async (r: Reply): Promise<EmployeeDetail> => {
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return eventually(async () => (await b.get(`/api/employees/${(r.body as EmployeeDetail).id}`)).body as EmployeeDetail, (x) => x.sandbox.state === "READY");
  };
  const mission = async (id: string): Promise<MissionDetail> => (await b.get(`/api/missions/${id}`)).body as MissionDetail;
  const root = (m: MissionDetail) => m.assignments.find((a) => a.parentId === null) as MissionDetail["assignments"][number];

  before(async () => {
    h = await startHarness({ overrides: [[SANDBOX_PROVIDER, sandbox]], env: { ...FAST, ...LAPTOP } });
    sandbox.readInput = (p) => h.app.get(AttemptInputs).read(p);
    b = h.owner as Browser;
    accountId = h.accountId as string;
    connection = ((await b.get("/api/connections")).body as { connections: RuntimeConnection[] }).connections.find((x) => x.runtime === "claude" && x.auth === "connected") as RuntimeConnection;
    assert.equal((await b.send("POST", "/api/office/setup", { name: "Laptop Co" })).status, 200);
    research = (await b.send("POST", "/api/office/departments", { name: "Research" })).body as Department;
    sandbox.cli.on(program("claude"), {
      spawn: scriptedEmployee(async (t: ToolCaller) => {
        const p = t.prompt;
        // The lead: engages an assistant for the draft, then reviews it and hands the report in.
        if (p.includes("[lead]")) {
          if (!p.includes("The parts you gave your team")) {
            await t.call("delegate", { parts: [{ key: "draft", hire: { name: "Khoa", title: "Writer", duties: "Writes the draft.", skills: ["writing"], languages: ["en"] }, title: "Draft", goal: "[asst] Write the draft.", deliverables: ["draft.md"] }] });
            return;
          }
          for (const l of unitLines(p, ["draft"]).filter((x) => x.includes("awaiting acceptance"))) await t.call("review_unit", { part: "draft", decision: "accept", digest: digestOf(l) });
          if (unitLines(p, ["draft"]).some((l) => !l.includes("awaiting acceptance") && !l.includes(", completed"))) return;
          await t.call("write_file", { path: "/output/report.md", content: "# Report\n" });
          await t.call("submit_handoff", { summary: "Report, from the draft." });
          return;
        }
        if (p.includes("[asst]")) {
          await t.call("write_file", { path: "/output/draft.md", content: "# Draft\n" });
          await t.call("submit_handoff", { summary: "Draft done." });
        }
      }),
    });
  });

  after(async () => {
    await h?.close();
  });

  test("the presets offered are fitted to what one attempt can be given here, on any runtime", async () => {
    const r = await b.get("/api/office/resource-presets");
    assert.equal(r.status, 200);
    offered = r.body as ResourcePreset[];
    assert.deepEqual(offered.map((p) => p.id), DEFAULT_PRESETS.map((p) => p.id));
    // 3044 MiB less the largest model plane (1024): 2020 MiB. CPU: 4 vCPU less 0.5 for a model plane.
    assert.deepEqual(light(), { ...DEFAULT_PRESETS[0]?.profile, memoryMiB: 2020 });
    assert.equal(offered.find((p) => p.id === "build-test")?.profile.cpuMillis, 3500);
    for (const p of offered) assert.ok(p.profile.memoryMiB + 1024 <= 3044 && p.profile.cpuMillis + 500 <= 4000, p.id);
    // What it stores is its own (storage, processes, time): only CPU and memory are fitted.
    for (const p of offered) {
      const as = DEFAULT_PRESETS.find((d) => d.id === p.id)?.profile as ResourceProfile;
      assert.deepEqual({ ...p.profile, cpuMillis: 0, memoryMiB: 0 }, { ...as, cpuMillis: 0, memoryMiB: 0 }, p.id);
    }
  });

  test("a hire whose attempts could never start is refused at the door, in admission's words -- and so is a change to that", async () => {
    const asWritten = DEFAULT_PRESETS[0]?.profile as ResourceProfile;
    const refused = await hire("Big", asWritten);
    assert.equal(refused.status, 422, JSON.stringify(refused.body));
    assert.equal(errorOf(refused).code, "resources_never_start");
    assert.match(errorOf(refused).message ?? "", /Needs 3072 MiB of memory \(employee \+ model plane\); the account's budget is 3044 MiB/);
    const none = await h.sql("SELECT count(*)::int AS n FROM workforce.employees WHERE account_id = $1 AND name = 'Big'", [accountId]);
    assert.equal(none[0]?.n, 0, "nothing of it was made");
    // At what this host can give it, it is hired; raising it past that is refused the same way, and nothing changes.
    const small = await ready(await hire("Small", light()));
    const raise = await b.send("PATCH", `/api/employees/${small.id}/resources`, { resources: asWritten, note: "more memory" }, ifMatch(small.version));
    assert.equal(raise.status, 422, JSON.stringify(raise.body));
    assert.equal(errorOf(raise).code, "resources_never_start");
    const revisions = await h.sql("SELECT revision FROM workforce.employee_resources WHERE account_id = $1 AND employee_id = $2", [accountId, small.id]);
    assert.deepEqual(revisions.map((x) => Number(x.revision)), [1]);
  });

  test("an employee on the offered preset runs, and the assistant it engages is fitted to its runtime and runs too", async () => {
    const lead = await ready(await hire("Lan", light(), 1, research.id));
    const appointed = await b.send("POST", "/api/office/appointments", { role: "manager", departmentId: research.id, employeeId: lead.id, reason: "the lead under test" });
    assert.equal(appointed.status, 201, JSON.stringify(appointed.body));
    const given = await b.send("POST", "/api/missions", { title: "Report", goal: "[lead] Write the department's report.", target: { kind: "department", departmentId: research.id }, whenBusy: "enqueue", deliverables: [{ name: "report.md", required: true }], acceptanceCriteria: ["Done"] }, key());
    assert.ok(given.status === 201 || given.status === 202, JSON.stringify(given.body));
    const id = (given.body as MissionAccepted).missionId;
    // Handed in: the lead's attempt started, so did its assistant's, and the lead's review after it.
    await eventually(() => mission(id), (m) => root(m)?.state === "AWAITING_ACCEPTANCE", 90_000);
    const assistant = await h.sql("SELECT r.profile FROM workforce.employee_resources r JOIN workforce.employees e ON e.account_id = r.account_id AND e.id = r.employee_id WHERE e.account_id = $1 AND e.mission_scope = $2 AND r.revision = 1", [accountId, id]);
    assert.deepEqual(assistant.map((x) => x.profile), [{ ...DEFAULT_PRESETS[0]?.profile, memoryMiB: 2020 }], "Lightweight, fitted beside its runtime's model plane (claude: 1024 MiB)");
    const unschedulable = await h.sql("SELECT count(*)::int AS n FROM workforce.events WHERE account_id = $1 AND type = 'RunUnschedulable'", [accountId]);
    assert.equal(unschedulable[0]?.n, 0, "no attempt was ever held as one that cannot start");
  });
});
