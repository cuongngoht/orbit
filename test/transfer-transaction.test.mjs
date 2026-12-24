// AN IMPORT CUT SHORT ANYWHERE is finished by running it again, or taken back as if it had never been (0.7.0, ADR 0066).
// Not asked of a few chosen places: a process is killed at EVERY write an import makes, one after another, and the next
// one finds the disk as it was left -- its locks still held, its line half written. Scenarios 10 and 33 to 37.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ingest as practised } from "../src/engineering/ingest.mjs";
import { compared } from "../src/engineering/replay.mjs";
import { claimId } from "../src/knowledge/model.mjs";
import { discovered, opportunityId, settle } from "../src/knowledge/opportunities.mjs";
import { ingest } from "../src/knowledge/ingest.mjs";
import { replayed } from "../src/knowledge/replay.mjs";
import { makeFact } from "../src/architecture/model.mjs";
import { Blocked } from "../src/errors.mjs";
import { makeLesson } from "../src/learn/lesson.mjs";
import { promote } from "../src/learn/promote.mjs";
import { importedBy, takenBackBy, unfinishedIn } from "../src/transfer/apply.mjs";
import { outcomesOf, stageOf } from "../src/transfer/journal.mjs";
import { blockedBy } from "../src/transfer/machine.mjs";
import { GOOD, PLAYBOOK_ID, manifestFor } from "./fakes/playbook.mjs";
import { bringing } from "./fakes/transfer.mjs";
import { Died, asked, commandWorld, diskOf, fullOn, later, ownersOn, packageHolding, powerCut, processOn, settledOn, sleepyOn } from "./fakes/transfer-world.mjs";

const HASH = "a".repeat(64);

// ---- what two machines know ------------------------------------------------------------------------------------------

const module = (name, statement) => ({ kind: "module", key: `src/${name}`, statement, scope: [`src/${name}`], evidence: [{ orders: "src/orders/place.mjs", stock: "src/stock/reserve.mjs", billing: "src/billing/invoice.mjs" }[name]], source: "repository", confidence: "certain" });

const claim = (over = {}) => ({ subject: "order.place", relation: "causes", object: "stock.reserved", context: {}, evidence: ["src/orders/place.mjs"], source: "repository", strength: "observed", ...over });

const gap = (because, over = {}) => ({ capability: "stock.view.read", needs: [{ subject: "order.place", consequence: "stock.reserved", observation: "stock.view", context: {}, conditional: false, because, by: "claim", ...over }] });

const practice = (name, statement, over = {}) => ({ kind: "convention", key: name, statement, scope: ["src/orders"], evidence: ["src/orders/place.mjs"], source: "repository", strength: "observed", unknowns: [], ...over });

const seen = (about, over = {}) => ({ kind: "saw", family: "failures", topic: "orbit-ui-failures", about, key: "step 3 click orders/Save", statement: `${about} stops at step 3 click orders/Save, on another machine.`, applies: [about], notWhen: [], ...over });

const told = (statement, over = {}) => ({ kind: "said", family: "notes", topic: "orbit-ui-feedback", about: "case:place-order", key: statement, statement, applies: ["anything touching case:place-order"], notWhen: [], ...over });

const playbook = (n) => ({ manifest: { ...manifestFor(), engine: ">=0.6.0" }, files: [{ name: "SKILL.md", text: GOOD.replace("Never mark a row", `Never (${n}) mark a row`) }] });

const by = (owners, category) => owners.providers.find((p) => p.category === category);

const readFrom = (owners, value) => ({ scopes: Object.fromEntries([...(value.scope ?? value.evidence)].map((s) => [s, owners.source.fingerprints([s])[s].hash])) });

const EARLIER = [
  ["architecture", module("stock", "Stock is kept here, an earlier reading"), () => ({ scopes: { "src/stock": HASH } })],
  ["knowledge", claim({ object: "mail.sent" }), () => ({ scopes: { "src/orders/place.mjs": HASH } })],
  ["gaps", gap([claimId(claim({ object: "mail.sent" }))])],
  ["skills", playbook(1), () => ({ version: "1.0.0" })],
  ["vocabulary", { id: "guards", role: "observation", cardinality: "one", doc: "an earlier meaning" }],
  ["engineering", practice("one-operation-one-file", "Each operation is a file, an earlier reading"), () => ({ scopes: { "src/orders": HASH } })],
  ["lessons", told("Seed the ledger first", { notWhen: ["an earlier word"] }), () => ({ commit: "1234567" })],
];

const LATER = [
  ["architecture", module("stock", "Stock is reserved here"), readFrom],
  ["architecture", module("orders", "Orders are placed here"), readFrom],
  ["architecture", module("billing", "Invoices are made here"), readFrom],
  ["knowledge", claim({ object: "mail.sent" }), readFrom],
  ["knowledge", claim(), readFrom],
  ["knowledge", claim({ subject: "stock.reserved", relation: "made-with", object: "ledger.table", evidence: ["src/stock/reserve.mjs"] }), readFrom],
  ["knowledge", claim({ object: "audit.written" }), readFrom],
  ["gaps", gap([claimId(claim())], { consequence: "mail.sent" })],
  ["skills", playbook(2), () => ({ version: "1.1.0" })],
  ["vocabulary", { id: "watches", role: "observation", cardinality: "many", doc: "what looks at it" }],
  ["vocabulary", { id: "guards", role: "observation", cardinality: "many", doc: "another meaning" }],
  ["engineering", practice("one-operation-one-file", "Each operation of orders is a file of its own"), readFrom],
  ["engineering", practice("no-shared-state", "Nothing here keeps state between two orders", { strength: "adopted", source: "human-declared-memory" }), readFrom],
  ["engineering", practice("errors-are-typed", "An error carries the word it is known by"), readFrom],
  ["lessons", told("Seed the ledger first", { notWhen: ["on a fresh database"] })],
  ["lessons", seen("case:place-order")],
  ["lessons", seen("case:refund-order"), () => ({ commit: "1234567" })],
  ["lessons", told("Run it after the import", { notWhen: ["never"] })],
];

// And what the same machine says of the same things later still.
const LATEST = [
  ["architecture", module("stock", "Stock is counted here"), readFrom],
  ["knowledge", claim({ object: "mail.sent", because: "the mail goes out once the stock is held" }), readFrom],
  ["skills", playbook(3), () => ({ version: "1.2.0" })],
  ["engineering", practice("one-operation-one-file", "Each operation is a file named for what it does"), readFrom],
  ["lessons", told("Seed the ledger first", { notWhen: ["on a shared database"] })],
];

