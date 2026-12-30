// WHAT WAITS IN ORBIT ITSELF, AS ORBIT TODAY READS IT (0.9.0, P03, F2), against real PostgreSQL and a team of scripted
// employees: a decision a person owes, an approval, a lead's review and a mail whose fate nobody knows are each said once,
// with whose turn it is, whose work waits for it and of which mission. A lead's review is the lead's; what a person must
// decide first for it is named on it. It is read where it is decided: reading it writes nothing, and what was settled is
// gone from the next look. And (P04, F3) so it is on the page: each decision once, the lead's review among what is waited
// for, and what was settled among the handled, with how.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { DEFAULT_PRESETS, TODAY_GROUPS, type AssignmentView, type EmployeeDetail, type MissionAccepted, type MissionDetail, type RuntimeConnection, type TodayBoard, type TodayItemDetail, type TodayItemView } from "@orbit-web/contracts";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { OrbitWorkReader } from "../../src/contexts/today/application/orbit-work.js";
import { orbitKey, type OrbitWork } from "../../src/contexts/today/domain/orbit-work.js";
import { DecisionRepository } from "../../src/contexts/work/infrastructure/decisions.js";
import { systemContext } from "../../src/modules/auth/principal.js";
import { ApprovalService } from "../../src/modules/governance/approvals.service.js";
import { program } from "../../src/testing/fake-process.js";
import { FakeSandboxProvider, scriptedEmployee, type ToolCaller } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness } from "../../src/testing/harness.js";
import { ifMatch, ok } from "../../src/testing/today-kit.js";

const ENV = { ORBIT_WEB_SANDBOX_HOST: "127.0.0.1", ORBIT_WEB_WORKER_TICK_MS: "100", ORBIT_WEB_RUN_HEARTBEAT_MS: "300", ORBIT_WEB_RECOVERY_SWEEP_MS: "500", ORBIT_WEB_STOP_GRACE_MS: "300", ORBIT_WEB_CAPACITY_CPU: "16", ORBIT_WEB_CAPACITY_MEMORY: "64g", ORBIT_WEB_CAPACITY_RESERVE_CPU: "0%", ORBIT_WEB_CAPACITY_RESERVE_MEMORY: "0%" };

