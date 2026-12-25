// WHAT A DISK DOES TO AN IMPORT, and to one being taken back (0.7.0, ADR 0066): it loses what it was not asked to keep when
// the power goes, or has no room left -- at EVERY write there is, one after another. Scenarios 33 and 35.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Blocked } from "../src/errors.mjs";
import { claimId } from "../src/knowledge/model.mjs";
import { leastFirst } from "../src/portable.mjs";
import { outcomesOf, placeOf } from "../src/transfer/journal.mjs";
import { blockedBy } from "../src/transfer/machine.mjs";
import { powerCut, rememberedFrom } from "./fakes/power.mjs";
import { LATER, LATEST, astray, carriedOut, claim, cutShort, damaged, destination, everyRecord, fileOf, gap, lifeOf, newestOf, packageOf, stagesIn, stands, survived, takenBack, untouched } from "./fakes/transfer-rounds.mjs";
import { asked, commandWorld, copyOf, fullOn, later, ownersOn, processOn } from "./fakes/transfer-world.mjs";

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
    const disk = rememberedFrom(copyOf(start));
    survived(() => run(processOn(disk, { dies }).io));
    const left = powerCut(disk, 1000 + dies);
    later(left);
    yield { left, over: dies > writes, says: `the power went at write ${dies} of ${writes}` };
  }
}

// The first import there ever is makes the room every other one finds there.
const ARRIVES = [
  { strategy: "merge", at: "where others have been", before: destination() },
  { strategy: "replace", at: "where others have been", before: destination() },
  { strategy: "replace", at: "the first one there", before: untouched() },
];

for (const { strategy, at, before } of ARRIVES) {
  const doc = packageOf(ownersOn(before), [...LATER, NEW_GAP]);
  const bring = (io) => carriedOut(io, doc, strategy);
  const whole = copyOf(before);
  bring(whole);
  const [was, wanted] = [stands(before), stands(whole)];

  test(`33, 35: \`${strategy}\`, ${at}: the power goes at any write at all, or right after the last: run again it ends where an import that was never cut short does, and taken back it leaves every room as it was found`, () => {
    for (const { left, over, says } of cuts(before, bring)) {
      if (over) assert.deepEqual([...new Set(stagesIn(left))], ["IMPORTED"], `${says}: what was said to be over is`);
      const back = copyOf(left);
      const { error } = survived(() => bring(left));
      assert.equal(error, undefined, `${says}: ${error?.stack}`);
      assert.deepEqual(stands(left), wanted, says);
      const begun = newestOf(back, before);
      if (begun) takenBack(back, begun);
      assert.deepEqual(stands(back), was, `${says}, taken back`);
    }
  });

  test(`33, 35: \`${strategy}\`, ${at}: the power goes at any write at all of taking it back, or right after the last: taken back again, it leaves every room as it was found`, () => {
    const halfWay = cutShort(before, bring, { dies: Math.floor(lifeOf(before, bring).writes / 2), torn: false }).disk;
    for (const [start, of] of [[whole, "a finished import"], [halfWay, "one that stopped half way"]]) {
      const begun = newestOf(start, before);
      for (const { left, over, says } of cuts(start, (io) => takenBack(io, begun))) {
        if (over) assert.equal(stagesIn(left).filter((s) => s === "ROLLED_BACK").length, 1, `${of}, ${says}: what was said to be over is`);
        const { error } = survived(() => takenBack(left, begun));
        assert.equal(error, undefined, `${of}, ${says}: ${error?.stack}`);
        assert.deepEqual(stands(left), was, `${of}, ${says}`);
      }
    }
  });
}

// The imports that are new there, in the order they were begun -- or the other way round, for every other seed.
function inTurn(io, before, seed = 1) {
  const { t } = ownersOn(io);
  const came = t.list().filter((id) => !ownersOn(before).t.exists(id)).sort(leastFirst((id) => placeOf(id, t.fold(id))));
  return seed % 2 ? came : came.reverse();
}