const packageOf = (owners, records) => packageHolding(records.map(([category, value, origin]) => [by(owners, category), value, origin?.(owners, value) ?? {}]));

// What a machine knows for itself, before anything was ever brought to it.
function untouched() {
  const disk = diskOf();
  const owners = ownersOn(disk);
  owners.arch.save(makeFact(module("billing", "what this machine reads there itself"), { now: () => "2026-12-01T00:00:00.000Z", status: "fresh" }));
  ingest({ ...owners.world, now: () => "2026-12-02T00:00:00.000Z" }, [claim({ subject: "stock.reserved", relation: "made-with", object: "stock.table", evidence: ["src/stock/reserve.mjs"] })], { seenBy: { host: "laptop-b", at: "2026-12-02T00:00:00.000Z" } });
  practised(owners.building, [practice("errors-are-typed", "Errors here are strings")], { seenBy: { host: "laptop-b", at: "2026-12-02T00:00:00.000Z" } });
  owners.learn.save(makeLesson({ ...told("Run it after the import"), state: "validated" }, { now: () => "2026-12-02T00:00:00.000Z", host: "laptop-b" }));
  return disk;
}

// The machine an import arrives at: an earlier import in every room, and words of its own beside it.
function destination(at = "2026-12-20T09:00:00.000Z") {
  const disk = untouched();
  carriedOut({ ...disk, now: () => at }, packageOf(ownersOn(disk), EARLIER), "preserve-local");
  return disk;
}

// Two records to a batch, so every room has a first, a middle and a last one.
const BATCH = 2;

const carriedOut = (io, doc, strategy) => ((owners) => importedBy(owners.t, owners.providers, { ...bringing(owners.providers, doc, { strategy }), batch: BATCH }))(ownersOn(io));

// The same disk again, with the time each thing on it was made: a dead session's lock is as old on the copy as it was.
function copyOf(disk) {
  const copy = diskOf({ nowMs: disk.state.nowMs });
  disk.files.forEach((text, path) => copy.files.set(path, text));
  disk.dirs.forEach((path) => copy.dirs.add(path));
  disk.state.mtimes.forEach((at, path) => copy.state.mtimes.set(path, at));
  return copy;
}

const stands = (io) => ownersOn(io).stands();

const survived = (fn) => {
  try { return { value: fn() }; }
  catch (error) { return { error }; }
};

// Every write a process may die at: that one is not made at all, or, when it was a line being added to a file, only half of
// it. The very last is the lock let go of, and a process that dies there has done everything it was asked.
function* deaths({ writes, appends }) {
  for (let dies = 1; dies <= writes; dies += 1) yield { dies, torn: false, at: `killed at write ${dies} of ${writes}` };
  for (const dies of appends) yield { dies, torn: true, at: `killed half-way through write ${dies} of ${writes}` };
}

function lifeOf(before, run) {
  const { io, life } = processOn(copyOf(before));
  run(io);
  return life;
}

function cutShort(before, run, death) {
  const disk = copyOf(before);
  const { error } = survived(() => run(processOn(disk, death).io));
  later(disk);
  return { disk, error };
}

const stagesIn = (io) => ((t) => t.list().map((id) => stageOf(t.fold(id)).name))(ownersOn(io).t);

const takenBack = (io, id) => ((owners) => takenBackBy(owners.t, owners.providers, id, "terminal"))(ownersOn(io));

// Where a journal, played again from its first line, does not end where its store does: the ids it is about.
function astray(io) {
  const { know, eng } = ownersOn(io);
  const [said, stored] = [replayed(know.journalLines()), new Map(know.all().map((c) => [c.id, c]))];
  const word = (c) => JSON.stringify(c && [c.source, c.strength, c.confidence, c.support.sessions, c.support.against]);
  return [...[...new Set([...said.keys(), ...stored.keys()])].filter((id) => word(said.get(id)) !== word(stored.get(id))), ...compared(eng.all(), eng.observations()).filter((r) => r.state !== "same").map((r) => r.id)];
}

// What a session on this machine records of the very things the package was about.
function recordedHere(io) {
  const { world, building, learn } = ownersOn(io);
  const here = { seenBy: { host: "laptop-b", at: "2026-12-24T00:00:00.000Z" } };
  ingest(world, [claim(), claim({ object: "mail.sent" }), claim({ object: "audit.written" })], here);
  practised(building, [practice("no-shared-state", "Nothing is kept between two orders"), practice("errors-are-typed", "Errors here are strings")], here);
  promote(learn, [{ ...seen("case:refund-order"), for: 2, against: 0, hosts: 1, runs: 2, sessions: ["a", "b"], fe_commit: "abcdef1", firstSeen: "2026-12-23T00:00:00.000Z", confirmed: "2026-12-24T00:00:00.000Z" }], { head: "abcdef1", now: () => "2026-12-24T00:00:00.000Z" });
  return stands(io);
}

const newestOf = (io, before) => ownersOn(io).t.list().find((id) => !ownersOn(before).t.exists(id)) ?? null;

// ---- 33: killed at every write -----------------------------------------------------------------------------------------

// Hidden names are what a room keeps things under while it makes them; a package stays with an import until it is over.
const scraps = (disk) => [...disk.files.keys(), ...disk.dirs].filter((path) => /\/\.|\/package\.orbit$/.test(path)).sort();

test("33: what a killed process was still making, or had not cleared away, is gone once another import has begun", () => {
  const before = destination();
  const bring = (io, records = LATER) => carriedOut(io, packageOf(ownersOn(before), records), "replace");
  const undisturbed = copyOf(before);
  const life = lifeOf(before, bring);
  assert.ok([LATER, LATEST].every((records) => bring(undisturbed, records)?.id), "each of the two brings something");
  const left = [];
  for (const death of [...deaths(life)].filter(({ dies }) => dies <= 10 || dies > life.writes - 10)) {
    const { disk } = cutShort(before, bring, death);
    left.push(...scraps(disk).map((path) => path.match(/\.new-|package|lock/)?.[0]));
    for (const records of [LATER, LATEST]) bring(disk, records);
    assert.deepEqual(scraps(disk), scraps(undisturbed), death.at);
  }
  assert.deepEqual([...new Set(left)].filter(Boolean).sort(), [".new-", "lock", "package"], "and there was something to clear");
});

