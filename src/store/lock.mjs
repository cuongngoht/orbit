// One writer at a time, for the files that are merged rather than replaced.
//
// Most of the store needs no lock at all: a lesson is one file, so two sessions
// writing two different lessons never meet. The index, the rollups and the state
// files are shared, and those go through here.
//
// mkdir is the lock because it is one atomic syscall on every filesystem this
// engine runs on -- NTFS included -- and needs no cleanup protocol to be correct.
// The owner is written INSIDE the directory afterwards, so acquiring stays one
// syscall and a torn owner file can only cost a worse error message.
//
// A lock left behind by a process that died is broken by mtime, and the break is
// RECORDED with whose it was. A lock that silently disappears teaches nobody
// anything the next time it happens.
//
// Its age is all that says so, and a process that is only held up -- stopped, on a
// closed laptop, waiting for a disk -- looks dead by it too. It goes on where it
// was when it wakes, over whatever has been written since, unless it asks. So a
// room whose writers look before they write takes its turns through `turnsIn`,
// which asks for them: is this turn still mine, right before each thing written.
//
// What this cannot do: a store on a synced folder (OneDrive, Dropbox, iCloud) is
// eventually consistent, so two machines can both see no lock and both take it.
// Saying so is the honest answer; store.mjs points ORBIT_LEARN_DIR at a local disk
// by default, and a conflict copy is reported as a finding when one shows up.
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { Blocked } from "../errors.mjs";
import { isTemporary } from "./atomic.mjs";

export const LOCK = ".lock";
export const OWNER = "owner.json";
export const BACKOFF = [10, 20, 40, 80, 160, 320, 640, 1280, 2560, 5000];
export const STALE_MS = 60000;

// `busy` is what a writer that could not get in is told, in words about ITS
// work; unset, it speaks of lessons, the first thing this lock guarded.
export function withLock(dir, fn, io, busy) {
  const lock = join(dir, LOCK);
  const token = acquire(lock, io, busy);
  try {
    return fn();
  } finally {
    release(lock, io, token);
  }
}

// The same lock around work that AWAITS -- a runtime being downloaded and
// unpacked -- which a plain withLock would release the moment the promise was
// made. `busy` is what the loser is told, in words about ITS work rather than
// about lessons. Such work can outlive STALE_MS, so its caller passes an io
// whose `staleMs` says how long it may take.
export async function withLockAsync(dir, fn, io, busy) {
  const lock = join(dir, LOCK);
  const token = acquire(lock, io, busy);
  try {
    return await fn();
  } finally {
    release(lock, io, token);
  }
}

// ---- a turn somebody can lose (0.7.0, ADR 0066) -------------------------------------------------------------------------
//
//   turnsIn(dir, io, busy) -> { io, through(disk), transact(fn, still), mine(), quiet() }
//
// `io` is what a room writes through: while one of its turns is being taken, everything it changes that anybody else could
// come upon is asked for first, and a turn that has gone to another session ends there, in TurnLost, with nothing more
// written. What stays possible is a process held up in the very instant between that look and the one call it was for. So
// it is asked once more when the turn ends, and where such a call fails, because the other session has cleared away what it
// was to be done to: whoever lost a turn is told, even at its last word. `through` makes the same of another io, for what is
// written in such a turn somewhere else than in its room.
//
// `still` is asked once the turn is taken: it is the `mine` of another turn, which this one is taken inside of and rests
// on. From there on nobody else can write in this room, whatever becomes of the other.
//
// `quiet` is for whoever is about to go by what stands in a room: when it returns, every turn that was being taken there
// is over, or will write nothing more. Where there is no room there is nobody to wait for, and none is made.
export class TurnLost extends Blocked {}

const LOST = "this was held up for so long that another session took its turn, so nothing more was written — try again";

export function turnsIn(dir, io, busy) {
  const turn = { lock: join(dir, LOCK), token: null };
  const mine = () => stillHeld(turn, io);
  const transact = (fn, still) => taken(turn, { dir, io, busy }, () => (still?.(), ((answer) => (mine(), answer))(fn())));
  const through = (disk) => ({ ...disk, ...asking(disk, mine) });
  return { io: through(io), through, mine, transact, quiet: () => (io.exists(dir) ? transact(() => null) : null) };
}

function taken(turn, { dir, io, busy }, fn) {
  io.ensureDir(dir);
  turn.token = acquire(turn.lock, io, busy);
  try { return fn(); }
  finally { ended(turn, io); }
}

function ended(turn, io) {
  release(turn.lock, io, turn.token);
  turn.token = null;
}

function stillHeld({ lock, token }, io) {
  if (token !== null && ownerOf(lock, io)?.token !== token) throw new TurnLost(LOST);
}

// What changes something others see, or makes sure of it, and which of its arguments says where. A name only this process
// ever uses is nobody else's to come upon.
const ASKED_FOR = { write: 0, writePrivate: 0, append: 0, flush: 0, copy: 1, rename: 1, remove: 0, removeFile: 0 };

const asking = (io, mine) => Object.fromEntries(Object.entries(ASKED_FOR).filter(([name]) => io[name]).map(([name, at]) => [name, (...args) => (isTemporary(args[at], io) ? io[name](...args) : whileMine(mine, () => io[name](...args)))]));

function whileMine(mine, does) {
  mine();
  try { return does(); }
  catch (e) { throw (mine(), e); }
}

