// SEVERAL IMPORTS OF THE SAME RECORDS, and what stands after any of them is taken back, whichever comes first (0.7.0, ADR
// 0066). First as a model a reader can check by eye, over histories drawn by lot; then the cases it was drawn from, over
// every room and what each import says of itself. Scenarios 33, 35 and 36.
import assert from "node:assert/strict";
import { test } from "node:test";
import { makeFact } from "../src/architecture/model.mjs";
import { Refused } from "../src/errors.mjs";
import { ingest as practised } from "../src/engineering/ingest.mjs";
import { ingest } from "../src/knowledge/ingest.mjs";
import { claimId } from "../src/knowledge/model.mjs";
import { tombstoneFor } from "../src/learn/forget.mjs";
import { makeLesson } from "../src/learn/lesson.mjs";
import { arrivingDraft, draftOf } from "../src/skill-factory/lifecycle.mjs";
import { accountOf } from "../src/transfer/account.mjs";
import { importedBy, takenBackBy, unfinishedIn } from "../src/transfer/apply.mjs";
import { foldOf, grown, outcomesOf, stageOf } from "../src/transfer/journal.mjs";
import { GOOD, PLAYBOOK_ID, manifestFor } from "./fakes/playbook.mjs";
import { bringing } from "./fakes/transfer.mjs";
import { LATER, LATEST, astray, carriedOut, cutShort, deaths, destination, fileOf, lifeOf, newestOf, packageOf, playbook, reasonsLeft, stands, survived, takenBack, unsaid, untouched } from "./fakes/transfer-rounds.mjs";
import { asked, commandWorld, copyOf, diskOf, later, ownersOn, packageHolding, processOn, registered, restored, sleepyOn } from "./fakes/transfer-world.mjs";

// ---- a model of it -------------------------------------------------------------------------------------------------------
//
// A record is a pile of what was written there, one on another, and taking an import back takes ITS layer out of the pile,
// wherever in it that lies. What stands is what lies on top.
//
//   found there        an import that finds what another had brought, and brings the very same, writes nothing: the layer is
//                      both of theirs from then on, and goes with the last of them. What somebody here wrote is nobody else's
//   written here       lies on top; what somebody had written here themselves, and wrote over, is nowhere any more
//   deleted by hand    an import's layer lies there still, with nothing in it. A word of somebody's own goes with its layer,
//                      and the one beneath it was as good as gone already: neither leaves a trace that anything could tell by
//   decided here       a draft was registered, a lesson forgotten: that is the end of the pile, and nothing that lay in it
//                      ever stands again
//
// The packages here say one of three things of the same records, so what one of them wrote comes round again and again:
// that is where comparing what stands with what stood once stops telling whose it is.

const HASH = "a".repeat(64);

// One record of each category, and three things a package may say of it.
const WORDS = ["is counted", "is kept", "is held"];

const says = {
  vocabulary: (word) => ({ id: "watches", role: "observation", cardinality: "many", doc: `what ${word}` }),
  architecture: (word) => ({ kind: "module", key: "src/stock", statement: `Stock ${word}`, scope: ["src/stock"], evidence: ["src/stock/reserve.mjs"], source: "repository", confidence: "certain" }),
  knowledge: (word) => ({ subject: "order.place", relation: "causes", object: "stock.reserved", context: {}, evidence: ["src/orders/place.mjs"], source: "repository", strength: "observed", because: `why it ${word}` }),
  gaps: (word) => ({ capability: "stock.view.read", needs: [{ subject: "order.place", consequence: "stock.reserved", observation: `view.${word.split(" ")[1]}`, context: {}, conditional: false, because: [claimId(says.knowledge(word))], by: "claim" }] }),
  skills: (word) => ({ manifest: { ...manifestFor(), engine: ">=0.6.0" }, files: [{ name: "SKILL.md", text: GOOD.replace("Never mark a row", `Never (${word}) mark a row`) }] }),
  engineering: (word) => ({ kind: "convention", key: "one-operation-one-file", statement: `Each operation ${word}`, scope: ["src/orders"], evidence: ["src/orders/place.mjs"], source: "repository", strength: "observed", unknowns: [] }),
  lessons: (word) => ({ kind: "said", family: "notes", topic: "orbit-ui-feedback", about: "case:place-order", key: "Seed the ledger first", statement: "Seed the ledger first", applies: ["anything touching case:place-order"], notWhen: [word] }),
};

const READ_FROM = { architecture: { scopes: { "src/stock": HASH } }, knowledge: { scopes: { "src/orders/place.mjs": HASH } }, engineering: { scopes: { "src/orders": HASH } }, skills: { version: "1.0.0" } };

const CATEGORIES = Object.keys(says);

// The words of a project come with its claims, and nobody asks for them alone.
const ASKED = CATEGORIES.filter((c) => c !== "vocabulary");

// What somebody here does to the same record, in the way its owner is told. A word of one's own is another record, and a
// gap changes with what is read of it. A draft that is there already keeps its manifest, a package's mark with it: only
// what it says is written again.
const written = {
  architecture: (o, word, at) => o.arch.save(makeFact(says.architecture(word), { now: () => at, status: "fresh" })),
  knowledge: (o, word, at) => ingest({ ...o.world, now: () => at }, [says.knowledge(word)], { seenBy: { host: "laptop-b", at } }),
  skills: (o, word, at, disk) => arrivingDraft({ ...says.skills(word), from: undefined }).files.filter((f) => f.name === "SKILL.md" || draftOf(o.store, PLAYBOOK_ID) === null).forEach((f) => disk.write(`${o.store.draftDir(PLAYBOOK_ID)}/${f.name}`, f.text)),
  engineering: (o, word, at) => practised(o.building, [says.engineering(word)], { seenBy: { host: "laptop-b", at } }),
  lessons: (o, word, at) => o.learn.save(makeLesson({ ...says.lessons(word), state: "validated" }, { now: () => at, host: "laptop-b" })),
};

