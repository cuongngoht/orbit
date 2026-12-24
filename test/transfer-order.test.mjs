// SEVERAL IMPORTS OF THE SAME RECORDS, and what stands after any of them is taken back, whichever comes first (0.7.0, ADR
// 0066). First as a model a reader can check by eye, over histories drawn by lot; then the cases it was drawn from, over
// every room and what each import says of itself. Scenarios 33, 35 and 36.
import assert from "node:assert/strict";
import { test } from "node:test";
import { makeFact } from "../src/architecture/model.mjs";
import { ingest as practised } from "../src/engineering/ingest.mjs";
import { ingest } from "../src/knowledge/ingest.mjs";
import { claimId } from "../src/knowledge/model.mjs";
import { makeLesson } from "../src/learn/lesson.mjs";
import { importedBy, takenBackBy } from "../src/transfer/apply.mjs";
import { outcomesOf } from "../src/transfer/journal.mjs";
import { GOOD, PLAYBOOK_ID, manifestFor } from "./fakes/playbook.mjs";
import { bringing } from "./fakes/transfer.mjs";
import { LATER, LATEST, astray, carriedOut, cutShort, deaths, destination, lifeOf, newestOf, packageOf, playbook, reasonsLeft, stands, survived, takenBack, untouched } from "./fakes/transfer-rounds.mjs";
import { copyOf, diskOf, ownersOn, packageHolding } from "./fakes/transfer-world.mjs";

// ---- a model of it -------------------------------------------------------------------------------------------------------
//
// A record is a pile of what was written there, one on another, and taking an import back takes ITS layer out of the pile,
// wherever in it that lies. What stands is what lies on top.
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
// gap changes with what is read of it.
const written = {
  architecture: (o, word, at) => o.arch.save(makeFact(says.architecture(word), { now: () => at, status: "fresh" })),
  knowledge: (o, word, at) => ingest({ ...o.world, now: () => at }, [says.knowledge(word)], { seenBy: { host: "laptop-b", at } }),
  skills: (o, word, at, disk) => says.skills(word).files.forEach((f) => disk.write(`${o.store.draftDir(PLAYBOOK_ID)}/${f.name}`, f.text)),
  engineering: (o, word, at) => practised(o.building, [says.engineering(word)], { seenBy: { host: "laptop-b", at } }),
  lessons: (o, word, at) => o.learn.save(makeLesson({ ...says.lessons(word), state: "validated" }, { now: () => at, host: "laptop-b" })),
};

const providerOf = (o, category) => o.providers.find((p) => p.category === category);

// The same numbers on every machine that runs this.
const drawn = (seed) => () => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed / 2147483648);

function machine(seed) {
  const [disk, random] = [diskOf(), drawn(seed)];
  const o = ownersOn(disk);
  const packages = WORDS.map((word) => packageHolding(CATEGORIES.map((c) => [providerOf(o, c), says[c](word), READ_FROM[c] ?? {}])));
  const ids = Object.fromEntries(CATEGORIES.map((c) => [c, packages[0].categories[c].entries[0].id]));
  return { disk, random, pick: (list) => list[Math.floor(random() * list.length)], packages, ids, piles: Object.fromEntries(CATEGORIES.map((c) => [c, []])), imports: [], told: [] };
}

const standing = (m) => ((o) => Object.fromEntries(CATEGORIES.map((c) => [c, providerOf(o, c).images([m.ids[c]])[0].revision])))(ownersOn(m.disk));

const top = (pile) => pile.filter((layer) => !layer.by.gone).at(-1)?.revision ?? null;

// What an act wrote, laid on the pile of each record it changed.
function laid(m, by, act) {
  const before = standing(m);
  act();
  const after = standing(m);
  for (const c of CATEGORIES.filter((x) => after[x] !== before[x])) m.piles[c].push({ by, revision: after[c] });
}

