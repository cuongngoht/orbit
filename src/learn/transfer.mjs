// The LESSONS' side of a transfer (0.7.0, ADR 0066): which of them may leave this machine, and what one that arrives is
// worth here. src/transfer/ carries them and decides neither.
//
// A lesson is an inference over runs, or a person's word about them, and neither the runs nor the person travels. What
// does is WHAT was learned -- which case, at which step, on which build, and when it does not apply. On which machines, in
// how many sessions, what those could not tell and how sure they made anybody are left where they happened: the machines'
// names are taken out of the one sentence that holds them, and a lesson that is about a machine, or about something only
// one store keeps, stays.
//
// One that arrives is a candidate with nothing behind it. No recommendation rests on it, no session opens with it, and
// what a person said there is no instruction here: `learn recall` offers it, marked, to whoever is about to touch what it
// is about. The first two sessions HERE that see the same thing write their own over it, as they would have over nothing.
// And one that was forgotten here stays forgotten, however often it is carried back.
import { constraintFindings, missingFindings } from "../constraints.mjs";
import { FRESH, STALE, UNKNOWN } from "../freshness.mjs";
import { groupedBy } from "../grouped.mjs";
import { canonicalJson } from "../hash.mjs";
import { isStale } from "../memory/note.mjs";
import { MOVED, breaks, byId, carriedOf, imagesOf, isImported, leftAlone, originOf, revisionOf, standsAs, weighed } from "../portable.mjs";
import { scrubbed } from "../scrub.mjs";
import { BLOCKED_IS } from "./families/failures.mjs";
import { FAMILY_NAMES } from "./families/index.mjs";
import { aboutMachines, elsewhere } from "./families/shared.mjs";
import { KINDS, lessonId } from "./fingerprint.mjs";
import { suppressed } from "./forget.mjs";
import { makeLesson } from "./lesson.mjs";
import { TOPIC_IDS } from "./topics.mjs";

// `learn` is the lessons port; `head()` is the build this checkout is at, or null when that cannot be told.
export function lessonsTransfer({ learn, head }) {
  return { category: "lessons", title: "Learned lessons", schemaVersion: 1, next: () => NEXT, reasons: REASONS, idOf: lessonId, ...leaving, ...arriving({ learn, head }), list: () => kept(learn) };
}

// Every machine a lesson here knows of. No record leaves with one of their names in it, whoever keeps the record: that is
// asked of all of them at once, by whoever binds them (skills/orbit-transfer/bind.mjs).
export const machinesOf = (learn) => [learn.host, ...learn.all().flatMap((l) => [l.host, ...hostsOf(l)])];

const NEXT = { run: "node <engine>/cli/learn.mjs recall", says: "lists what was learned, with what arrived marked as confirmed by nobody here yet" };

// ---- leaving -----------------------------------------------------------------------------------------------------

const REASONS = {
  refuted: "was contradicted since, by as many sessions as had seen it",
  replaced: "gave way to a newer lesson",
  "about-a-machine": "is about a machine, not about the project",
  "about-local-records": "is about records only this store keeps — its notes, or the versions of its playbooks",
};

// In one order whatever the disk's: of two that say one thing, the first is the one that goes (src/transfer/gather.mjs).
const kept = (learn) => learn.all().sort(byId).map((l) => ({ id: l.id, record: l, reason: staysFor(l) }));

// What a lesson is ABOUT decides whether it means anything elsewhere, so it is asked on both sides of a transfer.
const NOT_THE_PROJECT = [
  { reason: "about-a-machine", when: (v) => /^machine(:|$)/i.test(v.about) },
  { reason: "about-local-records", when: (v) => !FAMILY_NAMES.includes(v.family) || (v.kind === "saw" && v.family === "notes") },
];

const STAYS = [
  { reason: "refuted", when: (l) => l.state === "rejected" },
  { reason: "replaced", when: (l) => l.state === "superseded" },
  ...NOT_THE_PROJECT.map(({ reason, when }) => ({ reason, when: (l, value) => when(value) })),
  { reason: "about-a-machine", when: (l) => [l.evidence?.missing ?? []].flat().includes(BLOCKED_IS) },
];

const staysFor = (lesson) => ((value) => STAYS.find((s) => s.when(lesson, value))?.reason ?? null)(valueOf(lesson));

const hostsOf = (lesson) => [lesson.scope?.hosts ?? []].flat().map(String);

const LISTS = ["applies", "notWhen"];

const valueOf = (l) => ({
  kind: l.kind, family: l.family, topic: l.topic, about: l.about, key: keyOf(l),
  statement: elsewhere(l.statement, hostsOf(l)),
  applies: linesOf(l.applies),
  notWhen: linesOf(l.notWhen),
});

// A list somebody edited into something else is passed on as it is, for `validate` to refuse.
const linesOf = (list) => (Array.isArray(list) ? list.filter((line) => !aboutMachines(line)) : list ?? []);

