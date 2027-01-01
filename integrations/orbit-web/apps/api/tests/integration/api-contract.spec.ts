// WHAT HOLDS FOR EVERY ROUTE a signed-in person reaches (ADR 0067, "One contract for a request"), asked of each one the running
// application declares -- so a route that is added later is held to it as well:
//   * what names nothing and what says nothing is answered in the one shape of an error, with a code that stays and words a
//     person can read, and never by a failure of Orbit Web's own;
//   * what is another account's is answered word for word as what is not there;
//   * reading changes nothing: after a GET every table holds what it held before.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { DEFAULT_PRESETS, type ApprovalView, type EmployeeDetail, type EventSourceWithSecret, type FactoryReadinessView, type ResponsibilityView, type TodaySyncRunView } from "@orbit-web/contracts";
import { EventDispatcher } from "../../src/contexts/shared/infrastructure/consumers.js";
import { JobQueue } from "../../src/contexts/shared/infrastructure/jobs.js";
import { document } from "../../src/testing/autonomy-rows.js";
import { FactoryOffice, OnGitHub } from "../../src/testing/factory-office.js";
import { eventually, type Browser, type Reply } from "../../src/testing/harness.js";
import { routesOf, type Route } from "../../src/testing/routes.js";
import { codeOf, ifMatch, ok } from "../../src/testing/today-kit.js";

const NOWHERE = "00000000-0000-4000-8000-00000000abcd";
// As anybody may write one into an address: what no text of PostgreSQL's holds, what is cut off in the middle, what is no
// text at all, a quotation, a way out of a folder, and one without an end.
const ODD = ["%00", "a%00b", "%", "%ff", "%22%27%3B--", "..%2F..%2Fetc", "%F0%9F%98%80", "x".repeat(4000)];
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
// Endless by design, and read by tests of its own.
const STREAMS = new Set(["/api/events"]);
// What this installation has no Microsoft app for says so with a code of its own.
const NOT_SET_UP = new Set(["microsoft_unavailable", "microsoft_app_missing"]);
// What is written while somebody reads, none of it a change to the account's work: an attempt that runs says that it is there
// still and what it uses, a sign-in when it was last used, each reader of events how far it is, a desk that is opened how
// much room it takes, and the audit who looked at whose performance and at which record.
const BEATS: Record<string, string> = { "workforce.runs": "{lease_until,heartbeat_at,usage,updated_at}", "app.account_sessions": "{last_seen_at}" };
const ASIDE = new Set(["workforce.consumer_registrations", "workforce.storage_usage", "governance.audit_events", "governance.audit_chains"]);

const shown = (r: Reply): string => `${r.status} ${JSON.stringify(r.body)?.slice(0, 300)}`;

