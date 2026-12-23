// BRINGING RECORDS IN, and taking them back out (0.7.0, ADR 0066): what happens once a plan is decided, in an order that
// lets an import cut short anywhere be finished by running it again, or be taken back as if it had never been.
//
//   importedBy(t, providers, x)          -> run, or null: nothing to write and nothing to finish, so no transfer
//     x          { doc, text, plan, asked, match, door, source, batch? }
//   takenBackBy(t, providers, id, door)  -> run
//   unfinishedIn(t)                      -> { id, stage, fold } of the transfer that is not over, or null
//     a run      { id, resumed, fold, rows }: what a journal says it came to (src/transfer/journal.mjs)
//
// Every record is written by its owner, through its owner's door. The rest is this module's: a transfer goes a BATCH at a
// time, one writer at a time (src/transfer/room.mjs), and each batch is three things in this order --
//
//   intent    what stood there before, for each record of it that is about to be written over
//   the writes, each only while its record is still what the plan saw
//   done      what each was left as, or why it was left alone
//
// so a journal always says which batch was being written when a process died, and the records themselves say which of it
// was: that batch is READ BACK first, and only what is not there is written. A transfer is taken back the same way, last
// batch first, and only what still stands exactly as the import left it. One already being taken back never goes forward.
//
// Two sessions that run the same import share it: each batch is one session's, whichever comes to it first. A session
// that slept through its own lock is the hard case, because it goes on writing when it wakes. How long the journal is
// says so: grown while a turn was this session's, it is read again before anything more is said, and what was written
// into a transfer that has meanwhile been taken back is taken out by whoever wrote it.
import { randomUUID } from "node:crypto";
import { refused } from "./guard.mjs";
import { foldOf, folded, stageOf, writtenBy } from "./journal.mjs";
import { forReview, overfull, talliedBy } from "./plan.mjs";
import { isTransferId } from "./room.mjs";
import { LIMITS, TRANSFER } from "./vocab.mjs";

// ---- one transfer, as a session works on it --------------------------------------------------------------------------

// How many records a batch holds is what the transfer was opened with, whatever this engine would cut one into now: the
// journal names its batches, and a name has to mean the same records to whoever finishes it.
const runOf = (t, providers, id, { doc, rows, fold, resumed = false }) => ({ t, id, doc, rows, fold, resumed, size: t.size(id), batches: batchesOf(providers, rows, doc, fold.first.batch), by: byOf(id, fold.first, doc) });

// What its owners are told of the import a record belongs to. The moment is the one it was opened at, whoever finishes it
// and whenever: a record read back is compared with what THIS import writes, to the letter.
const byOf = (id, opened, doc) => (provider) => ({ package: opened.package, operation: id, now: opened.now, meta: doc?.categories[provider.category]?.meta ?? {} });

function batchesOf(providers, rows, doc, size) {
  const acted = rows.filter((r) => r.action);
  served(providers, acted);
  return providers.flatMap((provider) => cut(stepsFor(provider, acted, doc), size).map((steps, i) => ({ name: `${provider.category}/${i + 1}`, provider, steps })));
}

function served(providers, rows) {
  const nobodys = [...new Set(rows.map((r) => r.category))].filter((name) => !providers.some((p) => p.category === name));
  if (nobodys.length) throw refused("SCHEMA_UNSUPPORTED", `this engine keeps no ${nobodys.join(", ")}, so it can neither finish this transfer nor take it back — the engine that made it can`);
}

// The plan's rows of one category, each with what its record says and how it was read there.
function stepsFor(provider, rows, doc) {
  const held = new Map((doc?.categories[provider.category]?.entries ?? []).map((e) => [e.id, e]));
  return rows.filter((r) => r.category === provider.category).map(({ entry, ...r }) => ({ ...r, value: held.get(r.id)?.value, origin: r.origin ?? held.get(r.id)?.origin }));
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
  { when: (open, x) => goesOn(open, x.doc), enter: (t, providers, x, open) => runOf(t, providers, open.id, { doc: x.doc, rows: t.plan(open.id).rows, fold: open.fold, resumed: true }) },
  { when: () => true, enter: (t, providers, x, open) => { throw unfinished(t, open); } },
];