describe("Orbit's own work: what waits, whose turn it is, and who waits for it", () => {
  let h: Harness;
  let b: Browser;
  let bob: Browser;
  const sandbox = new FakeSandboxProvider();
  const ids: Record<string, string> = {};
  let handIn = (): void => undefined;
  const lanMay = new Promise<void>((resolve) => (handIn = resolve));

  async function hire(name: string, connection: RuntimeConnection, canDelegate = false): Promise<void> {
    const model = connection.catalog.models[0];
    const execution = { runtime: "claude", connectionId: connection.id, model: model?.id, effort: model?.efforts[0] ?? null, webSearch: false, orbitPlugin: false };
    const profile = { title: canDelegate ? "Team lead" : "Analyst", duties: "Reports.", instructions: "", skills: [], languages: ["en"], knowledge: [], execution, handoffStandard: "", reportingRule: "", canDelegate, maxAssistants: 0, canHirePermanent: false };
    const { id } = ok<EmployeeDetail>(await b.send("POST", "/api/employees", { name, profile, resources: DEFAULT_PRESETS[0]?.profile, skipProbation: true, skipReason: "a test employee" }), 201);
    ids[name] = (await eventually(async () => ok<EmployeeDetail>(await b.get(`/api/employees/${id}`)), (e) => e.sandbox.state === "READY")).id;
  }
  const mission = async (id: string): Promise<MissionDetail> => ok(await b.get(`/api/missions/${id}`));
  async function give(to: string, title: string, goal: string, deadline: string | null = null): Promise<string> {
    const body = { title, goal, targetEmployeeId: ids[to], whenBusy: "reject", deliverables: [{ name: "report.md", required: true }], acceptanceCriteria: [], ...(deadline === null ? {} : { deadline }) };
    return ok<MissionAccepted>(await b.send("POST", "/api/missions", body, { "idempotency-key": randomUUID() }), 201).missionId;
  }
  const until = async (id: string, state: string, of: "root" | "part" = "root"): Promise<AssignmentView> => {
    const one = (m: MissionDetail): AssignmentView | undefined => m.assignments.find((a) => (a.parentId === null) === (of === "root"));
    return one(await eventually(() => mission(id), (m) => one(m)?.state === state, 30_000)) as AssignmentView;
  };
  const waiting = async (of: Browser = b): Promise<Map<string, OrbitWork>> => {
    const { work, more } = await h.app.get(OrbitWorkReader).waiting(of.accountId as string);
    assert.equal(more, false);
    assert.equal(new Set(work.map((w) => w.key)).size, work.length, "each is said once");
    return new Map(work.map((w) => [w.key, w]));
  };
  // What the page shows, by group: each thing's kind, why it stands where it does, and whose move it is.
  const board = async (of: Browser = b): Promise<TodayBoard> => ok(await of.get("/api/today"));
  const shown = (x: TodayBoard): Record<string, string[]> =>
    Object.fromEntries(TODAY_GROUPS.map((g) => [g, x.groups[g].items.map((i: TodayItemView) => `${i.type} · ${i.tier} · ${i.turn?.name ?? "the person"} · for ${i.waiting?.name ?? "nobody"}`)]));
  const said = (w: OrbitWork | undefined): unknown[] => [w?.type, w?.mission?.title ?? null, w?.turn?.name ?? "the person", w?.waiting?.name ?? null, w?.notice];
  const asked = (account: Browser, summary: string, runId: string | null) =>
    h.app.get(ApprovalService).request(systemContext("a-test", account.accountId), { action: "connector.write", environment: "development", fingerprint: randomUUID(), params: {}, summary, decisionId: null, workspaceId: null, agentId: null, runId, change: null });

  before(async () => {
    h = await startHarness({ overrides: [[SANDBOX_PROVIDER, sandbox]], env: ENV });
    b = h.owner as Browser;
    bob = await h.as("bob", { connect: false });
    const connection = ok<{ connections: RuntimeConnection[] }>(await b.get("/api/connections")).connections.find((c) => c.runtime === "claude") as RuntimeConnection;
    ok(await b.send("POST", "/api/office/setup", { name: "An office" }));
    sandbox.cli.on(program("claude"), {
      spawn: scriptedEmployee(async (t: ToolCaller) => {
        const file = async (name: string): Promise<void> => {
          await t.call("write_file", { path: `/output/${name}`, content: "# Done\n" });
          await t.call("submit_handoff", { summary: "Done." });
        };
        if (t.prompt.includes("[part]") && !t.prompt.includes("The parts you gave your team")) {
          await lanMay;
          await file("a.md");
        } else if (t.prompt.includes("[ask]")) await t.call("ask_question", { question: "Which price point should we assume?" });
        else if (t.prompt.includes("[work]")) await file("report.md");
        else if (t.prompt.includes("[plan]") && !t.prompt.includes("The parts you gave your team")) await t.call("delegate", { parts: [{ key: "a", employee: "Lan", title: "The figures", goal: "[part] The figures.", deliverables: ["a.md"] }] });
      }),
    });
    await hire("Mai", connection, true);
    for (const name of ["Lan", "Binh", "Khoa"]) await hire(name, connection);
    ok(await b.send("POST", `/api/employees/${ids.Mai}/delegation-grants`, { target: { kind: "employee", employeeId: ids.Lan }, note: "leads her in this test" }), 201);
  });
  after(async () => {
    handIn();
    await h?.close();
  });

  const missions: Record<string, string> = {};

  test("each that waits is said once, with whose turn it is, whose work waits for it and of which mission", async () => {
    const deadline = new Date(Date.now() + 3 * 86_400_000).toISOString();
    missions.team = await give("Mai", "The quarter's report", "[plan] Report on the quarter.");
    missions.question = await give("Binh", "Price the product", "[ask] Price it.");
    missions.result = await give("Khoa", "Compare the vendors", "[work] Compare them.", deadline);
    // The lead is paused before its part is handed in: the review is still the lead's.
    const lead = await until(missions.team, "WAITING_FOR_SUBORDINATES");
    await h.sql("UPDATE workforce.assignments SET state = 'PAUSED', paused_from = 'WAITING_FOR_SUBORDINATES', reason = 'Paused for the audit.' WHERE id = $1", [lead.id]);
    handIn();
    const part = await until(missions.team, "AWAITING_ACCEPTANCE", "part");
    const result = await until(missions.result, "AWAITING_ACCEPTANCE");
    await until(missions.question, "BLOCKED");
    const run = String((await h.sql("SELECT id FROM workforce.runs WHERE assignment_id = $1", [result.id]))[0]?.id);
    const approval = await asked(b, "Comment on acme/app#12", run);
    await h.app.get(DecisionRepository).open({ orbitId: b.accountId as string, kind: "report", missionId: missions.result, assignmentId: null, title: "Report: Compare the vendors", reason: "Delivered to you.", waiting: null, deadline: null, pin: { assignmentVersion: null, handoffDigest: null, deliveryId: null }, dedupKey: "report:test" });

    const list = await waiting();
    const decisions = [...list.values()].filter((w) => w.kind === "decision");
    assert.deepEqual(decisions.map(said).sort(), [["acceptance", "Compare the vendors", "the person", "Khoa", false], ["information", "Price the product", "the person", "Binh", false], ["report", "Compare the vendors", "the person", null, true]]);
    const question = decisions.find((d) => d.type === "information");
    assert.equal(question?.reason, "Which price point should we assume?");
    assert.equal(decisions.find((d) => d.type === "acceptance")?.dueAt, deadline, "its real deadline");
    assert.equal(question?.dueAt, null, "and none where there is none");

    const review = list.get(orbitKey("review", part.id));
    assert.deepEqual([...said(review), review?.title, review?.needs], ["lead_paused", "The quarter's report", "Mai", "Lan", false, "The figures", []]);
    assert.match(review?.reason ?? "", /Mai's work is paused: Paused for the audit\./);
    const approved = list.get(orbitKey("approval", approval.id));
    assert.deepEqual([...said(approved), approved?.title, approved?.dueAt], ["connector.write", "Compare the vendors", "the person", "Khoa", false, "Comment on acme/app#12", approval.expiresAt]);
    assert.equal(list.size, 5);
    assert.deepEqual([...(await waiting(bob)).values()], [], "another account's is not there");
  });

  test("on the page: what the person decides, once each; the lead's review among what is waited for; the report to read is nothing to do", async () => {
    const x = await board();
    assert.deepEqual(shown(x), {
      decide: ["connector.write · blocking · the person · for Khoa", "information · blocking · the person · for Binh", "acceptance · review · the person · for Khoa"],
      today: ["report · follow_up · the person · for nobody"],
      waiting: ["lead_paused · review · Mai · for Lan"],
      delegated: [],
      done: [],
    });
    assert.deepEqual([x.needsYou, x.counts.decide, x.counts.waiting], [3, 3, 1]);
    assert.deepEqual(x.waitingForYou.map((w) => [w.name, w.items, w.employeeId !== null]), [["Khoa", 2, true], ["Binh", 1, true]]);
    assert.equal(x.setup.company, true);
    const review = x.groups.waiting.items[0] as TodayItemView;
    const one = ok<TodayItemDetail>(await b.get(`/api/today/items/${review.key}`));
    assert.deepEqual([one.item, one.history, one.rounds, one.links], [review, [], [], []], "its story is the mission's, and is read there");
    assert.equal((await bob.get(`/api/today/items/${review.key}`)).status, 404);
    // Whatever is open in Needs me and in Governance is here, and nothing else is a decision.
    const needs = ok<{ open: number }>(await b.get("/api/inbox")).open;
    const approvals = ok<{ approvals: unknown[] }>(await b.get("/api/governance/approvals?state=pending")).approvals.length;
    assert.equal(x.counts.decide, needs + approvals);
  });

  test("a lead that waits for a person: the review names that decision, and the decision is there by itself", async () => {
    const list = await waiting();
    const review = [...list.values()].find((w) => w.kind === "review") as OrbitWork;
    const lead = String((await h.sql("SELECT parent_id FROM workforce.assignments WHERE id = $1", [review.assignmentId]))[0]?.parent_id);
    await h.sql("UPDATE workforce.assignments SET state = 'BLOCKED', blocked_from = 'WAITING_FOR_SUBORDINATES', paused_from = NULL, reason = 'The model is not available.' WHERE id = $1", [lead]);
    await h.app.get(DecisionRepository).open({ orbitId: b.accountId as string, kind: "blocked", missionId: missions.team as string, assignmentId: lead, title: "Work is blocked", reason: "The model is not available.", waiting: null, deadline: null, pin: { assignmentVersion: 1, handoffDigest: null, deliveryId: null }, dedupKey: `blocked:${lead}` });
    const now = await waiting();
    const blocked = [...now.values()].find((w) => w.type === "blocked") as OrbitWork;
    assert.deepEqual([blocked.kind, ...said(blocked)], ["decision", "blocked", "The quarter's report", "the person", "Mai", false]);
    assert.deepEqual([now.get(review.key)?.type, now.get(review.key)?.turn?.name, now.get(review.key)?.needs], ["lead_blocked", "Mai", [blocked.key]]);
    assert.equal(now.size, list.size + 1);
    const x = await board();
    const [first] = x.groups.decide.items.filter((i) => i.type === "blocked");
    assert.deepEqual([first?.tier, first?.waiting?.name], ["blocking", "Mai"]);
    assert.deepEqual(x.groups.waiting.items.map((i) => [i.type, i.needs]), [["lead_blocked", [{ key: blocked.key, type: "blocked", title: "Work is blocked" }]]], "the lead's move, once the person made theirs");
  });

  test("a mail whose fate nobody knows waits for a person to say whether it went", async () => {
    const [connection, grant, mail] = [randomUUID(), randomUUID(), randomUUID()];
    await h.sql("INSERT INTO email.connections (id, account_id, provider, subject, mailbox, scopes, can_read, can_send, state, connected_at, connected_by, created_at, updated_at) VALUES ($1, $2, 'google', 's', 'sales@acme.example', '{}', true, true, 'reauth_required', now(), 'a', now(), now())", [connection, b.accountId]);
    await h.sql("INSERT INTO email.mailbox_grants (id, account_id, employee_id, connection_id, folder_ids, folder_names, attachments, may_reply, may_send, recipients, created_by, created_at) VALUES ($1, $2, $3, $4, '{INBOX}', '{}', false, true, true, '{@y.example}', 'a', now())", [grant, b.accountId, ids.Khoa as string, connection]);
    const insert = (id: string, state: string, subject: string): Promise<unknown> =>
      h.sql(
        "INSERT INTO email.outbound (id, account_id, connection_id, employee_id, grant_id, mission_id, operation, to_addresses, subject, body_text, content_digest, internet_message_id, state, reason, attempts, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, 'send', '{x@y.example}', $7, 'Hello.', repeat('a', 64), $8, $9, 'Google did not answer.', 1, now(), now())",
        [id, b.accountId, connection, ids.Khoa as string, grant, missions.result as string, subject, `<${id}@orbit>`, state],
      );
    await insert(mail, "unknown", "The offer");
    await insert(randomUUID(), "failed", "Another");
    const list = await waiting();
    assert.deepEqual([...list.values()].filter((w) => w.kind === "email").map((w) => [w.key, w.title, w.reason, ...said(w)]), [[orbitKey("email", mail), "The offer", "Google did not answer.", "unknown", "Compare the vendors", "the person", "Khoa", false]]);
  });

  test("what was settled is gone, and an approval past its time is no longer asked -- reading it wrote nothing", async () => {
    const before = await waiting();
    const result = await until(missions.result as string, "AWAITING_ACCEPTANCE");
    const digest = (await mission(missions.result as string)).handoffs.find((x) => x.assignmentId === result.id)?.digest;
    ok(await b.send("POST", `/api/assignments/${result.id}/accept`, { handoffDigest: digest }, ifMatch(result.version)));
    await h.sql("UPDATE governance.approvals SET expires_at = now() - interval '1 minute' WHERE account_id = $1", [b.accountId]);
    const records = async (): Promise<unknown> => (await h.sql("SELECT (SELECT count(*) FROM governance.audit_events) AS audited, (SELECT string_agg(state, ',') FROM governance.approvals) AS approvals"))[0];
    const [was, now, is] = [await records(), await waiting(), await records()];
    assert.deepEqual(is, was);
    const gone = [...before.values()].filter((w) => !now.has(w.key)).map((w) => w.type);
    assert.deepEqual(gone.sort(), ["acceptance", "connector.write"]);
    // It is among what was handled, with how it was settled -- and has its address still.
    const x = await board();
    assert.deepEqual(x.groups.done.items.map((i) => [i.type, i.done?.how, i.done?.said]).sort(), [["acceptance", "settled", "accepted"], ["connector.write", "settled", "expired"]]);
    const accepted = x.groups.done.items.find((i) => i.type === "acceptance") as TodayItemView;
    assert.equal(ok<TodayItemDetail>(await b.get(`/api/today/items/${accepted.key}`)).item.done?.said, "accepted");
    assert.equal(x.groups.decide.items.some((i) => i.key === accepted.key), false);
  });

  test("an account with no company still has the approvals its chats ask for", async () => {
    const { id } = await asked(bob, "Push feature/x to origin", null);
    assert.deepEqual([...(await waiting(bob)).values()].map((w) => [w.key, ...said(w)]), [[orbitKey("approval", id), "connector.write", null, "the person", null, false]]);
    assert.equal((await waiting()).has(orbitKey("approval", id)), false);
  });
});
