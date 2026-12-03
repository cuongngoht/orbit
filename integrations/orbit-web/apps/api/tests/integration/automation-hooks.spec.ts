// A SOURCE'S WEBHOOK (0.8.2), end to end through HTTP on PostgreSQL: an outside system's event, signed with the secret
// Orbit Web made for its source, is kept once per (source, the event's own id) with one evaluation queued -- a replay
// answers the same event, another body under its id is refused; a request that is not signed, signed too long ago,
// without what its kind of source sends, or to an address that takes nothing is refused and nothing of it kept; an event
// nothing may come of is still kept, ignored, saying why; a body past the ceiling is refused before it is read; its body
// is never kept, only a digest, a size and a bounded projection; a source's rate and an address's failures wait, and a
// failing neighbour never holds a signed event back.
import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { Agent, request as httpRequest } from "node:http";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import type { EventSourceView, EventSourceWithSecret, HookAnswer, IncomingEventPage, IncomingEventView } from "@orbit-web/contracts";
import { JobQueue } from "../../src/contexts/shared/infrastructure/jobs.js";
import { startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

// Each event received is evaluated in the background (no rule here takes it): done, before what it came to is read.
const evaluated = (h: Harness): Promise<void> => h.app.get(JobQueue).drained(15_000);

interface Sent {
  status: number;
  body: Record<string, unknown>;
  headers: Headers;
}

const codeOf = (r: { body: unknown }): string => String(((r.body as { error?: { code?: string } } | null)?.error?.code) ?? "");
const nowSeconds = (): number => Math.floor(Date.now() / 1000);
const hmac = (key: string, text: string): string => createHmac("sha256", key).update(text).digest("hex");
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");
const basic = (secret: string): string => `Basic ${Buffer.from(`orbit:${secret}`).toString("base64")}`;
// What a generic webhook signs: its time, then what its headers say the event is, each as sent (nothing when not sent),
// then its body.
const signedText = (t: number, said: Record<string, string>, body: string): string =>
  [t, said["orbit-event-id"] ?? "", said["orbit-event-type"] ?? "", said["orbit-causal-depth"] ?? "", said["orbit-correlation-id"] ?? "", body].join("\n");
// A keep-alive connection's request, answered: its status, its Connection header, its body (`write`: what is sent of a
// body whose length says more).
const raw = (url: string, o: { headers: Record<string, string>; write?: string }): Promise<{ status: number; connection: string | undefined; body: string }> =>
  new Promise((resolve, reject) => {
    const agent = new Agent({ keepAlive: true });
    const req = httpRequest(url, { method: "POST", agent, headers: o.headers });
    req.on("response", (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c: string) => (text += c));
      res.on("end", () => {
        resolve({ status: res.statusCode ?? 0, connection: res.headers.connection, body: text });
        req.destroy();
        agent.destroy();
      });
    });
    req.on("error", reject);
    // Answered at once, or not at all: a server that waited for the body would hold this for minutes.
    req.setTimeout(10_000, () => req.destroy(new Error("no answer within 10 s")));
    if (o.write === undefined) req.flushHeaders();
    else req.write(o.write);
  });

