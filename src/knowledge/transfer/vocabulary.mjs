// What this project's own relations MEAN, carried beside the claims that use them (0.7.0, ADR 0066): a claim whose
// relation nobody declares is kept and shown and derives nothing, so claims without these would arrive mute. It is asked
// for as part of the knowledge, never by itself.
//
// Only a row a person wrote into this project's vocabulary leaves. One an organisation or an extension declares is the
// organisation's or the extension's to declare on the other machine too, and is counted as staying behind.
//
// A row that arrives is kept in a file of its own, `imported-<relation>.json`, which is offered after every file a person
// wrote (src/knowledge/vocabulary.mjs roomLayers). So a meaning declared here wins, now and whenever somebody writes one,
// and nothing here ever edits a person's file. Nor does it land where this machine's own claims say otherwise: that a
// relation holds one object is no fact about it here while sessions here saw two of them side by side, and declared so it
// would take both answers away.
import { join } from "node:path";
import { RELATION_FIELDS, relationProblems, sameMeaning } from "../../extensions/knowledge-v1.mjs";
import { groupedBy } from "../../grouped.mjs";
import { MOVED, breaks, carriedOf, imagesOf, isImported, leftAlone, listed, originOf, remembered, revisionOf } from "../../portable.mjs";
import { blank, writeAtomic } from "../../store/atomic.mjs";
import { said } from "../model.mjs";
import { restsOn, unfounded } from "../opportunities.mjs";
import { sideBySide } from "../query.mjs";
import { FOLLOWED, competes } from "../vocab.mjs";
import { VOCABULARY_SCHEMA, broughtFile, broughtFrom, roomLayers } from "../vocabulary.mjs";

export function vocabularyTransfer(ctx) {
  return { category: "vocabulary", under: "knowledge", title: "Relations this project declared", schemaVersion: 1, reasons: REASONS, idOf: (value) => value.id, ...leaving, ...arriving(ctx), list: () => listOf(ctx) };
}

// ---- leaving -----------------------------------------------------------------------------------------------------

const REASONS = {
  "declared-elsewhere": "is declared by an organisation or an extension, which the other machine needs for itself",
  "not-in-effect": "means something else here: another declaration of the same relation came first",
};

const STAYS = [
  { reason: "not-valid", when: (row) => relationProblems(row, "it").length > 0 },
  { reason: "not-in-effect", when: (row, had) => had !== null && !sameMeaning(had, row) },
];

function listOf(ctx) {
  const own = roomLayers(ctx.io, ctx.know.paths.vocabulary, "project").flatMap((l) => l.rows.map((row) => ownRow(ctx, l, row)));
  const mine = new Set(own.map((r) => r.id));
  const used = [...new Set(ctx.know.all().map((c) => c.relation))].filter((id) => !mine.has(id) && elsewhere(ctx.parts.relation(id)));
  return [...own, ...used.map((id) => ({ id, record: { id }, reason: "declared-elsewhere" }))];
}

// Orbit's own rows are on every machine Orbit is, and a relation nobody declares has no meaning to carry.
const elsewhere = (had) => had !== null && had.layer !== "orbit";

const ownRow = (ctx, layer, row) => ({ id: String(row?.id), record: row, origin: layer.origin, reason: STAYS.find((s) => s.when(row, ctx.parts.relation(row?.id)))?.reason ?? null });

const leaving = {
  select: (rows) => rows,
  serialize: (row) => ({ id: row.id, value: row.record, origin: carriedOf({ origin: row.origin }, {}) }),
  label: (value) => `${value.id} — ${meaningOf(value)}`,
  paths: () => [],
  needs: () => [],
};

const meaningOf = (row) => `${row.role ?? "no role"}, ${row.cardinality ?? "many"}`;

// ---- arriving ----------------------------------------------------------------------------------------------------

const wrongIn = (entry) => relationProblems(entry.value, "it");

const arriving = (ctx) => ({
  validate: (entry) => breaks("a relation", wrongIn(entry), RELATION_FIELDS),
  has: (id) => ctx.parts.relation(id) !== null,
  compare: (entries) => compared(ctx, entries, () => ctx.know.all()),
  plan: (row, action) => DECLINES[action]?.(row) ?? null,
  apply: (steps, by) => ctx.know.transact(() => steps.map((s) => written(ctx, s, by)), by.still),
  recover: () => ctx.know.quiet(),
  images: (ids) => imagesOf(ids, (id) => fileOf(ctx, id)),
  verify: (steps, by) => steps.map((s) => stood(s, fileOf(ctx, s.id), by)),
  revert: (steps, by) => takenBack(ctx, steps, by),
  madeSure: () => ctx.know.madeSure(),
});

const pathOf = (ctx, id) => join(ctx.know.paths.vocabulary, broughtFile(id));

// The file of one relation as it stands. One nobody can read is still somebody's: it has a revision, and is written over
// by nothing -- but one with nothing in it (src/store/atomic.mjs).
function fileOf(ctx, id) {
  const text = ctx.io.read(pathOf(ctx, id));
  return blank(text) ? null : parsed(text);
}

function parsed(text) {
  try { return JSON.parse(text) ?? { unreadable: text }; }
  catch { return { unreadable: text }; }
}

