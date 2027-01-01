// A COMPANY DELETED BY ITS OWNER (0.9.1, ADR 0068), over the routes a page uses, on the world Orbit Web 0.9.0 was accepted in
// (testing/acceptance-office.ts): two people on one host, each with a company of their own; An's has departments and their
// leads, a CEO, a Software Factory at work, records, work of every state, keys, webhooks, rules, a schedule, an objective and
// a database, and half a day's list that is about it. What is asked of it:
//
//   - it goes only at its owner's word, with its name typed back, against what they read;
//   - from then on nothing of it begins, nobody changes it, and nothing of it moves -- and everything else of the account
//     goes on;
//   - it goes on by itself through a storage that does not answer and a server that stops;
//   - in the end there is nothing of it anywhere, and nobody else's anything is another than it was;
//   - and a company can be made in its place, which works, and can be deleted in its turn.
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type {
  ApprovalView,
  AutomationGrantView,
  CompanyDeletionView,
  Department,
  EmployeeDetail,
  EventSourceWithSecret,
  ExecutiveState,
  IssuedApiKey,
  MissionTemplateView,
  ObjectiveDetail,
  ResearchWorkspaceSummary,
  ResourceSummary,
  Roster,
  RuntimeConnection,
  ServiceAccountView,
  TodayBriefingPage,
  TodayDelegated,
  TodayDelegationPreview,
  TodaySourceView,
  TriggerRuleView,
} from "@orbit-web/contracts";
import { DayPlanner } from "../../src/contexts/executive/application/day-planner.js";
import { MailSync } from "../../src/contexts/email/application/mail-sync.js";
import { AccessWatch } from "../../src/contexts/execution/application/access-watch.js";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { ExperienceLifecycle } from "../../src/contexts/intelligence/application/experience-lifecycle.js";
import { ObjectiveEvaluator } from "../../src/contexts/objectives/application/objective-evaluator.js";
import { RecordsService } from "../../src/contexts/records/application/records.service.js";
import { EventDispatcher } from "../../src/contexts/shared/infrastructure/consumers.js";
import { JobQueue } from "../../src/contexts/shared/infrastructure/jobs.js";
import { Maintenance } from "../../src/contexts/shared/infrastructure/maintenance.js";
import { ClarificationsService } from "../../src/contexts/work/application/clarifications.service.js";
import { SchedulesService } from "../../src/contexts/work/application/schedules.service.js";
import { WorkLivenessService } from "../../src/contexts/work/application/work-liveness.service.js";
import { AssistantReleases } from "../../src/contexts/workforce/application/assistant-releases.js";
import { COMPANY_FILES, type CompanyFiles } from "../../src/contexts/workforce/application/company-files.port.js";
import { ManagedRepositoriesService } from "../../src/contexts/workforce/application/managed-repositories.service.js";
import { SandboxProvisioner } from "../../src/contexts/workforce/application/sandbox-provisioner.js";
import { COMPANY_TABLES, KEPT_TABLES } from "../../src/contexts/workforce/domain/company-tables.js";
import { CompanyDeletionRepository } from "../../src/contexts/workforce/infrastructure/company-deletion.repository.js";
import { Db } from "../../src/infra/db/db.js";
import { AcceptanceOffice } from "../../src/testing/acceptance-office.js";
import type { Engineer } from "../../src/testing/factory-office.js";
import { FakeSandboxProvider } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness, type Reply } from "../../src/testing/harness.js";
import { codeOf, ifMatch, ok } from "../../src/testing/today-kit.js";

const once = (): Record<string, string> => ({ "idempotency-key": `deleted-${randomUUID()}` });
const COMPANYS = COMPANY_TABLES.flatMap((s) => s.of);
const accountOf = (p: { b: Browser }): string => {
  assert.ok(p.b.accountId !== null);
  return p.b.accountId;
};
const viewOf = async (b: Browser): Promise<CompanyDeletionView> => ok(await b.get("/api/office/deletion"));
const asks = async (b: Browser, confirmName: string, version?: number): Promise<Reply> => b.send("DELETE", "/api/office", { confirmName }, ifMatch(version ?? (await viewOf(b)).company?.version ?? 0));
const gone = (b: Browser): Promise<CompanyDeletionView> => eventually(() => viewOf(b), (v) => v.company === null, 60_000);

