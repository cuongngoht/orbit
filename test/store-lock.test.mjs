// One writer at a time, for every store writer (src/store/lock.mjs) -- and a lock directory the place refuses to make is
// a refused write, said at once as one, never another session holding it. Except that EPERM is two things: a sandbox or
// a read-only place refusing, and -- on Windows -- a mkdir racing another process that is REMOVING the lock directory, a
// release in flight that is gone in milliseconds. Read as a refusal, that race cost a writer its write (a trail line
// dropped; 0.5.0 review of B7). An EPERM is now waited on for PASSING attempts, as a held lock is, and refused only once
// it persists; EACCES and EROFS never pass. No real Windows is needed: the error goes in through the io port the lock
// already takes, and the port's clock ticks instead of sleeping.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Blocked } from "../src/errors.mjs";
import { realIo } from "../src/store/io.mjs";
import { BACKOFF, PASSING, STALE_MS, TurnLost, turnsIn, withLock } from "../src/store/lock.mjs";
import { fakeIo } from "./fakes/io.mjs";

// The lock directory's mkdir answers `code` for its first `times` attempts; every other mkdir is the port's own.
function refusing(io, code, times) {
  const seen = { tries: 0 };
  const mkdir = io.mkdir;
  io.mkdir = (p) => (p.endsWith(".lock") && seen.tries++ < times ? thrown(code) : mkdir(p));
  return seen;
}

const thrown = (code) => {
  throw Object.assign(new Error(code), { code });
};

const waitsOf = (attempts) => BACKOFF.slice(0, attempts).reduce((a, b) => a + b, 0);

test("an EPERM that passes -- a release racing the mkdir, on Windows -- is waited out like a held lock, and the write goes on", () => {
  const io = fakeIo();
  const seen = refusing(io, "EPERM", PASSING.EPERM);
  assert.equal(withLock("/store/room", () => "wrote", io), "wrote");
  assert.equal(seen.tries, PASSING.EPERM + 1, "asked again until the directory was made");
  assert.equal(io.state.slept, waitsOf(PASSING.EPERM), "it waited as for a held lock, its own backoff");
  assert.equal(io.dirs.has("/store/room/.lock"), false, "and let go of it");
});

test("an EPERM that persists is a refused write after a bounded few attempts -- never the whole backoff, never another session", () => {
  const io = fakeIo();
  const seen = refusing(io, "EPERM", Infinity);
  assert.throws(() => withLock("/store/room", () => assert.fail("nothing runs"), io), (e) => e instanceof Blocked && /cannot be written here \(EPERM\).*this is not another session/.test(e.message));
  assert.deepEqual([seen.tries, io.state.slept], [PASSING.EPERM + 1, waitsOf(PASSING.EPERM)], "tens of milliseconds, never the whole backoff");
  assert.ok(waitsOf(PASSING.EPERM) < waitsOf(BACKOFF.length) / 50);
});

test("a look at the lock that is refused while it goes -- the same release, met by an io whose looks are strict -- ends no write either", () => {
  for (const [code, times] of [["EEXIST", 6], ["EPERM", PASSING.EPERM]]) {
    const io = fakeIo();
    const seen = refusing(io, code, times);
    io.mtime = () => thrown("EPERM");
    assert.equal(withLock("/store/room", () => "wrote", io), "wrote", code);
    assert.deepEqual([seen.tries, io.state.slept], [times + 1, waitsOf(times)], `${code}: it waited as for a held lock`);
  }
  const io = fakeIo();
  refusing(io, "EPERM", Infinity);
  io.mtime = () => thrown("EPERM");
  assert.throws(() => withLock("/store/room", () => assert.fail("nothing runs"), io), (e) => e instanceof Blocked && /cannot be written here \(EPERM\)/.test(e.message), "and what the place itself refuses is said by the lock");
});

test("EACCES and EROFS never pass: a refused write at once, with nothing waited for", () => {
  for (const code of ["EACCES", "EROFS"]) {
    const io = fakeIo();
    const seen = refusing(io, code, Infinity);
    assert.throws(() => withLock("/store/room", () => assert.fail("nothing runs"), io), (e) => e instanceof Blocked && e.message.includes(`cannot be written here (${code})`));
    assert.deepEqual([seen.tries, io.state.slept], [1, 0], `${code}: nothing waited for a writer that does not exist`);
  }
});

