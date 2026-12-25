// Querying knowledge in a CONTEXT: coexisting answers, nesting, precedence by
// authority, ambiguity said out loud -- and the rivals settled at read time.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Refused } from "../src/errors.mjs";
import { narrower } from "../src/knowledge/applies.mjs";
import { derive } from "../src/knowledge/derive.mjs";
import { ingest } from "../src/knowledge/ingest.mjs";
import { interpreted } from "../src/knowledge/interpreters.mjs";
import { measured, query, sideBySide } from "../src/knowledge/query.mjs";
import { claims, why } from "../src/knowledge/views/claims.mjs";
import { record } from "../src/knowledge/views/record.mjs";
import { tokens } from "../src/tokens.mjs";
import { candidate, knowledgeWorld, seenBy } from "./fakes/knowledge.mjs";

// A relation the TEST teaches as data: one mechanism per context.
const MECHANISM = { id: "is-built-with", role: "implementation", cardinality: "one" };

const world = () => knowledgeWorld({ relations: [MECHANISM] });
const built = (object, context, over = {}) => candidate({ subject: "group.created", relation: "is-built-with", object, context, evidence: ["src/app/group.ts"], ...over });
const asked = (ctx, context, words = "group.created") => query(ctx.know.all(), { tokens: tokens(words), subjects: [], context, near: [] }, ctx.parts, measured(ctx, ctx.know.all()));
const answerOf = (ctx, context) => asked(ctx, context).answers.find((a) => a.relation.id === "is-built-with");

test("context A → X and context B → Y coexist: asked in A it is X, in B it is Y, and neither becomes a global rule", () => {
  const ctx = world();
  ingest(ctx, [built("mechanism.x", { site: "a" }), built("mechanism.y", { site: "b" })], { seenBy: seenBy() });
  assert.deepEqual([answerOf(ctx, { site: "a" }).status, answerOf(ctx, { site: "a" }).prevails.map((r) => r.claim.object)], ["known", ["mechanism.x"]]);
  assert.deepEqual(answerOf(ctx, { site: "b" }).prevails.map((r) => r.claim.object), ["mechanism.y"]);
  const nowhere = answerOf(ctx, {});
  assert.deepEqual([nowhere.status, nowhere.prevails.length, nowhere.conditional.map((r) => r.claim.object).sort()], ["unknown", 0, ["mechanism.x", "mechanism.y"]]);
  assert.deepEqual(nowhere.conditional[0].unmet, ["site"], "it says WHAT the answer depends on");
});

test("a narrower context overrides a global claim where it holds, and only there", () => {
  const ctx = world();
  ingest(ctx, [built("mechanism.global", {}), built("mechanism.local", { site: "a" })], { seenBy: seenBy() });
  assert.deepEqual(answerOf(ctx, { site: "a" }).prevails.map((r) => r.claim.object), ["mechanism.local"]);
  assert.deepEqual(answerOf(ctx, { site: "a" }).rivals.map((r) => r.claim.object), ["mechanism.global"], "the loser is listed, never rewritten");
  assert.deepEqual(answerOf(ctx, { site: "b" }).prevails.map((r) => r.claim.object), ["mechanism.global"]);
});

test("authority outranks specificity, and the outranked claim is shown as the conflict", () => {
  const ctx = world();
  ingest(ctx, [built("mechanism.decided", {}, { strength: "adopted", source: "human-declared-memory" })], { human: true, seenBy: seenBy() });
  ingest(ctx, [built("mechanism.seen", { site: "a" })], { seenBy: seenBy() });
  const a = answerOf(ctx, { site: "a" });
  assert.deepEqual([a.prevails[0].claim.object, a.prevails[0].tier, a.rivals[0].claim.object], ["mechanism.decided", "adopted", "mechanism.seen"]);
});

