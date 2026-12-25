// WHAT NEEDS WHAT (0.7.0, ADR 0066): the records of a transfer joined by the words their owners use, what asking for one of
// them brings along, what the other machine has to provide by itself, and which of them wait for each other.
import { test } from "node:test";
import assert from "node:assert/strict";
import { circlesOf, graphOf, requiresOf, widened } from "../src/transfer/graph.mjs";
import { CONTRACT, providersOf } from "../src/transfer/providers.mjs";
import { factId } from "../src/architecture/model.mjs";
import { claimId } from "../src/knowledge/model.mjs";
import { GOOD, manifestFor } from "./fakes/playbook.mjs";
import { packed, planFor, sent } from "./fakes/transfer.mjs";
import { diskOf, ownersOn } from "./fakes/transfer-world.mjs";

const cap = (id, more = {}) => ({ kind: "capability", id, ...more });

const rec = (category, id) => ({ kind: "record", category, id, name: id });

// An owner whose records say outright what they need and what they are good for.
const owner = (category, records, over = {}) => ({
  category, title: category, schemaVersion: 1,
  ...Object.fromEntries(CONTRACT.map((name) => [name, () => []])),
  idOf: (v) => v.id, label: (v) => v.id, paths: () => [], validate: () => [],
  needs: (v) => v.needs ?? [], offers: (v) => v.offers ?? [], has: () => false,
  list: () => records.map((value) => ({ id: value.id, value, origin: {}, reason: value.stays ?? null })),
  select: (rows, asked) => (asked.skills && category === "skills" ? rows.filter((r) => asked.skills.includes(r.id)) : rows),
  serialize: ({ id, value }) => ({ id, value: (({ stays, ...v }) => v)(value), origin: {} }),
  compare: (entries) => entries.map((e) => ({ id: e.id, state: "NEW", says: "nothing like it is here", before: null })),
  plan: () => null,
  ...over,
});

const part = (category, records) => ({ provider: owner(category, records), entries: records.map((value) => ({ id: value.id, value })) });

const idsIn = (parts) => Object.fromEntries(parts.filter((p) => p.entries.length).map((p) => [p.provider.category, p.entries.map((e) => e.id)]));

const askedFor = (whole, wanted) => whole.filter((p) => wanted[p.provider.category]).map((p) => ({ provider: p.provider, entries: p.entries.filter((e) => wanted[p.provider.category].includes(e.id)) }));

// ---- what comes along -----------------------------------------------------------------------------------------------------

test("07: what a record needs comes along, and what that needs, across categories — and nothing else does", () => {
  const whole = [
    part("architecture", [{ id: "a-ledger", offers: [{ kind: "subject", id: "ledger" }] }, { id: "a-other", offers: [{ kind: "subject", id: "mailer" }] }, { id: "a-link", needs: [rec("architecture", "a-node")] }, { id: "a-node" }]),
    part("knowledge", [{ id: "k-1", needs: [{ kind: "subject", id: "ledger.post" }, cap("ledger.read")] }, { id: "k-2" }]),
    part("skills", [{ id: "s-ledger", needs: [cap("sql.query")], offers: [cap("ledger.read")] }, { id: "s-sql", needs: [cap("repository.read")], offers: [cap("sql.query")] }, { id: "s-other", offers: [cap("mail.send")] }]),
  ];
  assert.deepEqual(idsIn(widened(askedFor(whole, { knowledge: ["k-1"] }), whole)), { architecture: ["a-ledger"], knowledge: ["k-1"], skills: ["s-ledger", "s-sql"] });
  assert.deepEqual(idsIn(widened(askedFor(whole, { architecture: ["a-link"] }), whole)), { architecture: ["a-link", "a-node"] });
  assert.deepEqual(idsIn(widened(askedFor(whole, { knowledge: ["k-2"] }), whole)), { knowledge: ["k-2"] });
});

test("a claim about a part of something brings what describes the whole of it, and never the other way round", () => {
  const whole = [part("architecture", [{ id: "a-order", offers: [{ kind: "subject", id: "order" }] }, { id: "a-deep", offers: [{ kind: "subject", id: "order-place-retry" }] }]), part("knowledge", [{ id: "k-1", needs: [{ kind: "subject", id: "order.place" }] }])];
  assert.deepEqual(idsIn(widened(askedFor(whole, { knowledge: ["k-1"] }), whole)), { architecture: ["a-order"], knowledge: ["k-1"] });
});