for (const strategy of ["preserve-local", "merge", "replace"]) {
  const before = destination();
  const doc = packageOf(ownersOn(before), LATER);
  const bring = (io) => carriedOut(io, doc, strategy);
  const whole = copyOf(before);
  bring(whole);
  const [was, wanted] = [stands(before), stands(whole)];

  test(`33: \`${strategy}\`, killed at any write at all and run again, ends where an import that was never cut short does`, () => {
    assert.notDeepEqual(wanted, was, "it does something to begin with");
    const life = lifeOf(before, bring);
    const tally = { deaths: 0, resumed: 0 };
    for (const death of deaths(life)) {
      const { disk, error } = cutShort(before, bring, death);
      const again = survived(() => bring(disk));
      assert.equal(again.error, undefined, `${death.at}: ${again.error?.stack}`);
      assert.deepEqual(stands(disk), wanted, death.at);
      assert.deepEqual(stagesIn(disk), ["IMPORTED", "IMPORTED"], `${death.at}: one transfer beside the one that was there`);
      tally.deaths += error ? 1 : 0;
      tally.resumed += again.value?.resumed ? 1 : 0;
    }
    assert.ok(tally.deaths >= life.writes + life.appends.length - 2 && tally.resumed > life.writes / 2, JSON.stringify({ writes: life.writes, ...tally }));
  });

  test(`33, 35: \`${strategy}\`, killed at any write at all and taken back, leaves every room as it was found, and nothing the next session would act on`, () => {
    const never = recordedHere(copyOf(before));
    for (const death of deaths(lifeOf(before, bring))) {
      const { disk } = cutShort(before, bring, death);
      const id = newestOf(disk, before);
      if (id) takenBack(disk, id);
      assert.deepEqual(stands(disk), was, death.at);
      assert.equal(unfinishedIn(ownersOn(disk).t), null, death.at);
      assert.deepEqual(astray(disk), [], `${death.at}: a journal says what the store does`);
      assert.deepEqual(recordedHere(copyOf(disk)), never, `${death.at}: what is recorded here next stands as if nothing had ever come`);
      bring(disk);
      assert.deepEqual(stands(disk), wanted, `${death.at}: and the same package comes in whole again`);
    }
  });

  test(`33, 35: \`${strategy}\`, taken back by a session that is itself killed at any write, is taken back by the next one`, () => {
    const id = newestOf(whole, before);
    const back = (io) => takenBack(io, id);
    for (const death of deaths(lifeOf(whole, back))) {
      const { disk } = cutShort(whole, back, death);
      const again = survived(() => back(disk));
      assert.equal(again.error, undefined, `${death.at}: ${again.error?.stack}`);
      assert.deepEqual(stands(disk), was, death.at);
    }
  });

  const { writes } = lifeOf(before, bring);

  // Every session here has slept through its own lock, which another one then took for a dead one's.
  const asleep = (n, meanwhile) => {
    const disk = copyOf(before);
    const mine = survived(() => bring(sleepyOn(disk, { at: n, run: () => (later(disk), meanwhile(processOn(disk).io)) })));
    assert.ok(!mine.error || /another (session|program)/.test(mine.error.message), `asleep at write ${n}: ${mine.error?.stack}`);
    return disk;
  };

  test(`34: \`${strategy}\`, two sessions on one import, one of them asleep at any write while the other finishes it, end where one alone does`, () => {
    for (let n = 1; n <= writes; n += 1) {
      const disk = asleep(n, (io) => survived(() => bring(io)));
      assert.deepEqual(stands(disk), wanted, `asleep at write ${n}`);
      for (const id of ownersOn(disk).t.list().filter((x) => !ownersOn(before).t.exists(x)).reverse()) takenBack(disk, id);
      assert.deepEqual(stands(disk), was, `asleep at write ${n}, and taken back`);
    }
  });

  test(`34, 35: \`${strategy}\`, asleep at any write while another session finishes the import and takes it back, it leaves nothing behind when it wakes`, () => {
    for (let n = 1; n <= writes; n += 1) {
      const disk = asleep(n, (io) => (survived(() => bring(io)), takenBack(io, newestOf(io, before))));
      // Asleep before it had begun anything, it wakes and begins: an import of its own, and nobody has taken that one back.
      assert.deepEqual(stands(disk), stagesIn(disk).filter((s) => s === "IMPORTED").length > 1 ? wanted : was, `asleep at write ${n}`);
    }
  });
}

// ---- 33: the power goes ------------------------------------------------------------------------------------------------
//
// A killed process leaves everything it wrote. A power cut takes what the disk had not got to, in no order: a journal has
// lost its end, or a record its line was written for; a new file is nothing but a name; one that was removed is back. So a
// journal is where to begin, and what stands there is looked at.

const NEW_GAP = ["gaps", { ...gap([claimId(claim())]), capability: "mail.box.read" }];

// At every write, and once it is all over: a disk may still be writing what a program has long finished.
function* cuts(start, run) {
  const { writes } = lifeOf(start, run);
  for (let dies = 2; dies <= writes + 1; dies += 1) {
    const disk = settledOn(copyOf(start));
    survived(() => run(processOn(disk, { dies }).io));
    const left = powerCut(disk, 1000 + dies);
    later(left);
    yield { left, over: dies > writes, says: `the power went at write ${dies} of ${writes}` };
  }
}

