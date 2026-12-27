// EVENT SOURCES (0.8.2), end to end through HTTP on PostgreSQL: a person's; a webhook source's signing secret made by
// Orbit Web, shown once and kept only sealed -- never in a read, a revision or the audit; what a source takes kept as
// revisions that never change, a new one only when its settings changed; retired for ever; a new secret while the one it
// replaces still verifies for as long as the owner said; at most so many sources; nothing of one account seen from
// another.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { AUTOMATION_LIMITS, type EventSourceRevisionView, type EventSourceView, type EventSourceWithSecret } from "@orbit-web/contracts";
import { startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

const ifMatch = (v: number) => ({ "if-match": `"${v}"` });
const BASE = "/api/automation/sources";
const SECRET = /^orbwh_[A-Za-z0-9_-]{43}$/;

describe("event sources", () => {
  let h: Harness;
  let b: Browser;
  let accountId: string;

  const create = async (body: Record<string, unknown>): Promise<EventSourceWithSecret> => {
    const r = await b.send("POST", BASE, body);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body as EventSourceWithSecret;
  };
  const code = (r: { body: unknown }): string => (r.body as { error?: { code?: string } }).error?.code ?? "";

  before(async () => {
    h = await startHarness();
    b = h.owner as Browser;
    accountId = h.accountId as string;
    assert.equal((await b.send("POST", "/api/office/setup", { name: "Automation office" })).status, 200);
  });
  after(async () => h?.close());

  test("a webhook source's secret is Orbit Web's, shown once, and kept only sealed -- in no read, revision or audit record", async () => {
    const { source, secret } = await create({ name: "Billing system", description: "Invoices paid.", kind: "generic_webhook" });
    assert.match(secret ?? "", SECRET);
    assert.deepEqual([source.kind, source.state, source.revision, source.version, source.hookPath, source.previousSecretUntil], ["generic_webhook", "active", 1, 1, `/api/v1/hooks/${source.id}`, null]);
    assert.deepEqual(source.settings, { maxBodyBytes: 262_144, toleranceSeconds: 300, matchesPerEvent: 3, eventTypes: [] });
    assert.ok(source.secretSetAt !== null);
    const reads = [await b.get(BASE), await b.get(`${BASE}/${source.id}`), await b.get(`${BASE}/${source.id}/revisions`)];
    for (const r of reads) {
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.ok(!JSON.stringify(r.body).includes(secret as string), "a read shows the secret");
      assert.ok(!JSON.stringify(r.body).includes("orbwh_"), "a read shows a secret");
    }
    const [row] = await h.sql("SELECT secret_sealed FROM automation.event_sources WHERE id = $1", [source.id]);
    assert.ok(typeof row?.secret_sealed === "string" && !(row.secret_sealed as string).includes(secret as string) && !(row.secret_sealed as string).includes("orbwh_"));
    const kept = await h.sql("SELECT data::text AS d FROM governance.audit_events WHERE account_id = $1", [accountId]);
    assert.ok(kept.some((r) => String(r.d).includes("event_source.create")), "the creation is audited");
    assert.ok(!kept.some((r) => String(r.d).includes(secret as string) || String(r.d).includes(row?.secret_sealed as string)), "the audit holds the secret");
    // An internal source takes Orbit Web's own facts: no secret, no address.
    const internal = await create({ name: "Our own work", kind: "internal" });
    assert.deepEqual([internal.secret, internal.source.hookPath, internal.source.secretSetAt, internal.source.settings.eventTypes], [null, null, null, ["MissionCompleted", "ReviewWaiting"]]);
    const bad = await b.send("POST", BASE, { name: "Mail", kind: "smtp" });
    assert.deepEqual([bad.status, code(bad)], [400, "invalid_request"]);
  });

  test("what a source takes is kept as revisions that never change: a new one only when its settings changed", async () => {
    const { source } = await create({ name: "GitHub repository", kind: "github" });
    const first = await b.send("PATCH", `${BASE}/${source.id}`, { settings: { maxBodyBytes: 2048 } }, ifMatch(source.version));
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const changed = first.body as EventSourceView;
    assert.deepEqual([changed.revision, changed.version, changed.settings.maxBodyBytes], [2, 2, 2048]);
    const same = await b.send("PATCH", `${BASE}/${source.id}`, { name: "GitHub: orbit", settings: { maxBodyBytes: 2048 } }, ifMatch(changed.version));
    assert.equal(same.status, 200, JSON.stringify(same.body));
    assert.deepEqual([(same.body as EventSourceView).revision, (same.body as EventSourceView).version, (same.body as EventSourceView).name], [2, 3, "GitHub: orbit"]);
    const revisions = (await b.get(`${BASE}/${source.id}/revisions`)).body as EventSourceRevisionView[];
    assert.deepEqual(revisions.map((r) => [r.revision, r.settings.maxBodyBytes]), [[2, 2048], [1, 262_144]]);
    const late = await b.send("PATCH", `${BASE}/${source.id}`, { name: "Late" }, ifMatch(changed.version));
    assert.deepEqual([late.status, code(late)], [412, "stale_version"]);
    const kind = await b.send("PATCH", `${BASE}/${source.id}`, { kind: "internal" }, ifMatch(3));
    assert.deepEqual([kind.status, code(kind)], [400, "invalid_request"]);
    await assert.rejects(h.sql("UPDATE automation.event_source_revisions SET settings = '{}'::jsonb WHERE source_id = $1", [source.id]), /an automation revision never changes/);
    await assert.rejects(h.sql("DELETE FROM automation.event_source_revisions WHERE source_id = $1", [source.id]), /an automation revision never changes/);
  });

  test("a source is paused and made active again, and retired for ever: a retired source takes no change and no secret", async () => {
    const { source } = await create({ name: "Azure DevOps project", kind: "azure_devops" });
    const paused = await b.send("PATCH", `${BASE}/${source.id}`, { state: "paused" }, ifMatch(source.version));
    assert.equal((paused.body as EventSourceView).state, "paused");
    const active = await b.send("PATCH", `${BASE}/${source.id}`, { state: "active" }, ifMatch((paused.body as EventSourceView).version));
    assert.equal((active.body as EventSourceView).state, "active");
    const retired = await b.send("PATCH", `${BASE}/${source.id}`, { state: "retired" }, ifMatch((active.body as EventSourceView).version));
    assert.equal((retired.body as EventSourceView).state, "retired");
    const again = await b.send("PATCH", `${BASE}/${source.id}`, { state: "active" }, ifMatch((retired.body as EventSourceView).version));
    assert.deepEqual([again.status, code(again)], [409, "event_source_retired"]);
    const rotate = await b.send("POST", `${BASE}/${source.id}/secret`, { keepPreviousHours: 0 });
    assert.deepEqual([rotate.status, code(rotate)], [409, "event_source_retired"]);
  });

  test("a new secret is shown once; the one it replaces verifies for as long as asked, or not at all", async () => {
    const { source, secret } = await create({ name: "Rotating", kind: "generic_webhook" });
    const kept = await b.send("POST", `${BASE}/${source.id}/secret`, { keepPreviousHours: 24 });
    assert.equal(kept.status, 200, JSON.stringify(kept.body));
    const k = kept.body as EventSourceWithSecret;
    assert.match(k.secret ?? "", SECRET);
    assert.notEqual(k.secret, secret);
    const until = Date.parse(k.source.previousSecretUntil ?? "");
    assert.ok(Math.abs(until - (Date.now() + 24 * 3_600_000)) < 60_000, k.source.previousSecretUntil ?? "none");
    assert.equal(k.source.version, source.version + 1);
    const at = await h.sql("SELECT previous_secret_sealed IS NOT NULL AS kept FROM automation.event_sources WHERE id = $1", [source.id]);
    assert.equal(at[0]?.kept, true);
    // Once its time is past, the one it replaced verifies nothing, and the source says none does.
    await h.sql("UPDATE automation.event_sources SET previous_secret_until = now() - interval '1 minute' WHERE id = $1", [source.id]);
    const past = await b.get(`${BASE}/${source.id}`);
    const listed = await b.get(BASE);
    assert.deepEqual(
      [(past.body as EventSourceView).previousSecretUntil, (listed.body as EventSourceView[]).find((x) => x.id === source.id)?.previousSecretUntil],
      [null, null],
    );
    const dropped = await b.send("POST", `${BASE}/${source.id}/secret`, {});
    const d = dropped.body as EventSourceWithSecret;
    assert.deepEqual([dropped.status, d.source.previousSecretUntil], [200, null]);
    const none = await h.sql("SELECT previous_secret_sealed FROM automation.event_sources WHERE id = $1", [source.id]);
    assert.equal(none[0]?.previous_secret_sealed, null);
    const audit = await h.sql("SELECT data::text AS d FROM governance.audit_events WHERE account_id = $1 AND data->>'command' = 'event_source.secret.rotate' AND data->>'aggregateId' = $2", [accountId, source.id]);
    assert.equal(audit.length, 2);
    assert.ok(!audit.some((r) => [k.secret, d.secret].some((s) => String(r.d).includes(s as string))));
    const { source: internal } = await create({ name: "Internal", kind: "internal" });
    const refused = await b.send("POST", `${BASE}/${internal.id}/secret`, {});
    assert.deepEqual([refused.status, code(refused)], [409, "event_source_internal"]);
    const tooLong = await b.send("POST", `${BASE}/${source.id}/secret`, { keepPreviousHours: 169 });
    assert.deepEqual([tooLong.status, code(tooLong)], [400, "invalid_request"]);
  });

  test("another account sees none of them, and cannot change them", async () => {
    const mine = ((await b.get(BASE)).body as EventSourceView[])[0] as EventSourceView;
    const other = await h.as("someone-else");
    assert.deepEqual((await other.get(BASE)).body, []);
    assert.equal((await other.get(`${BASE}/${mine.id}`)).status, 404);
    assert.equal((await other.get(`${BASE}/${mine.id}/revisions`)).status, 404);
    assert.equal((await other.send("PATCH", `${BASE}/${mine.id}`, { name: "Taken" }, ifMatch(mine.version))).status, 404);
    assert.equal((await other.send("POST", `${BASE}/${mine.id}/secret`, {})).status, 404);
    assert.deepEqual(((await other.get(`/api/automation/events?sourceId=${mine.id}`)).body as { items: unknown[] }).items, []);
    assert.equal((await h.anonymous.get(BASE)).status, 401);
  });

  test("an account has at most so many sources -- a retired one is not counted", async () => {
    const live = Number((await h.sql("SELECT count(*) AS n FROM automation.event_sources WHERE account_id = $1 AND state <> 'retired'", [accountId]))[0]?.n);
    for (let i = live; i < AUTOMATION_LIMITS.sources; i += 1) {
      const id = `00000000-0000-4000-a000-${String(i).padStart(12, "0")}`;
      await h.sql("INSERT INTO automation.event_sources (id, account_id, name, kind, state, revision, created_by, created_at, updated_at) VALUES ($1, $2, $3, 'internal', 'active', 1, 'test', now(), now())", [id, accountId, `Filler ${i}`]);
      await h.sql(`INSERT INTO automation.event_source_revisions (account_id, source_id, revision, settings, created_by, created_at) VALUES ($1, $2, 1, '{"maxBodyBytes":1024,"toleranceSeconds":300,"matchesPerEvent":3,"eventTypes":["MissionCompleted"]}'::jsonb, 'test', now())`, [accountId, id]);
    }
    const over = await b.send("POST", BASE, { name: "One too many", kind: "github" });
    assert.deepEqual([over.status, code(over)], [409, "event_source_limit"]);
    await h.sql("UPDATE automation.event_sources SET state = 'retired' WHERE id = $1", ["00000000-0000-4000-a000-000000000099"]);
    await create({ name: "In its place", kind: "github" });
  });
});