// A lesson a person corrected keeps the id of what it corrects (`learn remember --id=`), so the words that id was made of
// are read back from it: carried again after a correction, it is still the same lesson, and not a second one beside it.
function keyOf(l) {
  const start = lessonId({ ...l, key: "" });
  return l.id !== lessonId(l) && String(l.id).startsWith(start) ? l.id.slice(start.length) : l.key;
}

// How it stood there, in the words a package has for it.
const STOOD = { validated: "certain", stale: "possible", candidate: "contested" };

const leaving = {
  select: (rows) => rows,
  serialize: ({ record: l }) => ((value) => ({ id: lessonId(value), value, origin: carriedOf(l, { stood: STOOD[l.state], commit: l.fe_commit, at: l.confirmed ?? l.at }) }))(valueOf(l)),
  label: (value) => value.statement,
  paths: () => [],
  needs: () => [],
};

// ---- arriving ----------------------------------------------------------------------------------------------------

const arriving = (c) => ({
  validate: (entry) => faults(entry.value),
  has: (id) => c.learn.has(id),
  compare: (entries) => compared(c, entries),
  plan: (row, action) => DECLINES[action]?.(row) ?? null,
  apply: (steps, by) => c.learn.transact(() => ((forgotten) => steps.map((s) => written(c, s, by, forgotten)))(c.learn.tombstones()), by.still),
  recover: () => c.learn.quiet(),
  images: (ids) => imagesOf(ids, (id) => here(c, id)),
  verify: (steps, by) => steps.map((s) => stood(s, standsAs(revisionOf(here(c, s.id)), () => c.learn.damaged(s.id)), by)),
  decided: (ids) => ((times) => ids.map((id) => ({ id, mark: times(id), says: STAYS_FORGOTTEN })))(forgottenBy(c)),
  revert: (steps, by) => c.learn.transact(() => ((times) => steps.map((s) => reverted(c, s, times(s.id))))(forgottenBy(c)), by.still),
  madeSure: () => c.learn.madeSure(),
});

// The file a lesson came from is where it is kept, and no part of it.
const bare = (lesson) => (lesson ? (({ file: _file, ...rest }) => rest)(lesson) : null);

const here = (c, id) => bare(c.learn.read(id));

// Every text is one line, and never the fence a lesson's own file is read back by. What it is about and its key are
// names, and a name is short.
const lineOf = (most) => `^(?!.*\`\`\`)[^\\n\\r]{1,${most}}$`;

const LINE = lineOf(1000);

const MOST_LINES = 40;

const LESSON = {
  kind: { enum: KINDS },
  family: { enum: FAMILY_NAMES },
  topic: { enum: TOPIC_IDS },
  ...Object.fromEntries(["about", "key"].map((k) => [k, { type: "string", pattern: lineOf(200) }])),
  statement: { type: "string", pattern: LINE },
  ...Object.fromEntries(LISTS.map((k) => [k, { type: "array", items: { type: "string" } }])),
};

function faults(value) {
  const shape = [...missingFindings(Object.keys(LESSON), value, "it"), ...constraintFindings(LESSON, value, "it"), ...Object.keys(value).filter((k) => !Object.hasOwn(LESSON, k)).map(() => "it says something no lesson has")];
  const lines = shape.length ? [] : LISTS.filter((k) => value[k].length > MOST_LINES || !value[k].every((text) => new RegExp(LINE).test(text)));
  return shape.length || lines.length ? breaks("a lesson", [...shape, ...lines], LESSON) : NOT_THE_PROJECT.filter((r) => r.when(value)).map((r) => ELSEWHERE[r.reason]);
}

const ELSEWHERE = {
  "about-a-machine": "it is about the machine it was learned on, not about the project",
  "about-local-records": "it is about records that stayed where it was learned",
};

// One read of the room, whatever the number of lessons.
function compared(c, entries) {
  const world = { kept: new Map(c.learn.all().map((l) => [l.id, bare(l)])), forgotten: c.learn.tombstones(), head: c.head(), damaged: c.learn.damaged };
  return entries.map((e) => rowOf(e, world));
}

function rowOf(e, w) {
  const local = w.kept.get(e.id) ?? null;
  const found = { damaged: local === null && w.damaged(e.id), missing: [], there: builtAt(e.origin.commit, w.head), ...against(local, e.value, w) };
  const row = forgottenHere(found, e, w) ?? worded(weighed(found), found);
  return { id: e.id, state: row.state, says: row.says, before: revisionOf(local), status: found.there, imported: found.imported, here: local?.statement ?? null };
}

const against = (local, value, w) => ({ held: local !== null, same: local !== null && says(valueOf(local)) === says(scrubbed(value)), imported: isImported(local), decided: local !== null && !isImported(local), here: local && builtAt(local.fe_commit, w.head) });