// ---- the lock itself ------------------------------------------------------------------------------------------------------

function acquire(lock, io, busy) {
  for (const [attempt, wait] of (io.backoff ?? BACKOFF).entries()) {
    const token = took(lock, io, attempt);
    if (token) return token;
    breakIfStale(lock, io);
    io.sleep(wait);
  }
  return lastAttempt(lock, io, busy);
}

// A lock directory that could not be made because the place REFUSES writes -- a sandbox, the
// file's permissions, a read-only disk, a full one -- is not another session holding it: waiting
// would only end in a sentence that sends somebody looking for a writer that does not exist.
const REFUSED = "a sandbox or the file's permissions refuse it";
const FULL = "there is no room left on that disk";
const DENIED = { EPERM: REFUSED, EACCES: REFUSED, EROFS: REFUSED, ENOSPC: FULL, EDQUOT: FULL };

const isDenied = (e) => Object.hasOwn(DENIED, String(e?.code));

// EPERM is also what Windows answers to a mkdir that races another process REMOVING a directory of
// the same name -- a release in flight, gone in milliseconds -- and every store writer takes this
// lock, so reading it as a refusal cost a write (a trail line dropped; 0.5.0 review of B7). An
// EPERM is therefore a refusal only once it PERSISTS: the first PASSING[code] attempts wait as for
// a held lock, the next refuses -- tens of milliseconds, never the whole backoff. The others never
// pass, and are refused at once.
export const PASSING = { EPERM: 3 };

function refusedWrite(e, lock, attempt) {
  if (isDenied(e) && attempt >= (PASSING[e.code] ?? 0)) throw denied(e, lock);
  return false;
}

const denied = (e, lock) => new Blocked(`${dirname(lock)} cannot be written here (${e.code}): ${DENIED[e.code]}, so nothing was written — this is not another session`);

function took(lock, io, attempt) {
  try {
    io.mkdir(lock);
  } catch (e) {
    return refusedWrite(e, lock, attempt);
  }
  return owned(lock, io);
}

// A lock its owner could not be written in is given back at once. Left there it is an unknown
// process's, and holds everybody up, this writer's own next try included, until it counts as stale.
function owned(lock, io) {
  const token = randomUUID();
  try { io.write(join(lock, OWNER), JSON.stringify({ host: io.host, pid: io.pid, at: io.now(), token })); }
  catch (e) { throw (letGo(lock, io), isDenied(e) ? denied(e, lock) : e); }
  return token;
}

function breakIfStale(lock, io) {
  const age = ageOf(lock, io);
  if (age <= (io.staleMs ?? STALE_MS)) return;
  broken(lock, io, age, ownerOf(lock, io));
}

// How long it has been held. A look that is refused -- the same release in flight, met by an io whose looks are strict --
// tells nobody that: the lock is waited for as any other is, and what the place itself refuses, the next mkdir says.
function ageOf(lock, io) {
  try { return io.nowMs() - (io.mtime(lock) || io.nowMs()); }
  catch { return 0; }
}

// Two waiters can judge the SAME stale lock, and the slower one must not remove
// the lock a third process took in between. So the lock is first moved aside --
// one atomic rename -- and removed only if what was moved is still the owner
// that was judged stale; anything else is put back.
function broken(lock, io, age, owner) {
  const aside = setAside(lock, io);
  if (!aside) return;
  if (aside !== lock && ownerOf(aside, io)?.token !== owner?.token) return restored(lock, aside, io);
  io.remove(aside);
  io.note({ kind: "lock-broken", say: `a lock held by ${describe(owner)} for ${Math.round(age / 1000)}s was broken — that process is gone` });
}

// An io with no rename can only remove in place, as it always has.
const setAside = (lock, io) => (io.rename ? renamedAside(lock, io) : lock);

function renamedAside(lock, io) {
  const aside = `${lock}.broken-${randomUUID()}`;
  try {
    io.rename(lock, aside);
    return aside;
  } catch {
    return null;
  }
}

// A lock taken again while this one was aside cannot be put back; its holder
// still believes it holds it, and saying so is all that is left to do.
function restored(lock, aside, io) {
  try {
    io.rename(aside, lock);
  } catch {
    io.note({ kind: "lock-lost", say: `${lock} was taken while a live lock was set aside at ${aside}` });
  }
}

function ownerOf(lock, io) {
  try {
    return JSON.parse(io.read(join(lock, OWNER)) ?? "null");
  } catch {
    return null;
  }
}

const describe = (owner) => (owner ? `${owner.host}/${owner.pid}` : "an unknown process");

const heldBy = (lock, io) => `another session is writing this project's lessons (${describe(ownerOf(lock, io))}) — try again in a moment`;

const release = (lock, io, token) => (ownerOf(lock, io)?.token === token ? letGo(lock, io) : undefined);

// Guarded, so a failure to let go can never mask the error that got us here.
function letGo(lock, io) {
  try {
    io.remove(lock);
  } catch {
    io.note({ kind: "lock-stuck", say: `${lock} could not be removed; the next writer will break it` });
  }
}

// The last attempt, past every wait: an EPERM still there has persisted, and is the refusal it says.
function lastAttempt(lock, io, busy) {
  const token = took(lock, io, Infinity);
  if (!token) throw new Blocked(busy ?? heldBy(lock, io));
  return token;
}
