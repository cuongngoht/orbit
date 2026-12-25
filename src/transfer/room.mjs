// WHERE a transfer is remembered (0.7.0, ADR 0066): one room in the project's machine store, beside the owners' rooms and
// never in a repository.
//
//   <storeRoot>/transfers/
//     packages/<name>.orbit      what was exported here, unless a person named another place for it; one that is being
//                                written ends in `.new`, and in nobody's hands is swept away
//     <trf-id>/journal.jsonl     append-only, and the transfer's ONLY state (src/transfer/journal.mjs)
//     <trf-id>/plan.json         an import's decisions as they were made: every record's row, and no record's value. What
//                                an import that stopped is finished by, and nothing else is read off it but words to show
//     <trf-id>/package.orbit     the package an import is bringing, for as long as it is not over
//     .new-<trf-id>/             one being made
//     .lock                      one writer at a time
//
// A transfer comes to exist by ONE RENAME, with its first line already in its journal: a process that dies earlier leaves
// a folder nobody reads, which the next writer clears away, and never half a transfer. That name is on the disk itself
// before anything is written that only the journal could take back. The package an import is bringing is private to this
// machine's user and is gone once the import is over: what it said is then in the owners' rooms, or was taken back out.
//
// Nothing here is created by reading, every id is checked, and every path is kept in the room. What is written is written in
// a turn, by a session that is asked right before each thing whether the turn is still its own (src/store/lock.mjs): what it
// decided in one that has gone to another session, nobody else may ever have to live with.
import { dirname, join } from "node:path";
import { stateRow } from "../portable.mjs";
import { contained } from "../project/boundary.mjs";
import { moveRetried } from "../store/atomic.mjs";
import { checkedId } from "../store/id.mjs";
import { appendLine } from "../store/lines.mjs";
import { turnsIn } from "../store/lock.mjs";
import { foldOf, isLine, nthOf, stageOf } from "./journal.mjs";
import { openPackage } from "./package.mjs";
import { EXTENSION, FLUSHED, JOURNAL_SCHEMA, LINES, UNDONE } from "./vocab.mjs";

export const DIR = "transfers";

const TRANSFER_ID = { type: "string", pattern: "^trf-[0-9a-f]{12}$" };

export const isTransferId = (id) => new RegExp(TRANSFER_ID.pattern).test(String(id ?? ""));

export const BUSY = "another session is moving project intelligence in or out of this project — try again in a moment";

const PLAN_SCHEMA = 1;

const FILES = { journal: "journal.jsonl", plan: "plan.json", staged: `package${EXTENSION}` };

const MAKING = ".new-";

const parsed = (text) => {
  try { return JSON.parse(text); }
  catch { return null; }
};

export function createTransfers(root, io) {
  const room = join(root, DIR);
  const { through, transact, mine, ...turns } = turnsIn(room, io, BUSY);
  const c = { io: turns.io, disk: io, ...placesIn(room) };
  return { room, packages: c.packages, io: c.io, through, transact, mine, ...reading(c), ...writing(c) };
}

function placesIn(room) {
  const at = (...parts) => contained(room, join(room, ...parts));
  const known = (id) => checkedId(id, TRANSFER_ID);
  const of = (name) => (id) => at(known(id), FILES[name]);
  return { room, packages: at("packages"), folder: (id) => at(known(id)), making: (id) => at(`${MAKING}${known(id)}`), journal: of("journal"), plan: of("plan"), staged: of("staged") };
}

// ---- reading -----------------------------------------------------------------------------------------------------

const reading = (c) => ({
  list: () => idsIn(c).sort(),
  // One whose journal is gone is there all the same, and nobody can read it: `list` names it, so whoever asks about it is
  // told that, and not that there is none.
  exists: (id) => isTransferId(id) && c.io.exists(c.folder(id)),
  // How long a journal is. Only ever longer: whoever knows how long it was when it was read knows whether anybody wrote since.
  size: (id) => c.io.size(c.journal(id)) ?? 0,
  fold: (id) => foldIn(c, id),
  // What only going ON with an import takes: the rows it was planned with, and the package it was bringing. Null for one that
  // is gone or damaged, which is no error here: taking an import back needs neither.
  plan: (id) => planOf(c, id),
  staged: (id) => stagedIn(c, id),
  whole: (id) => wholeOf(c, id),
  // How many transfers of this project have been begun by now.
  begun: () => mostIn(c),
});

const idsIn = (c) => c.io.list(c.room).filter(isTransferId);

// A line torn by a process that died writing it is dropped, and counted: what it would have said is asked again. How long
// the journal was is what was read, and is never asked for afterwards: another session may have written in between, and that
// it did would then be counted and never read.
function foldIn(c, id) {
  const held = c.io.bytes(c.journal(id)) ?? Buffer.alloc(0);
  const lines = held.toString("utf8").split("\n").filter(Boolean).map(parsed);
  return readOf(lines.filter(isLine), { lost: lines.filter((l) => !isLine(l)).length, size: held.length });
}

const readOf = (lines, about) => Object.assign(foldOf(lines), about);

// All there is of one transfer, in the one order that no other session can make untrue: an import says that it is over
// before its package goes, so what is found without one, and is still not over when its journal is read AFTER that, has
// lost it. The other way round, a sound import that ended in between was one that had lost its package.
function wholeOf(c, id) {
  const [rows, doc, bytes] = [planOf(c, id), stagedIn(c, id), c.io.size(c.staged(id))];
  const fold = foldIn(c, id);
  return { id, rows, doc, bytes, fold, stage: stageOf(fold) };
}