describe("a source's webhook", () => {
  let h: Harness;
  let b: Browser;

  const post = async (path: string, body: string, headers: Record<string, string>): Promise<Sent> => {
    const r = await fetch(`${h.url}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, unknown>, headers: r.headers };
  };
  const source = async (body: Record<string, unknown>): Promise<{ source: EventSourceView; secret: string }> => {
    const r = await b.send("POST", "/api/automation/sources", body);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const made = r.body as EventSourceWithSecret;
    return { source: made.source, secret: made.secret as string };
  };
  // A generic webhook's event, signed as Orbit Web asks (`t` and the signature can be changed to test refusals).
  const generic = (s: { source: EventSourceView; secret: string }, o: { id: string; type?: string; body?: string; t?: number; key?: string; depth?: string; headers?: Record<string, string> }): Promise<Sent> => {
    const body = o.body ?? JSON.stringify({ invoice: { id: o.id, total: 120.5, lines: [{ sku: "A" }, { sku: "B" }] } });
    const t = o.t ?? nowSeconds();
    const said: Record<string, string> = { "orbit-event-id": o.id, "orbit-event-type": o.type ?? "invoice.paid", ...(o.depth === undefined ? {} : { "orbit-causal-depth": o.depth }), ...o.headers };
    return post(s.source.hookPath as string, body, { "orbit-signature": `t=${t},v1=${hmac(o.key ?? s.secret, signedText(t, said, body))}`, ...said });
  };
  const eventsOf = (sourceId: string) => h.sql("SELECT * FROM automation.incoming_events WHERE source_id = $1 ORDER BY received_at, id", [sourceId]);
  const evaluations = async (eventIds: string[]): Promise<number> => Number((await h.sql("SELECT count(*) AS n FROM workforce.jobs WHERE kind = 'trigger.evaluate' AND dedup_key = ANY($1)", [eventIds]))[0]?.n);

  before(async () => {
    h = await startHarness({ env: { ORBIT_WEB_API_FAILURES_PER_MINUTE: "1000" } });
    b = h.owner as Browser;
    assert.equal((await b.send("POST", "/api/office/setup", { name: "Hooks office" })).status, 200);
  });
  after(async () => h?.close());

  test("a generic webhook's event signed by its source's secret is kept once with one evaluation: the same event again is that event, another body under its id is refused", async () => {
    const s = await source({ name: "Billing", kind: "generic_webhook" });
    const body = JSON.stringify({ invoice: { id: "inv-1", total: 120.5, customer: { name: "Acme" }, lines: [{ sku: "A" }, { sku: "B" }] } });
    const first = await generic(s, { id: "evt-1", body, headers: { "orbit-correlation-id": "order-77" } });
    assert.equal(first.status, 202, JSON.stringify(first.body));
    const taken = first.body as unknown as HookAnswer;
    assert.deepEqual([taken.state, taken.duplicate], ["received", false]);
    await evaluated(h);
    // Sent again -- signed again, at another time -- it is the same event, as it stands now.
    const again = await generic(s, { id: "evt-1", body, t: nowSeconds() - 5 });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.deepEqual(again.body, { eventId: taken.eventId, state: "evaluated", duplicate: true });
    const other = await generic(s, { id: "evt-1", body: JSON.stringify({ invoice: { id: "inv-2" } }) });
    assert.deepEqual([other.status, codeOf(other)], [409, "event_id_reused"]);
    const rows = await eventsOf(s.source.id);
    assert.equal(rows.length, 1);
    const row = rows[0] as Record<string, unknown>;
    assert.deepEqual(
      [row.id, row.external_event_id, row.event_type, row.state, row.payload_digest, Number(row.payload_bytes), row.correlation_id, Number(row.causal_depth), Number(row.source_revision)],
      [taken.eventId, "evt-1", "invoice.paid", "evaluated", sha256(body), Buffer.byteLength(body), "order-77", 0, 1],
    );
    assert.deepEqual(row.projection, { "invoice.id": "inv-1", "invoice.total": 120.5, "invoice.customer.name": "Acme", "invoice.lines.sku": ["A", "B"] });
    assert.equal(await evaluations([taken.eventId]), 1);
    // The body itself is kept nowhere: not in the event, not in its evaluation.
    const kept = await h.sql("SELECT payload::text AS p FROM workforce.jobs WHERE dedup_key = $1", [taken.eventId]);
    assert.deepEqual(JSON.parse(String(kept[0]?.p)), { eventId: taken.eventId });
  });

  test("what a generic webhook's headers say the event is -- its id, its type, how deep a chain it comes from, its correlation -- is signed with its body: none of it is taken under another's signature", async () => {
    const s = await source({ name: "Signed headers", kind: "generic_webhook" });
    const body = JSON.stringify({ order: { id: 1 } });
    const t = nowSeconds();
    const said = { "orbit-event-id": "evt-said", "orbit-event-type": "order.created", "orbit-causal-depth": "3", "orbit-correlation-id": "corr-1" };
    const signature = `t=${t},v1=${hmac(s.secret, signedText(t, said, body))}`;
    const { "orbit-causal-depth": _depth, ...shallower } = said;
    for (const headers of [{ ...said, "orbit-event-id": "evt-other" }, { ...said, "orbit-event-type": "order.cancelled" }, { ...said, "orbit-causal-depth": "0" }, shallower, { ...said, "orbit-correlation-id": "corr-2" }]) {
      const r = await post(s.source.hookPath as string, body, { ...headers, "orbit-signature": signature });
      assert.deepEqual([r.status, codeOf(r)], [401, "signature_invalid"], JSON.stringify(headers));
    }
    const kept = await post(s.source.hookPath as string, body, { ...said, "orbit-signature": signature });
    assert.equal(kept.status, 202, JSON.stringify(kept.body));
    assert.deepEqual((await eventsOf(s.source.id)).map((r) => [r.external_event_id, r.event_type, Number(r.causal_depth), r.correlation_id]), [["evt-said", "order.created", 3, "corr-1"]]);
  });

  test("an account that is not active takes no event at any of its sources' addresses", async () => {
    const s = await source({ name: "While suspended", kind: "generic_webhook" });
    await h.sql("UPDATE app.accounts SET status = 'suspended' WHERE id = $1", [h.accountId]);
    try {
      const r = await generic(s, { id: "evt-suspended" });
      assert.deepEqual([r.status, codeOf(r)], [404, "source_unknown"]);
    } finally {
      await h.sql("UPDATE app.accounts SET status = 'active' WHERE id = $1", [h.accountId]);
    }
    assert.equal((await eventsOf(s.source.id)).length, 0);
    assert.equal((await generic(s, { id: "evt-active-again" })).status, 202);
  });

  test("an owner's change and an event being kept wait for each other: an event kept after a pause is kept ignored, and none is kept after a retirement", async () => {
    // Whether a statement of the server's is waiting on a row the test holds -- looked for a while, never for ever.
    const waitsOnLock = async (like: string): Promise<boolean> => {
      for (let i = 0; i < 50; i += 1) {
        if (Number((await h.sql("SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE $1", [like]))[0]?.n) > 0) return true;
        await new Promise((r) => setTimeout(r, 40));
      }
      return false;
    };
    for (const [state, status, code] of [["paused", 202, ""], ["retired", 404, "source_unknown"]] as const) {
      const s = await source({ name: `Turning ${state}`, kind: "generic_webhook" });
      // The owner's change, made in a transaction of the test's own and not yet committed when the event comes.
      const owner = new pg.Client({ connectionString: h.database.url });
      await owner.connect();
      try {
        await owner.query("BEGIN");
        await owner.query("UPDATE automation.event_sources SET state = $2, version = version + 1 WHERE id = $1", [s.source.id, state]);
        const sent = generic(s, { id: `evt-while-${state}` });
        const waited = await waitsOnLock("%FROM automation.event_sources%FOR SHARE%");
        await owner.query("COMMIT");
        const r = await sent;
        assert.deepEqual([r.status, codeOf(r), waited], [status, code, true], JSON.stringify(r.body));
      } finally {
        await owner.end();
      }
      assert.deepEqual((await eventsOf(s.source.id)).map((x) => [x.state, x.ignored_reason]), state === "paused" ? [["ignored", "source_paused"]] : []);
    }
  });

  test("a request refused before its body is read closes its connection after the answer: nothing more of it is read", async () => {
    const s = await source({ name: "Refused early", kind: "azure_devops" });
    const announced = { "content-type": "application/json", "content-length": String(1_000_000) };
    const cases: [string, string, Record<string, string>, number, string][] = [
      ["no such source", `/api/v1/hooks/${randomUUID()}`, announced, 404, "source_unknown"],
      ["not the source's password", s.source.hookPath as string, { ...announced, authorization: basic("orbwh_wrong") }, 401, "signature_invalid"],
      ["not JSON", s.source.hookPath as string, { ...announced, "content-type": "text/plain", authorization: basic(s.secret) }, 415, "json_required"],
    ];
    for (const [what, path, headers, status, code] of cases) {
      const answer = await raw(`${h.url}${path}`, { headers, write: '{"id":' });
      assert.deepEqual([answer.status, codeOf({ body: JSON.parse(answer.body) }), answer.connection], [status, code, "close"], what);
    }
    assert.equal((await eventsOf(s.source.id)).length, 0);
  });

  test("a request not signed by the source's secret, signed too long ago, without what its kind sends, or to an address that takes nothing is refused -- and nothing of it is kept", async () => {
    const s = await source({ name: "Refusals", kind: "generic_webhook" });
    const wrong = await generic(s, { id: "evt-wrong", key: "orbwh_not-the-secret" });
    assert.deepEqual([wrong.status, codeOf(wrong)], [401, "signature_invalid"]);
    const t = nowSeconds();
    const said = { "orbit-event-id": "evt-tampered", "orbit-event-type": "invoice.paid" };
    const tampered = await post(s.source.hookPath as string, '{"invoice":{"total":1}}', { "orbit-signature": `t=${t},v1=${hmac(s.secret, signedText(t, said, '{"invoice":{"total":100}}'))}`, ...said });
    assert.deepEqual([tampered.status, codeOf(tampered)], [401, "signature_invalid"]);
    const stale = await generic(s, { id: "evt-stale", t: nowSeconds() - 301 });
    assert.deepEqual([stale.status, codeOf(stale)], [401, "signature_stale"]);
    const early = await generic(s, { id: "evt-early", t: nowSeconds() + 400 });
    assert.deepEqual([early.status, codeOf(early)], [401, "signature_stale"]);
    const broken: Record<string, string>[] = [{ "orbit-signature": "nonsense" }, { "orbit-event-id": "has space" }, { "orbit-event-type": "" }, { "orbit-causal-depth": "x" }];
    for (const headers of broken) {
      const r = await generic(s, { id: "evt-headers", headers });
      assert.deepEqual([r.status, codeOf(r)], [400, "hook_invalid"], JSON.stringify(headers));
    }
    const nowhere = await post(`/api/v1/hooks/${randomUUID()}`, "{}", {});
    assert.deepEqual([nowhere.status, codeOf(nowhere)], [404, "source_unknown"]);
    assert.equal((await post("/api/v1/hooks/not-a-source", "{}", {})).status, 404);
    const internal = await source({ name: "Our own", kind: "internal" });
    assert.deepEqual([(await post(`/api/v1/hooks/${internal.source.id}`, "{}", {})).status], [404]);
    const retired = await source({ name: "Retired", kind: "generic_webhook" });
    assert.equal((await b.send("PATCH", `/api/automation/sources/${retired.source.id}`, { state: "retired" }, { "if-match": '"1"' })).status, 200);
    const late = await generic(retired, { id: "evt-retired" });
    assert.deepEqual([late.status, codeOf(late)], [404, "source_unknown"]);
    assert.deepEqual([(await eventsOf(s.source.id)).length, (await eventsOf(retired.source.id)).length], [0, 0]);
    const text = await fetch(`${h.url}${s.source.hookPath as string}`, { method: "POST", headers: { "content-type": "text/plain" }, body: "hello" });
    assert.deepEqual([text.status, codeOf({ body: await text.json() })], [415, "json_required"]);
  });

  test("GitHub: X-Hub-Signature-256 over the body; X-GitHub-Delivery names the event and X-GitHub-Event its type, and a redelivery is the same event", async () => {
    const s = await source({ name: "GitHub: orbit", kind: "github" });
    const body = JSON.stringify({ action: "opened", issue: { number: 7, title: "Login fails", labels: [{ name: "bug" }] } });
    const delivery = randomUUID();
    const headers = { "x-hub-signature-256": `sha256=${hmac(s.secret, body)}`, "x-github-delivery": delivery, "x-github-event": "issues" };
    const first = await post(s.source.hookPath as string, body, headers);
    assert.equal(first.status, 202, JSON.stringify(first.body));
    await evaluated(h);
    const redelivered = await post(s.source.hookPath as string, body, headers);
    assert.deepEqual([redelivered.status, (redelivered.body as unknown as HookAnswer).duplicate], [200, true]);
    // GitHub signs its body alone: the same body under another delivery id is the same event, never a new one.
    const replayed = await post(s.source.hookPath as string, body, { ...headers, "x-github-delivery": randomUUID() });
    assert.deepEqual([replayed.status, replayed.body], [200, { eventId: (first.body as unknown as HookAnswer).eventId, state: "evaluated", duplicate: true }]);
    const unsigned = await post(s.source.hookPath as string, body, { ...headers, "x-hub-signature-256": `sha256=${hmac("orbwh_other", body)}`, "x-github-delivery": randomUUID() });
    assert.deepEqual([unsigned.status, codeOf(unsigned)], [401, "signature_invalid"]);
    const rows = await eventsOf(s.source.id);
    assert.deepEqual(rows.map((r) => [r.external_event_id, r.event_type, (r.projection as Record<string, unknown>)["issue.labels.name"]]), [[delivery, "issues", ["bug"]]]);
  });

  test("GitHub's form-encoded webhook is taken -- signed over the form as sent, its event read from the form's payload -- and only GitHub's", async () => {
    const s = await source({ name: "GitHub: form", kind: "github" });
    const payload = JSON.stringify({ action: "closed", issue: { number: 8, title: "Done & dusted" } });
    const form = `payload=${encodeURIComponent(payload)}`;
    const delivery = randomUUID();
    const formHeaders = { "content-type": "application/x-www-form-urlencoded", "x-hub-signature-256": `sha256=${hmac(s.secret, form)}`, "x-github-delivery": delivery, "x-github-event": "issues" };
    const r = await post(s.source.hookPath as string, form, formHeaders);
    assert.equal(r.status, 202, JSON.stringify(r.body));
    await evaluated(h);
    const rows = await eventsOf(s.source.id);
    assert.deepEqual(rows.map((x) => [x.external_event_id, x.state, x.payload_digest, x.projection]), [[delivery, "evaluated", sha256(form), { action: "closed", "issue.number": 8, "issue.title": "Done & dusted" }]]);
    // A form with no payload of JSON says nothing that can be read.
    const empty = "zen=nothing";
    const none = await post(s.source.hookPath as string, empty, { ...formHeaders, "x-hub-signature-256": `sha256=${hmac(s.secret, empty)}`, "x-github-delivery": randomUUID() });
    assert.deepEqual([none.status, (none.body as unknown as HookAnswer).state], [202, "ignored"]);
    // A generic webhook sends JSON alone.
    const g = await source({ name: "Not a form", kind: "generic_webhook" });
    const t = nowSeconds();
    const said = { "orbit-event-id": "evt-form", "orbit-event-type": "x" };
    const refused = await post(g.source.hookPath as string, form, { "content-type": "application/x-www-form-urlencoded", "orbit-signature": `t=${t},v1=${hmac(g.secret, signedText(t, said, form))}`, ...said });
    assert.deepEqual([refused.status, codeOf(refused)], [415, "json_required"]);
    assert.equal((await eventsOf(g.source.id)).length, 0);
  });

  test("Azure DevOps: basic authentication with the source's secret, checked before its body is read; the event names itself in its body, and a retry of it is the same event whatever its bytes", async () => {
    const s = await source({ name: "Azure DevOps", kind: "azure_devops", settings: { maxBodyBytes: 1024 } });
    const event = { id: "03c164c2-8912-4d5e-8009-3707d5f83734", eventType: "workitem.created", createdDate: "2026-12-01T10:00:00.123Z", resource: { id: 12, fields: { "System.Title": "Ignored key" }, url: "https://dev.azure.com/x" } };
    const first = await post(s.source.hookPath as string, JSON.stringify(event), { authorization: basic(s.secret) });
    assert.equal(first.status, 202, JSON.stringify(first.body));
    const retried = await post(s.source.hookPath as string, JSON.stringify(event, null, 2), { authorization: basic(s.secret) });
    assert.deepEqual([retried.status, (retried.body as unknown as HookAnswer).eventId], [200, (first.body as unknown as HookAnswer).eventId]);
    const wrong = await post(s.source.hookPath as string, JSON.stringify(event), { authorization: basic("orbwh_wrong") });
    assert.deepEqual([wrong.status, codeOf(wrong)], [401, "signature_invalid"]);
    const none = await post(s.source.hookPath as string, JSON.stringify(event), {});
    assert.deepEqual([none.status, codeOf(none)], [400, "hook_invalid"]);
    // Larger than the source takes: known by its digest, nothing of what it said read.
    const big = JSON.stringify({ ...event, id: "another", padding: "x".repeat(2000) });
    const large = await post(s.source.hookPath as string, big, { authorization: basic(s.secret) });
    assert.equal(large.status, 202, JSON.stringify(large.body));
    await evaluated(h);
    const rows = await eventsOf(s.source.id);
    assert.deepEqual(
      rows.map((r) => [r.external_event_id, r.event_type, r.state, r.ignored_reason, r.occurred_at instanceof Date ? r.occurred_at.toISOString() : r.occurred_at]),
      [
        [event.id, "workitem.created", "evaluated", null, "2026-12-01T10:00:00.123Z"],
        [`sha256:${sha256(big)}`, "unknown", "ignored", "too_large", null],
      ],
    );
    assert.deepEqual(rows[0]?.projection, { eventType: "workitem.created", createdDate: "2026-12-01T10:00:00.123Z", id: event.id, "resource.id": 12, "resource.url": "https://dev.azure.com/x" });
  });

  test("the secret a new one replaced verifies for as long as the owner said, and not after", async () => {
    const s = await source({ name: "Rotating", kind: "generic_webhook" });
    const rotated = await b.send("POST", `/api/automation/sources/${s.source.id}/secret`, { keepPreviousHours: 24 });
    assert.equal(rotated.status, 200, JSON.stringify(rotated.body));
    const fresh = (rotated.body as EventSourceWithSecret).secret as string;
    assert.equal((await generic(s, { id: "old-1" })).status, 202);
    assert.equal((await generic(s, { id: "new-1", key: fresh })).status, 202);
    await h.sql("UPDATE automation.event_sources SET previous_secret_until = now() - interval '1 minute' WHERE id = $1", [s.source.id]);
    const expired = await generic(s, { id: "old-2" });
    assert.deepEqual([expired.status, codeOf(expired)], [401, "signature_invalid"]);
    assert.equal((await generic(s, { id: "new-2", key: fresh })).status, 202);
  });

  test("an event nothing may come of is still kept, ignored, saying why -- paused, larger than its source takes, not a JSON object, too deep a chain -- and no evaluation is queued for it", async () => {
    const s = await source({ name: "Ignoring", kind: "generic_webhook", settings: { maxBodyBytes: 1024 } });
    const sent: [string, Sent][] = [];
    const send = async (id: string, o: { body?: string; depth?: string } = {}): Promise<void> => {
      const r = await generic(s, { id, ...o });
      assert.equal(r.status, 202, `${id}: ${JSON.stringify(r.body)}`);
      sent.push([id, r]);
    };
    await send("large", { body: JSON.stringify({ padding: "x".repeat(2000) }) });
    await send("not-json", { body: "this is not JSON" });
    await send("a-list", { body: "[1, 2, 3]" });
    await send("deep", { depth: "4" });
    await send("deep-enough", { depth: "3" });
    assert.equal((await b.send("PATCH", `/api/automation/sources/${s.source.id}`, { state: "paused" }, { "if-match": `"${s.source.version}"` })).status, 200);
    await send("paused");
    await evaluated(h);
    const rows = await eventsOf(s.source.id);
    const by = new Map(rows.map((r) => [String(r.external_event_id), r]));
    assert.deepEqual(
      ["large", "not-json", "a-list", "deep", "deep-enough", "paused"].map((id) => [id, by.get(id)?.state, by.get(id)?.ignored_reason]),
      [
        ["large", "ignored", "too_large"],
        ["not-json", "ignored", "unparseable"],
        ["a-list", "ignored", "unparseable"],
        ["deep", "ignored", "too_deep"],
        ["deep-enough", "evaluated", null],
        ["paused", "ignored", "source_paused"],
      ],
    );
    assert.deepEqual([by.get("large")?.projection, Number(by.get("large")?.payload_bytes), by.get("not-json")?.projection], [null, 2000 + '{"padding":""}'.length, null]);
    assert.equal(Number(by.get("deep")?.causal_depth), 4);
    for (const [id, r] of sent) assert.equal((r.body as unknown as HookAnswer).state, id === "deep-enough" ? "received" : "ignored", id);
    assert.equal(await evaluations(rows.map((r) => String(r.id))), 1, "only the event that was received is evaluated");
  });

  test("text the database could not keep as it was sent -- a NUL, half of a surrogate pair -- is taken, and left out of the event's fields", async () => {
    const s = await source({ name: "Odd text", kind: "generic_webhook" });
    const body = String.raw`{"title":"a\u0000b","name":"x\ud800","pair":"😀","ok":"yes"}`;
    const r = await generic(s, { id: "odd", body });
    assert.equal(r.status, 202, JSON.stringify(r.body));
    assert.deepEqual((await eventsOf(s.source.id))[0]?.projection, { pair: "😀", ok: "yes" });
  });

  test("a body whose length is past the ceiling is refused before it is read, and the connection closes after the answer", async () => {
    const s = await source({ name: "Too large", kind: "generic_webhook" });
    const t = nowSeconds();
    const answer = await raw(`${h.url}${s.source.hookPath as string}`, { headers: { "content-type": "application/json", "content-length": String(26_214_401), "orbit-signature": `t=${t},v1=${"a".repeat(64)}`, "orbit-event-id": "huge", "orbit-event-type": "x" } });
    assert.deepEqual([answer.status, answer.connection, codeOf({ body: JSON.parse(answer.body) })], [413, "close", "payload_too_large"]);
    assert.equal((await eventsOf(s.source.id)).length, 0);
  });

  test("the owner reads the events newest first, without their fields, a page at a time -- and one event with them; the source says when it last took one", async () => {
    const s = await source({ name: "Paging", kind: "generic_webhook" });
    const ids: string[] = [];
    for (const n of [1, 2, 3]) ids.push((((await generic(s, { id: `page-${n}` })).body as unknown) as HookAnswer).eventId);
    // Taken a minute apart (three requests may share a millisecond).
    for (const [i, id] of ids.entries()) await h.sql("UPDATE automation.incoming_events SET received_at = $2 WHERE id = $1", [id, new Date(Date.now() - (3 - i) * 60_000).toISOString()]);
    await evaluated(h);
    const page1 = (await b.get(`/api/automation/events?sourceId=${s.source.id}&limit=2`)).body as IncomingEventPage;
    assert.deepEqual(page1.items.map((e) => e.externalEventId), ["page-3", "page-2"]);
    assert.ok(page1.items.every((e) => e.projection === null && e.sourceName === "Paging" && e.state === "evaluated"));
    assert.ok(page1.nextCursor !== null);
    const page2 = (await b.get(`/api/automation/events?sourceId=${s.source.id}&limit=2&cursor=${encodeURIComponent(page1.nextCursor as string)}`)).body as IncomingEventPage;
    assert.deepEqual([page2.items.map((e) => e.externalEventId), page2.nextCursor], [["page-1"], null]);
    // A cursor is one a page gave: a time this list never says is refused, never handed to the database.
    for (const bad of [`-000001-01-01T00:00:00.000Z|${ids[0] as string}`, `Jan 1 2026|${ids[0] as string}`, `${page1.nextCursor as string}x`]) {
      const r = await b.get(`/api/automation/events?cursor=${encodeURIComponent(bad)}`);
      assert.deepEqual([r.status, codeOf(r)], [400, "invalid_request"], bad);
    }
    const one = (await b.get(`/api/automation/events/${ids[0] as string}`)).body as IncomingEventView;
    assert.deepEqual(one.projection, { "invoice.id": "page-1", "invoice.total": 120.5, "invoice.lines.sku": ["A", "B"] });
    const view = (await b.get(`/api/automation/sources/${s.source.id}`)).body as EventSourceView;
    assert.deepEqual([view.eventsLastDay, view.ignoredLastDay, view.lastEventAt !== null], [3, 0, true]);
    assert.equal((await (await h.as("an-outsider")).get(`/api/automation/events/${ids[0] as string}`)).status, 404);
  });
});

describe("a source's webhook, against its rates and an address that keeps failing", () => {
  let h: Harness;
  let b: Browser;

  before(async () => {
    h = await startHarness({ env: { ORBIT_WEB_HOOK_RATE_PER_SOURCE: "3", ORBIT_WEB_API_FAILURES_PER_MINUTE: "3" } });
    b = h.owner as Browser;
    assert.equal((await b.send("POST", "/api/office/setup", { name: "Rates office" })).status, 200);
  });
  after(async () => h?.close());

  const make = async (name: string): Promise<{ path: string; secret: string; id: string }> => {
    const r = await b.send("POST", "/api/automation/sources", { name, kind: "generic_webhook" });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const made = r.body as EventSourceWithSecret;
    return { path: made.source.hookPath as string, secret: made.secret as string, id: made.source.id };
  };
  const send = async (s: { path: string; secret: string }, id: string, key: string = s.secret): Promise<Response> => {
    const body = JSON.stringify({ id });
    const t = nowSeconds();
    const said = { "orbit-event-id": id, "orbit-event-type": "tick" };
    return fetch(`${h.url}${s.path}`, { method: "POST", headers: { "content-type": "application/json", "orbit-signature": `t=${t},v1=${hmac(key, signedText(t, said, body))}`, ...said }, body });
  };

  test("a source's events past its rate wait (429, Retry-After) and are not kept; another source's are taken", async () => {
    const s = await make("Busy");
    const statuses: number[] = [];
    let retryAfter: string | null = null;
    for (let i = 0; i < 6; i += 1) {
      const r = await send(s, `busy-${i}`);
      statuses.push(r.status);
      if (r.status === 429) retryAfter = r.headers.get("retry-after");
      await r.arrayBuffer();
    }
    // A minute's window may turn while the six are sent: then the next window counts the rest.
    assert.ok(statuses.includes(429), statuses.join(","));
    assert.ok(retryAfter !== null && Number(retryAfter) >= 1 && Number(retryAfter) <= 60, String(retryAfter));
    const kept = Number((await h.sql("SELECT count(*) AS n FROM automation.incoming_events WHERE source_id = $1", [s.id]))[0]?.n);
    assert.equal(kept, statuses.filter((x) => x === 202).length);
    assert.equal((await send(await make("Quiet"), "quiet-1")).status, 202);
  });

  test("an event sent again is answered as it stands whatever the source's rate: only a new event is counted", async () => {
    const s = await make("Replaying");
    const first = await send(s, "replay-1");
    assert.equal(first.status, 202, await first.clone().text());
    const eventId = ((await first.json()) as HookAnswer).eventId;
    for (const id of ["replay-2", "replay-3"]) await (await send(s, id)).arrayBuffer();
    await evaluated(h);
    for (let i = 0; i < 3; i += 1) {
      const again = await send(s, "replay-1");
      assert.deepEqual([again.status, await again.json()], [200, { eventId, state: "evaluated", duplicate: true }]);
    }
  });

  test("an address whose requests keep failing has its failures answered 429 -- a signed event from it is still taken -- and a minute's failures of it are recorded once", async () => {
    const s = await make("Neighbour");
    const failures: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      const r = await send(s, `bad-${i}`, "orbwh_not-the-secret");
      failures.push(r.status);
      await r.arrayBuffer();
    }
    assert.ok(failures.includes(429), failures.join(","));
    assert.deepEqual(failures.slice(0, 2), [401, 401], failures.join(","));
    const signed = await send(s, "good-1");
    assert.equal(signed.status, 202, await signed.text());
    const audited = await h.sql("SELECT count(*) AS n FROM governance.audit_events WHERE event_type = 'authz.denied' AND data->>'cause' = 'hook_signature_invalid'");
    assert.ok(Number(audited[0]?.n) >= 1 && Number(audited[0]?.n) <= 2, `recorded ${String(audited[0]?.n)} times`);
  });
});
