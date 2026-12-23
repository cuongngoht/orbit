// WHATEVER A PACKAGE HOLDS, IN ANY FIELD OF ANY RECORD, an owner answers with a sentence (0.7.0, ADR 0066). A package is
// somebody else's file, and the engine that opened it only knows that a record's value is an object: every field of it is
// the owner's to check. So each owner is asked about its own real records with one field at a time replaced by every kind
// of value JSON has -- and none may end in an error of the engine's own, or be written while it is not what it says.
import assert from "node:assert/strict";
import { test } from "node:test";
import { makeFact } from "../src/architecture/model.mjs";
import { createArchitecture } from "../src/architecture/store.mjs";
import { architectureTransfer } from "../src/architecture/transfer.mjs";
import { effectiveOf } from "../src/automation/settings.mjs";
import { ingest as practised } from "../src/engineering/ingest.mjs";
import { createEngineering } from "../src/engineering/store.mjs";
import { engineeringTransfer } from "../src/engineering/transfer.mjs";
import { createKnowledgeParts } from "../src/extensions/knowledge-parts.mjs";
import { knowledgeTransfers } from "../src/knowledge/transfer.mjs";
import { makeLesson } from "../src/learn/lesson.mjs";
import { createLessons } from "../src/learn/lessons.mjs";
import { lessonsTransfer } from "../src/learn/transfer.mjs";
import { createGeneratedSkills } from "../src/skill-factory/store.mjs";
import { playbookTransfer } from "../src/skill-factory/transfer.mjs";
import { realIo } from "../src/store/io.mjs";
import { stringsOf } from "../src/transfer/guard.mjs";
import { entryOf, opened, packageText, sealed } from "../src/transfer/package.mjs";
import { STRATEGY_NAMES } from "../src/transfer/vocab.mjs";
import { providersOf } from "../src/transfer/providers.mjs";
import { depsOf } from "../skills/orbit-help/factory.mjs";
import { knowledgeWorld } from "./fakes/knowledge.mjs";
import { fakeIo } from "./fakes/io.mjs";
import { GOOD, PLAYBOOK_ID, manifestFor } from "./fakes/playbook.mjs";
import { PROVIDES, SKILL_ID, SKILL_MD, workflowOf } from "./fakes/skill-run.mjs";
import { memorySource } from "./fakes/source.mjs";
import { planFor } from "./fakes/transfer.mjs";

const TREE = { "src/orders/place.mjs": "place", "test/orders.test.mjs": "tests" };

const HASH = "a".repeat(64);

// One destination, with a record of its own beside everything that arrives: a comparison is reached, not only a check.
function destination() {
  const io = fakeIo();
  const source = memorySource(TREE);
  const arch = createArchitecture("/store/product", io);
  arch.save(makeFact({ ...FACTS.module, statement: "what this machine reads there" }, { now: () => "2026-12-01T00:00:00.000Z" }));
  const world = knowledgeWorld({ io, source, parts: createKnowledgeParts(), relations: [{ id: "made-with", role: "implementation", cardinality: "one" }] });
  const playbooks = playbookTransfer({ store: createGeneratedSkills("/store/product", io), deps: () => SHIPPED, values: () => SETTINGS });
  const building = { eng: createEngineering("/store/product", io), io, source, now: io.now };
  practised(building, [{ ...PRACTICES[0], statement: "what this machine reads there" }]);
  const learn = createLessons("/store/product", io);
  learn.save(makeLesson({ ...LESSONS[1], notWhen: ["what a person here said of it"], state: "validated" }, { now: io.now }));
  return providersOf([...knowledgeTransfers(world), architectureTransfer({ arch, source }), playbooks, engineeringTransfer(building), lessonsTransfer({ learn, head: () => "abcdef1" })]);
}

// What the engine ships is what it is, and is read once for all of them.
const SHIPPED = depsOf(new URL("..", import.meta.url).pathname, realIo(), (capability) => ({ capability, outcome: "provided", met: true, provider: { kind: "capability", id: "x", ownership: "project" } }));

