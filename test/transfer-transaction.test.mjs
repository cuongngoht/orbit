// AN IMPORT CUT SHORT ANYWHERE is finished by running it again, or taken back as if it had never been (0.7.0, ADR 0066).
// Not asked of a few chosen places: a process is killed at EVERY write an import makes, one after another, and the next
// one finds the disk as it was left -- its locks still held, its line half written. Scenarios 10 and 33 to 37.
//
// What the disk itself does to one is test/transfer-disk.test.mjs, and several of them are test/transfer-order.test.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { makeFact } from "../src/architecture/model.mjs";
import { Blocked } from "../src/errors.mjs";
import { ingest } from "../src/knowledge/ingest.mjs";
import { claimId } from "../src/knowledge/model.mjs";
import { discovered, opportunityId, settle } from "../src/knowledge/opportunities.mjs";
import { TurnLost } from "../src/store/lock.mjs";
import { accountOf } from "../src/transfer/account.mjs";
import { importedBy, takenBackBy, unfinishedIn } from "../src/transfer/apply.mjs";
import { outcomesOf, stageOf } from "../src/transfer/journal.mjs";
import { GOOD, PLAYBOOK_ID } from "./fakes/playbook.mjs";
import { bringing } from "./fakes/transfer.mjs";
import { BATCH, LATER, LATEST, astray, by, carriedOut, claim, cutAtItsEnd, cutShort, damaged, deaths, destination, everyRecord, fileOf, lifeOf, module, newestOf, packageOf, practice, reasonsLeft, recordedHere, seen, stagesIn, stands, survived, takenBack, untouched, unsaid } from "./fakes/transfer-rounds.mjs";
import { Died, asked, copyOf, diskOf, later, ownersOn, packageHolding, processOn, sleepyOn, systemError } from "./fakes/transfer-world.mjs";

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

  // What it puts in place when it wakes it takes out again itself, unless it is killed before it comes to that: then a
  // record stands that the journal says was taken back, or was never written.
  const MEANWHILE = {
    "finishes the import and takes it back": (disk) => (survived(() => bring(processOn(disk).io)), takenBack(disk, newestOf(disk, before))),
    "takes back what there is of it, and is killed before it can say so": (disk) => ((id) => id && cutAtItsEnd(disk, (io) => takenBack(io, id)))(newestOf(disk, before)),
  };

  for (const [meanwhile, does] of Object.entries(MEANWHILE)) {
    test(`33, 34, 35: \`${strategy}\`, asleep while another session ${meanwhile}, and killed right after it has put one more record in its place: taken back once more, nothing of it stays`, () => {
      const tally = { stood: 0 };
      for (const n of lifeOf(before, bring).renames) {
        const disk = copyOf(before);
        const sleeps = sleepyOn(disk, { at: n, run: () => (later(disk), does(disk)) });
        survived(() => bring(processOn(sleeps, { dies: n + 1 }).io));
        later(disk);
        tally.stood += JSON.stringify(stands(disk)) === JSON.stringify(was) ? 0 : 1;
        for (const id of ownersOn(disk).t.list().filter((x) => !ownersOn(before).t.exists(x)).reverse()) takenBack(disk, id);
        assert.deepEqual(stands(disk), was, `asleep at write ${n}`);
      }
      assert.ok(tally.stood > 5, `something of it did stand again ${tally.stood} time(s)`);
    });
  }

  test(`35: \`${strategy}\`, what was taken back no longer stands as the import left it, whichever owner is asked`, () => {
    const disk = copyOf(before);
    const run = bring(disk);
    const asked = run.batches.map(({ provider, steps }) => [provider.category, steps.map((s) => ({ ...s, image: outcomesOf(run.fold).get(provider.category).get(s.id).image }))]);
    const standing = () => asked.flatMap(([category, steps]) => by(ownersOn(disk), category).verify(steps, run.by).filter((v) => v.stands).map((v) => v.id));
    assert.equal(standing().length, asked.flatMap(([, steps]) => steps).length);
    takenBack(disk, run.id);
    assert.deepEqual(standing(), []);
  });

  // What a gone import left is told from what a session here wrote by this and by nothing else (src/transfer/beneath.mjs).
  test(`35: \`${strategy}\`, whatever an import writes names the package it came in, whichever room it is in`, () => {
    const disk = copyOf(before);
    const run = bring(disk);
    for (const [category, records] of outcomesOf(run.fold)) {
      const wrote = [...records.values()].filter((o) => o.after && !o.found).map((o) => o.id);
      assert.ok(wrote.length || (category === "skills" && strategy !== "replace"), category);
      for (const { id, image } of by(ownersOn(disk), category).images(wrote)) assert.ok(JSON.stringify(image).includes(run.by.package), `${category} ${id}`);
    }
  });
}

