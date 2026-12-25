// BRINGING RECORDS IN, and taking them back out (0.7.0, ADR 0066): what happens once a plan is decided, in an order that
// lets an import cut short anywhere be finished by running it again, or be taken back as if it had never been.
//
//   importedBy(t, providers, x)          -> run, or null, and then there is no transfer: nothing to write and nothing to
//                                           finish, or what the plan saw is not what is here by now
//     x          { doc, text, plan, asked, match, door, source, batch?, meanwhile?: what `watched` gave the planner }
//   takenBackBy(t, providers, id, door)  -> run
//   unfinishedIn(t)                      -> { id, stage, fold } of the transfer that is not over, or null
//   watched(t)                           -> what is asked once a look is through: () -> { open, again }
//   heldUpBy(t)                          -> the same with all there is of it (src/transfer/room.mjs whole), or null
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
// What a journal does NOT say is looked at, and never taken for something that did not happen: a power cut takes the end
// of a file, and of the last seconds whole records, in no order. So an import that is gone on with looks at every batch
// again, those called done too, and writes what stands as it did before; one that is taken back looks at every batch it
// had planned and says nothing of; and taking it back once more, begun or over, puts back what still stands as it left it.
// That a rollback is over is said once all it did is on the disk itself, so nothing of that ever comes back.
//
// Going ON takes what was planned and the package it came from. Going BACK takes the journal and nothing else, so no other
// file of a transfer, damaged, is ever what keeps somebody from being rid of it: where one is, a record nothing left can
// tell for the import's own is kept, and named.
//
// Two sessions that run the same import share it: each batch is one session's, whichever comes to it first. One that was
// held up for so long that its lock was taken for a dead one's writes nothing more in the turn it had (src/store/lock.mjs):
// what it decided there was about a store that is another session's by now. An owner asks for THIS turn too, once it has
// its own, and lets whoever is still writing in its room come to an end before what stands there is gone by. So a turn that
// was lost is begun again, on what the journal and the store say by then -- and what was written in the very instant it was
// lost, into a transfer that has meanwhile been taken back, is taken out by whoever wrote it.
import { randomUUID } from "node:crypto";
import { Blocked } from "../errors.mjs";
import { inPieces } from "../grouped.mjs";
import { CHANGED, stateRow } from "../portable.mjs";
import { TurnLost } from "../store/lock.mjs";
import { beneath } from "./beneath.mjs";
import { refused } from "./guard.mjs";
import { broughtBy, categoryOf, grown, stageOf } from "./journal.mjs";
import { blockedBy } from "./machine.mjs";
import { overfull, talliedBy, toldOf } from "./plan.mjs";
import { BUSY, isTransferId } from "./room.mjs";
import { HOLDS_UP, LIMITS, TRANSFER } from "./vocab.mjs";

// ---- one transfer, as a session works on it --------------------------------------------------------------------------

// What its owners are told of the import a record belongs to is the same whoever finishes it and whenever, the moment it
// was opened at included: a record read back is compared with what THIS import writes, to the letter.
function runOf(t, providers, id, fold, { batches = [], resumed = false } = {}) {
  const run = { t, providers, id, fold, batches, resumed, slept: false, by: { package: fold.first.package, operation: id, now: fold.first.now, still: t.mine } };
  return Object.assign(run, { beneath: beneath(t, run) });
}

// One that another session worked on. It may have died before what it wrote was on the disk itself (src/transfer/room.mjs).
function joined(t, providers, id, fold, how) {
  t.madeSure(id);
  return runOf(t, providers, id, fold, how);
}