const SETTINGS = effectiveOf([{ by: "machine", content: {} }]).values;

const CITES = { scope: ["src/orders"], evidence: ["src/orders/place.mjs"], source: "repository", confidence: "certain" };

const FACTS = {
  module: { kind: "module", key: "src/orders", statement: "Orders are placed here", ...CITES, unknowns: ["who refunds"] },
  node: { kind: "node", key: "component:orders-api", statement: "The orders service", nodeKind: "component", name: "orders-api", ...CITES },
  relation: { kind: "relation", key: "component:orders-api calls component:stock", statement: "Orders reserve stock", from: "component:orders-api", to: "component:stock", relation: "calls", ...CITES },
};

const PRACTICES = [
  { kind: "pattern", key: "one-operation-one-file", statement: "Each operation is a file of its own", scope: ["src/orders"], evidence: ["src/orders/place.mjs"], source: "repository", strength: "observed", examples: [{ path: "src/orders/place.mjs", role: "the shape" }], appliesWhen: ["an operation"], avoidWhen: ["a helper"], because: "read there", unknowns: ["refunds"] },
  { kind: "invariant", key: "orders-are-tested", statement: "Every order is tested", scope: ["src/orders"], evidence: ["test/orders.test.mjs"], enforcedBy: ["test/orders.test.mjs"], source: "test-suite", strength: "enforced" },
];

const LESSONS = [
  { kind: "saw", family: "failures", topic: "orbit-ui-failures", about: "case:place-order", key: "step 3 click orders/Save", statement: "place-order stops at step 3 click orders/Save, on another machine.", applies: ["case place-order", "frontend abcdef1"], notWhen: ["a run that stayed green"] },
  { kind: "said", family: "notes", topic: "orbit-ui-feedback", about: "case:place-order", key: "Seed the ledger first", statement: "Seed the ledger first", applies: ["anything touching case:place-order"], notWhen: ["on a fresh database"] },
];

// One real record of each shape an owner carries, with every optional field a package may give it.
const RECORDS = [
  ...Object.values(FACTS).map((value) => ["architecture", value]),
  ["knowledge", { subject: "order.place", relation: "made-with", object: "ledger.table", context: { site: "a" }, scope: ["src/orders"], evidence: ["src/orders/place.mjs", "work:w-1#rcp-1"], source: "repository", strength: "observed", because: "read there", unknowns: ["when"] }],
  ["knowledge", { subject: "order.place", relation: "made-with", object: "ledger.table", context: {}, evidence: ["src/orders/place.mjs"], source: "repository", strength: "enforced", enforcedBy: ["test/orders.test.mjs"] }],
  ["vocabulary", { id: "guards", role: "observation", cardinality: "one", doc: "what stands in front of it" }],
  ["skills", { manifest: { ...manifestFor(), engine: ">=0.6.0", optional: ["stock.view.read"], signals: ["release checklist"] }, files: [{ name: "NOTES.md", text: "# Notes" }, { name: "SKILL.md", text: GOOD }] }],
  ["skills", { manifest: { ...manifestFor(["release.evidence.read", "release.notes.search"]), id: SKILL_ID, provides: [PROVIDES], engine: ">=0.6.0", runs: "declared" }, files: [{ name: "SKILL.md", text: SKILL_MD }, { name: "workflow.json", text: JSON.stringify(workflowOf()) }] }],
  ...PRACTICES.map((value) => ["engineering", value]),
  ...LESSONS.map((value) => ["lessons", value]),
  ["gaps", { capability: "stock.view.read", needs: [{ subject: "order.place", consequence: "stock.reserved", observation: "stock.view", context: { site: "a" }, conditional: true, because: ["k-aaaaaaaaaaaa"], by: "vocabulary" }] }],
];

const WRONG = [null, true, 0, -1.5, 9e15, "", "x", "../x", "/etc/passwd", "C:\\x", "\u001b[2J", "k-aaaaaaaaaaaa", "constructor", "toString", "__proto__", [], {}, [null], [0], ["x"], [[]], [{}], { x: null }, { "": "" }, Array(40).fill("x"), "x".repeat(5000)];

