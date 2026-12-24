// What a package brought never changes what this machine's own claims answer (0.7.0, ADR 0066): it stands under every one
// of them, whatever context it holds in and however old or slight they are, and it fills no bound they would have used.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createKnowledgeParts } from "../src/extensions/knowledge-parts.mjs";
import { MAX_NEEDS, MAX_SUBJECTS, MAX_VISITS, derive } from "../src/knowledge/derive.mjs";
import { targets } from "../src/knowledge/host-memory.mjs";
import { ingest, MAX_CLAIMS } from "../src/knowledge/ingest.mjs";
import { interpreted, MAX_INTERPRETED_NEEDS } from "../src/knowledge/interpreters.mjs";
import { MAX_NEEDS as KEPT_NEEDS, MAX_OPPORTUNITIES, discovered, opportunityId, settle } from "../src/knowledge/opportunities.mjs";
import { LIMIT, MAX_HOPS, query } from "../src/knowledge/query.mjs";
import { surfaced, tierOf } from "../src/knowledge/surface.mjs";
import { AUTHORITY, CARRIED, TIERS, authorityOf } from "../src/knowledge/vocab.mjs";
import { answerLines } from "../src/knowledge/views/claims.mjs";
import { opportunities } from "../src/knowledge/views/verify.mjs";
import { tokens } from "../src/tokens.mjs";
import { candidate, knowledgeWorld, seenBy } from "./fakes/knowledge.mjs";

const RELATIONS = [
  { id: "causes", role: "consequence" },
  { id: "made-with", role: "implementation", cardinality: "one" },
  { id: "seen-in", role: "observation" },
  { id: "proved-by", role: "capability" },
];

const PARTS = createKnowledgeParts();
PARTS.offer(RELATIONS, "test vocabulary", "project");

let made = 0;

const own = (over) => ({ id: `k-${String(made++).padStart(12, "0")}`, subject: "order", relation: "made-with", object: "ledger", context: {}, layer: "project", source: "repository", strength: "observed", confidence: "possible", evidence: ["src/a.mjs"], scope: ["src/a.mjs"], status: "fresh", ...over });

const theirs = (over) => own({ source: "imported", origin: { package: "pkg-000000000000", scopes: {} }, ...over });

const asking = (words, over = {}) => ({ tokens: tokens(words), subjects: [], context: {}, near: [], changed: [], ...over });

const objects = (rows) => rows.map((r) => r.claim.object);

test("the ladder ends in what another machine said: under every rung a session here can give a claim", () => {
  assert.equal(TIERS.at(-1), CARRIED);
  assert.equal(AUTHORITY.at(-1).when({}), true, "the last row always matches");
  for (const strength of ["observed", "suggested"]) assert.equal(authorityOf(theirs({ strength })).tier, CARRIED);
  assert.equal(authorityOf(own({ strength: "suggested", status: "stale" })).tier, "inference", "the slightest thing seen here is not on it");
});

test("nothing a package says outranks what a session here saw, in whatever context it holds and however that one stands", () => {
  for (const [strength, status] of [["observed", "fresh"], ["observed", "stale"], ["suggested", "fresh"], ["suggested", "unknown"]]) {
    const [mine, brought] = [own({ strength, status }), theirs({ object: "elsewhere", context: { site: "a" } })];
    const [answer] = query([brought, mine], asking("order", { context: { site: "a" } }), PARTS).answers;
    assert.deepEqual([answer.status, objects(answer.prevails), objects(answer.rivals)], ["known", ["ledger"], ["elsewhere"]], `${strength}, ${status}`);
  }
});

test("two things seen here that nobody can rank stay so, and what a package says of it is no third voice", () => {
  const [answer] = query([theirs({ object: "third", context: { site: "a" } }), own({}), own({ object: "queue" })], asking("order", { context: { site: "a" } }), PARTS).answers;
  assert.deepEqual([answer.status, objects(answer.prevails)], ["ambiguous", []]);
});

test("where nothing here answers, what a package brought does, and says what it is", () => {
  const [answer] = query([theirs({})], asking("order"), PARTS).answers;
  assert.deepEqual([answer.status, objects(answer.prevails), answer.prevails[0].tier, answer.prevails[0].binding], ["known", ["ledger"], CARRIED, false]);
});

test("what this machine says is listed first, and is not pushed off the list by however much a package brings", () => {
  const mine = Array.from({ length: LIMIT }, (_, i) => own({ subject: `order.s${i}`, strength: "suggested" }));
  const many = Array.from({ length: 60 }, (_, i) => theirs({ subject: `order.a${i}`, object: "order.ledger", context: { order: "ledger" } }));
  const ask = asking("order ledger", { subjects: mine.map((c) => c.subject), context: { order: "ledger" } });
  assert.deepEqual(query([...many, ...mine], ask, PARTS).answers.map((a) => a.subject).sort(), mine.map((c) => c.subject).sort());
  const held = [...Array.from({ length: 9 }, (_, i) => theirs({ relation: "causes", object: `a${i}` })), own({ relation: "causes", object: "z" })];
  assert.equal(objects(query(held, asking("order"), PARTS).answers[0].prevails)[0], "z", "and first among what one subject holds");
});

