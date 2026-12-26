// THE OPERATIONAL OFFICE (0.8.2), through the real API, admission, worker and PostgreSQL:
//   1. A CEO answering in CEO Chat is EXECUTING (the answer is a run of its own), and the resources count that run; work
//      given to the CEO meanwhile waits behind it with a code and words (before, it was left out of admission's pass and
//      showed no wait at all), and starts once the answer ends.
//   2. Who waits for whom: a part handed in waits for its LEAD's review (never the owner), and the lead reviews it AT
//      ONCE whatever its teammates still do (review first, 0.8.2: before, it waited for every sibling to end); a root
//      waits for the owner's acceptance (its decision named), a lead that has reviewed what was handed in for exactly the
//      teammates still working; a lead reviewing its team executes only while its review runs. Every count is in its own
//      unit and scope -- the company's whatever the filter, each department's, the unassigned -- and agrees with the
//      cards, while the lead reviews and again while it waits for its team.
//   3. A report delivered to the owner's Needs me is a NOTICE: listed apart, never counted as a decision, acknowledged by
//      a person of the account (and by nobody else), once.
//   4. Beyond one page (106 employees): the keyset cursor stays valid when the employee it stopped at leaves the filter
//      (before, it silently restarted at page 1), a cursor the office never gave is refused, the operations read carries
//      every card with the company's and each department's counts, and the CEO's records still see a CEO the roster's first
//      page does not hold (before, it said "none appointed").
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  DEFAULT_PRESETS,
  type Department,
  type EmployeeCard,
  type EmployeeDetail,
  type ExecutiveConversationDetail,
  type ExecutiveSent,
  type Inbox,
  type InboxItem,
  type MissionAccepted,
  type MissionDetail,
  type MissionTargetPreview,
  type OfficeOperations,
  type ResourceSummary,
  type Roster,
  type RuntimeConnection,
  type ScheduleView,
} from "@orbit-web/contracts";
import { AttemptInputs } from "../../src/contexts/execution/application/attempt-inputs.js";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { SchedulesService } from "../../src/contexts/work/application/schedules.service.js";
import { NodeProcessPort } from "../../src/infra/process/node-process.js";
import { executiveAnswer, executiveRun } from "../../src/testing/executive-fixtures.js";
import { FakeProcessPort, program } from "../../src/testing/fake-process.js";
import { FakeSandboxProvider, scriptedEmployee, type ToolCaller } from "../../src/testing/fake-sandbox.js";
import { eventually, signedIn, startHarness, type Browser, type Harness, type Reply } from "../../src/testing/harness.js";

const FAST = { ORBIT_WEB_SANDBOX_HOST: "127.0.0.1", ORBIT_WEB_WORKER_TICK_MS: "100", ORBIT_WEB_RUN_HEARTBEAT_MS: "300", ORBIT_WEB_RECOVERY_SWEEP_MS: "500", ORBIT_WEB_RUN_LEASE_MS: "2000", ORBIT_WEB_STOP_GRACE_MS: "300" };
const ifMatch = (v: number) => ({ "if-match": `"${v}"` });
let n = 0;
const key = () => ({ "idempotency-key": `operations-${Date.now()}-${(n += 1)}` });
const codeOf = (r: Reply): string | undefined => (r.body as { error?: { code?: string } } | null)?.error?.code;
const REVIEW = "The parts you gave your team";
const unitLines = (p: string, keys: string[]): string[] => p.split("\n").filter((l) => new RegExp(`^- (${keys.join("|")}): `).test(l));
const digestOf = (line: string): string | undefined => /digest ([0-9a-f]{64})/.exec(line)?.[1];

// A gate a scripted run waits on, opened by the test.
function gate(): { wait: () => Promise<void>; open: () => void } {
  let open: () => void = () => undefined;
  const p = new Promise<void>((r) => (open = r));
  return { wait: () => p, open };
}

