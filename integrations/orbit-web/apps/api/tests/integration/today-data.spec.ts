// ORBIT TODAY'S DATA AND PERMISSIONS (0.9.0, P01), through HTTP and against real PostgreSQL:
//   - the words of the contracts are the CHECKs of the columns that hold them;
//   - how the account's day runs: a suggestion before a first save, `If-Match` on every save, one winner of two first saves,
//     the next briefing worked out by the server's clock in the person's own zone;
//   - the account is the boundary: two accounts keep their own, and no row can name another account's;
//   - the policy decides each act: a read it allows leaves no record, one it refuses does, and nothing is changed;
//   - what may exist once exists once, after a restart and when no job remembers it.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import {
  ACCESS_RESOURCE_KINDS,
  CEO_DAY_LIMITS,
  CEO_PLAN_ENDINGS,
  CONVERSATION_PURPOSES,
  EVENT_SOURCE_KINDS,
  RUNTIME_KINDS,
  TEAMS_OUTBOUND_STATES,
  TODAY_CONNECTION_ENDINGS,
  TODAY_CONNECTION_STATES,
  TODAY_EVENT_TYPES,
  TODAY_ITEM_KINDS,
  TODAY_ITEM_STATUSES,
  TODAY_LINK_PURPOSES,
  TODAY_PROVIDERS,
  TODAY_REASONS,
  TODAY_REMINDER_KINDS,
  TODAY_REMINDER_STATES,
  TODAY_ROUND_BASES,
  TODAY_ROUND_ENDINGS,
  TODAY_SOURCE_KINDS,
  TODAY_SOURCE_READINGS,
  TODAY_SOURCE_STATES,
  TODAY_STREAMS,
  TODAY_SYNC_REASONS,
  TODAY_SYNC_STATES,
  TODAY_TALK_TYPES,
  type PolicyOverview,
  type RevisionView,
  type TodayPreferences,
  type TodayPreferencesView,
} from "@orbit-web/contracts";
import type { Constitution } from "@orbit-web/governance-core";
import { CLOCK } from "../../src/core/clock.js";
import { startHarness, type Browser, type Harness, type Reply } from "../../src/testing/harness.js";

const ifMatch = (v: number) => ({ "if-match": `"${v}"` });

// Thursday 2038-01-07, 09:00 in Ha Noi: after that day's 08:00.
const clock = { at: Date.parse("2038-01-07T02:00:00Z"), now: () => new Date(clock.at) };

const DAY: TodayPreferences = {
  timezone: "Asia/Ho_Chi_Minh",
  workDays: [1, 2, 3, 4, 5],
  daysOff: ["2038-02-08"],
  discoveryOn: true,
  syncMinutes: 30,
  briefingOn: true,
  briefingAt: "08:00",
  remindersOn: true,
  quietHours: { from: "19:00", until: "07:30" },
  reviewWaitHours: 4,
  staleDays: 5,
  dueSoonHours: 24,
};

function ok(r: Reply): TodayPreferencesView {
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body as TodayPreferencesView;
}
const code = (r: Reply): string => (r.body as { error: { code: string } }).error.code;

