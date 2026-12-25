// The ENGINEERING rooms inside the machine store, and the port over them.
//
// Where the store is at all is src/project/repository.mjs, shared with the lessons
// and the architecture facts -- what rooms it has is each subsystem's own
// business, and this file is that business for this subsystem. Same split as
// src/architecture/store.mjs, for the same reason: `facts/` is what a person
// opens, `state/` is bookkeeping and is never projected anywhere. One file per
// fact so two writers never meet and an unreadable one costs exactly one fact.
import { Refused } from "../errors.mjs";
import { join } from "node:path";
import { inTurn } from "../memory/journal.mjs";
import { blank, madeSure, writeAtomic } from "../store/atomic.mjs";
import { factFiles } from "../store/fact-room.mjs";
import { appendLine, bytesIn } from "../store/lines.mjs";
import { turnsIn } from "../store/lock.mjs";
import { emptyModel, usableModel } from "./model.mjs";

export const DIR = "engineering";

export const engineeringPaths = (root) => ({
  root: join(root, DIR),
  facts: join(root, DIR, "facts"),
  state: join(root, DIR, "state"),
  model: join(root, DIR, "state", "model.json"),
  findings: join(root, DIR, "state", "findings"),
  observations: join(root, DIR, "observations"),
});

const BUSY = "another session is writing how this project builds code — try again in a moment";

// Reconciliation reads a fact and writes it back, so two sessions reconciling
// at once must take turns, and one that lost its own writes nothing after it
// (src/store/lock.mjs `turnsIn`). The lock lives in `state/`, beside the model it
// already guards.
export function createEngineering(root, io) {
  const paths = engineeringPaths(root);
  const { io: turning, transact, quiet } = turnsIn(paths.state, io, BUSY);
  const c = { paths, io: turning, transact };
  return { root, paths, host: io.host, transact, quiet, ...factApi(c), ...stateApi(c), ...logApi(c) };
}

function factApi(c) {
  const files = factFiles(c);
  // The one write that is NOT reconciliation: freshness re-measured, and only
  // `status` moves. Everything a person or an observer decided stays byte for
  // byte what it was -- src/engineering/freshen.mjs is its only caller.
  return { ...files, restamp: (fact, status) => files.save({ ...fact, status }), madeSure: () => madeSure(c.io, [c.paths.facts, journalOf(c)]) };
}

const stateApi = (c) => ({
  model: () => readModel(c),
  setModel: (m) => saveModel(c, m),
  setModelLocked: (m) => checkedWrite(c, m),
  emptyModel: (now) => emptyModel(now),
});

// Answers WHY there is no model as well as WHETHER, because "nothing analysed
// yet" and "a file here was written by a version that is gone" send the reader
// somewhere completely different.
function readModel(c) {
  const text = c.io.read(c.paths.model);
  if (blank(text)) return { model: null, why: "nothing has analysed this project's engineering yet" };
  return judged(c, parsed(text));
}

function judged(c, raw) {
  const verdict = usableModel(raw);
  if (verdict.why) throw new Refused(`${c.paths.model}: ${verdict.why}; file unchanged`);
  return verdict;
}

// The first write has nothing to coordinate with. Every write after that takes
// the lock, because the model is read-modify-write -- src/architecture/store.mjs's
// same reasoning.
function saveModel(c, m) {
  readModel(c);
  const text = `${JSON.stringify(m, null, 2)}\n`;
  if (!c.io.exists(c.paths.model)) return writeAtomic(c.paths.model, text, c.io);
  return c.transact(() => writeAtomic(c.paths.model, text, c.io));
}

// `observations/` is the JOURNAL: one line per candidate reconciliation ever
// made, appended before the fact is saved and never rewritten. A fact file is
// what it all MEANS now; the journal is why -- which sessions, in what order,
// with what evidence -- and `engineering replay` re-derives every fact from it
// to prove the two still agree. Sharded per host like the findings, so a
// shared store never has two machines appending to one file.
const logApi = (c) => ({
  observations: () => readLines(c, c.paths.observations, inTurn),
  journal: (line) => journaled(c, line),
  journalBytes: () => bytesIn(c.io, c.paths.observations),
  findings: () => readLines(c, c.paths.findings, (lines) => lines),
  addFinding: (f) => appendLine(c.io, join(c.paths.findings, `${c.io.host}.jsonl`), { at: c.io.now(), host: c.io.host, ...f }),
});

// A machine-written line, torn: dropped, and the file survives -- the opposite
// rule from a fact, and opposite on purpose: what is safe to lose differs
// because the data differs. `counted` is what of a whole file counts.
function readLines(c, dir, counted) {
  const files = c.io.list(dir).filter((n) => n.endsWith(".jsonl"));
  return files.flatMap((n) => counted(String(c.io.read(join(dir, n)) ?? "").split("\n").filter(Boolean).map(parsed).filter(Boolean)));
}

function parsed(text) {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

const journalOf = (c) => join(c.paths.observations, `${c.io.host}.jsonl`);

const journaled = (c, line) => appendLine(c.io, journalOf(c), line);

function checkedWrite(c, model) {
  readModel(c);
  return writeAtomic(c.paths.model, `${JSON.stringify(model, null, 2)}\n`, c.io);
}