// How many records a batch holds is what the transfer was opened with, whatever this engine would cut one into now: the
// journal names its batches, and a name has to mean the same records to whoever finishes it.
function batchesOf(providers, rows, doc, size) {
  const acted = rows.filter((r) => r.action);
  served(providers, acted.map((r) => r.category));
  return providers.flatMap((provider) => inPieces(stepsFor(provider, acted, doc), size).map((steps, i) => ({ name: `${provider.category}/${i + 1}`, provider, steps })));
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

// One thing at a time, on the journal as it is NOW: another session may have gone on with this very transfer.
function inTurn(run, fn, again = BEGUN_AGAIN) {
  try { return run.t.transact(() => (caughtUp(run), fn())); }
  catch (e) { if (!(e instanceof TurnLost) || again === 0) throw e; }
  run.slept = true;
  return inTurn(run, fn, again - 1);
}

// A machine that loses a turn this often has something else to see to.
const BEGUN_AGAIN = 3;

// A batch's turn. One that was lost may have ended in a write that nobody asked for any more, over another session's: an
// owner that keeps a journal of its own puts back what that says first, whatever there is left to do about the batch.
const aboutOne = (run, batch, does) => inTurn(run, () => (run.slept && batch.provider.recover(batch.steps.map((s) => s.id)), does(run, batch)));

// Whether what the journal says of a batch is all there is to know of it, or what stands there has to be looked at.
const looksAgain = (run) => run.resumed || run.slept;

function caughtUp(run) {
  if (run.t.size(run.id) === run.fold.size) return;
  run.t.madeSure(run.id);
  run.fold = run.t.fold(run.id);
}

const said = (run, kind, record = {}) => grown(run.fold, run.t.append(run.id, kind, record));

const batchIn = (run, batch) => run.fold.batches.get(batch.name) ?? {};

// ---- beginning, or going on ------------------------------------------------------------------------------------------

// What holds another import up now, with all that says what can be done about it.
export const heldUpBy = (t) => ((open) => ((x) => (x?.stage.open ? x : null))(open && t.whole(open.id)))(unfinishedIn(t));

// Of one that is over nobody asks more than how it stands, so no more is kept: a journal is as long as what its import
// brought, and a project may have many.
const eachOf = (t) => t.list().map((id) => standing(id, t.fold(id)));

const standing = (id, fold) => ((stage) => ({ id, stage, size: fold.size, fold: stage.open ? fold : null }))(stageOf(fold));

const theOpen = (all) => all.find((x) => x.stage.open) ?? null;

export const unfinishedIn = (t) => theOpen(eachOf(t));

// A look goes from one owner's room to the next, and so does an import: of one that another session was at meanwhile, what
// was found may hold a part. The journals tell, since a line of its own comes before anything a transfer writes, and none
// is ever taken out of one. So whoever begins this before the first look, and asks once the last is through, knows which
// have ended in between, and looks once more (`again`), and which one is not over, and says so (`open`).
export function watched(t) {
  const before = new Map(t.list().map((id) => [id, t.size(id)]));
  const endedSince = ({ id, size, stage }) => !stage.open && stage.nothing === null && size !== before.get(id);
  return () => ((all) => ({ open: theOpen(all), again: all.some(endedSince) }))(eachOf(t));
}

const nothingTo = (open, x) => open === null && !x.plan.rows.some((r) => r.action);

// Asked once before the lock, so a look that finds nothing to do, or no room to do it in, takes none and leaves nothing
// behind -- and once more under it, because the transfer it was going to finish may be over by then.
export function importedBy(t, providers, x) {
  const open = unfinishedIn(t);
  if (nothingTo(open, x)) return null;
  if (open === null) roomFor(providers, x.plan);
  const run = t.transact(() => (t.sweep(), entered(t, providers, x, x.meanwhile?.() ?? { open: unfinishedIn(t), again: false })));
  return run && carried(run, "import", () => finished(run));
}

// The same package again goes on with the import that stopped, as it was planned then. Anything else waits: of two
// imports half done, nothing could say which a record is. And one that is planned anew is planned on what is here: another
// may have gone since, and with it what this one had found here and was going to write nothing of.
const ENTRIES = [
  { when: ({ open }, x) => nothingTo(open, x), enter: () => null },
  { when: ({ open, again }) => open === null && again, enter: () => null },
  { when: ({ open }) => open === null, enter: (t, providers, x) => begun(t, providers, x) },
  { when: ({ open }, x) => goesOn(open, x.doc), enter: (t, providers, x, { open }) => goneOnWith(t, providers, x, open) },
  { when: () => true, enter: (t) => { throw unfinished(heldUpBy(t)); } },
];

const entered = (t, providers, x, now) => ENTRIES.find((e) => e.when(now, x)).enter(t, providers, x, now);

// Whether applying this package goes on with that transfer rather than beginning another.
export const goesOn = (open, doc) => open !== null && open.stage.forward && open.fold.first.digest === doc.integrity.fileDigest;

export const unplanned = (id) => refused("TRANSFER_UNREADABLE", `what ${id} was going to do is missing or damaged, so it cannot be finished. ${TRANSFER} rollback ${id} takes back what came of it, and the package can then be imported again`);

function goneOnWith(t, providers, { doc }, { id, fold }) {
  const rows = t.plan(id);
  if (!rows) throw unplanned(id);
  return joined(t, providers, id, fold, { batches: batchesOf(providers, rows, doc, fold.first.batch), resumed: true });
}

// What can be done about a transfer that is not over, as lines to run: only what would do it, so what going on takes is
// looked at first. Without it a rollback cannot be sure of everything either, and says so before it is chosen.
const PARTLY = "takes back what can still be told for its own";

const WAYS = [
  { when: ({ stage }) => !stage.forward, onward: () => [], back: "takes it back" },
  { when: ({ rows }) => rows === null, onward: () => [], back: PARTLY },
  { when: ({ doc }) => doc === null, onward: () => [{ run: null, says: "the package it was bringing in is gone from here: importing the very same file again, with --apply, finishes it" }], back: PARTLY },
  { when: () => true, onward: ({ id }) => [{ run: `${TRANSFER} import ${id} --apply`, says: "finishes it, as it was planned then" }], back: "takes it back" },
];

export const waysOut = (open) => ((way) => [...way.onward(open), { run: `${TRANSFER} rollback ${open.id}`, says: way.back }])(WAYS.find((w) => w.when(open)));

const inWords = (ways) => ways.map((w) => [w.run, w.says].filter(Boolean).join(" ")).join(", ");

export const unfinished = (open) => (open ? refused("TRANSFER_UNFINISHED", `${open.id} is ${open.stage.says}, ${HOLDS_UP}: ${inWords(waysOut(open))}`) : new Blocked(BUSY));

function begun(t, providers, { doc, text, plan, asked, match, door, source, batch = LIMITS.batch }) {
  roomFor(providers, plan);
  const id = newId();
  const fold = t.begin(id, "opened", { package: doc.packageId, digest: doc.integrity.fileDigest, plan: plan.id, strategy: plan.strategy, asked, match, door, now: t.io.now(), batch, source, counts: talliedBy(plan.rows) }, { staged: text, plan: worthKeeping(plan.rows), found: foundHere(providers, plan.rows, batch) });
  return runOf(t, providers, id, fold, { batches: batchesOf(providers, plan.rows, doc, batch) });
}

// The records that stand here already and say the very same: nothing is written of them, and whoever brought one first, it
// is this import's too from now on (src/transfer/beneath.mjs). Said in batches of their own, beside those that are written.
const foundHere = (providers, rows, size) => providers.flatMap((provider) => inPieces(rows.filter((r) => r.category === provider.category && isHere(r)), size).map((mine, i) => ({ batch: `${provider.category}/here-${i + 1}`, steps: seenAt(provider, mine) })));

const isHere = (r) => !r.action && r.before !== null && !r.elsewhere && !stateRow(r.state).differs;

const seenAt = (provider, rows) => ((decided) => rows.map((r) => cut([r.id, r.before, decided.get(r.id)?.mark ?? null])))(byItsId(provider.decided?.(rows.map((r) => r.id)) ?? []));

// Nothing about it but itself: two sessions that begin the same import in the same instant begin two.
export const newId = () => `trf-${randomUUID().replaceAll("-", "").slice(0, 12)}`;

// What the disk remembers of a plan: every row a reader was told of, and of a record nothing but its row.
const worthKeeping = (rows) => toldOf(rows).map(({ entry, ...row }) => row);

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

const leaving = (run, word, e) => Object.assign(e, { transfer: run.id, message: `${e.message}\n  ${leftAs(run, word, leftOf(run))}` });

const leftAs = (run, word, x) => (x.stage.open ? `the ${word} ${run.id} stopped part-way, and what it did stands: ${inWords(waysOut(x))}` : `${run.id} is ${x.stage.says}`);

// Of one this machine will not read back now, what this session itself had of it a moment ago.
function leftOf(run) {
  try { return run.t.whole(run.id); }
  catch { return { id: run.id, rows: [], doc: {}, stage: stageOf(run.fold) }; }
}

// ---- forward ---------------------------------------------------------------------------------------------------------

function finished(run) {
  for (const batch of run.batches) aboutOne(run, batch, brought);
  inTurn(run, () => concluded(run));
  return run;
}

function goingOn(run) {
  if (!stageOf(run.fold).forward) throw refused("TRANSFER_TAKEN_BACK", `another session is taking ${run.id} back, so nothing more of it is written`);
}

function brought(run, batch) {
  if (run.slept && !stageOf(run.fold).forward) leftBehind(run, batch);
  goingOn(run);
  if (!batchIn(run, batch).results || looksAgain(run)) wrote(run, batch, foundIn(run, batch));
}

function wrote(run, batch, there) {
  if (!batchIn(run, batch).steps) intended(run, batch, there);
  const results = resultsOf(run, batch, there);
  if (saysMore(results, batchIn(run, batch).results)) said(run, "done", { batch: batch.name, results });
}

// Of a batch that was done already, that a record is as it was left is no news.
const saysMore = (results, had) => !had || ((left) => results.some((r) => r.after && left.get(r.id) !== r.after))(new Map(had.map((r) => [r.id, r.after])));

// Of one that already stands as this import writes it there is nothing to announce.
function intended(run, batch, there) {
  const steps = batch.steps.filter((s) => !there.has(s.id));
  const over = steps.filter((s) => s.before !== null).map((s) => s.id);
  const stood = byItsId(over.length ? batch.provider.images(over) : []);
  const decided = byItsId(batch.provider.decided?.(steps.map((s) => s.id)) ?? []);
  said(run, "intent", { batch: batch.name, steps: steps.map((s) => announced(s, stood.get(s.id), decided.get(s.id))) });
}

const byItsId = (rows) => new Map(rows.map((r) => [r.id, r]));

// `[id, action]` where nothing stood and nobody here had decided anything, and else what did, its revision, and the mark
// of what was decided. What stood there is kept only while it is what the plan saw: an import whose first lines about it
// are lost may have written over it already, and its own record is not what stood there.
const announced = (step, found, decided) => cut([step.id, step.action, step.before, found?.revision === step.before ? found.image : null, decided?.mark ?? null]);

const cut = (row) => row.slice(0, row.findLastIndex((x) => x !== null) + 1);

// The records of a batch that are already as this import writes them. In one that begins there are none, unless another
// session has gone on with it.
function foundIn(run, batch) {
  if (!looksAgain(run) && !batchIn(run, batch).steps) return new Map();
  return new Map(lookedAt(run, batch).filter((s) => s.stands).map((s) => [s.id, { id: s.id, after: s.revision }]));
}

// What stands under each record of a batch now, whatever the journal says of it, as `{ id, before, image, revision,
// stands }`. What an import writes is made of what the package says and of what stood there before; without either,
// nobody can tell whether what stands is that, and `stands` is null.
function lookedAt(run, batch) {
  const steps = stepsOf(run, batch);
  batch.provider.recover(steps.map((s) => s.id));
  const [asked, rest] = [steps.filter(isTold), steps.filter((s) => !isTold(s))];
  const seen = byItsId([...(asked.length ? batch.provider.verify(asked, run.by) : []), ...(rest.length ? batch.provider.images(rest.map((s) => s.id)) : [])]);
  return steps.map(({ id, before, image }) => ({ id, before, image, revision: seen.get(id).revision, stands: seen.get(id).stands ?? null }));
}

const stepsOf = (run, batch) => ((begun) => batch.steps.map((s) => ({ ...s, image: begun?.get(s.id)?.image ?? null })))(batchIn(run, batch).steps);

const isTold = (step) => step.value !== undefined && (step.before === null || step.image !== null);

function resultsOf(run, batch, there) {
  const rest = batch.steps.filter((s) => !there.has(s.id));
  const wrote = byItsId(rest.length ? batch.provider.apply(rest, run.by) : []);
  return batch.steps.map((s) => there.get(s.id) ?? wrote.get(s.id));
}

// Every record is read back from where it stands, once all of them are written: what an import says it wrote is what is
// there.
function concluded(run) {
  goingOn(run);
  closed(run, "finished", () => ({ stood: Object.fromEntries(partsOf(run).map(({ provider, steps }) => [provider.category, provider.verify(steps, run.by).filter((v) => v.stands).length])) }));
}

// Said once. A turn that was lost right after leaves only the package to do away with.
function closed(run, kind, recordOf) {
  if (!run.fold.lines.has(kind)) said(run, kind, recordOf());
  run.t.unstage(run.id);
}

// What the import wrote, one owner at a time.
const partsOf = (run) => [...new Set(run.batches.map((b) => b.provider))].map((provider) => ({ provider, steps: run.batches.filter((b) => b.provider === provider).flatMap((b) => stepsWritten(run, b)) })).filter((p) => p.steps.length);

const stepsWritten = (run, batch) => ((wrote) => stepsOf(run, batch).filter((s) => wrote.has(s.id) && isTold(s)))(new Set(broughtBy(run.fold, batch.name).map((o) => o.id)));

// ---- and back --------------------------------------------------------------------------------------------------------

export const unknown = (id) => {
  throw refused("TRANSFER_UNKNOWN", `there is no transfer ${isTransferId(id) ? id : "called that"} here — \`${TRANSFER} history\` lists the ones there are`);
};

// Asked for by a name that is no transfer's, it is refused before there is so much as a room.
export function takenBackBy(t, providers, id, door) {
  if (!t.exists(id)) unknown(id);
  const run = t.transact(() => reopened(t, providers, id, door));
  return carried(run, "rollback of", () => undone(run));
}

function reopened(t, providers, id, door) {
  const fold = t.fold(id);
  heldBack(t, id, stageOf(fold));
  served(providers, [...fold.batches.keys()].map(categoryOf));
  const run = joined(t, providers, id, fold, { resumed: fold.lines.has("rollback-started") });
  return carried(run, "rollback of", () => turned(run, door));
}

// Of two transfers half done nothing could say which a record is, so the one that is not over comes first here too.
function heldBack(t, id, { nothing }) {
  if (nothing) throw refused("TRANSFER_NOT_UNDONE", `${id}: ${nothing}`);
  const open = unfinishedIn(t);
  if (open !== null && open.id !== id) throw unfinished(heldUpBy(t));
}

// From here it only goes back. How many transfers had been begun by now tells, whenever another is taken back, which of
// them came while this one was still in force (src/transfer/beneath.mjs).
function turned(run, door) {
  if (!run.fold.lines.has("rollback-started")) said(run, "rollback-started", { door, begun: run.t.begun() });
  return run;
}

function undone(run) {
  const batches = batchesLeft(run);
  for (const batch of batches.filter((b) => looksAgain(run) || !batchIn(run, b).results)) aboutOne(run, batch, settled);
  for (const batch of batches.reverse()) aboutOne(run, batch, reverted);
  return inTurn(run, () => over(run, batches));
}

// Every batch the import had planned, begun or not as far as its journal says; what it had found here; and where the plan is
// gone, those the journal began: one owner's after another's, in the order they were brought in. A rollback that is over has
// looked at them all: of one it says nothing about, nothing was ever written.
function batchesLeft(run) {
  const planned = batchesOf(run.providers, run.t.plan(run.id) ?? [], run.t.staged(run.id) ?? NO_PACKAGE, run.fold.first.batch);
  const names = new Set(planned.map((b) => b.name));
  const all = [...planned, ...[...run.fold.batches.keys()].filter((name) => !names.has(name)).map((name) => begunIn(run, name))];
  return all.filter((b) => !run.fold.lines.has("rolled-back") || run.fold.batches.has(b.name)).sort((a, b) => run.providers.indexOf(a.provider) - run.providers.indexOf(b.provider));
}

const NO_PACKAGE = Object.freeze({ categories: {} });

const begunIn = (run, name) => ({ name, provider: run.providers.find((p) => p.category === categoryOf(name)), steps: [...(batchIn(run, { name }).steps ?? [])].map(([id, step]) => ({ id, ...step })) });

const CANNOT_TELL = "nothing left of this import showed whether it wrote what stood there: its plan, its package or its journal is damaged or gone";
const NEVER_WRITTEN = "the import stopped before it wrote this one";
const NOT_ITS_OWN = "what stood there was not as this import writes it: it had been changed here since, or was never the import's";
const UNSAID = "the journal no longer says what stood there before, and nothing is put back that nobody knows";

// What a record was left as of which nothing is left: no revision is written so.
const NOTHING = "nothing";

// What a batch came to whose end the journal does not tell, by what is there now. In order, and the last always holds.
//
// Where nothing stands and something did, nobody can tell whether the import had come to it. What it would have
// replaced is nowhere but in its journal either way, and there is nothing there to write over: so it goes back with the
// rest.
const SETTLED = [
  { when: (s) => s.stands, as: (s) => ({ id: s.id, after: s.revision }) },
  { when: (s) => s.revision === s.before, as: (s) => ({ id: s.id, kept: NEVER_WRITTEN }) },
  { when: (s) => s.revision === null && s.image, as: (s) => ({ id: s.id, after: NOTHING }) },
  { when: (s) => s.revision === null, as: (s) => ({ id: s.id, kept: UNSAID }) },
  { when: (s) => s.stands === null, as: (s) => ({ id: s.id, kept: CANNOT_TELL }) },
  { when: () => true, as: (s) => ({ id: s.id, kept: NOT_ITS_OWN }) },
];

// A batch whose end the journal does tell is looked at too when it is taken back once more: until that is over a power cut
// brings back what had been put right, and afterwards one may stand there that was written in the instant a turn was lost.
function settled(run, batch) {
  const news = lookedAt(run, batch).map((s) => SETTLED.find((row) => row.when(s)).as(s)).filter(isNewOf(batchIn(run, batch)));
  if (news.length) said(run, "done", { batch: batch.name, results: news });
}

// Of a batch the journal never speaks of, a record that is as it was before is nothing to speak of now; and of one whose
// end it tells, only that a record does stand as the import writes it.
function isNewOf({ steps, results }) {
  const wrote = new Set((results ?? []).filter((r) => r.after).map((r) => r.id));
  return results ? (r) => r.after && r.after !== NOTHING && !wrote.has(r.id) : (r) => steps?.has(r.id) || r.kept !== NEVER_WRITTEN;
}

// What was written in the instant a turn was lost, into an import that another session has taken back since. That one is
// over, so of this too nothing may come back.
function leftBehind(run, batch) {
  settled(run, batch);
  takenOut(run, batch);
  batch.provider.madeSure();
}

function reverted(run, batch) {
  const was = batchIn(run, batch);
  if (was.results && (run.resumed || !was.reverted)) takenOut(run, batch);
}

// Each is left to another import that answers for it from now on, or put back as what stood there before this one -- or
// before another, where that is gone (src/transfer/beneath.mjs). Only what no line says yet is said.
function takenOut(run, batch) {
  const mine = toldAnew(batch, run.beneath(categoryOf(batch.name), broughtBy(run.fold, batch.name)));
  const back = putBackBy(batch.provider, mine.filter((o) => !o.untold && o.left === null), run.by);
  const news = mine.filter((o) => !o.reverted && (back.get(o.id)?.reverted || o.stayed === null));
  if (news.length) said(run, "reverted", { batch: batch.name, results: news.map((o) => becameOf(batch.provider, o, back.get(o.id))) });
}

// Where the line that said so is lost, the plan may still show that NOTHING stood there, and then the record just goes.
// What did stand there is nowhere else.
function toldAnew(batch, mine) {
  const added = new Set(batch.steps.filter((s) => s.before === null).map((s) => s.id));
  return mine.map((o) => (o.untold && added.has(o.id) ? { ...o, untold: false } : o));
}

const putBackBy = (provider, steps, by) => byItsId(steps.length ? provider.revert(steps, by) : []);

// What is said of one nothing was done about, by why that is. What somebody here had done to it is said as its owner says
// it when nothing lies over it: whichever import is taken back first, the words for it are the same in the end.
const LEFT = {
  shared: (id, { to }) => ({ id, kept: `it was left to ${to}, another import that had brought it too`, to }),
  later: (id, { to }) => ({ id, kept: `it was left to ${to}, a later import that had written it since`, to }),
  changed: (id) => ({ id, kept: CHANGED }),
  decided: (id, _left, provider) => ({ id, kept: provider.decided?.([id])[0].says }),
};

const becameOf = (provider, { id, left, past }, result = left ? LEFT[left.way](id, left, provider) : { id, kept: UNSAID }) => (result.reverted && past.length ? { ...result, past } : result);

// That it is over is on the disk itself once it is said, and nobody has a reason to take it back again. So what it says is
// there before it, whoever did it: a record that was taken out and came back with the power would be nobody's.
function over(run, batches) {
  for (const provider of new Set(batches.map((b) => b.provider))) provider.madeSure();
  closed(run, "rolled-back", () => ({}));
  return run;
}