const planOf = (c, id) => ((plan) => (plan?.schema === PLAN_SCHEMA && Array.isArray(plan.rows) && plan.rows.every(isRow) ? plan.rows : null))(parsed(c.io.read(c.plan(id))));

const isRow = (r) => typeof r?.category === "string" && typeof r.id === "string" && stateRow(r.state) !== null;

function stagedIn(c, id) {
  try { return openPackage(c.io, c.staged(id)); }
  catch { return null; }
}

// ---- writing -----------------------------------------------------------------------------------------------------

const writing = (c) => ({
  begin: (id, kind, record, { found = [], ...files } = {}) => begun(c, id, { kind, record, found, files }),
  append: (id, kind, record) => appended(c, c.journal(id), kind, record),
  madeSure: (id) => madeSure(c, id),
  unstage: (id) => unstaged(c, id),
  sweep: () => swept(c),
});

// One that cannot be begun leaves nothing: a package half staged is what a full disk has least room for. What it was making
// is its own to clear away, whoever's turn it is by now.
function begun(c, id, what) {
  try { return made(c, id, what); }
  catch (e) { throw (quietly(() => c.disk.remove(c.making(id))), e); }
}

function quietly(clears) {
  try { clears(); }
  catch { /* the next import sweeps it away, and why this one was not begun is what has to be said */ }
}

// files: { staged: the package's text, plan: the rows of the plan }, found: [{ batch, steps }] of what an import found here
// -> the fold of what it wrote, and not of what is there by the time it says so
function made(c, id, { kind, record, found, files }) {
  const [dir, journal] = [c.making(id), join(c.making(id), FILES.journal)];
  for (const [name, content] of Object.entries(files)) staged(c, join(dir, FILES[name]), TEXT[name](content));
  const lines = [appended(c, journal, kind, { schema: JOURNAL_SCHEMA, nth: nextIn(c), ...record }), ...foundThere(c, journal, found)];
  placed(c, id);
  return readOf(lines.map((l) => l.line), { lost: 0, size: lines.reduce((sum, l) => sum + l.bytes, 0) });
}

// Waited for once, however many lines they are: until the transfer has its name there is none to go by any of them.
function foundThere(c, journal, found) {
  const lines = found.map((batch) => appended(c, journal, "found", batch));
  if (lines.length) c.io.flush(journal);
  return lines;
}

// The how-manieth transfer of this project it is, counted while nobody else begins one. Which one another was is in its
// journal's first line, and that is all that is read for this: an import's journal is as long as what it brought, and its
// first line is as long as what was asked for.
const nextIn = (c) => 1 + mostIn(c);

const mostIn = (c) => idsIn(c).reduce((most, id) => Math.max(most, nthOf({ first: firstIn(c, id) })), 0);

const LONGEST = 1024 * 1024;

const firstIn = (c, id) => parsed((c.io.readFrom(c.journal(id), 0, LONGEST)?.buffer ?? "").toString("utf8").split("\n")[0]);

const TEXT = { staged: (text) => text, plan: (rows) => `${JSON.stringify({ schema: PLAN_SCHEMA, rows })}\n` };

// Whatever is gone on with rests on these, so they are on the disk itself before there is a transfer.
function staged(c, file, text) {
  c.io.writePrivate(file, text);
  c.io.flush(file);
}

// A name is on the disk once the folder it is in is, so each of the three is asked for: what the transfer holds, and then
// the transfer, and the room, which the first one made.
function placed(c, id) {
  c.io.flush(c.making(id));
  moveRetried(c.making(id), c.folder(id), c.io);
  named(c, id);
}

// One whose name cannot be made sure of gives it back -- while the turn is still this one's: once it is not, another
// session may have gone on with it.
function named(c, id) {
  try { sureOfNames(c); }
  catch (e) { throw (quietly(() => c.io.rename(c.folder(id), c.making(id))), e); }
}

function sureOfNames(c) {
  for (const folder of [c.room, dirname(c.room)]) c.io.flush(folder);
}

// For whoever goes on from what another session wrote. That one can have died before it was sure of its last line, or of
// the transfer's very name: they are there to be read, and with the power they would be gone -- while what was written on
// the strength of them stands, and is nobody's.
function madeSure(c, id) {
  c.io.flush(c.journal(id));
  sureOfNames(c);
}

// The package of an import that is over goes once the line that says so is there for good, whoever wrote that.
function unstaged(c, id) {
  c.io.flush(c.journal(id));
  c.io.removeFile(c.staged(id));
}

function appended(c, file, kind, record) {
  const line = { at: c.io.now(), kind, ...Object.fromEntries(LINES[kind].filter((k) => record[k] !== undefined).map((k) => [k, record[k]])) };
  const bytes = appendLine(c.io, file, line);
  if (FLUSHED.includes(kind)) c.io.flush(file);
  return { bytes, line: JSON.parse(JSON.stringify(line)) };
}

// What a process that died left and nobody needs: a transfer that was never made, an export that was never finished, and the
// package of an import that is over. One whose journal nobody can read is somebody's to look at, and is left as it is.
function swept(c) {
  for (const name of c.io.list(c.room).filter((n) => n.startsWith(MAKING))) c.io.remove(join(c.room, name));
  for (const name of c.io.list(c.packages).filter((n) => n.endsWith(UNDONE))) c.io.removeFile(join(c.packages, name));
  for (const id of idsIn(c).filter((x) => c.io.exists(c.staged(x)) && isOver(c, x))) unstaged(c, id);
}

const isOver = (c, id) => ((stage) => stage.on !== null && !stage.open)(stageOf(foldIn(c, id)));
