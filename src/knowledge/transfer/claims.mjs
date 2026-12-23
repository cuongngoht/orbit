// The claims' side of a transfer (0.7.0, ADR 0066): which of them may leave this machine, and what one that arrives is
// worth here. src/transfer/ carries them and decides neither.
//
// A claim travels as its triple, its context and what it cites -- beside what its scopes hashed to when it was read, and
// one word for how it stood there. Nothing anybody COUNTED goes with it: a session is a session of one machine, so how
// many confirmed it, when each did and what a person decided about it are all left where they happened.
//
// One that arrives is a candidate, handed to the one door every claim is written through (src/knowledge/ingest.mjs). It
// lands as `imported`, with no session behind it: a gate that enforced it there was seen by nobody here, a decision made
// there is advice here, and a record it cites is a record of another machine's. The first session here that sees the same
// thing for itself takes it over from the start.
//
// Two claims that disagree are never settled on the way in: both are kept where a strategy asks for both, and the query
// ranks them on every read, as it does any two (src/knowledge/query.mjs).
import { relationProblems } from "../../extensions/knowledge-v1.mjs";
import { FRESH, factState, measure } from "../../freshness.mjs";
import { sha } from "../../hash.mjs";
import { NO_SUPPORT, ownWords, stoodOf } from "../../memory/support.mjs";
import { IMPORTED, MOVED, breaks, carriedOf, isImported, listed, originOf, present, revisionOf, weighed } from "../../portable.mjs";
import { candidateFindings, candidateOf } from "../candidate.mjs";
import { CLAIM_FIELDS, STAMPED } from "../fields.mjs";
import { MAX_CLAIMS, ingest, withdraw } from "../ingest.mjs";
import { canonical, claimId, isReference, pathsIn, said, watched } from "../model.mjs";
import { rivalsOf } from "../query.mjs";
import { carriedAs, claimableByObserver, roleRow, sourceRow, storedAt } from "../vocab.mjs";
import { relationOf } from "../vocabulary.mjs";

// `ctx` is the knowledge context cli/knowledge.mjs builds, its vocabulary offered.
export function claimsTransfer(ctx) {
  return { category: "knowledge", title: "Knowledge claims", schemaVersion: 1, next: (ids) => askingAbout(ctx, ids), reasons: REASONS, idOf: claimId, ...leaving(ctx), ...arriving(ctx), list: () => listOf(ctx), bound: () => ({ most: MAX_CLAIMS, held: ctx.know.count() }) };
}

// `knowledge claims` answers about a subject, so the line asks about one or two of the ones that came.
const askingAbout = (ctx, ids) => ((subjects) => ({ run: `node <engine>/cli/knowledge.mjs claims --subject=${subjects.join(",")}`, says: "shows what is known of that here now, each answer with how far to trust it" }))([...new Set(ids.slice(0, 2).map((id) => ctx.know.find(id)?.subject).filter(Boolean))]);

// ---- leaving -----------------------------------------------------------------------------------------------------

const REASONS = {
  "host-memory": "came from a host's own memory of a session, not from this project",
  "wider-than-this-project": "is declared for more than this project, by an organisation that declares it on the other machine too",
};

const STAYS = [
  { reason: "host-memory", when: (c) => sourceRow(c.source)?.host === true },
  { reason: "wider-than-this-project", when: (c) => !storedAt(c.layer) },
];

function listOf(ctx) {
  const kept = ctx.know.model().model?.scopes ?? {};
  return [...ctx.know.all(), ...(ctx.declared?.().claims ?? [])].map((claim) => ({ id: claim.id, record: claim, kept, reason: STAYS.find((s) => s.when(claim))?.reason ?? null }));
}

const OURS = new Set([...STAMPED, "layer"]);

// A record another machine's engine stamped is no record of this one's, and an id made there may even be the id of
// something else here. So what a claim cites is kept as THAT machine's, and leaves again as it first was.
const theirs = (refs, pkg) => refs.map((ref) => (isReference(ref) ? `transfer:${pkg}#${ref}` : ref));

