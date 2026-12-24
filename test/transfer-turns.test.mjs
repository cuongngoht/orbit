// A SESSION THAT IS HELD UP IN THE MIDDLE OF A TRANSFER, and what the others did meanwhile (0.7.0, ADR 0066). A closed
// laptop, a stopped process, a disk that answers after a minute: the lock such a session holds is taken for a dead one's,
// and another goes on where it stood -- or somebody records a word of their own. When it wakes, what it had decided is
// about a store that is not there any more. Scenarios 33 to 36.
//
// It is put to sleep right before every look at whose turn it is, one after another: the last moment at which it can still
// find out, so there nothing at all may be lost. Between such a look and the one call it is for nobody can find out
// anything, and it is put to sleep there too: what that may cost is the one record it had in hand, and nothing where an
// owner keeps a journal of its own.
import assert from "node:assert/strict";
import { test } from "node:test";
import { makeFact } from "../src/architecture/model.mjs";
import { decided } from "../src/knowledge/opportunities.mjs";
import { tombstoneFor } from "../src/learn/forget.mjs";
import { makeLesson } from "../src/learn/lesson.mjs";
import { put } from "../src/skill-factory/lifecycle.mjs";
import { TurnLost } from "../src/store/lock.mjs";
import { outcomesOf } from "../src/transfer/journal.mjs";
import { GOOD, PLAYBOOK_ID } from "./fakes/playbook.mjs";
import { LATER, astray, by, carriedOut, cutShort, destination, everyRecord, lifeOf, module, newestOf, packageOf, reasonsLeft, recordedHere, stagesIn, stands, survived, takenBack } from "./fakes/transfer-rounds.mjs";
import { asked, commandWorld, copyOf, dozingOn, later, ownersOn, processOn, sleepyOn } from "./fakes/transfer-world.mjs";

const AT = "2026-12-24T00:00:00.000Z";

const before = destination();
const doc = packageOf(ownersOn(before), LATER);
const bringing = (strategy) => (io) => carriedOut(io, doc, strategy);

// ---- what a person and a session here say meanwhile ---------------------------------------------------------------------

// Of every kind of record the package speaks of, one is recorded here, each by the door it really goes by.
function ownWord(io) {
  const { arch, know, learn, store } = ownersOn(io);
  arch.saveAll(["stock", "orders"].map((name) => makeFact(module(name, `what this machine reads in ${name} itself`), { now: () => AT, status: "fresh" })));
  recordedHere(io);
  know.transact(() => know.opportunities().filter((d) => d.state === "candidate").forEach((d) => know.saveOpportunity(decided(d, "accept", { at: AT, workflow: "cli" }))));
  learn.transact(() => learn.save(makeLesson({ kind: "said", family: "notes", topic: "orbit-ui-feedback", about: "case:place-order", key: "Seed the ledger first", statement: "Seed the ledger first", applies: ["anything touching case:place-order"], notWhen: ["a word of this machine's own"], state: "validated" }, { now: () => AT, host: "laptop-b" })));
  put(store, { id: PLAYBOOK_ID, name: "SKILL.md", text: GOOD.replace("Never mark a row", "Never, ever mark a row") });
}

// Every record of a store as it says itself, but of a gap only what a person decided about it: an import may add reasons
// to one, and never touches that.
const said = (disk) => ((s) => new Map([...[...everyRecord(s)].filter(([id]) => !id.startsWith("opp-")), ...s.gaps.map((g) => [g.id, JSON.stringify(g.decided)])]))(stands(disk));

const differing = (had, has) => [...new Set([...had.keys(), ...has.keys()])].filter((id) => had.get(id) !== has.get(id));

const OWN = ((disk) => (ownWord(disk), differing(said(before), said(disk))))(copyOf(before));

const ownWords = (disk) => new Map([...said(disk)].filter(([id]) => OWN.includes(id)));

test("what this machine says meanwhile is of every room an import writes a record to", () => {
  const s = ((disk) => (ownWord(disk), stands(disk)))(copyOf(before));
  assert.deepEqual([s.facts, s.claims, s.gaps, s.building, s.lessons].map((rows) => rows.some((r) => OWN.includes(r.id))), [true, true, true, true, true]);
  assert.ok(OWN.includes(PLAYBOOK_ID));
});