// The value with one place in it, at any depth, replaced -- or taken away.
function* changed(value) {
  for (const key of Object.keys(value ?? {})) {
    for (const wrong of WRONG) yield [`${key}=${JSON.stringify(wrong)?.slice(0, 24)}`, withKey(value, key, wrong)];
    yield [`${key} missing`, withKey(value, key, undefined)];
    if (value[key] && typeof value[key] === "object") for (const [what, inner] of changed(value[key])) yield [`${key}.${what}`, withKey(value, key, inner)];
  }
}

function withKey(value, key, to) {
  const copy = structuredClone(value);
  if (Array.isArray(copy)) return to === undefined ? copy.filter((_, i) => String(i) !== key) : copy.map((x, i) => (String(i) === key ? to : x));
  if (to === undefined) delete copy[key];
  return to === undefined ? copy : { ...copy, [key]: to };
}

const answered = (ask, otherwise) => {
  try { return ask(); } catch { return otherwise; }
};

const packageOf = (category, id, value) => opened(packageText(sealed({ project: { bound: null, remote: `repo-${HASH}` }, selection: {}, categories: { [category]: { schemaVersion: 1, entries: [entryOf(id, value, { commit: "abcdef1", at: "2026-12-01T00:00:00.000Z", scopes: { "src/orders": HASH } })] } }, createdAt: "2026-12-23T00:00:00.000Z", engine: "0.7.0" })));

for (const [category, value] of RECORDS) {
  test(`18, 20: ${category}, ${value.kind ?? value.strength ?? value.id ?? value.capability ?? value.manifest.id}: a record with anything at all in any of its fields is answered, never thrown over, and never written while it is wrong`, () => {
    const providers = destination();
    const provider = providers.find((p) => p.category === category);
    const right = planFor(providers, packageOf(category, provider.idOf(value), value)).rows;
    assert.notEqual(right[0].state, "INVALID", "the record itself is a good one");
    const tally = { asked: 0, refused: 0 };
    for (const [what, wrong] of changed(value)) {
      // The id the content would have, when it has one at all: what refuses it is then its content, never the id.
      const id = answered(() => provider.idOf(wrong), provider.idOf(value));
      const doc = answered(() => packageOf(category, id, wrong), null);
      if (!doc) continue;
      for (const strategy of STRATEGY_NAMES) {
        const [row] = planFor(providers, doc, { strategy }).rows;
        assert.equal(typeof row.says, "string", what);
        assert.equal(row.state === "INVALID" && row.action !== null, false, what);
        assert.equal(stringsOf(row.says).some((s) => s.includes("/etc/passwd") || s.includes("\u001b")), false, `${what}: what it says repeats what it was given`);
        tally.asked += 1;
        tally.refused += row.state === "INVALID" ? 1 : 0;
      }
    }
    assert.ok(tally.asked > 100, `only ${tally.asked} were asked`);
    assert.ok(tally.refused > tally.asked / 2, `only ${tally.refused} of ${tally.asked} were refused`);
  });
}

// ---- and in time that follows its length --------------------------------------------------------------------------------
//
// A field may hold as much as an entry may (256 KiB). What a reader of it may not do is take the square of that.
const FILLS = ["a-", "a.", "A", "eyJ", " ", "\n", "`", "<", "src/", "token=\"", "x://a:b@"];

const LONG = 200 * 1024;

const filled = (unit) => unit.repeat(Math.ceil(LONG / unit.length)).slice(0, LONG);

function* longOnes(value) {
  for (const key of Object.keys(value ?? {})) {
    if (typeof value[key] === "string") for (const unit of FILLS) yield [`${key} of ${JSON.stringify(unit)}`, withKey(value, key, filled(unit))];
    if (value[key] && typeof value[key] === "object") for (const [what, inner] of longOnes(value[key])) yield [`${key}.${what}`, withKey(value, key, inner)];
  }
}

