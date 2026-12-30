// THE ENTERPRISE API'S INTAKE AND WHAT IT READS (0.8.2), end to end through HTTP on PostgreSQL, with a scripted employee.
//
// A key asks ITS department for a mission made from a template it may use, once per Idempotency-Key and for ever: the
// same request again is the same request, another under the same key is refused. Each request is decided under the
// account's policy with its grant's department -- its mission made at once, or waiting for the owner's approval (every
// request its own), or refused, saying which decision -- and none is taken while the employee it would go to is held for
// a person's security review. Its input is data the mission's root reads, never words of the mission, and a value shaped
// like a key is never taken into it. A service account reads only its own requests and the missions they made: where
// each stands, a feed of what happened to it, and -- once the owner accepted its result -- the accepted hand-in's files.
// Its limits hold under concurrency; every route is in the OpenAPI document; the owner sees every request.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import {
  DEFAULT_PRESETS,
  type ApprovalView,
  type AssignmentView,
  type Department,
  type EmployeeDetail,
  type EnterpriseRequestPage,
  type EnterpriseRequestView,
  type ExternalArtifactList,
  type ExternalEventPage,
  type ExternalMissionView,
  type ExternalTemplateView,
  type IssuedApiKey,
  type MissionAccepted,
  type MissionDetail,
  type MissionTemplateView,
  type RevisionView,
  type RuntimeConnection,
  type ServiceAccountLimits,
  type ServiceAccountView,
} from "@orbit-web/contracts";
import type { Constitution } from "@orbit-web/governance-core";
import { AttemptInputs } from "../../src/contexts/execution/application/attempt-inputs.js";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { ApprovalService } from "../../src/modules/governance/approvals.service.js";
import { program } from "../../src/testing/fake-process.js";
import { FakeSandboxProvider, scriptedEmployee, type ToolCaller } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness, type Reply } from "../../src/testing/harness.js";
import { routesOf } from "../../src/testing/routes.js";

const FAST = { ORBIT_WEB_SANDBOX_HOST: "127.0.0.1", ORBIT_WEB_WORKER_TICK_MS: "100", ORBIT_WEB_RUN_HEARTBEAT_MS: "300", ORBIT_WEB_RECOVERY_SWEEP_MS: "500", ORBIT_WEB_RUN_LEASE_MS: "2000", ORBIT_WEB_STOP_GRACE_MS: "300" };
// The tests ask often; the API's own rates are another spec's.
const RATES = { ORBIT_WEB_API_RATE_PER_KEY: "100000", ORBIT_WEB_API_RATE_PER_ACCOUNT: "1000000" };
const SA = "/api/enterprise/service-accounts";
const ifMatch = (v: number) => ({ "if-match": `"${v}"` });
let n = 0;
const fresh = (): string => `intake-${Date.now()}-${(n += 1)}`;
const sha256 = (b: Buffer | string): string => createHash("sha256").update(b).digest("hex");

// Holds the account's audit chain (its head row, FOR UPDATE) in a transaction of the test's own: a command that records
// itself waits there, its transaction open, until the release lets go.
async function holdChain(url: string, accountId: string): Promise<() => Promise<void>> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  await client.query("BEGIN");
  const held = await client.query("SELECT id FROM governance.audit_chains WHERE id = $1 FOR UPDATE", [`account:${accountId}`]);
  assert.equal(held.rowCount, 1, "the account's chain is there to hold");
  return async () => {
    await client.query("COMMIT");
    await client.end();
  };
}

// What only the input names: never a word of the mission's own.
const SECRET_TICKET = "Kestrel-Delta 88 printer cannot reach the payroll share";

interface Answer {
  status: number;
  body: unknown;
  headers: Headers;
  text: string;
}
const codeOf = (r: { body: unknown }): string => String((r.body as { error?: { code?: string } } | null)?.error?.code ?? "");
const detailsOf = <T>(r: { body: unknown }): T => (r.body as { error: { details: T } }).error.details;
function ok<T>(r: Reply): T {
  assert.ok(r.status === 200 || r.status === 201, `${r.status} ${JSON.stringify(r.body).slice(0, 400)}`);
  return r.body as T;
}

interface Key {
  account: ServiceAccountView;
  secret: string;
}

