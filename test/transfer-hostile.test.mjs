// WHATEVER A PACKAGE HOLDS, IN ANY FIELD OF ANY RECORD, an owner answers with a sentence (0.7.0, ADR 0066). A package is
// somebody else's file, and the engine that opened it only knows that a record's value is an object: every field of it is
// the owner's to check. So each owner is asked about its own real records with one field at a time replaced by every kind
// of value JSON has -- and none may end in an error of the engine's own, or be written while it is not what it says.
import assert from "node:assert/strict";
import { test } from "node:test";
import { makeFact } from "../src/architecture/model.mjs";
import { createArchitecture } from "../src/architecture/store.mjs";
import { architectureTransfer } from "../src/architecture/transfer.mjs";
import { createKnowledgeParts } from "../src/extensions/knowledge-parts.mjs";
import { knowledgeTransfers } from "../src/knowledge/transfer.mjs";
import { stringsOf } from "../src/transfer/guard.mjs";
import { entryOf, opened, packageText, sealed } from "../src/transfer/package.mjs";
import { STRATEGY_NAMES } from "../src/transfer/vocab.mjs";
import { providersOf } from "../src/transfer/providers.mjs";
import { knowledgeWorld } from "./fakes/knowledge.mjs";
import { fakeIo } from "./fakes/io.mjs";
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
  return providersOf([...knowledgeTransfers(world), architectureTransfer({ arch, source })]);
}

const CITES = { scope: ["src/orders"], evidence: ["src/orders/place.mjs"], source: "repository", confidence: "certain" };

const FACTS = {
  module: { kind: "module", key: "src/orders", statement: "Orders are placed here", ...CITES, unknowns: ["who refunds"] },
  node: { kind: "node", key: "component:orders-api", statement: "The orders service", nodeKind: "component", name: "orders-api", ...CITES },
  relation: { kind: "relation", key: "component:orders-api calls component:stock", statement: "Orders reserve stock", from: "component:orders-api", to: "component:stock", relation: "calls", ...CITES },
};

// One real record of each shape an owner carries, with every optional field a package may give it.
const RECORDS = [
  ...Object.values(FACTS).map((value) => ["architecture", value]),
  ["knowledge", { subject: "order.place", relation: "made-with", object: "ledger.table", context: { site: "a" }, scope: ["src/orders"], evidence: ["src/orders/place.mjs", "work:w-1#rcp-1"], source: "repository", strength: "observed", because: "read there", unknowns: ["when"] }],
  ["knowledge", { subject: "order.place", relation: "made-with", object: "ledger.table", context: {}, evidence: ["src/orders/place.mjs"], source: "repository", strength: "enforced", enforcedBy: ["test/orders.test.mjs"] }],
  ["vocabulary", { id: "guards", role: "observation", cardinality: "one", doc: "what stands in front of it" }],
  ["gaps", { capability: "stock.view.read", needs: [{ subject: "order.place", consequence: "stock.reserved", observation: "stock.view", context: { site: "a" }, conditional: true, because: ["k-aaaaaaaaaaaa"], by: "vocabulary" }] }],
];

const WRONG = [null, true, 0, -1.5, 9e15, "", "x", "../x", "/etc/passwd", "C:\\x", "\u001b[2J", "k-aaaaaaaaaaaa", [], {}, [null], [0], ["x"], [[]], [{}], { x: null }, { "": "" }, Array(40).fill("x"), "x".repeat(5000)];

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
  test(`18, 20: ${category}, ${value.kind ?? value.strength ?? value.id ?? value.capability}: a record with anything at all in any of its fields is answered, never thrown over, and never written while it is wrong`, () => {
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
