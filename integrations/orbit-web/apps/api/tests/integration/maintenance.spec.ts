// MAINTENANCE (0.8.2), on PostgreSQL: approvals past their time expire though nobody reads them; each day's maintenance
// is one job per kind however often the round runs; retention removes only what is kept for a while -- never an office event,
// a dead or retrying delivery, or a dead job -- and says what it removed; and a chain is checked from its CHECKPOINT,
// whose record must still be what it was: a record rewritten in place before it is found by the daily whole check, after
// which every check reads the chain whole until it holds again, and a chain re-sealed behind the checkpoint's back still
// does not hold, at the start, on the owner's check and in the installation's terminal.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";
import type { ChainVerification, FindingList } from "@orbit-web/contracts";
import { fingerprintOf, verifyChain } from "@orbit-web/governance-core";
import { JobQueue } from "../../src/contexts/shared/infrastructure/jobs.js";
import { Maintenance } from "../../src/contexts/shared/infrastructure/maintenance.js";
import { SYSTEM_ACCOUNT_ID } from "../../src/infra/accounts/stores.js";
import { Db } from "../../src/infra/db/db.js";
import { AuditStore, sha256 } from "../../src/infra/governance/stores.js";
import { systemContext } from "../../src/modules/auth/principal.js";
import { ApprovalService } from "../../src/modules/governance/approvals.service.js";
import { AuditService } from "../../src/modules/governance/audit.service.js";
import { resealFrom, rewriteInPlace } from "../../src/testing/audit-tamper.js";
import { startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

const CLI = fileURLToPath(new URL("../../src/cli/governance.js", import.meta.url));

interface Inserted {
  id: string;
  seq: string;
  txid: string | null;
}

describe("maintenance", () => {
  let h: Harness;
  let db: Db;
  let jobs: JobQueue;
  let maintenance: Maintenance;
  let audit: AuditService;
  let store: AuditStore;
  let accountId: string;
  let owner: Browser;

  before(async () => {
    h = await startHarness();
    db = h.app.get(Db);
    jobs = h.app.get(JobQueue);
    maintenance = h.app.get(Maintenance);
    audit = h.app.get(AuditService);
    store = h.app.get(AuditStore);
    accountId = h.accountId as string;
    owner = h.owner as Browser;
    // What the start began (today's daily jobs) has ended.
    await maintenance.tick();
    await jobs.drained(30_000);
  });

  after(async () => {
    await h?.close();
  });

  const integrityFailures = async () => h.sql("SELECT data FROM governance.audit_events WHERE chain_id = $1 AND event_type = 'audit.integrity.failed' ORDER BY seq", [`account:${accountId}`]);

  test("approvals past their time are expired by the minute's round, though nobody reads them", async () => {
    const params = { outboundId: "out-maintenance" };
    const a = await h.app.get(ApprovalService).request(systemContext("test-intake", accountId), {
      action: "email.send",
      environment: "local",
      fingerprint: fingerprintOf("email.send", "local", params, sha256),
      params,
      summary: "a send waiting on the owner",
      decisionId: null,
      workspaceId: null,
      agentId: null,
      runId: null,
      change: null,
    });
    await h.sql("UPDATE governance.approvals SET expires_at = now() - interval '1 minute' WHERE id = $1", [a.id]);
    await maintenance.tick();
    assert.equal((await h.sql("SELECT state FROM governance.approvals WHERE id = $1", [a.id]))[0]?.state, "expired");
  });

  test("each day's maintenance is one job per kind, however often the round runs, and it runs", async () => {
    await maintenance.tick(new Date("2031-05-06T08:00:00Z"));
    await maintenance.tick(new Date("2031-05-06T23:59:00Z"));
    await jobs.drained(30_000);
    const made = await h.sql("SELECT kind, state, attempts FROM workforce.jobs WHERE account_id = $1 AND dedup_key = '2031-05-06' ORDER BY kind", [SYSTEM_ACCOUNT_ID]);
    assert.deepEqual(
      made.map((j) => [j.kind, j.state, Number(j.attempts)]),
      [
        ["maintenance.audit-verify", "done", 1],
        ["maintenance.retention", "done", 1],
      ],
    );
  });

  test("retention removes only what is kept for a while -- never an office event, a dead or retrying delivery, or a dead job -- and says what it removed", async () => {
    const event = async (legacy = false): Promise<Inserted> =>
      (
        await h.sql(
          `INSERT INTO workforce.events (id, account_id, type, schema_version, aggregate_type, aggregate_id, aggregate_version, ordinal, actor, occurred_at, correlation_id, payload, txid)
           VALUES (gen_random_uuid(), $1, 'TestRetained', 1, 'test', gen_random_uuid(), 1, 0, 'test', now(), 'cor-test', '{}', CASE WHEN $2 THEN NULL ELSE pg_current_xact_id() END) RETURNING id, seq, txid::text AS txid`,
          [accountId, legacy],
        )
      )[0] as unknown as Inserted;
    const handled = async (e: Inserted, outcome: "done" | "dead" | "retrying", daysAgo: number) =>
      h.sql(
        `INSERT INTO workforce.consumer_inbox (account_id, consumer_id, event_id, processed_at, outcome, error, attempts, next_attempt_at)
         VALUES ($1, 'test.retention', $2, now() - make_interval(days => $3), $4, CASE WHEN $4 = 'done' THEN NULL ELSE 'it failed' END, 1, CASE WHEN $4 = 'retrying' THEN now() + interval '1 hour' END)`,
        [accountId, e.id, daysAgo, outcome],
      );
    // 0.8.1's events (no transaction id) below the consumer's legacy mark, and 0.8.2's below its cursor or not.
    const legacy = await event(true);
    const [oldDone, youngDone, oldDead, oldRetrying] = [await event(), await event(), await event(), await event()];
    const pastTheCursor = await event();
    await h.sql("INSERT INTO workforce.consumer_registrations (consumer_id, registered_at, legacy_seq, from_xid, cursor_xid) VALUES ('test.retention', now(), $1, '0'::xid8, $2::xid8)", [legacy.seq, pastTheCursor.txid]);
    await handled(legacy, "done", 31);
    await handled(oldDone as Inserted, "done", 31);
    await handled(youngDone as Inserted, "done", 2);
    await handled(oldDead as Inserted, "dead", 90);
    await handled(oldRetrying as Inserted, "retrying", 90);
    await handled(pastTheCursor, "done", 31);
    await h.sql(
      `INSERT INTO workforce.idempotency_keys (account_id, actor, operation, key, request_digest, status_code, response, created_at, expires_at)
       VALUES ($1, 'test', 'test.retention', 'expired', 'd', 200, '{}', now() - interval '2 days', now() - interval '1 day'), ($1, 'test', 'test.retention', 'live', 'd', 200, '{}', now(), now() + interval '1 day')`,
      [accountId],
    );
    for (const [key, state, finishedDaysAgo] of [
      ["done-old", "done", 15],
      ["cancelled-old", "cancelled", 15],
      ["done-young", "done", 1],
      ["dead-old", "dead", 90],
    ] as const) {
      await h.sql(
        `INSERT INTO workforce.jobs (id, account_id, kind, dedup_key, state, payload, run_at, attempts, max_attempts, created_at, updated_at, finished_at)
         VALUES (gen_random_uuid(), $1, 'test.retained', $2, $3, '{}', now(), 1, 8, now() - interval '100 days', now() - make_interval(days => $4), CASE WHEN $3 = 'dead' THEN NULL ELSE now() - make_interval(days => $4) END)`,
        [accountId, key, state, finishedDaysAgo],
      );
    }
    // The Enterprise API's rate windows (0.8.2): a minute's count, gone once its minute is an hour past.
    await h.sql(
      `INSERT INTO enterprise.rate_windows (account_id, key, window_start, count) VALUES
         ($1, 'failed:203.0.113.7', now() - interval '2 hours', 30), ($1, 'account', date_trunc('minute', now()), 3)`,
      [SYSTEM_ACCOUNT_ID],
    );
    // Automation's incoming events (0.8.2): what one said goes 30 days after it came -- unless it is still to be evaluated
    // -- and its row 400 days after (until then it keeps the same event from being taken twice).
    const source = String((await h.sql("INSERT INTO automation.event_sources (id, account_id, name, kind, state, revision, created_by, created_at, updated_at) VALUES (gen_random_uuid(), $1, 'Retained', 'internal', 'active', 1, 'test', now() - interval '500 days', now()) RETURNING id", [accountId]))[0]?.id);
    await h.sql(`INSERT INTO automation.event_source_revisions (account_id, source_id, revision, settings, created_by, created_at) VALUES ($1, $2, 1, '{"eventTypes":["MissionCompleted"],"matchesPerEvent":3,"maxBodyBytes":262144,"toleranceSeconds":300}', 'test', now() - interval '500 days')`, [accountId, source]);
    for (const [id, daysAgo, state, said] of [
      ["said-old", 31, "evaluated", true],
      ["said-young", 2, "evaluated", true],
      ["not-yet-evaluated", 31, "received", true],
      ["past-replay", 401, "evaluated", false],
      ["past-replay-not-yet-evaluated", 401, "received", false],
    ] as const) {
      await h.sql(
        `INSERT INTO automation.incoming_events (id, account_id, source_id, source_revision, external_event_id, event_type, received_at, payload_digest, payload_bytes, projection, state, evaluated_at)
         VALUES (gen_random_uuid(), $1, $2, 1, $3, 'MissionCompleted', now() - make_interval(days => $4), repeat('a', 64), 2, CASE WHEN $6 THEN '{"a": 1}'::jsonb END, $5, CASE WHEN $5 = 'evaluated' THEN now() END)`,
        [accountId, source, id, daysAgo, state, said],
      );
    }
    // What a provider's event says of one of its things (0.9.1) goes with that -- but for the newest word on an issue that is
    // open: how long it has been is asked of it.
    for (const [id, thing, daysAgo, open] of [
      ["opened", "github:issue:1:1", 40, true],
      ["its newest word", "github:issue:1:1", 35, true],
      ["opened and closed", "github:issue:1:2", 40, true],
      ["closed", "github:issue:1:2", 35, false],
      ["a pull request", "github:pull:1:3", 35, true],
      ["lately", "github:issue:1:4", 2, false],
    ] as const) {
      await h.sql(
        `INSERT INTO automation.incoming_events (id, account_id, source_id, source_revision, external_event_id, event_type, received_at, payload_digest, payload_bytes, projection, state, evaluated_at, news, thing, thing_at, says)
         VALUES (gen_random_uuid(), $1, $2, 1, $3, 'issues', now() - make_interval(days => $5), repeat('a', 64), 2, '{"a": 1}', 'evaluated', now(), jsonb_build_object('kind', CASE WHEN $4 LIKE '%issue%' THEN 'issue' ELSE 'pull_request' END, 'open', $6::boolean), $4, now() - make_interval(days => $5), '{opened}')`,
        [accountId, source, id, thing, daysAgo, open],
      );
    }
    // Mailbox sign-ins (0.8.2): one nobody finished goes once it ran out; one still under way is kept.
    for (const [digit, ranOut] of [["a", true], ["b", false]] as const) {
      await h.sql(
        `INSERT INTO email.sign_ins (id, account_id, session_id, provider, connection_id, send, state_digest, verifier_sealed, created_by, created_at, expires_at)
         VALUES (gen_random_uuid(), $1, gen_random_uuid(), 'google', NULL, false, repeat($2, 64), 'sealed', 'test', now() - interval '20 minutes', CASE WHEN $3 THEN now() - interval '10 minutes' ELSE now() + interval '5 minutes' END)`,
        [accountId, digit, ranOut],
      );
    }
    // And those to a Teams account (0.9.0).
    for (const [digit, ranOut] of [["c", true], ["d", false]] as const) {
      await h.sql(
        `INSERT INTO today.sign_ins (id, account_id, session_id, connection_id, state_digest, verifier_sealed, created_by, created_at, expires_at)
         VALUES (gen_random_uuid(), $1, gen_random_uuid(), NULL, repeat($2, 64), 'sealed', 'test', now() - interval '20 minutes', CASE WHEN $3 THEN now() - interval '10 minutes' ELSE now() + interval '5 minutes' END)`,
        [accountId, digit, ranOut],
      );
    }
    // How far a Teams conversation was heard (0.9.0): forgotten once nothing written since could be new, unless somebody is
    // still to look there. (The texts of messages: teams-outbound.spec.ts.)
    const [account, talk] = [randomUUID(), randomUUID()];
    await h.sql("INSERT INTO today.connections (id, account_id, provider, generation, identity_key, login, state, profile, refresh_sealed, client, scopes, connected_at, connected_by, created_at, updated_at) VALUES ($1, $2, 'microsoft_teams', 1, 'entra:t:o', 'a@example.com', 'connected', gen_random_uuid(), 'sealed', gen_random_uuid(), '{Chat.Read}', now(), 'test', now(), now())", [account, accountId]);
    await h.sql("INSERT INTO automation.event_sources (id, account_id, name, kind, state, revision, created_by, created_at, updated_at) VALUES ($1, $2, 'A chat', 'microsoft_teams', 'active', 1, 'test', now(), now())", [talk, accountId]);
    await h.sql("INSERT INTO teams.watches (account_id, source_id, connection_id, conversation_key, conversation_type, conversation_name, scope_key, began_at, whole_at, created_at) VALUES ($1, $2, $3, 'teams:channel:t:g:c', 'channel', 'General', 'teams:channel:t:g:c', now(), now(), now())", [accountId, talk, account]);
    for (const [thread, daysAgo, due] of [["quiet", 16, false], ["lately", 14, false], ["asked", 16, true]] as const) {
      await h.sql("INSERT INTO teams.heard (account_id, source_id, object_key, asks, asked_at, due_at, updated_at) VALUES ($1, $2, $3, 1, CASE WHEN $5 THEN now() END, CASE WHEN $5 THEN now() END, now() - make_interval(days => $4))", [accountId, talk, `teams:thread:t:g:c:${thread}`, daysAgo, due]);
    }
    // Orbit Today (0.9.0): a reading that ended long ago goes, and what changed of what was found; what was handled long
    // ago keeps its row and loses its text. What still waits, however old, keeps both. Of the briefings the newest stays,
    // whatever its age; of the reminders those not told yet; of the plans those that hold.
    const connection = randomUUID();
    await h.sql("INSERT INTO today.connections (id, account_id, provider, generation, identity_key, login, state, profile, connected_at, connected_by, created_at, updated_at) VALUES ($1, $2, 'github', 1, 'github:1', 'octo', 'connected', gen_random_uuid(), now(), 'test', now(), now())", [connection, accountId]);
    for (const daysAgo of [15, 13]) await h.sql("INSERT INTO today.sync_runs (id, account_id, connection_id, reason, state, requested_by, correlation_id, requested_at, finished_at) VALUES (gen_random_uuid(), $1, $2, 'manual', 'completed', 'test', 'c', now() - make_interval(days => $3), now() - make_interval(days => $3))", [accountId, connection, daysAgo]);
    await h.sql("INSERT INTO today.sync_runs (id, account_id, connection_id, reason, state, requested_by, correlation_id, requested_at) VALUES (gen_random_uuid(), $1, $2, 'manual', 'queued', 'test', 'c', now() - interval '20 days')", [accountId, connection]);
    for (const [key, status, daysAgo] of [["handled-old", "closed", 91], ["handled-lately", "closed", 89], ["waits-long", "open", 200], ["not-seen", "access_lost", 91]] as const) {
      const item = randomUUID();
      await h.sql(
        `INSERT INTO today.items (id, account_id, connection_id, provider, kind, object_key, label, title, url, place, provider_state, revision, revision_order, asked_at, status, status_at, first_seen_at, last_seen_at, verified_at)
         VALUES ($1, $2, $3, 'github', 'issue', $4, '#1', $4, 'https://github.com/o/r/issues/1', 'o/r', 'open', 'r', 1, now(), $5, now() - make_interval(days => $6), now(), now(), now())`,
        [item, accountId, connection, key, status, daysAgo],
      );
      await h.sql("INSERT INTO today.item_events (account_id, item_id, round, type, detail, observed_at) VALUES ($1, $2, 1, 'title', '{}', now() - make_interval(days => $3))", [accountId, item, daysAgo]);
    }
    const briefing = (who: string, period: string, daysAgo: number) =>
      h.sql("INSERT INTO today.briefings (id, account_id, period, due_at, timezone, first, document, read_upto, made_at) VALUES (gen_random_uuid(), $1, $2, now(), 'UTC', false, '{}', 0, now() - make_interval(days => $3))", [who, period, daysAgo]);
    for (const [period, daysAgo] of [["2026-01-01", 100], ["2026-01-02", 91], ["2026-01-03", 89]] as const) await briefing(accountId, period, daysAgo);
    await briefing(SYSTEM_ACCOUNT_ID, "2026-01-01", 200);
    for (const [subject, state, daysAgo] of [["orbit:decision:told", "told", 91], ["orbit:decision:back", "cancelled", 91], ["orbit:decision:lately", "told", 89], ["orbit:decision:to-come", "scheduled", 200]] as const) {
      await h.sql(
        "INSERT INTO today.reminders (id, account_id, subject, round, kind, mark, due_at, state, settled_at, created_at) VALUES (gen_random_uuid(), $1, $2, 0, 'snooze', 'x', now(), $3, CASE WHEN $3 = 'scheduled' THEN NULL ELSE now() - make_interval(days => $4) END, now() - make_interval(days => $4))",
        [accountId, subject, state, daysAgo],
      );
    }
    for (const [subject, position, snoozedFor, daysAgo] of [["orbit:decision:over", null, -91, 100], ["orbit:decision:pinned", 1, null, 100], ["orbit:decision:put-off", null, 5, 100], ["orbit:decision:lately", null, null, 89]] as const) {
      await h.sql(
        "INSERT INTO today.personal_states (account_id, subject, pinned, position, snoozed_until, updated_at, version) VALUES ($1, $2, $3::integer IS NOT NULL, $3, now() + make_interval(days => $4::integer), now() - make_interval(days => $5), 1)",
        [accountId, subject, position, snoozedFor, daysAgo],
      );
    }
    // What the CEO wrote of a day (F6): the plan of a briefing goes with its briefing -- with every run made for it -- and one
    // that came of CEO Chat as long after; the answer it came with stays.
    const [office, conversation, user] = [randomUUID(), randomUUID(), owner.userId as string];
    await h.sql("INSERT INTO workforce.offices (id, account_id, name, created_by, created_at, updated_at) VALUES ($1, $2, 'Retained', 'test', now(), now())", [office, accountId]);
    await h.sql("INSERT INTO executive.conversations (id, account_id, office_id, title, created_by_user, created_at, updated_at) VALUES ($1, $2, $3, 'Days', $4, now(), now())", [conversation, accountId, office, user]);
    for (const [period, briefed] of [["2026-01-02", true], ["2026-01-03", true], ["2026-02-01", false], ["2026-02-02", false]] as const) {
      const message = randomUUID();
      if (!briefed) await h.sql("INSERT INTO executive.messages (id, account_id, conversation_id, position, role, author_name, text, created_at) VALUES ($1, $2, $3, $4, 'system', 'Orbit', 'A plan.', now())", [message, accountId, conversation, Number(period.slice(-1))]);
      await h.sql(
        `INSERT INTO executive.day_plans (id, account_id, period, timezone, briefing_id, message_id, created_at, updated_at)
         VALUES (gen_random_uuid(), $1, $2, 'UTC', CASE WHEN $3 THEN (SELECT id FROM today.briefings WHERE account_id = $1 AND period = $2) END, CASE WHEN $3 THEN NULL ELSE $4::uuid END, now() - make_interval(days => $5), now())`,
        [accountId, period, briefed, message, period === "2026-02-01" ? 91 : 89],
      );
    }
    const eventsBefore = Number((await h.sql("SELECT count(*) AS n FROM workforce.events"))[0]?.n);

    assert.deepEqual(await maintenance.retention(), { inbox: 2, idempotencyKeys: 1, jobs: 2, rateWindows: 1, eventFields: 6, events: 1, signIns: 2, outboundDrafts: 0, outboundTexts: 0, teamsTexts: 0, teamsHeard: 1, grantUses: 0, todayRuns: 1, todayEvents: 3, todayItems: 2, todayBriefings: 2, todayReminders: 2, todayPlans: 1, ceoPlans: 1 });
    assert.deepEqual((await h.sql("SELECT period FROM executive.day_plans ORDER BY period")).map((r) => r.period), ["2026-01-03", "2026-02-02"]);
    assert.equal(Number((await h.sql("SELECT count(*) AS n FROM executive.messages"))[0]?.n), 2, "an answer outlives its plan");
    assert.deepEqual((await h.sql("SELECT account_id = $1 AS own, period FROM today.briefings ORDER BY own DESC, period", [accountId])).map((r) => [r.own, r.period]), [[true, "2026-01-03"], [false, "2026-01-01"]], "an account's newest is what its next one is counted from");
    assert.deepEqual((await h.sql("SELECT subject FROM today.reminders ORDER BY subject")).map((r) => r.subject), ["orbit:decision:lately", "orbit:decision:to-come"]);
    assert.deepEqual((await h.sql("SELECT subject FROM today.personal_states ORDER BY subject")).map((r) => r.subject), ["orbit:decision:lately", "orbit:decision:pinned", "orbit:decision:put-off"]);
    assert.deepEqual((await h.sql("SELECT EXTRACT(day FROM now() - requested_at)::int AS days FROM today.sync_runs WHERE account_id = $1 ORDER BY days", [accountId])).map((r) => Number(r.days)), [13, 20], "a reading that was not over is kept, however old");
    assert.deepEqual(
      (await h.sql("SELECT object_key, title FROM today.items WHERE account_id = $1 ORDER BY object_key", [accountId])).map((r) => [r.object_key, r.title]),
      [["handled-lately", "handled-lately"], ["handled-old", ""], ["not-seen", ""], ["waits-long", "waits-long"]],
    );
    assert.deepEqual((await h.sql("SELECT object_key FROM teams.heard ORDER BY object_key")).map((r) => r.object_key), ["teams:thread:t:g:c:asked", "teams:thread:t:g:c:lately"]);
    assert.deepEqual((await h.sql("SELECT state_digest FROM email.sign_ins WHERE account_id = $1", [accountId])).map((r) => String(r.state_digest)[0]), ["b"], "a sign-in still under way is kept");
    assert.deepEqual((await h.sql("SELECT state_digest FROM today.sign_ins WHERE account_id = $1", [accountId])).map((r) => String(r.state_digest)[0]), ["d"]);
    const incoming = await h.sql("SELECT external_event_id, projection IS NOT NULL AS said, projection_cleared_at IS NOT NULL AS cleared FROM automation.incoming_events WHERE source_id = $1 AND thing IS NULL ORDER BY external_event_id", [source]);
    assert.deepEqual(
      incoming.map((r) => [r.external_event_id, r.said, r.cleared]),
      [
        ["not-yet-evaluated", true, false],
        ["past-replay-not-yet-evaluated", false, false],
        ["said-old", false, true],
        ["said-young", true, false],
      ],
      "what an old event said is cleared, its row kept until its replay window passes; an event still to be evaluated is kept whole",
    );
    const told = await h.sql("SELECT external_event_id, projection IS NOT NULL AS said, news IS NOT NULL AS word, thing FROM automation.incoming_events WHERE source_id = $1 AND thing IS NOT NULL ORDER BY thing, thing_at", [source]);
    assert.deepEqual(
      told.map((r) => [r.external_event_id, r.said, r.word]),
      [["opened", false, false], ["its newest word", false, true], ["opened and closed", false, false], ["closed", false, false], ["lately", true, true], ["a pull request", false, false]],
      "the newest word on an issue that is open stays as long as it is that",
    );
    assert.deepEqual((await h.sql("SELECT key FROM enterprise.rate_windows WHERE account_id = $1", [SYSTEM_ACCOUNT_ID])).map((r) => r.key), ["account"], "the current minute's window is kept");
    const kept = (await h.sql("SELECT event_id FROM workforce.consumer_inbox WHERE consumer_id = 'test.retention'")).map((r) => String(r.event_id)).sort();
    assert.deepEqual(kept, [youngDone, oldDead, oldRetrying, pastTheCursor].map((e) => (e as Inserted).id).sort(), "young, dead, retrying and not yet past the cursor are kept");
    assert.deepEqual((await h.sql("SELECT key FROM workforce.idempotency_keys WHERE operation = 'test.retention'")).map((r) => r.key), ["live"]);
    assert.deepEqual((await h.sql("SELECT dedup_key FROM workforce.jobs WHERE kind = 'test.retained' ORDER BY dedup_key")).map((r) => r.dedup_key), ["dead-old", "done-young"]);
    assert.equal(Number((await h.sql("SELECT count(*) AS n FROM workforce.events"))[0]?.n), eventsBefore, "no event is ever removed");

    const said = await h.sql("SELECT principal_type, data FROM governance.audit_events WHERE chain_id = $1 AND event_type = 'maintenance.retention'", [`account:${SYSTEM_ACCOUNT_ID}`]);
    assert.equal(said.length, 1, "on the deployment's chain");
    assert.equal(said[0]?.principal_type, "system");
    const data = said[0]?.data as Record<string, unknown>;
    assert.deepEqual([data.inbox, data.idempotencyKeys, data.jobs, data.rateWindows, data.eventFields, data.events, data.signIns, data.grantUses, data.todayRuns, data.todayEvents, data.todayItems, data.todayBriefings, data.todayReminders, data.todayPlans, data.ceoPlans], [2, 1, 2, 1, 6, 1, 2, 0, 1, 3, 2, 2, 2, 1, 1]);
    assert.equal(typeof data.inboxBefore, "string");

    assert.deepEqual(await maintenance.retention(), { inbox: 0, idempotencyKeys: 0, jobs: 0, rateWindows: 0, eventFields: 0, events: 0, signIns: 0, outboundDrafts: 0, outboundTexts: 0, teamsTexts: 0, teamsHeard: 0, grantUses: 0, todayRuns: 0, todayEvents: 0, todayItems: 0, todayBriefings: 0, todayReminders: 0, todayPlans: 0, ceoPlans: 0 });
    assert.equal((await h.sql("SELECT count(*) AS n FROM governance.audit_events WHERE event_type = 'maintenance.retention'"))[0]?.n, 1, "a run that removes nothing says nothing");
  });

  test("a start checks a chain from its checkpoint: what the last check held is not read or hashed again", async () => {
    const whole = await audit.checkWhole(accountId);
    assert.equal(whole.ok, true);
    const cp = await store.checkpoint(accountId);
    assert.deepEqual([cp?.seq, cp?.hash, cp?.brokenAt], [whole.count, whole.head, null]);
    assert.notEqual(cp?.fullVerifiedAt, null);
    for (const n of [1, 2]) await audit.record(systemContext("a-test", accountId), { type: "audit.verified", outcome: "holds", data: { count: n, head: "recorded since" } });

    const reads: string[] = [];
    const all = store.all.bind(store);
    const since = store.since.bind(store);
    store.all = async (id) => {
      reads.push("all");
      return all(id);
    };
    store.since = async (id, seq) => {
      const rest = await since(id, seq);
      reads.push(`since ${seq}: ${rest.length}`);
      return rest;
    };
    try {
      const v = await audit.checkSince(accountId);
      assert.equal(v.ok, true);
      assert.ok(v.count >= whole.count + 2);
      assert.deepEqual(reads, [`since ${whole.count}: ${v.count - whole.count}`], "only what was recorded since is read");
      const moved = await store.checkpoint(accountId);
      assert.deepEqual([moved?.seq, moved?.hash, moved?.fullVerifiedAt], [v.count, v.head, cp?.fullVerifiedAt], "moved to the head, and no whole check is claimed");
    } finally {
      store.all = all;
      store.since = since;
    }
  });

  test("a record rewritten in place before the checkpoint is found by the daily whole check, and from then on every check reads the chain whole until it holds again", async () => {
    const original = String((await store.at(accountId, 2))?.outcome);
    await rewriteInPlace(db, accountId, 2, "rewritten");
    // What a checkpoint covers is trusted: this is what the daily whole check (and the owner's) is for.
    assert.equal((await audit.checkSince(accountId)).ok, true);

    await jobs.enqueue(SYSTEM_ACCOUNT_ID, "maintenance.audit-verify", "after-the-rewrite", { day: "after-the-rewrite" });
    await jobs.drained(30_000);
    assert.deepEqual((await integrityFailures()).map((r) => r.data), [{ brokenAt: 2, cause: "HASH_MISMATCH" }]);
    assert.equal((await store.checkpoint(accountId))?.brokenAt, 2, "the break is kept on the checkpoint");
    const atStart = await audit.checkSince(accountId);
    assert.deepEqual([atStart.ok, atStart.brokenAt, atStart.problem], [false, 2, "HASH_MISMATCH"], "a start reads the chain whole now");
    const findings = (await owner.get("/api/governance/findings")).body as FindingList;
    assert.deepEqual([findings.chain.ok, findings.chain.brokenAt], [false, 2], "and so does a page of findings");
    assert.ok(findings.findings.some((f) => f.kind === "AUDIT_INTEGRITY_FAILURE"));

    await rewriteInPlace(db, accountId, 2, original);
    assert.equal((await audit.checkSince(accountId)).ok, true);
    assert.equal((await store.checkpoint(accountId))?.brokenAt, null, "a whole check that holds clears it");
    assert.equal(((await owner.get("/api/governance/findings")).body as FindingList).chain.ok, true);
  });

  test("a chain re-sealed behind its checkpoint's back holds from its first record, and still does not hold: at a start, on the owner's check and in the terminal", async () => {
    const cp = await store.checkpoint(accountId);
    assert.equal(cp?.brokenAt, null);
    await resealFrom(db, accountId, 3, "rewritten and re-sealed");
    assert.equal(verifyChain(await store.all(accountId), sha256).ok, true, "a check from the first record alone passes it");

    const atStart = await audit.checkSince(accountId);
    assert.deepEqual([atStart.ok, atStart.brokenAt, atStart.problem], [false, cp?.seq, "CHECKPOINT_MISMATCH"]);
    const kept = await store.checkpoint(accountId);
    assert.deepEqual([kept?.seq, kept?.hash, kept?.brokenAt], [cp?.seq, cp?.hash, cp?.seq], "the checkpoint keeps what it held, and the break");
    assert.equal(((await integrityFailures()).at(-1)?.data as { cause?: string } | undefined)?.cause, "CHECKPOINT_MISMATCH");

    const asked = (await owner.send("POST", "/api/governance/audit/verify")).body as ChainVerification;
    assert.deepEqual([asked.ok, asked.brokenAt, asked.problem], [false, cp?.seq, "CHECKPOINT_MISMATCH"]);
    assert.ok(((await owner.get("/api/governance/findings")).body as FindingList).findings.some((f) => f.kind === "AUDIT_INTEGRITY_FAILURE"));

    const terminal = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", CLI, "verify-audit", `--account=${accountId}`], {
      env: { PATH: process.env.PATH, ORBIT_WEB_DATA_DIR: h.dataDir, ORBIT_WEB_DATABASE_URL: h.database.url },
      encoding: "utf8",
    });
    assert.equal(terminal.status, 2, terminal.stderr);
    assert.match(terminal.stderr, new RegExp(`does NOT hold at record ${String(cp?.seq)} \\(CHECKPOINT_MISMATCH`));
  });
});