test("one hop from what the task names goes where this machine's own claims lead before a package's", () => {
  const many = Array.from({ length: MAX_HOPS + 5 }, (_, i) => theirs({ relation: "causes", object: `a.n${i}` }));
  const claims = [...many, own({ relation: "causes", object: "z.end" }), own({ subject: "z.end", relation: "causes", object: "last" })];
  assert.ok(query(claims, asking("order", { limit: Infinity }), PARTS).answers.some((a) => a.subject === "z.end"));
});

// ---- the walk to what would prove it ----------------------------------------------------------------------------------

const PATH = [
  own({ relation: "causes", object: "stock.moved" }),
  own({ subject: "stock.moved", relation: "seen-in", object: "stock.view" }),
  own({ subject: "stock.view", relation: "proved-by", object: "stock.view.read" }),
];

const provedHere = (claims, ask) => derive(claims, ask, PARTS).needs.filter((n) => n.tier !== CARRIED).map((n) => n.capability);

test("a walk visits what this machine's claims lead to before anything a package's do, whatever its bound", () => {
  const fan = Array.from({ length: MAX_VISITS + 40 }, (_, i) => theirs({ relation: "causes", object: `a.n${i}` }));
  assert.deepEqual(provedHere([...fan, ...PATH], asking("order")), ["stock.view.read"]);
});

test("what a package needs proved never takes the place of what is needed here", () => {
  const needs = Array.from({ length: MAX_NEEDS + 40 }, (_, i) => theirs({ relation: "proved-by", object: `a.n${i}` }));
  const out = derive([...needs, ...PATH], asking("order"), PARTS);
  assert.deepEqual([out.needs[0].capability, out.needs[0].tier, out.needs.length], ["stock.view.read", "source", MAX_NEEDS]);
});

test("a task starts from what this machine knows it names, or changed, before what a package does", () => {
  const words = "alpha beta gamma";
  const named = ["alpha", "beta", "gamma", "alpha.beta", "beta.alpha", "beta.gamma", "gamma.beta", "alpha.gamma", "gamma.alpha"].map((subject) => theirs({ subject, relation: "causes", object: "thing" }));
  const changed = own({ subject: "stock.moved", relation: "seen-in", object: "stock.view", scope: ["src/stock.mjs"] });
  const out = derive([...named, changed, PATH[2]], asking(words, { changed: ["src/stock.mjs"] }), PARTS);
  assert.deepEqual([out.subjects.length, out.subjects[0], out.needs[0].capability], [MAX_SUBJECTS, "stock.moved", "stock.view.read"]);
});

test("one thing needed for two reasons is as strong as the better of them, whichever was found last", () => {
  const twice = [own({ relation: "proved-by", object: "order.read" }), theirs({ relation: "proved-by", object: "order.read" })];
  for (const claims of [twice, [...twice].reverse()]) assert.deepEqual(derive(claims, asking("order"), PARTS).needs.map((n) => [n.capability, n.tier]), [["order.read", "source"]]);
});

test("what nothing can observe is laid to this machine's own claim where one leads to it, whichever was walked first", () => {
  const [mine, brought] = [own({ relation: "causes", object: "mail" }), theirs({ subject: "invoice", relation: "causes", object: "mail" })];
  const ask = asking("order invoice");
  for (const claims of [[mine, brought], [brought, mine]]) assert.deepEqual(derive(claims, ask, PARTS).unobservable, [{ consequence: "mail", subject: "order", because: [mine.id] }]);
  assert.deepEqual(derive([brought], ask, PARTS).unobservable.map((u) => u.subject), ["invoice"], "and to the package's where only that one does");
});

test("what a host's hint points at is what this machine knows of before what a package does", () => {
  const brought = Array.from({ length: 60 }, (_, i) => theirs({ subject: `far${i}`, object: `far${i}` }));
  const hint = { tokens: tokens(`order ledger ${brought.map((c) => c.subject).join(" ")}`), paths: [] };
  assert.deepEqual(targets([hint], [...brought, own({})]).subjects.slice(0, 2), ["order", "ledger"]);
});