test("a disk with no room left is a refused write at once, and is told from a permission and from another session", () => {
  for (const code of ["ENOSPC", "EDQUOT"]) {
    const io = fakeIo();
    const seen = refusing(io, code, Infinity);
    assert.throws(() => withLock("/store/room", () => assert.fail("nothing runs"), io), (e) => e instanceof Blocked && new RegExp(`cannot be written here \\(${code}\\): there is no room left on that disk.*this is not another session`).test(e.message));
    assert.deepEqual([seen.tries, io.state.slept], [1, 0], `${code}: nothing waited for a writer that does not exist`);
  }
});

test("a lock its owner could not be written in is given back at once: it would hold everybody up as a stranger's", () => {
  const io = fakeIo();
  const { write } = io;
  io.write = (p, text) => (p.endsWith("owner.json") ? thrown("ENOSPC") : write(p, text));
  assert.throws(() => withLock("/store/room", () => assert.fail("nothing runs"), io), (e) => e instanceof Blocked && /cannot be written here \(ENOSPC\)/.test(e.message));
  assert.equal(io.exists("/store/room/.lock"), false);
  io.write = write;
  assert.equal(withLock("/store/room", () => "wrote", io), "wrote");
  assert.equal(io.state.slept, 0, "and nobody waited for it");
});

test("a port whose backoff is shorter than the passing attempts still ends on the refusal, never on another session", () => {
  const io = fakeIo({ backoff: [1] });
  refusing(io, "EPERM", Infinity);
  assert.throws(() => withLock("/store/room", () => assert.fail("nothing runs"), io), (e) => e instanceof Blocked && /cannot be written here \(EPERM\)/.test(e.message));
});

// ---- a turn somebody can lose (0.7.0, ADR 0066) -------------------------------------------------------------------------
//
// A lock is taken for a dead process's by its age alone, so a session that was only held up finds out by asking: right
// before each thing it writes, once more where that fails, and at the end.

const ROOM = "/store/room";

const inRoom = (name) => `${ROOM}/${name}`;

const filled = (disk) => [["a", "old"], ["b", "another"]].forEach(([name, text]) => disk.write(inRoom(name), text));

// Two sessions over one disk, each with the room as it is to it.
function twoSessions() {
  const disk = fakeIo({ nowMs: 1_000_000 });
  filled(disk);
  const [here, other] = [1, 2].map((pid) => turnsIn(ROOM, { ...disk, pid }, "another session is writing in this room"));
  return { disk, here, other };
}

// The session whose turn it is stands still for longer than a lock lives, and the other one takes it.
function heldUp({ disk, other }, does = () => null) {
  disk.state.nowMs += STALE_MS + 1;
  return other.transact(does);
}

const CHANGES = {
  write: (io, to) => io.write(to, "new"),
  writePrivate: (io, to) => io.writePrivate(`${to}.private`, "new"),
  append: (io, to) => io.append(to, "more"),
  flush: (io, to) => io.flush(to),
  copy: (io, to) => io.copy(inRoom("b"), to),
  rename: (io, to) => io.rename(inRoom("b"), to),
  remove: (io, to) => io.remove(to),
  removeFile: (io, to) => io.removeFile(to),
};

const held = (disk) => [...disk.files].filter(([path]) => !path.includes(".lock"));

test("a session whose turn has gone to another changes nothing more, whatever it asks for, and is told that it was held up", () => {
  for (const [name, change] of Object.entries(CHANGES)) {
    const two = twoSessions();
    const { disk, here } = two;
    const met = {};
    const late = () => {
      heldUp(two, () => disk.write(inRoom("a"), "the other's"));
      met.stands = held(disk);
      change(here.io, inRoom("a"));
    };
    assert.throws(() => here.transact(late), (e) => e instanceof TurnLost && e instanceof Blocked && /held up for so long that another session took its turn, so nothing more was written/.test(e.message), name);
    assert.deepEqual(held(disk), met.stands, name);
  }
});

// Making a folder is no change anybody can lose something by, and everything else the port has only looks.
const LOOKS = ["exists", "read", "bytes", "readFrom", "size", "mtime", "list", "kind", "now", "nowMs", "sleep", "note"];
const MAKES_ROOM = ["mkdir", "ensureDir", "ensurePrivateDir"];

test("what is asked for is every call of the port that changes a disk", () => {
  const real = realIo();
  const { io } = turnsIn(ROOM, real, "busy");
  const calls = Object.keys(real).filter((name) => typeof real[name] === "function");
  assert.deepEqual(calls.filter((name) => !LOOKS.includes(name) && !MAKES_ROOM.includes(name)).sort(), Object.keys(CHANGES).sort());
  assert.deepEqual(calls.filter((name) => io[name] !== real[name]).sort(), Object.keys(CHANGES).sort());
});

