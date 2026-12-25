// One ROOM of facts inside the machine store, and the port over it: one file per
// fact, a state file beside them, and an append-only log of what the store
// noticed.
//
// The architecture facts were the first subject to need this and the runtime
// facts (src/runtime/) the second, and they differ in exactly two things -- where
// the room is and what a usable state file looks like -- so those are the two
// parameters and everything else is here once. Engineering, intelligence and
// knowledge keep their own stores: they journal, and a journal is a different
// damage rule. Engineering's keeps its facts themselves through `factFiles`
// below, the half that is the same.
//
// One file per FACT, and a separate file for the state. That is not filing
// preference, it is src/learn/lessons.mjs's rule applied to another subject: lose
// the smallest thing it is safe to lose. A single model.json holding everything
// means one torn byte costs every fact the project knows, and a lock on every
// write because two scans would meet in one file. One file per fact means two
// writers never meet, an unreadable one costs exactly one fact, and the rest of
// the snapshot survives to say so.
//
// Two readings of one tree may meet on one fact, and the later is as good as the
// earlier. A writer whose word is worth LESS than what may be there -- what
// another machine read (0.7.0, ADR 0066) -- has to look first and write only over
// what it saw, so it does both in one turn (`transact`), and whoever writes a
// fact it might look at takes a turn as well (`saveAll`). A turn can be lost, and
// a writer that slept through its own writes nothing after it (src/store/lock.mjs
// `turnsIn`).
//
// `facts/` is what a person opens. `state/` is bookkeeping -- which commit the
// last scan saw, what each scope hashed to then -- and is never projected
// anywhere.
import { Refused } from "../errors.mjs";
import { inPieces } from "../grouped.mjs";
import { join } from "node:path";
import { blank, madeSure, unreadable, writeAtomic } from "./atomic.mjs";
import { turnsIn } from "./lock.mjs";

const BUSY = "another session is writing what is known about this project — try again in a moment";

// `paths` is { facts, state, model, findings }; `empty(now)` is a fresh state and
// `usable(raw)` says { model, why } of one read from disk.
export function createFactRoom({ paths, io, empty, usable }) {
  const { io: turning, transact, quiet } = turnsIn(paths.state, io, BUSY);
  const c = { paths, io: turning, transact, empty, usable };
  return { paths, host: io.host, transact, quiet, ...factFiles(c), saveAll: (facts) => savedAll(c, facts), ...stateApi(c), ...logApi(c) };
}

// A first scan of a large project finds thousands. Written in one turn they would hold everybody else up for seconds; in
// this many a turn they take no longer, and nobody waits for more than a tenth of one.
const IN_ONE_TURN = 200;

const savedAll = (c, facts) => inPieces(facts, IN_ONE_TURN).forEach((piece) => c.transact(() => piece.forEach((fact) => saveFact(c, fact))));

// `c` is { paths: { facts }, io }.
export const factFiles = (c) => ({
  all: () => allFacts(c),
  find: (id) => factNamed(c, id),
  // Whether anything is kept under this name, readable or not: what nobody may write over unread.
  has: (id) => isPlain(id) && !blank(c.io.read(factFile(c, id))),
  // Whether what is kept under it is something nobody can read: told from ONE look at it. Where nothing was there at one
  // look and something is at the next, another session has just written it.
  damaged: (id) => isPlain(id) && ((text) => !blank(text) && parsed(text)?.id !== id)(c.io.read(factFile(c, id))),
  save: (fact) => saveFact(c, fact),
  remove: (id) => removeFact(c, id),
  madeSure: () => madeSure(c.io, [c.paths.facts]),
});

const factFile = (c, id) => join(c.paths.facts, `${id}.json`);

const saveFact = (c, fact) => writeAtomic(factFile(c, fact.id), `${JSON.stringify(fact, null, 2)}\n`, c.io);

// One fact is one file, named by its id: read by itself, never by reading every other. An id is a plain name or it is
// nobody's -- it arrives from a command line, and a path in it would read a file outside the room.
const PLAIN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

const isPlain = (id) => PLAIN.test(String(id ?? ""));

function factNamed(c, id) {
  if (!isPlain(id)) return null;
  const fact = oneFact(c, `${id}.json`);
  return fact?.id === id ? fact : null;
}

// Reading never creates. A project nobody has scanned leaves nothing behind.
function allFacts(c) {
  const files = c.io.list(c.paths.facts).filter((n) => n.endsWith(".json"));
  return files.map((n) => oneFact(c, n)).filter(Boolean);
}

// A fact this tool cannot read is REPORTED and left exactly as it is, never
// rewritten and never deleted: somebody working out what happened needs the
// broken file more than the store needs the space. One that went away since it was
// listed is not broken, it was removed; and one with nothing in it has nothing to
// tell anybody (src/store/atomic.mjs).
function oneFact(c, name) {
  const file = join(c.paths.facts, name);
  const text = c.io.read(file);
  const fact = parsed(text);
  if (!fact && !blank(text)) unreadable(c.io, file, text, { kind: "fact", say: `${name} is not in the shape this tool writes — it is left exactly as it is, and nothing here reads it` });
  return fact;
}

function removeFact(c, id) {
  const file = factFile(c, id);
  if (!c.io.exists(file)) return false;
  c.io.removeFile(file);
  return true;
}

const stateApi = (c) => ({
  model: () => readModel(c),
  setModel: (m) => saveModel(c, m),
  emptyModel: (now) => c.empty(now),
});

// Answers WHY there is no model as well as WHETHER, because "nothing scanned
// this project yet" and "a file here was written by a version that is gone" send
// the reader somewhere completely different.
function readModel(c) {
  const text = c.io.read(c.paths.model);
  if (blank(text)) return { model: null, why: "nothing has scanned this project yet" };
  return judged(c, parsed(text));
}

function judged(c, raw) {
  const verdict = c.usable(raw);
  if (verdict.why) throw new Refused(`${c.paths.model}: ${verdict.why}; file unchanged`);
  return verdict;
}

// The first write has nothing to coordinate with -- there is no store yet, so
// there is no other writer inside it and no directory for a lock to live in.
// Every write after that takes the lock, because the model is read-modify-write:
// two scans that both read before either wrote would lose one scan's scopes. So
// it is never asked for inside a turn somebody has already taken.
function saveModel(c, model) {
  readModel(c);
  const text = `${JSON.stringify(model, null, 2)}\n`;
  if (!c.io.exists(c.paths.model)) return writeAtomic(c.paths.model, text, c.io);
  return c.transact(() => writeAtomic(c.paths.model, text, c.io));
}

const logApi = (c) => ({
  findings: () => readLines(c, c.paths.findings),
  addFinding: (f) => c.io.append(join(c.paths.findings, `${c.io.host}.jsonl`), `${JSON.stringify({ at: c.io.now(), host: c.io.host, ...f })}\n`),
});

// A machine-written line, torn: dropped, and the file survives. The opposite of
// the rule for a fact, and opposite on purpose -- what is safe to lose differs
// because the data differs.
function readLines(c, dir) {
  const files = c.io.list(dir).filter((n) => n.endsWith(".jsonl"));
  return files.flatMap((n) => String(c.io.read(join(dir, n)) ?? "").split("\n").filter(Boolean).map(parsed).filter(Boolean));
}

function parsed(text) {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}