const entered = (t, providers, x, open) => ENTRIES.find((e) => e.when(open, x)).enter(t, providers, x, open);

// Whether applying this package goes on with that transfer rather than beginning another.
export const goesOn = (open, doc) => open !== null && open.stage.forward && open.fold.first.digest === doc.integrity.fileDigest;

// What can be done about a transfer that is not over, as lines to run.
export const waysOut = (t, open) => [...(open.stage.forward && t.stagedAt(open.id) ? [{ run: `${TRANSFER} import ${open.id} --apply`, says: "finishes it, as it was planned then" }] : []), { run: `${TRANSFER} rollback ${open.id}`, says: "takes it back" }];

const inWords = (ways) => ways.map((w) => `${w.run} ${w.says}`).join(", ");

export const unfinished = (t, open) => refused("TRANSFER_UNFINISHED", `${open.id} is ${open.stage.says}, and nothing else is brought in until it is over: ${inWords(waysOut(t, open))}`);

function begun(t, providers, { doc, text, plan, asked, match, door, source, batch = LIMITS.batch }) {
  roomFor(providers, plan);
  const id = newId();
  const line = t.begin(id, "opened", { package: doc.packageId, digest: doc.integrity.fileDigest, plan: plan.id, strategy: plan.strategy, asked, match, door, now: t.io.now(), batch, source, counts: talliedBy(plan.rows) }, { staged: text, plan: worthKeeping(plan.rows) });
  return runOf(t, providers, id, { doc, rows: plan.rows, fold: foldOf([line]) });
}

// Nothing about it but itself: two sessions that begin the same import in the same instant begin two.
export const newId = () => `trf-${randomUUID().replaceAll("-", "").slice(0, 12)}`;

// What the disk remembers of a plan: every row something was to be done about or somebody was to look at, and of a record
// nothing but its row. One that was simply here already is a number.
const worthKeeping = (rows) => [...rows.filter((r) => r.action), ...forReview(rows)].map(({ entry, ...row }) => (row.action ? { ...row, origin: entry.origin } : row));

function roomFor(providers, plan) {
  const over = overfull(providers, plan);
  if (over.length) throw refused("NO_ROOM", `there is not room for all of it, so none of it is written: ${over.map((o) => `${o.title} holds ${o.held} of at most ${o.most}, and this adds ${o.adds}`).join("; ")}. Import part of it by name, with --only`);
}

// Whatever stops one part-way leaves it where running it again finds it, and whoever reads the error is told so -- unless
// another session has seen it through meanwhile.
function carried(run, word, fn) {
  try { return fn(); }
  catch (e) { throw Object.assign(e, { transfer: run.id, message: `${e.message}\n  ${leftAs(run, word, stageNow(run))}` }); }
}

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
  const there = was.images ? foundIn(run, batch) : intended(run, batch);
  wrote(run, batch, resultsOf(run, batch, there));
}

function wrote(run, batch, results) {
  caughtUp(run);
  said(run, "done", { batch: batch.name, results });
  if (stageOf(run.fold).forward) return;
  takenOut(run, batch);
  goingOn(run);
}

function intended(run, batch) {
  const over = batch.steps.filter((s) => s.before !== null).map((s) => s.id);
  said(run, "intent", { batch: batch.name, images: over.length ? batch.provider.images(over).map((i) => [i.id, i.image]) : [] });
  return new Map();
}