test("what an extension reads out of a package's claims is cut before what it reads out of ours", () => {
  const parts = createKnowledgeParts();
  parts.register({ interpreters: [{ id: "acme.links", doc: "what links imply", understands: ["links"], interpret: ({ claims }) => ({ needs: claims.map((c) => ({ capability: `${c.object}.read`, because: [c.id] })) }) }] }, "acme");
  const claims = [...Array.from({ length: MAX_INTERPRETED_NEEDS + 3 }, (_, i) => theirs({ relation: "links", object: `a${i}` })), own({ relation: "links", object: "z" })];
  const info = new Map(claims.map((c) => [c.id, { tier: authorityOf(c).tier, grade: "holds" }]));
  assert.equal(interpreted(parts, claims, asking("order"), info).needs[0].capability, "z.read");
});

// ---- and the gaps kept from it ------------------------------------------------------------------------------------------

test("a gap keeps this machine's reasons when a package's would fill it, and one only a package gives never asks anybody", () => {
  const need = (subject, tier) => ({ capability: "stock.view.read", proves: { subject }, context: {}, conditional: false, tier, because: ["k-1"], session: false, by: "vocabulary" });
  const run = { at: "2026-12-20T10:00:00.000Z", subjects: ["elsewhere"], context: {} };
  const found = (needs) => [{ capability: "stock.view.read", outcome: "gap", gap: true, remedy: "prepare", needs }];
  const [first] = discovered([], found([need("order", "source")]), run);
  const [after] = discovered([first], found(Array.from({ length: KEPT_NEEDS + 4 }, (_, i) => need(`s${i}`, CARRIED))), run);
  assert.deepEqual([after.needs.length, after.needs[0].subject, tierOf(after)], [KEPT_NEEDS, "order", "source"]);
  const [weak] = discovered([], found([need("order", CARRIED), need("stock", CARRIED)]), run);
  const verdict = surfaced(weak, { purpose: "verification", workflow: "orbit-qa", derived: new Map([["stock.view.read", [need("order", CARRIED)]]]) });
  assert.deepEqual([weak.id, verdict.row, verdict.asks], [opportunityId("stock.view.read"), "WEAK", false]);
  assert.equal(tierOf({ needs: [] }), "inference", "one with no reason left was not brought by anybody");
});

// ---- and the rooms they are kept in -------------------------------------------------------------------------------------

const FROM = { package: "pkg-000000000000", scopes: {} };

const gapOn = (capability, over = {}) => ({ id: opportunityId(capability), capability, state: "candidate", remedy: "prepare", needs: [], first: "2026-12-20T10:00:00.000Z", last: "2026-12-20T10:00:00.000Z", resolvedBy: null, decided: null, offered: null, asked: {}, history: [], ...over });

test("a room of gaps a package filled takes in as many found here as it ever did, and nothing more from a package", () => {
  const ctx = knowledgeWorld();
  const lots = (word, over) => Array.from({ length: MAX_OPPORTUNITIES }, (_, i) => gapOn(`${word}.n${i}`, over));
  assert.equal(settle(ctx, lots("their", { origin: FROM })).refused.length, 0);
  const mine = settle(ctx, [...lots("our"), gapOn("our.last")]);
  assert.deepEqual([mine.written.length, mine.refused], [MAX_OPPORTUNITIES, [opportunityId("our.last")]]);
  assert.deepEqual(settle(ctx, [gapOn("their.last", { origin: FROM })]).refused, [opportunityId("their.last")]);
  assert.equal(ctx.know.opportunities().length, 2 * MAX_OPPORTUNITIES);
});

test("the list of gaps begins with what was found here", () => {
  const ctx = knowledgeWorld();
  settle(ctx, [...Array.from({ length: 12 }, (_, i) => gapOn(`their.n${i}`, { origin: FROM })), gapOn("our.only")]);
  const [was, lines] = [console.log, []];
  console.log = (line) => lines.push(line);
  try { opportunities(ctx, []); } finally { console.log = was; }
  assert.match(lines[0], /our\.only/);
});

// Filled in memory: what the room lists, and what it holds when it is read.
function filled(ctx, held) {
  const [count, all] = [ctx.know.count, ctx.know.all];
  Object.assign(ctx.know, { count: () => count() + held.length, all: () => [...all(), ...held] });
  return ctx;
}

test("a room of claims a package filled still takes in what a session here records", () => {
  const recording = (held) => ingest(filled(knowledgeWorld(), held), [candidate()], { seenBy: seenBy() });
  assert.equal(recording(Array(MAX_CLAIMS).fill(theirs({})))[0].outcome, "new");
  assert.equal(recording([...Array(MAX_CLAIMS - 1).fill(own({})), ...Array(9).fill(theirs({}))])[0].outcome, "new");
  assert.throws(() => recording([...Array(MAX_CLAIMS).fill(own({})), theirs({})]), /would hold more than 65536 claims/);
});

