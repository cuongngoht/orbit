// AN EMPLOYEE'S AUTONOMY IN THE DATABASE (0.9.1, ADR 0069), on PostgreSQL itself: what it refuses whatever path a write
// takes -- a profile that says something unknown, a second row for one finding, a second yes, another account's employee, a
// change of what was said -- and what two at once, and one that never came back, are held to.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { usualAutonomySettings, type AutonomySettings } from "@orbit-web/contracts";
import { digestOf } from "../../src/contexts/autonomy/application/digest.js";
import { standingOf } from "../../src/contexts/autonomy/domain/profile.js";
import type { Responsibility } from "../../src/contexts/autonomy/domain/responsibility.js";
import type { ClaimsRepository } from "../../src/contexts/autonomy/infrastructure/claims.repository.js";
import type { OccurrencesRepository } from "../../src/contexts/autonomy/infrastructure/occurrences.repository.js";
import type { AutonomyProfilesRepository } from "../../src/contexts/autonomy/infrastructure/profiles.repository.js";
import type { Look, Looked, ResponsibilitiesRepository } from "../../src/contexts/autonomy/infrastructure/responsibilities.repository.js";
import { DomainError } from "../../src/contexts/shared/domain.js";
import { CompanyDeletionRepository } from "../../src/contexts/workforce/infrastructure/company-deletion.repository.js";
import { COMPANY_TABLES } from "../../src/contexts/workforce/domain/company-tables.js";
import { pgCode, type Db } from "../../src/infra/db/db.js";
import { act, AN, at, AutonomyRows, document, finding, NOW, write } from "../../src/testing/autonomy-rows.js";

const stale = (err: unknown): boolean => err instanceof DomainError && err.kind === "stale";
const refusedBy = (constraint: string) => (err: unknown): boolean => (err as { constraint?: string }).constraint === constraint;

