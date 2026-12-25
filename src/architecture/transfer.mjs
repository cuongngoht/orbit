// The architecture room's side of a transfer (0.7.0, ADR 0066): which of its facts may leave this machine, and what one
// that arrives is worth here. src/transfer/ carries them and decides neither -- it is handed this object by the
// composition root and asks it.
//
// A fact travels as what it SAYS -- its kind, subject, statement, scope, evidence, and how sure the machine that read it
// was -- beside what its scopes hashed to when it was read. None of what a machine stamps goes with it.
//
// One that arrives lands as `imported`: a source this room's own table calls unverified, whatever it was called there;
// at most `possible`; and held, for as long as it is here, to what IT was read from (src/freshness.mjs). So it answers a
// question at once, marked for what it is, and never passes for something this machine looked at. The next local scan
// that derives the same fact simply writes its own over it, as it does over any fact of its own.
//
// Facts are ALL it brings. What this machine has read of the project is kept beside them, and no package has a word in
// it: neither in what it says of itself nor in what it covers. A checkout nothing here has scanned still gets its first
// scan (facts.mjs, ensure.mjs), and there is nothing about one to take back.
//
// What stays behind: a host's own memory of a session, and a fact with no evidence in the repository at all -- what this
// engine can verify is read off THIS machine's stored project.json, and the destination reads its own.
import { factState, measure } from "../freshness.mjs";
import { canonicalJson } from "../hash.mjs";
import { IMPORTED, MOVED, breaks, carriedOf, imagesOf, isImported, leftAlone, originOf, revisionOf, standsAs, weighed } from "../portable.mjs";
import { FACT_FIELDS, KIND_FIELDS, STAMPED } from "./fields.mjs";
import { factFindings, factId, makeFact, worded } from "./model.mjs";
import { trackedSet } from "./record.mjs";
import { UNKNOWN_END } from "./relations.mjs";
import { CONFIG_SCOPE } from "./source.mjs";
import { routes, sourceRow } from "./vocab.mjs";

// Re-stamped by a freshness check, so it says nothing about whether anybody touched the fact.
const VOLATILE = ["status"];

const revision = (fact) => revisionOf(fact, VOLATILE);

export function architectureTransfer({ arch, source }) {
  const c = { arch, source, local: null };
  return { category: "architecture", title: "Architecture facts", schemaVersion: 1, next: () => NEXT, reasons: REASONS, idOf: factId, ...leaving, ...arriving(c), list: () => listOf(c) };
}

const NEXT = { run: "node <engine>/cli/architecture.mjs ensure", says: "reads this project itself if nothing here has yet, and only what moved if something has" };

// ---- leaving -----------------------------------------------------------------------------------------------------

const REASONS = {
  "host-memory": "came from a host's own memory of a session, not from this project",
  "machine-configuration": "was read from this machine's stored configuration, and cites nothing in the repository",
};

const STAYS = [
  { reason: "host-memory", when: (f) => sourceRow(f.source)?.host === true },
  { reason: "machine-configuration", when: (f) => outside(f) },
];

const outside = (value) => [value.evidence ?? []].flat().every((p) => p === CONFIG_SCOPE);

function listOf(c) {
  const [facts, { model }] = [c.arch.all(), c.arch.model()];
  const now = measure(facts, model, c.source);
  return facts.map((fact) => ({ id: factId(fact), record: fact, kept: model?.scopes ?? {}, now, reason: STAYS.find((s) => s.when(fact))?.reason ?? null }));
}

const OURS = new Set([...STAMPED, "id", "origin"]);

// What a fact says, and what it was called where it was READ: an import that is exported again is still the first
// machine's reading, so sending a fact on changes nothing about it.
const valueOf = (fact) => ({ ...Object.fromEntries(Object.entries(worded(fact)).filter(([k]) => !OURS.has(k))), ...(isImported(fact) ? { source: fact.origin.source, confidence: fact.origin.confidence } : {}) });

// The hash each scope had when the fact was read. Its own fingerprint is the first scope's, and dates the fact itself;
// the others are what the last scan recorded, which is what this store would hold the fact to. A scope with uncommitted
// edits is said to nobody: its hash is the index's, and what was read there is not what another checkout holds.
const readAt = (row) => Object.fromEntries((row.record.scope ?? []).map((s, i) => [s, (i === 0 ? row.record.fingerprint : null) ?? row.kept[s]?.hash]).filter(([s, hash]) => hash && !row.now[s]?.dirty));

const leaving = {
  select: (rows) => rows,
  serialize: (row) => ({ id: row.id, value: valueOf(row.record), origin: carriedOf(row.record, { commit: row.record.commit, at: row.record.at, scopes: readAt(row) }) }),
  label: (value) => value.statement,
  paths: (value) => [...(value.scope ?? []), ...(value.evidence ?? [])],
  needs: (value) => [...(value.evidence ?? []).map((id) => ({ kind: "evidence", id })), ...partsOf(value).map((key) => ({ kind: "record", category: "architecture", id: factId({ kind: "node", key }), name: key }))],
  offers: (value) => describedBy(value).map((id) => ({ kind: "subject", id })),
};