test("34: an import whose name on the disk cannot be made sure of is as if it had not been begun, unless another session has finished it meanwhile", () => {
  const before = destination();
  const doc = packageOf(ownersOn(before), LATER);
  const { room } = ownersOn(before).t;
  const fails = (disk, meanwhile) => ({ ...disk, flush: (path) => { if (path !== room) return disk.flush(path); meanwhile(); throw systemError("ENOSPC", "fsync", path); } });
  const [alone, shared] = [copyOf(before), copyOf(before)];
  assert.equal(survived(() => carriedOut(fails(alone, () => {}), doc, "merge")).error.code, "ENOSPC");
  assert.deepEqual([...alone.files].sort(), [...before.files].sort());
  assert.ok(survived(() => carriedOut(fails(shared, () => (later(shared), carriedOut(processOn(shared).io, doc, "merge"))), doc, "merge")).error instanceof TurnLost);
  assert.deepEqual(stagesIn(shared), ["IMPORTED", "IMPORTED"]);
  takenBack(shared, newestOf(shared, before));
  assert.deepEqual(stands(shared), stands(before));
});

// ---- 35: what a session here made of what an import brought ------------------------------------------------------------------

const [LEDGER, VIEW] = ["ledger.table.read", "stock.view.watch"];

// `knowledge verify`, over claims that came in a package and one that did not: a gap nobody told this machine about.
function readOff(io, capability, because) {
  const { world } = ownersOn(io);
  const need = (id) => ({ proves: { subject: "stock.reserved", observation: `ledger.${id}` }, context: {}, conditional: false, tier: "carried", because: [id], session: false, by: "vocabulary" });
  settle(world, discovered([], [{ capability, outcome: "gap", gap: true, remedy: "prepare", needs: because.map(need) }], { at: "2026-12-23T10:00:00.000Z", workflow: "cli", purpose: "development", subjects: ["stock.reserved"], context: {} }));
}

// One rests on claims of two imports, and the other on what the later of them said `watches` means, for a claim of this
// machine's own. Both are this machine's, so no rollback has any part in them: it says of each that a run has to look again.
test("33, 35: a gap found here off what imports had brought stays as it was found, and the rollback it lost a reason by names it, wherever that was cut short", () => {
  const [alone, before] = [untouched(), destination()];
  const ours = claim({ subject: "stock.reserved", relation: "watches", object: "stock.view", evidence: ["src/stock/reserve.mjs"] });
  ingest(ownersOn(before).world, [ours], { seenBy: { host: "laptop-b", at: "2026-12-21T00:00:00.000Z" } });
  const whole = copyOf(before);
  carriedOut(whole, packageOf(ownersOn(before), LATER), "preserve-local");
  const claims = (io) => ownersOn(io).know.all().map((c) => c.id).filter((id) => id !== claimId(ours));
  const [first, second] = [[before, alone], [whole, before]].map(([after, was]) => claims(after).filter((id) => !claims(was).includes(id)));
  assert.deepEqual([first.length, second.length], [2, 2], "each import brought claims of its own");
  readOff(whole, LEDGER, [...second, ...first]);
  readOff(whole, VIEW, [claimId(ours)]);
  const [earlier, later] = [newestOf(before, alone), newestOf(whole, before)];
  const back = (io) => takenBack(io, later);
  const found = (io) => [LEDGER, VIEW].map((capability) => ownersOn(io).know.opportunity(opportunityId(capability)));
  const told = (io, id) => accountOf({ ...ownersOn(io), files: io }, id);
  const named = (io, id) => told(io, id).foundSince.flatMap((c) => c.records.map((r) => r.label)).sort();
  const stageOn = (io, id) => told(io, id).stage;
  const was = found(whole);
  assert.deepEqual([was.map((d) => d.state), named(whole, later)], [["candidate", "candidate"], []], "of what is in force nothing is gone");
  for (const death of deaths(lifeOf(whole, back))) {
    const { disk } = cutShort(whole, back, death);
    assert.deepEqual(named(disk, later), stageOn(disk, later) === "ROLLED_BACK" ? [LEDGER, VIEW] : [], `${death.at}: it has to be over first`);
    back(disk);
    assert.deepEqual([found(disk), named(disk, later), named(disk, earlier)], [was, [LEDGER, VIEW], []], death.at);
  }
  back(whole);
  takenBack(whole, earlier);
  assert.deepEqual([found(whole), named(whole, later), named(whole, earlier)], [was, [LEDGER, VIEW], [LEDGER]], "each of the two took a reason of the one with it");
});