async function handIn(t: ToolCaller, file: string, summary: string): Promise<void> {
  await t.call("write_file", { path: `/output/${file}`, content: `# ${summary}\n` });
  await t.call("submit_handoff", { summary });
}

describe("the operational office: what each employee does now, for whom it waits, and counts in their own units", () => {
  let h: Harness;
  let b: Browser;
  let accountId: string;
  let connection: RuntimeConnection;
  const sandbox = new FakeSandboxProvider();
  const ids: Record<string, string> = {};
  const dept: Record<string, string> = {};
  let answerGate: { wait: () => Promise<void>; open: () => void } | null = null;
  const lan = gate();
  const review = gate();
  const ceoWork = gate();
  const fake = signedIn(new FakeProcessPort(new NodeProcessPort()));
  fake.on(executiveRun, { spawn: (c, call) => executiveAnswer(() => "Understood.", answerGate === null ? {} : { gate: answerGate.wait })(c, call) });

  const hire = async (browser: Browser, conn: RuntimeConnection, name: string, o: { department?: string | null; lead?: boolean } = {}): Promise<string> => {
    const model = conn.catalog.models[0];
    assert.ok(model !== undefined);
    const r = await browser.send("POST", "/api/employees", {
      name,
      ...(o.department ? { departmentId: o.department } : {}),
      profile: { title: o.lead === true ? "Lead" : "Analyst", duties: "Work.", instructions: "", skills: [], languages: ["en"], knowledge: [], execution: { runtime: "claude", connectionId: conn.id, model: model.id, effort: model.efforts[0] ?? null, webSearch: false, orbitPlugin: false }, handoffStandard: "", reportingRule: "", canDelegate: o.lead === true, maxAssistants: 0, canHirePermanent: false },
      resources: DEFAULT_PRESETS[0]?.profile,
      skipProbation: true,
      skipReason: "a test employee",
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return (r.body as EmployeeDetail).id;
  };
  const ready = (browser: Browser, id: string) => eventually(async () => (await browser.get(`/api/employees/${id}`)).body as EmployeeDetail, (d) => d.sandbox.state === "READY", 30_000);
  const roster = async (query = ""): Promise<Roster> => (await b.get(`/api/office/roster${query}`)).body as Roster;
  const operations = async (): Promise<OfficeOperations> => (await b.get("/api/office/operations")).body as OfficeOperations;
  const cards = async (): Promise<Map<string, EmployeeCard>> => new Map((await roster()).employees.map((c) => [c.name, c]));
  const mission = async (id: string): Promise<MissionDetail> => (await b.get(`/api/missions/${id}`)).body as MissionDetail;
  const root = (m: MissionDetail) => m.assignments.find((a) => a.parentId === null) as MissionDetail["assignments"][number];
  const unit = (m: MissionDetail, k: string) => m.assignments.find((a) => a.unitKey === k);
  const inbox = async (query = ""): Promise<Inbox> => (await b.get(`/api/inbox${query}`)).body as Inbox;
  const detail = async (id: string): Promise<ExecutiveConversationDetail> => (await b.get(`/api/executive/conversations/${id}`)).body as ExecutiveConversationDetail;
  const give = async (title: string, goal: string, target: Record<string, unknown>): Promise<string> => {
    const r = await b.send("POST", "/api/missions", { title, goal, target, whenBusy: "enqueue", deliverables: [{ name: "report.md", required: true }], acceptanceCriteria: ["Answers the goal"] }, key());
    assert.ok(r.status === 201 || r.status === 202, JSON.stringify(r.body));
    return (r.body as MissionAccepted).missionId;
  };
  const accept = async (missionId: string): Promise<void> => {
    const m = await eventually(() => mission(missionId), (x) => root(x).state === "AWAITING_ACCEPTANCE", 30_000);
    const handoff = m.handoffs.filter((x) => x.assignmentId === root(m).id).sort((x, y) => y.revision - x.revision)[0];
    const r = await b.send("POST", `/api/assignments/${root(m).id}/accept`, { handoffDigest: handoff?.digest }, ifMatch(root(m).version));
    assert.equal(r.status, 200, JSON.stringify(r.body));
  };

  before(async () => {
    h = await startHarness({ fake, overrides: [[SANDBOX_PROVIDER, sandbox]], env: FAST });
    sandbox.readInput = (p) => h.app.get(AttemptInputs).read(p);
    b = h.owner as Browser;
    accountId = h.accountId as string;
    connection = ((await b.get("/api/connections")).body as { connections: RuntimeConnection[] }).connections.find((x) => x.runtime === "claude" && x.auth === "connected") as RuntimeConnection;
    assert.equal((await b.send("POST", "/api/office/setup", { name: "Operations Co" })).status, 200);
    for (const name of ["Research", "Finance"]) dept[name] = ((await b.send("POST", "/api/office/departments", { name })).body as Department).id;
    sandbox.cli.on(program("claude"), {
      spawn: scriptedEmployee(async (t: ToolCaller) => {
        const p = t.prompt;
        if (p.includes("[ops-team]") && !p.includes(REVIEW)) {
          await t.call("delegate", {
            parts: [
              { key: "draft", employee: "Oanh", title: "Market draft", goal: "[ops-part:draft] Draft the market summary.", deliverables: ["draft.md"], criteria: ["Names three markets"] },
              { key: "check", employee: "Lan", title: "Fact check", goal: "[ops-part:check] Check the figures.", deliverables: ["check.md"], criteria: ["Every figure sourced"] },
            ],
          });
          return;
        }
        if (p.includes("[ops-team]")) {
          await review.wait();
          const lines = unitLines(p, ["draft", "check"]);
          for (const l of lines.filter((x) => x.includes("awaiting acceptance"))) await t.call("review_unit", { part: (/^- ([a-z-]+):/.exec(l) as RegExpExecArray)[1], decision: "accept", digest: digestOf(l) });
          if (lines.some((l) => !l.includes("awaiting acceptance") && !l.includes(", completed"))) return;
          await handIn(t, "report.md", "Market summary, integrated");
          return;
        }
        if (p.includes("[ops-part:draft]")) return handIn(t, "draft.md", "Market draft");
        if (p.includes("[ops-part:check]")) {
          await lan.wait();
          return handIn(t, "check.md", "Figures checked");
        }
        if (p.includes("[ops-solo]")) return handIn(t, "report.md", "Done");
        // The CEO's own attempt: held open until the test has seen it run (a CEO hands in only after delegating).
        if (p.includes("[ops-ceo]")) await ceoWork.wait();
      }),
    });
    ids.An = await hire(b, connection, "An", { lead: true });
    ids.Minh = await hire(b, connection, "Minh", { department: dept.Research, lead: true });
    for (const name of ["Oanh", "Lan"]) ids[name] = await hire(b, connection, name, { department: dept.Research });
    ids.Hoa = await hire(b, connection, "Hoa", { department: dept.Finance, lead: true });
    ids.Binh = await hire(b, connection, "Binh", { department: dept.Finance });
    ids.Chi = await hire(b, connection, "Chi");
    for (const id of Object.values(ids)) await ready(b, id);
    for (const body of [{ role: "ceo", employeeId: ids.An }, { role: "manager", departmentId: dept.Research, employeeId: ids.Minh }, { role: "manager", departmentId: dept.Finance, employeeId: ids.Hoa }]) {
      const r = await b.send("POST", "/api/office/appointments", { ...body, reason: "leadership" });
      assert.equal(r.status, 201, JSON.stringify(r.body));
    }
  });

  after(async () => {
    answerGate?.open();
    lan.open();
    review.open();
    ceoWork.open();
    await h?.close();
  });

  test("a CEO answering in CEO Chat is executing, and the resources count its run; work given meanwhile waits behind it, saying why", async () => {
    answerGate = gate();
    const sent = (await b.send("POST", "/api/executive/conversations", { text: "How are we doing?" }, key())).body as ExecutiveSent;
    const an = await eventually(async () => (await cards()).get("An"), (c) => c?.operational.state === "executing", 15_000);
    assert.deepEqual([an?.operational.activity?.kind, an?.workLabel, an?.holding, an?.operational.waiting], ["conversation", "working", null, null]);
    const r = await roster();
    assert.deepEqual([r.counts.working, r.counts.busy, r.counts.waiting], [1, 0, 0], "executing is a live run, holding nothing is not 'busy'");
    assert.equal((await operations()).counts.executing, 1);
    const res = (await b.get("/api/office/resources")).body as ResourceSummary;
    assert.deepEqual([res.running, res.conversations], [0, { running: 1, waiting: 0 }], "the answer is counted as a run of its own, apart from attempts");

    // Work given to the CEO while it answers: its attempt is held behind the answer, with a code and words.
    const p = (await b.get("/api/missions/target?kind=ceo")).body as MissionTargetPreview;
    const given = await b.send("POST", "/api/missions", { title: "Offsite plan", goal: "[ops-ceo] Plan the offsite.", target: { kind: "ceo" }, expectedAssignee: { employeeId: p.responsible?.employeeId, appointmentId: p.responsible?.appointmentId, appointmentRevision: p.responsible?.appointmentRevision }, whenBusy: "enqueue", deliverables: [{ name: "report.md", required: true }], acceptanceCriteria: ["A plan"] }, key());
    assert.ok(given.status === 201 || given.status === 202, JSON.stringify(given.body));
    const missionId = (given.body as MissionAccepted).missionId;
    const held = await eventually(() => h.sql("SELECT state, waiting_code, waiting_reason FROM workforce.runs WHERE account_id = $1 AND employee_id = $2", [accountId, ids.An as string]), (rows) => rows[0]?.waiting_code === "employee_running", 15_000);
    assert.equal(held[0]?.state, "waiting_for_resources");
    assert.match(String(held[0]?.waiting_reason), /running other work now: this attempt starts once that run ends/);
    const both = (await cards()).get("An");
    assert.deepEqual([both?.operational.state, both?.operational.activity?.kind, both?.holding?.missionId], ["executing", "conversation", missionId], "the answer is what the CEO does now; the work it holds waits");
    assert.equal(Number((await h.sql("SELECT count(*) AS n FROM workforce.runs WHERE account_id = $1 AND state IN ('starting', 'running')", [accountId]))[0]?.n), 0, "one run of an employee at a time");

    answerGate.open();
    answerGate = null;
    await eventually(() => detail(sent.conversationId), (d) => d.turns.at(-1)?.state === "completed", 15_000);
    // The answer ended: the attempt is admitted, its wait's code cleared with its words, and it is what the CEO does now.
    const started = await eventually(() => h.sql("SELECT state, waiting_code, waiting_reason FROM workforce.runs WHERE account_id = $1 AND employee_id = $2", [accountId, ids.An as string]), (rows) => rows[0]?.state === "running", 15_000);
    assert.deepEqual([started[0]?.waiting_code, started[0]?.waiting_reason], [null, null]);
    const working = await eventually(async () => (await cards()).get("An"), (c) => c?.operational.activity?.kind === "work", 15_000);
    assert.equal(working?.operational.activity?.runId, (await h.sql("SELECT id FROM workforce.runs WHERE account_id = $1 AND employee_id = $2", [accountId, ids.An as string]))[0]?.id);
    // Cancelled while it runs: the CEO is free again, and nothing is left for the next test.
    const m = await mission(missionId);
    const cancelled = await b.send("POST", `/api/assignments/${root(m).id}/cancel`, { reason: "enough" }, ifMatch(root(m).version));
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
    ceoWork.open();
    await eventually(() => mission(missionId), (x) => root(x).state === "CANCELLED", 30_000);
    await eventually(async () => (await cards()).get("An")?.operational.state, (s) => s === "available", 15_000);
  });

  test("a part handed in waits for its lead, who reviews it at once while a teammate still works; a root waits for the owner, a lead for the teammates still working; counts by unit and scope", async () => {
    const research = await give("Market summary", "[ops-team] Summarize the three markets we could enter next.", { kind: "department", departmentId: dept.Research });
    const solo = await give("Vendor list", "[ops-solo] List our vendors.", { kind: "employee", employeeId: ids.Chi });
    await eventually(async () => [await mission(research), await mission(solo)] as const, ([r, s]) => unit(r, "draft")?.state === "AWAITING_ACCEPTANCE" && unit(r, "check")?.state === "RUNNING" && root(s).state === "AWAITING_ACCEPTANCE", 30_000);
    // Review first: the lead is woken to review the part handed in while its teammate still works, and its review
    // executes (held open by the test) beside that teammate's work.
    const c = await eventually(cards, (x) => x.get("Lan")?.operational.state === "executing" && x.get("Minh")?.operational.state === "executing", 30_000);
    const acceptance = (await inbox("?category=reviews")).items.find((i) => i.missionId === solo) as InboxItem;
    assert.ok(acceptance !== undefined, "the root's hand-in is the owner's to accept");

    assert.deepEqual([c.get("Oanh")?.operational.state, c.get("Oanh")?.operational.waiting?.reason, c.get("Oanh")?.operational.waiting?.responsible, c.get("Oanh")?.operational.part], ["waiting", "manager_review", { kind: "employee", employeeId: ids.Minh, name: "Minh" }, true], "a part handed in waits for its lead, never the owner");
    assert.equal(c.get("Oanh")?.workLabel, "waiting_review");
    assert.deepEqual([c.get("Minh")?.operational.activity?.kind, c.get("Minh")?.operational.waiting, c.get("Minh")?.workLabel], ["review", null, "working"], "the lead reviews what was handed in now, never after the teammate still working; reviewing, it is executing");
    assert.deepEqual([c.get("Lan")?.operational.activity?.kind, c.get("Lan")?.operational.part, c.get("Lan")?.workLabel], ["work", true, "working"]);
    assert.deepEqual([c.get("Chi")?.operational.waiting?.reason, c.get("Chi")?.operational.waiting?.responsible], ["owner_acceptance", { kind: "owner", decisionId: acceptance.id }]);
    for (const name of ["An", "Hoa", "Binh"]) assert.equal(c.get(name)?.operational.state, "available", name);

    // Counts: employees by state (each in exactly one), assignments held, root missions open, owner decisions -- company-wide
    // whatever the filter, and per department.
    const ops = await operations();
    const zero = { owner: 0, employee: 0, team: 0, capacity: 0, orbit: 0 };
    assert.deepEqual(
      { ...ops.counts, unassigned: undefined },
      { employees: 7, executing: 2, waiting: 2, available: 3, notReady: 0, waitingFor: { ...zero, owner: 1, employee: 1 }, attention: 1, heldAssignments: 4, queuedAssignments: 0, openMissions: 2, decisions: 1, reviews: 1, clarifications: 0, otherDecisions: 0, notices: 0, unassigned: undefined },
    );
    const byName = new Map(ops.departments.map((d) => [d.name, d.counts]));
    assert.deepEqual(byName.get("Research"), { employees: 3, executing: 2, waiting: 1, available: 0, notReady: 0, waitingFor: { ...zero, employee: 1 }, attention: 0, heldAssignments: 3, queuedAssignments: 0, openMissions: 1 });
    assert.deepEqual(byName.get("Finance"), { employees: 2, executing: 0, waiting: 0, available: 2, notReady: 0, waitingFor: zero, attention: 0, heldAssignments: 0, queuedAssignments: 0, openMissions: 0 });
    assert.deepEqual(ops.counts.unassigned, { employees: 2, executing: 0, waiting: 1, available: 1, notReady: 0, waitingFor: { ...zero, owner: 1 }, attention: 1, heldAssignments: 1, queuedAssignments: 0, openMissions: 1 });
    assert.equal(ops.employees.length, 7);
    assert.equal(ops.nextCursor, null);
    // The roster says the same, in the same units, whatever its filter; its filter says how many it matches.
    const filtered = await roster(`?department=${dept.Research}&status=waiting`);
    assert.deepEqual(filtered.employees.map((x) => x.name), ["Oanh"]);
    assert.equal(filtered.filteredTotal, 1);
    assert.deepEqual([filtered.counts.employees, filtered.counts.working, filtered.counts.waiting, filtered.counts.ready, filtered.counts.busy, filtered.counts.inbox, filtered.counts.reviews], [7, 2, 2, 3, 4, 1, 1], "a filter never changes the company's counts");
    assert.deepEqual((await roster("?status=executing")).employees.map((x) => x.name).sort(), ["Lan", "Minh"]);
    assert.deepEqual((await roster("?status=working")).employees.map((x) => x.name).sort(), ["Lan", "Minh"], "0.8.1's word means executing");
    // Each count of who a wait is for links to exactly the employees it counts.
    assert.deepEqual((await roster("?waitingFor=owner")).employees.map((x) => x.name), ["Chi"]);
    assert.deepEqual((await roster("?waitingFor=employee")).employees.map((x) => x.name), ["Oanh"]);
    assert.deepEqual((await roster("?waitingFor=team")).filteredTotal, 0, "a lead reviewing waits for nobody");
    assert.deepEqual((await roster("?waitingFor=capacity")).filteredTotal, 0);

    // The lead accepts what was handed in and ends its attempt: it then waits for exactly the teammate still working.
    review.open();
    const team = await eventually(cards, (x) => x.get("Minh")?.operational.waiting?.reason === "subordinates", 30_000);
    assert.deepEqual(team.get("Minh")?.operational.waiting?.responsible, { kind: "team", employees: [{ employeeId: ids.Lan, name: "Lan" }] }, "the lead waits for the teammate still working, not for the one whose part it accepted");
    assert.deepEqual([team.get("Oanh")?.operational.state, team.get("Lan")?.operational.state], ["available", "executing"], "an accepted part frees its employee at once");
    const waitingOps = await operations();
    assert.deepEqual(
      { ...waitingOps.counts, unassigned: undefined },
      { employees: 7, executing: 1, waiting: 2, available: 4, notReady: 0, waitingFor: { ...zero, owner: 1, team: 1 }, attention: 1, heldAssignments: 3, queuedAssignments: 0, openMissions: 2, decisions: 1, reviews: 1, clarifications: 0, otherDecisions: 0, notices: 0, unassigned: undefined },
    );
    assert.deepEqual(new Map(waitingOps.departments.map((d) => [d.name, d.counts])).get("Research"), { employees: 3, executing: 1, waiting: 1, available: 1, notReady: 0, waitingFor: { ...zero, team: 1 }, attention: 0, heldAssignments: 2, queuedAssignments: 0, openMissions: 1 });
    assert.deepEqual((await roster("?waitingFor=team")).employees.map((x) => x.name), ["Minh"]);

    // The teammate hands in: the lead is woken again, reviews that part, integrates and hands in to the owner.
    lan.open();
    const done = await eventually(cards, (x) => x.get("Minh")?.operational.waiting?.reason === "owner_acceptance", 30_000);
    assert.deepEqual([done.get("Oanh")?.operational.state, done.get("Lan")?.operational.state], ["available", "available"], "accepted parts free their employees");
    assert.equal(done.get("Minh")?.operational.waiting?.responsible.kind, "owner");
    const reviews = await h.sql("SELECT r.purpose, r.scheduling_class FROM workforce.runs r JOIN workforce.assignments a ON a.account_id = r.account_id AND a.id = r.assignment_id WHERE r.account_id = $1 AND a.mission_id = $2 AND r.employee_id = $3 ORDER BY r.created_at, r.id", [accountId, research, ids.Minh as string]);
    assert.deepEqual(reviews.map((r) => [r.purpose, r.scheduling_class]), [["work", "NEW_WORK"], ["review", "REVIEW"], ["review", "REVIEW"]], "the lead's runs: its own work, then one review per hand-in");
    await accept(research);
    await accept(solo);
  });

  test("a report delivered to Needs me is a notice: apart from the decisions, acknowledged once, by a person of this account", async () => {
    const made = await b.send("POST", "/api/schedules", {
      name: "Monthly vendors",
      rule: { kind: "monthly", timezone: "UTC", localTime: "08:00", dayOfMonth: 1, period: "previous" },
      employeeId: ids.Binh,
      mission: { goal: "[ops-solo] Total the vendor invoices of the period.", deliverables: [{ name: "report.md", required: true }], acceptanceCriteria: ["The total is right"] },
      recipients: [{ address: h.user?.email as string, channel: "inbox" }],
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const s = made.body as ScheduleView;
    assert.equal(await h.app.get(SchedulesService).tick(Date.parse(s.next[0]?.dueAt ?? "") + 60_000), 1);
    const occ = (await b.get(`/api/schedules/${s.id}/occurrences`)).body as { missionId: string }[];
    const missionId = occ[0]?.missionId as string;
    await eventually(() => mission(missionId), (m) => root(m).state === "AWAITING_ACCEPTANCE", 30_000);
    const prior = (await inbox()).counts;
    assert.deepEqual([prior?.total, prior?.notices], [1, 0]);
    await accept(missionId);

    const notices = await eventually(() => inbox("?category=notices"), (x) => x.items.length === 1, 15_000);
    const notice = notices.items[0] as InboxItem;
    assert.deepEqual([notice.kind, notice.missionId], ["report", missionId]);
    const all = await inbox();
    assert.equal(all.items.some((i) => i.kind === "report"), false, "a notice is not among the decisions");
    assert.deepEqual(all.counts, { total: 0, reviews: 0, clarifications: 0, other: 0, notices: 1 });
    assert.equal(all.open, 0);
    const r = await roster();
    assert.deepEqual([r.counts.inbox, r.counts.notices], [0, 1]);
    const ops = await operations();
    assert.deepEqual([ops.counts.decisions, ops.counts.notices], [0, 1]);

    // Another account cannot read it away; a decision is never acknowledged; this account's person reads it, once.
    const other = await h.as("stranger");
    assert.equal((await other.send("POST", `/api/inbox/${notice.id}/acknowledge`, {})).status, 404);
    const read = await b.send("POST", `/api/inbox/${notice.id}/acknowledge`, {});
    assert.equal(read.status, 200, JSON.stringify(read.body));
    assert.deepEqual([(read.body as InboxItem).state, (read.body as InboxItem).resolution], ["resolved", "read"]);
    const again = await b.send("POST", `/api/inbox/${notice.id}/acknowledge`, {});
    assert.deepEqual([again.status, codeOf(again)], [404, "not_found"]);
    assert.deepEqual((await inbox()).counts, { total: 0, reviews: 0, clarifications: 0, other: 0, notices: 0 });
    assert.equal((await inbox("?state=history")).items.some((i) => i.id === notice.id && i.resolution === "read"), true, "kept in the history");
    // A decision is not a notice: acknowledging one changes nothing.
    const research = await give("Quick memo", "[ops-solo] Write a memo.", { kind: "employee", employeeId: ids.Chi });
    await eventually(() => mission(research), (m) => root(m).state === "AWAITING_ACCEPTANCE", 30_000);
    const decision = (await inbox()).items.find((i) => i.missionId === research) as InboxItem;
    assert.equal((await b.send("POST", `/api/inbox/${decision.id}/acknowledge`, {})).status, 404);
    assert.equal((await inbox()).items.some((i) => i.id === decision.id), true, "the decision is still open");
    await accept(research);
  });

  test("beyond one page: the keyset cursor survives its employee leaving the filter, every card is read, and the CEO's records see the CEO", async () => {
    const large = await h.as("large");
    const conn = ((await large.get("/api/connections")).body as { connections: RuntimeConnection[] }).connections.find((x) => x.runtime === "claude" && x.auth === "connected") as RuntimeConnection;
    assert.equal((await large.send("POST", "/api/office/setup", { name: "Large Co" })).status, 200);
    const ops = ((await large.send("POST", "/api/office/departments", { name: "Ops" })).body as Department).id;
    const spare = ((await large.send("POST", "/api/office/departments", { name: "Spare" })).body as Department).id;
    const made: string[] = [];
    for (let i = 0; i < 105; i += 15) made.push(...(await Promise.all(Array.from({ length: Math.min(15, 105 - i) }, (_, j) => hire(large, conn, `Member ${String(i + j + 1).padStart(3, "0")}`, { department: ops })))));
    const ceo = await hire(large, conn, "Zed", { lead: true });
    const read = async (query = ""): Promise<Roster> => (await large.get(`/api/office/roster${query}`)).body as Roster;
    await eventually(read, (r) => r.counts.ready === 106, 120_000);
    assert.equal((await large.send("POST", "/api/office/appointments", { role: "ceo", employeeId: ceo, reason: "leadership" })).status, 201);
    assert.equal(made.length, 105);

    // The roster: 100 a page, the company's counts, how many the filter matches.
    const first = await read(`?department=${ops}`);
    assert.deepEqual([first.employees.length, first.filteredTotal, first.counts.employees], [100, 105, 106]);
    assert.ok(first.nextCursor !== null);
    // The employee the cursor stopped at leaves the filter (and the office's version moves): the next page still starts
    // after it -- never at page 1 again.
    const last = first.employees.at(-1) as EmployeeCard;
    const moved = await large.send("POST", `/api/employees/${last.id}/department`, { departmentId: spare }, ifMatch(last.version));
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    const second = await read(`?department=${ops}&cursor=${first.nextCursor}`);
    assert.ok(second.version > first.version);
    assert.equal(second.employees.length, 5);
    const seen = new Set(first.employees.map((x) => x.id));
    assert.equal(second.employees.some((x) => seen.has(x.id)), false, "nothing of page 1 again");
    assert.deepEqual(second.employees.map((x) => x.name), ["Member 101", "Member 102", "Member 103", "Member 104", "Member 105"], "the rest, in order");
    assert.equal(second.filteredTotal, 104);
    assert.equal(second.nextCursor, null);
    // A cursor the office never gave is refused, never read as "from the start".
    const bad = await large.get(`/api/office/roster?cursor=${Buffer.from("not a key").toString("base64url")}`);
    assert.deepEqual([bad.status, codeOf(bad)], [400, "invalid_cursor"]);

    // The operations read: every card (under its bound), with the company's and each department's counts.
    const whole = (await large.get("/api/office/operations")).body as OfficeOperations;
    assert.deepEqual([whole.employees.length, whole.nextCursor, whole.counts.employees, whole.counts.available], [106, null, 106, 106]);
    assert.deepEqual(whole.departments.map((d) => [d.name, d.counts.employees]), [["Ops", 104], ["Spare", 1]], "the Software Factory is there only once the owner sets it up");
    assert.equal(whole.counts.unassigned.employees, 1);
    assert.equal(whole.employees.at(-1)?.name, "Zed", "no department: last");

    // The CEO's records: the CEO is read whatever page the roster would put it on, and the counts are the company's.
    const report = await large.send("POST", "/api/executive/conversations", { report: "status" }, key());
    assert.equal(report.status, 201, JSON.stringify(report.body));
    const d = (await large.get(`/api/executive/conversations/${(report.body as ExecutiveSent).conversationId}`)).body as ExecutiveConversationDetail;
    const facts = new Map((d.messages[0]?.report?.facts ?? []).map((f) => [f.label, f.value]));
    assert.equal(facts.get("CEO"), "Zed — Available");
    assert.match(facts.get("Employees") ?? "", /^106: 0 executing, 0 waiting/);
  });
});