for (const strategy of ["merge", "replace"]) {
  const before = destination();
  const doc = packageOf(ownersOn(before), [...LATER, NEW_GAP]);
  const bring = (io) => carriedOut(io, doc, strategy);
  const whole = copyOf(before);
  bring(whole);
  const [was, wanted, id] = [stands(before), stands(whole), newestOf(whole, before)];

  test(`33, 35: \`${strategy}\`, the power goes at any write at all, or right after the last: run again it ends where an import that was never cut short does, and taken back it leaves every room as it was found`, () => {
    for (const { left, over, says } of cuts(before, bring)) {
      if (over) assert.deepEqual(stagesIn(left), ["IMPORTED", "IMPORTED"], `${says}: what was said to be over is`);
      const back = copyOf(left);
      const { error } = survived(() => bring(left));
      assert.equal(error, undefined, `${says}: ${error?.stack}`);
      assert.deepEqual(stands(left), wanted, says);
      const begun = newestOf(back, before);
      if (begun) takenBack(back, begun);
      assert.deepEqual(stands(back), was, `${says}, taken back`);
    }
  });

  test(`33, 35: \`${strategy}\`, the power goes at any write at all of taking it back, or right after the last: taken back again, it leaves every room as it was found`, () => {
    const halfWay = cutShort(before, bring, { dies: Math.floor(lifeOf(before, bring).writes / 2), torn: false }).disk;
    for (const [start, of] of [[whole, "a finished import"], [halfWay, "one that stopped half way"]]) {
      const begun = newestOf(start, before);
      for (const { left, over, says } of cuts(start, (io) => takenBack(io, begun))) {
        if (over) assert.deepEqual(stagesIn(left).sort(), ["IMPORTED", "ROLLED_BACK"], `${of}, ${says}: what was said to be over is`);
        const { error } = survived(() => takenBack(left, begun));
        assert.equal(error, undefined, `${of}, ${says}: ${error?.stack}`);
        assert.deepEqual(stands(left), was, `${of}, ${says}`);
      }
    }
  });

  test(`35: \`${strategy}\`, taken back and brought again is two imports, and taking the first back once more takes nothing of the second`, () => {
    const disk = copyOf(whole);
    takenBack(disk, id);
    bring({ ...disk, now: () => "2026-12-23T09:05:00.000Z" });
    const [second, standing] = [ownersOn(disk).t.list().find((x) => x !== id && !ownersOn(before).t.exists(x)), stands(disk)];
    takenBack(disk, id);
    assert.deepEqual(stands(disk), standing, "what stands is the second one's, and some of it word for word what the first had written");
    takenBack(disk, second);
    assert.deepEqual(stands(disk), was);
  });

  // What a rollback left otherwise than it was found, and of which records it said so.
  const otherwise = (disk) => ((now, then) => [...new Set([...now.keys(), ...then.keys()])].filter((key) => now.get(key) !== then.get(key)))(everyRecord(stands(disk)), everyRecord(was));
  const spokenOf = (disk) => new Set([...outcomesOf(ownersOn(disk).t.fold(id)).values()].flatMap((m) => [...m.values()]).filter((o) => o.kept || o.stayed).map((o) => o.id));

  // The journal of a finished import is on the disk whole. One restored from a copy that was cut short is not: and what
  // stood before a record was nowhere but in it.
  test(`33, 35: \`${strategy}\`, of an import whose journal has lost its end nothing says that a record that stands was not written; the same file finishes it, and then what was new goes, and of the rest it is said`, async () => {
    const [journal, stood] = [fileOf(whole, id, "journal.jsonl"), everyRecord(was)];
    const lines = whole.read(journal).split("\n").slice(0, -1);
    assert.ok(lines.length > 15, `${lines.length} lines`);
    for (let kept = 1; kept < lines.length; kept += 1) {
      const disk = copyOf(whole);
      disk.write(journal, `${lines.slice(0, kept).join("\n")}\n`);
      const status = await asked(commandWorld(disk), "status", id);
      assert.doesNotMatch(status.says, /not written(?!, as far as its journal says)/, `${kept} lines left`);
      assert.match(status.says, /importing the very same file again, with --apply, finishes it/);
      const begun = copyOf(disk);
      ownersOn(begun).t.append(id, "rollback-started", { door: "terminal" });
      assert.doesNotMatch((await asked(commandWorld(begun), "status", id)).says, /not written(?!, as far as its journal says)/, `${kept} lines left, and a rollback that has looked at nothing yet`);
      const alone = copyOf(disk);
      bring(disk);
      assert.deepEqual([stands(disk), stagesIn(disk).length], [wanted, 2], `${kept} lines left, finished`);
      takenBack(disk, id);
      assert.deepEqual(otherwise(disk).filter((key) => !stood.has(key) || !everyRecord(stands(disk)).has(key) || !spokenOf(disk).has(key)), [], `${kept} lines left, finished and taken back`);
      const { says } = await asked(commandWorld(alone), "rollback", id);
      assert.deepEqual(otherwise(alone).filter((key) => !everyRecord(stands(alone)).has(key) || !spokenOf(alone).has(key)), [], `${kept} lines left, taken back without the file`);
      assert.doesNotMatch(says, /NOT REACHED/, `${kept} lines left: everything it had planned was looked at`);
    }
  });
}

// ---- 33: a disk that fills ---------------------------------------------------------------------------------------------
//
// It is no process's death: whoever was writing goes on running, lets go of what it holds, and has to say what happened.
// Full until somebody makes room, or for one write only, when another program has given some back by the next.

// What is in the next one's way: a lock, or half a package on a disk that has no room for it. A draft half staged is not,
// and goes with whatever comes next, as one a killed process left does.
const IN_THE_WAY = /\/(\.lock|\.new-[^/]*)(\/|$)/;

const HALF_MADE = /\/(\.lock|\.new-[^/]*|\.incoming-[^/]*|\.was-[^/]*)(\/|$)|\.tmp-/;

const leftOn = (disk, kind) => [...disk.files.keys(), ...disk.dirs].filter((path) => kind.test(path));

// The error as every command hands it on (src/transfer/index.mjs).
function filledUp(before, run, { at, lasts }) {
  const disk = copyOf(before);
  const { error } = survived(() => run(fullOn(disk, { at, lasts }).io));
  return { disk, error: blockedBy(error) };
}

function* fillings(before, run) {
  const { life, io } = fullOn(copyOf(before), { at: Infinity });
  run(io);
  for (let at = 1; at <= life.writes; at += 1) for (const lasts of [1, Infinity]) yield { at, lasts, says: `full at write ${at}, ${lasts === 1 ? "that one" : "and stays so"}` };
}

// What whoever ran it reads: that the disk is full and that the way on is still open, said by BLOCKED and by no stack trace.
const saidFull = (error, disk, says) => {
  assert.ok(error instanceof Blocked, `${says}: ${error?.stack}`);
  assert.match(error.message, /no room left on (the|that) disk|could not be written — ENOSPC/, says);
  assert.deepEqual(leftOn(disk, IN_THE_WAY), [], says);
};

for (const strategy of ["merge", "replace"]) {
  const before = destination();
  const doc = packageOf(ownersOn(before), LATER);
  const bring = (io) => carriedOut(io, doc, strategy);
  const whole = copyOf(before);
  bring(whole);
  const [was, wanted, id] = [stands(before), stands(whole), newestOf(whole, before)];

  test(`33: \`${strategy}\`, on a disk that fills at any write at all, says so, holds nobody up, and is finished or taken back once there is room`, () => {
    for (const filling of fillings(before, bring)) {
      const { disk, error } = filledUp(before, bring, filling);
      saidFull(error, disk, filling.says);
      const back = copyOf(disk);
      bring(disk);
      assert.deepEqual([stands(disk), leftOn(disk, HALF_MADE), disk.state.slept], [wanted, [], 0], `${filling.says}: finished, and nobody was waited for`);
      const begun = newestOf(back, before);
      if (begun) takenBack(back, begun);
      assert.deepEqual([stands(back), astray(back), leftOn(back, HALF_MADE)], [was, [], []], `${filling.says}: taken back`);
    }
  });

  test(`33, 35: \`${strategy}\`, taken back on a disk that fills at any write at all, says so and is taken back whole once there is room`, () => {
    const back = (io) => takenBack(io, id);
    for (const filling of fillings(whole, back)) {
      const { disk, error } = filledUp(whole, back, filling);
      saidFull(error, disk, filling.says);
      back(disk);
      assert.deepEqual([stands(disk), astray(disk), leftOn(disk, HALF_MADE), disk.state.slept], [was, [], [], 0], filling.says);
    }
  });
}