// ---- 33, 35: its own files are damaged ---------------------------------------------------------------------------------------
//
// Going on needs what was planned and what was to be written; going back needs neither. So damage to either is no dead end.

test("35: a finished import is taken back by its journal alone, whatever became of its plan", () => {
  const before = destination();
  const whole = copyOf(before);
  carriedOut(whole, packageOf(ownersOn(before), LATER), "replace");
  const id = newestOf(whole, before);
  for (const text of ['{"schema":1,"rows":[', "{}", '{"schema":1,"rows":[null]}', null]) {
    const disk = copyOf(whole);
    damaged(disk, fileOf(disk, id, "plan.json"), text);
    takenBack(disk, id);
    assert.deepEqual(stands(disk), stands(before), String(text));
  }
});

const CANNOT_TELL = /nothing left of this import showed whether it wrote what stood there/;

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
  unsaid(disk, id, "intent");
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
  const full = owners.providers.map((p) => (p.category === "knowledge" ? { ...p, bound: () => ({ most: 4, held: 1 }) } : p));
  const dying = processOn(disk);
  assert.throws(() => importedBy(ownersOn(dying.io).t, full, bringing(full, doc)), (e) => e.code === "NO_ROOM" && /holds 1 of at most 4, and this adds 5/.test(e.message));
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
  // A session that slept through its lock wakes, and ends that import at the very moment this one has found it.
  const { t, providers } = ownersOn(copyOf(disk));
  const waking = { ...t, whole: (open) => (t.append(open, "finished", { stood: {} }), t.unstage(open), t.whole(open)) };
  assert.throws(() => importedBy(waking, providers, bringing(providers, other)), (e) => e instanceof Blocked && /^another session is moving .* try again in a moment$/.test(e.message));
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
  assert.match(error.message, /^the process died at write \d+ \(\w+\)\n {2}the import trf-[0-9a-f]{12} stopped part-way, and what it did stands: /);
  // What makes it stop may be what keeps its journal from being read back: nothing of it is then said to be lost.
  const [again, gone] = [destination(), { yet: false }];
  const unreadable = { ...again, append: (path, text) => { if (gone.yet ||= text.includes('"kind":"done"')) throw systemError("EIO", "write", path); again.append(path, text); }, bytes: (path) => { if (gone.yet) throw systemError("EIO", "read", path); return again.bytes(path); } };
  const { error: worse } = survived(() => carriedOut(unreadable, doc, "preserve-local"));
  assert.match(worse.message, /\n {2}the import (trf-[0-9a-f]{12}) stopped part-way, and what it did stands: [^\n]* import \1 --apply finishes it, as it was planned then, [^\n]* rollback \1 takes it back$/);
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
  assert.equal(kept.every(([, says]) => /no longer what this was planned on/.test(says)), true);
  assert.deepEqual(mine(stands(disk)), mine(here));
});

