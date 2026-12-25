// THE OUTBOX AND ITS CONSUMERS, on PostgreSQL (A12): an event is written in the transaction of the change that raised it,
// so a rolled-back change raises nothing; a consumer applies each event ONCE, however many dispatchers deliver it (the
// inbox row is written in the transaction of the effect); a handler that fails is retried and, once it succeeds, has
// applied the event once; and an event of a type the catalog does not hold is refused before anything is kept.
//
// (0.8.2) What the dispatcher knows survives a restart: a failed handling is kept as RETRYING (attempts, reason, when),
// a consumer that gives up records the event DEAD on the account's chain for its owner to try again (recorded too),
// failing events never hold up the ones after them, a consumer a release adds takes the events from then on (never the
// journal before it), and its cursor never passes a transaction still open -- an event committed late is still delivered.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { DeadLetters, IntegrationEvent } from "@orbit-web/contracts";
import { systemActor } from "../../src/contexts/shared/application/commands.js";
import { EventDispatcher, MAX_ATTEMPTS, type Consumer } from "../../src/contexts/shared/infrastructure/consumers.js";
import { Outbox } from "../../src/contexts/shared/infrastructure/outbox.js";
import { Db } from "../../src/infra/db/db.js";
import { AuditService } from "../../src/modules/governance/audit.service.js";
import { eventually, startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

// DepartmentCreated: an event no consumer of the application handles, so the ones registered here are its only readers.
// Each test counts its own events alone.
const department = () => ({ type: "DepartmentCreated" as const, aggregateType: "department" as const, aggregateId: randomUUID(), aggregateVersion: 1, payload: { name: "Outbox test" } });

describe("the outbox and its consumers", () => {
  let h: Harness;
  let db: Db;
  let outbox: Outbox;
  let dispatcher: EventDispatcher;
  const seen: { consumer: string; event: string }[] = [];

  before(async () => {
    h = await startHarness({});
    db = h.app.get(Db);
    outbox = h.app.get(Outbox);
    dispatcher = h.app.get(EventDispatcher);
  });

  after(async () => {
    await h?.close();
  });

  const actor = () => systemActor(h.accountId as string, "outbox-test", randomUUID());
  const eventsOf = async (aggregateId: string) => h.sql("SELECT id FROM workforce.events WHERE account_id = $1 AND aggregate_id = $2", [h.accountId as string, aggregateId]);
  const append = async (e: ReturnType<typeof department>): Promise<string> => (await db.tx(() => outbox.append(actor().command, [e])))[0] as string;
  const inboxOf = async (consumer: string, eventId: string) => (await h.sql("SELECT outcome, attempts, error, next_attempt_at, processed_at FROM workforce.consumer_inbox WHERE consumer_id = $1 AND event_id = $2", [consumer, eventId]))[0] ?? null;
  // A dispatcher of its own, as another replica or a restarted Orbit Web would have: started (its consumers registered
  // -- a consumer seen for the first time takes the events from then on), stopped at the end of its test.
  const standalone = async (...consumers: Consumer[]): Promise<EventDispatcher> => {
    const d = new EventDispatcher(db, outbox, h.app.get(AuditService));
    for (const c of consumers) d.register(c);
    await d.onApplicationBootstrap();
    return d;
  };
  // Until the dispatcher's pass sees what it is asked: woken again and again.
  const pump = async <T>(d: EventDispatcher, read: () => Promise<T>, ok: (v: T) => boolean, timeoutMs = 10_000): Promise<T> =>
    eventually(
      async () => {
        d.wake();
        return read();
      },
      ok,
      timeoutMs,
    );

  test("an event raised by a change that rolls back is never written, and never delivered", async () => {
    let calls = 0;
    const e = department();
    dispatcher.register({ id: "test.rollback", types: ["DepartmentCreated"], handle: async (event) => void (event.aggregateId === e.aggregateId && (calls += 1)) });
    await assert.rejects(
      db.tx(async () => {
        await outbox.append(actor().command, [e]);
        throw new Error("the change fails after raising its event");
      }),
      /the change fails/,
    );
    assert.equal((await eventsOf(e.aggregateId)).length, 0, "nothing of it is kept");
    await dispatcher.drained();
    assert.equal(calls, 0, "no consumer did anything for it");
  });

  test("two dispatchers deliver one event: the consumer applies it once, and its inbox says so once", async () => {
    // A second dispatcher on the same database: what a second replica of Orbit Web would be.
    const handle = (consumer: string) => async (event: IntegrationEvent) => {
      seen.push({ consumer, event: event.id });
      await new Promise((r) => setTimeout(r, 50));
    };
    dispatcher.register({ id: "test.once", types: ["DepartmentCreated"], handle: handle("first") });
    const second = await standalone({ id: "test.once", types: ["DepartmentCreated"], handle: handle("second") });
    const id = await append(department());
    dispatcher.wake();
    second.wake();
    await dispatcher.drained();
    await second.drained();
    const applied = seen.filter((s) => s.event === id);
    assert.equal(applied.length, 1, `applied once: ${JSON.stringify(applied)}`);
    const inbox = await h.sql("SELECT count(*) AS n FROM workforce.consumer_inbox WHERE consumer_id = 'test.once' AND event_id = $1", [id]);
    assert.equal(Number(inbox[0]?.n), 1);
    await second.onApplicationShutdown();
  });

  test("a handler that fails is kept RETRYING -- how often, why, when next -- and the event is applied once in the end", async () => {
    let attempts = 0;
    let applied = 0;
    const e = department();
    dispatcher.register({
      id: "test.retry",
      types: ["DepartmentCreated"],
      handle: async (event) => {
        if (event.aggregateId !== e.aggregateId) return;
        attempts += 1;
        if (attempts === 1) throw new Error("the first attempt fails");
        applied += 1;
      },
    });
    const id = await append(e);
    dispatcher.wake();
    const failed = await eventually(() => inboxOf("test.retry", id), (r) => r !== null);
    assert.equal(failed?.outcome, "retrying", "what failed is kept, never lost to a restart");
    assert.equal(Number(failed?.attempts), 1);
    assert.equal(failed?.error, "the first attempt fails");
    assert.ok(Date.parse(String(failed?.next_attempt_at)) > Date.parse(String(failed?.processed_at)), "it is tried again after a pause");
    await eventually(async () => applied, (n) => n === 1, 10_000);
    await dispatcher.drained();
    assert.equal(applied, 1);
    assert.equal(attempts, 2);
    const done = await inboxOf("test.retry", id);
    assert.equal(done?.outcome, "done");
    assert.equal(Number(done?.attempts), 2);
    assert.equal(done?.next_attempt_at, null);
  });

  test("a restart keeps what failed: the next process goes on counting from where the last one stopped", async () => {
    const e = department();
    const failing: Consumer = {
      id: "test.restart",
      types: ["DepartmentCreated"],
      handle: async (event) => {
        if (event.aggregateId === e.aggregateId) throw new Error("the target is down");
      },
    };
    const first = await standalone(failing);
    const id = await append(e);
    await pump(first, () => inboxOf("test.restart", id), (r) => r !== null);
    await first.onApplicationShutdown();
    assert.equal(Number((await inboxOf("test.restart", id))?.attempts), 1);
    // Orbit Web starts again; the pause is over.
    await h.sql("UPDATE workforce.consumer_inbox SET next_attempt_at = now() WHERE consumer_id = 'test.restart' AND event_id = $1", [id]);
    const second = await standalone(failing);
    const again = await pump(second, () => inboxOf("test.restart", id), (r) => Number(r?.attempts) === 2);
    assert.equal(again?.outcome, "retrying", "attempt 2, not attempt 1 again: the count survived the restart");
    await second.onApplicationShutdown();
  });

  test("failing events never hold up the ones after them, however many there are", async () => {
    const failing = new Set<string>();
    const handled: string[] = [];
    const d = await standalone({
      id: "test.flood",
      types: ["DepartmentCreated"],
      handle: async (event) => {
        if (failing.has(event.aggregateId)) throw new Error("not yet");
        handled.push(event.aggregateId);
      },
    });
    const flood = Array.from({ length: 60 }, () => department());
    for (const f of flood) failing.add(f.aggregateId);
    await db.tx(() => outbox.append(actor().command, flood));
    const last = department();
    await append(last);
    await pump(d, async () => handled, (hs) => hs.includes(last.aggregateId), 8000);
    const retrying = await h.sql("SELECT count(*) AS n FROM workforce.consumer_inbox WHERE consumer_id = 'test.flood' AND outcome = 'retrying'");
    assert.equal(Number(retrying[0]?.n), 60, "the 60 that failed wait out their pause; the one after them did not wait for them");
    await d.onApplicationShutdown();
  });

  test("a consumer gives up after its last attempt: the event is DEAD, recorded, listed for the owner, and tried again only by the owner", async () => {
    const e = department();
    let down = true;
    let applied = 0;
    dispatcher.register({
      id: "test.deadletter",
      types: ["DepartmentCreated"],
      handle: async (event) => {
        if (event.aggregateId !== e.aggregateId) return;
        if (down) throw new Error("the target refused it");
        applied += 1;
      },
    });
    const id = await append(e);
    dispatcher.wake();
    await eventually(() => inboxOf("test.deadletter", id), (r) => r !== null);
    // Its earlier tries spent: the last one is due.
    await h.sql("UPDATE workforce.consumer_inbox SET attempts = $2, next_attempt_at = now() WHERE consumer_id = 'test.deadletter' AND event_id = $1", [id, MAX_ATTEMPTS - 1]);
    const dead = await pump(dispatcher, () => inboxOf("test.deadletter", id), (r) => r?.outcome === "dead");
    assert.equal(Number(dead?.attempts), MAX_ATTEMPTS);
    assert.equal(dead?.error, "the target refused it");

    const recorded = await h.sql("SELECT principal_type, data FROM governance.audit_events WHERE event_type = 'dispatch.dead' AND account_id = $1 AND data->>'eventId' = $2", [h.accountId as string, id]);
    assert.equal(recorded.length, 1, "on the account's own chain");
    assert.equal(recorded[0]?.principal_type, "system");
    assert.deepEqual(recorded[0]?.data, { consumerId: "test.deadletter", eventId: id, eventType: "DepartmentCreated", attempts: MAX_ATTEMPTS, cause: "the target refused it" });

    const owner = h.owner as Browser;
    const listed = (await owner.get("/api/office/dead-letters")).body as DeadLetters;
    const mine = listed.deliveries.find((d) => d.eventId === id);
    assert.equal(mine?.consumerId, "test.deadletter");
    assert.equal(mine?.eventType, "DepartmentCreated");
    assert.equal(mine?.attempts, MAX_ATTEMPTS);
    assert.equal(mine?.error, "the target refused it");
    await dispatcher.drained(2000);
    assert.equal(applied, 0, "a dead event waits for the owner: nothing tries it on its own");

    assert.equal((await owner.send("POST", "/api/office/dead-letters/requeue", { kind: "delivery", consumerId: "test.nobody", eventId: id })).status, 404);
    assert.equal((await owner.send("POST", "/api/office/dead-letters/requeue", { kind: "delivery", consumerId: "test.deadletter" })).status, 400);
    down = false;
    assert.equal((await owner.send("POST", "/api/office/dead-letters/requeue", { kind: "delivery", consumerId: "test.deadletter", eventId: id })).status, 200);
    await eventually(async () => applied, (n) => n === 1);
    await dispatcher.drained();
    assert.equal((await inboxOf("test.deadletter", id))?.outcome, "done");
    const requeued = await h.sql("SELECT principal_type FROM governance.audit_events WHERE event_type = 'dispatch.requeued' AND account_id = $1 AND data->>'eventId' = $2", [h.accountId as string, id]);
    assert.deepEqual(requeued.map((r) => r.principal_type), ["human"], "the owner's act, recorded as theirs");
    assert.equal((await owner.send("POST", "/api/office/dead-letters/requeue", { kind: "delivery", consumerId: "test.deadletter", eventId: id })).status, 404, "only what is dead is tried again");
  });

  test("a consumer a release adds takes the events from then on: never the journal before it", async () => {
    const before = department();
    const beforeId = await append(before);
    // Every transaction that could still write before this moment has ended.
    await eventually(async () => (await h.sql("SELECT pg_snapshot_xmin(pg_current_snapshot()) > (SELECT txid FROM workforce.events WHERE id = $1) AS past", [beforeId]))[0]?.past, (v) => v === true);
    const got: string[] = [];
    const d = await standalone({ id: "test.newcomer", types: ["DepartmentCreated"], handle: async (event) => void got.push(event.id) });
    const afterId = await append(department());
    await pump(d, async () => got, (g) => g.includes(afterId));
    await d.drained();
    assert.equal(got.includes(beforeId), false, "what happened before it was added is not replayed");
    assert.equal(got.length, 1, `only what came after: ${JSON.stringify(got)}`);
    await d.onApplicationShutdown();
  });

  test("the cursor moves past what is settled, never past a transaction still open: an event committed late is still delivered", async () => {
    const got: string[] = [];
    const d = await standalone({ id: "test.cursor", types: ["DepartmentCreated"], handle: async (event) => void got.push(event.aggregateId) });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const late = department();
    let lateXid = "";
    const open = db.tx(async () => {
      lateXid = String((await db.one("SELECT pg_current_xact_id()::text AS x"))?.x);
      await outbox.append(actor().command, [late]);
      await gate;
    });
    await eventually(async () => lateXid, (x) => x !== "");
    const early = department();
    await append(early);
    await pump(d, async () => got, (g) => g.includes(early.aggregateId));
    const cursor = await h.sql("SELECT cursor_xid::text AS c FROM workforce.consumer_registrations WHERE consumer_id = 'test.cursor'");
    assert.ok(BigInt(String(cursor[0]?.c)) <= BigInt(lateXid), `the cursor (${String(cursor[0]?.c)}) stays at or below the open transaction (${lateXid})`);
    release();
    await open;
    await pump(d, async () => got, (g) => g.includes(late.aggregateId));
    await d.drained();
    // Once it ended and was handled, the cursor moves past it.
    await pump(d, async () => String((await h.sql("SELECT cursor_xid::text AS c FROM workforce.consumer_registrations WHERE consumer_id = 'test.cursor'"))[0]?.c), (c) => BigInt(c) > BigInt(lateXid));
    assert.deepEqual(got.filter((g) => g === late.aggregateId || g === early.aggregateId).length, 2, "each delivered once");
    await d.onApplicationShutdown();
  });

  test("an event of a type the catalog does not hold is refused before anything is kept", async () => {
    const id = randomUUID();
    await assert.rejects(db.tx(() => outbox.append(actor().command, [{ type: "NoSuchEvent" as never, aggregateType: "department", aggregateId: id, aggregateVersion: 1, payload: {} }])));
    assert.equal((await eventsOf(id)).length, 0);
  });
});