// ---- 35: two imports, taken back in either order -------------------------------------------------------------------------
//
// Two packages from one project hold much the same records, so the later import writes over what the earlier one left. The
// earlier one, taken back first, has to leave those alone: what stands there is not what it wrote. Once the later one goes
// too, what IT found there is nobody's any more.

const reasonsLeft = (io, id) => ((owners) => [...outcomesOf(owners.t.fold(id)).values()].flatMap((m) => [...m.values()].map((o) => o.stayed)).filter(Boolean))(ownersOn(io));

for (const strategy of ["preserve-local", "merge", "replace"]) {
  const alone = stands(untouched());
  const before = destination();
  const [earlier] = ownersOn(before).t.list();
  const both = copyOf(before);
  carriedOut(both, packageOf(ownersOn(before), LATER), strategy);
  const later = newestOf(both, before);

  test(`35: \`${strategy}\`, two imports taken back in either order leave every room as it was before the first of them`, () => {
    for (const order of [[later, earlier], [earlier, later]]) {
      const disk = copyOf(both);
      const left = order.map((id) => (takenBack(disk, id), reasonsLeft(disk, id).length));
      assert.deepEqual(stands(disk), alone, `${order}`);
      assert.deepEqual(astray(disk), [], "and a journal says what the store does");
      assert.equal(left[0] > 0, order[0] === earlier, "the earlier one, taken back first, has to leave what the later one wrote over");
      assert.deepEqual(order.flatMap((id) => reasonsLeft(disk, id)), [], "and once both are gone neither says that anything of it is still here");
    }
  });

  test(`33, 35: \`${strategy}\`, the later of the two killed at any write while it is taken back last, is taken back whole by the next one`, () => {
    const one = copyOf(both);
    takenBack(one, earlier);
    const back = (io) => takenBack(io, later);
    for (const death of deaths(lifeOf(one, back))) {
      const { disk } = cutShort(one, back, death);
      const again = survived(() => back(disk));
      assert.equal(again.error, undefined, `${death.at}: ${again.error?.stack}`);
      assert.deepEqual([stands(disk), astray(disk)], [alone, []], death.at);
      assert.deepEqual([earlier, later].flatMap((id) => reasonsLeft(disk, id)), [], death.at);
    }
  });
}

// Which of two imports came first decides which of them lies beneath the other, and a clock is no witness to that: one is
// set back by an hour, or was a year ahead until somebody noticed.
const CLOCKS = { "goes on": ["2026-12-20", "2026-12-21", "2026-12-22"], "stands still": ["2026-12-20", "2026-12-20", "2026-12-20"], "is set back each time": ["2027-12-20", "2026-12-21", "2026-12-20"] };

const onDay = (disk, day) => ({ ...disk, now: () => `${day}T09:00:00.000Z` });

for (const [goes, days] of Object.entries(CLOCKS)) {
  test(`35: of three imports of the same records, whichever are gone, what stands is what those that are not would have left, where the clock ${goes}`, () => {
    const disk = destination(`${days[0]}T09:00:00.000Z`);
    const next = (day, records) => ((had) => (carriedOut(onDay(disk, day), packageOf(ownersOn(disk), records), "replace"), newestOf(disk, had)))(copyOf(disk));
    const all = [ownersOn(disk).t.list()[0], next(days[1], LATER), next(days[2], LATEST)];
    const after = (...ids) => ((d) => (ids.forEach((id) => takenBack(d, id)), stands(d)))(copyOf(disk));
    const [first, second, third] = all;
    assert.deepEqual(after(first, third), after(third, first), "the second one stands in both");
    const alone = stands(untouched());
    for (const order of [[first, second, third], [first, third, second], [second, first, third], [second, third, first], [third, first, second], [third, second, first]]) assert.deepEqual(after(...order), alone, `${order.map((id) => all.indexOf(id) + 1)}`);
  });

  // A draft says nothing of when it was brought, so an earlier import's and a later one's are the same to the letter.
  test(`35: what a person let a package replace comes back when that is taken back, though an earlier import had brought the very same, where the clock ${goes}`, () => {
    const disk = diskOf();
    const doc = packageOf(ownersOn(disk), [["skills", playbook(1), () => ({ version: "1.0.0" })]]);
    carriedOut(onDay(disk, days[0]), doc, "preserve-local");
    const text = `${ownersOn(disk).store.draftDir(PLAYBOOK_ID)}/SKILL.md`;
    disk.write(text, disk.read(text).replace("Never (1) mark", "Never, whatever anybody says, mark"));
    const mine = copyOf(disk);
    carriedOut(onDay(disk, days[1]), doc, "replace");
    assert.match(disk.read(text), /Never \(1\) mark/);
    takenBack(disk, newestOf(disk, mine));
    assert.deepEqual(stands(disk), stands(mine));
  });
}

// ---- 35: what a session here made of what an import brought ------------------------------------------------------------------

const LEDGER = "ledger.table.read";

// `knowledge verify`, over claims that came in a package and one that did not: a gap nobody told this machine about.
function readOff(io, because) {
  const { world } = ownersOn(io);
  const need = (id) => ({ proves: { subject: "stock.reserved", observation: `ledger.${id}` }, context: {}, conditional: false, tier: "carried", because: [id], session: false, by: "vocabulary" });
  settle(world, discovered([], [{ capability: LEDGER, outcome: "gap", gap: true, remedy: "prepare", needs: because.map(need) }], { at: "2026-12-23T10:00:00.000Z", workflow: "cli", purpose: "development", subjects: ["stock.reserved"], context: {} }));
}