// Where the files of a record lie, for whoever takes them away by hand. The two owners that keep a journal of what they
// recorded write such a one again, so of theirs none ever goes that way.
const lies = {
  vocabulary: (o) => `${o.know.paths.vocabulary}/`,
  architecture: (o, id) => `${o.arch.paths.facts}/${id}.json`,
  gaps: (o, id) => `${o.know.paths.opportunities}/${id}.json`,
  skills: (o, id) => `${o.store.draftDir(id)}/`,
  lessons: (o, id) => `${o.learn.paths.lessons}/${id}.md`,
};

// What somebody here decides about one, and what it goes by from then on.
const decided = {
  skills: (o, id) => registered(o, id),
  lessons: (o, id) => { o.learn.addTombstone(tombstoneFor(o.learn.find(id))); o.learn.remove(id); },
};

const providerOf = (o, category) => o.providers.find((p) => p.category === category);

// The same numbers on every machine that runs this.
const drawn = (seed) => () => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed / 2147483648);

function machine(seed) {
  const [disk, random] = [diskOf(), drawn(seed)];
  const o = ownersOn(disk);
  const packages = WORDS.map((word) => packageHolding(CATEGORIES.map((c) => [providerOf(o, c), says[c](word), READ_FROM[c] ?? {}])));
  const ids = Object.fromEntries(CATEGORIES.map((c) => [c, packages[0].categories[c].entries[0].id]));
  return { disk, random, pick: (list) => list[Math.floor(random() * list.length)], clock: () => `2026-12-${10 + Math.floor(random() * 9)}T09:00:00.000Z`, packages, ids, piles: Object.fromEntries(CATEGORIES.map((c) => [c, []])), imports: [], open: null, emptied: 0, told: [] };
}

// Its clock goes back and forth as it likes: nothing is decided by it.
const ownersNow = (m) => ((now) => ownersOn({ ...m.disk, now: () => now }))(m.clock());

const standing = (m) => ((o) => Object.fromEntries(CATEGORIES.map((c) => [c, providerOf(o, c).images([m.ids[c]])[0].revision])))(ownersOn(m.disk));

const HERE = Object.freeze({ gone: false });

const isMine = (layer) => layer?.by.includes(HERE) ?? false;

const lying = (pile) => ((left) => left.filter((layer, i) => !isMine(layer) || !isMine(left[i + 1])))(pile.filter((layer) => layer.by.some((by) => !by.gone)));

const top = (pile) => lying(pile).at(-1)?.revision ?? null;

const withoutMine = (pile) => (isMine(pile.at(-1)) ? pile.slice(0, -1) : pile);

const emptied = (pile) => ((left) => [...left.slice(0, -1), ...left.slice(-1).map((layer) => ({ ...layer, revision: null }))])(withoutMine(lying(pile)));

// What an act wrote, laid on the pile of each record it changed; `says` is which package's words those are.
function laid(m, by, act, says = null) {
  const before = standing(m);
  act();
  const after = standing(m);
  for (const c of CATEGORIES.filter((x) => after[x] !== before[x])) m.piles[c].push({ by: [by], revision: after[c], says });
}

// An import that finds the very same there shares the layer it lies in. A playbook is here already where it is registered
// too, and the draft beside that one is another.
function shares(m, by, nth, rows) {
  const same = rows.filter((r) => r.state === "IDENTICAL").map((r) => [r.category, lying(m.piles[r.category]).at(-1)]);
  for (const [, layer] of same.filter(([c, on]) => on && !isMine(on) && (c !== "skills" || on.says === nth))) layer.by.push(by);
}

// What is done to it, each act on its own.
function brings(m, nth, strategy, only) {
  const [o, by] = [ownersNow(m), { id: null, gone: false }];
  const x = bringing(o.providers, m.packages[nth], { strategy, only });
  laid(m, by, () => { by.id = importedBy(o.t, o.providers, x)?.id ?? null; }, nth);
  if (by.id) (m.imports.push(by), shares(m, by, nth, x.plan.rows));
  m.told.push(`${by.id ? `import ${m.imports.length}` : "nothing"} of package ${nth + 1} (${strategy}: ${only.join(", ")})`);
}

function writes(m, category, word = `is ours ${m.told.length}`) {
  laid(m, HERE, () => written[category](ownersOn(m.disk), word, "2026-12-19T09:00:00.000Z", m.disk));
  m.told.push(`here: ${category}`);
}

function deletes(m, category) {
  const at = lies[category](ownersOn(m.disk), m.ids[category]);
  if (standing(m)[category] === null) return;
  [...m.disk.files.keys()].filter((path) => path.startsWith(at)).forEach((path) => m.disk.removeFile(path));
  m.piles[category] = emptied(m.piles[category]);
  m.told.push(`deleted by hand: ${category}`);
  m.emptied = m.told.length;
}

function decides(m, category) {
  if (standing(m)[category] === null) return;
  const { error } = survived(() => decided[category](ownersNow(m), m.ids[category]));
  assert.ok(!error || error instanceof Refused, error?.stack);
  if (standing(m)[category] !== null) return;
  m.piles[category] = [];
  m.told.push(`decided here: ${category}`);
}