test("a version somebody named is the one that goes, whatever else of the whole goes by its id", () => {
  const pinned = { id: "s-1", value: { id: "s-1", version: "0.1.0" } };
  const whole = [part("skills", [{ id: "s-1", version: "0.2.0" }, { id: "s-2" }])];
  const [skills] = widened([{ provider: whole[0].provider, entries: [pinned] }], whole);
  assert.deepEqual(skills.entries, [pinned]);
});

// The relations a transfer knows, said by the owners themselves: a fact and a claim stand on evidence, a claim is about
// something, a gap and a playbook need a capability, a gap has its reasons, and a playbook is what another's need may meet.
test("07: each owner says what its record stands on and what it is good for, in the words that join them", () => {
  const { providers } = ownersOn(diskOf());
  const said = (category, value) => ((p) => [p.needs(value).map((n) => `${n.optional ? "optional " : ""}${n.kind} ${n.id}`), (p.offers?.(value) ?? []).map((o) => `${o.kind} ${o.id}`)])(providers.find((p) => p.category === category));
  const about = { subject: "order.place", relation: "causes", object: "stock.reserved", context: {}, evidence: ["src/orders/place.mjs"], source: "repository", strength: "observed" };
  const node = (key) => `record ${factId({ kind: "node", key })}`;
  assert.deepEqual(said("architecture", { kind: "module", key: "src/orders", statement: "Orders", scope: ["src/orders"], evidence: ["src/orders/place.mjs"] }), [["evidence src/orders/place.mjs"], ["subject orders"]]);
  assert.deepEqual(said("architecture", { kind: "edge", key: "x", from: "orders", to: "stock", evidence: ["src/orders/place.mjs"] }), [["evidence src/orders/place.mjs", node("orders"), node("stock")], []]);
  assert.deepEqual(said("knowledge", about), [["subject order.place", "evidence src/orders/place.mjs"], []]);
  assert.deepEqual(said("gaps", { capability: "stock.view.read", needs: [{ subject: "order.place", because: [claimId(about)] }] }), [["capability stock.view.read", `record ${claimId(about)}`], []]);
  assert.deepEqual(said("skills", { manifest: { ...manifestFor(), needs: ["project.context"], optional: ["mail.send"] }, files: [{ name: "SKILL.md", text: GOOD }] }), [["capability project.context", "optional capability mail.send"], ["capability release.checklist.verification"]]);
  assert.deepEqual(said("engineering", { evidence: ["src/orders/place.mjs"], scope: ["src/orders"] }), [["evidence src/orders", "evidence src/orders/place.mjs"], []]);
});

// ---- what the other machine brings ------------------------------------------------------------------------------------------

test("what nothing among them provides is the other machine's to: once each, who asks and how many, and never what is optional", () => {
  const graph = graphOf([part("gaps", [{ id: "g-1", needs: [cap("mail.send")] }]), part("skills", [{ id: "s-1", needs: [cap("mail.send"), cap("sql.query"), cap("chart.draw", { optional: true })] }, { id: "s-2", needs: [cap("mail.send")], offers: [cap("sql.query")] }])]);
  assert.deepEqual(requiresOf(graph), [{ capability: "mail.send", by: ["gaps", "skills"], count: 3 }]);
  assert.deepEqual(requiresOf(graphOf([])), []);
});

// ---- which wait for each other -----------------------------------------------------------------------------------------------

test("records that wait for each other are said together, and a chain that ends is no circle", () => {
  const circles = (records) => circlesOf(graphOf([part("skills", records)])).map((g) => g.map((x) => x.id));
  assert.deepEqual(circles([{ id: "a", needs: [cap("b.x")], offers: [cap("a.x")] }, { id: "b", needs: [cap("a.x")], offers: [cap("b.x")] }, { id: "c", needs: [cap("a.x")] }]), [["a", "b"]]);
  assert.deepEqual(circles([{ id: "a", needs: [cap("b.x")] }, { id: "b", needs: [cap("c.x")], offers: [cap("b.x")] }, { id: "c", offers: [cap("c.x")] }]), []);
  assert.deepEqual(circles([{ id: "a", needs: [cap("a.x")], offers: [cap("a.x")] }]), [["a"]], "one that waits for itself is one too");
  assert.deepEqual(circles([{ id: "a", needs: [cap("b.x")], offers: [cap("a.x")] }, { id: "b", needs: [cap("a.x", {})], offers: [cap("b.x")] }, { id: "d", needs: [cap("e.x")], offers: [cap("d.x")] }, { id: "e", needs: [cap("d.x")], offers: [cap("e.x")] }]).sort(), [["a", "b"], ["d", "e"]]);
  assert.deepEqual(circlesOf(graphOf([part("architecture", [{ id: "n-1", needs: [rec("architecture", "n-2")] }, { id: "n-2", needs: [rec("architecture", "n-1")] }])])), [[{ category: "architecture", id: "n-1" }, { category: "architecture", id: "n-2" }]]);
  const about = [part("architecture", [{ id: "a-ledger", needs: [rec("knowledge", "k-1")], offers: [{ kind: "subject", id: "ledger" }] }]), part("knowledge", [{ id: "k-1", needs: [{ kind: "subject", id: "ledger" }] }])];
  assert.deepEqual(circlesOf(graphOf(about)), [], "what only describes the thing a record is about is nothing it waits for");
});

