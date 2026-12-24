// BRINGING RECORDS IN, and taking them back out (0.7.0, ADR 0066): what happens once a plan is decided, in an order that
// lets an import cut short anywhere be finished by running it again, or be taken back as if it had never been.
//
//   importedBy(t, providers, x)          -> run, or null: nothing to write and nothing to finish, so no transfer
//     x          { doc, text, plan, asked, match, door, source, batch? }
//   takenBackBy(t, providers, id, door)  -> run
//   unfinishedIn(t)                      -> { id, stage, fold } of the transfer that is not over, or null
//     a run      { id, resumed, fold, batches }: what a journal says it came to (src/transfer/journal.mjs)
//
// Every record is written by its owner, through its owner's door. The rest is this module's: a transfer goes a BATCH at a
// time, one writer at a time (src/transfer/room.mjs), and each batch is three things in this order --
//
//   intent    every record of it, with what is to be done to it and what stands there now
//   the writes, each only while its record is still what the plan saw
//   done      what each was left as, or why it was left alone
//
// so a journal always says which batch was being written when a process died, and the records themselves say which of it
// was: that batch is READ BACK first, and only what is not there is written. A transfer is taken back the same way, last
// batch first, and only what still stands exactly as the import left it. One already being taken back never goes forward.
//
// Going ON takes what was planned and the package it came from. Going BACK takes the journal and nothing else, so no other
// file of a transfer, damaged, is ever what keeps somebody from being rid of it.
//
// Two sessions that run the same import share it: each batch is one session's, whichever comes to it first. A session
// that slept through its own lock is the hard case, because it goes on writing when it wakes. How long the journal is
// says so: grown while a turn was this session's, it is read again before anything more is said, and what was written
// into a transfer that has meanwhile been taken back is taken out by whoever wrote it.
import { randomUUID } from "node:crypto";
import { revisionOf } from "../portable.mjs";
import { beneath, sayingSo } from "./beneath.mjs";
import { refused } from "./guard.mjs";
import { categoryOf, foldOf, folded, stageOf, writtenBy } from "./journal.mjs";
import { blockedBy } from "./machine.mjs";
import { forReview, overfull, talliedBy } from "./plan.mjs";
import { isTransferId } from "./room.mjs";
import { LIMITS, TRANSFER } from "./vocab.mjs";

// ---- one transfer, as a session works on it --------------------------------------------------------------------------

// What its owners are told of the import a record belongs to is the same whoever finishes it and whenever, the moment it
// was opened at included: a record read back is compared with what THIS import writes, to the letter.
const runOf = (t, providers, id, fold, { batches = [], resumed = false } = {}) => ({ t, providers, id, fold, batches, resumed, size: t.size(id), beneath: beneath(t, { id, fold }), by: { package: fold.first.package, operation: id, now: fold.first.now } });

// How many records a batch holds is what the transfer was opened with, whatever this engine would cut one into now: the
// journal names its batches, and a name has to mean the same records to whoever finishes it.
function batchesOf(providers, rows, doc, size) {
  const acted = rows.filter((r) => r.action);
  served(providers, acted.map((r) => r.category));
  return providers.flatMap((provider) => cut(stepsFor(provider, acted, doc), size).map((steps, i) => ({ name: `${provider.category}/${i + 1}`, provider, steps })));
}

function served(providers, categories) {
  const nobodys = [...new Set(categories)].filter((name) => !providers.some((p) => p.category === name));
  if (nobodys.length) throw refused("SCHEMA_UNSUPPORTED", `this engine keeps no ${nobodys.join(", ")}, so it can neither finish this transfer nor take it back — the engine that made it can`);
}

// The plan's rows of one category, each with what its record says and how it was read there.
function stepsFor(provider, rows, doc) {
  const held = new Map((doc.categories[provider.category]?.entries ?? []).map((e) => [e.id, e]));
  return rows.filter((r) => r.category === provider.category).map(({ entry, ...r }) => ({ ...r, value: held.get(r.id)?.value, origin: held.get(r.id)?.origin }));
}

const cut = (steps, size) => Array.from({ length: Math.ceil(steps.length / size) }, (_, i) => steps.slice(i * size, (i + 1) * size));

// One thing at a time, on the journal as it is NOW: another session may have gone on with this very transfer.
const inTurn = (run, fn) => run.t.transact(() => (caughtUp(run), fn()));

function caughtUp(run) {
  if (run.t.size(run.id) !== run.size) Object.assign(run, { fold: run.t.fold(run.id), size: run.t.size(run.id) });
}