function back(m, by) {
  const o = ownersOn(m.disk);
  takenBackBy(o.t, o.providers, by.id, "terminal");
  Object.assign(by, { gone: true, over: by.over ?? m.told.length });
  m.open = null;
  m.told.push(`rollback ${m.imports.indexOf(by) + 1}`);
}

// From here on it can only be finished, and what is done to a record meanwhile is done to one that may be back already.
function backCutShort(m, by, dies) {
  survived(() => ((o) => takenBackBy(o.t, o.providers, by.id, "terminal"))(ownersOn(processOn(m.disk, { dies }).io)));
  later(m.disk);
  by.gone = true;
  m.open = by;
  m.told.push(`rollback ${m.imports.indexOf(by) + 1} (killed at write ${dies})`);
}

const writesOf = (m, by) => lifeOf(m.disk, (io) => ((o) => takenBackBy(o.t, o.providers, by.id, "terminal"))(ownersOn(io))).writes;

// And drawn by lot. One that is over is taken back once more now and then -- not where a file was deleted by hand since: it
// looks as if the power had gone before what was put back was on the disk, which is what going back once more is there for.
const some = (m, list) => list.filter(() => m.random() < 0.8);

const canGo = (m) => m.imports.filter((by) => !by.gone || by.over >= m.emptied);

const undoing = (m, does) => ((left) => left.length && does(m.pick(left)))(canGo(m));

const ACTS = [
  { until: 0.36, act: (m) => (m.open ? back(m, m.open) : brings(m, m.pick([0, 1, 2]), m.pick(["replace", "replace", "merge", "preserve-local"]), some(m, ASKED))) },
  { until: 0.5, act: (m) => writes(m, m.pick(Object.keys(written))) },
  { until: 0.6, act: (m) => m.open || deletes(m, m.pick(Object.keys(lies))) },
  { until: 0.7, act: (m) => decides(m, m.pick(Object.keys(decided))) },
  { until: 0.78, act: (m) => m.open || undoing(m, (by) => backCutShort(m, by, 1 + Math.floor(m.random() * writesOf(m, by)))) },
  { until: 1, act: (m) => (m.open ? back(m, m.open) : undoing(m, (by) => back(m, by))) },
];

const held = (m, seed) => m.open || assert.deepEqual(standing(m), Object.fromEntries(CATEGORIES.map((c) => [c, top(m.piles[c])])), `seed ${seed}: ${m.told.join(" · ")}`);

// The same machine once more, for whoever wants to know what would have come of it another way.
function twin(m) {
  const theirs = new Map(m.imports.map((by) => [by, { ...by }]));
  const pileOf = (pile) => pile.map((layer) => ({ ...layer, by: layer.by.map((by) => theirs.get(by) ?? by) }));
  return { ...m, disk: copyOf(m.disk), told: [...m.told], imports: [...theirs.values()], piles: Object.fromEntries(CATEGORIES.map((c) => [c, pileOf(m.piles[c])])) };
}

// What the account of each import says is here still of all it had written, and why.
function accounts(m) {
  const { t, providers } = ownersOn(m.disk);
  const wrote = (id, c) => (r) => !outcomesOf(t.fold(id)).get(c.category).get(r.id).found;
  return m.imports.map(({ id }) => accountOf({ t, providers, files: m.disk }, id).came.flatMap((c) => [...c.passed, ...c.stayed].filter(wrote(id, c)).map((r) => [r.id, r.why])));
}

function allBack(m, order, seed) {
  for (const n of order) {
    back(m, m.imports[n]);
    held(m, seed);
  }
  return accounts(m);
}

const shuffled = (m, list) => list.map((x) => [m.random(), x]).sort((a, b) => a[0] - b[0]).map(([, x]) => x);

test("33, 35, 36: whatever was brought here, changed, deleted or decided here and taken back again, in any order, what stands is what lies on top, and what is said of it the same", () => {
  for (let seed = 1; seed <= 150; seed += 1) {
    const m = machine(seed);
    for (let n = 0; n < 9; n += 1) {
      const drew = m.random();
      ACTS.find((a) => drew < a.until).act(m);
      held(m, seed);
    }
    if (m.open) back(m, m.open);
    const order = shuffled(m, [...m.imports.keys()].filter((n) => !m.imports[n].gone));
    const other = twin(m);
    const said = allBack(m, order, seed);
    assert.deepEqual(said, allBack(other, order.toReversed(), seed), `seed ${seed}: ${m.told.join(" · ")}`);
    assert.doesNotMatch(JSON.stringify(said), /it was left to/, `seed ${seed}: all of them are gone, ${m.told.join(" · ")}`);
  }
});

// ---- as they were met -----------------------------------------------------------------------------------------------------
//
// What came out wrong once, or would without one clause of the rule, act by act: each of them held to the pile again, and
// what is left in the end said outright, a word that was written here, by which of them it was, or nothing. `+1` puts what
// package 1 says in the place of whatever stands, `&1` beside it (what a playbook that is registered takes), `=1` finds it
// there and brings something else too, `-1` takes the first import back, `same1` is written here and says what package 1
// does, and `restored` is a version of a playbook put back by a person, beside a draft that stays. Each act is done on a
// clock that says it was a day before the last one.
const AN_ACT = {
  own: (m, category) => writes(m, category),
  gone: (m, category) => deletes(m, category),
  decided: (m, category) => decides(m, category),
  same: (m, category, n) => writes(m, category, WORDS[n - 1]),
  restored: (m, category) => restored(ownersOn(m.disk), m.ids[category]),
  "+": (m, category, n) => brings(m, n - 1, "replace", [category]),
  "&": (m, category, n) => brings(m, n - 1, "merge", [category]),
  "=": (m, category, n) => brings(m, n - 1, "replace", [category, ASKED.filter((c) => c !== category)[m.imports.length]]),
  "-": (m, category, n) => back(m, m.imports[n - 1]),
};