test("36: what changed here after an import is this machine's, and taking the import back leaves it as it is and says so", () => {
  const disk = destination();
  const run = carriedOut(disk, packageOf(ownersOn(disk), LATER), "replace");
  meddled(disk);
  const here = stands(disk);
  const back = takenBack(disk, run.id);
  const stayed = [...outcomesOf(back.fold)].flatMap(([category, m]) => [...m].filter(([, o]) => o.after && !o.found && !o.reverted).map(([, o]) => [category, o.stayed]));
  assert.deepEqual(stayed.map(([category]) => category).sort(), ["architecture", "gaps", "knowledge", "skills"]);
  assert.equal(stayed.every(([, says]) => /changed here after the import/.test(says)), true, JSON.stringify(stayed));
  assert.deepEqual(mine(stands(disk)), mine(here));
  assert.throws(() => takenBackBy(ownersOn(disk).t, ownersOn(disk).providers, "trf-000000000000", "terminal"), (e) => e.code === "TRANSFER_UNKNOWN");
  assert.deepEqual(stageOf(takenBack(disk, run.id).fold).name, "ROLLED_BACK", "asked again, it is over already, and nothing is written");
});

// Nothing here ever takes a record of these rooms away, but that somebody forgets a lesson, or registers a draft. So
// one that is gone is an accident, and what the import had put it in the place of is nowhere but in its journal.
const A_RECORD = /\/(architecture\/facts|engineering\/facts|claims|opportunities|vocabulary|lessons)\/[^/]+\.(json|md)$/;

function replacedWhole() {
  const before = destination();
  const disk = copyOf(before);
  const { id } = carriedOut(disk, packageOf(ownersOn(before), LATER), "replace");
  const files = [...disk.files.keys()].filter((file) => A_RECORD.test(file) && disk.read(file) !== before.read(file));
  return { before, disk, id, files, over: files.filter((file) => before.exists(file)) };
}

test("35: where nothing stands any more, what the import had replaced comes back, whichever room it is in", () => {
  const { before, disk, id, files, over } = replacedWhole();
  assert.deepEqual([...new Set(over.map((file) => file.match(A_RECORD)[1]))].sort(), ["architecture/facts", "claims", "engineering/facts", "lessons", "opportunities", "vocabulary"]);
  const LOST = { gone: (x, file) => x.removeFile(file), empty: (x, file) => x.write(file, "") };
  for (const file of files) for (const [how, loses] of Object.entries(LOST)) {
    const x = copyOf(disk);
    loses(x, file);
    takenBack(x, id);
    assert.deepEqual([stands(x), reasonsLeft(x, id)], [stands(before), []], `${file} was ${how}`);
  }
  const x = copyOf(disk);
  x.remove(ownersOn(x).store.draftDir(PLAYBOOK_ID));
  takenBack(x, id);
  assert.deepEqual([stands(x), reasonsLeft(x, id)], [stands(before), []], "and a playbook's draft, which nobody registered");
});

test("35: taken back once more, what had been put back and is gone since comes back again, a playbook's draft that nobody registered with the rest", () => {
  const { before, disk, id, over } = replacedWhole();
  takenBack(disk, id);
  for (const file of over) {
    const x = copyOf(disk);
    x.removeFile(file);
    takenBack(x, id);
    assert.deepEqual(stands(x), stands(before), file);
  }
  disk.remove(ownersOn(disk).store.draftDir(PLAYBOOK_ID));
  takenBack(disk, id);
  assert.deepEqual(stands(disk), stands(before));
});

// The process dies in the middle of a batch, and before anybody takes the import back what stood there before it is
// lost as well: whether the import had come to that record is then told by nothing at all.
test("33, 35: where nothing stands any more and the journal does not say what became of a record, what stood there before the import comes back too", () => {
  const before = destination();
  const bring = (io) => carriedOut(io, packageOf(ownersOn(before), LATER), "replace");
  const begunOver = (x, id) => [...outcomesOf(ownersOn(x).t.fold(id))].flatMap(([category, m]) => [...m.values()].filter((o) => !o.settled && o.image).map((o) => ({ category, id: o.id })));
  const loses = (x, one) => (one.category === "skills" ? x.remove(ownersOn(x).store.draftDir(one.id)) : [...x.files.keys()].filter((file) => A_RECORD.test(file) && file.includes(one.id)).forEach((file) => x.removeFile(file)));
  const lost = [];
  for (const death of deaths(lifeOf(before, bring))) {
    const { disk } = cutShort(before, bring, death);
    const id = newestOf(disk, before);
    for (const one of id ? begunOver(disk, id) : []) {
      const x = copyOf(disk);
      loses(x, one);
      takenBack(x, id);
      assert.deepEqual([stands(x), reasonsLeft(x, id)], [stands(before), []], `${death.at}, and ${one.category} ${one.id} is gone`);
      lost.push(one.category);
    }
  }
  assert.deepEqual([...new Set(lost)].sort(), ["architecture", "engineering", "gaps", "knowledge", "lessons", "skills", "vocabulary"]);
});

