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
import { FRESH, factState, measure } from "../../freshness.mjs";
import { groupedBy } from "../../grouped.mjs";
import { accounted, carriedIn, readingOf, standing } from "../../memory/carried.mjs";
import { ownWords } from "../../memory/support.mjs";
import { IMPORTED, breaks, carriedOf, imagesOf, isImported, listed, originOf, present, remembered, weighed } from "../../portable.mjs";
import { candidateFindings, candidateOf } from "../candidate.mjs";
import { CLAIM_FIELDS, ENVELOPE_FIELDS, STAMPED } from "../fields.mjs";
import { MAX_CLAIMS, ingest, memoryOf, recover, withdraw } from "../ingest.mjs";
import { aboutOf, claimId, isReference, makeClaim, pathsIn, revision, said, watched, worded } from "../model.mjs";
import { restsOn, unfounded } from "../opportunities.mjs";
import { carriedAs, claimableByObserver, competes, roleRow, sourceRow, storedAt } from "../vocab.mjs";
import { relationOf } from "../vocabulary.mjs";
import { wordsBrought } from "./vocabulary.mjs";

// `ctx` is the knowledge context cli/knowledge.mjs builds, its vocabulary offered.
export function claimsTransfer(ctx) {
  return { category: "knowledge", title: "Knowledge claims", schemaVersion: 1, next: (ids) => askingAbout(ctx, ids), reasons: REASONS, idOf: claimId, ...leaving(ctx), ...arriving(ctx), list: () => listOf(ctx), bound: () => ({ most: MAX_CLAIMS, held: ctx.know.count() }) };
}

// `knowledge claims` answers about a subject, so the line asks about one or two of the ones that came and are still here.
function askingAbout(ctx, ids) {
  const subjects = [...new Set(ids.slice(0, 2).map((id) => ctx.know.find(id)?.subject).filter(Boolean))];
  return subjects.length ? { run: `node <engine>/cli/knowledge.mjs claims --subject=${subjects.join(",")}`, says: "shows what is known of that here now, each answer with how far to trust it" } : null;
}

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

const OURS = new Set([...STAMPED, "layer", ...Object.keys(ENVELOPE_FIELDS)]);

// A record another machine's engine stamped is no record of this one's, and an id made there may even be the id of
// something else here. So what a claim cites is kept as THAT machine's, and leaves again as it first was.
const theirs = (refs, pkg) => refs.map((ref) => (isReference(ref) ? `transfer:${pkg}#${ref}` : ref));

const asCited = (refs) => refs.map((ref) => String(ref).replace(/^transfer:pkg-[0-9a-f]{12}#/, ""));

const valueOf = (claim) => present({ ...contentOf(worded(claim)), ...(isImported(claim) ? { source: claim.origin.source, strength: claim.origin.strength } : {}) });

const contentOf = (claim) => ({ ...Object.fromEntries(Object.entries(claim).filter(([k]) => !OURS.has(k))), because: ownWords(claim.because), evidence: asCited(claim.evidence ?? []) });

const cites = (value) => [...new Set([...watched(value), ...pathsIn(value.evidence)])];

const leaving = (ctx) => ({
  select: (rows) => rows,
  serialize: (row) => ({ id: row.id, value: valueOf(row.record), origin: carriedOf(row.record, readingOf(row.record, watched(row.record), row.kept)) }),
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
  recover: (ids) => recover(ctx, ids),
  images: (ids) => imagesOf(ids, ctx.know.find, revision),
  verify: (steps, by) => standing(memoryOf(ctx.know), steps, wroteBy(by)),
  revert: (steps, by) => takenBack(ctx, steps, by),
  madeSure: () => ctx.know.madeSure(),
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

// One read of the room, one listing and one git call, whatever the number of claims.
function worldOf(ctx, entries, doc) {
  const claims = ctx.know.all();
  const about = groupedBy(claims, aboutOf);
  const near = [...new Set(entries.map((e) => aboutOf(e.value)))].flatMap((key) => about.get(key) ?? []);
  const scopes = measure([...entries.map(carried), ...near.map(held)], ctx.know.model().model, ctx.source);
  return { scopes, damaged: ctx.know.damaged, here: new Map(claims.map((c) => [c.id, c])), parts: withTheirWords(ctx, doc, claims), tracked: ctx.tracked(), facing: remembered((key) => facingOf(about.get(key) ?? [], scopes)) };
}

// Whether two objects of one relation compete is the relation's own row, and a package brings the rows its project
// declared. One declared here is read first, whatever the package says of it, and one that will not land here says nothing.
function withTheirWords({ parts, ...ctx }, doc, claims) {
  const brought = wordsBrought({ parts, ...ctx }, doc.categories.vocabulary?.entries ?? [], () => claims);
  return { relation: (id) => parts.relation(id) ?? brought.get(id) ?? null };
}

function rowOf(e, w) {
  const here = w.here.get(e.id) ?? null;
  const { shown, ...facing } = here ? facingOf([here], w.scopes) : rivalsOf(e.value, w);
  const found = { ...facing, damaged: here === null && w.damaged(e.id), missing: cites(e.value).filter((p) => p !== "." && !w.tracked.has(p)), same: here !== null, there: factState(carried(e), w.scopes) };
  return { id: e.id, ...weighed(found), before: revision(here), status: found.there, imported: found.imported, here: shown };
}

// What a claim that is not here faces: every one here about the same thing, where the relation holds one. They all name
// another object, since the same object would make it the same claim -- so they are weighed once, however many of a
// package ask.
const rivalsOf = (value, w) => w.facing(competes(relationOf(w.parts, value.relation).cardinality) ? aboutOf(value) : null);

const facingOf = (claims, scopes) => ({ held: claims.length > 0, imported: claims.length > 0 && claims.every(isImported), decided: claims.some((c) => !claimableByObserver(c.strength)), here: freshest(claims, scopes), shown: claims.length ? listed(claims.map(said)) : null });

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

// What this import writes for a step, as the room keeps it: for where the line that said so is lost.
const wroteBy = (by) => ({ operation: by.operation, made: (step) => makeClaim(carriedIn(landing(step, by), step.image ?? null), { now: () => by.now }) });

function written(ctx, steps, by) {
  const decided = ingest(ctx, steps.map((s) => landing(s, by)), { operation: by.operation, still: by.still, expected: new Map(steps.map((s) => [s.id, s.before])) });
  return accounted(memoryOf(ctx.know), steps, decided.map((d) => d.claim), wroteBy(by));
}

// ---- and taken back --------------------------------------------------------------------------------------------------

// The gaps a package told of went before its claims did. One a run HERE has since read off those claims was no part of the
// import, and rests on nothing once they are gone, so whoever keeps the gaps is told which are.
function takenBack(ctx, steps, by) {
  const done = withdraw(ctx, steps, { operation: by.operation, still: by.still });
  const gone = done.filter((d) => d.reverted && !ctx.know.has(d.id)).map((d) => d.id);
  if (gone.length) unfounded(ctx, restsOn(gone), { at: ctx.now(), reason: by.package, still: by.still });
  return done;
}