const MET = [
  { says: "a draft that has been registered since is not joined by an older one of this machine's own", on: "skills", acts: "own +1 +2 own decided -1 -2", left: null },
  { says: "nor by one a package had brought, once all of them are gone", on: "skills", acts: "+2 +1 +2 decided -2 -1 -3", left: null },
  { says: "a draft of this machine's own that a package took the place of comes back, though one that package had brought was registered before", on: "skills", acts: "+1 own decided own +1 -2 -1", left: 2 },
  { says: "a package's draft does not stay for another import's sake that is gone itself", on: "skills", acts: "+2 +1 +2 own -3 gone -2 -1", left: null },
  { says: "the last thing written here comes back, and no older one, the earlier import first", on: "architecture", acts: "own +1 own +2 gone -1 -2", left: 2 },
  { says: "and the later one first", on: "architecture", acts: "own +1 own +2 gone -2 -1", left: 2 },
  { says: "what one import had put itself in the place of comes back though the next one found nothing there, the earlier one first", on: "architecture", acts: "own +1 gone +2 -1 -2", left: 1 },
  { says: "and the later one first, since the one before it is still to go", on: "architecture", acts: "own +1 gone +2 -2 -1", left: 1 },
  { says: "a lesson that was forgotten stays so, though an earlier package had brought it too", on: "lessons", acts: "+1 +2 decided -2 -1", left: null },
  { says: "a draft of this machine's own that was registered does not come back with an import that came after that", on: "skills", acts: "own +1 decided &2 -1 -2", left: null },
  { says: "what an import found that was gone before the next one came is not what goes back for that one", on: "architecture", acts: "+1 +2 -2 gone +1 -3", left: null },
  { says: "a version that was put back between two imports has decided nothing about the draft beside it", on: "skills", acts: "own decided own decided own +1 restored +2 -1 -2", left: 3 },
  { says: "what a later import had brought too stays when the earlier one goes, and goes with that one", on: "knowledge", acts: "+1 =1 -1 -2", left: null },
  { says: "and of three, with the last of them, whichever that is", on: "architecture", acts: "+1 =1 =1 -3 -1 -2", left: null },
  { says: "what the first of two had put itself in the place of comes back with the last of them", on: "architecture", acts: "own +1 =1 -1 -2", left: 1 },
  { says: "a later word of somebody's here stays, though two had brought what it was written over", on: "lessons", acts: "+1 =1 own -1 -2", left: 1 },
  { says: "a file two imports had brought, and somebody took away, does not come back while one of them is here", on: "architecture", acts: "own +1 =1 gone -1 -2", left: 1 },
  { says: "what two had brought, and a third wrote over, goes with the last of the three", on: "gaps", acts: "+1 =1 +2 -1 -3 -2", left: null },
  { says: "a draft two had brought, and that was registered since, is nobody's to bring back", on: "skills", acts: "own +1 =1 decided -1 -2", left: null },
  { says: "what one import found was written here already, and a later one took the place of, comes back with that one, whoever had found it", on: "architecture", acts: "same1 =1 +2 -1 -2", left: 1 },
  { says: "and with the later one first", on: "skills", acts: "same1 =1 +2 -2 -1", left: 1 },
  { says: "what is found again after another had written over it is one layer on another, and each goes with its own", on: "architecture", acts: "+1 +2 +1 =1 -3 -1 -4 -2", left: null },
  { says: "a word of one's own between two that brought the same is what comes back for the later one", on: "architecture", acts: "+1 own +1 =1 -3 -1 -2", left: 1 },
  { says: "what two had brought stays with the one that is here still, however often the other is taken back", on: "architecture", acts: "own +1 =1 -1 -1 -2 -2 -1", left: 1 },
  { says: "and the later one of them, however often", on: "lessons", acts: "+1 =1 -2 -2 -1 -1 -2", left: null },
];

const setBack = (day) => () => `2026-12-${String((day -= 1)).padStart(2, "0")}T09:00:00.000Z`;

// One such history, with what somebody here had written by the end of it, the first word first.
function lived(on, acts) {
  const [m, ours] = [{ ...machine(1), clock: setBack(23) }, []];
  for (const act of acts.split(" ")) {
    AN_ACT[act.match(/^[a-z]+|^[+&=-]/)[0]](m, on, Number(act.match(/\d*$/)[0]));
    if (OWN.includes(act.match(/^[a-z]*/)[0])) ours.push(standing(m)[on]);
    held(m, acts);
  }
  return { m, ours };
}

const OWN = ["own", "same"];

for (const { says: name, on, acts, left } of MET) {
  test(`35, 36: ${name} (${acts})`, () => {
    const { m, ours } = lived(on, acts);
    assert.equal(standing(m)[on], left === null ? null : ours[left - 1]);
    assert.equal(new Set(ours).size, ours.length);
  });
}

