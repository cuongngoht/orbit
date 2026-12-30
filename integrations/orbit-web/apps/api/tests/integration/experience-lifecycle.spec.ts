// EXPERIENCE LIFECYCLE, SWEEP, AND OWNER MODERATION (0.8.2, P6-4), end to end through HTTP on real PostgreSQL:
//   - Owner inspects an employee's notes (GET /api/employees/:id/experiences, GET /api/experiences/:id) with live grant
//     status and immutable history;
//   - Owner quarantines, restores (blocked while a grant is revoked, succeeds once re-granted and re-publishes with a
//     fresh job key), and permanently retires notes with If-Match concurrency;
//   - Revoking a grant via AccessHooks immediately quarantines active notes resting on that grant and removes their
//     desk file;
//   - SandboxReady immediately wakes a deferred experience.publish job without waiting out its defer;
//   - Archiving an employee retires its active notes;
//   - ExperienceLifecycle.sweep() catches time-based grant expirations;
//   - Cross-account isolation refuses all access with 404.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  DEFAULT_PRESETS,
  type EmployeeAccess,
  type EmployeeDetail,
  type ExperienceDetail,
  type ExperiencePage,
  type McpServerView,
  type MissionAccepted,
  type MissionDetail,
  type RuntimeConnection,
} from "@orbit-web/contracts";
import { AttemptInputs } from "../../src/contexts/execution/application/attempt-inputs.js";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { ExperienceLifecycle } from "../../src/contexts/intelligence/application/experience-lifecycle.js";
import { ExperiencePublisher } from "../../src/contexts/intelligence/application/experience-publisher.js";
import { Outbox } from "../../src/contexts/shared/infrastructure/outbox.js";
import { MCP_ADDRESS_POLICY, type McpAddressPolicy } from "../../src/modules/mcp-servers/mcp-client.js";
import { startFakeMcp, type FakeMcp } from "../../src/testing/fake-mcp.js";
import { program } from "../../src/testing/fake-process.js";
import { FakeSandboxProvider, scriptedEmployee, type ToolCaller } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness, type Reply } from "../../src/testing/harness.js";

const FAST = { ORBIT_WEB_SANDBOX_HOST: "127.0.0.1", ORBIT_WEB_WORKER_TICK_MS: "100", ORBIT_WEB_RUN_HEARTBEAT_MS: "300", ORBIT_WEB_RECOVERY_SWEEP_MS: "500", ORBIT_WEB_RUN_LEASE_MS: "2000", ORBIT_WEB_STOP_GRACE_MS: "300" };
const DIR = "/work/.orbit/experience";
const ifMatch = (v: number) => ({ "if-match": `"${v}"` });

function ok<T>(r: Reply): T {
  assert.ok(r.status === 200 || r.status === 201, `${r.status} ${JSON.stringify(r.body).slice(0, 400)}`);
  return r.body as T;
}

const lesson = (title: string) =>
  `${JSON.stringify({ kind: "lesson", title, summary: `${title} summary.`, tags: ["ops"], evidence: [] }, null, 2)}\n---\nDetailed body for ${title}.\n`;