function said(run, kind, record = {}) {
  const { line, bytes } = run.t.append(run.id, kind, record);
  folded(run.fold, line);
  run.size += bytes;
}

const batchIn = (run, batch) => run.fold.batches.get(batch.name) ?? {};

// ---- beginning, or going on ------------------------------------------------------------------------------------------

export const unfinishedIn = (t) => t.list().map((id) => ((fold) => ({ id, fold, stage: stageOf(fold) }))(t.fold(id))).find((x) => x.stage.open) ?? null;

const nothingTo = (open, x) => open === null && !x.plan.rows.some((r) => r.action);

// Asked once before the lock, so a look that finds nothing to do takes none and leaves no room behind -- and once more
// under it, because the transfer it was going to finish may be over by then.
export function importedBy(t, providers, x) {
  if (nothingTo(unfinishedIn(t), x)) return null;
  const run = t.transact(() => (t.sweep(), entered(t, providers, x, unfinishedIn(t))));
  return run && carried(run, "import", () => finished(run));
}

// The same package again goes on with the import that stopped, as it was planned then. Anything else waits: of two
// imports half done, nothing could say which a record is.
const ENTRIES = [
  { when: nothingTo, enter: () => null },
  { when: (open) => open === null, enter: (t, providers, x) => begun(t, providers, x) },
  { when: (open, x) => goesOn(open, x.doc), enter: (t, providers, x, open) => goneOnWith(t, providers, x, open) },
  { when: () => true, enter: (t, providers, x, open) => { throw unfinished(t, open); } },
];

const entered = (t, providers, x, open) => ENTRIES.find((e) => e.when(open, x)).enter(t, providers, x, open);

// Whether applying this package goes on with that transfer rather than beginning another.
export const goesOn = (open, doc) => open !== null && open.stage.forward && open.fold.first.digest === doc.integrity.fileDigest;

export const unplanned = (id) => refused("TRANSFER_UNREADABLE", `what ${id} was going to do is missing or damaged, so it cannot be finished. ${TRANSFER} rollback ${id} takes back what came of it, and the package can then be imported again`);

function goneOnWith(t, providers, { doc }, { id, fold }) {
  const rows = t.plan(id);
  if (!rows) throw unplanned(id);
  return runOf(t, providers, id, fold, { batches: batchesOf(providers, rows, doc, fold.first.batch), resumed: true });
}

// What can be done about a transfer that is not over, as lines to run: only what would do it, so what going on takes is
// looked at first.
export const waysOut = (t, open) => [...(open.stage.forward && t.plan(open.id) && t.staged(open.id) ? [{ run: `${TRANSFER} import ${open.id} --apply`, says: "finishes it, as it was planned then" }] : []), { run: `${TRANSFER} rollback ${open.id}`, says: "takes it back" }];

const inWords = (ways) => ways.map((w) => `${w.run} ${w.says}`).join(", ");

export const unfinished = (t, open) => refused("TRANSFER_UNFINISHED", `${open.id} is ${open.stage.says}, and nothing else is brought in until it is over: ${inWords(waysOut(t, open))}`);

function begun(t, providers, { doc, text, plan, asked, match, door, source, batch = LIMITS.batch }) {
  roomFor(providers, plan);
  const id = newId();
  const line = t.begin(id, "opened", { package: doc.packageId, digest: doc.integrity.fileDigest, plan: plan.id, strategy: plan.strategy, asked, match, door, now: t.io.now(), batch, source, counts: talliedBy(plan.rows) }, { staged: text, plan: worthKeeping(plan.rows) });
  return runOf(t, providers, id, foldOf([line]), { batches: batchesOf(providers, plan.rows, doc, batch) });
}

// Nothing about it but itself: two sessions that begin the same import in the same instant begin two.
export const newId = () => `trf-${randomUUID().replaceAll("-", "").slice(0, 12)}`;

// What the disk remembers of a plan: every row something was to be done about or somebody was to look at, and of a record
// nothing but its row. One that was simply here already is a number.
const worthKeeping = (rows) => [...rows.filter((r) => r.action), ...forReview(rows)].map(({ entry, ...row }) => row);

function roomFor(providers, plan) {
  const over = overfull(providers, plan);
  if (over.length) throw refused("NO_ROOM", `there is not room for all of it, so none of it is written: ${over.map((o) => `${o.title} holds ${o.held} of at most ${o.most}, and this adds ${o.adds}`).join("; ")}. Import part of it by name, with --only`);
}