// What was done here between two imports is why the earlier one's record is not here as it had left it, and that is what its
// account says, whichever of the two is taken back first: not that it had been left to an import which is gone itself.
const SAID = [
  { of: "a word written here between two imports", on: "architecture", acts: "+1 own +2", says: "it was changed here after the import" },
  { of: "a playbook that was registered between two imports", on: "skills", acts: "+1 decided &2", says: "it was registered here since, so what becomes of it is a person's to say in Orbit Control" },
  { of: "a word written here after two had brought the same", on: "lessons", acts: "+1 =1 own", says: "it was changed here after the import" },
  { of: "a word written here between two that brought the same", on: "architecture", acts: "+1 own +1", says: "it was changed here after the import" },
  { of: "a playbook that two had brought, and was registered then", on: "skills", acts: "+1 =1 decided", says: "it was registered here since, so what becomes of it is a person's to say in Orbit Control" },
];

for (const { of, on, acts, says: words } of SAID) {
  test(`35, 36: what is said of ${of} is the same whichever import is taken back first (${acts})`, () => {
    for (const order of ["-1 -2", "-2 -1"]) {
      const { m } = lived(on, `${acts} ${order}`);
      assert.deepEqual(accounts(m)[0], [[m.ids[on], words]], order);
      assert.doesNotMatch(JSON.stringify(accounts(m)), /it was left to/, order);
    }
  });
}

test("33, 35, 36: a draft that was put back by a rollback which was then killed, and has been registered since, does not come back when that is finished", () => {
  const given = () => ((m) => (writes(m, "skills"), brings(m, 0, "replace", ["skills"]), m))(machine(1));
  const [seen, last] = [{ back: 0, still: 0 }, ((m) => writesOf(m, m.imports[0]))(given())];
  for (let dies = 1; dies <= last; dies += 1) {
    const m = given();
    const mine = m.piles.skills[0].revision;
    backCutShort(m, m.imports[0], dies);
    seen[standing(m).skills === mine ? "back" : "still"] += 1;
    decides(m, "skills");
    back(m, m.imports[0]);
    assert.equal(standing(m).skills, null, `killed at write ${dies}`);
  }
  assert.ok(seen.back > 0 && seen.still > 0, JSON.stringify(seen));
});

// What a rollback puts back is not on the disk for certain, so a power cut may bring back what it had taken out. An
// earlier import of the same package had left the very same words, and is in force: that is no reason to leave them.
test("33, 35, 36: a rollback that is over, and was undone by a power cut, puts this machine's own draft back once more, though another import had brought the very same", () => {
  const m = machine(1);
  brings(m, 1, "replace", ["skills"]);
  writes(m, "skills");
  brings(m, 1, "replace", ["skills"]);
  const [theirs, mine, theirsAgain] = m.piles.skills.map((layer) => layer.revision);
  const text = `${lies.skills(ownersOn(m.disk), PLAYBOOK_ID)}SKILL.md`;
  const brought = m.disk.read(text);
  back(m, m.imports[1]);
  assert.deepEqual([theirs, mine], [theirsAgain, standing(m).skills]);
  m.disk.write(text, brought);
  assert.equal(standing(m).skills, theirs);
  back(m, m.imports[1]);
  assert.equal(standing(m).skills, mine);
});

// The removal of a new record is not on the disk for certain either. What stands then is of an import that is over, and the
// next one finds it there.
test("33, 35, 36: a record of an import that is over, which a power cut brought back, goes with the next import that wrote over it; and nobody says it had been left to that one", async () => {
  const m = machine(1);
  brings(m, 0, "replace", ["architecture"]);
  const file = lies.architecture(ownersOn(m.disk), m.ids.architecture);
  const brought = m.disk.read(file);
  back(m, m.imports[0]);
  m.disk.write(file, brought);
  brings(m, 1, "replace", ["architecture"]);
  back(m, m.imports[1]);
  assert.equal(standing(m).architecture, null);
  const { answer } = await asked(commandWorld(m.disk), "status", m.imports[1].id);
  assert.deepEqual([answer.stage, answer.came[0].undone, answer.along], ["ROLLED_BACK", 1, []]);
});

// Nor is a record gone for certain by the time an import says it has taken its place.
for (const order of [[0, 1, 2], [1, 0, 2], [2, 1, 0]]) {
  test(`33, 35, 36: the record of an earlier import that a power cut brought back from under later ones goes with the last of them (taken back: ${order.map((n) => n + 1).join(", ")})`, () => {
    for (const own of [false, true]) for (const brought of [0, 1]) {
      const m = machine(1);
      if (own) writes(m, "architecture");
      const before = standing(m).architecture;
      const file = lies.architecture(ownersOn(m.disk), m.ids.architecture);
      const lay = order.map((_, n) => (brings(m, n, "replace", ["architecture"]), m.disk.read(file)));
      m.disk.write(file, lay[brought]);
      for (const n of order) back(m, m.imports[n]);
      assert.equal(standing(m).architecture, before, `${own ? "own" : "none"} before, of import ${brought + 1}`);
    }
  });
}

// Lines are lost with a disk, and by no crash: what one says is written down before it is done.
test("35, 36: what the journal of an earlier import no longer says it had found is nobody's to guess: what that one had left goes back, in either order", () => {
  for (const order of [[0, 1], [1, 0]]) {
    const m = machine(1);
    writes(m, "architecture");
    brings(m, 0, "replace", ["architecture"]);
    const theirs = standing(m).architecture;
    brings(m, 1, "replace", ["architecture"]);
    unsaid(m.disk, m.imports[0].id, "intent");
    for (const n of order) back(m, m.imports[n]);
    assert.equal(standing(m).architecture, theirs, `import ${order[0] + 1} first`);
  }
});