describe("experience lifecycle, sweep and owner moderation (P6-4)", () => {
  let h: Harness;
  let b: Browser;
  let other: Browser;
  let kb: FakeMcp;
  let server: McpServerView;
  const sandbox = new FakeSandboxProvider();
  const staff: Record<string, EmployeeDetail> = {};
  const account = () => h.accountId as string;

  const sandboxOf = async (who: string): Promise<string> => String((await h.sql("SELECT id FROM workforce.sandboxes WHERE account_id = $1 AND employee_id = $2", [account(), staff[who]?.id as string]))[0]?.id);
  const keptOn = async (who: string): Promise<Map<string, Buffer>> => sandbox.kept.get(await sandboxOf(who)) ?? new Map();
  const mission = async (id: string) => ok<MissionDetail>(await b.get(`/api/missions/${id}`));

  async function produceActiveNote(who: string, noteName: string, extra = ""): Promise<ExperienceDetail> {
    const goal = `Task ${noteName} [note:${noteName}]${extra}`;
    const created = await b.send("POST", "/api/missions", { title: goal.slice(0, 60), goal, targetEmployeeId: staff[who]?.id, whenBusy: "enqueue", deliverables: [{ name: "report.md", required: true }], acceptanceCriteria: [] }, { "idempotency-key": `lc-${who}-${noteName}-${Date.now()}` });
    assert.ok(created.status === 201 || created.status === 202);
    const mid = (created.body as MissionAccepted).missionId;
    await eventually(() => mission(mid), (m) => m.handoffs.length === 1 && m.assignments.some((a) => a.parentId === null && a.state === "AWAITING_ACCEPTANCE"), 15_000);
    await eventually(() => h.sql("SELECT state FROM intelligence.experiences WHERE account_id = $1 AND mission_id = $2", [account(), mid]), (rows) => rows.length === 1 && rows[0]?.state === "validated", 15_000);
    const m = await mission(mid);
    const root = m.assignments.find((a) => a.parentId === null);
    ok(await b.send("POST", `/api/assignments/${root?.id}/accept`, { handoffDigest: m.handoffs[0]?.digest }, ifMatch(root?.version as number)));
    const rows = await eventually(() => h.sql("SELECT id, state FROM intelligence.experiences WHERE account_id = $1 AND mission_id = $2", [account(), mid]), (r) => r.length === 1 && r[0]?.state === "active", 15_000);
    return ok<ExperienceDetail>(await b.get(`/api/experiences/${String(rows[0]?.id)}`));
  }

  before(async () => {
    kb = await startFakeMcp({
      tools: [{ name: "search", description: "Search KB", inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] }, annotations: { readOnlyHint: true } }],
      call: () => ({ content: [{ type: "text", text: "Export CSV." }] }),
    });
    const local: McpAddressPolicy = { allows: (address, port) => address === "127.0.0.1" && port === kb.port };
    h = await startHarness({ overrides: [[SANDBOX_PROVIDER, sandbox], [MCP_ADDRESS_POLICY, local]], env: FAST });
    sandbox.readInput = (p) => h.app.get(AttemptInputs).read(p);
    b = h.owner as Browser;
    other = await h.as("other-xp");
    assert.equal((await b.send("POST", "/api/office/setup", { name: "Lifecycle Office" })).status, 200);
    server = ok<McpServerView>(await b.send("POST", "/api/mcp-servers", { name: "Docs KB", url: kb.url, auth: { kind: "none" } }));
    // Adding a server opens it to the whole company: closed here, so that what an employee holds is its own rule's.
    ok(await b.send("PUT", "/api/company/access", { rules: [{ kind: "mcp_server", resourceId: server.id, mode: "NO_ACCESS" }] }));
    const connection = ((await b.get("/api/connections")).body as { connections: RuntimeConnection[] }).connections.find((c) => c.runtime === "claude" && c.auth === "connected") as RuntimeConnection;
    const model = connection.catalog.models[0] as { id: string; efforts: string[] };
    sandbox.cli.on(program("claude"), {
      spawn: scriptedEmployee(async (t: ToolCaller) => {
        if (t.prompt.includes("[kb]")) await t.call("kb_docskb_search", { query: "csv" });
        for (const m of t.prompt.matchAll(/\[note:([a-z0-9-]+)\]/g)) {
          await t.call("write_file", { path: `${DIR}/${m[1]}.md`, content: lesson(`Lesson ${m[1] as string}`) });
        }
        await t.call("write_file", { path: "/output/report.md", content: "Done.\n" });
        await t.call("submit_handoff", { summary: "Done." });
      }),
    });
    for (const name of ["An", "Binh", "Chi"]) {
      const hired = await b.send("POST", "/api/employees", {
        name,
        profile: { title: "Analyst", duties: "Reports.", instructions: "", skills: [], languages: ["en"], knowledge: [], execution: { runtime: "claude", connectionId: connection.id, model: model.id, effort: model.efforts[0] ?? null, webSearch: false, orbitPlugin: false }, handoffStandard: "", reportingRule: "", canDelegate: false, maxAssistants: 0, canHirePermanent: false },
        resources: DEFAULT_PRESETS[0]?.profile,
        skipProbation: true,
        skipReason: "test",
      });
      assert.equal(hired.status, 201);
      staff[name] = await eventually(async () => (await b.get(`/api/employees/${(hired.body as EmployeeDetail).id}`)).body as EmployeeDetail, (d) => d.sandbox.state === "READY");
    }
    ok<EmployeeAccess>(await b.send("PUT", `/api/employees/${staff.An?.id}/access`, { rules: [{ kind: "mcp_server", resourceId: server.id, mode: "READ_ONLY" }] }));
  });

  after(async () => {
    await h.close();
    await kb.close();
  });

  test("owner lists, inspects, quarantines, restores and retires a note with If-Match concurrency and account isolation", async () => {
    const active = await produceActiveNote("An", "csv-export");
    assert.equal(active.experience.state, "active");
    assert.equal(active.body, "Detailed body for Lesson csv-export.");
    assert.ok(active.history.length >= 4);

    // List with filters & counts
    const listed = ok<ExperiencePage>(await b.get(`/api/employees/${staff.An?.id}/experiences?state=active&kind=lesson&q=csv`));
    assert.equal(listed.items.length, 1);
    assert.equal(listed.items[0]?.id, active.experience.id);
    assert.equal(listed.counts.active, 1);

    // Cross-account isolation
    assert.equal((await other.get(`/api/employees/${staff.An?.id}/experiences`)).status, 404);
    assert.equal((await other.get(`/api/experiences/${active.experience.id}`)).status, 404);
    assert.equal((await other.send("POST", `/api/experiences/${active.experience.id}/quarantine`, { reason: "hijack" }, ifMatch(active.experience.version))).status, 404);

    // Missing If-Match -> 428; stale If-Match -> 412
    assert.equal((await b.send("POST", `/api/experiences/${active.experience.id}/quarantine`, { reason: "check" })).status, 428);
    assert.equal((await b.send("POST", `/api/experiences/${active.experience.id}/quarantine`, { reason: "check" }, ifMatch(active.experience.version + 99))).status, 412);

    // Quarantine removes desk file and records owner actor in history
    const quarantined = ok<ExperienceDetail>(await b.send("POST", `/api/experiences/${active.experience.id}/quarantine`, { reason: "Needs verification" }, ifMatch(active.experience.version)));
    assert.equal(quarantined.experience.state, "quarantined");
    assert.match(quarantined.history.at(-1)?.actor ?? "", /^owner:/);
    await eventually(async () => (await keptOn("An")).has(active.experience.id), (has) => !has, 15_000);

    // Restore re-publishes with a fresh versioned job key and puts the file back on the desk
    const restored = ok<ExperienceDetail>(await b.send("POST", `/api/experiences/${active.experience.id}/restore`, { reason: "Verified accurate" }, ifMatch(quarantined.experience.version)));
    assert.ok(restored.experience.state === "accepted" || restored.experience.state === "active");
    const activeAgain = await eventually(async () => ok<ExperienceDetail>(await b.get(`/api/experiences/${active.experience.id}`)), (d) => d.experience.state === "active", 15_000);
    assert.equal((await keptOn("An")).has(active.experience.id), true);

    // Retire permanently ends the note and refuses restore
    const retired = ok<ExperienceDetail>(await b.send("POST", `/api/experiences/${active.experience.id}/retire`, { reason: "Superseded manually" }, ifMatch(activeAgain.experience.version)));
    assert.equal(retired.experience.state, "retired");
    await eventually(async () => (await keptOn("An")).has(active.experience.id), (has) => !has, 15_000);
    assert.equal((await b.send("POST", `/api/experiences/${active.experience.id}/restore`, { reason: "try again" }, ifMatch(retired.experience.version))).status, 409);
  });

  test("revoking access immediately quarantines active notes resting on it, blocks restore until it is given back, and a change no hook told of is caught by the sweep", async () => {
    const note = await produceActiveNote("An", "kb-note", " [kb]");
    assert.deepEqual(note.experience.dependencies, [`knowledge:${server.id}`]);
    assert.deepEqual(note.ungrantedDependencies, []);

    // Restrict KB access -> AccessHooks triggers ExperienceLifecycle.checkGrants immediately
    ok<EmployeeAccess>(await b.send("PUT", `/api/employees/${staff.An?.id}/access`, { rules: [{ kind: "mcp_server", resourceId: server.id, mode: "NO_ACCESS" }] }));
    const afterRevoke = await eventually(async () => ok<ExperienceDetail>(await b.get(`/api/experiences/${note.experience.id}`)), (d) => d.experience.state === "quarantined", 15_000);
    assert.deepEqual(afterRevoke.ungrantedDependencies, [`knowledge:${server.id}`]);
    await eventually(async () => (await keptOn("An")).has(note.experience.id), (has) => !has, 15_000);

    // Restore refused while grant is not held
    const refused = await b.send("POST", `/api/experiences/${note.experience.id}/restore`, { reason: "restore early" }, ifMatch(afterRevoke.experience.version));
    assert.equal(refused.status, 409);

    // Give KB access back -> restore succeeds and becomes active again
    ok<EmployeeAccess>(await b.send("PUT", `/api/employees/${staff.An?.id}/access`, { rules: [{ kind: "mcp_server", resourceId: server.id, mode: "READ_ONLY" }] }));
    const restored = ok<ExperienceDetail>(await b.send("POST", `/api/experiences/${note.experience.id}/restore`, { reason: "grant restored" }, ifMatch(afterRevoke.experience.version)));
    await eventually(async () => ok<ExperienceDetail>(await b.get(`/api/experiences/${restored.experience.id}`)), (d) => d.experience.state === "active", 15_000);

    // A change made where no hook fires (the employee's own setting removed in the database: it holds nothing of the
    // server again, the company's default) -> ExperienceLifecycle.sweep() quarantines it
    await h.sql("DELETE FROM workforce.access_rules WHERE account_id = $1 AND employee_id = $2 AND resource_kind = 'mcp_server'", [account(), staff.An?.id as string]);
    const swept = await h.app.get(ExperienceLifecycle).sweep(account());
    assert.ok(swept.quarantined >= 1);
    const expiredNote = ok<ExperienceDetail>(await b.get(`/api/experiences/${note.experience.id}`));
    assert.equal(expiredNote.experience.state, "quarantined");
  });

  test("SandboxReady immediately wakes a deferred publish job without waiting out its 15-minute defer", async () => {
    // Keep long defer (default 15 minutes) to prove wake actually runs immediately!
    const pub = h.app.get(ExperiencePublisher);
    pub.notReadyMs = 15 * 60_000;
    const goal = "Wake test [note:wake-me]";
    const created = await b.send("POST", "/api/missions", { title: goal, goal, targetEmployeeId: staff.Binh?.id, whenBusy: "enqueue", deliverables: [{ name: "report.md", required: true }], acceptanceCriteria: [] }, { "idempotency-key": `lc-wake-${Date.now()}` });
    const mid = (created.body as MissionAccepted).missionId;
    await eventually(() => mission(mid), (m) => m.handoffs.length === 1 && m.assignments.some((a) => a.parentId === null && a.state === "AWAITING_ACCEPTANCE"), 15_000);
    await eventually(() => h.sql("SELECT id, state FROM intelligence.experiences WHERE account_id = $1 AND mission_id = $2", [account(), mid]), (r) => r.length === 1 && r[0]?.state === "validated", 15_000);
    const noteId = String((await h.sql("SELECT id FROM intelligence.experiences WHERE account_id = $1 AND mission_id = $2", [account(), mid]))[0]?.id);

    // Mark Binh's desk temporarily FAILED before accepting -> publish job defers for 15 minutes
    const sbId = await sandboxOf("Binh");
    await h.sql("UPDATE workforce.sandboxes SET state = 'FAILED' WHERE account_id = $1 AND id = $2", [account(), sbId]);
    const m = await mission(mid);
    const root = m.assignments.find((a) => a.parentId === null);
    ok(await b.send("POST", `/api/assignments/${root?.id}/accept`, { handoffDigest: m.handoffs[0]?.digest }, ifMatch(root?.version as number)));
    await eventually(() => h.sql("SELECT state, run_at > now() + interval '5 minutes' AS deferred FROM workforce.jobs WHERE account_id = $1 AND kind = 'experience.publish' AND dedup_key = $2", [account(), `publish:${noteId}`]), (r) => r.length === 1 && r[0]?.state === "retry_wait" && r[0]?.deferred === true, 15_000);

    // Flip desk back to READY and append SandboxReady event -> ExperienceLifecycle wakes the deferred job immediately!
    await h.sql("UPDATE workforce.sandboxes SET state = 'READY' WHERE account_id = $1 AND id = $2", [account(), sbId]);
    await h.app.get(Outbox).append({ orbitId: account(), actor: "system:test", correlationId: "wake-test" }, [{ type: "SandboxReady", aggregateType: "sandbox", aggregateId: sbId, aggregateVersion: 99, payload: { employeeId: staff.Binh?.id as string, areas: "", reason: null } }]);
    const detail = await eventually(async () => ok<ExperienceDetail>(await b.get(`/api/experiences/${noteId}`)), (d) => d.experience.state === "active", 15_000);
    assert.equal(detail.experience.state, "active");
    assert.equal((await keptOn("Binh")).has(noteId), true);
  });

  test("archiving an employee retires its active notes via ExperienceLifecycle", async () => {
    const note = await produceActiveNote("Chi", "archive-retire");
    assert.equal(note.experience.state, "active");
    const latest = ok<EmployeeDetail>(await b.get(`/api/employees/${staff.Chi?.id}`));
    ok(await b.send("POST", `/api/employees/${staff.Chi?.id}/employment`, { command: "archive", reason: "Role ended" }, ifMatch(latest.version)));
    const retired = await eventually(async () => ok<ExperienceDetail>(await b.get(`/api/experiences/${note.experience.id}`)), (d) => d.experience.state === "retired", 15_000);
    assert.match(retired.experience.reason ?? "", /employee left/i);
  });
});