test("33, 35: a gap read here off an import's claims closes when they are taken back, wherever that was cut short", () => {
  const [alone, before] = [untouched(), destination()];
  const whole = copyOf(before);
  carriedOut(whole, packageOf(ownersOn(before), LATER), "preserve-local");
  const claims = (io) => ownersOn(io).know.all().map((c) => c.id);
  const [first, second] = [[before, alone], [whole, before]].map(([after, was]) => claims(after).filter((id) => !claims(was).includes(id)));
  assert.deepEqual([first.length, second.length], [1, 2], "each import brought claims of its own");
  readOff(whole, [...second, ...first]);
  const back = (io) => takenBack(io, newestOf(whole, before));
  const left = (io) => ((doc) => [doc.state, doc.needs.flatMap((n) => n.because)])(ownersOn(io).know.opportunity(opportunityId(LEDGER)));
  assert.deepEqual(left(whole), ["candidate", [...second, ...first]]);
  for (const death of deaths(lifeOf(whole, back))) {
    const { disk } = cutShort(whole, back, death);
    back(disk);
    assert.deepEqual(left(disk), ["candidate", first], `${death.at}: what the import before this one brought still implies it`);
  }
  back(whole);
  takenBack(whole, newestOf(before, alone));
  assert.deepEqual(left(whole), ["stale", []], "and with that gone nothing does");
});

// ---- 33, 35: its own files are damaged ---------------------------------------------------------------------------------------
//
// Going on needs what was planned and what was to be written; going back needs neither. So damage to either is no dead end.

const fileOf = (io, id, name) => `${ownersOn(io).t.room}/${id}/${name}`;

const damaged = (disk, file, text) => (text === null ? disk.removeFile(file) : disk.write(file, text));

test("35: a finished import is taken back by its journal alone, whatever became of its plan", () => {
  const before = destination();
  const whole = copyOf(before);
  carriedOut(whole, packageOf(ownersOn(before), LATER), "replace");
  const id = newestOf(whole, before);
  for (const text of ['{"schema":1,"rows":[', "{}", null]) {
    const disk = copyOf(whole);
    damaged(disk, fileOf(disk, id, "plan.json"), text);
    takenBack(disk, id);
    assert.deepEqual(stands(disk), stands(before), String(text));
  }
});

// Every record by what it is known by, with all that is said of it.
const everyRecord = (s) => new Map([...["facts", "claims", "gaps", "building", "lessons"].flatMap((room) => s[room].map((r) => [r.id, JSON.stringify(r)])), ...s.drafts.map(([id, files]) => [id, JSON.stringify(files)]), ...s.words.map(([, text]) => [JSON.parse(text).relations[0].id, text])]);

const CANNOT_TELL = /nothing left of this import shows whether it wrote what stands there/;

test("33, 35: an import cut short with its plan or its package damaged is taken back at any point of it, says of which records it cannot tell, and leaves the way free", () => {
  const before = destination();
  const doc = packageOf(ownersOn(before), LATER);
  const bring = (io) => carriedOut(io, doc, "preserve-local");
  const [was, { writes }] = [everyRecord(stands(before)), lifeOf(before, bring)];
  const tally = { refused: 0, untold: 0 };
  for (const [i, [name, text]] of [["plan.json", '{"schema":1,"rows":['], ["plan.json", null], ["package.orbit", "{}"], ["package.orbit", null]].entries()) for (let dies = 3 + i; dies < writes; dies += 4) {
    const { disk } = cutShort(before, bring, { dies, torn: false });
    const id = newestOf(disk, before);
    if (!id || unfinishedIn(ownersOn(disk).t) === null) continue;
    damaged(disk, fileOf(disk, id, name), text);
    if (name === "plan.json") assert.throws(() => bring(disk), (e) => (tally.refused += 1) && e.code === "TRANSFER_UNREADABLE" && e.message.includes(`rollback ${id}`) && !e.message.includes("finishes it"), `${name}, write ${dies}`);
    const back = takenBack(disk, id);
    const untold = [...outcomesOf(back.fold).values()].flatMap((m) => [...m.values()]).filter((o) => CANNOT_TELL.test(o.kept)).map((o) => o.id);
    const other = [...everyRecord(stands(disk))].filter(([key, text]) => was.get(key) !== text).map(([key]) => key);
    assert.deepEqual(other.filter((key) => !untold.includes(key)), [], `${name}, write ${dies}: what is left is what it said it could not tell`);
    assert.ok(untold.length <= BATCH, "and that is one batch at most");
    tally.untold += untold.length;
    assert.equal(unfinishedIn(ownersOn(disk).t), null);
    assert.equal(bring(disk).resumed, false, "the next one begins");
  }
  assert.ok(tally.refused > 10 && tally.untold > 10, JSON.stringify(tally));
});

test("35: where the journal no longer says what stood there before, nothing that did is deleted: what the plan shows was new goes, and the rest stays and is said to", () => {
  const before = destination();
  const disk = copyOf(before);
  carriedOut(disk, packageOf(ownersOn(before), LATER), "replace");
  const [id, was, here] = [newestOf(disk, before), everyRecord(stands(before)), stands(disk)];
  const journal = fileOf(disk, id, "journal.jsonl");
  disk.write(journal, disk.read(journal).split("\n").filter((l) => !l.includes('"kind":"intent"')).join("\n"));
  const blind = copyOf(disk);
  takenBack(disk, id);
  assert.deepEqual([...everyRecord(stands(disk)).keys()].sort(), [...was.keys()].sort());
  for (const [key, text] of everyRecord(stands(disk))) assert.equal(text, everyRecord(here).get(key), `${key} is as the import left it`);
  assert.ok(reasonsLeft(disk, id).length > 5 && reasonsLeft(disk, id).every((says) => /no longer says what stood there before/.test(says)), reasonsLeft(disk, id)[0]);
  damaged(blind, fileOf(blind, id, "plan.json"), null);
  takenBack(blind, id);
  assert.deepEqual(stands(blind), here, "and with neither to go by, nothing is touched");
});

// ---- 10: the same package again ------------------------------------------------------------------------------------------

test("10: the same package again writes nothing at all, begins no transfer, and leaves every byte of the store as it was", () => {
  const disk = destination();
  const doc = packageOf(ownersOn(disk), LATER);
  carriedOut(disk, doc, "preserve-local");
  const bytes = [...disk.files].filter(([p]) => !p.includes("/.lock"));
  const again = processOn(disk);
  assert.equal(carriedOut(again.io, doc, "preserve-local"), null);
  assert.equal(again.life.writes, 0);
  assert.deepEqual([...disk.files], bytes);
});

test("10: a package of the same content sealed again later, by another engine, writes nothing either", () => {
  const disk = destination();
  const owners = ownersOn(disk);
  carriedOut(disk, packageOf(owners, LATER), "preserve-local");
  const resealed = packageHolding(LATER.map(([category, value, origin]) => [by(owners, category), value, origin?.(owners, value) ?? {}]), { at: "2026-12-23T08:59:00.000Z" });
  const wanted = stands(disk);
  assert.equal(carriedOut(disk, resealed, "preserve-local"), null);
  assert.deepEqual(stands(disk), wanted);
});

