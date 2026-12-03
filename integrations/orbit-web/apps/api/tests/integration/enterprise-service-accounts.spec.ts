// SERVICE ACCOUNTS OF THE ENTERPRISE API (0.8.2), end to end through HTTP on PostgreSQL: a person's, for one department
// and only templates that send their missions there; a grant kept as revisions that never change, a new one only when
// the grant changed; a key's secret shown once and kept nowhere but as its hash; at most three live keys, held under
// concurrency; a revoked, expired or disabled key presents nobody; nothing of one account seen from another.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { ENTERPRISE_LIMITS, type ApiKeyView, type Department, type IssuedApiKey, type MissionTemplateView, type ServiceAccountGrantView, type ServiceAccountView } from "@orbit-web/contracts";
import { ApiKeyStore, parseApiKey } from "../../src/infra/enterprise/api-keys.js";
import { startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

const ifMatch = (v: number) => ({ "if-match": `"${v}"` });
const BASE = "/api/enterprise/service-accounts";

describe("service accounts of the Enterprise API", () => {
  let h: Harness;
  let b: Browser;
  let accountId: string;
  let billing: string;
  let legal: string;
  let billingTemplate: string;
  let legalTemplate: string;
  const now = () => new Date().toISOString();

  const department = async (name: string): Promise<string> => {
    const r = await b.send("POST", "/api/office/departments", { name });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return (r.body as Department).id;
  };
  const template = async (name: string, departmentId: string): Promise<string> => {
    const r = await b.send("POST", "/api/automation/templates", { name, document: { title: name, goal: "Answer the request.", target: { kind: "department", departmentId }, deliverables: [{ name: "report.md", required: true }] } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return (r.body as MissionTemplateView).id;
  };
  const create = async (name: string, grant: Record<string, unknown> = {}): Promise<ServiceAccountView> => {
    const r = await b.send("POST", BASE, { name, description: "An external system.", grant: { departmentId: billing, scopes: ["missions:create", "missions:read"], templateIds: [billingTemplate], ...grant } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body as ServiceAccountView;
  };
  const issue = async (id: string, body: Record<string, unknown> = { expiresInDays: null }): Promise<IssuedApiKey> => {
    const r = await b.send("POST", `${BASE}/${id}/keys`, body);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body as IssuedApiKey;
  };
  const code = (r: { body: unknown }): string => (r.body as { error?: { code?: string } }).error?.code ?? "";

  before(async () => {
    h = await startHarness();
    b = h.owner as Browser;
    accountId = h.accountId as string;
    assert.equal((await b.send("POST", "/api/office/setup", { name: "Enterprise office" })).status, 200);
    billing = await department("Billing");
    legal = await department("Legal");
    billingTemplate = await template("Billing question", billing);
    legalTemplate = await template("Legal question", legal);
  });
  after(async () => h?.close());

  test("a service account is the owner's, for one department and only templates that send their missions there", async () => {
    const a = await create("Ticketing");
    assert.deepEqual([a.state, a.grant.revision, a.grant.departmentId, a.grant.scopes, a.grant.templateIds, a.keys, a.version], ["active", 1, billing, ["missions:create", "missions:read"], [billingTemplate], [], 1]);
    assert.deepEqual(a.grant.limits, { missionsPerHour: null, missionsPerDay: null, openMissions: null });
    const elsewhere = await b.send("POST", BASE, { name: "Crossed", grant: { departmentId: billing, scopes: ["missions:create"], templateIds: [legalTemplate] } });
    assert.deepEqual([elsewhere.status, code(elsewhere)], [422, "template_not_for_department"]);
    const nobody = await b.send("POST", BASE, { name: "Unknown", grant: { departmentId: billing, scopes: ["missions:create"], templateIds: ["00000000-0000-4000-8000-000000000001"] } });
    assert.deepEqual([nobody.status, code(nobody)], [422, "template_unknown"]);
    const gone = await b.send("POST", BASE, { name: "Gone", grant: { departmentId: "00000000-0000-4000-8000-000000000002", scopes: ["missions:create"], templateIds: [] } });
    assert.equal(gone.status, 404, JSON.stringify(gone.body));
    const made = await b.send("POST", "/api/office/departments", { name: "Archived" });
    const archived = (made.body as Department).id;
    const closing = await b.send("POST", `/api/office/departments/${archived}/archive`, {}, ifMatch((made.body as Department).version));
    assert.equal(closing.status, 200, JSON.stringify(closing.body));
    const closed = await b.send("POST", BASE, { name: "Closed", grant: { departmentId: archived, scopes: ["missions:create"], templateIds: [] } });
    assert.deepEqual([closed.status, code(closed)], [409, "department_archived"]);
    const bad = await b.send("POST", BASE, { name: "Bad", grant: { departmentId: billing, scopes: ["admin"], templateIds: [] } });
    assert.deepEqual([bad.status, code(bad)], [400, "invalid_request"]);
    // Audited without a secret, a hash or a key.
    const audit = await h.sql("SELECT data FROM governance.audit_events WHERE account_id = $1 AND data->>'command' = 'service_account.create'", [accountId]);
    assert.ok(audit.some((r) => (r.data as { aggregateId: string }).aggregateId === a.id), JSON.stringify(audit));
  });

  test("a grant is a new revision only when it changed; every revision is kept and never changes", async () => {
    const a = await create("Revisions");
    const same = await b.send("PATCH", `${BASE}/${a.id}`, { grant: { departmentId: billing, scopes: ["missions:read", "missions:create"], templateIds: [billingTemplate, billingTemplate] } }, ifMatch(a.version));
    assert.equal(same.status, 200, JSON.stringify(same.body));
    assert.equal((same.body as ServiceAccountView).grant.revision, 1, "the same grant, said another way, is no new revision");
    const v = (same.body as ServiceAccountView).version;
    const staleWrite = await b.send("PATCH", `${BASE}/${a.id}`, { name: "Late" }, ifMatch(a.version));
    assert.equal(staleWrite.status, 412, JSON.stringify(staleWrite.body));
    const wider = await b.send("PATCH", `${BASE}/${a.id}`, { grant: { departmentId: billing, scopes: ["missions:create", "missions:read", "artifacts:read"], templateIds: [billingTemplate], limits: { missionsPerHour: 30 } } }, ifMatch(v));
    assert.equal(wider.status, 200, JSON.stringify(wider.body));
    const w = wider.body as ServiceAccountView;
    assert.deepEqual([w.grant.revision, w.grant.scopes, w.grant.limits.missionsPerHour], [2, ["missions:create", "missions:read", "artifacts:read"], 30]);
    const revisions = (await b.get(`${BASE}/${a.id}/grants`)).body as ServiceAccountGrantView[];
    assert.deepEqual(revisions.map((g) => g.revision), [2, 1]);
    await assert.rejects(h.sql("UPDATE enterprise.grants SET scopes = ARRAY['missions:read'] WHERE account_id = $1 AND service_account_id = $2", [accountId, a.id]), /never changes/);
    await assert.rejects(h.sql("DELETE FROM enterprise.grants WHERE account_id = $1 AND service_account_id = $2", [accountId, a.id]), /never changes/);
  });

  test("a key's secret is shown once and kept nowhere but as its hash; it presents its service account until it is revoked", async () => {
    const a = await create("Keys");
    const issued = await issue(a.id, { expiresInDays: 30 });
    const parsed = parseApiKey(issued.secret);
    assert.ok(parsed !== null, issued.secret.slice(0, 10));
    assert.equal(parsed.credentialId, issued.key.id);
    assert.equal(issued.key.state, "live");
    assert.ok(issued.key.prefix.startsWith("orbk_") && !issued.key.prefix.includes(parsed.secret));
    assert.ok(Math.abs(Date.parse(issued.key.expiresAt as string) - (Date.now() + 30 * 86_400_000)) < 120_000);
    // Kept as its hash -- and nowhere as itself: not in a row, an event, an audit record or a later read.
    const kept = await h.sql("SELECT secret_hash FROM enterprise.credentials WHERE account_id = $1 AND id = $2", [accountId, issued.key.id]);
    assert.equal(kept[0]?.secret_hash, createHash("sha256").update(`orbit-web/api-key/${parsed.secret}`).digest("hex"));
    const hash = String(kept[0]?.secret_hash);
    const rows = async (table: string): Promise<string> => JSON.stringify(await h.sql(`SELECT to_jsonb(t) AS r FROM (SELECT * FROM ${table} WHERE account_id = $1) t`, [accountId]));
    const told = (await rows("governance.audit_events")) + (await rows("workforce.events")) + (await rows("workforce.idempotency_keys"));
    assert.ok(!told.includes(parsed.secret) && !told.includes(hash), "neither the secret nor its hash is in an audit record or an event");
    assert.ok(!(await rows("enterprise.credentials")).includes(parsed.secret), "the key's row keeps its hash, never its secret");
    const read = JSON.stringify((await b.get(`${BASE}/${a.id}`)).body);
    assert.ok(!read.includes(parsed.secret) && !read.includes(hash), "a later read shows neither");
    // It presents its service account (and nothing else does).
    const store = h.app.get(ApiKeyStore);
    const presented = await store.verify(issued.secret, now());
    assert.deepEqual(presented && { ...presented }, { accountId, serviceAccountId: a.id, credentialId: issued.key.id, name: "Keys", departmentId: billing, scopes: ["missions:create", "missions:read"], grantRevision: 1 });
    const tampered = `${issued.secret.slice(0, -1)}${issued.secret.endsWith("A") ? "B" : "A"}`;
    assert.equal(await store.verify(tampered, now()), null);
    assert.equal(await store.verify(`orbk_${"0".repeat(8)}-0000-4000-8000-000000000000_${parsed.secret}`, now()), null);
    // Disabled: it presents nobody, and is issued no key; active again, it does.
    const off = await b.send("PATCH", `${BASE}/${a.id}`, { state: "disabled" }, ifMatch(((await b.get(`${BASE}/${a.id}`)).body as ServiceAccountView).version));
    assert.equal(off.status, 200, JSON.stringify(off.body));
    assert.equal(await store.verify(issued.secret, now()), null);
    const refused = await b.send("POST", `${BASE}/${a.id}/keys`, { expiresInDays: null });
    assert.deepEqual([refused.status, code(refused)], [409, "service_account_disabled"]);
    assert.equal((await b.send("PATCH", `${BASE}/${a.id}`, { state: "active" }, ifMatch((off.body as ServiceAccountView).version))).status, 200);
    assert.notEqual(await store.verify(issued.secret, now()), null);
    // Past its time it presents nobody.
    assert.equal(await store.verify(issued.secret, new Date(Date.now() + 31 * 86_400_000).toISOString()), null);
    // Revoked with a reason, once.
    const noReason = await b.send("POST", `${BASE}/${a.id}/keys/${issued.key.id}/revoke`, {});
    assert.deepEqual([noReason.status, code(noReason)], [400, "invalid_request"]);
    const revoked = await b.send("POST", `${BASE}/${a.id}/keys/${issued.key.id}/revoke`, { reason: "rotated" });
    assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
    assert.deepEqual([(revoked.body as ApiKeyView).state, (revoked.body as ApiKeyView).revokeReason], ["revoked", "rotated"]);
    assert.equal(await store.verify(issued.secret, now()), null);
    const again = await b.send("POST", `${BASE}/${a.id}/keys/${issued.key.id}/revoke`, { reason: "again" });
    assert.deepEqual([again.status, code(again)], [409, "key_revoked"]);
    const listed = ((await b.get(`${BASE}/${a.id}`)).body as ServiceAccountView).keys;
    assert.deepEqual(listed.map((k) => [k.id, k.state]), [[issued.key.id, "revoked"]]);
  });

  test("a service account holds at most three live keys -- four asked for at once make three", async () => {
    const a = await create("Rotation");
    const asked = await Promise.all([0, 1, 2, 3].map(() => b.send("POST", `${BASE}/${a.id}/keys`, { expiresInDays: null })));
    assert.deepEqual(asked.map((r) => r.status).sort(), [201, 201, 201, 409]);
    assert.equal(code(asked.find((r) => r.status === 409) as { body: unknown }), "key_limit");
    const view = (await b.get(`${BASE}/${a.id}`)).body as ServiceAccountView;
    assert.equal(view.keys.filter((k) => k.state === "live").length, ENTERPRISE_LIMITS.liveKeys);
    const first = view.keys[0] as ApiKeyView;
    assert.equal((await b.send("POST", `${BASE}/${a.id}/keys/${first.id}/revoke`, { reason: "rotation" })).status, 200);
    await issue(a.id);
  });

  test("another account sees none of them, and cannot change them", async () => {
    const a = (await b.get(BASE)).body as ServiceAccountView[];
    const mine = a[0] as ServiceAccountView;
    const other = await h.as("someone-else");
    assert.deepEqual((await other.get(BASE)).body, []);
    assert.equal((await other.get(`${BASE}/${mine.id}`)).status, 404);
    assert.equal((await other.send("PATCH", `${BASE}/${mine.id}`, { name: "Taken" }, ifMatch(mine.version))).status, 404);
    assert.equal((await other.send("POST", `${BASE}/${mine.id}/keys`, { expiresInDays: null })).status, 404);
  });

  test("an account has at most so many service accounts", async () => {
    const have = Number((await h.sql("SELECT count(*) AS n FROM enterprise.service_accounts WHERE account_id = $1", [accountId]))[0]?.n);
    for (let i = have; i < ENTERPRISE_LIMITS.serviceAccounts; i += 1) {
      const id = `00000000-0000-4000-9000-${String(i).padStart(12, "0")}`;
      await h.sql("INSERT INTO enterprise.service_accounts (id, account_id, name, state, grant_revision, created_by, created_at, updated_at) VALUES ($1, $2, $3, 'active', 1, 'test', now(), now())", [id, accountId, `Filler ${i}`]);
      await h.sql("INSERT INTO enterprise.grants (account_id, service_account_id, revision, department_id, scopes, template_ids, limits, created_by, created_at) VALUES ($1, $2, 1, $3, ARRAY['missions:read'], ARRAY[]::uuid[], '{}'::jsonb, 'test', now())", [accountId, id, billing]);
    }
    const over = await b.send("POST", BASE, { name: "One too many", grant: { departmentId: billing, scopes: ["missions:read"], templateIds: [] } });
    assert.deepEqual([over.status, code(over)], [409, "service_account_limit"]);
  });
});