describe("the Enterprise API: intake, approvals, holds and reads", () => {
  let h: Harness;
  let b: Browser;
  let accountId: string;
  let connection: RuntimeConnection;
  const sandbox = new FakeSandboxProvider();
  const ids: Record<string, string> = {};
  const seen: Record<string, string[]> = {};
  const note = (who: string, what: string) => (seen[who] ??= []).push(what);
  let support: string;
  let billing: string;
  let ticket: MissionTemplateView;
  let invoice: MissionTemplateView;
  let ticketing: Key;
  let helpdesk: Key;
  // The first request's, read by the later tests.
  let first: EnterpriseRequestView;

  const call = async (method: string, path: string, secret: string | null, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> => {
    const r = await fetch(`${h.url}${path}`, {
      method,
      headers: { ...(secret !== null ? { authorization: `Bearer ${secret}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await r.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      /* not JSON: the bytes themselves */
    }
    return { status: r.status, body: parsed, headers: r.headers, text };
  };
  const ask = (k: Key, departmentId: string, body: unknown, key: string | null = fresh()): Promise<Answer> => call("POST", `/api/v1/departments/${departmentId}/missions`, k.secret, body, key === null ? {} : { "idempotency-key": key });
  const asks = (input: Record<string, unknown>, externalRef: string | null = null) => ({ templateId: ticket.id, input, externalRef });

  const hire = async (name: string, departmentId: string | null): Promise<string> => {
    const model = connection.catalog.models[0];
    assert.ok(model !== undefined);
    const r = await b.send("POST", "/api/employees", {
      name,
      profile: { title: "Manager", duties: "Answers tickets.", instructions: "", skills: [], languages: ["en"], knowledge: [], execution: { runtime: "claude", connectionId: connection.id, model: model.id, effort: model.efforts[0] ?? null, webSearch: false, orbitPlugin: false }, handoffStandard: "", reportingRule: "", canDelegate: false, maxAssistants: 0, canHirePermanent: false },
      resources: DEFAULT_PRESETS[0]?.profile,
      skipProbation: true,
      skipReason: "a test employee",
      ...(departmentId !== null ? { departmentId } : {}),
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    ids[name] = (await eventually(async () => (await b.get(`/api/employees/${(r.body as EmployeeDetail).id}`)).body as EmployeeDetail, (x) => x.sandbox.state === "READY")).id;
    return ids[name] as string;
  };
  const department = async (name: string, manager: string): Promise<string> => {
    const d = ok<Department>(await b.send("POST", "/api/office/departments", { name }));
    await hire(manager, d.id);
    assert.equal((await b.send("POST", "/api/office/appointments", { role: "manager", departmentId: d.id, employeeId: ids[manager], reason: "leadership" })).status, 201);
    return d.id;
  };
  const template = async (name: string, departmentId: string, goal: string): Promise<MissionTemplateView> =>
    ok<MissionTemplateView>(
      await b.send("POST", "/api/automation/templates", {
        name,
        document: {
          title: name,
          goal,
          target: { kind: "department", departmentId },
          deliverables: [{ name: "report.md", required: true }],
          acceptanceCriteria: ["Answers it"],
          inputSchema: { type: "object", properties: { ticket: { type: "string", maxLength: 500 }, severity: { type: "integer", minimum: 1, maximum: 5 } }, required: ["ticket"], additionalProperties: false },
        },
      }),
    );
  const keyFor = async (name: string, o: { scopes?: string[]; templateIds?: string[]; departmentId?: string; limits?: Partial<ServiceAccountLimits> } = {}): Promise<Key> => {
    const account = ok<ServiceAccountView>(await b.send("POST", SA, { name, grant: { departmentId: o.departmentId ?? support, scopes: o.scopes ?? ["missions:create", "missions:read", "artifacts:read"], templateIds: o.templateIds ?? [ticket.id], ...(o.limits !== undefined ? { limits: o.limits } : {}) } }));
    const issued = ok<IssuedApiKey>(await b.send("POST", `${SA}/${account.id}/keys`, { expiresInDays: null }));
    return { account, secret: issued.secret };
  };
  const mission = async (id: string): Promise<MissionDetail> => (await b.get(`/api/missions/${id}`)).body as MissionDetail;
  const root = (m: MissionDetail): AssignmentView => m.assignments.find((a) => a.parentId === null) as AssignmentView;
  const until = (id: string, done: (m: MissionDetail) => boolean, ms = 30_000) => eventually(() => mission(id), done, ms);
  const accept = async (id: string): Promise<MissionDetail> => {
    const m = await until(id, (x) => root(x).state === "AWAITING_ACCEPTANCE");
    const handed = m.handoffs.filter((x) => x.assignmentId === root(m).id).at(-1);
    ok(await b.send("POST", `/api/assignments/${root(m).id}/accept`, { handoffDigest: handed?.digest }, ifMatch(root(m).version)));
    return mission(id);
  };
  // A mission the test is done with, out of its employee's way.
  const cancel = async (id: string | null): Promise<void> => {
    if (id === null) return;
    await eventually(
      async () => {
        const r = root(await mission(id));
        if (["CANCELLED", "CANCELLING", "COMPLETED", "FAILED_FINAL"].includes(r.state)) return true;
        return (await b.send("POST", `/api/assignments/${r.id}/cancel`, { reason: "the test is done with it" }, ifMatch(r.version))).status === 200;
      },
      (done) => done,
      30_000,
    );
    await until(id, (m) => m.state !== "open");
  };
  const request = async (k: Key, id: string): Promise<EnterpriseRequestView> => {
    const r = await call("GET", `/api/v1/requests/${id}`, k.secret);
    assert.equal(r.status, 200, r.text);
    return r.body as EnterpriseRequestView;
  };
  // A revision drafted from the policy in effect, edited, validated and published with the owner's confirmation.
  const publish = async (effect: "allow" | "require_approval" | "deny"): Promise<void> => {
    const draft = ok<RevisionView>(await b.send("POST", "/api/governance/revisions", {}));
    const document = draft.document as Constitution;
    const edited: Constitution = { ...document, rules: document.rules.map((r) => (r.action === "enterprise.mission.create" ? { ...r, effect } : r)) };
    ok<RevisionView>(await b.send("PUT", `/api/governance/revisions/${draft.id}`, { document: edited, expectedDigest: draft.digest }));
    const read = ok<RevisionView>(await b.send("POST", `/api/governance/revisions/${draft.id}/validate`));
    ok<RevisionView>(await b.send("POST", `/api/governance/revisions/${draft.id}/publish`, { digest: read.digest, base: read.base, acknowledgedRisk: read.impact?.risk ?? null }));
  };
  const approval = async (id: string): Promise<ApprovalView> => ok<ApprovalView>(await b.get(`/api/governance/approvals/${id}`));
  const ownerRecord = async (requestId: string) => (ok<EnterpriseRequestPage>(await b.get("/api/enterprise/requests?limit=100")).items.find((r) => r.requestId === requestId));
  const missionsOf = async (k: Key): Promise<number> => Number((await h.sql("SELECT count(*) AS n FROM workforce.missions WHERE account_id = $1 AND origin_kind = 'enterprise' AND origin_ref = $2", [accountId, k.account.id]))[0]?.n);

  before(async () => {
    h = await startHarness({ overrides: [[SANDBOX_PROVIDER, sandbox]], env: { ...FAST, ...RATES } });
    sandbox.readInput = (p) => h.app.get(AttemptInputs).read(p);
    b = h.owner as Browser;
    accountId = h.accountId as string;
    connection = ((await b.get("/api/connections")).body as { connections: RuntimeConnection[] }).connections.find((x) => x.runtime === "claude" && x.auth === "connected") as RuntimeConnection;
    assert.equal((await b.send("POST", "/api/office/setup", { name: "Intake office" })).status, 200);
    sandbox.cli.on(program("claude"), {
      spawn: scriptedEmployee(async (t: ToolCaller) => {
        if (t.prompt.includes("[ticket]")) {
          note("ticket:prompt", t.prompt);
          note("ticket:request", (await t.call("read_file", { path: "/input/request.json" })).text);
        }
        await t.call("write_file", { path: "/output/report.md", content: "# Answered\n" });
        await t.call("submit_handoff", { summary: "Answered." });
      }),
    });
    support = await department("Support", "Mai");
    billing = await department("Billing", "Bao");
    ticket = await template("Answer a support ticket", support, "[ticket] Answer the ticket described in the request.");
    invoice = await template("Check an invoice", billing, "[invoice] Check the invoice.");
    ticketing = await keyFor("Ticketing");
    helpdesk = await keyFor("Helpdesk");
  });

  after(async () => {
    await h?.close();
  });

  test("a request makes its mission at once, from the template's words, by its service account, for its department -- and the input is data its root reads", async () => {
    const made = await ask(ticketing, support, asks({ ticket: SECRET_TICKET, severity: 3 }, "T-100"));
    assert.equal(made.status, 202, made.text);
    first = made.body as EnterpriseRequestView;
    assert.deepEqual([first.state, first.departmentId, first.templateId, first.templateRevision, first.externalRef, first.decisionId, first.reason], ["accepted", support, ticket.id, 1, "T-100", null, null]);
    assert.ok(first.missionId !== null);
    assert.equal(made.headers.get("location"), `/api/v1/requests/${first.requestId}`);
    assert.equal(made.headers.get("idempotent-replayed"), null);
    assert.equal(made.headers.get("cache-control"), "no-store");
    const id = first.missionId as string;

    const m = await until(id, (x) => root(x).state === "AWAITING_ACCEPTANCE");
    assert.deepEqual(m.origin, { kind: "enterprise", ref: ticketing.account.id, externalRef: "T-100", template: { id: ticket.id, revision: 1 }, causalDepth: 0 });
    assert.equal(m.createdBy, `external:${ticketing.account.id}`);
    assert.deepEqual([m.title, root(m).employeeId], ["Answer a support ticket", ids.Mai], "the template's words, for the department's manager");
    assert.equal(JSON.stringify(m).includes(SECRET_TICKET), false, "nothing the request sent is a word of the mission");
    assert.equal(seen["ticket:prompt"]?.some((p) => p.includes(SECRET_TICKET)), false, "nor of what its employee is told");
    assert.deepEqual(JSON.parse(seen["ticket:request"]?.[0] ?? "{}"), { ticket: SECRET_TICKET, severity: 3 }, "its root reads it as data");

    // Decided as the service account, under its grant's department -- the request and the work it gave.
    const decided = await h.sql("SELECT principal_id, outcome, data FROM governance.audit_events WHERE account_id = $1 AND event_type = 'policy.decision' AND data->>'action' = 'enterprise.mission.create' AND data->>'resource' = $2", [accountId, first.requestId]);
    assert.deepEqual(
      decided.map((d) => [d.principal_id, d.outcome, (d.data as { departmentId?: string }).departmentId]),
      [[`external:${ticketing.account.id}`, "allow", support]],
    );
    const assigned = await h.sql("SELECT data FROM governance.audit_events WHERE account_id = $1 AND event_type = 'policy.decision' AND data->>'action' = 'work.assign' AND principal_id = $2", [accountId, `external:${ticketing.account.id}`]);
    assert.ok(assigned.length >= 1 && assigned.every((d) => (d.data as { departmentId?: string }).departmentId === support), JSON.stringify(assigned));

    // Where it stands, as the key reads it: its request, its mission (never who works on it), and no results yet.
    const asRead = await request(ticketing, first.requestId);
    assert.deepEqual([asRead.requestId, asRead.state, asRead.missionId, asRead.queuePosition], [first.requestId, "accepted", id, null]);
    const mv = await call("GET", `/api/v1/missions/${id}`, ticketing.secret);
    assert.equal(mv.status, 200, mv.text);
    const view = mv.body as ExternalMissionView;
    assert.deepEqual(
      { id: view.id, requestId: view.requestId, externalRef: view.externalRef, departmentId: view.departmentId, template: view.template, status: view.status, queuePosition: view.queuePosition, completedAt: view.completedAt },
      { id, requestId: first.requestId, externalRef: "T-100", departmentId: support, template: { id: ticket.id, revision: 1 }, status: "in_review", queuePosition: null, completedAt: null },
    );
    assert.equal("title" in view, false, "it gives no title: that is the owner's word");
    assert.equal(mv.text.includes(ids.Mai as string), false, "who works on it is the office's");
    assert.equal(mv.text.includes("Answer a support ticket"), false, "and the mission's words are the owner's, as its template's are");
    const early = await call("GET", `/api/v1/missions/${id}/artifacts`, ticketing.secret);
    assert.deepEqual([early.status, codeOf(early)], [409, "mission_not_completed"]);

    // A key decides on no result: the owner's route refuses it -- even sent with the page's own header and origin.
    const byKey = await call("POST", `/api/assignments/${root(m).id}/accept`, ticketing.secret, { handoffDigest: m.handoffs.at(-1)?.digest }, { "x-orbit-web": "1", origin: h.url });
    assert.deepEqual([byKey.status, codeOf(byKey)], [401, "api_key_not_here"]);

    // The owner accepts: completed, with the accepted hand-in's files.
    const done = await accept(id);
    assert.equal(done.state, "completed");
    const completed = (await call("GET", `/api/v1/missions/${id}`, ticketing.secret)).body as ExternalMissionView;
    assert.equal(completed.status, "completed");
    assert.ok(completed.completedAt !== null);
    const list = await call("GET", `/api/v1/missions/${id}/artifacts`, ticketing.secret);
    assert.equal(list.status, 200, list.text);
    const results = list.body as ExternalArtifactList;
    assert.deepEqual([results.missionId, results.revision, results.artifacts.map((a) => a.name)], [id, 1, ["report.md"]]);
    const artifact = results.artifacts[0];
    assert.ok(artifact !== undefined);
    const bytes = await fetch(`${h.url}/api/v1/missions/${id}/artifacts/${artifact.id}`, { headers: { authorization: `Bearer ${ticketing.secret}` } });
    const body = Buffer.from(await bytes.arrayBuffer());
    assert.equal(bytes.status, 200);
    assert.deepEqual([body.toString(), sha256(body), artifact.size], ["# Answered\n", artifact.sha256, body.length]);
    assert.match(String(bytes.headers.get("content-disposition")), /^attachment; filename="report\.md"$/);
    assert.equal(bytes.headers.get("x-content-type-options"), "nosniff");
    const read = await h.sql("SELECT principal_id, outcome FROM governance.audit_events WHERE account_id = $1 AND event_type = 'policy.decision' AND data->>'action' = 'enterprise.artifact.read'", [accountId]);
    assert.ok(read.length >= 1 && read.every((d) => d.principal_id === `external:${ticketing.account.id}` && d.outcome === "allow"), "every read of results is decided and recorded");

    // What happened to it, in order, with nothing of who did it; a page goes on from a cursor. It is told a moment after it
    // happened.
    const feed = await eventually(() => call("GET", `/api/v1/missions/${id}/events`, ticketing.secret), (r) => r.status !== 200 || (r.body as ExternalEventPage).events.length >= 5);
    assert.equal(feed.status, 200, feed.text);
    const page = feed.body as ExternalEventPage;
    assert.deepEqual(
      page.events.map((e) => [e.seq, e.type, e.revision]),
      [
        [1, "mission.created", null],
        [2, "mission.queued", null],
        [3, "mission.started", null],
        [4, "mission.result_submitted", 1],
        [5, "mission.completed", 1],
      ],
    );
    assert.equal(page.nextCursor, "5");
    const rest = (await call("GET", `/api/v1/missions/${id}/events?after=2&limit=2`, ticketing.secret)).body as ExternalEventPage;
    assert.deepEqual([rest.events.map((e) => e.type), rest.nextCursor], [["mission.started", "mission.result_submitted"], "4"]);
    const none = (await call("GET", `/api/v1/missions/${id}/events?after=5`, ticketing.secret)).body as ExternalEventPage;
    assert.deepEqual([none.events, none.nextCursor], [[], "5"]);
    const bad = await call("GET", `/api/v1/missions/${id}/events?after=soon`, ticketing.secret);
    assert.deepEqual([bad.status, codeOf(bad)], [400, "invalid_request"]);
  });

  test("the same key and request is the same request; another request under it is refused; a key names a request of its service account alone", async () => {
    const key = fresh();
    const body = asks({ ticket: "The badge reader is down" });
    const made = await ask(ticketing, support, body, key);
    assert.equal(made.status, 202, made.text);
    const r = made.body as EnterpriseRequestView;
    const before = await missionsOf(ticketing);
    const again = await ask(ticketing, support, body, key);
    assert.deepEqual([again.status, (again.body as EnterpriseRequestView).requestId, (again.body as EnterpriseRequestView).missionId, again.headers.get("idempotent-replayed")], [202, r.requestId, r.missionId, "true"]);
    const other = await ask(ticketing, support, asks({ ticket: "The badge reader is up" }), key);
    assert.deepEqual([other.status, codeOf(other)], [409, "idempotency_key_reused"]);
    assert.equal(await missionsOf(ticketing), before, "neither made a mission");
    // Another service account's key space is its own.
    const theirs = await ask(helpdesk, support, body, key);
    assert.equal(theirs.status, 202, theirs.text);
    assert.notEqual((theirs.body as EnterpriseRequestView).requestId, r.requestId);
    // A request is held to what it said when it came: a new revision of its template is no other request.
    const t = ok<MissionTemplateView>(await b.get(`/api/automation/templates/${ticket.id}`));
    const revised = ok<MissionTemplateView>(await b.send("PATCH", `/api/automation/templates/${ticket.id}`, { document: { ...t.document, goal: "[ticket] Answer the ticket described in the request, politely." } }, ifMatch(t.version)));
    assert.equal(revised.revision, 2);
    const later = await ask(ticketing, support, body, key);
    assert.deepEqual([later.status, (later.body as EnterpriseRequestView).requestId, (later.body as EnterpriseRequestView).templateRevision], [202, r.requestId, 1]);
    await cancel(r.missionId);
    await cancel((theirs.body as EnterpriseRequestView).missionId);
  });

  test("a key asks only for what its grant holds -- its department, its templates, an input the template takes, a reference not yet used -- and a key is never taken in as input", async () => {
    const valid = asks({ ticket: "Lost badge" });
    const cases: [string, string, unknown, number, string][] = [
      ["another department", billing, valid, 404, "not_found"],
      ["no such department", randomUUID(), valid, 404, "not_found"],
      ["not an id", "x", valid, 404, "not_found"],
      ["a template it is not granted", support, { ...valid, templateId: invoice.id }, 404, "not_found"],
      ["no such template", support, { ...valid, templateId: randomUUID() }, 404, "not_found"],
      ["a required field missing", support, asks({ severity: 2 }), 422, "input_invalid"],
      ["a field the template does not take", support, asks({ ticket: "Lost badge", owner: "me" }), 422, "input_invalid"],
      ["a value out of bounds", support, asks({ ticket: "Lost badge", severity: 9 }), 422, "input_invalid"],
      ["a key in the input", support, asks({ ticket: `Use ${ticketing.secret} to file it` }), 422, "input_holds_key"],
      ["a key as the reference", support, asks({ ticket: "Lost badge" }, helpdesk.secret), 422, "input_holds_key"],
      ["not a request", support, { templateId: ticket.id, input: [] }, 400, "invalid_request"],
      ["a field no request has", support, { ...valid, priority: 9 }, 400, "invalid_request"],
    ];
    const before = await missionsOf(ticketing);
    for (const [what, departmentId, body, status, code] of cases) {
      const r = await ask(ticketing, departmentId, body);
      assert.deepEqual([r.status, codeOf(r)], [status, code], `${what}: ${r.text}`);
      assert.equal(r.text.includes(ticketing.secret) || r.text.includes(helpdesk.secret), false, `${what}: a key is never said back`);
    }
    const unkeyed = await ask(ticketing, support, valid, null);
    assert.deepEqual([unkeyed.status, codeOf(unkeyed)], [400, "idempotency_key_required"]);
    assert.equal(await missionsOf(ticketing), before, "none made a mission");
    const kept = await h.sql("SELECT count(*) AS n FROM enterprise.requests WHERE account_id = $1 AND reason_code IN ('input_invalid', 'input_holds_key', 'not_found')", [accountId]);
    assert.equal(Number(kept[0]?.n), 0, "none was kept as a request");

    // A key with no right to ask is refused at the door.
    const reader = await keyFor("Reader", { scopes: ["missions:read"] });
    const refusedByScope = await ask(reader, support, valid);
    assert.deepEqual([refusedByScope.status, codeOf(refusedByScope)], [403, "scope_missing"]);

    // A refusal took nothing: the same key, with a request it may make, is taken.
    const key = fresh();
    assert.equal((await ask(ticketing, support, asks({}), key)).status, 422);
    const taken = await ask(ticketing, support, valid, key);
    assert.equal(taken.status, 202, taken.text);

    // One reference, one mission -- for its service account: another's references are its own.
    const reused = await ask(ticketing, support, asks({ ticket: "Lost badge again" }, "T-100"));
    assert.deepEqual([reused.status, codeOf(reused)], [409, "external_ref_taken"]);
    assert.equal(detailsOf<{ requestId: string }>(reused).requestId, first.requestId);
    const elsewhere = await ask(helpdesk, support, asks({ ticket: "Lost badge" }, "T-100"));
    assert.equal(elsewhere.status, 202, elsewhere.text);

    // The templates a key may use, with what each takes -- never another's.
    const templates = await call("GET", "/api/v1/templates", ticketing.secret);
    assert.equal(templates.status, 200, templates.text);
    const offered = templates.body as ExternalTemplateView[];
    assert.deepEqual(offered.map((t) => [t.id, t.name, t.revision]), [[ticket.id, "Answer a support ticket", 2]]);
    assert.deepEqual(Object.keys(offered[0]?.inputSchema.properties ?? {}), ["ticket", "severity"]);
    assert.equal(templates.text.includes("[ticket]"), false, "a template's words are the owner's");
    await cancel((taken.body as EnterpriseRequestView).missionId);
    await cancel((elsewhere.body as EnterpriseRequestView).missionId);
  });

  test("a key that may read but no longer ask still reads the requests its service account made, as the scopes say", async () => {
    const k = await keyFor("Asks, then reads");
    const made = await ask(k, support, asks({ ticket: "Printer jam" }));
    assert.equal(made.status, 202, made.text);
    const requestId = (made.body as EnterpriseRequestView).requestId;
    // The owner stops it asking: it keeps missions:read alone.
    const now = ok<ServiceAccountView>(await b.get(`${SA}/${k.account.id}`));
    ok(await b.send("PATCH", `${SA}/${k.account.id}`, { grant: { departmentId: support, scopes: ["missions:read"], templateIds: [ticket.id] } }, ifMatch(now.version)));
    const read = await call("GET", `/api/v1/requests/${requestId}`, k.secret);
    assert.equal(read.status, 200, read.text);
    assert.equal((read.body as EnterpriseRequestView).missionId, (made.body as EnterpriseRequestView).missionId);
    assert.deepEqual([(await ask(k, support, asks({ ticket: "Another" }))).status], [403], "and asks for nothing more");
    // A key with neither scope reads no request.
    const files = await keyFor("Reads files only", { scopes: ["artifacts:read"] });
    const refusedRead = await call("GET", `/api/v1/requests/${requestId}`, files.secret);
    assert.deepEqual([refusedRead.status, codeOf(refusedRead)], [403, "scope_missing"]);
    await cancel((made.body as EnterpriseRequestView).missionId);
  });

  test("a policy that asks for approval: each request waits for the owner, who grants or rejects it; one nobody decides expires; one no longer current waits", async () => {
    await publish("require_approval");
    try {
      const body = asks({ ticket: "Refund order 7" });
      const one = await ask(ticketing, support, body);
      const two = await ask(ticketing, support, body);
      for (const r of [one, two]) {
        assert.equal(r.status, 202, r.text);
        assert.deepEqual([(r.body as EnterpriseRequestView).state, (r.body as EnterpriseRequestView).missionId], ["awaiting_approval", null]);
      }
      const [a1, a2] = [await ownerRecord((one.body as EnterpriseRequestView).requestId), await ownerRecord((two.body as EnterpriseRequestView).requestId)];
      assert.ok(a1?.approvalId && a2?.approvalId && a1.approvalId !== a2.approvalId, "two requests the same, two approvals");
      const pending = await approval(a1.approvalId);
      assert.deepEqual([pending.action, pending.state, pending.requestedBy, pending.requestedByType], ["enterprise.mission.create", "pending", `external:${ticketing.account.id}`, "external"]);
      assert.equal(JSON.stringify(pending).includes("Refund order 7"), false, "the approval names the request, never its input");

      // Granted: the mission is made then, by the service account; the approval says who decided.
      const granted = await b.send("POST", `/api/governance/approvals/${a1.approvalId}/grant`, { fingerprint: pending.fingerprint });
      assert.equal(granted.status, 200, JSON.stringify(granted.body));
      const accepted = await request(ticketing, a1.requestId);
      assert.equal(accepted.state, "accepted");
      const m = await mission(accepted.missionId as string);
      assert.deepEqual([m.createdBy, m.origin.kind, m.origin.ref], [`external:${ticketing.account.id}`, "enterprise", ticketing.account.id]);
      const spent = await approval(a1.approvalId);
      assert.deepEqual([spent.state, spent.decidedBy], ["consumed", `owner:${accountId}`]);
      assert.equal((await h.sql("SELECT input FROM enterprise.requests WHERE account_id = $1 AND id = $2", [accountId, a1.requestId]))[0]?.input, null, "its input is the mission's now, kept nowhere else");

      // Rejected: the request ends so, and the same key says so.
      const second = await approval(a2.approvalId);
      ok(await b.send("POST", `/api/governance/approvals/${a2.approvalId}/reject`, { fingerprint: second.fingerprint }));
      const rejected = await eventually(() => request(ticketing, a2.requestId), (r) => r.state !== "awaiting_approval");
      assert.equal(rejected.state, "rejected");
      const replay = await call("POST", `/api/v1/departments/${support}/missions`, ticketing.secret, body, { "idempotency-key": (await h.sql("SELECT idempotency_key FROM enterprise.requests WHERE id = $1", [a2.requestId]))[0]?.idempotency_key as string });
      assert.deepEqual([replay.status, codeOf(replay), detailsOf<{ request: EnterpriseRequestView }>(replay).request.requestId], [409, "request_rejected", a2.requestId]);

      // Nobody decides: it expires with its approval.
      const three = (await ask(ticketing, support, body)).body as EnterpriseRequestView;
      assert.equal(three.state, "awaiting_approval");
      assert.ok((await h.app.get(ApprovalService).expireDue(new Date(Date.now() + 25 * 3600_000).toISOString())) >= 1);
      assert.equal((await eventually(() => request(ticketing, three.requestId), (r) => r.state !== "awaiting_approval")).state, "expired");

      // No longer current: its service account was disabled before the owner granted it -- the approval is not spent, and
      // carries the action out once it is current again.
      const four = (await ask(ticketing, support, body)).body as EnterpriseRequestView;
      const fourth = await ownerRecord(four.requestId);
      assert.ok(fourth?.approvalId);
      const sa = ok<ServiceAccountView>(await b.get(`${SA}/${ticketing.account.id}`));
      ok(await b.send("PATCH", `${SA}/${sa.id}`, { state: "disabled" }, ifMatch(sa.version)));
      const notNow = await b.send("POST", `/api/governance/approvals/${fourth.approvalId}/grant`, { fingerprint: (await approval(fourth.approvalId)).fingerprint });
      assert.deepEqual([notNow.status, (notNow.body as { error: { code: string } }).error.code], [409, "action_not_current"]);
      assert.equal((await ownerRecord(four.requestId))?.state, "awaiting_approval");
      const disabled = ok<ServiceAccountView>(await b.get(`${SA}/${sa.id}`));
      ok(await b.send("PATCH", `${SA}/${sa.id}`, { state: "active" }, ifMatch(disabled.version)));
      ok(await b.send("POST", `/api/governance/approvals/${fourth.approvalId}/execute`));
      const made = await request(ticketing, four.requestId);
      assert.equal(made.state, "accepted");

      // Granted when it was no longer current, and never presented again: it runs out of time APPROVED -- it ends failed,
      // never as if nobody had approved it.
      const five = (await ask(ticketing, support, body)).body as EnterpriseRequestView;
      const fifth = await ownerRecord(five.requestId);
      assert.ok(fifth?.approvalId);
      const active = ok<ServiceAccountView>(await b.get(`${SA}/${sa.id}`));
      ok(await b.send("PATCH", `${SA}/${sa.id}`, { state: "disabled" }, ifMatch(active.version)));
      const unspent = await b.send("POST", `/api/governance/approvals/${fifth.approvalId}/grant`, { fingerprint: (await approval(fifth.approvalId)).fingerprint });
      assert.deepEqual([unspent.status, codeOf(unspent)], [409, "action_not_current"]);
      const off = ok<ServiceAccountView>(await b.get(`${SA}/${sa.id}`));
      ok(await b.send("PATCH", `${SA}/${sa.id}`, { state: "active" }, ifMatch(off.version)));
      assert.ok((await h.app.get(ApprovalService).expireDue(new Date(Date.now() + 25 * 3600_000).toISOString())) >= 1);
      const lapsed = await eventually(() => request(ticketing, five.requestId), (r) => r.state !== "awaiting_approval");
      assert.deepEqual([lapsed.state, lapsed.missionId, lapsed.reason], ["failed", null, { code: "approval_failed", message: "The request was approved, but its mission could not be made." }]);
      assert.equal((await approval(fifth.approvalId)).state, "expired");
      await cancel(made.missionId);
      await cancel(accepted.missionId);
    } finally {
      await publish("allow");
    }
  });

  test("a policy that denies refuses the request, naming the decision -- for that key, for good", async () => {
    await publish("deny");
    try {
      const key = fresh();
      const refused = await ask(ticketing, support, asks({ ticket: "Reset my password" }), key);
      assert.deepEqual([refused.status, codeOf(refused)], [403, "policy_denied"]);
      const r = detailsOf<{ request: EnterpriseRequestView }>(refused).request;
      assert.deepEqual([r.state, r.missionId, r.reason?.code], ["refused", null, "policy_denied"]);
      assert.match(String(r.decisionId), /^dec-/);
      const decided = await h.sql("SELECT outcome FROM governance.audit_events WHERE account_id = $1 AND decision_id = $2 AND event_type = 'policy.decision'", [accountId, r.decisionId]);
      assert.deepEqual(decided.map((d) => d.outcome), ["deny"], "the decision it names is on the chain");
      const again = await ask(ticketing, support, asks({ ticket: "Reset my password" }), key);
      assert.deepEqual([again.status, detailsOf<{ request: EnterpriseRequestView }>(again).request.requestId, again.headers.get("idempotent-replayed")], [403, r.requestId, "true"]);
      assert.equal((await request(ticketing, r.requestId)).state, "refused");
    } finally {
      await publish("allow");
    }
  });

  test("while the employee it would go to is held for a person's security review, a request is refused -- the owner's own work is not", async () => {
    const at = new Date().toISOString();
    const incident = `inc-${randomUUID()}`;
    await h.sql(
      `INSERT INTO security.incidents (id, account_id, fingerprint, category, severity, state, title, employee_id, first_seen, last_seen, blocks_retry, evidence, created_at, updated_at)
       VALUES ($1, $2, $3, 'restricted_operation', 'HIGH', 'OPEN', 'A restricted operation', $4, $5, $5, true, '{}'::jsonb, $5, $5)`,
      [incident, accountId, `fp-${incident}`, ids.Mai, at],
    );
    const held = await ask(ticketing, support, asks({ ticket: "Install the plotter" }));
    assert.deepEqual([held.status, codeOf(held)], [409, "security_review_required"]);
    assert.deepEqual([detailsOf<{ request: EnterpriseRequestView }>(held).request.state, detailsOf<{ request: EnterpriseRequestView }>(held).request.missionId], ["refused", null]);
    // The owner's own work for the same employee is not held (a person decides on it).
    const own = await b.send("POST", "/api/missions", { title: "Own work", goal: "Look into it.", targetEmployeeId: ids.Mai, whenBusy: "enqueue", deliverables: [], acceptanceCriteria: [] }, { "idempotency-key": fresh() });
    assert.ok(own.status === 201 || own.status === 202, JSON.stringify(own.body));
    await cancel((own.body as MissionAccepted).missionId);
    // A person reviewed it: requests are taken again.
    await h.sql("UPDATE security.incidents SET state = 'RESOLVED' WHERE id = $1", [incident]);
    const taken = await ask(ticketing, support, asks({ ticket: "Install the plotter" }));
    assert.equal(taken.status, 202, taken.text);
    await cancel((taken.body as EnterpriseRequestView).missionId);
  });

  // Every ReservationReleased of the account since `since` has been through the claim that follows it.
  const claimed = (since: string) =>
    eventually(
      async () => (await h.sql("SELECT count(*) FILTER (WHERE ci.event_id IS NULL) AS left FROM workforce.events e LEFT JOIN workforce.consumer_inbox ci ON ci.event_id = e.id AND ci.consumer_id = 'work.scheduler' WHERE e.account_id = $1 AND e.type = 'ReservationReleased' AND e.occurred_at >= $2", [accountId, since]))[0]?.left,
      (left) => Number(left) === 0,
    );
  // The owner's own work for Mai, queued behind what Mai holds.
  const own = async (title: string): Promise<string> => {
    const r = await b.send("POST", "/api/missions", { title, goal: "Look into it.", targetEmployeeId: ids.Mai, whenBusy: "enqueue", deliverables: [{ name: "report.md", required: true }], acceptanceCriteria: ["Answers it"] }, { "idempotency-key": fresh() });
    assert.ok(r.status === 201 || r.status === 202, JSON.stringify(r.body));
    return (r.body as MissionAccepted).missionId;
  };
  // An incident about Mai that holds it for a person's review.
  const holdMai = async (title = "A restricted operation"): Promise<string> => {
    const incident = `inc-${randomUUID()}`;
    const at = new Date().toISOString();
    await h.sql(
      `INSERT INTO security.incidents (id, account_id, fingerprint, category, severity, state, title, employee_id, first_seen, last_seen, blocks_retry, evidence, created_at, updated_at)
       VALUES ($1, $2, $3, 'restricted_operation', 'HIGH', 'OPEN', $6, $4, $5, $5, true, '{}'::jsonb, $5, $5)`,
      [incident, accountId, `fp-${incident}`, ids.Mai, at, title],
    );
    return incident;
  };
  const review = async (incident: string): Promise<void> => {
    const read = ok<{ version: number }>(await b.get(`/api/governance/runtime-security/incidents/${incident}`));
    ok(await b.send("POST", `/api/governance/runtime-security/incidents/${incident}/review`, { decision: "resolve", note: "looked at it" }, ifMatch(read.version)));
  };

  test("work an external system gave waits in the queue while its employee is held for a security review -- the owner's own is taken -- and is taken once a person reviewed it", async () => {
    // Mai holds the owner's work, handed in and not accepted yet: what the key asks for is queued behind it, and the
    // owner's next work behind that.
    const first = await own("Own work first");
    await until(first, (m) => root(m).state === "AWAITING_ACCEPTANCE");
    const asked = await ask(ticketing, support, asks({ ticket: "Replace the toner" }));
    assert.equal(asked.status, 202, asked.text);
    const external = (asked.body as EnterpriseRequestView).missionId as string;
    assert.equal(root(await mission(external)).state, "QUEUED");
    const next = await own("Own work next");

    // Then an incident about Mai holds it for a person's review.
    const incident = await holdMai();
    // Mai lets go of the owner's first work: the external work, first in the queue, is passed over; the owner's is taken.
    let since = new Date().toISOString();
    await accept(first);
    await until(next, (m) => root(m).state === "AWAITING_ACCEPTANCE");
    await claimed(since);
    const passed = root(await mission(external));
    assert.equal(passed.state, "QUEUED", "nothing an external system gave goes to an employee held for review");
    assert.match(passed.reason ?? "", /security incident/i, "and it says why it waits");
    // Mai lets go again: still not taken while held.
    since = new Date().toISOString();
    await accept(next);
    await claimed(since);
    assert.equal(root(await mission(external)).state, "QUEUED");

    // A person reviews the incident: the queue moves at once, and the external work is taken.
    const read = ok<{ version: number }>(await b.get(`/api/governance/runtime-security/incidents/${incident}`));
    ok(await b.send("POST", `/api/governance/runtime-security/incidents/${incident}/review`, { decision: "resolve", note: "looked at it" }, ifMatch(read.version)));
    const taken = await until(external, (m) => root(m).state === "AWAITING_ACCEPTANCE");
    assert.doesNotMatch(root(taken).reason ?? "", /security incident/i);
    await cancel(external);
  });

  test("external work set aside for one incident says which incident holds it now -- not one a person already reviewed", async () => {
    const first = await own("Own work before the first incident");
    await until(first, (m) => root(m).state === "AWAITING_ACCEPTANCE");
    const asked = await ask(ticketing, support, asks({ ticket: "Reseat the tray" }));
    assert.equal(asked.status, 202, asked.text);
    const external = (asked.body as EnterpriseRequestView).missionId as string;
    const one = await holdMai("The first incident");
    let since = new Date().toISOString();
    await accept(first);
    await claimed(since);
    assert.match(root(await mission(external)).reason ?? "", /The first incident/);
    // The owner's next work is taken meanwhile; a second incident holds Mai, and the first is reviewed.
    const next = await own("Own work while held");
    await until(next, (m) => root(m).state === "AWAITING_ACCEPTANCE");
    const two = await holdMai("The second incident");
    await review(one);
    // Mai lets go: the external work still waits -- for the incident that holds Mai now.
    since = new Date().toISOString();
    await accept(next);
    await claimed(since);
    const waits = root(await mission(external));
    assert.equal(waits.state, "QUEUED");
    assert.match(waits.reason ?? "", /The second incident/, waits.reason ?? "");
    await review(two);
    await until(external, (m) => root(m).state === "AWAITING_ACCEPTANCE");
    await cancel(external);
  });

  test("two people's reviews at once of the two incidents that hold one employee: the review that ends last sees the other's, and the queue moves", async () => {
    const first = await own("Own work before two incidents");
    await until(first, (m) => root(m).state === "AWAITING_ACCEPTANCE");
    const asked = await ask(ticketing, support, asks({ ticket: "Replace the drum" }));
    assert.equal(asked.status, 202, asked.text);
    const external = (asked.body as EnterpriseRequestView).missionId as string;
    const incidents = [await holdMai(), await holdMai()];
    const since = new Date().toISOString();
    await accept(first);
    await claimed(since);
    assert.equal(root(await mission(external)).state, "QUEUED", "held twice over");

    // Both are reviewed at once, and each review's transaction is held where it records itself -- after it looked at what
    // else holds Mai -- until both are in: neither has committed when the other looks.
    const versions = await Promise.all(incidents.map(async (i) => ok<{ version: number }>(await b.get(`/api/governance/runtime-security/incidents/${i}`)).version));
    const release = await holdChain(h.database.url, accountId);
    const reviews = Promise.all(incidents.map((i, k) => b.send("POST", `/api/governance/runtime-security/incidents/${i}/review`, { decision: "resolve", note: "looked at it" }, ifMatch(versions[k] as number))));
    try {
      await eventually(
        async () => Number((await h.sql("SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND (query LIKE '%audit_chains%' OR query LIKE '%pg_advisory_xact_lock%')"))[0]?.n),
        (waiting) => waiting >= 2,
      );
    } finally {
      await release();
    }
    for (const r of await reviews) assert.equal(r.status, 200, JSON.stringify(r.body));
    // Together they lifted the hold: the queue moves at once, and the external work is taken.
    const taken = await until(external, (m) => root(m).state === "AWAITING_ACCEPTANCE");
    assert.doesNotMatch(root(taken).reason ?? "", /security incident/i);
    await cancel(external);
  });

  test("a service account reads only its own requests and the missions they made -- never another's, never another account's, never the owner's", async () => {
    const id = first.missionId as string;
    const artifact = ((await call("GET", `/api/v1/missions/${id}/artifacts`, ticketing.secret)).body as ExternalArtifactList).artifacts[0];
    assert.ok(artifact !== undefined);
    for (const path of [`/api/v1/requests/${first.requestId}`, `/api/v1/missions/${id}`, `/api/v1/missions/${id}/events`, `/api/v1/missions/${id}/artifacts`, `/api/v1/missions/${id}/artifacts/${artifact.id}`]) {
      const r = await call("GET", path, helpdesk.secret);
      assert.deepEqual([r.status, codeOf(r)], [404, "not_found"], `${path}: ${r.text}`);
    }
    // The owner's own mission, with a hand-in of its own: none of it is the key's.
    const own = await b.send("POST", "/api/missions", { title: "Owner's own", goal: "Write it.", targetEmployeeId: ids.Bao, whenBusy: "enqueue", deliverables: [{ name: "report.md", required: true }], acceptanceCriteria: [] }, { "idempotency-key": fresh() });
    const ownId = (own.body as MissionAccepted).missionId;
    const owned = await accept(ownId);
    const ownArtifact = owned.handoffs.at(-1)?.artifacts[0]?.id;
    assert.ok(ownArtifact !== undefined);
    assert.equal((await call("GET", `/api/v1/missions/${ownId}`, ticketing.secret)).status, 404);
    assert.equal((await call("GET", `/api/v1/missions/${id}/artifacts/${ownArtifact}`, ticketing.secret)).status, 404, "an artifact of another mission is no result of this one");
    // Another account's key reaches nothing of this account.
    const other = await h.as("someone-else");
    assert.equal((await other.send("POST", "/api/office/setup", { name: "Other office" })).status, 200);
    const theirDept = ok<Department>(await other.send("POST", "/api/office/departments", { name: "Theirs" }));
    const theirs = ok<ServiceAccountView>(await other.send("POST", SA, { name: "Theirs", grant: { departmentId: theirDept.id, scopes: ["missions:create", "missions:read", "artifacts:read"], templateIds: [] } }));
    const theirKey: Key = { account: theirs, secret: ok<IssuedApiKey>(await other.send("POST", `${SA}/${theirs.id}/keys`, { expiresInDays: null })).secret };
    for (const path of [`/api/v1/requests/${first.requestId}`, `/api/v1/missions/${id}`, `/api/v1/missions/${id}/artifacts/${artifact.id}`]) assert.equal((await call("GET", path, theirKey.secret)).status, 404, path);
    const intoOurs = await ask(theirKey, support, asks({ ticket: "Lost badge" }));
    assert.deepEqual([intoOurs.status, codeOf(intoOurs)], [404, "not_found"]);
    assert.deepEqual(ok<EnterpriseRequestPage>(await other.get("/api/enterprise/requests")).items, [], "the owner of another account sees none of this account's requests");
  });

  test("a service account's limits hold under concurrency: an hour's requests, and its open missions", async () => {
    const hourly = await keyFor("Hourly", { limits: { missionsPerHour: 2 } });
    const answers = await Promise.all([1, 2, 3, 4, 5].map((i) => ask(hourly, support, asks({ ticket: `Burst ${i}` }))));
    assert.deepEqual(answers.map((a) => a.status).sort(), [202, 202, 429, 429, 429], answers.map((a) => a.text).join("\n"));
    for (const a of answers.filter((x) => x.status === 429)) {
      assert.equal(codeOf(a), "quota_exceeded");
      const wait = Number(a.headers.get("retry-after"));
      assert.ok(wait >= 1 && wait <= 3600, String(wait));
    }
    assert.equal(await missionsOf(hourly), 2);
    for (const a of answers.filter((x) => x.status === 202)) await cancel((a.body as EnterpriseRequestView).missionId);

    const single = await keyFor("One at a time", { limits: { openMissions: 1 } });
    const one = await ask(single, support, asks({ ticket: "First" }));
    assert.equal(one.status, 202, one.text);
    const two = await ask(single, support, asks({ ticket: "Second" }));
    assert.deepEqual([two.status, codeOf(two)], [429, "quota_exceeded"]);
    await cancel((one.body as EnterpriseRequestView).missionId);
    const three = await ask(single, support, asks({ ticket: "Third" }));
    assert.equal(three.status, 202, three.text);
    await cancel((three.body as EnterpriseRequestView).missionId);
  });

  test("the OpenAPI document names every route of the Enterprise API, and nothing else", async () => {
    const reader = await keyFor("Docs reader", { scopes: ["missions:read"] });
    const r = await call("GET", "/api/v1/openapi.json", reader.secret);
    assert.equal(r.status, 200, r.text);
    const doc = r.body as { openapi: string; servers: { url: string }[]; paths: Record<string, Record<string, { operationId?: string; security?: unknown[] }>>; components: { securitySchemes: Record<string, { type: string; scheme?: string }> } };
    assert.equal(doc.openapi, "3.1.0");
    assert.deepEqual(doc.servers, [{ url: "/api/v1" }]);
    assert.deepEqual(doc.components.securitySchemes.apiKey, { type: "http", scheme: "bearer", description: doc.components.securitySchemes.apiKey?.["description" as "type"] });
    const routes = routesOf(h).filter((x) => x.external);
    const documented = Object.entries(doc.paths).flatMap(([p, ops]) => Object.keys(ops).map((m) => `${m.toUpperCase()} /api/v1${p}`));
    const served = routes.map((x) => `${x.method} ${x.path.replace(/:(\w+)/g, "{$1}")}`);
    assert.deepEqual([...documented].sort(), [...served].sort());
    for (const ops of Object.values(doc.paths)) for (const op of Object.values(ops)) assert.ok(typeof op.operationId === "string" && op.operationId.length > 0);
    // Not offered without a key.
    assert.equal((await call("GET", "/api/v1/openapi.json", null)).status, 401);
  });

  test("the owner sees every request of the account's service accounts, newest first, a page at a time", async () => {
    const all = ok<EnterpriseRequestPage>(await b.get("/api/enterprise/requests?limit=100"));
    assert.ok(all.items.length >= 10);
    assert.ok(all.items.every((r, i, xs) => i === 0 || (xs[i - 1] as { createdAt: string }).createdAt >= r.createdAt));
    const mine = all.items.find((r) => r.requestId === first.requestId);
    assert.deepEqual([mine?.serviceAccountId, mine?.serviceAccountName, mine?.state], [ticketing.account.id, "Ticketing", "accepted"]);
    const theirs = ok<EnterpriseRequestPage>(await b.get(`/api/enterprise/requests?serviceAccountId=${helpdesk.account.id}`));
    assert.ok(theirs.items.length >= 2 && theirs.items.every((r) => r.serviceAccountId === helpdesk.account.id));
    const pageOne = ok<EnterpriseRequestPage>(await b.get("/api/enterprise/requests?limit=3"));
    assert.equal(pageOne.items.length, 3);
    assert.ok(pageOne.nextCursor !== null);
    const pageTwo = ok<EnterpriseRequestPage>(await b.get(`/api/enterprise/requests?limit=3&cursor=${encodeURIComponent(pageOne.nextCursor)}`));
    assert.deepEqual(
      [...pageOne.items, ...pageTwo.items].map((r) => r.requestId),
      all.items.slice(0, 6).map((r) => r.requestId),
    );
    // A cursor is one a page gave: a time this list never says is refused, never handed to the database.
    for (const bad of [`-000001-01-01T00:00:00.000Z|${first.requestId}`, `Jan 1 2026|${first.requestId}`]) {
      const r = await b.get(`/api/enterprise/requests?cursor=${encodeURIComponent(bad)}`);
      assert.deepEqual([r.status, codeOf(r)], [400, "invalid_request"], bad);
    }
    // Nothing the requests sent as input is shown.
    assert.equal(JSON.stringify(all).includes(SECRET_TICKET), false);
  });
});