// Every record that still says it came in this package, but for those an account names: left alone as it was brought in, or
// left here as it was taken back.
function unnamed(disk) {
  const { t } = ownersOn(disk);
  const named = t.list().flatMap((id) => [...outcomesOf(t.fold(id)).values()].flatMap((m) => [...m].filter(([, o]) => o.kept ?? o.stayed).map(([record]) => record)));
  return [...everyRecord(stands(disk))].filter(([id, record]) => record.includes(doc.packageId) && !named.includes(id)).map(([id]) => id);
}

// A transfer is opened, finished and taken back once each, however many sessions went on with it.
const saidTwice = (disk) => ((t) => t.list().flatMap((id) => ((kinds) => kinds.filter((kind, i) => ["opened", "finished", "rolled-back"].includes(kind) && kinds.indexOf(kind) < i))(linesOf(disk, t, id))))(ownersOn(disk).t);

const linesOf = (disk, t, id) => disk.read(`${t.room}/${id}/journal.jsonl`).split("\n").filter(Boolean).map((line) => JSON.parse(line).kind);

// ---- asleep while it can still find out ---------------------------------------------------------------------------------

function looksOf(disk, run) {
  const { io, life } = dozingOn(copyOf(disk), { at: 0 });
  run(io);
  return life.looks;
}

// One session asleep over a copy of a disk, by whichever of the two it is put to sleep with, while `meanwhile` happens in
// another one. What the others did has to have worked, and the one that woke ends, or says whose turn it was; and what it
// was only making for itself it has cleared away.
function asleep(on, run, meanwhile, sleeper) {
  const [disk, others] = [copyOf(on), {}];
  const goesOn = () => (later(disk), Object.assign(others, survived(() => meanwhile(disk, () => processOn(disk).io))));
  const { value, error } = survived(() => run(sleeper(disk, goesOn)));
  assert.equal(others.error, undefined, others.error?.stack);
  assert.ok(!error || /another session/.test(error.message), error?.stack);
  assert.deepEqual([...disk.files.keys(), ...disk.dirs].filter((path) => path.includes("/.new-")), []);
  return { disk, met: others.value, run: value };
}

const dozing = (at) => (disk, run) => dozingOn(disk, { at, run }).io;

const sleeping = (at) => (disk, run) => sleepyOn(disk, { at, run });

// 1, 2, 3 … `most`, each with what a failure is to be known by.
const each = (most, does) => Array.from({ length: most }, (_, i) => i + 1).forEach((at) => does(at));

const imported = (strategy) => ((disk) => ({ disk, id: bringing(strategy)(disk).id }))(copyOf(before));

const ANOTHER_DAY = "2026-12-25T09:00:00.000Z";

for (const strategy of ["preserve-local", "merge", "replace"]) {
  const bring = bringing(strategy);
  test(`34, 36: \`${strategy}\`, asleep before any look at whose turn it is while a session here says otherwise: every word of its own stands, and stands when the import is taken back`, () => {
    each(looksOf(before, bring), (at) => {
      const { disk, met } = asleep(before, bring, (x, io) => (ownWord(io()), ownWords(x)), dozing(at));
      assert.deepEqual(ownWords(disk), met, `asleep at look ${at}`);
      assert.deepEqual(astray(disk), [], `asleep at look ${at}`);
      const id = newestOf(disk, before);
      if (id) takenBack(disk, id);
      assert.deepEqual([ownWords(disk), unnamed(disk), saidTwice(disk)], [met, [], []], `asleep at look ${at}, and taken back`);
    });
  });

  test(`35, 36: \`${strategy}\`, a rollback asleep before any look at whose turn it is while a session here says otherwise takes none of it away`, () => {
    const { disk: whole, id } = imported(strategy);
    const back = (io) => takenBack(io, id);
    each(looksOf(whole, back), (at) => {
      const { disk, met } = asleep(whole, back, (x, io) => (ownWord(io()), ownWords(x)), dozing(at));
      assert.deepEqual(ownWords(disk), met, `asleep at look ${at}`);
      assert.deepEqual([unnamed(disk), saidTwice(disk)], [[], []], `asleep at look ${at}`);
    });
  });

  test(`33, 34: \`${strategy}\`, an import asleep before any look at whose turn it is while another session finishes it ends as that one left it, and says nothing twice`, () => {
    each(looksOf(before, bring), (at) => {
      const { disk, met } = asleep(before, bring, (x, io) => (bring(io()), stands(x)), dozing(at));
      assert.deepEqual([stands(disk), stagesIn(disk).slice(1), saidTwice(disk)], [met, ["IMPORTED"], []], `asleep at look ${at}`);
    });
  });

  test(`35: \`${strategy}\`, a rollback asleep before any look at whose turn it is while another session finishes it and brings the same package in again takes nothing of that`, () => {
    const { disk: whole, id } = imported(strategy);
    const back = (io) => takenBack(io, id);
    each(looksOf(whole, back), (at) => {
      const { disk, met } = asleep(whole, back, (x, io) => (back(io()), bring({ ...io(), now: () => ANOTHER_DAY }), stands(x)), dozing(at));
      assert.deepEqual(stands(disk), met, `asleep at look ${at}`);
    });
  });

  test(`34, 35: \`${strategy}\`, an import asleep before any look at whose turn it is while another session takes it back and brings the same package in again changes nothing of that`, () => {
    each(looksOf(before, bring), (at) => {
      const { disk, met } = asleep(before, bring, (x, io) => (((id) => id && takenBack(io(), id))(newestOf(x, before)), bring({ ...io(), now: () => ANOTHER_DAY }), stands(x)), dozing(at));
      assert.deepEqual(stands(disk), met, `asleep at look ${at}`);
    });
  });
}

