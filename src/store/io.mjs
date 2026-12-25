// Every filesystem call the lesson store makes, in one injectable object.
//
// The store has to be provably safe when two sessions write at once and when a
// process dies mid-write, and neither is testable against a real disk without
// timing games. So nothing under src/learn/ imports node:fs: it takes an `io` --
// the real one here, and a fake in test/fakes/io.mjs that can be told to fail
// exactly where it matters.
//
// `sleep` is synchronous on purpose. The rest of this engine is synchronous fs,
// and a promise here would turn every caller async for nothing. Atomics.wait on a
// SharedArrayBuffer is the only zero-dependency way to block for a fixed time;
// tests inject a clock tick instead, so the suite never actually waits.
import { appendFileSync, chmodSync, closeSync, copyFileSync, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { hostname } from "node:os";
import { contained } from "../project/boundary.mjs";

export function sleepSync(ms) {
  const shared = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(shared, 0, 0, ms);
}

export function realIo(deps = {}) {
  const note = deps.note ?? (() => {});
  const who = { host: deps.host ?? hostname(), pid: deps.pid ?? process.pid, sleep: deps.sleep ?? sleepSync, note, durable: deps.durable ?? false };
  return { ...clock(deps), ...readers(deps.strict ? SAID : TAKEN_FOR_NOTHING), ...writers(), ...who };
}

const clock = (deps) => ({ now: deps.now ?? (() => new Date().toISOString()), nowMs: deps.nowMs ?? Date.now });

// Reading never creates. A project nobody has analysed leaves nothing behind --
// the rule src/memory/index.mjs already follows.
const readers = ({ there, unseen }, whenThere = readIf(there)) => ({
  exists: (p) => there(p),
  read: (p) => whenThere(p, () => readFileSync(p, "utf8")),
  mtime: (p) => whenThere(p, () => statSync(p).mtimeMs),
  // How big a file is, without reading it: an append-only log checks its cap on
  // every event, and reading megabytes to count them would cost more than it keeps.
  size: (p) => whenThere(p, () => statSync(p).size),
  list: (p) => whenThere(p, () => readdirSync(p), []),
  // The bytes as they are, for a hash or a copy that must not pass through a
  // text decoding; and what an entry IS, without following a link.
  bytes: (p) => whenThere(p, () => readFileSync(p)),
  kind: (p) => entryKind(p, unseen),
  // Bytes from `offset` on, at most `maxBytes`, without reading what came before: a follower
  // (src/store/follow.mjs) reads only what is new. Bytes, not text: a multibyte character can
  // straddle the window, and only whole lines are ever decoded. `size` is the file's size at the
  // moment of the read, so a caller tells "nothing more" (next === size) from "the window was full".
  readFrom: (p, offset, maxBytes) => whenThere(p, () => rangeOf(p, offset, maxBytes)),
});

// What is not there is null, or an empty list -- and so is what went away between the look and the read: another session
// let go of its lock, forgot a lesson, took an import back; and nothing goes by a name longer than one may be. Anything
// else the system says is said.
const GONE = ["ENOENT", "ENOTDIR", "ENAMETOOLONG"];

const readIf = (there) => (path, look, none = null) => {
  try { return there(path) ? look() : none; }
  catch (e) { return goneOr(e, none); }
};

function goneOr(e, none) {
  if (!GONE.includes(e?.code)) throw e;
  return none;
}

// What a folder this user may not enter holds is no more to be seen than what is not there, and most who ask are well
// served by that one answer. A transfer is not: what it did not see it would leave behind without a word, on a computer
// somebody is about to give away (ADR 0066). It asks for `strict` looks, and the system's own refusal is what it gets.
const TAKEN_FOR_NOTHING = { there: existsSync, unseen: (e, none) => none };
const SAID = { there: seen, unseen: goneOr };

function seen(path) {
  try { return statSync(path, { throwIfNoEntry: false }) !== undefined; }
  catch (e) { return goneOr(e, false); }
}

function rangeOf(path, offset, maxBytes) {
  const fd = openSync(path, "r");
  try { return ranged(fd, fstatSync(fd).size, offset, maxBytes); }
  finally { closeSync(fd); }
}

function ranged(fd, size, offset, maxBytes) {
  const length = Math.max(0, Math.min(maxBytes, size - offset));
  const buffer = Buffer.alloc(length);
  const read = length > 0 ? readSync(fd, buffer, 0, length, offset) : 0;
  return { buffer: buffer.subarray(0, read), next: offset + read, size };
}

const KINDS = [["symlink", (s) => s.isSymbolicLink()], ["dir", (s) => s.isDirectory()], ["file", (s) => s.isFile()], ["other", () => true]];

function entryKind(path, unseen = TAKEN_FOR_NOTHING.unseen) {
  try { return ((s) => KINDS.find(([, is]) => is(s))[0])(lstatSync(path)); }
  catch (e) { return unseen(e, null); }
}

const writers = () => ({
  write: (p, text) => wrote(p, text),
  // A file only this machine's user may read, made NEW: refused when anything is already at the path, so a link
  // somebody planted there is never followed. For what must not sit readable on a disk even for one call.
  writePrivate: (p, text) => wrotePrivate(p, text),
  append: (p, text) => added(p, text),
  // What was written to a file is on the disk itself when this returns, and no longer only in a memory that a power cut
  // empties -- and of a folder, which names it holds: a file has its name for certain only once its folder was flushed.
  // Slow beside a write, so it is asked for only where something else is about to rest on it.
  flush: (p) => flushed(p),
  mkdir: (p) => mkdirSync(p),
  ensureDir: (p) => madeWhole(p),
  // A directory only this machine's user may enter: what a tool keeps its sign-in state in. Modes mean nothing on
  // Windows, where the store sits under the person's own profile and inherits its access list.
  ensurePrivateDir: (p) => madePrivate(p),
  copy: (a, b) => copyFileSync(a, contained(dirname(b), b)),
  rename: (a, b) => renameSync(a, b),
  remove: (p) => rmSync(p, { recursive: true, force: true }),
  removeFile: (p) => rmSync(p, { force: true }),
});

// A folder, and those above it that are missing. Asked for all of them at once, Node says why the system refused only where
// that is one of the few reasons it knows: on a disk that can only be read, it says the folder it was to make is not there.
// So where that fails, the first one missing is asked for by itself, and what the system says to it is what is said.
function madeWhole(dir, mode = {}) {
  try { return mkdirSync(dir, { ...mode, recursive: true }); }
  catch { madeAlone(firstMissing(dir), mode); }
  return mkdirSync(dir, { ...mode, recursive: true });
}

const firstMissing = (dir, above = dirname(dir)) => (above === dir || existsSync(above) ? dir : firstMissing(above));

// Another session may have made it in between.
function madeAlone(dir, mode) {
  try { mkdirSync(dir, mode); }
  catch (e) { if (e.code !== "EEXIST") throw e; }
}

function wrote(path, text) {
  madeWhole(dirname(path));
  writeFileSync(contained(dirname(path), path), text);
  return path;
}

function madePrivate(dir) {
  madeWhole(dir, { mode: 0o700 });
  chmodSync(dir, 0o700);
  return dir;
}

function wrotePrivate(path, text) {
  madeWhole(dirname(path), { mode: 0o700 });
  writeFileSync(contained(dirname(path), path), text, { mode: 0o600, flag: "wx" });
  return path;
}

// One file per machine, appended -- the ledger's trick, for the same reason: two
// testers never write the same line, and reading merges every machine's file.
function added(path, text) {
  madeWhole(dirname(path));
  appendFileSync(contained(dirname(path), path), text);
  return path;
}

// What a file system that has no such thing answers: it never promised more than the write did.
const NOT_HAD = ["EINVAL", "ENOSYS", "ENOTSUP", "EOPNOTSUPP", "EISDIR"];

// A file is opened for writing though nothing is written: Windows flushes only what may be written to. That a folder never
// may be, and what it holds by which name is kept in order there by the system itself.
const FLUSHED_AS = { dir: { flags: "r", passed: [...NOT_HAD, "EPERM", "EACCES"] }, file: { flags: "r+", passed: NOT_HAD } };

function flushed(path) {
  const { flags, passed } = FLUSHED_AS[entryKind(path)] ?? FLUSHED_AS.file;
  try { synced(path, flags); }
  catch (e) { if (!passed.includes(e.code)) throw e; }
}

function synced(path, flags) {
  const fd = openSync(path, flags);
  try { fsyncSync(fd); }
  finally { closeSync(fd); }
}
