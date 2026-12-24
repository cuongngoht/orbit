// A LEAF: what the two memories that reconcile by SESSION -- how this project builds code (src/engineering/) and what is
// known of it (src/knowledge/) -- owe a record ANOTHER MACHINE made (0.7.0, ADR 0066). Neither may import the other, and
// two copies would be two stories about what a package's word is worth here, so it is said once, for the reason
// src/memory/support.mjs is.
//
//   HERE     such a record is no session's: nothing stands behind it, and against it only what sessions here have said
//   THERE    what each path it watches hashed to when it was read, as far as the store that sends it can tell
//   WRITTEN  an import journals what it writes before it writes it, and is known for its own by that line ever after -- or
//            by what it says, where a power cut took the line and left the record
//   BACK     one taken back is journaled like any other decision, so a replay ends where the store does
//
// A memory is told apart by the few words that differ, handed in as `memory`:
//   { find(id), has(id), revision(record), reading() -> its journal, as src/memory/journal.mjs `readOnce` answers it }
import { FRESH } from "../freshness.mjs";
import { sha } from "../hash.mjs";
import { MOVED, isImported, standsAs } from "../portable.mjs";
import { JOURNAL_VERSION } from "./journal.mjs";
import { NO_SUPPORT, settled, stoodOf, supportOf } from "./support.mjs";

// ---- here --------------------------------------------------------------------------------------------------------------

// What sessions HERE built up: nothing, for a record that is still a package's.
export const established = (existing) => (existing == null || isImported(existing) ? null : existing);

// What sessions here said AGAINST a record outlives where it came from: they saw it, and neither a newer package nor the
// first session to agree answers them.
export const disputed = (existing) => (existing == null ? NO_SUPPORT : ((s) => ({ ...NO_SUPPORT, against: s.against, contested: s.contested }))(supportOf(existing)));

// A package's record as it is kept: with no session behind it, however often it is carried here.
export function carriedIn({ seenBy: _seenBy, contradicts: _contradicts, ...record }, existing) {
  return settled(record, { ...disputed(existing), examples: (record.evidence ?? []).length }, record.because);
}

// ---- there -------------------------------------------------------------------------------------------------------------
//
// What each scope hashed to when a record was last read, as far as this store can tell. The room keeps one baseline a
// scope, shared by every record that watches it, and the record's own fingerprint says whether they are still the ones IT
// was read against. In order:
//
//   they are, and it was read clean       they are what it was read against
//   they are, over uncommitted edits      nothing: what was read is in no commit another machine could hold
//   it was read clean, and they are not   nothing: a neighbour's reading has moved one since
//   no one reading covered all it cites   it was confirmed file by file, and is held to what this store holds it to
const READ = [
  { when: (record, hashes) => record.fingerprint === sha(hashes.join("\n")), says: (record) => record.status === FRESH },
  { when: (record) => record.status === FRESH, says: () => false },
  { when: () => true, says: () => true },
];

function readAt(record, scopes) {
  const row = READ.find((r) => r.when(record, scopes.map(([, hash]) => hash)));
  return row.says(record) ? Object.fromEntries(scopes.filter(([, hash]) => hash)) : {};
}

// `watched`: the paths it is dated by, in its owner's order. `kept`: the room's baselines.
export const readingOf = (record, watched, kept) => ({ stood: stoodOf(record.support ?? NO_SUPPORT), commit: record.commit, at: record.at, scopes: readAt(record, watched.map((s) => [s, kept[s]?.hash])) });

// What an imported record was where it was recorded, for the reader of one: its provenance there, never its standing here.
export function cameFrom(record) {
  if (!isImported(record)) return [];
  const o = record.origin;
  return [`IMPORTED      ${day(record.at)} in ${o.package}${o.via ? `, which had it from ${o.via}` : ""}`, `ORIGIN        ${o.source} · ${o.strength}${o.stood ? ` · ${o.stood}` : ""} there — recorded at ${o.commit ?? "no commit recorded"} on ${day(o.at)}`];
}

const day = (at) => String(at ?? "").slice(0, 10) || "an unknown date";

// ---- written ------------------------------------------------------------------------------------------------------------

// No longer what a plan saw -- or a file under its name that nothing here can read, which no plan was made over.
export const movedFrom = (memory, id, existing, expected) => memory.revision(existing) !== expected.get(id) || (existing === null && memory.has(id));

// Whether what is there now is what THIS import wrote: a record it left just before it was cut short is known for its
// own, and one a session has touched since is not. `wrote` is { operation, made(step) }: whose lines to go by, and what
// the import writes for a step -- worked out only for a record whose last line is not this import's.
export function standing(memory, steps, wrote) {
  const { latest } = memory.reading();
  const left = (step) => ((last) => (last?.operation === wrote.operation && last.outcome !== WITHDRAWN ? last.result : wrote.made(step)))(latest(step.id));
  return steps.map((step) => ((revision) => ({ id: step.id, revision, stands: revision !== null && revision === memory.revision(left(step)) }))(standsAs(memory.revision(memory.find(step.id)), () => memory.has(step.id))));
}

// What became of each step, `written` being the record its memory's door wrote for it, or null.
export function accounted(memory, steps, written, wrote) {
  const passed = steps.filter((_, i) => !written[i]);
  const mine = new Map((passed.length ? standing(memory, passed, wrote) : []).filter((s) => s.stands).map((s) => [s.id, s.revision]));
  return steps.map(({ id }, i) => ((after) => (after ? { id, after } : { id, kept: MOVED }))(memory.revision(written[i]) ?? mine.get(id)));
}

// A line somebody HERE is behind: a package's own, and one that took a package back, are nobody's observation.
export const isObservation = (line) => line.outcome !== WITHDRAWN && !isImported(line.candidate);

// ---- back ---------------------------------------------------------------------------------------------------------------

// The one line that decides nothing: it says what stood before an import, or that nothing did.
export const WITHDRAWN = "withdrawn";

export const withdrawal = (field, { id, image }, { at, sequence, operation }) => ({ v: JOURNAL_VERSION, at, [field]: id, outcome: WITHDRAWN, human: false, sequence, result: image ?? null, ...(operation ? { operation } : {}) });

// What a replay does with it.
export function takenBack(records, line, field) {
  records.delete(line[field]);
  return line.result ? records.set(line[field], line.result) : records;
}