test("35, 36: nor does anybody say a draft had been registered, where it is gone and the journal has lost what was given out by then", () => {
  const m = machine(1);
  brings(m, 0, "replace", ["skills"]);
  unsaid(m.disk, m.imports[0].id, "intent");
  deletes(m, "skills");
  back(m, m.imports[0]);
  assert.deepEqual([standing(m).skills, reasonsLeft(m.disk, m.imports[0].id)], [null, []]);
});

test("35, 36: a record is not said to be left to a later import whose own journal has lost what it found there: that one cannot take it back", () => {
  const LOST = "the journal no longer says what stood there before, and nothing is put back that nobody knows";
  for (const order of [[0, 1], [1, 0]]) {
    const { m } = lived("architecture", "+1 +2");
    const theirs = standing(m).architecture;
    unsaid(m.disk, m.imports[1].id, "intent");
    for (const n of order) back(m, m.imports[n]);
    assert.deepEqual([standing(m).architecture, ...m.imports.map(({ id }) => reasonsLeft(m.disk, id))], [theirs, ["it was changed here after the import"], [LOST]], `import ${order[0] + 1} first`);
  }
});

test("35, 36: an import whose journal has lost that it had found a record here has no part in it: it goes with the one that wrote it, in either order", () => {
  for (const order of [[0, 1], [1, 0]]) {
    const { m, ours } = lived("architecture", "own +1 =1");
    unsaid(m.disk, m.imports[1].id, "found");
    for (const n of order) back(m, m.imports[n]);
    assert.deepEqual([standing(m).architecture, ...m.imports.map(({ id }) => reasonsLeft(m.disk, id))], [ours[0], [], []], `import ${order[0] + 1} first`);
  }
});