describe("Orbit Today: its data, its permissions, and how a person's day runs", () => {
  let h: Harness;
  let b: Browser;
  let other: Browser;

  const read = (who: Browser) => who.get("/api/today/preferences");
  const save = (who: Browser, version: number | null, body: unknown = DAY) => who.send("PUT", "/api/today/preferences", body, version === null ? {} : ifMatch(version));
  const audited = async (who: Browser, where: string): Promise<number> => Number((await h.sql(`SELECT count(*) AS n FROM governance.audit_events WHERE account_id = $1 AND ${where}`, [who.accountId]))[0]?.n);

  before(async () => {
    h = await startHarness({ overrides: [[CLOCK, clock]] });
    b = h.owner as Browser;
    other = await h.as("other-today");
  });
  after(async () => {
    await h.close();
  });

  async function publish(rule: { id: string; action: string; effect: "allow" | "deny" } | null): Promise<void> {
    const current = (await b.get("/api/governance/policy")).body as PolicyOverview;
    const effective = current.effective as RevisionView;
    const document = effective.document as Constitution;
    const rules = [...document.rules.filter((r) => r.id !== "test-rule"), ...(rule === null ? [] : [rule])];
    const draft = (await b.send("POST", "/api/governance/revisions", { document: { ...document, rules } })).body as RevisionView;
    assert.equal((await b.send("POST", `/api/governance/revisions/${draft.id}/validate`, {})).status, 200);
    const seen = (await b.get(`/api/governance/revisions/${draft.id}`)).body as RevisionView;
    const published = await b.send("POST", `/api/governance/revisions/${draft.id}/publish`, { digest: seen.digest, base: effective.id, acknowledgedRisk: seen.impact?.risk ?? "high" });
    assert.equal(published.status, 200, JSON.stringify(published.body));
  }

  test("the words of the contracts are the CHECKs of the columns that hold them", async () => {
    const held: [string, string, readonly string[]][] = [
      ["today.connections", "provider", TODAY_PROVIDERS],
      ["today.connections", "state", TODAY_CONNECTION_STATES],
      ["today.connections", "ended_reason", TODAY_CONNECTION_ENDINGS],
      ["today.sources", "kind", TODAY_SOURCE_KINDS],
      ["today.sources", "state", TODAY_SOURCE_STATES],
      ["today.source_streams", "stream", TODAY_STREAMS],
      ["today.sync_runs", "reason", TODAY_SYNC_REASONS],
      ["today.sync_runs", "state", TODAY_SYNC_STATES],
      ["today.sync_run_sources", "state", TODAY_SOURCE_READINGS],
      ["today.items", "provider", TODAY_PROVIDERS],
      ["today.items", "kind", TODAY_ITEM_KINDS],
      ["today.items", "status", TODAY_ITEM_STATUSES],
      ["today.item_matches", "reason", TODAY_REASONS],
      ["today.rounds", "reason", TODAY_REASONS],
      ["today.rounds", "started_basis", TODAY_ROUND_BASES],
      ["today.rounds", "ended_reason", TODAY_ROUND_ENDINGS],
      ["today.item_events", "type", TODAY_EVENT_TYPES],
      ["today.reminders", "kind", TODAY_REMINDER_KINDS],
      ["today.reminders", "state", TODAY_REMINDER_STATES],
      ["today.links", "purpose", TODAY_LINK_PURPOSES],
      ["workforce.conversation_runs", "purpose", CONVERSATION_PURPOSES],
      ["executive.day_settings", "providers", TODAY_PROVIDERS],
      ["executive.day_settings", "receiver_runtime", RUNTIME_KINDS],
      ["executive.day_plans", "settled", CEO_PLAN_ENDINGS],
      ["workforce.access_rules", "resource_kind", ACCESS_RESOURCE_KINDS],
      ["automation.event_sources", "kind", EVENT_SOURCE_KINDS],
      ["teams.watches", "conversation_type", TODAY_TALK_TYPES],
      ["teams.outbound", "conversation_type", TODAY_TALK_TYPES.filter((t) => t !== "channel")],
      ["teams.outbound", "state", TEAMS_OUTBOUND_STATES],
    ];
    const checksOf = async (table: string, column: string): Promise<string[]> =>
      (
        await h.sql(
          `SELECT pg_get_constraintdef(c.oid) AS def FROM pg_constraint c
            WHERE c.contype = 'c' AND c.conrelid = $1::regclass
              AND c.conkey = ARRAY[(SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attname = $2)]`,
          [table, column],
        )
      ).map((r) => String(r.def));
    for (const [table, column, words] of held) {
      const listed = (await checksOf(table, column)).filter((d) => /ANY|<@/.test(d)).flatMap((d) => [...d.matchAll(/'([^']+)'/g)].map((m) => m[1] as string));
      assert.deepEqual([...listed].sort(), [...words].sort(), `${table}.${column}`);
    }
    const [most] = await checksOf("executive.day_settings", "runs_a_day");
    assert.deepEqual([...(most ?? "").matchAll(/\d+/g)].map((m) => Number(m[0])), [1, CEO_DAY_LIMITS.runsMax], "executive.day_settings.runs_a_day");
  });

  test("before a first save: a suggestion in the account's own zone, nothing scheduled, version 0", async () => {
    await h.sql("UPDATE app.accounts SET timezone = 'Asia/Ho_Chi_Minh' WHERE id = $1", [b.accountId]);
    const v = ok(await read(b));
    assert.deepEqual([v.saved, v.version, v.nextBriefing, v.updatedAt], [false, 0, null, null]);
    assert.deepEqual([v.timezone, v.briefingAt, v.syncMinutes, v.workDays, v.discoveryOn], ["Asia/Ho_Chi_Minh", "08:00", 30, [1, 2, 3, 4, 5], true]);
    assert.equal((await h.sql("SELECT 1 FROM today.preferences")).length, 0, "reading makes no row");
  });

  test("a save names the version it was made against; a body is refused with every field that is wrong; the first one schedules the next working day's briefing", async () => {
    const without = await save(b, null);
    assert.deepEqual([without.status, code(without)], [428, "if_match_required"]);
    const wrong = await save(b, 0, { ...DAY, timezone: "Hanoi", briefingAt: "8h", accountId: other.accountId });
    assert.deepEqual([wrong.status, code(wrong)], [400, "invalid_request"]);
    assert.match(JSON.stringify(wrong.body), /accountId is not a field of this request/);
    assert.match(JSON.stringify(wrong.body), /timezone must be an IANA time zone/);
    assert.match(JSON.stringify(wrong.body), /briefingAt must be HH:MM/);
    const early = await save(b, 3);
    assert.deepEqual([early.status, code(early)], [412, "stale_version"], "a version nobody could have read");
    assert.equal((await h.sql("SELECT 1 FROM today.preferences")).length, 0);

    const saved = ok(await save(b, 0));
    assert.deepEqual([saved.saved, saved.version, saved.daysOff, saved.quietHours], [true, 1, ["2038-02-08"], { from: "19:00", until: "07:30" }]);
    assert.deepEqual(saved.nextBriefing, { at: "2038-01-08T01:00:00.000Z", period: "2038-01-08" }, "today's hour is behind: Friday's");
    assert.deepEqual(ok(await read(b)), saved);
    assert.equal(await audited(b, "event_type = 'office.command' AND data->>'command' = 'today.preferences.save'"), 1);
  });

  test("a save made against an older version changes nothing", async () => {
    const lost = await save(b, 0, { ...DAY, briefingAt: "06:00" });
    assert.deepEqual([lost.status, code(lost)], [412, "stale_version"]);
    const v = ok(await read(b));
    assert.deepEqual([v.version, v.briefingAt], [1, "08:00"]);
    assert.equal(await audited(b, "event_type = 'office.refused' AND data->>'command' = 'today.preferences.save'"), 2, "each refusal is on the account's chain");
  });

  test("two accounts keep their own, and of two first saves at once one wins and the other is told", async () => {
    assert.equal(ok(await read(other)).saved, false, "another account's save is not this one's");
    const both = await Promise.all([save(other, 0, { ...DAY, briefingAt: "07:00" }), save(other, 0, { ...DAY, briefingAt: "09:00" })]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 412]);
    const rows = await h.sql("SELECT account_id, briefing_at, version FROM today.preferences ORDER BY briefing_at");
    assert.equal(rows.length, 2);
    assert.equal(ok(await read(b)).briefingAt, "08:00");
  });

  test("what is still to come moves with the hour, the zone and the days; a briefing already made is not made again", async () => {
    // Thursday's briefing was made (at 08:00, before this person's first save here: planted as it is kept).
    await h.sql("INSERT INTO today.briefings (id, account_id, period, due_at, timezone, first, document, read_upto, made_at) VALUES ($1, $2, '2038-01-07', '2038-01-07T01:00:00Z', 'Asia/Ho_Chi_Minh', true, '{}', 0, now())", [randomUUID(), b.accountId]);
    let v = ok(await save(b, 1, { ...DAY, briefingAt: "14:00" }));
    assert.deepEqual(v.nextBriefing, { at: "2038-01-08T07:00:00.000Z", period: "2038-01-08" }, "14:00 today is ahead, and today's was made");
    v = ok(await save(b, 2, { ...DAY, timezone: "America/New_York" }));
    assert.deepEqual(v.nextBriefing, { at: "2038-01-08T13:00:00.000Z", period: "2038-01-08" });
    v = ok(await save(b, 3, { ...DAY, briefingOn: false }));
    assert.equal(v.nextBriefing, null);
    v = ok(await save(b, 4, { ...DAY, workDays: [1], daysOff: ["2038-01-11"] }));
    assert.deepEqual(v.nextBriefing, { at: "2038-01-18T01:00:00.000Z", period: "2038-01-18" }, "Monday the 11th is off");
    v = ok(await save(b, 5));
    assert.equal(v.version, 6);
  });

  test("the policy decides: a read it allows leaves no record; one it refuses is recorded, and so is a refused change, which changes nothing", async () => {
    const before = await audited(b, "true");
    for (let i = 0; i < 3; i += 1) ok(await read(b));
    assert.equal(await audited(b, "true"), before, "three reads, no record");

    await publish({ id: "test-rule", action: "today.plan.change", effect: "deny" });
    const refused = await save(b, 6, { ...DAY, briefingAt: "05:00" });
    assert.deepEqual([refused.status, code(refused)], [403, "policy_denied"]);
    assert.equal(ok(await read(b)).briefingAt, "08:00");
    assert.equal(await audited(b, "event_type = 'policy.decision' AND outcome = 'deny' AND data->>'action' = 'today.plan.change'"), 1);

    await publish({ id: "test-rule", action: "today.read", effect: "deny" });
    const closed = await read(b);
    assert.deepEqual([closed.status, code(closed)], [403, "policy_denied"]);
    assert.equal(await audited(b, "event_type = 'policy.decision' AND outcome = 'deny' AND data->>'action' = 'today.read'"), 1);
    assert.equal(ok(await read(other)).saved, true, "another account's policy is its own");
    await publish(null);
    ok(await read(b));
  });

  test("nobody signed out reads or changes it", async () => {
    assert.equal((await read(h.anonymous)).status, 401);
    assert.equal((await save(h.anonymous, 0)).status, 401);
  });

  test("no row names another account's: a source of its connection, an item, a round, a plan, a reminder, a link", async () => {
    const [mine, theirs] = [String(b.accountId), String(other.accountId)];
    const connection = randomUUID();
    const plant = (account: string, id: string, provider: string, generation = 1) =>
      h.sql(
        `INSERT INTO today.connections (id, account_id, provider, generation, identity_key, login, state, profile, connected_at, connected_by, created_at, updated_at)
         VALUES ($1, $2, $3, $4, 'github.com:101', 'ana', 'connected', gen_random_uuid(), now(), 'owner', now(), now())`,
        [id, account, provider, generation],
      );
    await plant(mine, connection, "github");
    await assert.rejects(plant(mine, randomUUID(), "github", 2), /connections_one_live/, "one live identity per provider");
    await plant(theirs, randomUUID(), "github");

    const source = randomUUID();
    const watch = (account: string, id: string) => h.sql("INSERT INTO today.sources (id, account_id, connection_id, kind, scope_key, organization, name, state, created_at, created_by, updated_at) VALUES ($1, $2, $3, 'github_repository', 'github:repo:7', 'acme', 'web', 'active', now(), 'owner', now())", [id, account, connection]);
    await watch(mine, source);
    await assert.rejects(watch(mine, randomUUID()), /sources_one_scope/, "a scope is watched once");
    await assert.rejects(watch(theirs, randomUUID()), /foreign key/, "another account's connection");

    const item = randomUUID();
    const find = (account: string, id: string, key = "github:pull:7:12") =>
      h.sql(
        `INSERT INTO today.items (id, account_id, connection_id, provider, kind, object_key, label, title, url, place, provider_state, revision, revision_order, asked_at, status, status_at, first_seen_at, last_seen_at, verified_at)
         VALUES ($1, $2, $3, 'github', 'pull_request', $4, '#12', 'Fix', 'https://github.com/acme/web/pull/12', 'acme/web', 'open', '1', 1, now(), 'open', now(), now(), now(), now())`,
        [id, account, connection, key],
      );
    await find(mine, item);
    await assert.rejects(find(mine, randomUUID()), /duplicate key/, "an object is kept once");
    await assert.rejects(find(theirs, randomUUID()), /foreign key/);
    await find(mine, randomUUID(), "github:pull:8:12");

    const round = (account: string, number: number) => h.sql("INSERT INTO today.rounds (account_id, item_id, number, reason, started_at, started_basis) VALUES ($1, $2, $3, 'review_requested', now(), 'provider')", [account, item, number]);
    await round(mine, 1);
    await assert.rejects(round(mine, 2), /rounds_one_open/, "one open round");
    await assert.rejects(round(theirs, 1), /foreign key/);
    await assert.rejects(h.sql("INSERT INTO today.personal_states (account_id, subject, item_id, updated_at) VALUES ($1, $2, $3, now())", [theirs, `item:${item}`, item]), /foreign key/);
    await assert.rejects(h.sql("INSERT INTO today.reminders (id, account_id, subject, item_id, round, kind, mark, due_at, state, created_at) VALUES ($1, $2, $3, $4, 1, 'snooze', 'x', now(), 'scheduled', now())", [randomUUID(), theirs, `item:${item}`, item]), /foreign key/);
    await assert.rejects(h.sql("INSERT INTO today.links (id, account_id, item_id, round, purpose, mission_id, item_revision, state, created_at, created_by) VALUES ($1, $2, $3, 1, 'delegation', $4, '1', 'active', now(), 'owner')", [randomUUID(), mine, item, randomUUID()]), /foreign key/, "a mission that is not the account's");
    for (const [table, id] of [["today.connections", connection], ["today.sources", source], ["today.items", item]] as const) {
      await assert.rejects(h.sql(`UPDATE ${table} SET account_id = $1 WHERE id = $2`, [theirs, id]), /account/, `${table}: a row never changes accounts`);
    }
  });

  test("after a restart: what was saved is there, a version that is behind is still refused, and what may exist once still does, with no job to remember it", async () => {
    const [dataDir, database, fake] = [h.dataDir, h.database, h.fake];
    await h.close(true);
    h = await startHarness({ dataDir, database, fake, overrides: [[CLOCK, clock]] });
    await h.sql("DELETE FROM workforce.jobs");
    b = h.owner as Browser;
    const v = ok(await read(b));
    assert.equal(v.version, 6);
    const lost = await save(b, 5);
    assert.deepEqual([lost.status, code(lost)], [412, "stale_version"]);
    const again = h.sql("INSERT INTO today.briefings (id, account_id, period, due_at, timezone, first, document, read_upto, made_at) VALUES ($1, $2, '2038-01-07', now(), 'UTC', false, '{}', 0, now())", [randomUUID(), b.accountId]);
    await assert.rejects(again, /duplicate key/, "one briefing per account and day");
    assert.deepEqual(ok(await save(b, 6, { ...DAY, briefingAt: "23:00" })).nextBriefing, { at: "2038-01-08T16:00:00.000Z", period: "2038-01-08" });
  });
});