test("35: where nothing stands any more and the line that said what did is lost too, nothing is put back, and that is what is said of it", () => {
  const before = destination();
  const bring = (io) => carriedOut(io, packageOf(ownersOn(before), LATER), "replace");
  const [stock] = ownersOn(before).arch.all().filter((f) => f.key === "src/stock");
  const file = [...before.files.keys()].find((path) => A_RECORD.test(path) && path.includes(stock.id));
  const opens = [...deaths(lifeOf(before, bring))].map((death) => cutShort(before, bring, death).disk).filter((x) => newestOf(x, before) && ownersOn(x).arch.find(stock.id).statement !== stock.statement);
  const [disk, id] = [opens[0], newestOf(opens[0], before)];
  const journal = fileOf(disk, id, "journal.jsonl");
  disk.write(journal, disk.read(journal).split("\n").filter((line) => !line.includes(stock.id)).join("\n"));
  disk.removeFile(file);
  const { kept, after } = outcomesOf(takenBack(disk, id).fold).get("architecture").get(stock.id);
  assert.deepEqual([after, disk.exists(file)], [null, false]);
  assert.match(kept, /no longer says what stood there before, and nothing is put back that nobody knows/);
});

// Between the line that says what the import is about to do and its doing it, somebody here writes the record again:
// that one is left alone. That it is gone later is nothing the import had any part in, however often it is taken back.
test("36: a record the import had left alone, and that is gone since, is no matter of its rollback", () => {
  const before = destination();
  const doc = packageOf(ownersOn(before), LATER);
  const again = (disk) => ownersOn(disk).arch.save(makeFact(module("stock", "read here in that very moment"), { now: () => "2026-12-23T09:30:00.000Z", status: "fresh" }));
  const { writes } = lifeOf(before, (io) => carriedOut(io, doc, "replace"));
  const met = [];
  for (let n = 1; n <= writes; n += 1) {
    const disk = copyOf(before);
    const { value } = survived(() => carriedOut(sleepyOn(disk, { at: n, run: () => again(disk) }), doc, "replace"));
    const [fact] = ownersOn(disk).arch.all().filter((f) => f.key === "src/stock");
    const outcome = value && outcomesOf(value.fold).get("architecture").get(fact.id);
    if (!outcome?.kept || !outcome.image) continue;
    ownersOn(disk).arch.remove(fact.id);
    for (const _once of ["taken back", "and once more"]) takenBack(disk, value.id);
    met.push(ownersOn(disk).arch.find(fact.id));
  }
  assert.ok(met.length > 0 && met.every((fact) => fact === null), JSON.stringify(met));
});

// A room that keeps a journal of its own puts such a record right from that before anything else is done in it, as it
// does whenever something is recorded here.
const MENDS = ["claims", "engineering/facts"];