test("a record called what a need is called is still a record, and is asked for as nothing else", () => {
  const parts = [{ provider: owner("capability", [], {}), entries: [{ id: "a.x", value: { id: "a.x" } }] }, part("skills", [{ id: "s-1", needs: [cap("a.x")] }])];
  assert.deepEqual(requiresOf(graphOf(parts)).map((r) => r.capability), ["a.x"]);
  assert.deepEqual(idsIn(widened([parts[1]], parts)), { skills: ["s-1"] });
});

test("a chain of any length, and thousands that need one thing, are walked once and never by a call inside a call", () => {
  const long = Array.from({ length: 30000 }, (_, i) => ({ id: `n-${String(i).padStart(6, "0")}`, needs: i < 29999 ? [rec("architecture", `n-${String(i + 1).padStart(6, "0")}`)] : [] }));
  const at = performance.now();
  const whole = [part("architecture", long)];
  assert.equal(widened(askedFor(whole, { architecture: ["n-000000"] }), whole)[0].entries.length, 30000);
  assert.deepEqual(circlesOf(graphOf(whole)), []);
  const many = [part("skills", Array.from({ length: 20000 }, (_, i) => ({ id: `s-${i}`, needs: [cap("one.thing")], offers: [cap("other.thing")] }))), part("gaps", Array.from({ length: 20000 }, (_, i) => ({ id: `g-${i}`, needs: [cap("other.thing")], offers: [cap("one.thing")] })))];
  assert.equal(circlesOf(graphOf(many))[0].length, 40000, "every one of them waits for every other");
  assert.ok(performance.now() - at < 5000, `took ${Math.round(performance.now() - at)} ms`);
});

// ---- through a package ---------------------------------------------------------------------------------------------------------

const PROVIDERS = () => providersOf([
  owner("architecture", [{ id: "a-ledger", offers: [{ kind: "subject", id: "ledger" }] }, { id: "a-mailer" }]),
  owner("knowledge", [{ id: "k-1", needs: [{ kind: "subject", id: "ledger.post" }] }]),
  owner("skills", [{ id: "s-1", needs: [cap("sql.query"), cap("queue.read")], offers: [cap("ledger.check")] }, { id: "s-2", needs: [cap("project.context")], offers: [cap("sql.query")] }, { id: "s-3" }, { id: "s-off", offers: [cap("queue.read")], stays: "archived" }]),
]);

test("07: exported with its dependencies, one playbook brings the playbook it needs, and the package says what is still needed", () => {
  const alone = packed(PROVIDERS(), { only: ["skills"], skills: ["s-1"] });
  assert.deepEqual([alone.categories.skills.entries.map((e) => e.id), alone.manifest.requires.map((r) => r.capability)], [["s-1"], ["queue.read", "sql.query"]]);
  const asking = [...PROVIDERS(), owner("gaps", [{ id: "g-1", needs: [cap("queue.read")] }])];
  assert.deepEqual([packed(asking, { only: ["gaps"] }), packed(asking, { only: ["gaps"], dependencies: true })].map((x) => x.heldBack.map((h) => h.id)), [[], ["s-off"]], "a category nobody asked for is looked through only for what is needed of it");
  const whole = packed(PROVIDERS(), { only: ["skills"], skills: ["s-1"], dependencies: true });
  assert.deepEqual([Object.keys(whole.categories), whole.categories.skills.entries.map((e) => e.id)], [["skills"], ["s-1", "s-2"]]);
  assert.deepEqual(whole.manifest.requires, [{ capability: "project.context", by: ["skills"], count: 1 }, { capability: "queue.read", by: ["skills"], count: 1 }]);
  const off = { capability: "queue.read", category: "skills", id: "s-off", reason: "archived" };
  assert.deepEqual(whole.heldBack, [off], "and what here would have met it, and why that stays");
  const less = packed(PROVIDERS(), { only: ["skills"], skills: ["s-1"], dependencies: true, except: ["s-2"] });
  assert.deepEqual([less.categories.skills.entries.map((e) => e.id), less.heldBack], [["s-1"], [{ capability: "sql.query", category: "skills", id: "s-2", reason: "left-out" }, off]], "one that somebody keeps back is what would have met it, too");
});

