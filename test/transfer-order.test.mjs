// SEVERAL IMPORTS OF THE SAME RECORDS, and what stands after any of them is taken back, whichever comes first (0.7.0, ADR
// 0066): held to a model a reader can check by eye, over histories drawn by lot. Scenarios 35 and 36.
import assert from "node:assert/strict";
import { test } from "node:test";
import { makeFact } from "../src/architecture/model.mjs";
import { ingest as practised } from "../src/engineering/ingest.mjs";
import { ingest } from "../src/knowledge/ingest.mjs";
import { claimId } from "../src/knowledge/model.mjs";
import { makeLesson } from "../src/learn/lesson.mjs";
import { importedBy, takenBackBy } from "../src/transfer/apply.mjs";
import { GOOD, PLAYBOOK_ID, manifestFor } from "./fakes/playbook.mjs";
import { bringing } from "./fakes/transfer.mjs";
import { diskOf, ownersOn, packageHolding } from "./fakes/transfer-world.mjs";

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
