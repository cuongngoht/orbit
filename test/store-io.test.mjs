// The disk every store reads through (src/store/io.mjs): what is not there is null, or an empty list -- and so is what
// another session takes away between the look and the read. A store whose records can be removed (a lesson forgotten, an
// import taken back) is read by sessions that listed them a moment before, and one that was put to sleep in between wakes
// to a disk without them.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { createArchitecture } from "../src/architecture/store.mjs";
import { createEngineering } from "../src/engineering/store.mjs";
import { createIntelligence } from "../src/intelligence/store.mjs";
import { createKnowledge } from "../src/knowledge/store.mjs";
import { createLessons } from "../src/learn/lessons.mjs";
import { ALWAYS, madeSure, writeAtomic, writeSurely } from "../src/store/atomic.mjs";
import { realIo } from "../src/store/io.mjs";
import { fakeIo } from "./fakes/io.mjs";
import { powerCut, rememberedFrom } from "./fakes/power.mjs";

// The other session: a file and a folder that come and go as fast as a disk lets them, until it has done so `times` times.
const OTHER = `
const { workerData: { file, folder, times, over } } = require("node:worker_threads");
const fs = require("node:fs");
for (let i = 0; i < times; i += 1) {
  fs.writeFileSync(file, "a record");
  fs.rmSync(file);
  fs.mkdirSync(folder);
  fs.rmdirSync(folder);
}
Atomics.store(new Int32Array(over), 0, 1);
`;

const LOOKS = {
  read: (io, { file }) => io.read(file),
  bytes: (io, { file }) => io.bytes(file)?.toString() ?? null,
  size: (io, { file }) => io.size(file),
  mtime: (io, { file }) => (io.mtime(file) === null ? null : "a time"),
  readFrom: (io, { file }) => (io.readFrom(file, 0, 100) === null ? null : "a window"),
  list: (io, { folder }) => io.list(folder).length,
};

const WINDOWS = process.platform === "win32" && "a file deleted while it is read is refused there, and is not gone";

test("what goes away between the look and the read is not there, whichever way it is read -- and nobody is thrown out for it", { skip: WINDOWS }, async (t) => {
  const room = mkdtempSync(join(tmpdir(), "orbit-io-"));
  t.after(() => rmSync(room, { recursive: true, force: true }));
  const [io, at, over] = [realIo(), { file: join(room, "k-1.json"), folder: join(room, "facts") }, new SharedArrayBuffer(4)];
  const other = new Worker(OTHER, { eval: true, workerData: { ...at, times: 6000, over } });
  const seen = Object.fromEntries(Object.keys(LOOKS).map((name) => [name, new Set()]));
  while (!Atomics.load(new Int32Array(over), 0)) for (const [name, look] of Object.entries(LOOKS)) seen[name].add(look(io, at));
  await other.terminate();
  assert.deepEqual([...seen.list], [0]);
  for (const name of ["bytes", "size", "mtime", "readFrom"]) assert.ok(seen[name].has(null), `${name} never saw it gone`);
});

// A folder nobody may enter, whoever runs this (`root` enters every other kind): its name leads back to itself.
function closedIn(room) {
  symlinkSync(join(room, "closed"), join(room, "closed"));
  return { file: join(room, "closed", "k-1.json"), folder: join(room, "closed", "facts") };
}

const EVERY_LOOK = { ...LOOKS, exists: (io, { file }) => io.exists(file), kind: (io, { file }) => io.kind(file) };

