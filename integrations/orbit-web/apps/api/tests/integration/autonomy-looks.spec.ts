// WHAT THE SWEEP READS AND KEEPS (0.9.1, ADR 0069), asked of PostgreSQL alone: who may be told what of the office, how far a
// source was read, when a responsibility is looked at next -- and that nothing anybody waits for passes unseen, however two
// of them meet.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, test } from "node:test";
import type { AssignmentState, OrbitReach } from "@orbit-web/contracts";
import { IncomingEventRepository } from "../../src/contexts/automation/infrastructure/events.repository.js";
import { readTo } from "../../src/contexts/autonomy/application/work-sources.js";
import type { Only } from "../../src/contexts/autonomy/domain/orbit-findings.js";
import type { Reason } from "../../src/contexts/autonomy/domain/reasons.js";
import type { Responsibility } from "../../src/contexts/autonomy/domain/responsibility.js";
import { OrbitFactsReader, within } from "../../src/contexts/autonomy/infrastructure/orbit-facts.reader.js";
import { SourceReadsRepository } from "../../src/contexts/autonomy/infrastructure/source-reads.repository.js";
import { pgCode } from "../../src/infra/db/db.js";
import { act, AN, at, AutonomyRows, document, finding, NOW, write } from "../../src/testing/autonomy-rows.js";

const LATER = at(1_000_000);
const iso = (v: unknown): unknown => (v instanceof Date ? v.toISOString() : v);
const refuses = (work: Promise<unknown>, code: string): Promise<void> => assert.rejects(work, (err) => pgCode(err) === code);

