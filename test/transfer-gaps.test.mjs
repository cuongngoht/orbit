// WHAT IS ASKED HERE while a package is in force, and what is left of that once it has been taken back (0.7.0, ADR 0066).
// A run here reads gaps off claims, a package's among them. With those gone nothing implies some of the gaps any more, and
// something else still implies others: only another run can say which, so an account names the run. Scenario 35, over
// histories drawn by lot in which the question itself is asked every time, and held to what follows from that:
//
//   what a run closes, nothing here implies           whichever of its reasons that run had come to
//   what is open once no account names any more,      something here implies: no gap is left behind without a word
//   and what is open after a run about everything     is what is open on a computer no package ever came to
//
// What each part of the rule is there for: test/transfer-knowledge.test.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Refused } from "../src/errors.mjs";
import { derive } from "../src/knowledge/derive.mjs";
import { ingest } from "../src/knowledge/ingest.mjs";
import { decided, mayClose, needKey, opportunityId, settle } from "../src/knowledge/opportunities.mjs";
import { verify } from "../src/knowledge/views/verify.mjs";
import { accountOf } from "../src/transfer/account.mjs";
import { captured } from "./fakes/intelligence.mjs";
import { registryOf } from "./fakes/knowledge.mjs";
import { carriedOut, packageOf, survived, takenBack } from "./fakes/transfer-rounds.mjs";
import { diskOf, ownersOn } from "./fakes/transfer-world.mjs";

// What two operations cause, where that shows, and what it takes to look there: more than one way leads to most of it.
const CLAIMS = [
  ["order.place", "causes", "stock.reserved"], ["order.place", "causes", "ledger.posted"], ["order.cancel", "causes", "stock.reserved"],
  ["stock.reserved", "watched-by", "stock.view"], ["ledger.posted", "watched-by", "stock.view"], ["ledger.posted", "watched-by", "ledger.book"],
  ["stock.view", "asks-for", "stock.view.read"], ["stock.view", "asks-for", "ledger.inspect"], ["ledger.book", "asks-for", "ledger.inspect"], ["order.place", "asks-for", "mail.box.read"],
].map(([subject, relation, object]) => ({ subject, relation, object, context: {}, evidence: ["src/orders/place.mjs"], source: "repository", strength: "observed" }));

const SUBJECTS = [...new Set(CLAIMS.map((c) => c.subject))];
const CAPABILITIES = ["stock.view.read", "ledger.inspect", "mail.box.read"];

// What the relations of the later steps mean is said by a package, or by somebody here, and by nobody else.
const MEANS = [["watched-by", "observation"], ["asks-for", "capability"]];
const ROLES = ["consequence", "implementation", "observation", "capability"];

// ---- one history, drawn before anything is done, so that two computers can go through the same --------------------------

const drawn = (seed) => () => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed / 2147483648);

const lots = (random) => ({ random, pick: (list) => list[Math.floor(random() * list.length)], some: (list, share) => list.filter(() => random() < share) });

const DRAWS = [
  { until: 0.32, act: ({ random, pick, some }) => ({ does: "brings", claims: some(CLAIMS, 0.6), words: some(MEANS, 0.8).map(([id, role]) => [id, random() < 0.85 ? role : pick(ROLES)]), strategy: pick(["preserve-local", "merge", "replace"]) }) },
  { until: 0.62, act: ({ some }) => ({ does: "asks", subjects: some(SUBJECTS, 0.5), provided: some(CAPABILITIES, 0.15) }) },
  { until: 0.72, act: ({ some }) => ({ does: "records", claims: some(CLAIMS, 0.2) }) },
  { until: 0.8, act: ({ pick }) => ({ does: "decides", capability: pick(CAPABILITIES), action: pick(["defer", "accept", "ignore", "reopen"]) }) },
  { until: 0.85, act: ({ some }) => ({ does: "declares", words: some(MEANS, 0.5) }) },
  { until: 1, act: ({ pick }) => ({ does: "back", nth: pick([0, 1, 2, 3]) }) },
];

function history(seed) {
  const by = lots(drawn(seed * 7919));
  const acts = Array.from({ length: 9 }, () => ((x) => DRAWS.find((d) => x < d.until).act(by))(by.random()));
  return [{ does: "records", claims: by.some(CLAIMS, 0.3) }, ...acts, ...[3, 1, 0, 2, 5, 4, 6, 7, 8].map((nth) => ({ does: "back", nth }))];
}

