import { dirname, sep } from "node:path";
// The filesystem the lesson store talks through, in memory -- and able to fail
// on demand.
//
// Concurrency and crash-safety cannot be tested against a real disk without
// timing games, so `mkdir` can be told to throw EEXIST for the first N calls (a
// second writer holding the lock), `rename` can be told to throw EBUSY (Windows,
// with an indexer holding the file), and `sleep` ticks a fake clock instead of
// waiting. Nothing in the suite sleeps.
const slashed = (path) => (String(path).includes("\\") ? String(path).replace(/\\/g, "/") : String(path));

export function fakeIo(opts = {}) {
  const files = new Map();
  const dirs = new Set();
  const notes = [];
  const state = { mkdirFails: opts.mkdirFails ?? 0, renameFails: opts.renameFails ?? 0, slept: 0, nowMs: opts.nowMs ?? 0, mtimes: new Map(), log: null, encoded: new Map() };
  return { files, dirs, notes, state, ...remembered(state, api(files, dirs, notes, state, opts), files) };
}

// What is done to a disk, in order, for whoever asks what a power cut would have left of it (test/fakes/power.mjs): nothing
// is written down before that.
const SAID = {
  write: (p, text) => ["write", p, text],
  writePrivate: (p, text) => ["write", p, text],
  append: (p, text) => ["append", p, text],
  flush: (p) => ["flush", p],
  mkdir: (p) => ["folder", p],
  ensureDir: (p) => ["folder", p],
  ensurePrivateDir: (p) => ["folder", p],
  copy: (_, b, files) => ["write", b, files.get(b)],
  rename: (a, b) => ["rename", a, b],
  remove: (p) => ["gone", p],
  removeFile: (p) => ["gone", p],
};

const remembered = (state, io, files) => ({ ...io, ...Object.fromEntries(Object.entries(SAID).map(([name, says]) => [name, (...args) => ((answer) => (state.log?.push(says(...args, files)), answer))(io[name](...args))])) });

const api = (files, dirs, notes, state, opts) => ({
  ...reading(files, dirs, state, opts),
  ...writing(files, dirs, state),
  note: (f) => notes.push(f),
  host: opts.host ?? "laptop-a",
  pid: opts.pid ?? 1234,
  sleep: (ms) => {
    state.slept += ms;
    state.nowMs += ms;
  },
  now: opts.now ?? (() => "2026-09-20T00:00:00.000Z"),
  nowMs: () => state.nowMs,
  backoff: opts.backoff,
  staleMs: opts.staleMs,
});

const reading = (files, dirs, state, opts) => ({
  // A directory is there once anything is in it, whether or not anybody made it by name: writing a file makes its own.
  // And it stays when the last thing in it has gone (`emptied`).
  exists: (p) => isThere(files, dirs, p),
  read: (p) => files.get(p) ?? null,
  // When it was last written on this clock -- or now, for one a test put there by hand and gave no time.
  mtime: (p) => (dirs.has(p) || files.has(p) ? (opts.mtimes?.[p] ?? state.mtimes.get(p) ?? state.nowMs) : null),
  size: (p) => (files.has(p) ? encoded(files, state, p).size : null),
  // Every entry of a directory, files and directories alike, as readdir answers. Either separator names the same
  // directory, as it does on a real Windows disk.
  list: (p) => ((room) => [...new Set([...files.keys(), ...dirs].map(slashed).filter((f) => f.startsWith(room)).map((f) => f.slice(room.length).split("/", 1)[0]))])(`${slashed(p)}/`),
  bytes: (p) => (files.has(p) ? Buffer.from(files.get(p)) : null),
  readFrom: (p, offset, max) => (files.has(p) ? sliced(encoded(files, state, p), offset, max) : null),
  kind: (p) => ((opts.symlinks ?? []).includes(p) ? "symlink" : files.has(p) ? "file" : dirs.has(p) ? "dir" : null),
});

const isThere = (files, dirs, p) => files.has(p) || dirs.has(p) || holds(files, p) || holds(dirs, p);

function holds(names, p) {
  for (const f of names.keys()) if (under(f, p)) return true;
  return false;
}

// What src/store/io.mjs readFrom answers: the bytes in the window, where the next read starts, and
// how big the file was when it was read.
const sliced = ({ room, size }, offset, max) => ((buffer) => ({ buffer, next: offset + buffer.length, size }))(Buffer.from(room.subarray(Math.min(offset, size), Math.min(offset + max, size))));