test("a look the system refuses is nothing to most, and is said to whoever asked for strict looks -- to whom what is not there is still not there", { skip: process.platform === "win32" && "no folder leads back to itself there" }, (t) => {
  const room = mkdtempSync(join(tmpdir(), "orbit-io-"));
  t.after(() => rmSync(room, { recursive: true, force: true }));
  writeFileSync(join(room, "a-file"), "a record");
  const [closed, nowhere, beneath, unnameable] = [closedIn(room), ...["nowhere", "a-file", "n".repeat(300)].map((name) => ({ file: join(room, name, "k-1.json"), folder: join(room, name, "facts") }))];
  for (const [name, look] of Object.entries(EVERY_LOOK)) {
    const nothing = look(realIo(), nowhere);
    assert.ok([null, false, 0].includes(nothing), name);
    assert.equal(look(realIo(), closed), nothing, name);
    assert.throws(() => look(realIo({ strict: true }), closed), { code: "ELOOP" }, name);
    for (const missing of [nowhere, beneath, unnameable]) assert.equal(look(realIo({ strict: true }), missing), nothing, name);
  }
});

test("a file that is there and cannot be read is no missing one: the system's own refusal is what a caller gets", () => {
  const room = mkdtempSync(join(tmpdir(), "orbit-io-"));
  try { assert.throws(() => realIo().read(room), { code: "EISDIR" }); }
  finally { rmSync(room, { recursive: true, force: true }); }
});

test("nothing is made by looking, and a name under a file is not there either", () => {
  const room = mkdtempSync(join(tmpdir(), "orbit-io-"));
  const io = realIo();
  writeFileSync(join(room, "a-file"), "text");
  for (const path of [join(room, "none"), join(room, "a-file", "under")]) assert.deepEqual([io.read(path), io.size(path), io.mtime(path), io.bytes(path), io.readFrom(path, 0, 9), io.list(path)], [null, null, null, null, null, []]);
  rmSync(room, { recursive: true, force: true });
});

test("a flush leaves a file, or a folder and what is in it, as it is, and says when there is none", () => {
  const room = mkdtempSync(join(tmpdir(), "orbit-io-"));
  const [io, file] = [realIo(), join(room, "journal.jsonl")];
  io.append(file, "one line\n");
  for (const path of [file, room]) io.flush(path);
  assert.deepEqual([io.read(file), io.list(room)], ["one line\n", ["journal.jsonl"]]);
  assert.throws(() => io.flush(join(room, "none")), { code: "ENOENT" });
  rmSync(room, { recursive: true, force: true });
});

test("where a file system knows nothing of flushing, what was written counts as written", { skip: process.platform === "win32" && "it has no such device to ask" }, () => {
  realIo().flush("/dev/null");
});

const refusedBy = (call, code) => Object.assign(new Error(`${code}: as the system says it, ${call}`), { code });

const whileRefused = (call, code, does) => whileIts(call, () => { throw refusedBy(call, code); }, does);

function whileIts(call, instead, does) {
  const own = fs[call];
  const put = (it) => (Object.assign(fs, { [call]: it }), syncBuiltinESMExports());
  put((...args) => instead(own, ...args));
  try { return does(); }
  finally { put(own); }
}

// Windows opens no folder for anybody, and a folder this user may write to and not list is no other: what is in it by which
// name nobody can be made sure of there. Of a file that may be: that it was not is always said.
test("a folder that nobody may flush is no reason to stop, and a file that could not be flushed is", (t) => {
  const room = mkdtempSync(join(tmpdir(), "orbit-io-"));
  t.after(() => rmSync(room, { recursive: true, force: true }));
  const [io, file] = [realIo(), join(room, "journal.jsonl")];
  io.append(file, "one line\n");
  for (const call of ["openSync", "fsyncSync"]) for (const code of ["EPERM", "EACCES"]) {
    whileRefused(call, code, () => io.flush(room));
    assert.throws(() => whileRefused(call, code, () => io.flush(file)), { code }, `${call}, ${code}`);
    assert.throws(() => whileRefused(call, "EIO", () => io.flush(room)), { code: "EIO" }, "what is no matter of being allowed is said of a folder too");
  }
});

// A disk that can only be read refuses every folder. Asked for one and those above it together, Node says of that no more
// than that it is not there, which is no reason at all: whoever is told goes looking for a file somebody has lost.
const readOnlyDisk = (_make, _dir, { recursive = false } = {}) => { throw refusedBy("mkdir", recursive ? "ENOENT" : "EROFS"); };