const asCited = (refs) => refs.map((ref) => String(ref).replace(/^transfer:pkg-[0-9a-f]{12}#/, ""));

const valueOf = (claim) => present({ ...Object.fromEntries(Object.entries(claim).filter(([k]) => !OURS.has(k))), because: ownWords(claim.because), evidence: asCited(claim.evidence ?? []), ...(isImported(claim) ? { source: claim.origin.source, strength: claim.origin.strength } : {}) });

// What each scope hashed to when this claim was last read, as far as this store can tell. The room keeps one baseline a
// scope, shared by every claim that watches it, and the claim's own fingerprint says whether they are still the ones IT
// was read against. In order:
//
//   they are, and it was read clean       they are what it was read against
//   they are, over uncommitted edits      nothing: what was read is in no commit another machine could hold
//   it was read clean, and they are not   nothing: a neighbour's reading has moved one since
//   no one reading covered all it cites   it was confirmed file by file, and is held to what this store holds it to
const READ = [
  { when: (claim, hashes) => claim.fingerprint === sha(hashes.join("\n")), says: (claim) => claim.status === FRESH },
  { when: (claim) => claim.status === FRESH, says: () => false },
  { when: () => true, says: () => true },
];

function readAt({ record, kept }) {
  const scopes = watched(record).map((s) => [s, kept[s]?.hash]);
  const row = READ.find((r) => r.when(record, scopes.map(([, hash]) => hash)));
  return row.says(record) ? Object.fromEntries(scopes.filter(([, hash]) => hash)) : {};
}

const readHere = (row) => ({ stood: stoodOf(row.record.support ?? NO_SUPPORT), commit: row.record.commit, at: row.record.at, scopes: readAt(row) });

const cites = (value) => [...new Set([...watched(value), ...pathsIn(value.evidence)])];

const leaving = (ctx) => ({
  select: (rows) => rows,
  serialize: (row) => ({ id: row.id, value: valueOf(row.record), origin: carriedOf(row.record, readHere(row)) }),
  label: said,
  paths: cites,
  needs: (value) => [{ kind: "subject", id: value.subject }, ...cites(value).map((id) => ({ kind: "evidence", id })), ...(roleRow(relationOf(ctx.parts, value.relation).role)?.needs ? [{ kind: "capability", id: value.object }] : [])],
});

// ---- arriving ----------------------------------------------------------------------------------------------------

const arriving = (ctx) => ({
  validate: (entry) => faults(entry.value),
  has: (id) => ctx.know.has(id),
  compare: (entries, doc) => compared(ctx, entries, doc),
  plan: (row, action) => DECLINES[action]?.(row) ?? null,
  apply: (steps, by) => written({ ...ctx, now: () => by.now }, steps, by),
  images: (ids) => ids.map((id) => ({ id, image: ctx.know.find(id) })),
  verify: (steps, by) => stood(ctx, steps, by),
  revert: (steps, by) => withdraw(ctx, steps, { operation: by.operation }),
});

// The candidate contract as the engine's own door holds it: a source only the engine stamps and a strength only a person
// sets are both what the OTHER machine says about its claim, and neither is what it lands as.
const CARRIED = { stamped: true, trusted: true, gates: { has: () => true } };

// `scheme:id#record`, and nothing a sentence could be written in.
const REFERENCE = /^[a-z][a-z0-9-]{1,31}:[A-Za-z0-9._-]{1,128}(#[A-Za-z0-9._-]{1,128})?$/;

const faults = (value) => [
  ...breaks("a knowledge claim", [...candidateFindings(value, "it", CARRIED), ...Object.keys(value).filter((k) => OURS.has(k)).map((k) => `${k} is stamped`)], CLAIM_FIELDS),
  ...(sourceRow(value.source)?.host || value.source === IMPORTED ? ["its source is one no package may give"] : []),
  ...([value.evidence ?? []].flat().some((ref) => isReference(ref) && !REFERENCE.test(ref)) ? ["it cites a record in words no record of an engine has"] : []),
];

function compared(ctx, entries, doc) {
  const world = worldOf(ctx, entries, doc);
  return entries.map((e) => rowOf(e, world));
}

const held = (claim) => ({ scope: watched(claim), origin: claim.origin });

const carried = (e) => ({ scope: watched(e.value), origin: { scopes: e.origin.scopes ?? {} } });

// What a claim is ABOUT, where it holds: two that share it and name different objects may disagree.
const aboutOf = (c) => JSON.stringify([c.subject, c.relation, canonical(c.context)]);

// One read of the room, one listing and one git call, whatever the number of claims.
function worldOf(ctx, entries, doc) {
  const claims = ctx.know.all();
  const about = grouped(claims);
  const near = [...new Set(entries.map((e) => aboutOf(e.value)))].flatMap((key) => about.get(key) ?? []);
  return { about, has: ctx.know.has, here: new Map(claims.map((c) => [c.id, c])), parts: withTheirWords(ctx.parts, doc), tracked: ctx.tracked(), scopes: measure([...entries.map(carried), ...near.map(held)], ctx.know.model().model, ctx.source) };
}

function grouped(claims) {
  const about = new Map(claims.map((c) => [aboutOf(c), []]));
  for (const c of claims) about.get(aboutOf(c)).push(c);
  return about;
}

// Whether two objects of one relation compete is the relation's own row, and a package brings the rows its project
// declared. One declared here is read first, whatever the package says of it.
function withTheirWords(parts, doc) {
  const rows = (doc.categories.vocabulary?.entries ?? []).filter((e) => !relationProblems(e.value, "it").length);
  const brought = new Map(rows.map((e) => [e.value.id, e.value]));
  return { relation: (id) => parts.relation(id) ?? brought.get(id) ?? null };
}

function rowOf(e, w) {
  const here = w.here.get(e.id) ?? null;
  const facing = here ? [here] : rivalsOf(w.about.get(aboutOf(e.value)) ?? [], { ...e.value, id: e.id, context: canonical(e.value.context) }, w.parts);
  const found = { damaged: here === null && w.has(e.id), missing: cites(e.value).filter((p) => p !== "." && !w.tracked.has(p)), held: facing.length > 0, same: here !== null, imported: facing.length > 0 && facing.every(isImported), decided: facing.some((c) => !claimableByObserver(c.strength)), here: freshest(facing, w.scopes), there: factState(carried(e), w.scopes) };
  return { id: e.id, ...weighed(found), before: revisionOf(here), status: found.there, imported: found.imported, here: facing.length ? listed(facing.map(said)) : null };
}

function freshest(claims, scopes) {
  const states = claims.map((c) => factState(held(c), scopes));
  return states.includes(FRESH) ? FRESH : states[0] ?? null;
}

// What this room will not do about a claim, and why; an action it takes says nothing.
const DECLINES = {
  refresh: (row) => (row.imported ? null : "what is here is what a session on this machine saw, and a package never overwrites it"),
  replace: () => "one claim never replaces another here: `knowledge record --human` is how a person settles which holds, and `--strategy=merge` keeps both until then",
};

// ---- writing, and what stands ----------------------------------------------------------------------------------------

const landing = (step, by) => candidateOf({ ...step.value, evidence: theirs(step.value.evidence, by.package), source: IMPORTED, strength: carriedAs(step.value.strength), origin: originOf(step.origin, by.package, { source: step.value.source, strength: step.value.strength }) });

function written(ctx, steps, by) {
  const decided = ingest(ctx, steps.map((s) => landing(s, by)), { operation: by.operation, expected: new Map(steps.map((s) => [s.id, s.before])) });
  const passed = steps.filter((s, i) => !decided[i].claim);
  const mine = new Map((passed.length ? stood(ctx, passed, by) : []).filter((s) => s.stands).map((s) => [s.id, s.revision]));
  return steps.map(({ id }, i) => ((after) => (after ? { id, after } : { id, kept: MOVED }))(revisionOf(decided[i].claim) ?? mine.get(id)));
}

// Whether what is there now is what THIS import wrote, read off the line it journaled before it wrote anything -- so a
// claim the import left just before it was cut short is known for its own, and one a session touched since is not.
function stood(ctx, steps, by) {
  const wrote = new Map(ctx.know.journalLines().filter((l) => l.operation === by.operation).map((l) => [l.claimId, revisionOf(l.result)]));
  return steps.map(({ id }) => ((revision) => ({ id, revision, stands: revision !== null && revision === wrote.get(id) }))(revisionOf(ctx.know.find(id))));
}