// A process that is killed leaves all it wrote, sure of it or not, and the next one goes on from there: on the strength of a
// line, or of the very name of the transfer, that would be gone with the power, while what it wrote itself stands. So the
// first is killed at each thing it was about to make sure of.
for (const { strategy, at, before } of ARRIVES) {
  const doc = packageOf(ownersOn(before), [...LATER, NEW_GAP]);
  const other = packageOf(ownersOn(before), LATEST);
  const bring = (io) => carriedOut(io, doc, strategy);
  const back = (io, seed) => inTurn(io, before, seed).forEach((id) => takenBack(io, id));
  const whole = copyOf(before);
  bring(whole);
  const [was, wanted] = [stands(before), stands(whole)];
  const PAIRS = [
    { says: "an import, and another session finishes it", start: before, killed: bring, goesOn: bring, then: [[bring, wanted], [back, was]] },
    { says: "an import, and another session takes it back", start: before, killed: bring, goesOn: back, then: [[back, was]] },
    { says: "an import, and another session brings in another package once it is over", start: before, killed: bring, goesOn: (io) => survived(() => carriedOut(io, other, strategy)), then: [[back, was]] },
    { says: "a rollback, and another session finishes it", start: whole, killed: back, goesOn: back, then: [[back, was]] },
  ];

  const outcomes = (disk, then, says) => {
    for (let seed = 1; seed <= 6; seed += 1) for (const [does, ends] of then) {
      const left = powerCut(disk, seed);
      later(left);
      does(left, seed);
      assert.deepEqual(stands(left), ends, `${says}, seed ${seed}`);
    }
  };

  const goneOnWith = (start, killed, dies, goesOn) => {
    const disk = rememberedFrom(copyOf(start));
    survived(() => killed(processOn(disk, { dies }).io));
    later(disk);
    goesOn(disk);
    return disk;
  };

  for (const { says, start, killed, goesOn, then } of PAIRS) {
    test(`33, 35: \`${strategy}\`, ${at}: a session is killed before it could make sure of what it wrote, in ${says}. Then the power goes, and nothing is left that no transfer knows of`, () => {
      const { flushes } = lifeOf(start, killed);
      assert.ok(flushes.length > 5, `${flushes.length} of them`);
      for (const dies of flushes) outcomes(goneOnWith(start, killed, dies, goesOn), then, `killed at write ${dies}`);
    });
  }

  // What stood under a record is in the line that announces its batch, and nowhere else once it is written over.
  test(`33, 35: \`${strategy}\`, ${at}: a session is killed as it announces what it is about to write, and the power goes while the next one writes that: what stood there can still be put back`, () => {
    const { appends, flushes } = lifeOf(before, bring);
    const announcing = flushes.filter((n) => appends.includes(n - 1));
    assert.ok(announcing.length > 5, `${announcing.length} of them`);
    for (const dies of announcing) for (const nth of [0, 1, 2]) {
      const putInPlace = (disk) => ((cut) => survived(() => bring(processOn(disk, { dies: cut }).io)))((lifeOf(disk, bring).renames[nth] ?? 0) + 1);
      outcomes(goneOnWith(before, bring, dies, putInPlace), [[back, was]], `killed at write ${dies}, and the power went once the next one had put ${nth + 1} in place`);
    }
  });
}

for (const strategy of ["merge", "replace"]) {
  const before = destination();
  const doc = packageOf(ownersOn(before), [...LATER, NEW_GAP]);
  const bring = (io) => carriedOut(io, doc, strategy);
  const whole = copyOf(before);
  bring(whole);
  const [was, wanted, id] = [stands(before), stands(whole), newestOf(whole, before)];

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

  // Where an owner's own journal has lost the line for a record, the owner takes the line before it for a write still to be
  // done and does it: the rollback finds what stood there before, and says the import never wrote that one. Then the power
  // goes again, and what the owner had just done is lost with it.
  test(`33, 35: \`${strategy}\`, the power goes during the import and once more after it was taken back: what comes back is taken out again, whatever was said of it meanwhile`, () => {
    const never = new Set();
    for (let dies = 2; dies <= lifeOf(before, bring).writes; dies += 1) {
      const { disk } = cutShort(before, bring, { dies, torn: false });
      const begun = newestOf(disk, before);
      if (!begun) continue;
      lostTheirEnds(disk, before);
      const left = copyOf(disk);
      takenBack(disk, begun);
      outcomesOf(ownersOn(disk).t.fold(begun)).forEach((records) => records.forEach((o) => o.kept && never.add(o.kept)));
      cameBack(disk, left);
      takenBack(disk, begun);
      assert.deepEqual(stands(disk), was, `the power went at write ${dies}, and again`);
    }
    assert.ok(never.has("the import stopped before it wrote this one"), "of some of them that had been said");
  });
}

// What the owners' own journals gained is gone, and the records those lines were written for stand.
function lostTheirEnds(disk, before) {
  for (const path of [...disk.files.keys()].filter((p) => /\/(journal|observations)\/[^/]+\.jsonl$/.test(p))) damaged(disk, path, before.read(path) ?? null);
}

// Every record is as it was at the cut before this one. The place of a draft is flushed where one is swapped, and what a
// transfer's own journal says of its end is too.
function cameBack(disk, left) {
  for (const [path, text] of left.files) if (path.endsWith(".json") && !/\/(transfers|generated-skills)\//.test(path)) disk.write(path, text);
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