test("while the turn is its own a session writes, and outside of one nobody is asked", () => {
  for (const [name, change] of Object.entries(CHANGES)) {
    const { disk, here } = twoSessions();
    here.transact(() => change(here.io, inRoom("a")));
    filled(disk);
    change(here.io, `${inRoom("a")}${name === "writePrivate" ? ".2" : ""}`);
    assert.equal(disk.exists(inRoom(".lock")), false, name);
  }
});

test("the names only this process ever uses are its own to write and to clear away, whoever's turn it is", () => {
  const two = twoSessions();
  const [mine, others] = [1, 2].map((pid) => `${inRoom("a")}.tmp-${pid}`);
  const cleared = { away: false };
  const late = () => {
    heldUp(two, () => two.disk.write(others, "half of theirs"));
    two.here.io.write(mine, "half");
    two.here.io.flush(mine);
    two.here.io.removeFile(mine);
    cleared.away = !two.disk.exists(mine);
    two.here.io.removeFile(others);
  };
  assert.throws(() => two.here.transact(late), TurnLost);
  assert.deepEqual([cleared.away, two.disk.read(others)], [true, "half of theirs"]);
});

test("a turn that was lost after the last thing written in it is told as well: what it did last may have been too late", () => {
  const two = twoSessions();
  assert.throws(() => two.here.transact(() => (heldUp(two), "all done")), TurnLost);
  assert.equal(two.other.transact(() => "goes on"), "goes on", "and nobody is held up by it");
});

test("where a call fails because the other session has cleared away what it was about, that is what is said; where the turn is still this one's, the failure is", () => {
  const two = twoSessions();
  const { disk } = two;
  const session = (flush) => turnsIn(ROOM, { ...disk, pid: 1, flush }, "busy");
  const gone = session(() => (heldUp(two), thrown("ENOENT")));
  assert.throws(() => gone.transact(() => gone.io.flush(inRoom("a"))), TurnLost);
  const full = session(() => thrown("ENOSPC"));
  assert.throws(() => full.transact(() => full.io.flush(inRoom("a"))), { code: "ENOSPC" });
});

test("whoever lost its turn does not let go of the lock of the one that has it", () => {
  const two = twoSessions();
  const { disk, here } = two;
  const third = turnsIn(ROOM, { ...disk, pid: 3, backoff: [] }, "another session is writing in this room");
  const goesOn = () => {
    disk.state.nowMs += STALE_MS + 1;
    two.other.transact(() => {
      assert.throws(() => here.io.write(inRoom("a"), "late"), TurnLost);
      assert.throws(() => third.transact(() => null), /another session is writing in this room/);
    });
  };
  assert.throws(() => here.transact(goesOn), TurnLost);
});

test("a turn taken inside of another one's rests on it: it is asked for once this one is held, before anything is done, and the lock is given back where it is not", () => {
  const { disk, here } = twoSessions();
  const seen = [];
  here.transact(() => seen.push("does"), () => seen.push(disk.exists(inRoom(".lock")) ? "asks, with the lock" : "asks"));
  assert.deepEqual(seen, ["asks, with the lock", "does"]);
  const lost = () => {
    throw new TurnLost("the turn this was decided in");
  };
  assert.throws(() => here.transact(() => assert.fail("nothing is done"), lost), /the turn this was decided in/);
  assert.equal(disk.exists(inRoom(".lock")), false);
});

test("`quiet` waits for whoever is writing in the room, ends the turn of whoever was held up, and makes no room where there is none", () => {
  const nowhere = turnsIn("/store/never", fakeIo(), "busy");
  assert.equal(nowhere.quiet(), null);
  assert.equal(nowhere.io.exists("/store/never"), false);
  const two = twoSessions();
  const late = () => {
    two.disk.state.nowMs += STALE_MS + 1;
    two.other.quiet();
    two.here.io.write(inRoom("a"), "late");
  };
  assert.throws(() => two.here.transact(late), TurnLost);
  assert.equal(two.disk.read(inRoom("a")), "old");
  const patient = turnsIn(ROOM, { ...two.disk, pid: 3, backoff: [] }, "another session is writing in this room");
  two.here.transact(() => assert.throws(() => patient.quiet(), /another session is writing in this room/));
});

test("what is written in a turn somewhere else than in its room is asked for in the same way", () => {
  const two = twoSessions();
  const elsewhere = fakeIo();
  const through = two.here.through(elsewhere);
  two.here.transact(() => through.write("/usb/a", "in time"));
  assert.throws(() => two.here.transact(() => (heldUp(two), through.write("/usb/a", "late"))), TurnLost);
  assert.equal(elsewhere.read("/usb/a"), "in time");
});