test("two answers of the same authority in the same context are AMBIGUOUS -- nothing picks a winner by counting", () => {
  const ctx = world();
  ingest(ctx, [built("mechanism.x", { site: "a" }), built("mechanism.y", { site: "a" })], { seenBy: seenBy() });
  ingest(ctx, [built("mechanism.x", { site: "a" })], { seenBy: seenBy("laptop-b") });
  const a = answerOf(ctx, { site: "a" });
  assert.deepEqual([a.status, a.prevails.length, a.rivals.map((r) => r.claim.object).sort()], ["ambiguous", 0, ["mechanism.x", "mechanism.y"]]);
});

test("a relation that does not compete keeps every object; one nobody declared is kept, answered and uninterpreted", () => {
  const ctx = world();
  ingest(ctx, [candidate({ object: "audit.written" }), candidate({ object: "mail.sent" }), candidate({ relation: "company-internal-link", object: "thing.else" })], { seenBy: seenBy() });
  const out = asked(ctx, {}, "workspace.create");
  const results = out.answers.find((a) => a.relation.id === "results-in");
  assert.deepEqual([results.status, results.prevails.map((r) => r.claim.object).sort()], ["many", ["audit.written", "mail.sent"]]);
  assert.deepEqual(out.uninterpreted, ["company-internal-link", "results-in"], "no vocabulary here gives either a role");
});

test("freshness is MEASURED for the answer: a scope that moved costs current-source authority, never the claim", () => {
  const ctx = world();
  ingest(ctx, [built("mechanism.x", {})], { seenBy: seenBy() });
  assert.equal(answerOf(ctx, {}).prevails[0].tier, "source");
  ctx.source.write("src/app/group.ts", "changed");
  const moved = answerOf(ctx, {});
  assert.deepEqual([moved.prevails[0].claim.object, moved.prevails[0].measured, moved.prevails[0].tier], ["mechanism.x", "stale", "inference"]);
  assert.equal(ctx.know.all()[0].status, "fresh", "reading never restamps");
});

// Measured is one look at the index for every claim, however many there are -- never one per claim.
test("freshness is measured in ONE look at the index however many claims it answers", () => {
  const ctx = world();
  ingest(ctx, [built("mechanism.x", {}), built("mechanism.y", { region: "eu" }, { evidence: ["src/app/workspace.ts"] })], { seenBy: seenBy() });
  const before = ctx.source.calls.fingerprints;
  measured(ctx, ctx.know.all());
  assert.equal(ctx.source.calls.fingerprints - before, 1);
});

// The read side `knowledge claims` answers with freshness measured NOW, never the status a claim was stamped with when
// it was recorded: a commit that moved a claim's scope shows on the next recall.
test("knowledge claims answers with the freshness measured now, never the one stamped at record time", () => {
  const ctx = world();
  ingest(ctx, [built("mechanism.x", {})], { seenBy: seenBy() });
  ctx.source.write("src/app/group.ts", "changed");
  const said = [];
  const log = console.log;
  console.log = (...a) => said.push(a.join(" "));
  try { claims(ctx, ["--for=group.created", "--json"]); } finally { console.log = log; }
  const row = JSON.parse(said.join("\n")).answers.find((a) => a.relation === "is-built-with").prevails[0];
  assert.deepEqual([row.object, row.measured, row.tier], ["mechanism.x", "stale", "inference"]);
});

test("with no task, only what binds is shown; with one, a hint needs a direct hit", () => {
  const ctx = world();
  ingest(ctx, [built("mechanism.x", {})], { seenBy: seenBy() });
  assert.equal(query(ctx.know.all(), { tokens: [], subjects: [], context: {}, near: [] }, ctx.parts).answers.length, 0);
  assert.equal(asked(ctx, {}, "something unrelated entirely").answers.length, 0);
});