describe("what the sweep reads and keeps", () => {
  const rows = new AutonomyRows();
  let reads: SourceReadsRepository;
  let facts: OrbitFactsReader;
  before(async () => {
    await rows.open();
    reads = new SourceReadsRepository(rows.db);
    facts = new OrbitFactsReader(rows.db);
  });
  after(() => rows.shut());

  const column = async (r: { id: string }, what: string): Promise<unknown> => iso((await rows.db.one(`SELECT ${what} AS v FROM autonomy.responsibilities WHERE id = $1`, [r.id]))?.v);
  const due = async (id: string): Promise<unknown[]> => {
    const o = await rows.db.one("SELECT state, due_at, reason_code FROM autonomy.occurrences WHERE id = $1", [id]);
    return [o?.state, iso(o?.due_at), o?.reason_code];
  };

  describe("whoever waits, and whoever wakes them", () => {
    let orbitId: string;
    let david: string;
    let r: Responsibility;
    let yes: string;
    beforeEach(async () => {
      orbitId = await rows.account();
      david = await rows.employee(orbitId);
      await rows.profiles.save(orbitId, write(david, { enabled: true }), act("enabled"));
      r = await rows.responsibility(orbitId, david, { state: "enabled", nextLookAt: LATER });
      yes = await rows.yes(orbitId, r);
    });
    const ready = async (n: number): Promise<string> => {
      const o = await rows.occurrences.take(orbitId, (await rows.found(orbitId, r, finding(n))).id, "EVALUATING", randomUUID(), at(0), at(1));
      assert.ok(o !== null);
      return (await rows.occurrences.step(orbitId, o, "READY", "sweep", { decision: "CREATE_NEW_WORK", authorizationId: yes }, at(0))).id;
    };
    const BUSY: Reason = { code: "busy", words: "It is at work on something it began already." };

    test("what changes while somebody decides that it waits wakes it, and is never missed between the two", async () => {
      const id = await ready(1);
      let decided = (): void => undefined;
      const deciding = new Promise<void>((resolve) => (decided = resolve));
      let holds = (): void => undefined;
      const held = new Promise<void>((resolve) => (holds = resolve));
      // Whose turn it is asks with the profile held: its employee is at work, so it waits a quarter of an hour.
      const turn = rows.db.tx(async () => {
        await rows.profiles.get(orbitId, david, true);
        holds();
        await deciding;
        assert.equal(await rows.occurrences.wait(orbitId, { employeeId: david }, at(0), at(15), BUSY), 1);
      });
      await held;
      // ... and in that moment its employee hands in.
      let woken = false;
      const wakes = rows.occurrences.wake(orbitId, { employeeId: david }, ["READY"], at(0)).then((n) => {
        woken = true;
        return n;
      });
      await new Promise((resolve) => setTimeout(resolve, 150));
      assert.equal(woken, false, "whoever wakes waits for whoever decides");
      decided();
      await turn;
      assert.equal(await wakes, 1);
      assert.deepEqual(await due(id), ["READY", at(0), "busy"]);
    });

    test("what moves wakes whoever's own work it is about, and nobody else", async () => {
      const mission = await rows.mission(orbitId);
      await rows.began(orbitId, r, yes, finding(1), 0, mission);
      const mine = await ready(2);
      const eve = await rows.employee(orbitId, "Eve");
      await rows.profiles.save(orbitId, write(eve, { enabled: true }), act("enabled"));
      const hers = await rows.responsibility(orbitId, eve, { state: "enabled", nextLookAt: LATER });
      const o = await rows.occurrences.take(orbitId, (await rows.found(orbitId, hers, finding(3))).id, "EVALUATING", randomUUID(), at(0), at(1));
      const other = (await rows.occurrences.step(orbitId, o as NonNullable<typeof o>, "READY", "sweep", { decision: "CREATE_NEW_WORK", authorizationId: await rows.yes(orbitId, hers) }, at(0))).id;
      for (const employeeId of [david, eve]) await rows.occurrences.wait(orbitId, { employeeId }, at(0), at(15), BUSY);
      const event = async (missionId: string | null): Promise<string> => {
        const id = randomUUID();
        await rows.db.query("INSERT INTO workforce.events (id, account_id, type, schema_version, aggregate_type, aggregate_id, aggregate_version, ordinal, actor, occurred_at, correlation_id, mission_id, payload) VALUES ($1, $2, 'HandoffSubmitted', 1, 'assignment', $3, 1, 0, 'owner:x', $4, 'c', $5, '{}')", [id, orbitId, randomUUID(), NOW, missionId]);
        return id;
      };
      for (const e of [await event(null), await event(await rows.mission(orbitId))]) await rows.occurrences.wakeAfter(orbitId, e, at(1));
      assert.deepEqual([(await due(mine))[1], (await due(other))[1]], [at(15), at(15)], "work somebody gave is nobody's turn");
      await rows.occurrences.wakeAfter(orbitId, await event(mission), at(1));
      assert.deepEqual([(await due(mine))[1], (await due(other))[1]], [at(1), at(15)]);
    });

    test("one of an employee's is in hand at a time, and one that nobody comes back from is not", async () => {
      const id = await ready(1);
      assert.equal(await rows.occurrences.inTurn(orbitId, david, at(0)), false);
      const o = await rows.occurrences.take(orbitId, id, "DISPATCHING", randomUUID(), at(0), at(5));
      assert.deepEqual([await rows.occurrences.inTurn(orbitId, david, at(4)), await rows.occurrences.inTurn(orbitId, david, at(6))], [true, false]);
      const back = await rows.occurrences.step(orbitId, o as NonNullable<typeof o>, "READY", "sweep", { decision: "CREATE_NEW_WORK", reason: BUSY, dueAt: at(15) }, at(0), { by: { kind: "system", id: null }, again: true });
      assert.deepEqual([back.state, back.takenBy, back.reason?.code, (await rows.occurrences.decisions(orbitId, id)).map((d) => d.to)], ["READY", null, "busy", ["DISCOVERED", "READY"]], "nothing was decided: it waits for its turn");
    });

    test("what was only observed is found again once its employee may begin work -- if it may still be so", async () => {
      const seen = async (n: number, what: string): Promise<string> => {
        const o = await rows.occurrences.take(orbitId, (await rows.found(orbitId, r, finding(n, { what }))).id, "EVALUATING", randomUUID(), at(0), at(1));
        return (await rows.occurrences.step(orbitId, o as NonNullable<typeof o>, "NO_ACTION", "sweep", { decision: "NO_ACTION", reason: { code: "observed", words: "It is written down." } }, at(0))).id;
      };
      const [stands, happened] = [await seen(1, "condition"), await seen(2, "github.issue_assigned")];
      await rows.occurrences.observedNoMore(orbitId, david, at(1), { kind: "person", id: AN });
      const states = Object.fromEntries((await rows.db.query("SELECT id, state FROM autonomy.occurrences WHERE employee_id = $1", [david])).map((x) => [String(x.id), x.state]));
      assert.deepEqual([states[stands], states[happened]], ["SUPERSEDED", "NO_ACTION"]);
      assert.deepEqual((await rows.occurrences.decisions(orbitId, stands)).map((d) => [d.to, d.reason?.code ?? null, d.by.id]), [["DISCOVERED", null, null], ["NO_ACTION", "observed", null], ["SUPERSEDED", "changed", AN]]);
      assert.ok((await rows.occurrences.found(orbitId, { responsibilityId: r.id, employeeId: david, revision: 1 }, finding(1, { what: "condition" }), at(2))) !== null, "found anew");
      assert.equal(await rows.occurrences.found(orbitId, { responsibilityId: r.id, employeeId: david, revision: 1 }, finding(2), at(2)), null);
    });

    test("only what failed in that way is woken by what would mend it, and begins to count anew", async () => {
      const blocked = async (n: number, failure: "RESOURCE" | "AUTHORIZATION"): Promise<string> => {
        const o = await rows.occurrences.take(orbitId, (await rows.found(orbitId, r, finding(n))).id, "EVALUATING", randomUUID(), at(0), at(1));
        return (await rows.occurrences.step(orbitId, o as NonNullable<typeof o>, "BLOCKED", "sweep", { failure, reason: { code: "not_ready", words: "Its desk is not ready." }, dueAt: at(60) }, at(0))).id;
      };
      const [desk, denied] = [await blocked(1, "RESOURCE"), await blocked(2, "AUTHORIZATION")];
      assert.equal(await rows.occurrences.wake(orbitId, { failures: ["RESOURCE"] }, ["BLOCKED"], at(5), true), 1);
      assert.deepEqual([(await due(desk))[1], (await due(denied))[1]], [at(5), at(60)]);
      assert.deepEqual((await rows.db.query("SELECT id, failures FROM autonomy.occurrences WHERE id = ANY($1)", [[desk, denied]])).map((x) => [x.id === desk, x.failures]).sort(), [[false, 1], [true, 0]]);
    });
  });

  describe("when a responsibility is looked at next", () => {
    let orbitId: string;
    let david: string;
    beforeEach(async () => {
      orbitId = await rows.account();
      david = await rows.employee(orbitId);
      await rows.profiles.save(orbitId, write(david, { enabled: true }), act("enabled"));
    });
    const hears = document({ trigger: { kind: "event", events: ["orbit.result_submitted"] }, sources: [{ kind: "orbit", reach: "own" }], workTypes: ["result"], resources: { repositories: [], mcpServers: [], databases: [], mailboxes: [], teamsAccounts: [], recipients: [] } });
    const on = (over: Partial<Responsibility> = {}, d = hears): Promise<Responsibility> => rows.responsibility(orbitId, david, { state: "enabled", ...over }, d);

    test("something happens: whoever listens is looked at, once for all of it -- but for who is off, paused or over", async () => {
      const r = await on();
      const other = await on({}, document());
      const paused = await on({ state: "paused", pause: { since: NOW, until: null, reason: "" } });
      const back = await on({ state: "paused", pause: { since: NOW, until: at(60), reason: "" } });
      const gone = await on({}, { ...hears, expiry: { at: at(1), afterStarts: null } });
      assert.equal(await rows.responsibilities.stir(orbitId, ["orbit.result_submitted"], at(2)), 2);
      assert.deepEqual(await Promise.all([r, other, paused, back, gone].map((x) => column(x, "next_look_at"))), [at(2), null, null, at(2), null]);
      assert.equal(await rows.responsibilities.stir(orbitId, ["orbit.result_submitted"], at(3)), 2);
      assert.equal(await column(r, "next_look_at"), at(2), "the sooner of the two");
      const profile = await rows.profiles.get(orbitId, david);
      await rows.profiles.save(orbitId, write(david, { enabled: false, version: profile?.version ?? 0 }), act("disabled"));
      assert.equal(await rows.responsibilities.stir(orbitId, ["orbit.result_submitted"], at(4)), 0);
    });

    test("nobody is looked at before they may be, whatever comes; and what came during a look is looked at after it", async () => {
      const r = await on({ nextLookAt: at(0) });
      const look = await rows.responsibilities.look(orbitId, r.id, randomUUID(), at(0), at(2));
      assert.ok(look !== null);
      await rows.responsibilities.stir(orbitId, ["orbit.result_submitted"], at(1));
      assert.equal(await rows.responsibilities.looked(orbitId, look, { next: null, notBefore: null, stirred: at(1), since: null }, at(0)), true);
      assert.equal(await column(r, "next_look_at"), at(1), "it came too late for that look");
      // Its employee rests until the morning.
      const again = await rows.responsibilities.look(orbitId, r.id, randomUUID(), at(1), at(3));
      assert.ok(again !== null);
      assert.equal(await rows.responsibilities.looked(orbitId, again, { next: at(600), notBefore: at(600), stirred: at(600), since: null }, at(1)), true);
      await rows.responsibilities.stir(orbitId, ["orbit.result_submitted"], at(5));
      assert.equal(await column(r, "next_look_at"), at(600));
      // ... and is set to work at night after all.
      await rows.responsibilities.lookAgain(orbitId, david, at(6), at(6));
      assert.deepEqual([await column(r, "next_look_at"), await column(r, "not_before"), await column(r, "since")], [at(6), null, at(6)]);
      await refuses(rows.db.query("UPDATE autonomy.responsibilities SET not_before = $2 WHERE id = $1", [r.id, at(7)]), "23514");
    });

    test("whoever was looking writes nothing once somebody changed what it is looked at by", async () => {
      const r = await on({ nextLookAt: at(0) });
      const look = await rows.responsibilities.look(orbitId, r.id, randomUUID(), at(0), at(2));
      await rows.responsibilities.lookAgain(orbitId, david, null);
      assert.equal(await rows.responsibilities.looked(orbitId, look as NonNullable<typeof look>, { next: at(10), notBefore: null, stirred: at(1), since: null }, at(0)), false);
      assert.equal(await column(r, "next_look_at"), null);
    });
  });

  describe("how far a source was read", () => {
    let orbitId: string;
    let david: string;
    let r: Responsibility;
    beforeEach(async () => {
      orbitId = await rows.account();
      david = await rows.employee(orbitId);
      r = await rows.responsibility(orbitId, david);
    });
    const now = (minutes: number): { clock: string; computer: string } => ({ clock: at(minutes), computer: at(minutes) });
    const kept = async (): Promise<(string | number | boolean | null)[][]> => ((await reads.of(orbitId, [r.id])).get(r.id) ?? []).map((x) => [x.source, x.readFrom, x.readUntil, x.cut, x.failing === null ? null : x.failing.times]);

    test("each keeps its own place; one that fails keeps it, and says since when and how often", async () => {
      await reads.watch(orbitId, r.id, ["orbit", "today"], now(0), false);
      await reads.read(orbitId, r.id, "orbit", { until: at(10), cut: true, trueSince: at(9), missing: "m".repeat(400) }, at(10));
      for (const n of [1, 2]) await reads.failed(orbitId, r.id, "today", "x".repeat(400), at(10 + n), at(n));
      assert.deepEqual(await kept(), [["orbit", at(0), at(10), true, null], ["today", at(0), at(0), false, 2]]);
      const [orbit, today] = (await reads.of(orbitId, [r.id])).get(r.id) ?? [];
      assert.deepEqual([today?.failing?.since, today?.failing?.retryAt, today?.failing?.words.length, today?.missing], [at(1), at(12), 300, null]);
      assert.deepEqual([orbit?.failing, orbit?.missing?.length], [null, 300], "one that was read in part says what of it was not");
      await reads.read(orbitId, r.id, "today", { until: at(5), cut: false, trueSince: null, missing: null }, at(13));
      assert.deepEqual((await kept())[1], ["today", at(0), at(5), false, null], "it can be read again, and goes on where it was");
      // Nothing before it was watched is ever read.
      await reads.read(orbitId, r.id, "today", { until: at(-60), cut: false, trueSince: null, missing: null }, at(14));
      assert.equal((await kept())[1]?.[2], at(0));
    });

    test("what it watches changed: those that stay keep their place, and after it was off everything begins anew", async () => {
      await reads.watch(orbitId, r.id, ["orbit", "today"], now(0), false);
      await reads.read(orbitId, r.id, "orbit", { until: at(10), cut: false, trueSince: at(9), missing: "One repository." }, at(10));
      await reads.watch(orbitId, r.id, ["orbit", "event_source:1"], now(20), false);
      assert.deepEqual(await kept(), [["event_source:1", at(20), at(20), false, null], ["orbit", at(0), at(10), false, null]]);
      assert.equal((await reads.of(orbitId, [r.id])).get(r.id)?.[1]?.missing, "One repository.");
      await reads.watch(orbitId, r.id, ["orbit"], now(30), true);
      assert.deepEqual([await kept(), (await reads.of(orbitId, [r.id])).get(r.id)?.[0]?.missing], [[["orbit", at(30), at(30), false, null]], null]);
      await reads.failed(orbitId, r.id, "orbit", "Away.", at(50), at(40));
      await reads.beginAnew(orbitId, david, now(60));
      assert.deepEqual(await kept(), [["orbit", at(60), at(60), false, null]]);
    });

    test("each source's place is in the time that source writes by: Orbit Today's the clock everybody's day goes by, the others' the computer's", async () => {
      const sources = ["event_source:1", "orbit", "today"];
      const from = async (): Promise<unknown[]> => (await kept()).map((x) => x[1]);
      await reads.watch(orbitId, r.id, sources, { clock: at(500), computer: at(5) }, false);
      assert.deepEqual(await from(), [at(5), at(5), at(500)]);
      await reads.beginAnew(orbitId, david, { clock: at(900), computer: at(9) });
      assert.deepEqual([await from(), (await kept()).map((x) => x[2])], [[at(9), at(9), at(900)], [at(9), at(9), at(900)]]);
    });

    test("a page ends with its last moment, whole: whoever reads on reads on after it, and nothing falls between two pages", async () => {
      const source = randomUUID();
      await rows.db.tx(async () => {
        await rows.db.query("INSERT INTO automation.event_sources (id, account_id, name, kind, state, revision, created_by, created_at, updated_at) VALUES ($1, $2, 'Inside', 'internal', 'active', 1, $3, $4, $4)", [source, orbitId, AN, NOW]);
        await rows.db.query("INSERT INTO automation.event_source_revisions (account_id, source_id, revision, settings, created_by, created_at) VALUES ($1, $2, 1, '{}', $3, $4)", [orbitId, source, AN, NOW]);
      });
      // Two hundred and fifty of them, seventy in each millisecond, and one more nobody takes.
      await rows.db.query(
        `INSERT INTO automation.incoming_events (id, account_id, source_id, source_revision, external_event_id, event_type, received_at, payload_digest, payload_bytes, state, ignored_reason)
         SELECT gen_random_uuid(), $1, $2, 1, 'e-' || n, 'x', $3::timestamptz + ((n - 1) / 70) * interval '1 millisecond', repeat('0', 64), 2, CASE WHEN n = 251 THEN 'ignored' ELSE 'received' END, CASE WHEN n = 251 THEN 'too_large' END FROM generate_series(1, 251) n`,
        [orbitId, source, NOW],
      );
      await rows.db.query(
        `INSERT INTO workforce.events (id, account_id, type, schema_version, aggregate_type, aggregate_id, aggregate_version, ordinal, actor, occurred_at, correlation_id, payload)
         SELECT gen_random_uuid(), $1, CASE WHEN n = 251 THEN 'RunStarted' ELSE 'HandoffSubmitted' END, 1, 'assignment', gen_random_uuid(), 1, 0, 'owner:x', $2::timestamptz + ((n - 1) / 70) * interval '1 millisecond', 'c', '{}' FROM generate_series(1, 251) n`,
        [orbitId, NOW],
      );
      const events = new IncomingEventRepository(rows.db);
      const sources = {
        source: async (from: string): Promise<{ id: string; at: string }[]> => (await events.heard(orbitId, source, from, at(1), 100)).map((e) => ({ id: e.id, at: e.receivedAt })),
        journal: async (from: string): Promise<{ id: string; at: string }[]> => (await facts.journal(orbitId, ["HandoffSubmitted"], from, at(1), 100)).map((h) => ({ id: h.seq, at: h.at })),
      };
      for (const [name, read] of Object.entries(sources)) {
        const pages: number[] = [];
        const ids = new Set<string>();
        for (let b = { from: NOW, until: at(1), since: NOW }, cut = true; cut; ) {
          const page = await read(b.from);
          const to = readTo(page.map((x) => x.at), 100, b);
          pages.push(page.length);
          for (const x of page) ids.add(x.id);
          [b, cut] = [{ ...b, from: to.until }, to.cut];
        }
        assert.deepEqual([pages, ids.size], [[140, 110, 0], 250], name);
      }
    });
  });

  // ---- who may be told what ------------------------------------------------------------------------------------------------

  describe("whoever is told something of the office is told what is theirs", () => {
    let orbitId: string;
    const who: Record<string, string> = {};
    const department: Record<string, string> = {};
    const missions: Record<string, string> = {};
    const name = (id: string): string => Object.entries(missions).find(([, m]) => m === id)?.[0] ?? id;

    // A company of a CEO, two departments with a manager each, and somebody in both -- each at work on something.
    before(async () => {
      orbitId = await rows.account();
      const of = async (d: string | null, n: string, role: "ceo" | "manager" | null): Promise<void> => {
        who[n] = await rows.employee(orbitId, n);
        if (d !== null) await rows.db.query("UPDATE workforce.employees SET department_id = $2 WHERE id = $1", [who[n], department[d]]);
        if (role !== null) await rows.db.query("INSERT INTO workforce.appointments (id, account_id, role, department_id, employee_id, state, slot_revision, appointed_by, appointed_at, updated_at) VALUES (gen_random_uuid(), $1, $2, $3, $4, 'active', 1, 'owner:x', $5, $5)", [orbitId, role, role === "ceo" ? null : department[d as string], who[n], NOW]);
      };
      for (const d of ["Operations", "Engineering"]) {
        department[d] = randomUUID();
        await rows.db.query("INSERT INTO workforce.departments (id, account_id, name, created_at, updated_at) VALUES ($1, $2, $3, $4, $4)", [department[d], orbitId, d, NOW]);
      }
      await rows.db.tx(async () => {
        await of(null, "Chi", "ceo");
        await of("Operations", "Lan", "manager");
        await of("Operations", "Binh", null);
        await of("Engineering", "Mai", "manager");
        await of("Engineering", "Tam", null);
      });
      for (const n of Object.keys(who)) {
        const m = (missions[n] = await rows.mission(orbitId));
        const root = await rows.assignment(orbitId, m, who[n] as string, "AWAITING_ACCEPTANCE");
        await rows.db.query("UPDATE workforce.missions SET title = $2, deadline = $3, priority = 5 WHERE id = $1", [m, n, at(600)]);
        await rows.db.query("INSERT INTO workforce.handoffs (id, account_id, assignment_id, revision, digest, summary, status, claims, missing, submission_key, submitted_by, submitted_at) VALUES (gen_random_uuid(), $1, $2, 1, 'd', 's', 'submitted', '[]', '[]', $3, 'agent:x', $4)", [orbitId, root, `k-${n}`, at(-120)]);
        await rows.db.query("INSERT INTO workforce.clarifications (id, account_id, mission_id, asker_assignment_id, asker_fence, question, addressee, kind, state, asked_at) VALUES (gen_random_uuid(), $1, $2, $3, 1, $4, 'owner', 'information', 'open', $5)", [orbitId, m, root, `What does ${n} ask?`, NOW]);
        await rows.db.query("INSERT INTO objectives.objectives (id, account_id, title, scope, department_id, owner_employee_id, state, cadence, created_by, created_at, updated_at) VALUES (gen_random_uuid(), $1, $2, 'company', NULL, $3, 'active', 'manual', 'owner:x', $4, $4)", [orbitId, n, who[n], NOW]);
        await rows.db.query("INSERT INTO governance.approvals (id, account_id, action, environment, fingerprint, params, summary, state, requested_at, requested_by, requested_by_type, expires_at) VALUES ($1, $2, 'autonomy.execute', 'office', $1, $3, $4, 'pending', $5, 'system:x', 'system', '2999-01-01T00:00:00Z')", [`apr-${randomUUID()}`, orbitId, JSON.stringify({ employee: who[n] }), n, NOW]);
      }
      // What is nobody's in particular: an objective of a department, one of the company, an approval nobody here asked for.
      await rows.db.query("INSERT INTO objectives.objectives (id, account_id, title, scope, department_id, owner_employee_id, state, cadence, created_by, created_at, updated_at) VALUES (gen_random_uuid(), $1, 'Operations together', 'department', $2, NULL, 'active', 'manual', 'owner:x', $3, $3), (gen_random_uuid(), $1, 'Everybody', 'company', NULL, NULL, 'active', 'manual', 'owner:x', $3, $3)", [orbitId, department.Operations, NOW]);
      await rows.db.query("INSERT INTO governance.approvals (id, account_id, action, environment, fingerprint, params, summary, state, requested_at, requested_by, requested_by_type, expires_at) VALUES ($1, $2, 'email.send', 'office', $1, '{}', 'Nobody in particular', 'pending', $3, 'owner:x', 'human', '2999-01-01T00:00:00Z')", [`apr-${randomUUID()}`, orbitId, NOW]);
      // ... and another company's, which is none of theirs.
      const elsewhere = await rows.account();
      const eve = await rows.employee(elsewhere, "Eve");
      const m = await rows.mission(elsewhere);
      await rows.assignment(elsewhere, m, eve, "AWAITING_ACCEPTANCE");
    });

    const ROLES: Record<string, { role: "ceo" | "manager" | null; department: string | null }> = { Chi: { role: "ceo", department: null }, Lan: { role: "manager", department: "Operations" }, Binh: { role: null, department: "Operations" } };
    const of = (n: string, reach: OrbitReach): ReturnType<typeof within> => within({ id: who[n] as string, role: ROLES[n]?.role ?? null, departmentId: department[ROLES[n]?.department ?? ""] ?? null }, reach);
    const WHOSE: [string, OrbitReach, string[], string[]][] = [
      ["Binh", "own", ["Binh"], []],
      ["Lan", "own", ["Lan"], []],
      ["Lan", "team", ["Binh"], []],
      ["Lan", "department", ["Binh", "Lan"], ["Operations together"]],
      // (A CEO's team: whoever manages for it.)
      ["Chi", "team", ["Lan", "Mai"], []],
      ["Chi", "company", ["Binh", "Chi", "Lan", "Mai", "Tam"], ["Everybody", "Operations together"]],
    ];
    const ANY: Only = { waiting: true, handedInBy: null, movedBy: null, dueAfter: null, dueBy: null };

    for (const [n, reach, whose, more] of WHOSE) {
      test(`${n}, ${reach}: ${whose.join(", ")}`, async () => {
        const w = of(n, reach);
        const titles = (list: readonly { title: string }[]): string[] => list.map((x) => x.title).sort();
        assert.deepEqual(titles(await facts.goingOn(orbitId, w, null, 50)), whose);
        assert.deepEqual(titles(await facts.mayBeSo(orbitId, w, ANY, 50)), whose);
        assert.deepEqual(titles(await facts.work(orbitId, w, { missions: Object.values(missions) })), whose);
        assert.deepEqual((await facts.questions(orbitId, w, null, 50)).map((q) => q.mission).sort(), whose);
        assert.deepEqual(titles(await facts.objectives(orbitId, w, null, 50)), [...whose, ...more].sort());
        assert.deepEqual((await facts.approvals(orbitId, w, null, 50)).map((a) => a.summary).sort(), reach === "company" ? [...whose, "Nobody in particular"].sort() : whose);
        assert.deepEqual(await Promise.all((["open_missions", "results_waiting", "questions_waiting", "blocked_work", "overdue_missions", "problems_open"] as const).map((m) => facts.count(orbitId, w, m, NOW))), [whose.length, whose.length, whose.length, 0, 0, 0]);
      });
    }

    test("what it asks for is what it is given: by when it was handed in, moved, is due -- and by its id", async () => {
      const w = of("Chi", "company");
      const found = async (only: Partial<Only>): Promise<number> => (await facts.mayBeSo(orbitId, w, { ...ANY, ...only }, 50)).length;
      assert.deepEqual([await found({ waiting: false }), await found({ handedInBy: at(-121) }), await found({ handedInBy: at(-120) }), await found({ movedBy: at(-1) }), await found({ movedBy: NOW }), await found({ dueAfter: at(600) }), await found({ dueAfter: at(599), dueBy: at(600) })], [0, 0, 5, 0, 5, 0, 5]);
      assert.equal((await facts.mayBeSo(orbitId, w, ANY, 2)).length, 2);
      const [q] = await facts.questions(orbitId, w, null, 1);
      await rows.db.query("UPDATE workforce.clarifications SET state = 'answered', answer = 'Yes', answered_at = $2 WHERE id = $1", [q?.id, NOW]);
      assert.deepEqual([(await facts.questions(orbitId, w, null, 50)).length, (await facts.questions(orbitId, w, [q?.id as string], 50)).map((x) => x.open), await facts.questions(orbitId, of("Binh", "own"), [q?.id as string], 50).then((x) => x.length)], [4, [false], q?.mission === "Binh" ? 1 : 0]);
      const [a] = await facts.approvals(orbitId, w, null, 1);
      await rows.db.query("UPDATE governance.approvals SET state = 'granted' WHERE id = $1", [a?.id]);
      assert.deepEqual([(await facts.approvals(orbitId, w, null, 50)).length, (await facts.approvals(orbitId, w, [a?.id as string], 50)).map((x) => x.state)], [5, ["granted"]]);
    });

    test("what is blocked is its own, a question is a question, and what is late is late", async () => {
      const w = of("Lan", "team");
      const states = async (state: AssignmentState, waiting: string | null): Promise<void> => {
        await rows.db.query("UPDATE workforce.assignments SET state = $2, waiting_on = $3 WHERE mission_id = $1", [missions.Binh, state, waiting]);
      };
      const counts = (now: string): Promise<number[]> => Promise.all((["results_waiting", "blocked_work", "overdue_missions"] as const).map((m) => facts.count(orbitId, w, m, now)));
      await states("BLOCKED", "owner");
      assert.deepEqual([await counts(NOW), await counts(at(600))], [[0, 1, 0], [0, 1, 1]]);
      await states("BLOCKED", "information");
      assert.deepEqual(await counts(NOW), [0, 0, 0]);
      assert.deepEqual((await facts.goingOn(orbitId, w, null, 50)).map((x) => [name(x.missionId), x.state, x.waitingOn, x.department]), [["Binh", "BLOCKED", "information", "Operations"]]);
      // What ended is there for whoever asks since when.
      await rows.db.query("UPDATE workforce.missions SET state = 'cancelled', updated_at = $2 WHERE id = $1", [missions.Binh, at(30)]);
      assert.deepEqual([(await facts.goingOn(orbitId, w, null, 50)).length, (await facts.goingOn(orbitId, w, at(29), 50)).length, (await facts.goingOn(orbitId, w, at(30), 50)).length], [0, 1, 0]);
    });

    test("what a Factory was asked to build is the company's, and is read as it was accepted", async () => {
      const [id, v] = [randomUUID(), randomUUID()];
      await rows.db.tx(async () => {
        await rows.db.query("INSERT INTO factory.requirements (id, account_id, state, current_revision_no, created_by, created_at, updated_at) VALUES ($1, $2, 'accepted', 2, 'owner:x', $3, $3)", [id, orbitId, NOW]);
        await rows.db.query("INSERT INTO factory.requirement_revisions (id, account_id, requirement_id, revision_no, digest, state, source_kind, objective, acceptance_criteria, deliverables, accepted_by, accepted_at, created_by, created_at) VALUES ($1, $2, $3, 2, repeat('a', 64), 'accepted', 'direct', 'Quotes end', '[]', '[]', 'owner:x', $4, 'owner:x', $4)", [v, orbitId, id, NOW]);
        await rows.db.query("UPDATE factory.requirements SET current_revision_id = $2 WHERE id = $1", [id, v]);
      });
      assert.deepEqual(await facts.requirements(orbitId, of("Chi", "company"), { ids: [id] }, 5), [{ id, revision: 2, objective: "Quotes end", acceptedAt: NOW }]);
      assert.deepEqual([(await facts.requirements(orbitId, of("Chi", "company"), { since: at(-1) }, 5)).length, (await facts.requirements(orbitId, of("Chi", "company"), { since: NOW }, 5)).length, (await facts.requirements(orbitId, of("Lan", "department"), { ids: [id] }, 5)).length], [1, 0, 0]);
    });
  });
});