// What an earlier import left for it, when it is one this engine can read.
function broughtRow(file, id) {
  const row = (Array.isArray(file?.relations) ? file.relations : []).find((r) => r?.id === id);
  return row && !relationProblems(row, "it").length ? { ...row, from: broughtFrom(id) } : null;
}

// What the words of a package will say here once it is imported: those no declaration and no claim here speaks against.
// `claims` answers with this project's, asked only when a row could make rivals of two.
export function wordsBrought(ctx, entries, claims) {
  const whole = entries.filter((e) => !wrongIn(e).length);
  const land = new Set(compared(ctx, whole, claims).filter((r) => r.state === "NEW").map((r) => r.id));
  return new Map(whole.filter((e) => land.has(e.id)).map((e) => [e.id, e.value]));
}

function compared(ctx, entries, claims) {
  const seen = remembered(() => groupedBy(claims().filter((c) => !isImported(c)), (c) => c.relation));
  return entries.map((e) => rowOf(ctx, e, (id) => seen("here").get(id) ?? []));
}

// `had` is what the relation means here, `file` the one an earlier import left for it, `pair` two claims of this machine's
// own that would be rivals under it.
const MEANINGS = [
  { state: "IDENTICAL", when: (x) => x.had && sameMeaning(x.had, x.value), says: () => "it already means the same here" },
  { state: "CONFLICT", when: (x) => x.had, says: (x) => `${x.had.from} already declares it as ${meaningOf(x.had)}, and one relation has one meaning` },
  { state: "CONFLICT", when: (x) => x.file, says: () => "the file it would be kept in is already here, and does not declare it" },
  { state: "CONFLICT", when: (x) => x.pair, says: (x) => `it says a subject holds one, and this machine holds two side by side: ${listed(x.pair.map(said))} — a file of your own that declares it settles which is so` },
  { state: "NEW", when: () => true, says: () => "nothing here says what it means" },
];

function rowOf(ctx, e, usesHere) {
  const x = foundOf(ctx, e, usesHere);
  const row = MEANINGS.find((m) => m.when(x));
  return { id: e.id, state: row.state, says: row.says(x), before: revisionOf(x.file), elsewhere: !(x.brought && sameMeaning(x.brought, e.value)), imported: isImported(x.file) && x.had?.from === broughtFrom(e.id), here: x.had ? meaningOf(x.had) : null };
}

function foundOf(ctx, { id, value }, usesHere) {
  const file = fileOf(ctx, id);
  const brought = broughtRow(file, id);
  const had = ctx.parts.relation(id) ?? brought;
  return { had, file, brought, value, pair: !had && !file && competes(value.cardinality) ? sideBySide(usesHere(id)) : null };
}

const DECLINES = {
  unite: () => "one relation has one meaning here, so the two cannot stand beside each other",
  replace: (row) => (row.imported ? null : "what a relation means here is a person's to declare, in a file a package never edits"),
};

// ---- writing, and taking back ---------------------------------------------------------------------------------------

const DOC = "Declared on another machine and brought here by a transfer. A file of your own in this directory that declares the same relation is read first.";

const landed = (step, by) => ({ schema: VOCABULARY_SCHEMA, doc: DOC, origin: originOf(step.origin, by.package), relations: [step.value] });

// Through the room's own turns, like every other thing that is written there.
const saved = (ctx, id, doc) => writeAtomic(pathOf(ctx, id), `${JSON.stringify(doc, null, 2)}\n`, ctx.know.io, false);

function written(ctx, step, by) {
  if (revisionOf(fileOf(ctx, step.id)) !== step.before) return { id: step.id, kept: MOVED };
  saved(ctx, step.id, landed(step, by));
  return { id: step.id, after: revisionOf(fileOf(ctx, step.id)) };
}

const stood = (step, here, by) => ({ id: step.id, revision: revisionOf(here), stands: revisionOf(here) === revisionOf(landed(step, by)) });

// A gap a run here has read through what an import had said a relation means rests on that no less than on its claims: with
// nothing left that says so, nobody follows a claim that uses it any further, this machine's own ones included.
function takenBack(ctx, steps, by) {
  const done = ctx.know.transact(() => steps.map((s) => reverted(ctx, s, fileOf(ctx, s.id))), by.still);
  const mute = new Set(done.filter((d) => d.reverted && isMute(ctx, d.id)).map((d) => d.id));
  const lost = mute.size ? restsOn(ctx.know.all().filter((c) => mute.has(c.relation)).map((c) => c.id)) : null;
  if (lost) unfounded(ctx, (need) => need.by === FOLLOWED && lost(need), { at: ctx.now(), reason: by.package, still: by.still });
  return done;
}

// `parts` is what was declared when this command began, the very file that is gone by now among it.
const isMute = (ctx, id) => [undefined, broughtFrom(id)].includes(ctx.parts.relation(id)?.from) && !broughtRow(fileOf(ctx, id), id);

const reverted = (ctx, step, file) => leftAlone(file?.unreadable === undefined ? file : null, step, [], () => file !== null) ?? putBack(ctx, step);

function putBack(ctx, { id, image }) {
  if (image) saved(ctx, id, image);
  if (!image) ctx.know.io.removeFile(pathOf(ctx, id));
  return { id, reverted: true };
}