// What each of these tables holds of an account's ($1): how many rows, and one word for all that is in them -- but for what
// work that goes on writes of itself each second (`but`).
const A_BEAT = "{lease_until,heartbeat_at,usage,updated_at}";
async function holds(h: Harness, tables: readonly { table: string; rows?: string }[], accountId: string, but = "{}"): Promise<Map<string, string>> {
  const own = ["today.briefing", "today.sync", "office.delete", "maintenance.retention", "maintenance.audit-verify"];
  const words = (t: string): string => (t === "workforce.runs" ? `md5((to_jsonb(x) - '${but}'::text[])::text)` : "md5(x::text)");
  const all = tables.map((t) => `SELECT '${t.table}' AS name, count(*) || ' ' || coalesce(md5(string_agg(${words(t.table)}, '' ORDER BY ${words(t.table)})), '') AS holds FROM ${t.table} x WHERE account_id = $1${t.rows === undefined ? "" : ` AND ${t.rows}`}`);
  const sql = all.join(" UNION ALL ");
  return new Map((await h.sql(sql, sql.includes("$2") ? [accountId, own] : [accountId])).map((r) => [String(r.name), String(r.holds)]));
}
const moved = (was: Map<string, string>, is: Map<string, string>): string[] => [...was].filter(([name, held]) => is.get(name) !== held).map(([name]) => name);