const MAKES_A_FOLDER = {
  ensureDir: (io, at) => io.ensureDir(at),
  ensurePrivateDir: (io, at) => io.ensurePrivateDir(at),
  write: (io, at) => io.write(join(at, "k-1.json"), "a record"),
  writePrivate: (io, at) => io.writePrivate(join(at, "k-1.json"), "a record"),
  append: (io, at) => io.append(join(at, "journal.jsonl"), "one line\n"),
};

test("where no folder can be made, the system's own reason is what a caller gets, whichever writer had to make one", (t) => {
  const room = mkdtempSync(join(tmpdir(), "orbit-io-"));
  t.after(() => rmSync(room, { recursive: true, force: true }));
  const [io, deep] = [realIo(), join(room, "projects", "p-1", "transfers")];
  for (const [name, write] of Object.entries(MAKES_A_FOLDER)) {
    assert.throws(() => whileIts("mkdirSync", readOnlyDisk, () => write(io, deep)), { code: "EROFS" }, name);
    for (const code of ["ENOSPC", "EACCES"]) assert.throws(() => whileRefused("mkdirSync", code, () => write(io, deep)), { code }, name);
  }
  assert.deepEqual(io.list(room), []);
  const noDrive = () => whileRefused("mkdirSync", "ENOENT", () => io.ensureDir(deep));
  assert.throws(() => whileIts("existsSync", () => false, noDrive), { code: "ENOENT" }, "and above a drive that is not there is nothing to ask for");
});

// Another session makes the first missing folder in the very moment it is asked for by itself.
test("a folder another session made meanwhile is made, and those below it with it", (t) => {
  const room = mkdtempSync(join(tmpdir(), "orbit-io-"));
  t.after(() => rmSync(room, { recursive: true, force: true }));
  const [io, deep, told] = [realIo(), join(room, "projects", "p-1", "transfers"), []];
  const late = (make, dir, options = {}) => {
    told.push([dir === deep ? "all of it" : dir, options.recursive === true]);
    if (told.length === 1) throw refusedBy("mkdir", "ENOENT");
    if (!options.recursive) make(dir);
    return make(dir, options);
  };
  whileIts("mkdirSync", late, () => io.ensureDir(deep));
  assert.deepEqual([io.kind(deep), told], ["dir", [["all of it", true], [join(room, "projects"), false], ["all of it", true]]]);
});

// Each store that keeps a file per record, and a name such a file has there.
const ROOMS = {
  architecture: [createArchitecture, "facts", "arch-module-00000000.json"],
  engineering: [createEngineering, "facts", "eng-convention-00000000.json"],
  intelligence: [createIntelligence, "facts", "intel-technology-00000000.json"],
  knowledge: [createKnowledge, "claims", "k-000000000000.json"],
  lessons: [createLessons, "lessons", "seed-the-ledger-first.md"],
};

for (const [room, [create, folder, name]] of Object.entries(ROOMS)) {
  test(`${room}: a record that went away since it was listed is not there, and only one that is there and cannot be read is said to be damaged`, () => {
    const [io, gone] = [fakeIo(), new Set()];
    const store = create("/store", { ...io, read: (path) => (gone.has(path) ? null : io.read(path)) });
    const file = join(store.paths[folder], name);
    io.write(file, "torn");
    assert.deepEqual([store.all(), io.notes.length], [[], 1]);
    assert.match(io.notes[0].say, new RegExp(`${name.replaceAll(".", "\\.")} is not .* it is left exactly as it is`));
    gone.add(file);
    assert.deepEqual([store.all(), io.notes.length], [[], 1]);
  });
}

// What a power cut can leave of a file that was new: its name, and none of its bytes or as many zeros.
const BROUGHT_ROOMS = ["architecture", "engineering", "knowledge", "lessons"];

