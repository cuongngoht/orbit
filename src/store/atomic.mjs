// Replace a file, or leave the old one intact. Never a half-written one.
//
// Write to a temporary name, then rename over the target: rename is atomic on
// POSIX, and Node maps it to MoveFileEx(REPLACE_EXISTING) on Windows, which is
// atomic too but throws EPERM or EBUSY while an antivirus or a search indexer has
// the file open. That is transient, so the rename is retried before giving up.
//
// The backup is a COPY, not a rename. Renaming the old file out of the way would
// leave a window with no file at the target at all, and a reader landing in that
// window sees a store that lost a lesson.
//
// There is no fsync, unless the io says `durable` or the file is one of the few a
// store is found by (`writeSurely`). A power cut losing the last lesson written is
// acceptable -- the evidence it was derived from is still in the store, and the next
// `analyse` derives it again. Paying for durability the data does not need would be
// cost with no matching risk. What such a cut can leave is the NAME of a file that is
// new, with nothing in it: `blank` says so of its text, and every room an import
// writes to reads such a record as not there.
//
// What an import takes the place of, nothing derives again (ADR 0066). There the new
// text is on the disk itself before it has the old one's name, so whenever the power
// goes one of the two is there whole. A record nothing stood under takes nobody's
// place, and waits for nothing -- unless the io is durable `ALWAYS`, as whoever takes
// an import back asks: of what it puts back there is no other.
import { dirname } from "node:path";
import { Blocked, Refused } from "../errors.mjs";

// About two seconds in all (0.0.2): three sessions seating one project at once on a busy Windows runner held one
// another's files open longer than the first 210 ms, and a seat that could have finished was BLOCKED.
export const RENAME_BACKOFF = [10, 40, 160, 640, 1280];
export const BAK = ".bak";

// No bytes at all, or as many zeros as it was to have: which of the two is the file system's.
export const blank = (text) => !/[^\0\s]/.test(text ?? "");

// A store tells its port of a file it cannot read as it comes by one. `stands` asks once more whether that is still what the
// file holds: whoever says it at the end of a command, and not at once, has to know (src/store/guard.mjs damageHeard).
export const unreadable = (io, file, text, { kind, say }) => io.note({ kind: `unreadable-${kind}`, say, stands: () => io.read(file) === text });

export const ALWAYS = "always";

export const writeAtomic = (file, text, io, keepBackup = true) => published(file, text, io, { keepBackup, surely: io.durable === ALWAYS || (io.durable && io.exists(file)) });

// What a whole store is found by: which project a checkout is, and what the store says it is. Whatever else is written
// rests on these two and none of it can say them again, and with nothing in one of them every command refuses the store.
// So what they hold is on the disk before they have their names, and their names are when this returns.
export function writeSurely(file, text, io) {
  published(file, text, io, { keepBackup: false, surely: true });
  io.flush(dirname(file));
  return file;
}

// Whatever was done to these is on the disk itself when this returns, whoever did it: what a file holds, and which names a
// folder does. So a record that was removed is gone for certain once its folder is made sure of.
export const madeSure = (io, paths) => paths.filter((p) => io.exists(p)).forEach((p) => io.flush(p));

// The name a text has before it has its file's. Nobody but this process ever writes, reads or removes it.
const temporaryOf = (file, io) => `${file}.tmp-${io.pid}`;

export const isTemporary = (path, io) => path.endsWith(temporaryOf("", io));

function published(file, text, io, { keepBackup, surely }) {
  const tmp = temporaryOf(file, io);
  try { return replaced(file, tmp, text, io, { keepBackup, surely }); }
  finally { discardTemporary(tmp, io); }
}

function replaced(file, tmp, text, io, { keepBackup, surely }) {
  written(tmp, text, io, surely);
  if (keepBackup) backup(file, io);
  return renamed(tmp, file, io);
}

function discardTemporary(tmp, io) {
  try { if (io.exists(tmp)) io.removeFile(tmp); }
  catch { /* Cleanup must not hide the original publication error. */ }
}

function written(tmp, text, io, surely) {
  try {
    io.write(tmp, text);
    if (surely) io.flush(tmp);
  } catch (e) {
    if (e instanceof Refused) throw e;
    throw new Blocked(`${tmp} could not be written — ${e.message}`);
  }
}

function backup(file, io) {
  if (!io.exists(file)) return;
  io.copy(file, `${file}${BAK}`);
}

function renamed(tmp, file, io) {
  for (const wait of RENAME_BACKOFF) {
    if (moved(tmp, file, io)) return file;
    io.sleep(wait);
  }
  return lost(tmp, file, io);
}

// What the store itself says -- the turn this was written in is another session's by now (src/store/lock.mjs) -- is no
// program holding a file open, and no waiting mends it.
function moved(tmp, file, io) {
  try {
    io.rename(tmp, file);
  } catch (e) {
    if (e instanceof Blocked) throw e;
    return false;
  }
  return true;
}

// A DIRECTORY moved into place, retried the same way. Nothing is removed when
// it fails: the source is still where it was, whole.
export function moveRetried(from, to, io) {
  for (const wait of RENAME_BACKOFF) {
    if (moved(from, to, io)) return to;
    io.sleep(wait);
  }
  throw new Blocked(`${to} could not be put in place — another program is holding it or ${from} open`);
}

function lost(tmp, file, io) {
  io.removeFile(tmp);
  throw new Blocked(`${file} could not be replaced — another program is holding it open`);
}