describe("a company deleted by its owner, with everything it holds", () => {
  const office = new AcceptanceOffice();
  const { github, an, bao, cara } = office;
  let h: Harness;
  let fae: Engineer;
  let source: TodaySourceView;
  let key: IssuedApiKey;
  let hook: EventSourceWithSecret;
  let research: ResearchWorkspaceSummary;
  let first = "";
  const given: Record<string, string> = {};

  const mine = (): string => accountOf(an);
  const count = async (sql: string, accountId = mine()): Promise<number> => Number((await h.sql(`SELECT count(*) AS n FROM ${sql}`, [accountId]))[0]?.n);
  const roster = async (b: Browser): Promise<Roster> => ok(await b.get("/api/office/roster"));
  const withKey = async (): Promise<number> => (await fetch(`${h.url}/api/v1/me`, { headers: { authorization: `Bearer ${key.secret}` } })).status;
  const hooked = async (path: string, secret: string): Promise<{ status: number; code: string }> => {
    const body = JSON.stringify({ action: "opened", number: 1, repository: { id: office.pricing.id, full_name: "acme/pricing" } });
    const signed = { "x-github-event": "issues", "x-github-delivery": randomUUID(), "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}` };
    const r = await fetch(`${h.url}${path}`, { method: "POST", headers: { "content-type": "application/json", ...signed }, body });
    return { status: r.status, code: String(((await r.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code ?? "") };
  };
  // What is An's on this host's own disk, where a company keeps anything.
  const filesOf = (): string[] => {
    const { root, control } = h.config.data;
    return [join(root, "workforce", "artifacts"), join(control, "repo-mirrors"), join(control, "pull-reviews")].filter((room) => existsSync(join(room, mine())));
  };
  const credentialsOf = (): string[] => {
    const room = join(h.config.data.control, "credentials", mine());
    return existsSync(room) ? readdirSync(room).sort() : [];
  };

  before(async () => {
    h = await office.begins();
    await office.staffed();
    await office.factoryOfAn();
    await office.factoryOfBao();
    const b = an.b;
    first = (await roster(b)).office?.id ?? "";

    // What is the account's, and not the company's: a research workspace, and what An watches.
    research = ok<ResearchWorkspaceSummary>(await b.send("POST", "/api/research/workspaces", { name: "Prices abroad" }), 201);
    [source] = (await office.watch(b, await office.connect(b, an.gh), office.repo(office.pricing), office.repo(office.storefront))) as [TodaySourceView, TodaySourceView];
    github.work.issue(office.pricing, "Prices abroad are off", { by: cara, assignees: [an.gh] });
    github.work.pullRequest(office.pricing, "Round half up", { by: cara, reviewers: [an.gh] });
    await office.after(31);

    // Work of every state: taken and recorded; waiting to be taken; asking; and given out of the day's list, by its lead to
    // somebody who has other work.
    office.leads("[quarter]", { to: "Tam", title: "The figures", goal: "[figures] The figures.", file: "figures.md" });
    office.does.set("[figures]", (t) => office.handsIn(t, "figures.md", "42\n"));
    given.taken = await office.gives("Mai", "The quarter's report", "[quarter] Report on it.");
    await office.accept(given.taken);
    await eventually(() => count("records.documents WHERE account_id = $1"), (n) => n > 0, 30_000);
    given.handedIn = await office.gives("Tam", "A list of customers", "[customers] List them.");
    await office.rootWhen(given.handedIn, "AWAITING_ACCEPTANCE");
    office.does.set("[price]", async (t) => void (await t.call("ask_question", { question: "Which price point should we assume?" })));
    given.asks = await office.gives("Binh", "Price the spring offer", "[price] What should it cost?");
    await office.rootWhen(given.asks, "BLOCKED");
    const { key: item } = await office.on(an, "Prices abroad are off");
    const work = { departmentId: office.dept.Operations, title: "Why prices abroad are off", goal: "[abroad] Find out.", deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: [], due: null };
    const { basis } = ok<TodayDelegationPreview>(await b.send("POST", `/api/today/items/${item}/delegation-preview`, { work }));
    office.leads("[abroad]", { to: "Binh", title: "Ask the shops", goal: "[shops] Ask them.", file: "shops.md" });
    const delegated = await b.send("POST", `/api/today/items/${item}/delegate`, { work, basis }, once());
    assert.ok(delegated.status < 300, JSON.stringify(delegated.body));
    given.asked = (delegated.body as TodayDelegated).mission.missionId;
    await office.rootWhen(given.asked, "WAITING_FOR_SUBORDINATES");

    // A CEO who was asked something.
    await office.appointed("Chi");
    office.mind = () => '```orbit-intent\n{"intent":"DIRECT_ANSWER"}\n```\n\nAll is well.';
    ok(await b.send("POST", "/api/executive/conversations", { text: "How are we doing?" }, once()), 201);
    await eventually(() => count("executive.turns WHERE account_id = $1 AND state = 'completed'"), (n) => n > 0, 30_000);

    // The Factory's engineer at work, whose pull request waits for An's word; and Vy's work, for which there is no room meanwhile.
    office.onGitHub.lets(false);
    fae = await office.onGitHub.engineer();
    await fae.verified("orbit/company", { "total.mjs": "export const total = (lines) => lines.reduce((a, b) => a + b, 0);\n" });
    await fae.propose({ headBranch: "orbit/company" });
    await eventually(async () => ok<{ approvals: ApprovalView[] }>(await b.get("/api/governance/approvals?state=pending")).approvals.length, (n) => n > 0);
    given.noRoom = await office.gives("Vy", "What is in stock", "[stock] Count the stock.");
    await eventually(() => count("workforce.runs WHERE account_id = $1 AND state = 'waiting_for_resources'"), (n) => n === 1, 20_000);

    // What an owner sets up: a webhook with a rule, a key, a schedule, an objective, a database.
    hook = ok(await b.send("POST", "/api/automation/sources", { name: "From GitHub", kind: "github" }), 201);
    const document = { title: "Look at {{input.title}}", goal: "Look at it.", target: { kind: "department", departmentId: office.dept.Engineering }, deliverables: [{ name: "report.md", required: true }], inputSchema: { type: "object", properties: { title: { type: "string", maxLength: 200 } }, additionalProperties: false } };
    const template = ok<MissionTemplateView>(await b.send("POST", "/api/automation/templates", { name: "Look", document }), 201);
    const scope = { sourceIds: [hook.source.id], templateIds: [template.id], departmentIds: [office.dept.Engineering], limits: { missionsPerHour: null, missionsPerDay: null, openMissions: null } };
    const grant = ok<AutomationGrantView>(await b.send("POST", "/api/automation/grants", { name: "Looks", description: "", scope, expiresInDays: null }), 201);
    const rule = { sourceId: hook.source.id, eventTypes: ["issues.opened"], conditions: { all: [] }, templateId: template.id, templateRevision: template.revision, input: {}, grantId: grant.id, cooldownSeconds: 0, review: null };
    ok<TriggerRuleView>(await b.send("POST", "/api/automation/rules", { name: "Looks", description: "", state: "enabled", document: rule }), 201);
    const account = ok<ServiceAccountView>(await b.send("POST", "/api/enterprise/service-accounts", { name: "Ticketing", grant: { departmentId: office.dept.Engineering, scopes: ["missions:create", "missions:read"], templateIds: [template.id] } }), 201);
    key = ok(await b.send("POST", `/api/enterprise/service-accounts/${account.id}/keys`, { expiresInDays: null }), 201);
    const schedule = { name: "Invoices", rule: { kind: "daily", timezone: "Asia/Ho_Chi_Minh", localTime: "08:00", period: "current" }, employeeId: office.who.Lan, mission: { goal: "[invoices] Total them.", deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: [] }, recipients: [], missedPolicy: "catch_up_latest" };
    ok(await b.send("POST", "/api/schedules", schedule), 201);
    ok<ObjectiveDetail>(await b.send("POST", "/api/objectives", { title: "More done cleanly", description: "", scope: "department", departmentId: office.dept.Engineering, ownerEmployeeId: office.who.Mai, cadence: "daily", targetAt: new Date(Date.now() + 30 * 86_400_000).toISOString() }), 201);
    ok(await b.send("POST", "/api/factory/databases", { name: "Quotes", engine: "postgresql", environment: "dev", host: "127.0.0.1", port: 5432, databaseName: "quotes", tlsMode: "disable-dev-only", user: "reader", password: "not-a-real-password", allowedSchemas: ["app"] }), 201);
    await h.app.get(EventDispatcher).drained();
  });
  after(() => office.shut());

  test("its owner reads what it holds, and it goes at their word only: its name typed back, against what they read", async () => {
    const v = await viewOf(an.b);
    assert.deepEqual([v.company?.id, v.company?.name, v.deletion], [first, "Acme", null]);
    const { holds: held } = v;
    assert.ok(held !== null);
    assert.equal(ok<ExecutiveState>(await an.b.get("/api/executive")).company?.deleting, false);
    assert.deepEqual([held.departments, held.employees, held.missions, held.openMissions, held.repositories, held.databases, held.automations], [3, 7, 6, 5, 1, 1, 2], JSON.stringify(held));
    assert.deepEqual([held.records, held.storageMiB > 0], [await count("records.documents WHERE account_id = $1"), true]);

    const version = v.company?.version as number;
    const before = { rows: await holds(h, COMPANYS, mine(), A_BEAT), view: await viewOf(an.b) };
    const refused: [Reply, number, string][] = [
      [await an.b.send("DELETE", "/api/office", { confirmName: "Acme" }), 428, "if_match_required"],
      [await asks(an.b, "Acme", version + 1), 412, "stale_version"],
      [await asks(an.b, "acme", version), 422, "confirm_name"],
      [await asks(an.b, "Bao's works", version), 422, "confirm_name"],
      [await an.b.send("DELETE", "/api/office", {}, ifMatch(version)), 400, "invalid_request"],
      [await an.b.send("DELETE", "/api/office", { confirmName: "Acme", force: true }, ifMatch(version)), 400, "invalid_request"],
      // (Bao's own company has another name: nobody reaches An's.)
      [await asks(bao.b, "Acme"), 422, "confirm_name"],
    ];
    for (const [r, status, code] of refused) assert.deepEqual([r.status, codeOf(r)], [status, code], JSON.stringify(r.body));
    // A key has no such route, and nor has anybody who is not signed in, or a page of somebody else's.
    const elsewhere = async (headers: Record<string, string>): Promise<number> =>
      (await fetch(`${h.url}/api/office`, { method: "DELETE", headers: { "content-type": "application/json", "if-match": `"${version}"`, ...headers }, body: JSON.stringify({ confirmName: "Acme" }) })).status;
    assert.deepEqual([await elsewhere({ "x-orbit-web": "1", authorization: `Bearer ${key.secret}` }), await elsewhere({ "x-orbit-web": "1" }), await elsewhere({ cookie: an.b.cookie, origin: "https://elsewhere.example" })], [401, 401, 403]);
    assert.deepEqual([moved(before.rows, await holds(h, COMPANYS, mine(), A_BEAT)), await viewOf(an.b)], [[], before.view], "and none of it changed anything");
  });

  let standing: Map<string, string>;
  let others: Map<string, string>;

  test("asked for while it works, and while its storage does not answer: whatever runs is stopped, what it asked of its owner is taken back, and it waits, saying why", async () => {
    assert.deepEqual([await count("workforce.runs WHERE account_id = $1 AND state = 'running'"), await count("workforce.runs WHERE account_id = $1 AND state = 'waiting_for_resources'")], [1, 1], "the Factory's engineer is at work, and Vy's is waiting for room");
    const pending = ok<{ approvals: ApprovalView[] }>(await an.b.get("/api/governance/approvals?state=pending")).approvals;
    assert.equal(pending.length, 1);
    assert.equal((await fae.use("factory_order_status")).isError, false);
    others = await holds(h, KEPT_TABLES.concat(COMPANYS.map((t) => t.table)).map((table) => ({ table })).filter((t) => t.table !== "app.accounts" && t.table !== "security.feed" && t.table !== "app.account_sessions"), accountOf(bao));

    office.sandbox.deleteAccountFails = new Error("connect ECONNREFUSED 127.0.0.1:8790");
    // Two tabs at the same moment: one deletion, and both are told of it.
    const version = (await viewOf(an.b)).company?.version;
    const both = await Promise.all([asks(an.b, "  Acme ", version), asks(an.b, "Acme", version)]);
    for (const r of both) assert.deepEqual([r.status, (r.body as CompanyDeletionView).company?.name, (r.body as CompanyDeletionView).deletion !== null], [202, "Acme", true], JSON.stringify(r.body));

    const waits = await eventually(() => viewOf(an.b), (v) => v.deletion?.step === "volumes" && v.deletion.waiting !== null, 40_000);
    assert.match(waits.deletion?.waiting ?? "", /ECONNREFUSED/);
    assert.deepEqual([waits.holds, waits.company?.name, waits.deletion?.requestedBy.startsWith("user:") || waits.deletion?.requestedBy.startsWith("owner:")], [null, "Acme", true], JSON.stringify(waits));

    assert.equal(await count("workforce.runs WHERE account_id = $1 AND state IN ('requested', 'waiting_for_resources', 'unschedulable', 'starting', 'running', 'unknown')"), 0, "nobody of it runs");
    assert.equal(await count("workforce.compute_reservations WHERE account_id = $1 AND released_at IS NULL"), 0, "and what they held of the host is given back");
    assert.equal(await count("governance.run_bindings WHERE account_id = $1 AND kind IN ('assignment', 'executive') AND ended_at IS NULL"), 0);
    assert.deepEqual([...office.sandbox.attempts.values()].filter((a) => a.spec.orbitId === mine() && !a.removed), []);
    assert.equal(await fae.use("factory_order_status").then((r) => r.isError, () => true), true, "what was at work has no door to Orbit Web any more");
    assert.deepEqual(ok<{ approvals: ApprovalView[] }>(await an.b.get("/api/governance/approvals?state=pending")).approvals, []);
    assert.equal(ok<ApprovalView>(await an.b.get(`/api/governance/approvals/${pending[0]?.id}`)).state, "expired");

    // Its page says so, and shows nobody at work; so does the day's list, where nothing of it waits for An any more.
    const r = await roster(an.b);
    assert.deepEqual([r.office?.name, r.office?.deletion?.step, r.ceo, r.departments, r.counts.employees, r.counts.inbox], ["Acme", "volumes", null, [], 0, 0]);
    const ceo = ok<ExecutiveState>(await an.b.get("/api/executive"));
    assert.deepEqual([ceo.company?.deleting, ceo.state, ceo.ceo, ceo.converse.code, ceo.assign.code, ceo.recruit.code], [true, "unavailable", null, "company_deleting", "company_deleting", "company_deleting"]);
    const board = await office.board(an);
    assert.deepEqual(Object.values(board.groups).flatMap((g) => g.items).filter((i) => i.origin === "orbit"), []);
  });

  test("from then on nobody changes anything of it: an owner is told so, a key opens nothing, a webhook is one nobody knows -- and what is the account's own goes on", async () => {
    const b = an.b;
    const objective = String((await h.sql("SELECT id FROM objectives.objectives WHERE account_id = $1", [b.accountId]))[0]?.id);
    const root = async (mission: string | undefined) => (await h.sql("SELECT id, version FROM workforce.assignments WHERE mission_id = $1 AND parent_id IS NULL", [mission ?? null]))[0];
    const [handedIn, asked] = [await root(given.handedIn), await root(given.asks)];
    const changes: [string, string, unknown, Record<string, string>?][] = [
      ["POST", "/api/office/setup", { name: "Another" }],
      ["POST", "/api/office/departments", { name: "Sales" }],
      ["POST", "/api/missions", { title: "More", goal: "More.", targetEmployeeId: office.who.Tam, whenBusy: "enqueue", deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: [] }, once()],
      ["POST", `/api/assignments/${handedIn?.id}/cancel`, { reason: "Over." }, ifMatch(Number(handedIn?.version))],
      ["POST", `/api/assignments/${asked?.id}/answer`, { answer: "The one of last spring." }, ifMatch(Number(asked?.version))],
      ["PUT", "/api/company/access", { rules: [{ kind: "repository", resourceId: office.onGitHub.repositoryId, mode: "NO_ACCESS" }] }],
      ["POST", "/api/objectives", { title: "Another", scope: "company" }],
      ["PATCH", `/api/objectives/${objective}`, { title: "Renamed" }, ifMatch(1)],
      ["POST", "/api/automation/sources", { name: "Another", kind: "github" }],
      ["POST", "/api/enterprise/service-accounts", { name: "Another", grant: { departmentId: office.dept.Engineering, scopes: ["missions:read"], templateIds: [] } }],
      ["POST", "/api/executive/conversations", { text: "Are you there?" }, once()],
    ];
    for (const [method, path, body, headers] of changes) {
      const r = await b.send(method, path, body, headers);
      assert.deepEqual([r.status, codeOf(r)], [409, "company_deleting"], `${method} ${path}: ${JSON.stringify(r.body)}`);
    }
    assert.equal(await withKey(), 401);
    assert.deepEqual(await hooked(hook.source.hookPath ?? "", hook.secret ?? ""), await hooked((hook.source.hookPath ?? "").replace(hook.source.id, randomUUID()), hook.secret ?? ""), "its webhook is as one that never was");
    // Asked again, it answers how far it is.
    const again = await asks(b, "Acme", 1);
    assert.deepEqual([again.status, (again.body as CompanyDeletionView).deletion?.step], [202, "volumes"]);

    ok(await b.send("PATCH", `/api/research/workspaces/${research.id}`, { name: "Prices everywhere" }));
    await office.prefer(b, { briefingAt: "09:00" });
    ok<Department>(await bao.b.send("POST", "/api/office/departments", { name: "Sales" }), 201);
  });

  test("nothing of it moves by itself either, whatever falls due in three days -- while its owner's day goes on", async () => {
    const quiet = async (): Promise<void> => {
      await h.app.get(EventDispatcher).drained(5_000).catch(() => undefined);
      await h.app.get(JobQueue).drained(10_000);
    };
    await quiet();
    standing = await holds(h, COMPANYS, mine());
    assert.ok([...standing.values()].filter((n) => !n.startsWith("0 ")).length >= 60, `it holds something in ${[...standing.values()].filter((n) => !n.startsWith("0 ")).length} tables`);
    const briefings = async (): Promise<number> => ok<TodayBriefingPage>(await an.b.get("/api/today/briefings")).briefings.length;
    const [runs, mornings] = [await count("today.sync_runs WHERE account_id = $1"), await briefings()];

    const looks: [new (...args: never[]) => object, string][] = [
      [SchedulesService, "sweep"],
      [ClarificationsService, "sweep"],
      [WorkLivenessService, "sweep"],
      [AssistantReleases, "sweep"],
      [SandboxProvisioner, "sweep"],
      [ManagedRepositoriesService, "heartbeat"],
      [AccessWatch, "heartbeat"],
      [ExperienceLifecycle, "sweep"],
      [RecordsService, "sweep"],
      [ObjectiveEvaluator, "enqueueDue"],
      [MailSync, "tick"],
      [DayPlanner, "tick"],
      [Maintenance, "tick"],
    ];
    const rounds = async (): Promise<void> => {
      await office.after(24 * 60);
      for (const [of, look] of looks) await ((h.app.get(of) as Record<string, () => Promise<unknown>>)[look] as () => Promise<unknown>)();
      // (And by a clock that is days ahead, where one is handed to them.)
      const ahead = new Date(Date.now() + 3 * 86_400_000);
      await h.app.get(SchedulesService).tick(ahead.getTime());
      await h.app.get(ObjectiveEvaluator).enqueueDue(ahead);
      await h.app.get(ClarificationsService).sweep(ahead.toISOString());
      await quiet();
    };
    for (let i = 0; i < 3; i += 1) await rounds();
    assert.deepEqual(moved(standing, await holds(h, COMPANYS, mine())), [], "every row of it is as it was");
    assert.ok((await count("today.sync_runs WHERE account_id = $1")) > runs, "what An watches was read");
    assert.ok((await briefings()) > mornings, "and there was a briefing each morning");
    assert.equal((await viewOf(an.b)).deletion?.step, "volumes");
  });

  test("a server that stops in the middle of it: the next one goes on by itself, and once the storage answers there is nothing of it left anywhere", async () => {
    const keys = credentialsOf();
    assert.ok(filesOf().length >= 2, `there are files of it: ${filesOf().join(", ")}`);
    const artefacts = existsSync(join(h.config.data.root, "workforce", "artifacts", accountOf(bao)));
    const company = await h.sql("SELECT credential_ref FROM db_intelligence.connections WHERE account_id = $1", [mine()]);
    assert.equal(company.length, 1);
    const today = async () => (await office.items(an.b)).map((i) => [i.object_key, i.title, i.status]);
    const kept = async () => ({
      items: await today(),
      research: ok<ResearchWorkspaceSummary[]>(await an.b.get("/api/research/workspaces")).map((w) => [w.id, w.name]),
      connections: ok<{ connections: RuntimeConnection[] }>(await an.b.get("/api/connections")).connections.map((c) => [c.id, c.auth]),
      sources: ok<TodaySourceView[]>(await an.b.get("/api/today/sources")).map((s) => s.id).sort(),
      policy: (await h.sql("SELECT id, digest, state FROM governance.policy_revisions WHERE account_id = $1 ORDER BY id", [mine()])),
    });
    const was = await kept();
    assert.ok(was.items.length >= 2 && was.sources.includes(source.id));

    // It stops with the work in its hands, as a process that was killed leaves it.
    await h.sql("UPDATE workforce.jobs SET state = 'leased', lease_token = gen_random_uuid(), lease_until = now() + interval '12 minutes', attempts = 99 WHERE account_id = $1 AND kind = 'office.delete'", [mine()]);
    h = await office.again();
    await eventually(() => office.sandbox.accountsDeleted.length, (n) => n > 0);
    const asked = office.sandbox.accountsDeleted.length;
    await eventually(() => office.sandbox.accountsDeleted.length, (n) => n > asked, 40_000);
    assert.equal((await viewOf(an.b)).deletion?.step, "volumes", "it asks the storage again, and waits");

    office.sandbox.deleteAccountFails = null;
    assert.deepEqual(await gone(an.b), { company: null, holds: null, deletion: null });

    const left = await holds(h, COMPANYS, mine());
    assert.deepEqual([...left].filter(([, held]) => !held.startsWith("0 ")), [], "no table holds a row of it");
    assert.deepEqual([filesOf(), office.sandbox.sandboxesOf(mine())], [[], []], "no file and no desk");
    assert.ok(office.sandbox.sandboxesOf(accountOf(bao)).length > 0, "Bao's are where they were");
    assert.equal(existsSync(join(h.config.data.root, "workforce", "artifacts", accountOf(bao))), artefacts);
    assert.deepEqual(credentialsOf().length, keys.length - 1, "its database's sign-in is gone, and no other");
    assert.deepEqual(await kept(), was, "and what is the account's own is as it was");
    assert.equal((await roster(an.b)).office, null);

    // What is kept of it is that it was, and who deleted it: in the account's own record, which holds together.
    const record = await office.record(an, "office.command");
    const last = record.filter((e) => String(e.command).startsWith("office.delet"));
    assert.deepEqual(last.map((e) => e.command), ["office.delete", "office.deleted"]);
    for (const e of last) assert.match(String(e.detail), /^Acme/);
    assert.equal(last[1]?.detail, "Acme: its 7 employees and everything else it held are gone");

    // Nobody else's anything is another than it was: what moved of Bao's is the department they made meanwhile, their signing
    // in again, and the record of both, which was looked through each day.
    const now = await holds(h, [...others.keys()].map((table) => ({ table })), accountOf(bao));
    const theirs = ["workforce.departments", "workforce.events", "workforce.consumer_inbox", "workforce.office_versions", "workforce.jobs", "governance.audit_events", "governance.audit_chains", "governance.audit_checkpoints", "app.users", "app.sessions"];
    assert.deepEqual(moved(others, now).filter((t) => !theirs.includes(t)), []);
    const room = ok<ResourceSummary>(await bao.b.get("/api/office/resources"));
    assert.ok(room.budget.authorized.cpuMillis > 0);
  });

  test("and another is made in its place: it works, holds nothing of the one before, and goes in its turn", async () => {
    assert.deepEqual([(await asks(an.b, "Acme", 1)).status, codeOf(await asks(an.b, "Acme", 1))], [404, "not_found"]);
    ok(await an.b.send("POST", "/api/office/setup", { name: "Acme" }));
    const again = await roster(an.b);
    assert.ok(again.office !== null && again.office.id !== first && again.office.deletion === null);
    assert.deepEqual([again.counts.employees, again.departments.length, again.counts.inbox], [0, 0, 0]);
    const resources = ok<ResourceSummary>(await an.b.get("/api/office/resources"));
    assert.deepEqual([resources.storage.committedMiB, resources.reserved.cpuMillis, resources.running], [0, 0, 0], JSON.stringify(resources));

    await office.department("Engineering");
    await office.hire("Mai", "Engineering", { manages: true });
    await office.hire("Tam", "Engineering");
    await office.appointed("Chi");
    const mission = await office.gives("Mai", "The quarter's report", "[quarter] Report on it.");
    await office.accept(mission);
    await eventually(() => count("records.documents WHERE account_id = $1"), (n) => n === 1, 30_000);
    assert.equal(ok<EmployeeDetail>(await an.b.get(`/api/employees/${office.who.Chi}`)).name, "Chi");

    const r = await asks(an.b, "Acme");
    assert.equal(r.status, 202, JSON.stringify(r.body));
    await gone(an.b);
    assert.deepEqual([...(await holds(h, COMPANYS, mine()))].filter(([, held]) => !held.startsWith("0 ")), []);
    await office.record(an);
  });
});

describe("what a company's deletion waits for, and what it does when something fails", () => {
  const sandbox = new FakeSandboxProvider();
  let fails: string | null = null;
  const removed: string[] = [];
  const keeper: CompanyFiles = {
    companyFiles: "the files of a test",
    removeCompanys: async (orbitId) => {
      if (fails !== null) throw new Error(fails);
      removed.push(orbitId);
    },
  };
  let h: Harness;
  let b: Browser;
  const made = async (name = "Small"): Promise<void> => void ok(await b.send("POST", "/api/office/setup", { name }));
  const waitsAt = (step: string): Promise<CompanyDeletionView> => eventually(() => viewOf(b), (v) => v.deletion?.step === step && v.deletion.waiting !== null, 20_000);

  before(async () => {
    h = await startHarness({ overrides: [[SANDBOX_PROVIDER, sandbox], [COMPANY_FILES, [keeper]]] });
    b = h.owner as Browser;
  });
  after(() => h.close());

  test("there is none to delete: that is said, and nothing is done", async () => {
    assert.deepEqual(await viewOf(b), { company: null, holds: null, deletion: null });
    const r = await asks(b, "Small", 1);
    assert.deepEqual([r.status, codeOf(r)], [404, "not_found"]);
  });

  test("whoever is in the middle of changing it is waited for, and so is work in a worker's hands", async () => {
    await made();
    const other = new Db({ url: h.database.url, poolMax: 2, connectTimeoutMs: 5_000, statementTimeoutMs: 30_000, searchPath: ["app", "research", "governance", "workforce", "public"] });
    let end = (): void => undefined;
    const over = new Promise<void>((resolve) => (end = resolve));
    try {
      let inside = (): void => undefined;
      const began = new Promise<void>((resolve) => (inside = resolve));
      // A command that began before: it is still writing.
      const command = other.tx(async () => {
        assert.equal((await other.one("SELECT workforce.company_entered($1) AS ok", [b.accountId]))?.ok, true);
        inside();
        await over;
        await other.query("INSERT INTO workforce.departments (id, account_id, name, position, created_at, updated_at) VALUES (gen_random_uuid(), $1, 'Late', 0, now(), now())", [b.accountId]);
      });
      await began;
      assert.equal((await asks(b, "Small")).status, 202);
      assert.match((await waitsAt("stopping")).deletion?.waiting ?? "", /A change to the company that began before is being finished/);
      assert.deepEqual(sandbox.accountsDeleted, [], "nothing is removed while it is");
      await h.sql("INSERT INTO workforce.jobs (id, account_id, kind, dedup_key, state, payload, run_at, attempts, max_attempts, lease_token, lease_until, created_at, updated_at) VALUES (gen_random_uuid(), $1, 'desk.publish', 'k', 'leased', '{}', now(), 1, 8, gen_random_uuid(), now() + interval '4 seconds', now(), now())", [b.accountId]);
      end();
      await command;
      const v = await eventually(() => viewOf(b), (x) => /background task/.test(x.deletion?.waiting ?? ""), 20_000);
      assert.equal(v.deletion?.waiting, "One background task of its has to finish first.");
      await gone(b);
    } finally {
      end();
      await other.close();
    }
    assert.deepEqual([...(await holds(h, COMPANYS, accountOf({ b })))].filter(([, held]) => !held.startsWith("0 ")), [], "what was written last went with it");
  });

  test("a storage where something of it still stands, and files that cannot be removed: each is said in words, and tried again until it is done", async () => {
    await made("Files");
    fails = "EBUSY: resource busy or locked, rm '/data/private/room'";
    const answers = ["2 container(s) of this account's employees still exist: they are removed first"];
    const real = sandbox.deleteAccount.bind(sandbox);
    sandbox.deleteAccount = async (orbitId: string) => {
      const detail = answers[0];
      return detail === undefined ? real(orbitId) : { gone: false, detail };
    };
    assert.equal((await asks(b, "Files")).status, 202);
    assert.equal((await waitsAt("volumes")).deletion?.waiting, "2 container(s) of this account's employees still exist: they are removed first.");
    answers.pop();
    assert.match((await waitsAt("files")).deletion?.waiting ?? "", /^The files of a test could not be removed: EBUSY/);
    const before = removed.length;
    fails = null;
    await gone(b);
    assert.ok(removed.length >= before + 2, "asked again at the very end, for what was written while the rest went");
  });

  test("what is written while its rows are removed is found, and goes too", async () => {
    await made("Late");
    const repo = h.app.get(CompanyDeletionRepository);
    const real = repo.removeSome.bind(repo);
    let wrote = 0;
    repo.removeSome = async (orbitId, ownKinds, step) => {
      const n = await real(orbitId, ownKinds, step);
      // Once the departments are gone, one more is written; and again on the next round.
      if (wrote < 2 && n === 0 && step.of.some((t) => t.table === "workforce.departments")) {
        wrote += 1;
        await h.sql("INSERT INTO workforce.departments (id, account_id, name, position, created_at, updated_at) VALUES (gen_random_uuid(), $1, $2, 0, now(), now())", [orbitId, `Late ${wrote}`]);
      }
      return n;
    };
    try {
      assert.equal((await asks(b, "Late")).status, 202);
      await gone(b);
    } finally {
      repo.removeSome = real;
    }
    assert.equal(wrote, 2);
    assert.equal(Number((await h.sql("SELECT count(*) AS n FROM workforce.departments WHERE account_id = $1", [b.accountId]))[0]?.n), 0);
    assert.equal(ok<{ ok: boolean }>(await b.send("POST", "/api/governance/audit/verify")).ok, true);
  });
});