test("36: whatever this machine said while a rollback was asleep is named as what it did not take back", () => {
  const { disk: whole, id } = imported("replace");
  const { disk } = asleep(whole, (io) => takenBack(io, id), (x, io) => ownWord(io()), dozing(2));
  const stayed = [...outcomesOf(ownersOn(disk).t.fold(id))].flatMap(([category, m]) => [...m.values()].filter((o) => o.stayed).map(() => category));
  assert.deepEqual([...new Set(stayed)].sort(), ["architecture", "engineering", "gaps", "knowledge", "lessons", "skills"]);
  assert.equal(reasonsLeft(disk, id).every((says) => /changed here after the import/.test(says)), true);
});

// ---- asleep in the one instant after it has looked ----------------------------------------------------------------------

// The two owners whose records are the end of a journal: what a session here said is its last word, and is put back.
const KEEPS_A_JOURNAL = /^(k|eng)-/;

test("34, 35: asleep in the very instant after it has looked, an import costs at most the one record it had in hand, and never one its owner keeps a journal of; and all of it can be taken back", () => {
  const bring = bringing("replace");
  const lost = [];
  each(lifeOf(before, bring).writes, (at) => {
    const { disk, met } = asleep(before, bring, (x, io) => (ownWord(io()), ownWords(x)), sleeping(at));
    lost.push(met ? differing(met, ownWords(disk)) : []);
    assert.deepEqual(astray(disk), [], `asleep at write ${at}`);
    const id = newestOf(disk, before);
    if (id) takenBack(disk, id);
    assert.deepEqual(unnamed(disk), [], `asleep at write ${at}, and taken back`);
  });
  assert.equal(Math.max(...lost.map((ids) => ids.length)), 1, "this is all it is: a call that was asked for, and made too late");
  assert.deepEqual(lost.flat().filter((id) => KEEPS_A_JOURNAL.test(id)), []);
});