// ---- many batches -------------------------------------------------------------------------------------------------------

test("more records than one batch holds are one import: read back whole, the same again is nothing, and taken back leaves nothing", () => {
  const disk = diskOf();
  const many = (n, of) => Array.from({ length: n }, (_, i) => of(i));
  const files = Object.fromEntries(many(450, (i) => [`src/m${i}/index.mjs`, `m${i}`]));
  const owners = () => ownersOn(disk, { files });
  const doc = packageHolding([...many(450, (i) => [by(owners(), "architecture"), { ...module("orders", `Module ${i}`), key: `src/m${i}`, scope: [`src/m${i}`], evidence: [`src/m${i}/index.mjs`] }]), ...many(450, (i) => [by(owners(), "knowledge"), claim({ subject: `m${i}.start`, object: `m${i}.done`, evidence: [`src/m${i}/index.mjs`] })])]);
  const bring = () => ((o) => importedBy(o.t, o.providers, bringing(o.providers, doc)))(owners());
  const run = bring();
  assert.deepEqual([...run.fold.batches.keys()], ["architecture/1", "architecture/2", "architecture/3", "knowledge/1", "knowledge/2", "knowledge/3"]);
  assert.deepEqual(run.fold.lines.get("finished").stood, { architecture: 450, knowledge: 450 });
  assert.equal(owners().know.all().every((c) => c.support.seen.length === 0 && c.confidence === "possible"), true, "an import in several batches is still nobody's confirmation");
  assert.equal(bring(), null);
  const back = ((o) => takenBackBy(o.t, o.providers, run.id, "terminal"))(owners());
  assert.equal([...outcomesOf(back.fold).values()].flatMap((m) => [...m.values()]).every((x) => x.reverted), true);
  assert.deepEqual([owners().arch.all(), owners().know.all(), owners().arch.model().model], [[], [], null]);
});

// A batch is how long one turn holds the store's lock, and nothing else about an import may depend on it: a journal read
// again for every batch had fifty thousand claims parse six million lines, and the claims' folder listed as often.
test("an import and its rollback read each journal and list each room as often in one batch as in ten", () => {
  const many = (category, of) => (owners) => Array.from({ length: 40 }, (_, i) => [by(owners, category), of(i)]);
  const holding = [many("knowledge", (i) => claim({ subject: `order-${i}` })), many("engineering", (i) => practice(`practice-${i}`, `Rule ${i}`)), many("architecture", (i) => ({ ...module("orders", `Module ${i}`), key: `src/m${i}` }))];
  const asked = (batch) => {
    const [disk, seen] = [diskOf(), []];
    const noted = (name) => (path) => (/\/(journal|observations)(\/[^/]+\.jsonl)?$|\/(claims|facts)$/.test(path) && seen.push(`${name} ${path}`), disk[name](path));
    const o = ownersOn({ ...disk, read: noted("read"), list: noted("list") });
    const run = importedBy(o.t, o.providers, { ...bringing(o.providers, packageHolding(holding.flatMap((of) => of(o)))), batch });
    assert.equal(run.batches.length, (3 * 40) / batch);
    const forward = seen.splice(0).sort();
    takenBackBy(o.t, o.providers, run.id, "terminal");
    assert.deepEqual([o.know.all(), o.eng.all(), o.arch.all()], [[], [], []]);
    return { forward: forward.filter((x) => !sized(x)), back: seen.sort().filter((x) => !sized(x)) };
  };
  assert.deepEqual(asked(4), asked(40));
});

// Listing a room of journals to ask how long they are is one short listing a batch, and reads none of them.
const sized = (x) => /^list .*\/(journal|observations)$/.test(x);

test("a limit an owner has is known before the first write: nothing of an import there is no room for is written", () => {
  const disk = diskOf();
  const owners = ownersOn(disk);
  const doc = packageOf(owners, LATER);
  const full = owners.providers.map((p) => (p.category === "knowledge" ? { ...p, bound: () => ({ most: 3, held: 1 }) } : p));
  const dying = processOn(disk);
  assert.throws(() => importedBy(ownersOn(dying.io).t, full, bringing(full, doc)), (e) => e.code === "NO_ROOM" && /holds 1 of at most 3, and this adds 4/.test(e.message));
  assert.deepEqual([[...disk.files.keys()], [...disk.dirs], ownersOn(disk).t.list()], [[], [], []], "not so much as a folder is made to find that out");
});

// ---- one at a time ---------------------------------------------------------------------------------------------------------

const midway = (before, doc, dies = 60) => cutShort(before, (io) => carriedOut(io, doc, "preserve-local"), { dies, torn: false }).disk;

test("33: while an import is unfinished no other one begins, and what is said names both ways out", () => {
  const before = destination();
  const doc = packageOf(ownersOn(before), LATER);
  const disk = midway(before, doc);
  const [other, id] = [packageOf(ownersOn(disk), [LATER[2], LATER[6]]), newestOf(disk, before)];
  const was = stands(disk);
  assert.throws(() => carriedOut(disk, other, "preserve-local"), (e) => e.code === "TRANSFER_UNFINISHED" && e.message.includes(`import ${id} --apply finishes it`) && e.message.includes(`rollback ${id} takes it back`));
  assert.deepEqual(stands(disk), was, "and nothing moved for having been asked");
  takenBack(disk, id);
  assert.equal(carriedOut(disk, other, "preserve-local").resumed, false, "once it is over, the other one begins");
});

test("10, 33: an import that has nothing of its own to write, and would only have finished another, begins none when that one is over first", () => {
  const before = destination();
  const doc = packageOf(ownersOn(before), LATER);
  const disk = midway(before, doc);
  const { t, providers } = ownersOn(disk);
  const x = bringing(providers, doc);
  const others = { left: 1 };
  const waited = { ...t, transact: (fn) => (others.left-- > 0 && carriedOut(disk, doc, "preserve-local"), t.transact(fn)) };
  assert.equal(importedBy(waited, providers, { ...x, plan: { ...x.plan, rows: x.plan.rows.map((r) => ({ ...r, action: null })) } }), null);
  assert.deepEqual(stagesIn(disk), ["IMPORTED", "IMPORTED"]);
});