// Whatever stops one part-way leaves it where running it again finds it, and whoever reads the error is told so -- unless
// another session has seen it through meanwhile.
function carried(run, word, fn) {
  try { return fn(); }
  catch (e) { throw leaving(run, word, blockedBy(e)); }
}

const leaving = (run, word, e) => Object.assign(e, { transfer: run.id, message: `${e.message}\n  ${leftAs(run, word, stageNow(run))}` });

const leftAs = (run, word, stage) => (stage.open ? `the ${word} ${run.id} stopped part-way, and what it did stands: ${inWords(waysOut(run.t, { id: run.id, stage }))}` : `${run.id} is ${stage.says}`);

function stageNow(run) {
  try { return stageOf(run.t.fold(run.id)); }
  catch { return stageOf(run.fold); }
}

// ---- forward ---------------------------------------------------------------------------------------------------------

function finished(run) {
  for (const batch of run.batches) inTurn(run, () => brought(run, batch));
  inTurn(run, () => concluded(run));
  return run;
}

function goingOn(run) {
  if (!stageOf(run.fold).forward) throw refused("TRANSFER_TAKEN_BACK", `another session is taking ${run.id} back, so nothing more of it is written`);
}

function brought(run, batch) {
  goingOn(run);
  const was = batchIn(run, batch);
  if (was.results) return;
  const there = was.steps ? foundIn(run, batch) : intended(run, batch);
  wrote(run, batch, resultsOf(run, batch, there));
}

function wrote(run, batch, results) {
  caughtUp(run);
  said(run, "done", { batch: batch.name, results });
  if (stageOf(run.fold).forward) return;
  takenOut(run, batch);
  goingOn(run);
}

// Where nothing stood there is nothing to say of it: `[id, action]`.
function intended(run, batch) {
  const over = batch.steps.filter((s) => s.before !== null).map((s) => s.id);
  const images = new Map((over.length ? batch.provider.images(over) : []).map((i) => [i.id, i.image]));
  said(run, "intent", { batch: batch.name, steps: batch.steps.map((s) => (images.has(s.id) ? [s.id, s.action, s.before, images.get(s.id)] : [s.id, s.action])) });
  return new Map();
}

// The records of an unfinished batch that are already what this import writes: a session died after writing them and
// before it could say so.
function foundIn(run, batch) {
  const begun = batchIn(run, batch).steps;
  batch.provider.recover?.([...begun.keys()]);
  const steps = batch.steps.map((s) => ({ ...s, image: begun.get(s.id)?.image ?? null }));
  return new Map(batch.provider.verify(steps, run.by).filter((v) => v.stands).map((v) => [v.id, { id: v.id, after: v.revision }]));
}

function resultsOf(run, batch, there) {
  const rest = batch.steps.filter((s) => !there.has(s.id));
  const wrote = new Map((rest.length ? batch.provider.apply(rest, run.by) : []).map((r) => [r.id, r]));
  return batch.steps.map((s) => there.get(s.id) ?? wrote.get(s.id));
}

// Every record is read back from where it stands, once all of them are written: what an import says it wrote is what is
// there.
function concluded(run) {
  goingOn(run);
  if (!run.fold.lines.has("finished")) ended(run, { stood: Object.fromEntries(partsOf(run).map(({ provider, steps }) => [provider.category, provider.verify(steps, run.by).filter((v) => v.stands).length])) });
}

// Reading them back takes its time too, and another session may have begun to take it back meanwhile.
function ended(run, record) {
  caughtUp(run);
  goingOn(run);
  closed(run, "finished", record);
}

function closed(run, kind, record) {
  said(run, kind, record);
  run.t.unstage(run.id);
}

// What the import wrote, one owner at a time.
const partsOf = (run) => [...new Set(run.batches.map((b) => b.provider))].map((provider) => ({ provider, steps: run.batches.filter((b) => b.provider === provider).flatMap((b) => stepsWritten(run, b)) })).filter((p) => p.steps.length);

const stepsWritten = (run, batch) => ((wrote) => batch.steps.filter((s) => wrote.has(s.id)).map((s) => ({ ...s, ...wrote.get(s.id) })))(new Map(writtenBy(run.fold, batch.name).map((o) => [o.id, o])));

// ---- and back --------------------------------------------------------------------------------------------------------

export const unknown = (id) => {
  throw refused("TRANSFER_UNKNOWN", `there is no transfer ${isTransferId(id) ? id : "called that"} here — \`${TRANSFER} history\` lists the ones there are`);
};