describe("every route a signed-in person reaches", () => {
  const office = new FactoryOffice();
  let ann: Browser;
  let bob: Browser;
  let routes: Route[];
  // One thing of Ann's under each address that has any.
  const things = new Map<string, string>();

  const first = (body: unknown, name: string): string | null => {
    const lists = Array.isArray(body) ? [body] : Object.values((body ?? {}) as Record<string, unknown>).filter(Array.isArray);
    for (const one of lists.flat() as Record<string, unknown>[]) for (const by of [name, "id", "key"]) if (typeof one?.[by] === "string") return one[by] as string;
    return null;
  };
  const firstParameter = (path: string): { before: string; name: string } | null => {
    const found = /^(.*?)\/:([A-Za-z]+)/.exec(path);
    return found === null ? null : { before: found[1] as string, name: found[2] as string };
  };
  // The address of something of Ann's this route serves (null: she has none of its kind).
  const ofHers = (path: string): string | null => {
    const parameter = firstParameter(path);
    if (parameter === null) return path;
    const id = things.get(parameter.before);
    if (id === undefined) return null;
    const rest = path.slice(`${parameter.before}/:${parameter.name}`.length);
    return rest.includes("/:") ? null : `${parameter.before}/${encodeURIComponent(id)}${rest}`;
  };
  const ask = (b: Browser, r: Route, path: string, body: unknown): Promise<Reply> => (r.method === "GET" ? b.get(path) : b.send(r.method, path, body, { ...ifMatch(1), "idempotency-key": randomUUID() }));

  before(async () => {
    const h = await office.open((kit) => new OnGitHub(kit));
    ann = office.b;
    bob = await h.as("bob", { connect: false });
    routes = routesOf(h).filter((r) => !r.open && !r.agent && !r.external && !r.hook && !STREAMS.has(r.path));

    // Something in as many rooms as a morning fills: a delivery whose pull request is open, an issue found at a provider ...
    const project = await office.binding({ automaticPullRequests: true });
    const fae = await office.engineer({ project, target: "PR_VERIFIED" });
    await fae.verified("orbit/contract", { "contract.mjs": "export const n = 1;\n" });
    assert.match((await fae.propose()).text, /^The pull request is open/);
    const hers = office.github.person("ann-hub", { name: "Ann" });
    const repo = office.github.repository("acme/today", { readers: [hers] });
    office.github.work.issue(repo, "Totals disagree", { by: hers, assignees: [hers] });
    const [source] = await office.watch(ann, await office.connect(ann, hers), office.repo(repo));
    assert.ok(source !== undefined);
    const run: TodaySyncRunView = await office.read(ann, source);
    // ... and one of each thing an owner registers.
    const made = async <T extends { id: string }>(path: string, body: unknown): Promise<string> => {
      const { id } = ok<T>(await ann.send("POST", path, body), 201);
      things.set(path.replace(/\/draft$/, ""), id);
      return id;
    };
    things.set("/api/automation/sources", ok<EventSourceWithSecret>(await ann.send("POST", "/api/automation/sources", { name: "Hub", kind: "github" }), 201).source.id);
    await made("/api/factory/databases", { name: "Quotes", engine: "postgresql", environment: "dev", host: "127.0.0.1", port: 5432, databaseName: "quotes", tlsMode: "disable-dev-only", user: "reader", password: "not-a-real-password", allowedSchemas: ["app"] });
    await made("/api/factory/capabilities/draft", {
      ...{ capabilityKey: "ann.reader", version: "1.0.0", kind: "adapter", transport: "postgres-wire", semanticContract: "orbit.state.read", scope: "company", sourceManifest: {} },
      commandSchemas: [{ name: "ann_read", version: "1.0.0", description: "Reads", operation: "bounded_read", semanticContract: "orbit.state.read" }],
    });
    // (Of somebody who may look after something: the Factory's engineer may not.)
    const { profile } = ok<EmployeeDetail>(await ann.get(`/api/employees/${ok<FactoryReadinessView>(await ann.get("/api/factory/readiness")).employeeId}`));
    const lan = ok<EmployeeDetail>(await ann.send("POST", "/api/employees", { name: "Lan", profile, resources: DEFAULT_PRESETS[0]?.profile, skipProbation: true, skipReason: "a test employee" }), 201).id;
    await eventually(async () => ok<EmployeeDetail>(await ann.get(`/api/employees/${lan}`)), (e) => e.sandbox.state === "READY");
    things.set("/api/responsibilities", ok<ResponsibilityView>(await ann.send("POST", `/api/employees/${lan}/responsibilities`, { document: document(), template: null }, { "idempotency-key": randomUUID() }), 201).id);
    const factory = ok<FactoryReadinessView>(await ann.get("/api/factory/readiness"));
    const order = await office.order(fae.orderId);
    const [effect] = await office.proposals(fae.orderId);
    assert.ok(effect !== undefined);
    const approvals = ok<{ approvals: ApprovalView[] }>(await ann.get("/api/governance/approvals")).approvals;
    const elsewhere: [string, string | null | undefined][] = [
      ["/api/employees", factory.employeeId],
      ["/api/office/employees", factory.employeeId],
      ["/api/performance/employees", factory.employeeId],
      ["/api/departments", factory.departmentId],
      ["/api/governance/departments", factory.departmentId],
      ["/api/performance/departments", factory.departmentId],
      ["/api/missions", order.missionId],
      ["/api/today/missions", order.missionId],
      ["/api/assignments", order.rootAssignmentId],
      ["/api/factory/proposals", effect.proposalId],
      ["/api/factory/intents", effect.intentId],
      ["/api/factory/repositories", office.repositoryId],
      ["/api/today/sync-runs", run.id],
      ["/api/governance/approvals", approvals[0]?.id],
    ];
    for (const [under, id] of elsewhere) if (typeof id === "string") things.set(under, id);
    for (const r of routes.filter((x) => x.method === "GET" && !x.path.includes(":"))) {
      const parameter = routes.map((x) => firstParameter(x.path)).find((p) => p?.before === r.path);
      const id = parameter === undefined || parameter === null ? null : first((await ann.get(r.path)).body, parameter.name);
      if (id !== null && !things.has(r.path)) things.set(r.path, id);
    }
  });
  after(() => office.shut());

  test("reading changes nothing", async () => {
    await office.h.app.get(EventDispatcher).drained();
    await office.h.app.get(JobQueue).drained(10_000);
    const tables = (await office.h.sql("SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')")).map((t) => String(t.name)).filter((t) => !ASIDE.has(t));
    const kept = async (): Promise<Map<string, unknown>> => {
      const each = tables.map((t) => `SELECT '${t}' AS name, md5(string_agg(d, '' ORDER BY d)) AS holds FROM (SELECT md5((to_jsonb(r) - '${BEATS[t] ?? "{}"}'::text[])::text) AS d FROM ${t} r) x`);
      return new Map((await office.h.sql(each.join(" UNION ALL "))).map((r) => [String(r.name), r.holds]));
    };
    let as = await kept();
    const read: string[] = [];
    for (const r of routes.filter((x) => x.method === "GET")) {
      const path = ofHers(r.path);
      if (path === null) continue;
      const got = await ann.get(path);
      const now = await kept();
      assert.deepEqual(tables.filter((t) => now.get(t) !== as.get(t)), [], `GET ${r.path} (${got.status})`);
      as = now;
      if (got.status === 200) read.push(r.path);
    }
    assert.ok(read.length >= 120, `${read.length} answered with something of hers`);
    for (const area of ["today", "activity", "factory", "executive", "automation", "governance"]) assert.ok(read.some((p) => p.startsWith(`/api/${area}`)), area);
  });

  test("what names nothing and what says nothing is refused with a code and words, never by a failure", async () => {
    let refused = 0;
    for (const r of routes.filter((x) => !/^\/api\/auth\/logout/.test(x.path))) {
      const named = r.path.includes("/:");
      for (const id of named ? ["not-an-id", NOWHERE] : [""]) {
        for (const body of r.method === "GET" ? [undefined] : [{}, [], { "a-field-nobody-reads": true }]) {
          const got = await ask(bob, r, r.path.replace(/:[A-Za-z]+/g, id), body);
          const said = `${r.method} ${r.path} [${id}] ${JSON.stringify(body)}: ${shown(got)}`;
          if (got.status < 400) {
            assert.ok(!named, `there is something at an address that names nothing: ${said}`);
            continue;
          }
          refused += 1;
          assert.ok(got.status < 500 || NOT_SET_UP.has(codeOf(got)), said);
          const { code, message } = (got.body as { error?: { code?: unknown; message?: unknown } } | null)?.error ?? {};
          assert.ok(typeof code === "string" && /^[a-z0-9_]+$/.test(code) && typeof message === "string" && message.length > 0, said);
        }
      }
    }
    assert.ok(refused > 500, `${refused} refusals were read`);
  });

  test("nothing that is written into an address in place of an id is a failure of Orbit Web's", async () => {
    let refused = 0;
    for (const r of routes.filter((x) => x.path.includes("/:"))) {
      for (const id of ODD) {
        const got = await ask(bob, r, r.path.replace(/:[A-Za-z]+/g, () => id), {});
        const said = `${r.method} ${r.path} [${id.slice(0, 20)}]: ${shown(got)}`;
        const { code, message } = (got.body as { error?: { code?: unknown; message?: unknown } } | null)?.error ?? {};
        assert.ok(got.status >= 400 && (got.status < 500 || NOT_SET_UP.has(codeOf(got))), said);
        assert.ok(typeof code === "string" && /^[a-z0-9_]+$/.test(code) && typeof message === "string" && message.length > 0 && message.length < 1000, said);
        refused += 1;
      }
    }
    assert.ok(refused > 1000, `${refused} refusals were read`);
  });

  // Every command of the Factory's whose body is held to packages/contracts, factory-requests.ts: 0.8.2 took these as they came.
  test("a request that says something wrongly is refused before anything is done, each field that is wrong by its name", async () => {
    const order = things.get("/api/factory/orders");
    const release = { pipelineId: NOWHERE, revision: "rev-1", artifactDigest: "0".repeat(64), rollbackPlan: { notes: "Back to the one before" } };
    const wrongly: [string, string, Record<string, unknown>, string[]][] = [
      ["POST", `/api/factory/orders/${order}/select-runtime`, { preferredRuntime: "claud", automatic: false, reason: "It is quicker" }, ["preferredRuntime", "automatic", "reason"]],
      ["POST", "/api/factory/capabilities/draft", { capabilityKey: "ann.reader", effects: "read_only", commandSchemas: [] }, ["version", "kind", "scope", "effects", "commandSchemas"]],
      ["POST", `/api/factory/capabilities/${NOWHERE}/activate`, { expectedDigest: "abc" }, ["expectedDigest"]],
      ["POST", `/api/factory/capabilities/${NOWHERE}/revoke`, { state: "deleted" }, ["state"]],
      ["POST", "/api/factory/pipelines", { name: "Web", provider: "jenkins", verifiesPinnedInput: "false" }, ["provider", "environment", "targetKey", "verifiesPinnedInput"]],
      ...(["staging", "production", "production-migrate"] as const).map((to): [string, string, Record<string, unknown>, string[]] => ["POST", `/api/factory/orders/${order}/releases/${to}`, { ...release, recoveryReadinessVerified: "false", rollbackPlan: {} }, ["recoveryReadinessVerified", "rollbackPlan.notes"]]),
      ["POST", `/api/factory/orders/${order}/releases/rollback`, { pipelineId: "the-first", targetRevision: "rev-0", targetArtifactDigest: "0", dbCompatibilityChecked: "false" }, ["pipelineId", "dbCompatibilityChecked"]],
      ["POST", "/api/factory/databases", { name: "Quotes", password: "correct horse", tenantFilterColum: "company_id", maskedColumns: { email: "hidden" }, port: "5432" }, ["tenantFilterColum", "maskedColumns", "port", "host"]],
      ["PUT", `/api/factory/databases/${NOWHERE}/write-credential`, { user: "writer", password: "correct horse", maxAffectedRowsCap: "5" }, ["maxAffectedRowsCap"]],
      ["POST", `/api/factory/databases/orders/${order}/propose-write`, { sql: "", maxAffectedRows: -1 }, ["connectionId", "employeeId", "sql", "maxAffectedRows", "witnessKey"]],
      ["POST", `/api/factory/databases/proposals/${NOWHERE}/execute-write`, { params: "1500" }, ["params"]],
    ];
    for (const [method, path, body, names] of wrongly) {
      const got = await ann.send(method, path, body);
      const said = `${method} ${path}: ${shown(got)}`;
      assert.deepEqual([got.status, codeOf(got)], [400, "invalid_request"], said);
      const errors = (got.body as { error: { details: { errors: string[] } } }).error.details.errors;
      for (const name of names) assert.ok(errors.some((e) => e.startsWith(`${name} `) || e.startsWith(`${name}[`)), `${name}: ${said}`);
      assert.doesNotMatch(JSON.stringify(got.body), /correct horse/, said);
    }
    // What is said rightly of something that is not there is not found: 0.8.2 ended in an error of the database's.
    const draft = { capabilityKey: "ann.other", version: "1.0.0", kind: "adapter", transport: "postgres-wire", semanticContract: "orbit.state.read", scope: "company", sourceManifest: {}, commandSchemas: [{ name: "ann_other", version: "1.0.0", description: "Reads", operation: "bounded_read", semanticContract: "orbit.state.read" }] };
    for (const [path, body] of [
      ...["projectBindingId", "employeeId", "connectionId", "previousRevisionId"].map((name): [string, Record<string, unknown>] => ["/api/factory/capabilities/draft", { ...draft, ...(name === "projectBindingId" ? { scope: "project" } : {}), [name]: NOWHERE }]),
      [`/api/factory/orders/${order}/releases/staging`, release] as [string, Record<string, unknown>],
    ]) {
      const got = await ann.send("POST", path, body);
      assert.deepEqual([got.status, codeOf(got)], [404, "not_found"], `${path} ${JSON.stringify(body)}: ${shown(got)}`);
    }
    assert.equal(ok<unknown[]>(await ann.get("/api/factory/capabilities")).length, 1);
  });

  test("what is another account's is answered as what is not there", async () => {
    const asked: string[] = [];
    for (const r of routes) {
      const hers = ofHers(r.path);
      const nothing = hers?.replace(UUID, randomUUID());
      // (A provider's name is anybody's.)
      if (hers === null || nothing === undefined || nothing === hers) continue;
      const [one, other] = [await ask(bob, r, hers, {}), await ask(bob, r, nothing, {})];
      assert.deepEqual([one.status, codeOf(one)], [other.status, codeOf(other)], `${r.method} ${r.path}: ${shown(one)} | ${shown(other)}`);
      assert.ok(one.status >= 400, `${r.method} ${r.path}: ${shown(one)}`);
      if (one.status === 404) asked.push(r.path);
    }
    assert.ok(asked.length >= 65, `${asked.length} of Ann's things were asked for`);
  });
});