test("07: claims exported with their dependencies bring what describes the things they are about", () => {
  assert.deepEqual(Object.keys(packed(PROVIDERS(), { only: ["knowledge"] }).categories), ["knowledge"]);
  const doc = packed(PROVIDERS(), { only: ["knowledge"], dependencies: true });
  assert.deepEqual(doc.categories.architecture.entries.map((e) => e.id), ["a-ledger"]);
});

test("07: imported with its dependencies, one record brings what it needs out of the package — and without them says what stayed in it", () => {
  const records = [{ id: "n-1", needs: [rec("architecture", "n-2")] }, { id: "n-2" }, { id: "n-3" }];
  const providers = () => providersOf([owner("architecture", records), owner("gaps", [{ id: "g-1", needs: [rec("architecture", "n-1")] }])]);
  const doc = sent(packed(providers()));
  const alone = planFor(providers(), doc, { only: ["gaps"] });
  assert.deepEqual(alone.rows.map((r) => [r.id, r.state, r.action]), [["g-1", "MISSING_DEPENDENCY", "add"]]);
  assert.match(alone.rows[0].says, /it names n-1, which this package holds and this import does not bring \(--with-dependencies/);
  const whole = planFor(providers(), doc, { only: ["gaps"], dependencies: true });
  assert.deepEqual(whole.rows.map((r) => [r.id, r.state]), [["n-1", "NEW"], ["n-2", "NEW"], ["g-1", "NEW"]]);
  assert.notEqual(alone.id, whole.id, "they are two plans");
});

test("a need the package only holds in a record that is not valid is not met by it", () => {
  const records = [{ id: "n-1", needs: [rec("architecture", "n-2")] }, { id: "n-2" }];
  const doc = sent(packed(providersOf([owner("architecture", records)])));
  const plan = planFor(providersOf([owner("architecture", records, { validate: (e) => (e.id === "n-2" ? ["it is no record"] : []) })]), doc, { dependencies: true });
  assert.deepEqual(plan.rows.map((r) => [r.id, r.state, r.action]), [["n-1", "MISSING_DEPENDENCY", "add"], ["n-2", "INVALID", null]]);
});

test("one that crosses from another project by being asked for brings only what belongs to no project", () => {
  const providers = (over) => providersOf([owner("architecture", [{ id: "a-1" }]), owner("skills", [{ id: "s-1", needs: [rec("architecture", "a-1"), cap("x.y")] }, { id: "s-2", offers: [cap("x.y")] }], { projectFree: true, ...over })]);
  const doc = sent(packed(providers()));
  assert.deepEqual(planFor(providers(), doc, { only: ["skills"], skills: ["s-1"], dependencies: true, reuse: true }).rows.map((r) => r.id), ["s-1", "s-2"]);
  assert.deepEqual(planFor(providers(), doc, { only: ["skills"], skills: ["s-1"], dependencies: true }).rows.map((r) => r.id), ["a-1", "s-1", "s-2"]);
});

test("records of a package that wait for each other are said on the plan, and are imported all the same", () => {
  const records = [{ id: "n-1", needs: [rec("architecture", "n-2")] }, { id: "n-2", needs: [rec("architecture", "n-1")] }];
  const providers = providersOf([owner("architecture", records)]);
  const plan = planFor(providers, sent(packed(providers)));
  assert.deepEqual(plan.circles, [[{ category: "architecture", id: "n-1" }, { category: "architecture", id: "n-2" }]]);
  assert.deepEqual(plan.rows.map((r) => r.action), ["add", "add"]);
});

test("each record is read once and judged once, however many ways a request looks at them", () => {
  const asked = { list: 0, validate: 0 };
  const provider = owner("skills", [{ id: "s-1", needs: [cap("x.y")] }, { id: "s-2", offers: [cap("x.y")] }]);
  const counted = { ...provider, list: (a) => (asked.list += 1, provider.list(a)), validate: () => (asked.validate += 1, []) };
  const doc = sent(packed(providersOf([counted]), { skills: ["s-1"], dependencies: true }));
  assert.deepEqual([asked, doc.categories.skills.entries.length], [{ list: 1, validate: 2 }, 2]);
  asked.validate = 0;
  planFor(providersOf([counted]), doc, { skills: ["s-1"], dependencies: true });
  assert.equal(asked.validate, 2);
});