test("36: a record nobody can read is left to the last byte when the import is taken back, and said to be, whether anything stood there before or not -- where no journal of its owner's says what it was", () => {
  const { before, disk, id, files } = replacedWhole();
  for (const file of files) {
    const x = copyOf(disk);
    x.write(file, "{ not json");
    const { error } = survived(() => takenBack(x, id));
    const [room, why] = [file.match(A_RECORD)[1], reasonsLeft(x, id)];
    if (MENDS.includes(room)) assert.deepEqual([error, stands(x), why], [undefined, stands(before), []], file);
    else assert.deepEqual([error, x.read(file), why.length, /could not be read, so it was left exactly as it was/.test(why[0])], [undefined, "{ not json", 1, true], `${file}: ${why}`);
    if (!MENDS.includes(room)) continue;
    const bare = copyOf(disk);
    bare.write(file, "{ not json");
    [...bare.files.keys()].filter((path) => /\/(knowledge|engineering)\/.+\.jsonl$/.test(path)).forEach((path) => bare.removeFile(path));
    takenBack(bare, id);
    assert.deepEqual([bare.read(file), reasonsLeft(bare, id).filter((says) => /could not be read/.test(says)).length], ["{ not json", 1], `${file}, and no journal to put it right from`);
  }
});

test("36: what nobody can read is told from what is not there by every owner that is asked what stands, and from what an import writes", () => {
  const { before, disk, files } = replacedWhole();
  const run = carriedOut(copyOf(before), packageOf(ownersOn(before), LATER), "replace");
  const steps = run.batches.flatMap(({ provider, steps: all }) => all.map((s) => ({ category: provider.category, step: { ...s, image: outcomesOf(run.fold).get(provider.category).get(s.id).image } })));
  const told = (x, { category, step }) => survived(() => by(ownersOn(x), category).verify([step], run.by)[0]);
  for (const file of files) {
    const one = steps.find(({ step }) => file.includes(step.id));
    const [lost, hurt] = [copyOf(disk), copyOf(disk)];
    lost.removeFile(file);
    hurt.write(file, "{ not json");
    assert.deepEqual(told(lost, one).value, { id: one.step.id, revision: null, stands: false }, file);
    const { value } = told(hurt, one);
    assert.ok(value.revision !== null && value.stands === false, `${file}: ${JSON.stringify(value)}`);
  }
});

test("33, 36: a new record that nobody can read, in a batch the process died in, is never said to be one that was not written", () => {
  const before = destination();
  const bring = (io) => carriedOut(io, packageOf(ownersOn(before), LATER), "replace");
  const written = (x) => [...x.files.keys()].filter((file) => /\/(architecture\/facts|lessons)\/[^/]+\.(json|md)$/.test(file) && !before.exists(file));
  const said = [];
  for (const death of deaths(lifeOf(before, bring))) {
    const { disk } = cutShort(before, bring, death);
    const id = newestOf(disk, before);
    const open = id ? [...outcomesOf(ownersOn(disk).t.fold(id)).values()].flatMap((m) => [...m.values()]).filter((o) => !o.settled).map((o) => o.id) : [];
    for (const file of written(disk).filter((path) => open.some((x) => path.includes(x)))) {
      const x = copyOf(disk);
      x.write(file, "{ not json");
      const { kept } = [...outcomesOf(takenBack(x, id).fold).values()].flatMap((m) => [...m.values()]).find((o) => file.includes(o.id));
      assert.match(kept, /what stood there was not as this import writes it/, `${death.at}: ${file}`);
      assert.equal(x.read(file), "{ not json");
      said.push(file.split("/").at(-2));
    }
  }
  assert.deepEqual([...new Set(said)].sort(), ["facts", "lessons"]);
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
  const at = fileOf(disk, id, "package.orbit");
  assert.equal(disk.exists(at), true);
  assert.deepEqual(ownersOn(disk).t.staged(id), doc, "and it is the package itself, held to every rule of one again");
  carriedOut(disk, doc, "preserve-local");
  assert.equal(disk.exists(at), false);
  assert.deepEqual([...disk.files.keys()].filter((p) => p.endsWith(".orbit") || p.includes(".new-") || p.includes("/.lock")), []);
});

test("an import whose staged package is gone can still be taken back, and says what it can no longer tell", () => {
  const before = destination();
  const doc = packageOf(ownersOn(before), LATER);
  const disk = midway(before, doc);
  const id = newestOf(disk, before);
  damaged(disk, fileOf(disk, id, "package.orbit"), null);
  const back = takenBack(disk, id);
  assert.equal(stageOf(back.fold).name, "ROLLED_BACK");
  assert.equal(unfinishedIn(ownersOn(disk).t), null);
});
