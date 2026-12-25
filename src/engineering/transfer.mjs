// The engineering facts' side of a transfer (0.7.0, ADR 0066): which of them may leave this machine, and what one that
// arrives is worth here. src/transfer/ carries them and decides neither.
//
// How a project builds code is said of its CODE, so a fact travels as its sentence, what it cites and the gates it names,
// beside what those hashed to when it was read. How many sessions saw it, how sure that made anybody and who decided it
// are left where they happened: an import has no session behind it, however often it is carried here.
//
// One that arrives is a candidate, handed to the one door every fact is written through (src/engineering/ingest.mjs). It
// lands as `imported` and binds nothing: a gate that enforced it there has been seen by nobody here to enforce anything,
// and what a team decided there is advice here until somebody here decides it. The first session here that sees the same
// subject for itself takes it over, in its own words.
//
// Where two claims may stand side by side, ONE SUBJECT HAS ONE FACT here. So of two wordings one gives way: what a session
// here established always stands, and only a person, asked for by name (`--strategy=replace`), puts the other in its place.
import { factState, measure } from "../freshness.mjs";
import { accounted, carriedIn, readingOf, standing } from "../memory/carried.mjs";
import { ownWords } from "../memory/support.mjs";
import { IMPORTED, breaks, carriedOf, imagesOf, isImported, originOf, present, weighed } from "../portable.mjs";
import { ENVELOPE_FIELDS, candidateFindings, candidateOf } from "./candidate.mjs";
import { FACT_FIELDS, STAMPED } from "./fields.mjs";
import { ingest, memoryOf, recover, withdraw } from "./ingest.mjs";
import { factId, isObject, makeFact, revision, watched, worded } from "./model.mjs";
import { trackedSet } from "./record.mjs";
import { carriedAs, claimableByObserver, sourceRow } from "./vocab.mjs";

// `ctx` is the engineering context cli/engineering.mjs builds.
export function engineeringTransfer(ctx) {
  return { category: "engineering", title: "Engineering facts", schemaVersion: 1, next: () => NEXT, reasons: REASONS, idOf: factId, ...leaving, ...arriving(ctx), list: () => listOf(ctx) };
}

const NEXT = { run: "node <engine>/cli/engineering.mjs facts", says: "lists how this project builds code, with what arrived marked as confirmed by nobody here yet" };

// ---- leaving -----------------------------------------------------------------------------------------------------

const REASONS = { "host-memory": "came from a host's own memory of a session, not from this project" };

const stays = (fact) => (sourceRow(fact.source)?.host === true ? "host-memory" : null);

function listOf(ctx) {
  const [kept, read] = [ctx.eng.model().model?.scopes ?? {}, readStatuses(ctx.eng.observations())];
  return ctx.eng.all().map((fact) => ({ id: fact.id, record: fact, kept, read: read.get(fact.id) ?? fact.status, reason: stays(fact) }));
}

// Whether a fact was read over uncommitted edits is what its own line in the journal says. The `status` it carries is
// measured again by every `engineering ensure`, so by now it may only say that the scope has moved since.
const readStatuses = (lines) => new Map([...lines].sort((a, b) => a.sequence - b.sequence).map((l) => [l.factId, (l.stamp ?? l.result)?.status]));

const OURS = new Set([...STAMPED, "confidence", ...Object.keys(ENVELOPE_FIELDS)]);

// What a fact says, and what it was called where it was READ: an import that is exported again is still the first
// machine's, so sending a fact on changes nothing about it.
const valueOf = (fact) => present({ ...contentOf(worded(fact)), ...(isImported(fact) ? { source: fact.origin.source, strength: fact.origin.strength } : {}) });

const contentOf = (fact) => ({ ...Object.fromEntries(Object.entries(fact).filter(([k]) => !OURS.has(k))), because: ownWords(fact.because) });

const cites = (value) => [...new Set([...watched(value), ...value.evidence])];

const leaving = {
  select: (rows) => rows,
  serialize: (row) => ({ id: row.id, value: valueOf(row.record), origin: carriedOf(row.record, readingOf({ ...row.record, status: row.read }, watched(row.record), row.kept)) }),
  label: (value) => value.statement,
  paths: (value) => [...cites(value), ...(value.examples ?? []).map((x) => x.path).filter(Boolean)],
  needs: (value) => cites(value).map((id) => ({ kind: "evidence", id })),
};

// ---- arriving ----------------------------------------------------------------------------------------------------