for (const room of BROUGHT_ROOMS) {
  test(`${room}: a record's file with nothing in it is no record and no damaged one: nothing is said of it, and nothing under its name is in anybody's way`, () => {
    const [create, folder, name] = ROOMS[room];
    for (const text of ["", "\0\0\0\0", "\n"]) {
      const io = fakeIo();
      const store = create("/store", io);
      io.write(join(store.paths[folder], name), text);
      const id = name.slice(0, name.lastIndexOf("."));
      assert.deepEqual([store.all(), io.notes, (store.has ?? store.lessons?.has)(id)], [[], [], false], JSON.stringify(text));
    }
  });
}

// What a room keeps beside its records: what of the checkout was read, and when.
for (const room of ["architecture", "engineering", "knowledge"]) {
  test(`${room}: a state file with nothing in it is one nobody has written yet, and the next one is put there; one that says what this engine does not read is left as it is`, () => {
    const io = fakeIo();
    const store = ROOMS[room][0]("/store", io);
    const never = store.model();
    for (const text of ["", "\0\0\0\0"]) {
      io.write(store.paths.model, text);
      assert.deepEqual(store.model(), never, JSON.stringify(text));
      store.setModel(store.emptyModel("2026-12-24T00:00:00.000Z"));
      assert.equal(store.model().model.at, "2026-12-24T00:00:00.000Z");
    }
    io.write(store.paths.model, "{");
    assert.throws(() => store.setModel(store.emptyModel("later")), /not a JSON object/);
    assert.equal(io.read(store.paths.model), "{");
  });
}

// ---- what a store is found by ------------------------------------------------------------------------------------------

test("what a whole store is found by is there with all it holds, or not at all, whenever the power goes; a new record is not waited for, not even by whoever asks for what is lasting -- unless that is always", () => {
  const found = { surely: new Set(), record: new Set(), always: new Set() };
  for (let seed = 1; seed <= 90; seed += 1) {
    const disk = rememberedFrom(fakeIo());
    writeAtomic("/store/room/a-record.json", "a record", { ...disk, durable: true }, false);
    writeAtomic("/store/room/another.json", "another", { ...disk, durable: ALWAYS }, false);
    writeSurely("/store/store.json", "what it is", disk);
    const left = powerCut(disk, seed);
    found.surely.add(left.read("/store/store.json"));
    found.record.add(left.read("/store/room/a-record.json"));
    found.always.add(left.read("/store/room/another.json"));
  }
  assert.deepEqual(found, { surely: new Set([null, "what it is"]), record: new Set([null, "", "\0".repeat(8), "a record"]), always: new Set([null, "another"]) });
});

test("whoever makes sure of what was done has it, whenever the power goes: what a file holds, what was put in a folder and what was taken out of it; of what is not there it asks nothing", () => {
  for (let seed = 1; seed <= 90; seed += 1) {
    const disk = fakeIo();
    disk.write("/room/records/old.json", "a record that goes");
    disk.write("/room/journal/laptop.jsonl", "{}\n");
    rememberedFrom(disk);
    disk.removeFile("/room/records/old.json");
    disk.append("/room/journal/laptop.jsonl", "it went\n");
    writeAtomic("/room/records/new.json", "a record that comes", { ...disk, durable: ALWAYS }, false);
    madeSure(disk, ["/room/records", "/room/journal/laptop.jsonl", "/room/never-made"]);
    const left = powerCut(disk, seed);
    assert.deepEqual([left.list("/room/records"), left.read("/room/records/new.json"), left.read("/room/journal/laptop.jsonl")], [["new.json"], "a record that comes", "{}\nit went\n"], `seed ${seed}`);
  }
});

test("one that takes the place of another is whole whenever the power goes, the old one or the new", () => {
  for (let seed = 1; seed <= 90; seed += 1) {
    const disk = fakeIo();
    disk.write("/store/store.json", "what it was");
    writeSurely("/store/store.json", "what it is", rememberedFrom(disk));
    assert.equal(powerCut(disk, seed).read("/store/store.json"), "what it is", `seed ${seed}: its name was asked for too`);
  }
});