export function takenBackBy(t, providers, id, door) {
  const run = t.transact(() => reopened(t, providers, id));
  return stageOf(run.fold).undoes ? carried(run, "rollback of", () => undone(run, door)) : run;
}

function reopened(t, providers, id) {
  const fold = t.exists(id) ? t.fold(id) : unknown(id);
  const { undoes } = stageOf(fold);
  if (typeof undoes === "string") throw refused("TRANSFER_NOT_UNDONE", `${id}: ${undoes}`);
  served(providers, [...fold.batches.keys()].map(categoryOf));
  return runOf(t, providers, id, fold);
}

// What there is to take back is what the journal says was begun.
const begunIn = (run) => [...run.fold.batches.keys()].map((name) => ({ name, provider: run.providers.find((p) => p.category === categoryOf(name)) }));

function undone(run, door) {
  inTurn(run, () => turned(run, door));
  for (const batch of begunIn(run).reverse()) inTurn(run, () => reverted(run, batch));
  inTurn(run, () => over(run));
  return run;
}

// From here it only goes back. The batch that was being written when it stopped is settled now, by what is there.
function turned(run, door) {
  if (!run.fold.lines.has("rollback-started")) said(run, "rollback-started", { door });
  for (const batch of begunIn(run).filter((b) => !batchIn(run, b).results)) said(run, "done", { batch: batch.name, results: settledNow(run, batch) });
}

const CANNOT_TELL = "what was planned, or the package itself, is gone or damaged, so nothing here shows whether the import wrote it";
const NEVER_WRITTEN = "the import stopped before it wrote this one";

// Only what was planned for a record and what the package says of it tell whether one that stands here is this import's.
// Without them it is still certain of one that is as it was before: that was never written.
function settledNow(run, batch) {
  const steps = stepsKnown(run, batch);
  const there = foundIn(run, { ...batch, steps });
  const known = new Set([...steps.map((s) => s.id), ...unmovedIn(run, batch)]);
  return [...batchIn(run, batch).steps.keys()].map((id) => there.get(id) ?? { id, kept: known.has(id) ? NEVER_WRITTEN : CANNOT_TELL });
}

function stepsKnown(run, batch) {
  const [rows, doc, begun] = [run.t.plan(run.id), run.t.staged(run.id), batchIn(run, batch).steps];
  return rows && doc ? stepsFor(batch.provider, rows.filter((r) => begun.has(r.id)), doc) : [];
}

function unmovedIn(run, batch) {
  const begun = batchIn(run, batch).steps;
  return batch.provider.images([...begun.keys()]).filter(({ id, image }) => revisionOf(image) === revisionOf(begun.get(id).image)).map((i) => i.id);
}

function reverted(run, batch) {
  const was = batchIn(run, batch);
  if (was.results && !was.reverted) takenOut(run, batch);
}

// Each is put back as what stood there before this import: or before another, when what stood there is one's that is gone
// (src/transfer/beneath.mjs).
function takenOut(run, batch) {
  const wrote = run.beneath(categoryOf(batch.name), toldAnew(run, batch, writtenBy(run.fold, batch.name)));
  const back = putBackBy(batch.provider, wrote.filter((o) => !o.untold), run.by);
  sayingSo(run.t, run, wrote.filter((o) => back.get(o.id)?.reverted));
  said(run, "reverted", { batch: batch.name, results: wrote.map((o) => becameOf(o, back.get(o.id))) });
}

// Where the line that said so is lost, the plan may still show that NOTHING stood there, and then the record just goes.
// What did stand there is nowhere else.
function toldAnew(run, batch, wrote) {
  if (!wrote.some((o) => o.untold)) return wrote;
  const added = new Set((run.t.plan(run.id) ?? []).filter((r) => r.category === categoryOf(batch.name) && r.before === null).map((r) => r.id));
  return wrote.map((o) => (added.has(o.id) ? { ...o, untold: false } : o));
}

const putBackBy = (provider, steps, by) => new Map((steps.length ? provider.revert(steps, by) : []).map((r) => [r.id, r]));

const UNSAID = "the journal no longer says what stood there before, and nothing is put back that nobody knows";

const becameOf = ({ id, gone }, result = { id, kept: UNSAID }) => (result.reverted && gone.length ? { ...result, past: gone.map((g) => g.transfer) } : result);

function over(run) {
  if (!run.fold.lines.has("rolled-back")) closed(run, "rolled-back", {});
}