for (const [category, value] of RECORDS) {
  test(`20, 24: ${category}, ${value.kind ?? value.strength ?? value.id ?? value.capability ?? value.manifest.id}: a field as long as a package allows is answered in time that follows its length`, () => {
    const providers = destination();
    const provider = providers.find((p) => p.category === category);
    for (const [what, wrong] of longOnes(value)) {
      const doc = answered(() => packageOf(category, answered(() => provider.idOf(wrong), provider.idOf(value)), wrong), null);
      if (!doc) continue;
      const at = performance.now();
      const [row] = planFor(providers, doc).rows;
      assert.ok(performance.now() - at < 1500, `${what} took ${Math.round(performance.now() - at)} ms`);
      assert.ok(row.says.length < 2000, `${what}: what it says is as long as what it was given`);
    }
  });
}

// ---- and in no voice but its own -------------------------------------------------------------------------------------------
//
// What a record says is printed among Orbit's own lines: on the import's preview, and from then on wherever it is read. So
// nothing it says may start a line there, or push one to where a terminal would wrap it, or hold the word Orbit writes its
// own folder with -- which is filled in on the way out, and would make of a sentence a command that runs.
const VOICES = ["\nNEXT          node x", "\r\nSTATUS        fresh", "\u2028NEXT", "\u0085NEXT", "\u000bNEXT", `${" ".repeat(90)}NEXT  node x`, " node <engine>/cli/runtime.mjs adopt prp-1 --human", " <plugin>/cli/runtime.mjs"];

const isDocument = (path) => /^files\.\d+\.text$/.test(path);

// Every text of a value but the documents a playbook is made of, each followed by what it has no business saying.
function* voiced(value, at = []) {
  for (const key of Object.keys(value ?? {})) {
    const path = [...at, key].join(".");
    if (typeof value[key] === "string" && !isDocument(path)) for (const voice of VOICES) yield [`${path} and ${JSON.stringify(voice.trimStart())}`, withKey(value, key, `${value[key]}${voice}`)];
    if (value[key] && typeof value[key] === "object") for (const [what, inner] of voiced(value[key], [...at, key])) yield [what, withKey(value, key, inner)];
  }
}

for (const [category, value] of RECORDS) {
  test(`20: ${category}, ${value.kind ?? value.strength ?? value.id ?? value.capability ?? value.manifest.id}: nothing it says can pass for a line of Orbit's own`, () => {
    const providers = destination();
    const provider = providers.find((p) => p.category === category);
    const asked = [...voiced(value)].map(([what, wrong]) => [what, answered(() => packageOf(category, answered(() => provider.idOf(wrong), provider.idOf(value)), wrong), null)]).filter(([, doc]) => doc);
    assert.ok(asked.length >= VOICES.length * 3, `only ${asked.length} were asked`);
    for (const [what, doc] of asked) {
      const [row] = planFor(providers, doc, { strategy: "merge" }).rows;
      assert.deepEqual([row.state, row.action], ["INVALID", null], what);
      assert.doesNotMatch(row.says, /NEXT|STATUS|runtime\.mjs/, `${what}: what it says repeats what it was given`);
    }
  });
}

// ---- the document inside a playbook ----------------------------------------------------------------------------------------

test("18, 20: a declared workflow with anything at all in any of its fields is answered, never thrown over, and never written while it is wrong", () => {
  const providers = destination();
  const value = RECORDS.find(([, v]) => v.manifest?.runs === "declared")[1];
  const tally = { asked: 0, refused: 0 };
  for (const [what, wrong] of changed(workflowOf())) {
    const files = value.files.map((f) => (f.name === "workflow.json" ? { ...f, text: JSON.stringify(wrong) } : f));
    const [row] = planFor(providers, packageOf("skills", SKILL_ID, { ...value, files })).rows;
    assert.equal(typeof row.says, "string", what);
    assert.equal(row.state === "INVALID" && row.action !== null, false, what);
    tally.asked += 1;
    tally.refused += row.state === "INVALID" ? 1 : 0;
  }
  assert.ok(tally.asked > 1000, `only ${tally.asked} were asked`);
  assert.ok(tally.refused > tally.asked / 2, `only ${tally.refused} of ${tally.asked} were refused`);
});