// ---- what is done to a computer ---------------------------------------------------------------------------------------------

const worded = (words) => words.map(([id, role]) => ({ id, role, cardinality: "many", doc: `what ${id} means` }));

const DOES = {
  brings: (m, o, { claims, words, strategy }) => m.never || m.imports.push(carriedOut(m.disk, packageOf(o, [...worded(words).map((w) => ["vocabulary", w]), ...claims.map((c) => ["knowledge", c])]), strategy)?.id ?? null),
  asks: (m, _o, { subjects, provided }) => subjects.length && asks(m, subjects, provided),
  records: (_m, o, { claims }) => claims.length && ingest(o.world, claims, { seenBy: { host: "laptop-b", at: o.world.now() } }),
  declares: (m, o, { words }) => m.disk.write(`${o.know.paths.vocabulary}/ours.json`, JSON.stringify({ relations: worded(words) })),
  decides,
  back: (m, _o, { nth }) => m.imports[nth] && takenBack(m.disk, m.imports[nth]),
};

function decides(m, o, { capability, action }) {
  const doc = o.know.opportunity(opportunityId(capability));
  const { error } = survived(() => doc && settle(o.world, [decided(doc, action, { at: o.world.now(), workflow: "cli" })]));
  assert.ok(!error || error instanceof Refused, error?.stack);
  if (doc && !error) m.decided.add(doc.id);
}

const reasons = (o, subject) => derive(o.know.all(), { tokens: [], subjects: [subject], context: {}, near: [], changed: [], limit: 100 }, o.world.parts).needs.map((n) => needKey({ ...n.proves, capability: n.capability, context: n.context }));

const isImplied = (o, gap) => (need) => reasons(o, need.subject).includes(needKey({ ...need, capability: gap.capability }));

// The question, as somebody here asks it.
function asks(m, subjects, provided = []) {
  const o = ownersOn(m.disk);
  const open = o.know.opportunities().filter(mayClose);
  captured(() => verify({ ...o.world, effective: () => registryOf(provided.map((id) => ({ id, doc: "it is here" }))) }, [`--subject=${subjects.join(",")}`, "--json"]));
  const closed = open.filter((d) => o.know.opportunity(d.id).state === "stale");
  assert.deepEqual(closed.filter((d) => d.needs.some(isImplied(o, d))).map((d) => d.capability), [], `${m.says}: closed, and implied still`);
}

function lived(acts, says, never = false) {
  const m = { disk: diskOf(), imports: [], decided: new Set(), never, says };
  for (const act of acts) DOES[act.does](m, ownersOn(m.disk), act);
  return m;
}

// ---- what is left ---------------------------------------------------------------------------------------------------------------

const namedIn = (m) => m.imports.filter(Boolean).flatMap((id) => ((a) => (a.foundSince.length ? a.next.filter((n) => n.run.includes("verify --subject=")) : []))(accountOf({ ...ownersOn(m.disk), files: m.disk }, id)));

function followed(m) {
  const runs = [];
  for (let named = namedIn(m); named.length; named = namedIn(m)) {
    runs.push(named[0].run);
    assert.ok(runs.length < 12, `${m.says}: it does not end, ${runs.join(" · ")}`);
    asks(m, named[0].run.split("--subject=")[1].split(","));
  }
  return runs.length;
}

const openOn = (m) => ownersOn(m.disk).know.opportunities().filter(mayClose);

const spelled = (m, but) => openOn(m).filter((d) => !but.has(d.id)).map((d) => [d.capability, d.needs.map(needKey).sort()]).sort();

test("35: whoever runs what the accounts name is left with the gaps something here implies, and no run closes one of those", () => {
  const runs = [];
  for (let seed = 1; seed <= 60; seed += 1) {
    const [acts, says] = [history(seed), `history ${seed}`];
    const m = lived(acts, says);
    runs.push(followed(m));
    const o = ownersOn(m.disk);
    assert.deepEqual(openOn(m).filter((d) => !d.needs.every(isImplied(o, d))).map((d) => d.capability), [], `${says}: open, implied by nothing here, and not named`);
    const other = lived(acts, says, true);
    for (const one of [m, other]) SUBJECTS.forEach((s) => asks(one, [s]));
    const but = new Set([...m.decided, ...other.decided]);
    assert.deepEqual(spelled(m, but), spelled(other, but), says);
  }
  assert.ok(runs.filter(Boolean).length > 20, `${runs.filter(Boolean).length} of them had something to ask again`);
});