// The records of an unfinished batch that are already what this import writes: a session died after writing them and
// before it could say so.
function foundIn(run, batch) {
  batch.provider.recover?.(batch.steps.map((s) => s.id));
  const { images } = batchIn(run, batch);
  const steps = batch.steps.map((s) => ({ ...s, image: images.get(s.id) ?? null }));
  return new Map(batch.provider.verify(steps, run.by(batch.provider)).filter((v) => v.stands).map((v) => [v.id, { id: v.id, after: v.revision }]));
}

function resultsOf(run, batch, there) {
  const rest = batch.steps.filter((s) => !there.has(s.id));
  const wrote = new Map((rest.length ? batch.provider.apply(rest, run.by(batch.provider)) : []).map((r) => [r.id, r]));
  return batch.steps.map((s) => there.get(s.id) ?? wrote.get(s.id));
}

// What each owner keeps ABOUT its records comes after all of them, and then every one is read back from where it stands:
// what an import says it wrote is what is there.
function concluded(run) {
  goingOn(run);
  if (run.fold.lines.has("finished")) return;
  const parts = partsOf(run);
  for (const { provider, steps } of parts) provider.applied?.(steps, run.by(provider));
  stillGoing(run, parts);
}

function stillGoing(run, parts) {
  caughtUp(run);
  if (!stageOf(run.fold).forward) for (const { provider, steps } of parts) provider.reverted?.(steps, run.by(provider));
  goingOn(run);
  closed(run, "finished", { stood: Object.fromEntries(parts.map(({ provider, steps }) => [provider.category, provider.verify(steps, run.by(provider)).filter((v) => v.stands).length])) });
}

function closed(run, kind, record) {
  said(run, kind, record);
  run.t.unstage(run.id);
}

// What the import wrote, one owner at a time.
const partsOf = (run) => [...new Set(run.batches.map((b) => b.provider))].map((provider) => ({ provider, steps: run.batches.filter((b) => b.provider === provider).flatMap((b) => writtenBy(run.fold, b)) })).filter((p) => p.steps.length);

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
  return runOf(t, providers, id, { doc: t.staged(id), rows: t.plan(id).rows, fold });
}

function undone(run, door) {
  inTurn(run, () => turned(run, door));
  for (const batch of [...run.batches].reverse()) inTurn(run, () => reverted(run, batch));
  inTurn(run, () => over(run));
  return run;
}

// From here it only goes back. The batch that was being written when it stopped is settled now, by what is there.
function turned(run, door) {
  if (!run.fold.lines.has("rollback-started")) said(run, "rollback-started", { door });
  for (const batch of run.batches.filter((b) => batchIn(run, b).images && !batchIn(run, b).results)) said(run, "done", { batch: batch.name, results: settledNow(run, batch) });
}

const UNTOLD = "the package it came in is gone, so nothing shows whether the import wrote it";
const NEVER_WRITTEN = "the import stopped before it wrote this one";

function settledNow(run, batch) {
  const there = run.doc ? foundIn(run, batch) : new Map();
  return batch.steps.map((s) => there.get(s.id) ?? { id: s.id, kept: run.doc ? NEVER_WRITTEN : UNTOLD });
}

function reverted(run, batch) {
  const was = batchIn(run, batch);
  if (was.results && !was.reverted) takenOut(run, batch);
}

function takenOut(run, batch) {
  const steps = writtenBy(run.fold, batch);
  said(run, "reverted", { batch: batch.name, results: steps.length ? batch.provider.revert(steps, run.by(batch.provider)) : [] });
}

function over(run) {
  if (run.fold.lines.has("rolled-back")) return;
  const gone = goneIn(run);
  for (const { provider, steps } of partsOf(run).reverse()) provider.reverted?.(steps.filter((s) => gone.get(provider).has(s.id)), run.by(provider));
  closed(run, "rolled-back", {});
}

const goneIn = (run) => new Map(partsOf(run).map(({ provider }) => [provider, new Set(run.batches.filter((b) => b.provider === provider).flatMap((b) => batchIn(run, b).reverted ?? []).filter((r) => r.reverted).map((r) => r.id))]));