// ---- what a file is in bytes ----
//
// Kept beside its text and grown with it: on a disk a line added to a journal costs that line, however long the journal
// is. Encoded afresh for every line, a test of twelve thousand records spent a minute in here and a second in the engine.
const NOTHING = { text: "", room: Buffer.alloc(0), size: 0 };

function encoded(files, state, p) {
  const [text, kept] = [files.get(p) ?? "", state.encoded.get(p) ?? NOTHING];
  if (kept.text !== text) state.encoded.set(p, grown(NOTHING, text));
  return kept.text === text ? kept : state.encoded.get(p);
}

function grown(was, added) {
  const more = Buffer.from(added);
  const size = was.size + more.length;
  const room = size <= was.room.length ? was.room : Buffer.concat([was.room.subarray(0, was.size)], 2 * size);
  more.copy(room, was.size);
  return { text: `${was.text}${added}`, room, size };
}

function appended(files, state, write, p, text) {
  state.encoded.set(p, grown(encoded(files, state, p), text));
  return write(p, state.encoded.get(p).text);
}

function writing(files, dirs, state) {
  const write = (p, text) => {
    files.set(p, text);
    state.mtimes.set(p, state.nowMs);
    return p;
  };
  return { write, writePrivate: (p, text) => writtenPrivate(files, state, write, p, text), ...mutating(files, dirs, state, write) };
}

// What src/store/io.mjs writePrivate does on a disk: a NEW file only its owner reads -- one already there is an
// EEXIST, never overwritten -- remembered in `state.private` so a test can see which files were made that way.
function writtenPrivate(files, state, write, p, text) {
  if (files.has(p)) throw Object.assign(new Error("EEXIST"), { code: "EEXIST" });
  (state.private ??= new Set()).add(p);
  return write(p, text);
}

const mutating = (files, dirs, state, write) => ({
  append: (p, text) => appended(files, state, write, p, text),
  // Nothing a program can see: what it is good for is in what a power cut leaves.
  flush: (p) => there(files, dirs, p),
  mkdir: (p) => made(dirs, state, p),
  ensureDir: (p) => dirs.add(p),
  // What src/store/io.mjs ensurePrivateDir does: the directory exists, and a test can see it was made private.
  ensurePrivateDir: (p) => (state.privateDirs ??= new Set()).add(p) && dirs.add(p) && p,
  copy: (a, b) => write(b, files.get(a) ?? ""),
  rename: (a, b) => moved(files, dirs, state, a, b),
  remove: (p) => dropped(files, dirs, p),
  removeFile: (p) => void (files.delete(p) && emptied(dirs, p)),
});

const emptied = (dirs, p) => dirs.add(dirname(p));

function there(files, dirs, p) {
  if (!isThere(files, dirs, p)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
}

function made(dirs, state, p) {
  if (state.mkdirFails-- > 0) throw Object.assign(new Error("EEXIST"), { code: "EEXIST" });
  if (dirs.has(p)) throw Object.assign(new Error("EEXIST"), { code: "EEXIST" });
  state.mtimes.set(p, state.nowMs);
  dirs.add(p);
}

// A file, or a directory with everything under it -- a rename moves both. A
// directory cannot be renamed onto one that exists, and nothing can be renamed
// that is not there, as on a real disk.
// A child of p on this platform's disk: `/` everywhere, and `\\` on Windows,
// where the engine's join() builds every path the fake is asked about.
const under = (k, p) => k === p || k.startsWith(`${p}/`) || k.startsWith(`${p}${sep}`);

function moved(files, dirs, state, a, b) {
  if (state.renameFails-- > 0) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
  const [inside, names] = [files.has(a) ? [a] : [...files.keys()].filter((k) => under(k, a)), [...dirs].filter((k) => under(k, a))];
  if (!inside.length && !names.length) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  if (dirs.has(a) && dirs.has(b)) throw Object.assign(new Error("ENOTEMPTY"), { code: "ENOTEMPTY" });
  for (const d of names) movedDir(dirs, d, b + d.slice(a.length));
  for (const f of inside) movedKey(files, f, b + f.slice(a.length));
  emptied(dirs, a);
}

function movedKey(map, from, to) {
  map.set(to, map.get(from));
  map.delete(from);
}

function movedDir(dirs, from, to) {
  dirs.delete(from);
  dirs.add(to);
}

function dropped(files, dirs, p) {
  if (!isThere(files, dirs, p)) return;
  for (const names of [files, dirs]) for (const name of [...names.keys()]) if (under(name, p)) names.delete(name);
  emptied(dirs, p);
}