test("two claims stand side by side when they name different things and can both hold in one place", () => {
  const named = (object, context = {}, subject = "group.created") => ({ subject, object, context });
  const [x, y] = [named("mechanism.x"), named("mechanism.y")];
  assert.deepEqual(sideBySide([x, named("mechanism.x", { site: "a" }), named("mechanism.y", {}, "group.closed")]), null, "one thing twice, and another subject's");
  assert.deepEqual(sideBySide([x, y]), [x, y]);
  assert.deepEqual(sideBySide([named("mechanism.x", { site: "a" }), named("mechanism.y", { site: "b" })]), null, "never in one place");
  assert.deepEqual(sideBySide([x, named("mechanism.y", { site: "b" })]).map((c) => c.object), ["mechanism.x", "mechanism.y"], "what holds everywhere holds there too");
  assert.deepEqual(sideBySide([named("mechanism.x", { site: "a" }), named("mechanism.y", { tier: "one" })]).map((c) => c.object), ["mechanism.x", "mechanism.y"], "in site a of tier one both do");
  const everywhere = Array.from({ length: 40000 }, (_, i) => named(`mechanism.n${i}`, { site: `s${i}`, tier: "one" }));
  const began = performance.now();
  assert.equal(sideBySide(everywhere), null);
  assert.ok(performance.now() - began < 2000, "however many places one subject is described in");
});

// ---- one question, however many claims speak to it -----------------------------------------------------------------

const PARTS = { relation: (id) => ({ "is-built-with": MECHANISM, "is-seen-in": { id: "is-seen-in", role: "implementation", cardinality: "many" } })[id] ?? null, relations: () => [], interpreters: () => [] };

const crowd = (many, over = () => ({})) => Array.from({ length: many }, (_, i) => ({ id: `k-${i}`, subject: "group.created", relation: "is-built-with", object: `mechanism.n${i}`, context: {}, source: "repository", strength: "observed", layer: "project", status: "fresh", scope: [], evidence: [], ...over(i) }));

const ASKED = { tokens: ["group", "created"], subjects: [], context: { site: "a" }, near: [] };

const quickly = (run, most = 4000) => {
  const began = performance.now();
  const out = run();
  assert.ok(performance.now() - began < most, `${Math.round(performance.now() - began)} ms`);
  return out;
};

test("thirty thousand claims on one question are settled as quickly as they are read, whether they compete or not", () => {
  const ambiguous = quickly(() => query(crowd(30000), ASKED, PARTS).answers[0]);
  assert.deepEqual([ambiguous.status, ambiguous.rivals.length], ["ambiguous", 30000]);
  const known = quickly(() => query(crowd(30000, (i) => (i === 7 ? { context: { site: "a" } } : {})), ASKED, PARTS).answers[0]);
  assert.deepEqual([known.status, known.prevails.map((r) => r.claim.object), known.rivals.length], ["known", ["mechanism.n7"], 29999]);
  const many = quickly(() => query(crowd(30000, () => ({ relation: "is-seen-in" })), ASKED, PARTS).answers[0]);
  assert.deepEqual([many.status, many.prevails.length, many.rivals.length], ["many", 30000, 0]);
});

test("a walk through a subject two hundred thousand claims are about ends, and an extension's needs are read once", () => {
  const claims = crowd(200000, () => ({ relation: "is-seen-in" }));
  assert.equal(quickly(() => derive(claims, ASKED, PARTS), 8000).truncated, true, "bounded by the walk, and said");
  const reader = { id: "reader", from: "ext", understands: ["is-seen-in"], interpret: (h) => ({ needs: h.claims.map((c) => ({ capability: "stock.view.read", because: [c.id], proves: { subject: c.subject } })) }) };
  const info = new Map(claims.slice(0, 20000).map((c) => [c.id, { tier: "source", grade: "holds" }]));
  const out = quickly(() => interpreted({ interpreters: () => [reader] }, claims.slice(0, 20000), ASKED, info));
  assert.deepEqual([out.needs.length, out.needs[0].because, out.problems], [12, ["k-0"], []]);
});

// Said the slow way, claim by claim: r wins when every other claim names the same object or holds in a context r's nests.
const winnerOf = (rows) => ((won) => (new Set(won.map((c) => c.object)).size === 1 ? won[0].id : null))(rows.filter((r) => rows.every((o) => o === r || o.object === r.object || narrower(r.context, o.context))));