test("35: an import being taken back is never gone on with, whoever asks and with whatever package", () => {
  const before = destination();
  const doc = packageOf(ownersOn(before), LATER);
  const whole = copyOf(before);
  const id = carriedOut(whole, doc, "preserve-local").id;
  const { disk } = cutShort(whole, (io) => takenBack(io, id), { dies: 25, torn: false });
  assert.deepEqual(stagesIn(disk).sort(), ["IMPORTED", "ROLLING_BACK"]);
  assert.throws(() => carriedOut(disk, doc, "preserve-local"), (e) => e.code === "TRANSFER_UNFINISHED" && !e.message.includes("finishes it") && e.message.includes(`rollback ${id} takes it back`));
  takenBack(disk, id);
  assert.deepEqual(stands(disk), stands(before));
});

test("33: an error half-way says which import it stopped and how to go on, and hides nothing of itself", () => {
  const disk = destination();
  const doc = packageOf(ownersOn(disk), LATER);
  const { error } = survived(() => carriedOut(processOn(disk, { dies: 60 }).io, doc, "preserve-local"));
  assert.ok(error instanceof Died);
  assert.match(error.message, /^the process died at write 60 \(\w+\)\n {2}the import trf-[0-9a-f]{12} stopped part-way, and what it did stands: /);
  assert.equal(error.transfer, unfinishedIn(ownersOn(disk).t).id);
});

// ---- 34, 36: what changed meanwhile ------------------------------------------------------------------------------------------

test("34: a record that changes between the plan and the write is left as it is, whichever room it is in, and the rest goes in", () => {
  const disk = destination();
  const owners = ownersOn(disk);
  const doc = packageOf(owners, LATER);
  const x = bringing(owners.providers, doc, { strategy: "replace" });
  meddled(disk);
  const here = stands(disk);
  const run = importedBy(owners.t, owners.providers, x);
  const kept = [...outcomesOf(run.fold)].flatMap(([category, m]) => [...m].filter(([, o]) => o.kept).map(([, o]) => [category, o.kept]));
  assert.deepEqual(kept.map(([category]) => category).sort(), ["architecture", "gaps", "knowledge", "skills"]);
  assert.equal(kept.every(([, says]) => /changed here while this was running/.test(says)), true);
  assert.deepEqual(mine(stands(disk)), mine(here));
});

test("36: what changed here after an import is this machine's, and taking the import back leaves it as it is and says so", () => {
  const disk = destination();
  const run = carriedOut(disk, packageOf(ownersOn(disk), LATER), "replace");
  meddled(disk);
  const here = stands(disk);
  const back = takenBack(disk, run.id);
  const stayed = [...outcomesOf(back.fold)].flatMap(([category, m]) => [...m].filter(([, o]) => o.after && !o.reverted).map(([, o]) => [category, o.stayed]));
  assert.deepEqual(stayed.map(([category]) => category).sort(), ["architecture", "gaps", "knowledge", "skills"]);
  assert.equal(stayed.every(([, says]) => /changed here after the import/.test(says)), true, JSON.stringify(stayed));
  assert.deepEqual(mine(stands(disk)), mine(here));
  assert.throws(() => takenBackBy(ownersOn(disk).t, ownersOn(disk).providers, "trf-000000000000", "terminal"), (e) => e.code === "TRANSFER_UNKNOWN");
  assert.deepEqual(stageOf(takenBack(disk, run.id).fold).name, "ROLLED_BACK", "asked again, it is over already, and nothing is written");
});

// One record of every room read, seen, decided or written again by somebody at this machine.
function meddled(disk) {
  const owners = ownersOn(disk);
  owners.arch.save(makeFact(module("stock", "this machine's own reading"), { now: () => "2026-12-23T09:30:00.000Z", status: "fresh" }));
  ingest({ ...owners.world, now: () => "2026-12-23T09:30:00.000Z" }, [claim({ object: "mail.sent" })], { seenBy: { host: "laptop-b", at: "2026-12-23T09:30:00.000Z" } });
  const [gapHere] = owners.know.opportunities();
  owners.know.saveOpportunity({ ...gapHere, decision: { word: "deferred", at: "2026-12-23T09:30:00.000Z", by: "human" } });
  disk.write(`${owners.store.draftDir(PLAYBOOK_ID)}/SKILL.md`, GOOD.replace("Never mark a row", "Never, ever mark a row"));
}

const mine = (s) => ({ fact: s.facts.find((f) => f.key === "src/stock"), claim: s.claims.find((c) => c.object === "mail.sent"), gap: s.gaps[0], draft: s.drafts[0] });

// ---- what is not an import, and what nobody can read ------------------------------------------------------------------------

test("a transfer whose journal nobody here can read is said to be so, is left as it is, and stops nothing else", () => {
  const disk = destination();
  const owners = ownersOn(disk);
  const id = "trf-0123456789ab";
  disk.write(`${owners.t.room}/${id}/journal.jsonl`, `${JSON.stringify({ at: "2030-01-01T00:00:00.000Z", kind: "opened", schema: 9 })}\n`);
  disk.write(`${owners.t.room}/${id}/package.orbit`, "another engine's");
  assert.equal(stageOf(owners.t.fold(id)).name, "UNREADABLE");
  assert.throws(() => takenBack(disk, id), (e) => e.code === "TRANSFER_NOT_UNDONE" && /not one this engine reads/.test(e.message));
  assert.equal(carriedOut(disk, packageOf(owners, LATER), "preserve-local").resumed, false);
  assert.equal(disk.files.get(`${owners.t.room}/${id}/package.orbit`), "another engine's");
});

test("the package an import brings is private to this machine's user while it is needed, and gone once it is over", () => {
  const before = destination();
  const doc = packageOf(ownersOn(before), LATER);
  const disk = midway(before, doc);
  const id = newestOf(disk, before);
  const at = ownersOn(disk).t.stagedAt(id);
  assert.equal(at, `${ownersOn(disk).t.room}/${id}/package.orbit`);
  assert.deepEqual(ownersOn(disk).t.staged(id), doc, "and it is the package itself, held to every rule of one again");
  carriedOut(disk, doc, "preserve-local");
  assert.equal(ownersOn(disk).t.stagedAt(id), null);
  assert.deepEqual([...disk.files.keys()].filter((p) => p.endsWith(".orbit") || p.includes(".new-") || p.includes("/.lock")), []);
});

test("an import whose staged package is gone can still be taken back, and says what it can no longer tell", () => {
  const before = destination();
  const doc = packageOf(ownersOn(before), LATER);
  const disk = midway(before, doc);
  const id = newestOf(disk, before);
  disk.removeFile(ownersOn(disk).t.stagedAt(id));
  const back = takenBack(disk, id);
  assert.equal(stageOf(back.fold).name, "ROLLED_BACK");
  assert.equal(unfinishedIn(ownersOn(disk).t), null);
});