test("35: where a damaged journal names an import that is none, or two name each other, an account ends all the same, with what that journal says", () => {
  const { m } = lived("architecture", "+1 +2 =2 -1 -2");
  const [first, second, third] = m.imports.map((by) => by.id);
  const renamed = (id, to) => ((file) => m.disk.write(file, m.disk.read(file).replace(/"to":("[^"]*"|\d+)/g, `"to":${JSON.stringify(to)}`)))(fileOf(m.disk, id, "journal.jsonl"));
  const [over, beside] = [`it was left to ${third}, a later import that had written it since`, `it was left to ${third}, another import that had brought it too`];
  assert.deepEqual([first, second].map((id) => reasonsLeft(m.disk, id)), [[over], [beside]]);
  for (const to of ["", "trf-000000000000", "../../elsewhere", 7, first]) {
    renamed(first, to);
    assert.deepEqual(reasonsLeft(m.disk, first), [over], String(to));
  }
  renamed(first, second);
  renamed(second, first);
  assert.deepEqual([first, second].map((id) => reasonsLeft(m.disk, id)), [[over], [beside]]);
});

// ---- 35: two imports, taken back in either order -------------------------------------------------------------------------
//
// Two packages from one project hold much the same records, so the later import writes over what the earlier one left. The
// earlier one, taken back first, has to leave those alone: what stands there is not what it wrote. Once the later one goes
// too, what IT found there is nobody's any more.

const recordsOf = (io, id) => [...outcomesOf(ownersOn(io).t.fold(id)).values()].flatMap((m) => [...m.values()]);

// The records an import took along when it was taken back, each with the imports that had had to leave it here.
const wentAlong = (io, id) => recordsOf(io, id).filter((o) => o.past.length).map((o) => [o.id, o.past]);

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

  // Of two that are each half done nothing could say which a record is: the one that was cut short is seen through first.
  test(`33, 35: \`${strategy}\`, while the later of the two is half taken back the earlier one waits, wherever that was killed; then it goes too`, () => {
    const back = (io) => takenBack(io, later);
    const seen = { waits: 0, goes: 0 };
    for (const death of deaths(lifeOf(both, back))) {
      const { disk } = cutShort(both, back, death);
      const was = stands(disk);
      const { error } = survived(() => takenBack(disk, earlier));
      seen[error ? "waits" : "goes"] += 1;
      if (error) assert.deepEqual([error.code, error.message.includes(`${later} is being taken back, and not finished`), error.message.includes(`transfer.mjs rollback ${later} takes it back`), stands(disk)], ["TRANSFER_UNFINISHED", true, true, was], death.at);
      for (const id of [later, earlier]) takenBack(disk, id);
      assert.deepEqual([stands(disk), astray(disk)], [alone, []], death.at);
      assert.deepEqual([earlier, later].flatMap((id) => reasonsLeft(disk, id)), [], death.at);
    }
    assert.ok(seen.waits > seen.goes && seen.goes > 0, JSON.stringify(seen));
  });

  test(`33, 35: \`${strategy}\`, the later of the two killed at any write while it is taken back last, is taken back whole by the next one`, () => {
    const one = copyOf(both);
    takenBack(one, earlier);
    const back = (io) => takenBack(io, later);
    const whole = copyOf(one);
    back(whole);
    assert.ok(wentAlong(whole, later).length > 0 && wentAlong(whole, later).every(([, past]) => String(past) === earlier));
    for (const death of deaths(lifeOf(one, back))) {
      const { disk } = cutShort(one, back, death);
      const again = survived(() => back(disk));
      assert.equal(again.error, undefined, `${death.at}: ${again.error?.stack}`);
      assert.deepEqual([stands(disk), astray(disk)], [alone, []], death.at);
      assert.deepEqual([earlier, later].flatMap((id) => reasonsLeft(disk, id)), [], death.at);
      assert.deepEqual(wentAlong(disk, later), wentAlong(whole, later), `${death.at}: it names every one that had been left to it`);
    }
  });
}

// Which of two imports came first decides which of them lies beneath the other, and a clock is no witness to that: one is
// set back by an hour, or was a year ahead until somebody noticed.
const CLOCKS = { "goes on": ["2026-12-20", "2026-12-21", "2026-12-22"], "stands still": ["2026-12-20", "2026-12-20", "2026-12-20"], "is set back each time": ["2027-12-20", "2026-12-21", "2026-12-20"] };

const onDay = (disk, day) => ({ ...disk, now: () => `${day}T09:00:00.000Z` });

// The first of them on the first of these days, the second and the third on the others: those that `came`, and no more.
function broughtOn(days, came) {
  const disk = came.includes(1) ? destination(`${days[0]}T09:00:00.000Z`) : untouched();
  const next = (day, records) => ((had) => (carriedOut(onDay(disk, day), packageOf(ownersOn(disk), records), "replace"), newestOf(disk, had)))(copyOf(disk));
  return { disk, ids: came.map((n) => (n === 1 ? ownersOn(disk).t.list()[0] : next(days[n - 1], n === 2 ? LATER : LATEST))) };
}

const EVERY_ORDER = [[1], [2], [3], [1, 2], [2, 1], [1, 3], [3, 1], [2, 3], [3, 2], [1, 2, 3], [1, 3, 2], [2, 1, 3], [2, 3, 1], [3, 1, 2], [3, 2, 1]];

// What the records SAY. Who had brought one, and when, is the first one's word for as long as any of them has a part in
// it, and so is the sentence a claim is explained with, which is no part of what it claims.
const WHOSE = ["origin", "importedFrom", "at", "first", "last", "history"];

const inWords = (key, v) => {
  if (WHOSE.includes(key) || (key === "because" && typeof v === "string")) return undefined;
  return typeof v === "string" && v.startsWith("{") ? JSON.parse(v, inWords) : v;
};

const saying = (records) => JSON.parse(JSON.stringify(records), inWords);

// A gap is the one record two imports add to: the reasons of both are its reasons, and are until the last of them goes.
const reasonsIn = (s) => s.gaps.flatMap((g) => g.needs.map((n) => `${g.capability}: ${n.consequence}`));

for (const [goes, days] of Object.entries(CLOCKS)) {
  test(`35: of three imports of the same records, whichever are gone, what stands says what the others alone would have brought, and a gap no less, where the clock ${goes}`, () => {
    const { disk, ids } = broughtOn(days, [1, 2, 3]);
    const after = (order) => ((d) => (order.forEach((n) => takenBack(d, ids[n - 1])), stands(d)))(copyOf(disk));
    const ends = new Map();
    for (const order of EVERY_ORDER) {
      const [left, now] = [[1, 2, 3].filter((n) => !order.includes(n)), after(order)];
      const others = stands(broughtOn(days, left).disk);
      assert.deepEqual({ ...saying(now), gaps: [] }, { ...saying(others), gaps: [] }, `without ${order}`);
      assert.deepEqual(reasonsIn(now).filter((r) => !reasonsIn(others).includes(r)), left.includes(2) && order.includes(1) ? ["stock.view.read: stock.reserved"] : [], `without ${order}`);
      assert.deepEqual(reasonsIn(others).filter((r) => !reasonsIn(now).includes(r)), [], `without ${order}`);
      assert.deepEqual(now, ends.get(String(left)) ?? now, `without ${order}: and in whichever order they went, it is the same to the letter`);
      ends.set(String(left), now);
    }
    assert.deepEqual(ends.get(""), stands(untouched()), "and with none of them left it is what it was");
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

// ---- what it costs, and what another session does meanwhile --------------------------------------------------------------
//
// A journal is as long as what its import brought, and it is asked about once for every batch. Read again each time, that
// of 62,000 records was read three hundred times over, and no computer had room for what that left behind: an import that
// had gone in could never be taken out.

const partsOf = (n, word) => Array.from({ length: n }, (_, i) => ["architecture", { ...says.architecture(`${word}, part ${i}`), key: `src/stock/part-${i}` }, () => READ_FROM.architecture]);

// How often each of these transfers' journals is read from its first line to its last.
function readings(disk, ids, act) {
  const read = [];
  act({ ...disk, bytes: (path) => (read.push(path), disk.bytes(path)) });
  return ids.map((id) => read.filter((path) => path.endsWith(`/${id}/journal.jsonl`)).length);
}

test("35: to take an import back its own journal and every other's are read as often for twenty batches as for two, in either order", () => {
  const inAll = (n) => {
    const disk = diskOf();
    const next = (word) => ((had) => (carriedOut(disk, packageOf(ownersOn(disk), partsOf(n, word)), "replace"), newestOf(disk, had)))(copyOf(disk));
    const [first, second] = [next("as it was read first"), next("as it was read again")];
    const back = (order) => ((d) => order.map((id) => readings(d, [first, second], (io) => takenBack(io, id))))(copyOf(disk));
    return [back([first, second]), back([second, first])];
  };
  assert.deepEqual(inAll(40), inAll(4));
});

test("35: what is known of a journal and one line more is what reading all of it says", () => {
  const disk = destination();
  const [earlier] = ownersOn(disk).t.list();
  const before = copyOf(disk);
  carriedOut(disk, packageOf(ownersOn(disk), LATER), "replace");
  const later = newestOf(disk, before);
  for (const id of [earlier, later]) takenBack(disk, id);
  for (const id of [earlier, later]) {
    const lines = disk.read(`${ownersOn(disk).t.room}/${id}/journal.jsonl`).trim().split("\n").map((l) => JSON.parse(l));
    const known = Object.assign(foldOf([]), { size: 0 });
    lines.forEach((line, i) => assert.deepEqual(grown(known, { line, bytes: 10 }), Object.assign(foldOf(lines.slice(0, i + 1)), { size: 10 * (i + 1) }), `${id}, line ${i + 1} (${line.kind})`));
  }
});

test("35: a journal in another engine's shape says nothing of what lies beneath an import, so what that one had found is put back as it was found", () => {
  const before = destination();
  const [earlier] = ownersOn(before).t.list();
  const disk = copyOf(before);
  carriedOut(disk, packageOf(ownersOn(before), LATER), "replace");
  const later = newestOf(disk, before);
  takenBack(disk, earlier);
  const file = `${ownersOn(disk).t.room}/${earlier}/journal.jsonl`;
  disk.write(file, disk.read(file).replace('"schema":1', '"schema":2'));
  takenBack(disk, later);
  assert.deepEqual([stands(disk).facts, stands(disk).building], [stands(before).facts, stands(before).building]);
});

// A session that asks between two turns of another's rollback finds that one half done, and one that asks within a turn
// finds its room taken. Before the first turn and after the last the earlier one just goes.
test("34, 35: while the later of two imports is on its way back no other session begins on the earlier one, whenever it asks; asked again it goes, and nothing of either is left", () => {
  const alone = stands(untouched());
  const before = destination();
  const [earlier] = ownersOn(before).t.list();
  const both = copyOf(before);
  carriedOut(both, packageOf(ownersOn(before), LATER), "replace");
  const later = newestOf(both, before);
  const seen = { goes: 0, TRANSFER_UNFINISHED: 0, BUSY: 0 };
  for (let at = 1, slept = true; slept; at += 1) {
    const disk = copyOf(both);
    slept = null;
    const went = survived(() => takenBack(sleepyOn(disk, { at, run: () => { slept = survived(() => takenBack(disk, earlier)); } }), later));
    if (!slept) break;
    seen[slept.error ? slept.error.code ?? "BUSY" : "goes"] += 1;
    if (slept.error) takenBack(disk, earlier);
    if (went.error) takenBack(disk, later);
    assert.deepEqual([stands(disk), astray(disk)], [alone, []], `asleep before write ${at}: ${slept.error?.message ?? "taken back"}`);
  }
  assert.ok(Object.values(seen).every((n) => n > 0), JSON.stringify(seen));
});

// One that is killed between two of its turns leaves no lock behind, and nothing else that holds another up but what its
// journal says. That is looked at in the very turn the other begins in, or it would begin beside it.
test("34, 35: of two rollbacks at once, one of them killed, the other does not begin beside what that one left half done, whenever it is killed", () => {
  const before = destination();
  const [earlier] = ownersOn(before).t.list();
  const both = copyOf(before);
  carriedOut(both, packageOf(ownersOn(before), LATER), "replace");
  const later = newestOf(both, before);
  const killed = (dies) => (disk) => survived(() => takenBack(processOn(disk, { dies }).io, earlier));
  const openOn = (disk) => unfinishedIn(ownersOn(disk).t)?.id ?? null;
  const dies = Array.from({ length: 12 }, (_, i) => i + 1).find((n) => ((disk) => (killed(n)(disk), openOn(disk) === earlier && !disk.exists(`${ownersOn(disk).t.room}/.lock`)))(copyOf(both)));
  assert.ok(dies, "it has begun, and holds nothing");
  const seen = { waits: 0, goes: 0 };
  for (let at = 1, was = "IMPORTED"; was; at += 1) {
    const disk = copyOf(both);
    was = null;
    const went = survived(() => takenBack(sleepyOn(disk, { at, run: () => { was = stageOf(ownersOn(disk).t.fold(later)).name; killed(dies)(disk); } }), later));
    const first = was === "IMPORTED" && openOn(disk) === earlier;
    seen[first ? "waits" : "goes"] += 1;
    if (first) assert.equal(went.error?.code, "TRANSFER_UNFINISHED", `asleep before write ${at}`);
  }
  assert.ok(seen.waits > 0 && seen.goes > 10, JSON.stringify(seen));
});

// How many were read back is what an import ended with, and says nothing of what is left of it by now.
test("35, 36: once any of an import's records has been left to a later one, nobody says any more how many of them were read back", async () => {
  const disk = diskOf();
  const next = (word) => ((had) => (carriedOut(disk, packageOf(ownersOn(disk), partsOf(6, word)), "replace"), newestOf(disk, had)))(copyOf(disk));
  const [first] = [next("as it was read first"), next("as it was read again")];
  const back = (io) => takenBack(io, first);
  const seen = new Set();
  for (const death of deaths(lifeOf(disk, back))) {
    const { answer, says } = await asked(commandWorld(cutShort(disk, back, death).disk), "status", first);
    const left = answer.came[0].passed.length;
    assert.deepEqual([/WROTE/.test(says), /read back/.test(says)], [left < 6, left === 0], `${death.at}: ${says}`);
    seen.add(left);
  }
  assert.deepEqual([...seen], [0, 2, 4, 6]);
});