// What a fact is a description OF, in the words something else might name it by: a part by its name, a capability by its
// word, a module by the folder it is. The other kinds describe a rule and not a thing.
const describedBy = (value) => [value.name, value.capability, value.kind === "module" ? value.key.split("/").at(-1) : null].filter((x) => typeof x === "string" && x !== "");

// The parts of the running system a graph fact names: an edge's two ends, and what a node belongs to.
const partsOf = (value) => [value.from, value.to, value.of].filter((key) => typeof key === "string" && key !== UNKNOWN_END);

// ---- arriving ----------------------------------------------------------------------------------------------------

const arriving = (c) => ({
  validate: (entry) => faults(entry.value),
  has: (id) => c.arch.find(id) !== null,
  compare: (entries) => compared(c, entries),
  plan: (row, action) => DECLINES[action]?.(row) ?? null,
  apply: (steps, by) => c.arch.transact(() => steps.map((s) => written(c, s, by)), by.still),
  recover: () => c.arch.quiet(),
  images: (ids) => imagesOf(ids, c.arch.find, revision),
  verify: (steps, by) => steps.map((s) => stood(s, standsAs(revision(c.arch.find(s.id)), () => c.arch.damaged(s.id)), by)),
  revert: (steps, by) => c.arch.transact(() => steps.map((s) => reverted(c, s)), by.still),
  madeSure: () => c.arch.madeSure(),
});

// A record made for the store carries what only a store may say; one that arrives saying it is not a fact's content.
const faults = (value) => [
  ...breaks("an architecture fact", [...factFindings(value), ...Object.keys(value).filter((k) => OURS.has(k)).map((k) => `${k} is stamped`)], FACT_FIELDS),
  ...(sourceRow(value.source)?.stamped || sourceRow(value.source)?.host ? ["its source is one no package may give"] : []),
  ...(outside(value) ? ["it cites nothing in a repository"] : []),
];

function compared(c, entries) {
  const world = worldOf(c, entries);
  return entries.map((e) => rowOf(e, world));
}

const theirs = (e) => ({ scope: e.value.scope, origin: { scopes: e.origin.scopes ?? {} } });

// One listing, one read of the room and one git call, whatever the number of facts.
function worldOf(c, entries) {
  const here = new Map(c.arch.all().map((f) => [f.id, f]));
  const rivals = entries.map((e) => here.get(e.id)).filter(Boolean);
  return { here, damaged: c.arch.damaged, tracked: trackedSet(c.source.files() ?? []), scopes: measure([...entries.map(theirs), ...rivals], c.arch.model().model, c.source) };
}

// `.` is the whole tree, and the stored configuration is a scope every project answers for.
const held = (w, path) => path === "." || path === CONFIG_SCOPE || w.tracked.has(path);

const SAYS = ["statement", "scope", ...Object.keys(KIND_FIELDS)];

const says = (value) => canonicalJson(SAYS.map((k) => value[k] ?? null));

function rowOf(e, w) {
  const here = w.here.get(e.id) ?? null;
  const fresh = { here: here && factState(here, w.scopes), there: factState(theirs(e), w.scopes) };
  const found = { damaged: here === null && w.damaged(e.id), missing: [...new Set([...e.value.scope, ...e.value.evidence])].filter((p) => !held(w, p)), held: here !== null, same: here !== null && says(worded(here)) === says(e.value), imported: isImported(here), ...fresh };
  return { id: e.id, ...weighed(found), before: revision(here), status: fresh.there, imported: found.imported, here: here?.statement ?? null };
}

// What this room will not do about a record, and why; an action it takes says nothing.
const DECLINES = {
  refresh: (row) => (row.imported ? null : "what is here is this machine's own reading: `architecture ensure` re-reads what moved"),
  unite: () => "one subject has one fact here, so the two cannot stand beside each other",
};

// ---- writing, and taking back ---------------------------------------------------------------------------------------

// One that could be acted on becomes one that may only be shown; `unknown` stays unknown. Importing never raises a
// confidence.
const lowered = (confidence) => (routes(confidence) ? "possible" : confidence);

const landed = (step, by) => makeFact({ ...step.value, source: IMPORTED, confidence: lowered(step.value.confidence), origin: originOf(step.origin, by.package, { source: step.value.source, confidence: step.value.confidence }) }, { now: () => by.now, status: step.status });

// A file under its name that nothing here can read is somebody's to look at, and stood there for nobody's plan.
const unread = (c, id) => c.arch.find(id) === null && c.arch.has(id);

function written(c, step, by) {
  if (revision(c.arch.find(step.id)) !== step.before || unread(c, step.id)) return { id: step.id, kept: MOVED };
  c.arch.save(landed(step, by));
  return { id: step.id, after: revision(c.arch.find(step.id)) };
}

// Whether what is there now is what this import writes, to the letter: anything done to it since is somebody's here.
const stood = (step, here, by) => ({ id: step.id, revision: here, stands: here === revision(landed(step, by)) });

const reverted = (c, step) => leftAlone(c.arch.find(step.id), step, VOLATILE, () => c.arch.damaged(step.id)) ?? putBack(c, step);

function putBack(c, { id, image }) {
  if (image) c.arch.save(image);
  if (!image) c.arch.remove(id);
  return { id, reverted: true };
}