// What somebody here has written on goes on saying where it came from: a gap they decided, a draft they wrote text into.
const WRITTEN_ON = /"decided":\{|Never, ever mark a row/;

test("34, 35: what it writes in that instant, into an import that another session has finished without it, is known for the import's own and can be taken back", () => {
  const bring = bringing("replace");
  each(lifeOf(before, bring).writes, (at) => {
    const { disk } = asleep(before, bring, (x, io) => (ownWord(io()), bring(io())), sleeping(at));
    for (const id of ownersOn(disk).t.list().filter((x) => !ownersOn(before).t.exists(x)).reverse()) takenBack(disk, id);
    const stayed = [...everyRecord(stands(disk))].filter(([, record]) => record.includes(doc.packageId) && !WRITTEN_ON.test(record)).map(([id]) => id);
    assert.deepEqual(stayed, [], `asleep at write ${at}`);
  });
});

test("35: asleep in the very instant after it has looked, a rollback costs an import that brought the same package in again at most one record", () => {
  const { disk: whole, id } = imported("replace");
  const back = (io) => takenBack(io, id);
  const lost = [];
  each(lifeOf(whole, back).writes, (at) => {
    const { disk, met } = asleep(whole, back, (x, io) => (back(io()), bringing("replace")({ ...io(), now: () => ANOTHER_DAY }), everyRecord(stands(x))), sleeping(at));
    lost.push(met ? differing(met, everyRecord(stands(disk))) : []);
  });
  assert.equal(Math.max(...lost.map((ids) => ids.length)), 1);
  assert.deepEqual(lost.flat().filter((id) => KEEPS_A_JOURNAL.test(id)), []);
});

// ---- the question itself ------------------------------------------------------------------------------------------------

test("34: every owner asks whose turn it is once it has its own, and writes nothing where that is another session's", () => {
  const { disk: whole, id } = imported("replace");
  const fold = ownersOn(whole).t.fold(id);
  const run = carriedOut(copyOf(before), doc, "replace");
  const lost = { ...run.by, still: () => { throw new TurnLost("another session took its turn"); } };
  for (const { provider, steps } of run.batches) {
    const back = steps.map((s) => ({ ...s, ...outcomesOf(fold).get(provider.category).get(s.id) }));
    for (const [disk, does] of [[copyOf(before), (p) => p.apply(steps, lost)], [copyOf(whole), (p) => p.revert(back, lost)]]) {
      const was = stands(disk);
      assert.throws(() => does(by(ownersOn(disk), provider.category)), TurnLost, provider.category);
      assert.deepEqual(stands(disk), was, provider.category);
    }
  }
});

// Whoever is held up in the middle of an owner's own turn has asked for the transfer's already. So nobody goes by what
// stands in a room before that one has come to its end: it would write a whole batch after somebody had looked.
test("34, 35: where another session looks at what stands in an owner's room, one held up in the middle of writing there writes nothing more", () => {
  const run = carriedOut(copyOf(before), doc, "replace");
  for (const { provider, steps } of run.batches) {
    const disk = copyOf(before);
    const looks = () => (later(disk), by(ownersOn(processOn(disk).io), provider.category).recover(steps.map((s) => s.id)));
    const owner = by(ownersOn(dozingOn(disk, { at: 1, run: looks }).io), provider.category);
    const was = stands(disk);
    assert.throws(() => owner.apply(steps, { ...run.by, still: () => {} }), TurnLost, provider.category);
    assert.deepEqual(stands(disk), was, provider.category);
  }
});

// ---- what a person forgot meanwhile -------------------------------------------------------------------------------------

// The two ways it is said that a lesson the package holds is not here: left alone, where the import had yet to say what
// became of it, and taken away since, where it had said already that it had brought it.
const NOT_HERE = [/LEFT ALONE +Learned lessons: 1\n/, /Learned lessons: 2 added, 1 refreshed — [12] read back, and the rest was changed or taken away here since\n/];

test("33: a lesson a person forgot after an import had brought it, and before that import was finished, stays forgotten, and what the import came to says that it is not here", async () => {
  const bring = bringing("preserve-local");
  const ids = stands(((disk) => (bring(disk), disk))(copyOf(before))).lessons.map((l) => l.id).filter((id) => !ownersOn(before).learn.find(id));
  const met = [];
  for (const dies of lifeOf(before, bring).appends) {
    const { disk } = cutShort(before, bring, { dies, torn: false });
    const { learn } = ownersOn(disk);
    const here = ids.filter((id) => learn.find(id));
    learn.transact(() => here.forEach((id) => (learn.addTombstone(tombstoneFor(learn.find(id), { scope: "evidence" })), learn.remove(id))));
    bring(disk);
    assert.deepEqual(here.filter((id) => ownersOn(disk).learn.find(id)), [], `killed at write ${dies}`);
    if (here.length) met.push((await asked(commandWorld(disk), "status", newestOf(disk, before))).says);
  }
  assert.deepEqual(met.filter((says) => !NOT_HERE.some((r) => r.test(says))), []);
  assert.deepEqual(NOT_HERE.map((r) => met.some((says) => r.test(says))), [true, true]);
});