describe("an employee's autonomy, as the database keeps it", () => {
  const rows = new AutonomyRows();
  const { account, employee, mission, assignment, responsibility, yes, found, began } = rows;
  let db: Db;
  let profiles: AutonomyProfilesRepository;
  let responsibilities: ResponsibilitiesRepository;
  let occurrences: OccurrencesRepository;
  let claims: ClaimsRepository;

  before(async () => {
    await rows.open();
    ({ db, profiles, responsibilities, occurrences, claims } = rows);
  });
  after(() => rows.shut());

  // ---- profiles ----------------------------------------------------------------------------------------------------

  test("nobody has a profile until somebody makes one, and none is OFF", async () => {
    const a = await account();
    const david = await employee(a);
    assert.equal(await profiles.get(a, david), null);
    const who = await profiles.employee(a, david);
    assert.ok(who !== null);
    assert.equal(standingOf(null, who, false, Date.parse(NOW)).state, "off");
    assert.deepEqual(await profiles.stop(a), { since: null, by: null, reason: "", version: 0 });
  });

  test("what is saved is read back whole, and what every act made of it stays", async () => {
    const a = await account();
    const david = await employee(a);
    const settings: Partial<AutonomySettings> = { mode: "internal", backgroundAllowed: true, reviewFirst: false, readsToday: true, workingDays: [1, 3, 6], workingHours: { from: "22:00", until: "06:00" }, quietHours: { from: "01:00", until: "02:30" }, daysOff: ["2027-01-29", "2027-02-01"], effectiveFrom: at(0), expiresAt: at(60), limits: { concurrentRuns: 2, hourlyRuns: 3, dailyRuns: 20, dailyMinutes: 90, retryAttempts: 0, revisionCycles: 1 } };
    const first = await profiles.save(a, write(david, {}, settings), act("saved"));
    assert.deepEqual([first.enabled, first.version, first.updatedBy, first.problems], [false, 1, AN, []]);
    assert.deepEqual(first.settings, { ...usualAutonomySettings("Asia/Ho_Chi_Minh"), ...settings });
    const on = await profiles.save(a, { ...write(david, {}, settings), enabled: true, version: 1 }, act("enabled", 1));
    const paused = await profiles.save(a, { employeeId: david, enabled: true, settings: on.settings, pause: { since: at(2), until: at(90), reason: "Holiday" }, version: 2 }, act("paused", 2));
    assert.deepEqual(await profiles.get(a, david), paused);
    assert.deepEqual(paused.pause, { since: at(2), until: at(90), reason: "Holiday" });
    assert.deepEqual((await profiles.history(a, david, 10)).map((r) => [r.version, r.act, r.enabled, r.by, r.at]), [[3, "paused", true, AN, at(2)], [2, "enabled", true, AN, at(1)], [1, "saved", false, AN, at(0)]]);
    assert.deepEqual([...(await profiles.all(a)).keys()], [david]);
  });

  test("two who change it at once: one does, the other is told, and nothing of theirs is kept", async () => {
    const a = await account();
    const david = await employee(a);
    const first = await Promise.allSettled([profiles.save(a, write(david, {}, { mode: "internal" }), act("saved")), profiles.save(a, write(david, {}, { mode: "recommend" }), act("saved"))]);
    assert.deepEqual(first.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
    const read = await profiles.get(a, david);
    assert.ok(read !== null);
    const again = await Promise.allSettled(["observe", "recommend", "internal"].map((mode) => profiles.save(a, { employeeId: david, enabled: true, settings: { ...read.settings, mode: mode as AutonomySettings["mode"] }, pause: null, version: read.version }, act("enabled", 1))));
    const refused = again.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    assert.equal(refused.length, 2);
    for (const r of [...first.filter((x): x is PromiseRejectedResult => x.status === "rejected"), ...refused]) assert.ok(stale(r.reason), String(r.reason));
    assert.equal((await profiles.history(a, david, 10)).length, 2, "an act that was refused left no trace of having been done");
  });

  test("the database refuses what a profile may never say, whoever writes it", async () => {
    const a = await account();
    const david = await employee(a);
    await profiles.save(a, write(david), act("saved"));
    const cases: [string, string][] = [
      ["mode = 'full'", "profiles_mode_check"],
      ["enabled = NULL", ""],
      ["mode = NULL", ""],
      ["concurrent_runs = 50", "profiles_concurrent_runs_check"],
      ["hourly_runs = 0", "profiles_hourly_runs_check"],
      ["hourly_runs = 20, daily_runs = 10", "profile_runs"],
      ["daily_minutes = 5000", "profiles_daily_minutes_check"],
      ["working_days = '{}'", "profiles_working_days_check"],
      ["working_days = '{0,8}'", "profiles_working_days_check"],
      ["working_from = NULL", "profile_hours"],
      ["working_from = '25:00'", "profiles_working_from_check"],
      ["quiet_from = '10:00', quiet_until = '10:00'", "profile_hours"],
      ["effective_from = now(), expires_at = now() - interval '1 day'", "profile_ends_after_it_begins"],
      ["pause_until = now()", "profile_pause"],
      ["version = 0", "profiles_version_check"],
      [`account_id = '${await account()}'`, ""],
    ];
    for (const [set, constraint] of cases) {
      await assert.rejects(db.run(`UPDATE autonomy.profiles SET ${set} WHERE account_id = $1`, [a]), (err: unknown) => (constraint === "" ? pgCode(err) !== null : refusedBy(constraint)(err)), set);
    }
  });

  test("a row that says what nobody knows is OFF, and says why", async () => {
    const a = await account();
    const david = await employee(a);
    await profiles.save(a, write(david, { enabled: true }), act("enabled"));
    assert.equal((await profiles.get(a, david))?.enabled, true);
    await db.run("UPDATE autonomy.profiles SET timezone = 'Mars/Olympus' WHERE account_id = $1", [a]);
    const p = await profiles.get(a, david);
    assert.equal(p?.enabled, false);
    assert.match(p?.problems.join(" ") ?? "", /timezone must be an IANA time zone/);
  });

  test("an employee is one's own account's: another's is nobody, and nothing is kept for them", async () => {
    const [a, b] = [await account(), await account()];
    const [mine, theirs] = [await employee(a), await employee(b, "Bao")];
    await profiles.save(b, write(theirs), act("saved"));
    assert.equal(await profiles.employee(a, theirs), null);
    assert.equal(await profiles.get(a, theirs), null);
    await assert.rejects(profiles.save(a, write(theirs), act("saved")), refusedBy("profiles_account_id_employee_id_fkey"));
    const r = await responsibility(a, mine);
    assert.equal(await responsibilities.get(b, r.id), null);
    await assert.rejects(responsibility(a, theirs), refusedBy("responsibilities_account_id_employee_id_fkey"));
    await assert.rejects(responsibilities.save(a, { ...r, employeeId: theirs }), refusedBy("responsibilities_account_id_employee_id_fkey"));
    await assert.rejects(yes(b, r), refusedBy("authorizations_account_id_responsibility_id_revision_fkey"));
    await assert.rejects(occurrences.found(b, { responsibilityId: r.id, employeeId: theirs, revision: 1 }, finding(1), NOW), refusedBy("occurrences_account_id_responsibility_id_revision_fkey"));
    const o = await found(a, r, finding(1));
    assert.equal(await occurrences.get(b, o.id), null);
    const theirMission = await mission(b);
    await assert.rejects(claims.claim(a, { purpose: "p", occurrenceId: o.id, responsibilityId: r.id, employeeId: mine, missionId: theirMission }, [{ subject: "s", round: "1" }], false, NOW), refusedBy("claims_account_id_mission_id_fkey"));
  });

  // ---- responsibilities --------------------------------------------------------------------------------------------

  test("every change is a revision of its own, and what one said stays", async () => {
    const a = await account();
    const david = await employee(a);
    const r = await responsibility(a, david);
    assert.deepEqual(await responsibilities.get(a, r.id), r);
    const d = document({ ...r.document, name: "Bugs", priority: 7 });
    const renamed = await responsibilities.save(a, { ...r, revision: 2, document: d, digest: digestOf(david, d), updatedAt: at(1) }, { material: false });
    assert.equal(renamed.digest, r.digest, "a yes to the first covers the second");
    assert.deepEqual((await responsibilities.revisions(a, r.id)).map((x) => [x.revision, x.document.name, x.material]), [[2, "Bugs", false], [1, "Look into new bugs", true]]);
    await assert.rejects(responsibilities.save(a, { ...r, updatedAt: at(2) }), stale);
    assert.equal(digestOf(await employee(a, "Linh"), d) === r.digest, false, "a yes is to one employee");
    assert.deepEqual(await responsibilities.counts(a, david), { draft: 1, disabled: 0, enabled: 0, paused: 0, retired: 0 });
    for (const sql of ["UPDATE autonomy.responsibility_revisions SET material = true WHERE account_id = $1", "DELETE FROM autonomy.responsibility_revisions WHERE account_id = $1", "DELETE FROM autonomy.profile_revisions WHERE account_id = $1"]) {
      if (sql.includes("profile_revisions")) await profiles.save(a, write(david), act("saved"));
      await assert.rejects(db.run(sql, [a]), /is never changed or removed/, sql);
    }
  });

  test("a state is never half said: what is not on is not looked at, what is retired says when, what is paused says since when", async () => {
    const a = await account();
    const r = await responsibility(a, await employee(a));
    for (const [set, constraint] of [["next_look_at = now()", "responsibility_looks"], ["state = 'paused'", "responsibility_pause"], ["state = 'retired'", "responsibility_retired"], ["state = 'expired'", "responsibilities_state_check"], ["look_token = gen_random_uuid()", "responsibility_looker"], ["paused_until = now()", "responsibility_pause"]] as const) {
      await assert.rejects(db.run(`UPDATE autonomy.responsibilities SET ${set} WHERE account_id = $1 AND id = $2`, [a, r.id]), refusedBy(constraint), set);
    }
  });

  test("one yes is in force at a time; it changes never, and ends once", async () => {
    const a = await account();
    const r = await responsibility(a, await employee(a));
    const given = await Promise.allSettled([yes(a, r), yes(a, r), yes(a, r)]);
    assert.equal(given.filter((x) => x.status === "fulfilled").length, 1, "however many say it at once");
    const one = await responsibilities.authorization(a, r.id);
    assert.deepEqual([one?.revision, one?.digest, one?.actions, one?.endedAt], [1, r.digest, ["workspace.execute"], null]);
    for (const set of ["actions = '{email.send}'", "expires_at = now() + interval '9 years'", "digest = repeat('0', 64)", "scope = '{}'"]) await assert.rejects(db.run(`UPDATE autonomy.authorizations SET ${set} WHERE account_id = $1`, [a]), /never changes: it ends, once/, set);
    assert.equal(await responsibilities.endAuthorization(a, r.id, AN, "It was switched off.", at(1)), true);
    assert.equal(await responsibilities.endAuthorization(a, r.id, AN, "It was switched off.", at(2)), false);
    await assert.rejects(db.run("UPDATE autonomy.authorizations SET ended_at = NULL, ended_by = NULL, end_reason = NULL WHERE account_id = $1", [a]), /it ends, once/, "nobody brings one back");
    await yes(a, r, { expiresAt: at(60) });
    const both = await responsibilities.authorizations(a, r.id);
    assert.deepEqual([both.length, both.find((x) => x.endedAt !== null)?.endReason, both.find((x) => x.endedAt === null)?.expiresAt], [2, "It was switched off.", at(60)]);
    await assert.rejects(db.run("DELETE FROM autonomy.authorizations WHERE account_id = $1", [a]), /is never changed or removed/);
  });

  test("a yes to one piece of work stands beside the one in force, is never it, and ends alone", async () => {
    const a = await account();
    const r = await responsibility(a, await employee(a));
    const pieces = [await yes(a, r, { once: true, expiresAt: at(60) }), await yes(a, r, { once: true })];
    assert.equal(await responsibilities.authorization(a, r.id), null, "nothing begins by itself on one of them");
    assert.equal((await responsibilities.inForce(a, [r.id])).size, 0);
    const standing = await yes(a, r);
    assert.deepEqual([(await responsibilities.authorization(a, r.id))?.id, (await responsibilities.inForce(a, [r.id])).get(r.id)?.once], [standing, false]);
    assert.deepEqual([(await responsibilities.authorizationOf(a, pieces[0] as string))?.once, (await responsibilities.authorizationOf(a, pieces[0] as string))?.expiresAt], [true, at(60)]);
    assert.equal(await responsibilities.endOnce(a, standing, AN, "It is done.", at(1)), false, "the one in force ends by what is done to its responsibility");
    assert.deepEqual([await responsibilities.endOnce(a, pieces[0] as string, AN, "It is done.", at(1)), await responsibilities.endOnce(a, pieces[0] as string, AN, "It is done.", at(2))], [true, false]);
    assert.equal(await responsibilities.endAuthorization(a, r.id, AN, "It was switched off.", at(3)), true);
    const all = await responsibilities.authorizations(a, r.id);
    assert.deepEqual(all.map((x) => [x.id, x.endReason]).sort(), [[pieces[0], "It is done."], [pieces[1], null], [standing, "It was switched off."]].sort());
    await assert.rejects(db.run("UPDATE autonomy.authorizations SET once = false WHERE account_id = $1", [a]), /never changes: it ends, once/, "one for one piece never becomes one for all");
    assert.equal(await responsibilities.authorizationOf(await account(), standing), null);
  });

  test("who looks at a responsibility holds it until they are done or do not come back; what they find after that is not theirs to write", async () => {
    const a = await account();
    const david = await employee(a);
    const r = await responsibility(a, david, { state: "enabled", nextLookAt: at(0) });
    const over: Looked = { next: at(10), notBefore: null, stirred: at(3), since: null };
    const mine = async (now: string) => (await responsibilities.due(now, 50)).filter((d) => d.orbitId === a).map((d) => d.id);
    assert.deepEqual(await mine(at(-1)), []);
    assert.deepEqual(await mine(at(0)), [r.id]);
    const taken = await Promise.all([1, 2, 3, 4].map(() => responsibilities.look(a, r.id, randomUUID(), at(0), at(2))));
    const held = taken.filter((x) => x !== null);
    assert.equal(held.length, 1, "one of four");
    assert.deepEqual(await mine(at(1)), [], "in hand");
    assert.deepEqual(await mine(at(2)), [r.id], "who had it did not come back");
    const next = await responsibilities.look(a, r.id, randomUUID(), at(2), at(4));
    assert.ok(next !== null);
    assert.equal(await responsibilities.looked(a, held[0] as Look, over, at(3)), false);
    assert.equal(await responsibilities.looked(a, next, over, at(3)), true);
    const now = await responsibilities.get(a, r.id);
    assert.deepEqual([now?.nextLookAt, now?.lookedAt, now?.version], [at(10), at(3), 2], "looking changes nothing a person reads the version of");
  });

  test("a person's act is the last word: whoever was looking is not any more", async () => {
    const a = await account();
    const r = await responsibility(a, await employee(a), { state: "enabled", nextLookAt: at(0) });
    const look = await responsibilities.look(a, r.id, randomUUID(), at(0), at(2));
    assert.ok(look !== null);
    await responsibilities.save(a, { ...look.responsibility, state: "disabled", nextLookAt: null, updatedAt: at(1) });
    assert.equal(await responsibilities.looked(a, look, { next: at(5), notBefore: null, stirred: at(1), since: null }, at(1)), false);
    assert.equal((await responsibilities.get(a, r.id))?.nextLookAt, null);
  });

  // ---- occurrences -------------------------------------------------------------------------------------------------

  test("one finding is one row, however many find it at once and however often: another round of it is another", async () => {
    const a = await account();
    const r = await responsibility(a, await employee(a));
    const of = { responsibilityId: r.id, employeeId: r.employeeId, revision: 1 };
    const all = await Promise.all(Array.from({ length: 12 }, (_, i) => occurrences.found(a, of, finding(1, { entry: `event-${i}` }), at(i))));
    assert.equal(all.filter((o) => o !== null).length, 1);
    assert.notEqual(await occurrences.found(a, of, finding(1, { round: "2" }), at(20)), null);
    const other = await responsibility(a, r.employeeId);
    assert.notEqual(await occurrences.found(a, { ...of, responsibilityId: other.id }, finding(1), at(21)), null, "another responsibility looks for itself");
    assert.equal(Number((await db.one("SELECT count(*) AS n FROM autonomy.decisions WHERE account_id = $1", [a]))?.n), 3, "and each was found once");
  });

  test("what was put aside with an older version of what it was found for is found again by the newer", async () => {
    const a = await account();
    const r = await responsibility(a, await employee(a));
    const of = { responsibilityId: r.id, employeeId: r.employeeId, revision: 1 };
    const first = await found(a, r, finding(1));
    await occurrences.step(a, first, "SUPERSEDED", "system", { reason: { code: "changed", words: "It says something else now." } }, at(1));
    const again = await Promise.all([1, 2, 3].map(() => occurrences.found(a, of, finding(1), at(2))));
    assert.equal(again.filter((o) => o !== null).length, 1, "once");
    const second = again.find((o) => o !== null);
    assert.ok(second !== undefined && second !== null && second.id !== first.id);
    await occurrences.step(a, second, "CANCELLED", "person", { reason: { code: "retired", words: "Its responsibility was retired." } }, at(3));
    assert.equal(await occurrences.found(a, of, finding(1), at(4)), null, "what somebody decided is not found again");
    assert.deepEqual((await occurrences.open(a, r.id)).length, 0);
  });

  test("a step is kept with why, or not at all; who read it before it moved is told, and nothing is decided twice", async () => {
    const a = await account();
    const r = await responsibility(a, await employee(a));
    await yes(a, r);
    const grant = await responsibilities.authorization(a, r.id);
    const o = await found(a, r, finding(1));
    // (At one instant: whoever came once the first one's time had run out would be right to take it.)
    const taken = await Promise.all([1, 2, 3].map(() => occurrences.take(a, o.id, "EVALUATING", randomUUID(), at(1), at(3))));
    const mine = taken.find((x) => x !== null);
    assert.ok(mine !== undefined && mine !== null);
    assert.equal(taken.filter((x) => x !== null).length, 1);
    await assert.rejects(occurrences.step(a, o, "NO_ACTION", "sweep", { reason: { code: "x", words: "y" } }, at(4)), /cannot become/);
    const why = { code: "limit_day", words: "It began 10 pieces of work today, its limit." };
    const both = await Promise.allSettled([1, 2].map(() => occurrences.step(a, mine, "DEFERRED", "sweep", { reason: why, dueAt: at(600) }, at(4), { by: { kind: "system", id: null }, evidence: { startedToday: 10 } })));
    assert.deepEqual(both.map((x) => x.status).sort(), ["fulfilled", "rejected"]);
    const again = await occurrences.take(a, o.id, "EVALUATING", randomUUID(), at(600), at(602));
    assert.ok(again !== null);
    const ready = await occurrences.step(a, again, "READY", "sweep", { authorizationId: grant?.id ?? "", decision: "CREATE_NEW_WORK" }, at(601));
    assert.equal(ready.tries, 0);
    assert.deepEqual((await occurrences.decisions(a, o.id)).map((d) => [d.from, d.to, d.reason?.code ?? null, d.evidence]), [[null, "DISCOVERED", null, {}], ["EVALUATING", "DEFERRED", "limit_day", { startedToday: 10 }], ["EVALUATING", "READY", null, {}]]);
  });

  test("one that was in hand when its holder died is taken over, and the one who died writes nothing after", async () => {
    const a = await account();
    const r = await responsibility(a, await employee(a));
    const o = await found(a, r, finding(1));
    const gone = await occurrences.take(a, o.id, "EVALUATING", randomUUID(), at(0), at(2));
    assert.ok(gone !== null);
    assert.equal(await occurrences.take(a, o.id, "EVALUATING", randomUUID(), at(1), at(3)), null, "not before its time is over");
    const next = await occurrences.take(a, o.id, "EVALUATING", randomUUID(), at(2), at(4));
    assert.ok(next !== null);
    assert.equal(next.tries, 2);
    await assert.rejects(occurrences.step(a, gone, "NO_ACTION", "sweep", { reason: { code: "not_matching", words: "No." } }, at(3)), stale);
    assert.equal((await occurrences.step(a, next, "NO_ACTION", "sweep", { reason: { code: "not_matching", words: "No." } }, at(3))).state, "NO_ACTION");
  });

  test("a state is never without what it needs, whoever writes it", async () => {
    const a = await account();
    const r = await responsibility(a, await employee(a));
    const o = await found(a, r, finding(1));
    const cases: [string, string][] = [
      ["state = 'LINKED', settled_at = now(), due_at = NULL", "occurrence_work"],
      ["state = 'READY'", "occurrence_work"],
      ["state = 'EVALUATING'", "occurrence_in_hand"],
      ["state = 'NO_ACTION', settled_at = now(), due_at = NULL", "occurrence_reason"],
      ["state = 'NO_ACTION', reason_code = 'x', reason = 'y'", "occurrence_settled"],
      ["state = 'BLOCKED', reason_code = 'x', reason = 'y'", "occurrence_failure"],
      ["state = 'WAITING_APPROVAL', reason_code = 'x', reason = 'y'", "occurrence_approval"],
      ["due_at = NULL", "occurrence_goes_on"],
      ["began_at = now()", "occurrence_work"],
      ["state = 'DONE'", "occurrences_state_check"],
      ["causal_depth = -1", "occurrences_causal_depth_check"],
    ];
    for (const [set, constraint] of cases) await assert.rejects(db.run(`UPDATE autonomy.occurrences SET ${set} WHERE id = $1`, [o.id]), refusedBy(constraint), set);
  });

  test("what was decided is never changed, and is let go of when it is old", async () => {
    const a = await account();
    const r = await responsibility(a, await employee(a));
    const o = await found(a, r, finding(1));
    await assert.rejects(db.run("UPDATE autonomy.decisions SET reason = 'z', reason_code = 'z' WHERE account_id = $1", [a]), /is never changed or removed/);
    await db.run("INSERT INTO autonomy.decisions (account_id, occurrence_id, responsibility_id, employee_id, revision, to_state, by_kind, at) VALUES ($1, $2, $3, $4, 1, 'DISCOVERED', 'system', now())", [a, o.id, r.id, r.employeeId]);
    await assert.rejects(db.run("DELETE FROM autonomy.decisions WHERE account_id = $1 AND at > now() - interval '1 day'", [a]), /is never changed or removed/);
    await db.run("INSERT INTO autonomy.decisions (account_id, occurrence_id, responsibility_id, employee_id, revision, to_state, by_kind, at) VALUES ($1, $2, $3, $4, 1, 'DISCOVERED', 'system', now() - interval '31 days')", [a, o.id, r.id, r.employeeId]);
    assert.equal(await db.run("DELETE FROM autonomy.decisions WHERE account_id = $1 AND at < now() - interval '30 days'", [a]), 1);
  });

  // ---- claims, turns -----------------------------------------------------------------------------------------------

  test("work about one thing for one purpose is one piece of work, whoever begins it and however many at once", async () => {
    const a = await account();
    const [david, linh] = [await employee(a), await employee(a, "Linh")];
    const [r1, r2] = [await responsibility(a, david), await responsibility(a, linh)];
    const THING = "github:issue:7:1";
    // One who would begin, with a mission of its own, and how that goes on.
    const begins = async (r: Responsibility, round: string): Promise<{ r: Responsibility; round: string; occurrenceId: string; missionId: string; stands: (mission: string, root: string) => Promise<unknown> }> => {
      const o = await found(a, r, finding(1, { round: `${round}-${randomUUID()}` }));
      const missionId = await mission(a);
      const root = await assignment(a, missionId, r.employeeId, "RUNNING", { apart: true });
      const stands = async (m: string, x: string): Promise<void> => {
        await db.query("UPDATE workforce.assignments SET state = $3, let_go = $4 WHERE account_id = $1 AND id = $2", [a, root, x, x !== "RUNNING"]);
        await db.query("UPDATE workforce.missions SET state = $3 WHERE account_id = $1 AND id = $2", [a, missionId, m]);
      };
      return { r, round, occurrenceId: o.id, missionId, stands };
    };
    type Begins = Awaited<ReturnType<typeof begins>>;
    const claimed = async (b: Begins, purpose = "investigate", over: { among?: boolean; subject?: string } = {}): Promise<boolean> => {
      const subject = over.subject ?? THING;
      await claims.settle(a, [subject], purpose, NOW);
      return (await claims.claim(a, { purpose, occurrenceId: b.occurrenceId, responsibilityId: b.r.id, employeeId: b.r.employeeId, missionId: b.missionId }, [{ subject, round: b.round }], over.among ?? false, NOW)) === 1;
    };
    const works = async (purpose = "investigate"): Promise<[string, string, string][]> => (await claims.works(a, [THING], purpose)).map((w) => [w.missionId, w.mission, w.root]);

    const both = [await begins(r1, "1"), await begins(r2, "1")];
    const won = await Promise.all(both.map((b) => claimed(b)));
    assert.deepEqual([...won].sort(), [false, true]);
    const winner = both[won.indexOf(true)] as Begins;
    assert.deepEqual(await works(), [[winner.missionId, "open", "RUNNING"]]);
    assert.equal(await claimed(await begins(r2, "1"), "review"), true, "another purpose is another piece of work");
    assert.equal(await claimed(await begins(r2, "2")), false, "a new round waits for the one at work");

    await winner.stands("open", "AWAITING_ACCEPTANCE");
    assert.deepEqual(await works(), [[winner.missionId, "open", "AWAITING_ACCEPTANCE"]], "how it stands is asked of the mission");
    assert.equal(await claimed(await begins(r2, "1")), false, "what was handed in for this round is not begun again");
    const next = await begins(r2, "2");
    assert.equal(await claimed(next), true, "but another round is");
    await winner.stands("open", "RUNNING");
    assert.deepEqual((await works()).map(([id, , root]) => [id, root]).sort(), [[winner.missionId, "RUNNING"], [next.missionId, "RUNNING"]].sort(), "and one that was sent back is at work again");

    await next.stands("cancelled", "CANCELLED");
    await winner.stands("completed", "COMPLETED");
    assert.deepEqual(await works(), [[winner.missionId, "completed", "COMPLETED"]], "what was let go of stands for nothing");
    assert.equal(await claimed(await begins(r1, "2")), true, "and may be begun again");
    assert.equal(await claimed(await begins(r1, "1")), false, "what was done is not");
    assert.deepEqual(await claims.works(await account(), [THING], "investigate"), [], "and another company knows nothing of it");
  });

  test("what was one of several things its work was given may be done about again, and is nobody else's meanwhile", async () => {
    const a = await account();
    const r = await responsibility(a, await employee(a));
    const things = [1, 2, 3].map((n) => ({ subject: `github:issue:7:${n}`, round: "1" }));
    const begins = async () => {
      const o = await found(a, r, finding(1, { round: randomUUID() }));
      const missionId = await mission(a);
      return { root: await assignment(a, missionId, r.employeeId, "RUNNING", { apart: true }), its: { purpose: "investigate", occurrenceId: o.id, responsibilityId: r.id, employeeId: r.employeeId, missionId } };
    };
    const [one, many, again] = [await begins(), await begins(), await begins()];
    assert.equal(await claims.claim(a, one.its, things.slice(0, 1), false, NOW), 1);
    assert.equal(await claims.claim(a, many.its, [...things, things[1] as (typeof things)[number]], true, NOW), 2, "what somebody is at stays theirs, and nothing is claimed twice");
    assert.deepEqual((await claims.works(a, things.map((t) => t.subject), "investigate")).map((w) => [w.subject, w.among]).sort(), [["github:issue:7:1", false], ["github:issue:7:2", true], ["github:issue:7:3", true]]);
    await db.query("UPDATE workforce.assignments SET state = 'COMPLETED', let_go = true WHERE account_id = $1 AND id = $2", [a, many.root]);
    await db.query("UPDATE workforce.missions SET state = 'completed' WHERE account_id = $1 AND id = $2", [a, many.its.missionId]);
    assert.equal(await claims.settle(a, things.map((t) => t.subject), "investigate", at(1)), 2);
    assert.equal(await claims.settle(a, things.map((t) => t.subject), "investigate", at(1)), 0, "once");
    assert.equal(await claims.claim(a, again.its, things, true, at(2)), 2, "the same round of each, given once more");
    assert.equal(await claims.claim(a, again.its, [], true, at(2)), 0);
  });

  test("how often work was begun on one thing lately, and on everything that came of the same: whoever's it is, and no older than asked", async () => {
    const a = await account();
    const [r, other] = [await responsibility(a, await employee(a)), await responsibility(a, await employee(a, "Linh"))];
    const [own, theirs] = [await yes(a, r), await yes(a, other)];
    const [issue, chain] = ["github:issue:7:1", `chain-${randomUUID()}`];
    // (Each of its own round; `of`: what it came of.)
    const begins = async (whose: Responsibility, by: string, minutes: number, subject: string, of: string) => began(a, whose, by, finding(1, { subject, round: `m-${minutes}`, correlationId: of }), minutes, await mission(a));
    await begins(r, own, 10, issue, "its own");
    await begins(r, own, 30, issue, chain);
    await begins(r, own, 40, "github:issue:7:2", chain);
    await begins(other, theirs, 50, issue, chain);
    await found(a, r, finding(1, { subject: issue, round: "only found", correlationId: chain }), 60);
    const now = { responsibilityId: r.id, subject: issue, correlationId: chain };
    assert.deepEqual(await occurrences.lately(a, now, at(0)), { onIt: [at(10), at(30)], ofTheSame: [at(30), at(40), at(50)] });
    assert.deepEqual(await occurrences.lately(a, now, at(30)), { onIt: [], ofTheSame: [at(40), at(50)] }, "since then, and not at that moment");
    assert.deepEqual(await occurrences.lately(await account(), now, at(0)), { onIt: [], ofTheSame: [] }, "another company's is not counted");
  });

  test("what waits for a person's yes is known to whoever would do the same with the same thing -- until it is begun, or over", async () => {
    const a = await account();
    const r = await responsibility(a, await employee(a));
    const yesOf = await yes(a, r);
    const [one, two] = ["github:issue:7:1", "github:issue:7:2"];
    const asks = async (subject: string, minutes: number) => {
      const o = await occurrences.take(a, (await found(a, r, finding(1, { subject }), minutes)).id, "EVALUATING", randomUUID(), at(minutes), at(minutes + 1));
      const approvalId = `apr-${randomUUID()}`;
      await db.query(
        "INSERT INTO governance.approvals (id, account_id, action, environment, fingerprint, params, summary, state, requested_at, requested_by, requested_by_type, expires_at) VALUES ($1, $2, 'autonomy.execute', 'office', $1, '{}', 'May it begin?', 'pending', $3, 'system:x', 'system', '2999-01-01T00:00:00Z')",
        [approvalId, a, NOW],
      );
      assert.ok(o !== null);
      return occurrences.step(a, o, "WAITING_APPROVAL", "sweep", { decision: "CREATE_NEW_WORK", reason: { code: "asks_first", words: "Its owner is asked first." }, authorizationId: yesOf, approvalId, dueAt: at(1440) }, at(minutes));
    };
    const [first, second] = [await asks(one, 1), await asks(two, 2)];
    const about = async (beside: string | null, ...subjects: string[]): Promise<string[][]> => (await occurrences.askedAbout(a, subjects, beside)).map((x) => [x.subject, x.round, x.responsibilityId, x.employeeId, x.foundAt, x.document.kind]).sort();
    const as = (subject: string, minutes: number): string[] => [subject, "1", r.id, r.employeeId, at(minutes), "investigate"];
    assert.deepEqual(await about(null, one, two, "github:issue:7:3"), [as(one, 1), as(two, 2)]);
    assert.deepEqual(await about(first.id, one, two), [as(two, 2)], "nobody waits for themselves");
    assert.deepEqual([await about(null), await occurrences.askedAbout(await account(), [one], null)], [[], []]);
    // A yes alone is no work yet; begun it is known as that, and what was declined is nobody's any more.
    const ready = await occurrences.step(a, first, "READY", "system", { decision: "CREATE_NEW_WORK", authorizationId: yesOf, approvalId: String(first.approvalId) }, at(3));
    assert.deepEqual(await about(null, one), [as(one, 1)]);
    const dispatching = await occurrences.take(a, ready.id, "DISPATCHING", randomUUID(), at(4), at(5));
    assert.ok(dispatching !== null);
    await occurrences.step(a, dispatching, "LINKED", "sweep", { decision: "CREATE_NEW_WORK", reason: { code: "started", words: "Work was begun." }, missionId: await mission(a), began: true }, at(4));
    await occurrences.step(a, second, "NO_ACTION", "system", { reason: { code: "declined", words: "Its owner said no." } }, at(4));
    assert.deepEqual(await about(null, one, two), []);
  });

  test("what is due goes in turn: nobody waits behind everything of another company, or of a busier colleague", async () => {
    await db.query("UPDATE autonomy.occurrences SET due_at = NULL, state = 'CANCELLED', settled_at = now(), reason_code = 'x', reason = 'y', taken_by = NULL, failure = NULL WHERE settled_at IS NULL");
    const [a, b] = [await account(), await account()];
    const [busy, quiet, other] = [await responsibility(a, await employee(a)), await responsibility(a, await employee(a, "Linh")), await responsibility(b, await employee(b, "Bao"))];
    for (let i = 0; i < 20; i += 1) await found(a, busy, finding(i), i);
    const late = await found(a, quiet, finding(100), 30);
    const later = await found(b, other, finding(200), 40);
    const due = await occurrences.due(at(60), ["DISCOVERED"], 4);
    assert.deepEqual(new Set(due.slice(0, 3).map((d) => d.id)).has(late.id), true, "one of each employee of a company first");
    assert.deepEqual(new Set(due.slice(0, 2).map((d) => d.orbitId)), new Set([a, b]), "one of each company first");
    assert.ok(due.some((d) => d.id === later.id));
    assert.equal(due.length, 4);
  });

  test("nothing of a company being deleted is due, and all of it goes with the company", async () => {
    const a = await account();
    const david = await employee(a);
    await profiles.save(a, write(david), act("saved"));
    const r = await responsibility(a, david, { state: "enabled", nextLookAt: at(0) });
    await responsibility(a, david, { copiedFrom: r.id });
    await yes(a, r);
    const o = await found(a, r, finding(1));
    await claims.claim(a, { purpose: "p", occurrenceId: o.id, responsibilityId: r.id, employeeId: david, missionId: await mission(a) }, [{ subject: "s", round: "1" }], false, NOW);
    await db.query("INSERT INTO autonomy.stops (account_id, stopped_at, stopped_by, updated_at) VALUES ($1, $2, $3, $2)", [a, NOW, AN]);
    assert.equal((await profiles.stop(a)).since, NOW);
    assert.ok((await responsibilities.due(at(1), 50)).some((d) => d.orbitId === a));
    const deletion = new CompanyDeletionRepository(db);
    await deletion.begin(a, randomUUID(), "owner:x", NOW, 1);
    assert.ok(!(await responsibilities.due(at(1), 50)).some((d) => d.orbitId === a));
    assert.ok(!(await occurrences.due(at(1), ["DISCOVERED"], 50)).some((d) => d.orbitId === a));
    for (const step of COMPANY_TABLES) while ((await deletion.removeSome(a, [], step)) > 0);
    assert.deepEqual(await deletion.left(a, []), []);
    const tables = (await db.query("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'autonomy' ORDER BY 1")).map((x) => String(x.t));
    assert.deepEqual(tables, ["authorizations", "claims", "company_settings", "decisions", "drafts", "moments", "occurrences", "outside_writes", "profile_revisions", "profiles", "readings", "responsibilities", "responsibility_revisions", "source_reads", "stops", "verifications"]);
    for (const x of tables) assert.equal(Number((await db.one(`SELECT count(*) AS n FROM autonomy.${x} WHERE account_id = $1`, [a]))?.n), 0, x);
  });
});