const arriving = (ctx) => ({
  validate: (entry) => faults(entry.value),
  has: (id) => ctx.eng.has(id),
  compare: (entries) => compared(ctx, entries),
  plan: (row, action) => DECLINES[action]?.(row) ?? null,
  apply: (steps, by) => written({ ...ctx, now: () => by.now }, steps, by),
  recover: (ids) => recover(ctx, ids),
  images: (ids) => imagesOf(ids, ctx.eng.find, revision),
  verify: (steps, by) => standing(memoryOf(ctx.eng), steps, wroteBy(by)),
  revert: (steps, by) => withdraw(ctx, steps, { operation: by.operation, still: by.still }),
  madeSure: () => ctx.eng.madeSure(),
});

// The candidate contract as the engine's own door holds it: a strength only a person or a gate buys is what the OTHER
// machine says of its fact, and is not what it lands as.
const CARRIED = { trusted: true, gates: { has: () => true } };

const faults = (value) => [
  ...breaks("an engineering fact", [...candidateFindings(value, "it", CARRIED), ...Object.keys(value).filter((k) => OURS.has(k)).map((k) => `${k} is stamped`), ...strange(value.examples)], FACT_FIELDS),
  ...(sourceRow(value.source)?.host ? ["its source is one no package may give"] : []),
];

// An example is a path and what it is an example of. The field takes any object, because a session here answers for its
// own; a file from elsewhere does not get to put a structure of its own into one.
const strange = (examples) => ([examples ?? []].flat().every((x) => isObject(x) && Object.entries(x).every(([k, v]) => EXAMPLE.includes(k) && typeof v === "string")) ? [] : ["examples hold something other than a path and a role"]);

const EXAMPLE = ["path", "role"];

function compared(ctx, entries) {
  const world = worldOf(ctx, entries);
  return entries.map((e) => rowOf(e, world));
}

const held = (fact) => ({ scope: watched(fact), origin: fact.origin });

const carried = (e) => ({ scope: watched(e.value), origin: { scopes: e.origin.scopes ?? {} } });

// One read of the room, one listing and one git call, whatever the number of facts.
function worldOf(ctx, entries) {
  const here = new Map(ctx.eng.all().map((f) => [f.id, f]));
  const rivals = entries.map((e) => here.get(e.id)).filter(Boolean);
  return { here, damaged: ctx.eng.damaged, tracked: trackedSet(ctx.source.files() ?? []), scopes: measure([...entries.map(carried), ...rivals.map(held)], ctx.eng.model().model, ctx.source) };
}

function rowOf(e, w) {
  const here = w.here.get(e.id) ?? null;
  const found = { damaged: here === null && w.damaged(e.id), missing: cites(e.value).filter((p) => p !== "." && !w.tracked.has(p)), there: factState(carried(e), w.scopes), ...against(here, e.value, w) };
  return { id: e.id, ...weighed(found), before: revision(here), status: found.there, imported: found.imported, here: here?.statement ?? null };
}

// Two facts about one subject say the same when their sentences are the same: this room's own rule, by which an
// observation in other words is a finding and never a rewrite (src/engineering/reconcile.mjs).
const against = (here, value, w) => ({ held: here !== null, same: here !== null && worded(here).statement === value.statement, imported: isImported(here), decided: here !== null && !claimableByObserver(here.strength), here: here && factState(held(here), w.scopes) });

// What this room will not do about a fact, and why; an action it takes says nothing.
const DECLINES = {
  refresh: (row) => (row.imported ? null : "what is here is what a session on this machine saw, and a package never overwrites it"),
  unite: () => "one subject has one fact here, so the two cannot stand beside each other",
};

// ---- writing ---------------------------------------------------------------------------------------------------------

const landing = (step, by) => candidateOf({ ...step.value, source: IMPORTED, strength: carriedAs(step.value.strength), origin: originOf(step.origin, by.package, { source: step.value.source, strength: step.value.strength }) });

// What this import writes for a step, as the room keeps it: for where the line that said so is lost.
const wroteBy = (by) => ({ operation: by.operation, made: (step) => makeFact(carriedIn(landing(step, by), step.image ?? null), { now: () => by.now }) });

// What a person asked for by name is written as a person's: it is the one thing that may stand where a session here saw
// otherwise, and the journal says whose word that was.
function written(ctx, steps, by) {
  const expected = new Map(steps.map((s) => [s.id, s.before]));
  const facts = new Map([false, true].flatMap((human) => brought(ctx, steps.filter((s) => (s.action === "replace") === human), by, { human, expected })));
  return accounted(memoryOf(ctx.eng), steps, steps.map((s) => facts.get(s.id) ?? null), wroteBy(by));
}

const brought = (ctx, steps, by, opts) => (steps.length ? ingest(ctx, steps.map((s) => landing(s, by)), { operation: by.operation, still: by.still, ...opts }).map((d, i) => [steps[i].id, d.fact]) : []);
