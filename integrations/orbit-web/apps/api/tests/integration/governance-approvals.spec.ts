// APPROVALS THAT OUTLIVE THEIR ASK (0.8.2), end to end on PostgreSQL: an action whose effect is Orbit Web's own is
// carried out INSIDE the transaction that spends its approval -- both commit, or neither; an action that may no longer
// run as it stands now (its grant revoked, the policy changed, what it would do could not be worked out) is refused
// before anything is spent, and that is never counted as a replay; a rejected or expired approval is an integration
// event what waits on it hears, and approvals nobody reads still expire.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { ApprovalView, FindingList } from "@orbit-web/contracts";
import { fingerprintOf } from "@orbit-web/governance-core";
import { systemContext } from "../../src/modules/auth/principal.js";
import { ApprovalService, type Executor } from "../../src/modules/governance/approvals.service.js";
import { Db } from "../../src/infra/db/db.js";
import { sha256, type ApprovalRecord } from "../../src/infra/governance/stores.js";
import { startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

const code = (r: { body: unknown }): string | undefined => (r.body as { error?: { code?: string } } | null)?.error?.code;

describe("an approval is spent with its effect, or not at all", () => {
  let h: Harness;
  let b: Browser;
  let accountId: string;
  let approvals: ApprovalService;
  // What the fake executors do, test by test.
  let inside: Executor["commitInConsume"] = undefined;
  let why: string | null = null;
  let unworkable = false;
  // What somebody out there answers when they are asked whether it still fits (undefined: nobody could be asked).
  let outside: string | null | undefined = null;
  const askedOutside: { id: string; inTransaction: boolean }[] = [];
  // Whether the action was worked out again inside the transaction that spends its approval.
  const workedOutInside: boolean[] = [];

  // An action of the account asked for by one of Orbit Web's own tasks, as an intake would ask it.
  const ask = async (action: "delivery.send" | "email.send", params: Record<string, string>): Promise<ApprovalRecord> =>
    approvals.request(systemContext("test-intake", accountId), {
      action,
      environment: "local",
      fingerprint: fingerprintOf(action, "local", params, sha256),
      params,
      summary: `${action} ${JSON.stringify(params)}`,
      decisionId: null,
      workspaceId: null,
      agentId: null,
      runId: null,
      change: null,
    });
  const view = async (id: string): Promise<ApprovalView> => (await b.get(`/api/governance/approvals/${id}`)).body as ApprovalView;
  const grant = async (a: ApprovalRecord) => b.send("POST", `/api/governance/approvals/${a.id}/grant`, { fingerprint: a.fingerprint });
  const effects = async (): Promise<string[]> => (await h.sql("SELECT note FROM public.test_effects ORDER BY note")).map((r) => String(r.note));
  const refusedCauses = async (id: string): Promise<string[]> => (await h.sql("SELECT data->>'cause' AS cause FROM governance.audit_events WHERE event_type = 'approval.consume.refused' AND data->>'approvalId' = $1", [id])).map((r) => String(r.cause));

  before(async () => {
    h = await startHarness();
    b = h.owner as Browser;
    accountId = h.accountId as string;
    approvals = h.app.get(ApprovalService);
    await h.sql("CREATE TABLE IF NOT EXISTS public.test_effects (note text NOT NULL)");
    await h.sql("TRUNCATE public.test_effects");
    // A trigger that fails the consumption AFTER the effect ran inside it: what a crash at that moment would leave.
    await h.sql(`CREATE OR REPLACE FUNCTION public.test_fail_outcome() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.outcome = 'crash after the effect' THEN RAISE EXCEPTION 'crash injected'; END IF; RETURN NEW; END $$`);
    await h.sql("DROP TRIGGER IF EXISTS test_fail_outcome ON governance.approvals");
    await h.sql("CREATE TRIGGER test_fail_outcome BEFORE UPDATE ON governance.approvals FOR EACH ROW EXECUTE FUNCTION public.test_fail_outcome()");
    const db = h.sql.bind(h);
    const orbitDb = h.app.get(Db);
    approvals.registerExecutor("email.send", {
      fingerprintNow: async (a) => {
        workedOutInside.push(orbitDb.inTransaction());
        if (unworkable) throw new Error("the mailbox's sign-in could not be read");
        return a.fingerprint;
      },
      revalidate: async () => {
        workedOutInside.push(orbitDb.inTransaction());
        return why;
      },
      outside: async (a) => {
        askedOutside.push({ id: a.id, inTransaction: orbitDb.inTransaction() });
        if (outside === undefined) throw new Error("connect ETIMEDOUT");
        return outside;
      },
      commitInConsume: async (a) => (inside === undefined ? { ok: true, outcome: "nothing to do" } : inside(a)),
    });
    approvals.registerExecutor("delivery.send", {
      fingerprintNow: async (a) => a.fingerprint,
      commitInConsume: async (a) => {
        await db("INSERT INTO public.test_effects (note) VALUES ($1)", [`delivered ${String(a.params.deliveryId)}`]);
        return { ok: true, outcome: "crash after the effect" };
      },
    });
  });

  after(async () => {
    await h?.sql("DROP TRIGGER IF EXISTS test_fail_outcome ON governance.approvals").catch(() => undefined);
    await h?.close();
  });

  test("an executor carries its action out in exactly one way: inside the consumption, or after it", () => {
    assert.throws(() => approvals.registerExecutor("objective.propose", { fingerprintNow: async () => "f", run: async () => ({ ok: true, outcome: "x" }), commitInConsume: async () => ({ ok: true, outcome: "x" }) }), /exactly one way/);
    assert.throws(() => approvals.registerExecutor("objective.propose", { fingerprintNow: async () => "f" }), /exactly one way/);
  });

  test("granted, an action of Orbit Web's own is carried out in the transaction that spends its approval", async () => {
    workedOutInside.length = 0;
    inside = async (a) => {
      await h.sql("INSERT INTO public.test_effects (note) VALUES ($1)", [`sent ${String(a.params.outboundId)}`]);
      return { ok: true, outcome: "mail made ready" };
    };
    const a = await ask("email.send", { outboundId: "out-1" });
    const r = await grant(a);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const v = await view(a.id);
    assert.deepEqual([v.state, v.outcome, v.result], ["consumed", "mail made ready", "ok"]);
    assert.deepEqual(await effects(), ["sent out-1"]);
    const executed = await h.sql("SELECT event_type FROM governance.audit_events WHERE data->>'approvalId' = $1 ORDER BY seq", [a.id]);
    assert.deepEqual(executed.map((e) => e.event_type), ["approval.requested", "approval.granted", "approval.consumed", "protected.executing", "protected.completed"]);
    // What it would do, and whether it may still run, are worked out in the transaction that commits the effect -- not
    // a moment before it, when a grant revoked in between would go unseen.
    assert.deepEqual(workedOutInside, [true, true]);
  });

  test("an effect that throws is rolled back to its savepoint: the approval is spent on that try, the failure is recorded, and what waits on it hears it failed", async () => {
    inside = async () => {
      await h.sql("INSERT INTO public.test_effects (note) VALUES ('half an effect')");
      throw new Error("the intent could not be made ready");
    };
    const a = await ask("email.send", { outboundId: "out-2" });
    await grant(a);
    const v = await view(a.id);
    assert.deepEqual([v.state, v.outcome, v.result], ["consumed", "the intent could not be made ready", "failed"], "how it ended is a word, never read off its outcome's text");
    assert.equal((await effects()).includes("half an effect"), false, "nothing of a failed effect is left");
    assert.equal((await h.sql("SELECT count(*)::int AS n FROM governance.audit_events WHERE event_type = 'protected.failed' AND data->>'approvalId' = $1", [a.id]))[0]?.n, 1);
    // What the effect would have settled went with its savepoint: what waits on the approval hears it ended without it.
    const settled = await h.sql("SELECT payload FROM workforce.events WHERE type = 'ApprovalSettled' AND payload->>'approvalId' = $1", [a.id]);
    assert.deepEqual(settled.map((e) => (e.payload as { state: string }).state), ["failed"]);
  });

  test("a crash after the effect, before the consumption commits, leaves neither: the approval unspent and no effect", async () => {
    const a = await ask("delivery.send", { deliveryId: "del-1" });
    const r = await grant(a);
    assert.notEqual(r.status, 200, "the consumption failed");
    assert.equal((await view(a.id)).state, "granted", "not spent: it may be carried out again");
    assert.equal((await effects()).includes("delivered del-1"), false, "the effect went with the consumption");
  });

  test("an action no longer current is refused before its approval is spent -- and is never a replay", async () => {
    inside = undefined;
    why = "the employee's mailbox grant was revoked";
    const revoked = await ask("email.send", { outboundId: "out-3" });
    const r = await grant(revoked);
    assert.equal(r.status, 409);
    assert.equal(code(r), "action_not_current");
    assert.match(JSON.stringify(r.body), /mailbox grant was revoked/);
    assert.equal((await view(revoked.id)).state, "granted");
    assert.deepEqual(await refusedCauses(revoked.id), ["ACTION_NOT_CURRENT"]);
    // What it would do could not be worked out: not current either (0.8.1 called it a mismatch -- a replay).
    why = null;
    unworkable = true;
    const unknown = await ask("email.send", { outboundId: "out-4" });
    assert.equal(code(await grant(unknown)), "action_not_current");
    assert.deepEqual(await refusedCauses(unknown.id), ["ACTION_NOT_CURRENT"]);
    unworkable = false;
    // Current again, it is carried out once; presenting it a second time IS a replay.
    assert.equal((await b.send("POST", `/api/governance/approvals/${unknown.id}/execute`, {})).status, 200);
    assert.equal(code(await b.send("POST", `/api/governance/approvals/${unknown.id}/execute`, {})), "approval_consumed");
    const findings = ((await b.get("/api/governance/findings")).body as FindingList).findings.filter((f) => f.kind === "APPROVAL_REPLAY");
    assert.deepEqual(findings.map((f) => f.summary.includes(unknown.id)), [true], "only the second presentation is a replay");
    assert.equal(findings.some((f) => f.summary.includes(revoked.id)), false);
  });

  test("what is outside is asked with no transaction held: what does not fit there spends nothing; who could not be asked is no reason", async () => {
    inside = undefined;
    askedOutside.length = 0;
    outside = "the branch moved since";
    const moved = await ask("email.send", { outboundId: "out-7" });
    const r = await grant(moved);
    assert.deepEqual([r.status, code(r)], [409, "action_not_current"]);
    assert.match(JSON.stringify(r.body), /the branch moved since/);
    assert.equal((await view(moved.id)).state, "granted", "it is not spent");
    // Orbit Web's own word is asked as well, and said first.
    why = "the grant was revoked";
    assert.match(JSON.stringify((await b.send("POST", `/api/governance/approvals/${moved.id}/execute`, {})).body), /the grant was revoked/);
    why = null;
    outside = undefined;
    assert.equal((await b.send("POST", `/api/governance/approvals/${moved.id}/execute`, {})).status, 200, "whatever carries it out asks again before it does anything");
    assert.deepEqual(askedOutside, [1, 2, 3].map(() => ({ id: moved.id, inTransaction: false })));
    // One that is spent already is not worth a question.
    outside = null;
    assert.equal(code(await b.send("POST", `/api/governance/approvals/${moved.id}/execute`, {})), "approval_consumed");
    assert.equal(askedOutside.length, 3);
  });

  test("an approval whose action will not happen any more is taken back, saying why -- one that ended stays as it ended", async () => {
    const settledOf = async (id: string): Promise<string[]> => (await h.sql("SELECT payload FROM workforce.events WHERE type = 'ApprovalSettled' AND payload->>'approvalId' = $1", [id])).map((e) => (e.payload as { state: string }).state);
    const waiting = await ask("email.send", { outboundId: "out-8" });
    assert.equal(await approvals.withdraw(accountId, waiting.id, "Its message was called off."), true);
    const v = await view(waiting.id);
    assert.deepEqual([v.state, v.outcome, await settledOf(waiting.id)], ["expired", "Its message was called off.", ["expired"]]);
    assert.notEqual((await grant(waiting)).status, 200, "nobody can let it go after that");
    assert.equal(await approvals.withdraw(accountId, waiting.id, "again"), false);
    // Granted and never carried out: what waits on it hears it failed, for its owner did approve it.
    outside = "the branch moved since";
    const granted = await ask("email.send", { outboundId: "out-9" });
    await grant(granted);
    outside = null;
    assert.equal(await approvals.withdraw(accountId, granted.id, "Something newer took its place."), true);
    assert.deepEqual([(await view(granted.id)).state, await settledOf(granted.id)], ["expired", ["failed"]]);
    const done = await ask("email.send", { outboundId: "out-10" });
    await grant(done);
    assert.equal(await approvals.withdraw(accountId, done.id, "too late"), false);
    assert.deepEqual([(await view(done.id)).state, (await view(done.id)).outcome], ["consumed", "nothing to do"]);
    assert.equal(await approvals.withdraw("00000000-0000-4000-8000-00000000abcd", waiting.id, "not theirs"), false);
  });

  test("a rejected approval is settled for what waits on it: ApprovalSettled, in the rejection's transaction", async () => {
    const a = await ask("email.send", { outboundId: "out-5" });
    assert.equal((await b.send("POST", `/api/governance/approvals/${a.id}/reject`, { fingerprint: a.fingerprint })).status, 200);
    const settled = await h.sql("SELECT payload, aggregate_type FROM workforce.events WHERE type = 'ApprovalSettled' AND payload->>'approvalId' = $1", [a.id]);
    assert.deepEqual(settled.map((e) => [e.aggregate_type, (e.payload as { state: string }).state, (e.payload as { action: string }).action]), [["approval", "rejected", "email.send"]]);
  });

  test("the owner reads approvals by state, a page at a time, with a count of each -- one waiting is never pushed out by newer ones", async () => {
    const waiting = await ask("email.send", { outboundId: "out-oldest" });
    const overdue = await ask("email.send", { outboundId: "out-overdue" });
    await h.sql("UPDATE governance.approvals SET expires_at = now() - interval '1 minute' WHERE id = $1", [overdue.id]);
    // Two hundred and five newer ones, decided: more than one read of the newest ever held (0.8.1 read the newest 200).
    await h.sql(
      `INSERT INTO governance.approvals (id, account_id, action, environment, fingerprint, params, summary, state, requested_at, requested_by, requested_by_type, expires_at, decided_by, decided_by_type, decided_at)
       SELECT 'apr-' || gen_random_uuid(), $1::uuid, 'email.send', 'local', md5('bulk' || i), jsonb_build_object('outboundId', 'bulk-' || i), 'bulk ' || i, 'rejected',
              now() + make_interval(secs => i + 0.000123), 'system:test-intake', 'service', now() + interval '1 day', 'owner:' || $1::text, 'human', now()
         FROM generate_series(1, 205) AS i`,
      [accountId],
    );
    type Page = { approvals: ApprovalView[]; nextCursor: string | null; counts: Record<string, number> };
    const read = async (query: string): Promise<Page> => {
      const r = await b.get(`/api/governance/approvals?${query}`);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return r.body as Page;
    };
    const stored = async (): Promise<Record<string, number>> => {
      const rows = await h.sql("SELECT CASE WHEN state IN ('pending', 'granted') AND expires_at <= now() THEN 'expired' ELSE state END AS s, count(*)::int AS n FROM governance.approvals WHERE account_id = $1 GROUP BY 1", [accountId]);
      const out: Record<string, number> = { pending: 0, granted: 0, consumed: 0, rejected: 0, expired: 0 };
      for (const r of rows) out[String(r.s)] = Number(r.n);
      return { ...out, all: Object.values(out).reduce((a, n) => a + n, 0) };
    };

    const pending = await read("state=pending");
    assert.ok(pending.approvals.some((a) => a.id === waiting.id), "the oldest one waiting is there, whatever came after it");
    assert.ok(pending.approvals.every((a) => a.state === "pending"));
    assert.equal(pending.approvals.some((a) => a.id === overdue.id), false, "one past its time no longer waits");
    assert.deepEqual(pending.counts, await stored());
    const expired = await read("state=expired");
    assert.deepEqual(expired.approvals.filter((a) => a.id === overdue.id).map((a) => a.state), ["expired"]);

    // Every rejected one, a page at a time, each once, newest first.
    const seen: ApprovalView[] = [];
    let cursor: string | null = null;
    do {
      const page: Page = await read(`state=rejected&limit=60${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`);
      assert.ok(page.approvals.length <= 60);
      seen.push(...page.approvals);
      cursor = page.nextCursor;
    } while (cursor !== null);
    assert.equal(seen.length, (await stored()).rejected);
    assert.equal(new Set(seen.map((a) => a.id)).size, seen.length, "no approval twice");
    assert.ok(seen.every((a) => a.state === "rejected"));
    const times = seen.map((a) => a.requestedAt);
    assert.deepEqual(times, [...times].sort().reverse(), "newest first");

    // One approval by its id, however old.
    assert.equal((await view(waiting.id)).id, waiting.id);
    for (const bad of ["state=everything", "limit=0", "limit=201", "cursor=yesterday"]) {
      const r = await b.get(`/api/governance/approvals?${bad}`);
      assert.deepEqual([r.status, code(r)], [400, "invalid_request"], bad);
    }
  });

  test("approvals nobody reads expire on the sweep, once each, and what waits on them hears it", async () => {
    const a = await ask("email.send", { outboundId: "out-6" });
    await h.sql("UPDATE governance.approvals SET expires_at = now() - interval '1 minute' WHERE id = $1", [a.id]);
    assert.ok((await approvals.expireDue()) >= 1);
    assert.equal(await approvals.expireDue(), 0, "an expired approval is not expired again");
    assert.equal((await h.sql("SELECT state FROM governance.approvals WHERE id = $1", [a.id]))[0]?.state, "expired");
    assert.equal((await h.sql("SELECT count(*)::int AS n FROM governance.audit_events WHERE event_type = 'approval.expired' AND data->>'approvalId' = $1", [a.id]))[0]?.n, 1);
    const settled = await h.sql("SELECT payload FROM workforce.events WHERE type = 'ApprovalSettled' AND payload->>'approvalId' = $1", [a.id]);
    assert.deepEqual(settled.map((e) => (e.payload as { state: string }).state), ["expired"]);
  });
});