function brought(m) {
  const [nth, only] = [Math.floor(m.random() * WORDS.length), ASKED.filter(() => m.random() < 0.8)];
  const strategy = m.pick(["replace", "replace", "merge", "preserve-local"]);
  // a clock that goes back and forth as it likes: nothing is decided by it
  const now = `2026-12-${10 + Math.floor(m.random() * 9)}T09:00:00.000Z`;
  const [o, by] = [ownersOn({ ...m.disk, now: () => now }), { id: null, gone: false }];
  laid(m, by, () => { by.id = importedBy(o.t, o.providers, bringing(o.providers, m.packages[nth], { strategy, only }))?.id ?? null; });
  if (by.id) m.imports.push(by);
  m.told.push(`${by.id ? `import ${m.imports.length}` : "nothing"} of package ${nth + 1} (${strategy}: ${only.join(", ")})`);
}

function changedHere(m) {
  const category = m.pick(Object.keys(written));
  laid(m, { gone: false }, () => written[category](ownersOn(m.disk), `is ours ${m.told.length}`, "2026-12-19T09:00:00.000Z", m.disk));
  m.told.push(`here: ${category}`);
}

function back(m, by) {
  const o = ownersOn(m.disk);
  takenBackBy(o.t, o.providers, by.id, "terminal");
  by.gone = true;
  m.told.push(`rollback ${m.imports.indexOf(by) + 1}`);
}

const ACTS = [
  { until: 0.55, act: brought },
  { until: 0.7, act: changedHere },
  { until: 1, act: (m) => m.imports.length && back(m, m.pick(m.imports)) },
];

const held = (m, seed) => assert.deepEqual(standing(m), Object.fromEntries(CATEGORIES.map((c) => [c, top(m.piles[c])])), `seed ${seed}: ${m.told.join(" · ")}`);

test("35, 36: whatever was brought here, changed here and taken back again, in any order, what stands is what lies on top", () => {
  for (let seed = 1; seed <= 150; seed += 1) {
    const m = machine(seed);
    for (let n = 0; n < 9; n += 1) {
      const drew = m.random();
      ACTS.find((a) => drew < a.until).act(m);
      held(m, seed);
    }
    for (const left = [...m.imports]; left.length;) {
      back(m, left.splice(Math.floor(m.random() * left.length), 1)[0]);
      held(m, seed);
    }
  }
});

// ---- 35: two imports, taken back in either order -------------------------------------------------------------------------
//
// Two packages from one project hold much the same records, so the later import writes over what the earlier one left. The
// earlier one, taken back first, has to leave those alone: what stands there is not what it wrote. Once the later one goes
// too, what IT found there is nobody's any more.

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

  // The later one put back what it had found, and was killed before it could say so: what stands is the earlier one's again,
  // which takes it out itself -- and is not told afterwards that the later one did.
  test(`33, 35: \`${strategy}\`, the later of the two killed at any write while it is taken back first, and finished after the earlier one is gone: each says of itself what it did`, () => {
    const outcomes = (disk) => [...outcomesOf(ownersOn(disk).t.fold(earlier))].flatMap(([category, records]) => [...records.values()].map((o) => [`${category} ${o.id}`, o]));
    const [seen, back] = [{ itself: 0, along: 0 }, (io) => takenBack(io, later)];
    for (const death of deaths(lifeOf(both, back))) {
      const { disk } = cutShort(both, back, death);
      takenBack(disk, earlier);
      const itself = outcomes(disk).filter(([, o]) => o.reverted && !o.with).map(([key]) => key);
      back(disk);
      assert.deepEqual(stands(disk), alone, death.at);
      const now = new Map(outcomes(disk));
      assert.deepEqual(itself.filter((key) => now.get(key).with), [], death.at);
      assert.deepEqual(outcomes(disk).filter(([, o]) => o.stayed), [], death.at);
      seen.itself += itself.length;
      seen.along += [...now.values()].filter((o) => o.with === later).length;
    }
    assert.ok(seen.itself > 0 && seen.along > 0, JSON.stringify(seen));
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