test("the one that wins by nesting is the one the rule names claim by claim, over two thousand drawn questions", () => {
  const PLACES = [{}, { site: "a" }, { tier: "one" }, { site: "a", tier: "one" }, { site: "a", tier: "one", mode: "x" }];
  const ask = { ...ASKED, context: { site: "a", tier: "one", mode: "x" } };
  let won = 0;
  for (let seed = 1; seed <= 2000; seed += 1) {
    const draw = ((x) => (n) => (x = (x * 48271) % 2147483647) % n)(seed * 7919);
    const drawn = crowd(1 + draw(6), () => ({ object: `mechanism.${"xyz"[draw(3)]}`, context: PLACES[draw(PLACES.length)] })).map((c, i, all) => ({ ...c, kept: all.findIndex((o) => o.object === c.object && JSON.stringify(o.context) === JSON.stringify(c.context)) === i })).filter((c) => c.kept);
    const answer = query(drawn, ask, PARTS).answers[0];
    const one = new Set(drawn.map((c) => c.object)).size === 1;
    assert.deepEqual([answer.status, one ? null : answer.prevails[0]?.claim.id ?? null], [one || winnerOf(drawn) ? "known" : "ambiguous", one ? null : winnerOf(drawn)], `question ${seed}: ${JSON.stringify(drawn)}`);
    won += one || !winnerOf(drawn) ? 0 : 1;
  }
  assert.ok(won > 200, "and it had something to decide");
});

function printed(run) {
  const [was, lines] = [console.log, []];
  console.log = (...a) => lines.push(a.join(" "));
  try { run(); } finally { console.log = was; }
  return lines.join("\n");
}

test("a line names seven of the others and counts the rest, however many disagree", () => {
  const ctx = world();
  ingest(ctx, Array.from({ length: 12 }, (_, i) => built(`mechanism.n${i}`, {})), { seenBy: seenBy() });
  assert.match(printed(() => claims(ctx, ["--subject=group.created"])), /AMBIGUOUS {3}group\.created is-built-with: (mechanism\.n\d+ \(source\) \| ){7}… and 5 more — nothing ranks them/);
  ingest(ctx, [built("mechanism.decided", {}, { strength: "adopted", source: "human-declared-memory" })], { human: true, seenBy: seenBy() });
  assert.match(printed(() => claims(ctx, ["--subject=group.created"])), /outranks (mechanism\.n\d+ \(source\), ){6}mechanism\.n\d+ \(source\) and 5 more/);
  const id = ctx.know.all().find((c) => c.object === "mechanism.decided").id;
  assert.deepEqual(printed(() => why(ctx, [id])).split("\n").filter((l) => l.startsWith("RIVAL")).map((l) => l.includes("… and 5 more")), [...Array(7).fill(false), true]);
  const again = printed(() => record({ ...ctx, read: () => JSON.stringify(built("mechanism.new", {})) }, []));
  assert.deepEqual([again.split("\n").filter((l) => l.includes("rival:")).length, again.includes("rival: … and 6 more")], [8, true]);
});

test("the answer as JSON holds every row, or as many a side as it was asked for, and counts them all either way", () => {
  const ctx = world();
  ingest(ctx, Array.from({ length: 150 }, (_, i) => built(`mechanism.n${i}`, {})), { seenBy: seenBy() });
  const said = (...args) => JSON.parse(printed(() => claims(ctx, ["--subject=group.created", "--json", ...args]))).answers.map((a) => [a.status, a.rivals.length, a.counts]);
  const counts = { prevails: 0, rivals: 150, conditional: 0 };
  assert.deepEqual([said(), said("--rows=50")], [[["ambiguous", 150, counts]], [["ambiguous", 50, counts]]]);
  for (const wrong of ["--rows=0", "--rows=many", "--rows=-3"]) assert.throws(() => claims(ctx, ["--subject=group.created", "--json", wrong]), (e) => e instanceof Refused && /1 or more/.test(e.message));
});