// The id of an inference IS the finding -- which case, stopping where, between which builds -- and the numbers in its
// sentence are of the runs behind it, there or here. What a person said is its words, and when they do not apply.
const says = (value) => (value.kind === "saw" ? "" : canonicalJson([value.statement, value.applies, value.notWhen]));

// A lesson is dated by the build it was seen on, and by nothing finer (src/memory/note.mjs).
const BUILT = [
  { state: UNKNOWN, when: (commit, head) => !commit || !head },
  { state: STALE, when: (commit, head) => isStale({ fe_commit: commit }, head) },
  { state: FRESH, when: () => true },
];

const builtAt = (commit, head) => BUILT.find((r) => r.when(commit, head)).state;

const worded = (row, x) => ({ state: row.state, says: SAYS[row.state]?.(x) ?? row.says });

const SAYS = {
  NEW: (x) => (x.there === FRESH ? "it was learned on the build this checkout is at" : "which build it was learned on cannot be settled here"),
  STALE: () => "it was learned on another build, so it reads as stale until a run here sees it again",
  INCOMING_NEWER: () => "the package's was learned on the build this checkout is at, and the one an earlier package brought was not",
  LOCAL_NEWER: (x) => (x.decided ? null : "the one an earlier package brought was learned on the build this checkout is at, and this one was not"),
};

// Forgetting is a person's, and a package carries no run that could bring the lesson back.
const isForgotten = ({ id, value }, tombstones) => suppressed({ ...value, id }, tombstones).yes;

const STAYS_FORGOTTEN = "it was forgotten here, and that stands";

const forgottenHere = (found, e, w) => (!found.held && !found.damaged && isForgotten(e, w.forgotten) ? { state: "LOCAL_NEWER", says: STAYS_FORGOTTEN } : null);

// What this room will not do about a lesson, and why; an action it takes says nothing.
const DECLINES = {
  refresh: (row) => (row.imported ? null : "what is here was said by a person on this machine, and a package never overwrites it"),
  unite: () => "one subject has one lesson here, so the two cannot stand beside each other",
};

// ---- writing, and taking back ---------------------------------------------------------------------------------------

const BROUGHT = "a package brought it from another machine, and no session here has seen it yet";

const UNSEEN = "whether it holds here, and why it happened there — what showed it stayed on the machine that learned it";

const landed = (step, by) => makeLesson({ ...Object.fromEntries(Object.keys(LESSON).map((k) => [k, step.value[k]])), id: step.id, because: BROUGHT, evidence: { sessions: [], runs: [], notes: [], missing: [UNSEEN] }, fe_commit: step.origin.commit ?? null, at: by.now, origin: originOf(step.origin, by.package) });

// Why one is left alone that the plan meant to write, in order. A file under its name that nothing here can read is
// somebody's to look at, and stood there for nobody's plan. And that nothing stands there is no leave to write where
// somebody has forgotten it since: an import that was cut short may have brought it before, and finishing that one is no
// second word on it.
const LEFT = [
  { when: (local, step) => revisionOf(local) !== step.before, says: MOVED },
  { when: (local, step, c) => local === null && c.learn.has(step.id), says: MOVED },
  { when: (local, step, c, forgotten) => local === null && isForgotten(step, forgotten), says: STAYS_FORGOTTEN },
];

function written(c, step, by, forgotten) {
  const local = here(c, step.id);
  const left = LEFT.find((l) => l.when(local, step, c, forgotten));
  if (left) return { id: step.id, kept: left.says };
  c.learn.save(landed(step, by));
  return { id: step.id, after: revisionOf(here(c, step.id)) };
}

const stood = (step, local, by) => ({ id: step.id, revision: local, stands: local === revisionOf(landed(step, by)) });

// The one way a lesson goes is that somebody forgets it, and that is kept a note of. How many there are of one tells
// whether it was since the import came: a note from before it is of a lesson that was learned again after that. Which is
// also what a clock would say, until it is set back.
const forgottenBy = (c) => ((notes) => (id) => notes.get(id)?.length ?? null)(groupedBy(c.learn.tombstones(), (t) => t.id));

function reverted(c, step, times) {
  const left = leftAlone(here(c, step.id), step, [], () => c.learn.damaged(step.id));
  return left ?? (step.image && step.mark !== times ? staysForgotten(c, step) : putBack(c, step));
}

// What the import had put it in the place of is the same lesson, and as forgotten as it is: whatever showed it, nothing has
// since. The note comes before the lesson goes, so where the two were cut apart the import's own may still stand.
const staysForgotten = (c, { id }) => (c.learn.remove(id), { id, kept: STAYS_FORGOTTEN, gone: true });

function putBack(c, { id, image }) {
  if (image) c.learn.save(image);
  if (!image) c.learn.remove(id);
  return { id, reverted: true };
}