test("and a package is counted against every claim there is, whoever made it", () => {
  const ctx = filled(knowledgeWorld(), Array(MAX_CLAIMS).fill(own({})));
  assert.throws(() => ingest(ctx, [candidate({ source: "imported", origin: FROM })], { trusted: true }), /would hold more than 65536 claims/);
  assert.equal(ctx.know.journalLines().length, 0);
});

// ---- all of it at once ---------------------------------------------------------------------------------------------------

// Small worlds drawn from a counter, the same on every run: a few claims of this machine's own, and any number of a
// package's over the same subjects, relations and places.
function drawn(seed) {
  let state = seed;
  const next = (n) => ((state = (state * 1103515245 + 12345) % 2147483648), Math.floor((state / 2147483648) * n));
  const one = (list) => list[next(list.length)];
  const node = () => one(["order", "stock", "mail", "order.line", "stock.view"]);
  const place = () => one([{}, {}, { site: "a" }, { site: "b" }, { tier: "one" }, { site: "a", tier: "one" }]);
  const about = () => ({ subject: node(), relation: one(["causes", "made-with", "seen-in", "proved-by", "links"]), object: node(), context: place(), strength: one(["observed", "suggested"]), status: one(["fresh", "stale", "unknown"]) });
  const list = (n, make) => Array.from({ length: n }, () => make(about()));
  return { mine: list(1 + next(9), (a) => own({ ...a, confidence: one(["possible", "certain"]) })), brought: list(next(40), theirs), ask: asking(one(["order", "stock", "order line", "mail", "stock view"]), { context: place(), limit: Infinity }) };
}

// Everything one answer says on this machine's own word. Where nothing of its own holds a package may answer, and that
// is no answer changed: what was said of it here was UNKNOWN.
const mineOf = (rows) => rows.filter((r) => r.tier !== CARRIED).map((r) => r.claim.id);

const said = (a) => [a.subject, a.relation.id, mineOf([...a.prevails, ...a.rivals]).length ? a.status : "unknown", mineOf(a.prevails), mineOf(a.rivals), mineOf(a.conditional)];

const ours = (a) => mineOf(a.rows).length > 0;

test("over two thousand small worlds, the answers this machine had come first, in their order, and say what they said", () => {
  for (let seed = 1; seed <= 2000; seed += 1) {
    const { mine, brought, ask } = drawn(seed);
    const [before, after] = [query(mine, ask, PARTS).answers, query([...brought, ...mine], ask, PARTS).answers];
    assert.deepEqual(after.slice(0, before.length).map(said), before.map(said), `world ${seed}`);
    assert.equal(after.slice(before.length).some(ours), false, `world ${seed}: nothing else of ours was dragged in`);
  }
});

// What a line names is a word of it, not a piece of one: `order` is not named by `order.line`.
const names = (text, object) => new RegExp(`(^|[^\\w.-])${object.replaceAll(".", "\\.")}(?![\\w.-])`).test(text);

const printedOf = (claims, ask) => new Map(query(claims, ask, PARTS).answers.map((a) => [`${a.subject} ${a.relation.id}`, { text: answerLines(a).join("\n"), mine: [...a.prevails, ...a.rivals, ...a.conditional].filter((r) => r.tier !== CARRIED).map((r) => r.claim.object) }]));

test("and what is printed of them still names every claim of this machine's own that it named before", () => {
  for (let seed = 1; seed <= 2000; seed += 1) {
    const { mine, brought, ask } = drawn(seed);
    const [before, after] = [printedOf(mine, ask), printedOf([...brought, ...mine], ask)];
    for (const [about, was] of before) for (const object of was.mine.filter((o) => names(was.text, o))) assert.ok(names(after.get(about).text, object), `world ${seed}: ${object} is gone from\n${was.text}\n${after.get(about).text}`);
  }
});

test("a line that ranks nobody says what holds here under a condition, as every other line does", () => {
  const rivals = [theirs({ object: "one" }), theirs({ object: "other" })];
  const [answer] = query([...rivals, own({ context: { site: "a" } })], asking("order"), PARTS).answers;
  assert.deepEqual(answerLines(answer), ["  AMBIGUOUS   order made-with: one (carried) | other (carried) — nothing ranks them; a person decides · also ledger when site=a"]);
  assert.equal(answerLines(query(rivals, asking("order"), PARTS).answers[0])[0].includes("also"), false);
});

test("and every need this machine derived is still derived, in its order and on the same word", () => {
  const reasons = (claims, ask) => derive(claims, ask, PARTS).needs.filter((n) => n.tier !== CARRIED).map((n) => JSON.stringify([n.capability, n.proves, n.context, n.tier, n.because]));
  for (let seed = 1; seed <= 2000; seed += 1) {
    const { mine, brought, ask } = drawn(seed);
    assert.deepEqual(reasons([...brought, ...mine], ask), reasons(mine, ask), `world ${seed}`);
  }
});
