// The words and the limits of a transfer, as tables. Nothing below this file tests a name: a strategy, a match and a
// limit are each asked for a column.
export const FORMAT = "orbit-transfer";
export const FORMAT_VERSION = 1;
export const EXTENSION = ".orbit";

// What the name of a file ends in that is being written, and is no package yet.
export const UNDONE = ".new";

// Explicit, and checked before anything is read, parsed or walked. Generous for a real project -- ten thousand facts
// and fifty thousand claims fit with room to spare -- and finite, because the file is somebody else's.
export const LIMITS = Object.freeze({ packageBytes: 128 * 1024 * 1024, entryBytes: 256 * 1024, entries: 200000, categories: 64, depth: 16, pathLength: 1024, batch: 200 });

// Whether the project a package came from is this one. `allows` is what may be imported: everything; everything once a
// PERSON says the two are one project; or only what belongs to no project, and only when it was asked for by name. `word`
// is what a reader is told.
export const MATCHES = Object.freeze([
  { name: "SAME", word: "MATCH", allows: "all", doc: "the same project: the same remote, or the same declared id" },
  { name: "RELATED", word: "RELATED", allows: "mapped", doc: "the same history under another identity — a fork, or a repository whose address changed on one side only" },
  { name: "UNKNOWN", word: "UNKNOWN", allows: "mapped", doc: "one side has nothing another machine could recognise it by — no remote and no declared id, or a shallow clone" },
  { name: "DIFFERENT", word: "DIFFERENT", allows: "reuse", doc: "another project" },
]);

const index = (rows) => Object.fromEntries(rows.map((r) => [r.name, r]));

const BY_MATCH = index(MATCHES);

export const matchRow = (name) => BY_MATCH[name] ?? null;

// What a strategy may do about a record in each state: the actions its owner is asked for, in order, and the first it
// takes is the plan's. A state with none is left alone and said so. `person` marks the one that puts the package's word
// over what is here.
const FITS = { NEW: ["add"], STALE: ["add"], MISSING_DEPENDENCY: ["add"] };

export const STRATEGIES = Object.freeze([
  { name: "preserve-local", person: false, does: { ...FITS, INCOMING_NEWER: ["refresh"] }, doc: "adds what is not here, refreshes only what is itself an unconfirmed import, and keeps every local record as it is" },
  { name: "skip", person: false, does: { NEW: ["add"] }, doc: "adds only what nothing here says and whose files are unchanged; leaves everything else out" },
  { name: "merge", person: false, does: { ...FITS, INCOMING_NEWER: ["refresh", "unite"], CONFLICT: ["unite"] }, doc: "as preserve-local, and keeps the package's word BESIDE a local one that disagrees, where the owner can hold both" },
  { name: "review", person: false, does: {}, doc: "says what each record is and writes nothing" },
  { name: "replace", person: true, does: { ...FITS, INCOMING_NEWER: ["refresh", "replace"], CONFLICT: ["replace"] }, doc: "puts the package's record in place of a local one that disagrees — a person's decision, at a terminal" },
]);

export const STRATEGY_NAMES = STRATEGIES.map((s) => s.name);

export const DEFAULT_STRATEGY = "preserve-local";

const BY_STRATEGY = index(STRATEGIES);

export const strategyRow = (name) => BY_STRATEGY[name] ?? null;

// Whether a strategy is asked for to be read: nothing is written under it, whatever stands beside it on the line.
export const onlyLooks = (name) => Object.keys(strategyRow(name).does).length === 0;

// What an owner may be asked to do with a record. `says` is the preview's word for it.
export const ACTIONS = Object.freeze({
  add: { says: "will be added" },
  refresh: { says: "will refresh an earlier import" },
  unite: { says: "will be kept beside the local one" },
  replace: { says: "will replace the local one" },
});

// The columns of a comparison, each a word about the package's record. Every state one can be in (src/portable.mjs STATES)
// is in exactly one of them, so a row of it adds up to what the package brought.
export const COLUMNS = Object.freeze([
  { name: "new", states: ["NEW"] },
  { name: "same", states: ["IDENTICAL"] },
  { name: "older", states: ["LOCAL_NEWER"] },
  { name: "newer", states: ["INCOMING_NEWER"] },
  { name: "conflict", states: ["CONFLICT"] },
  { name: "stale", states: ["STALE"] },
  { name: "waits", states: ["MISSING_DEPENDENCY"] },
  { name: "blocked", states: ["MISSING_EVIDENCE", "INCOMPATIBLE", "POLICY_BLOCKED", "INVALID"] },
]);

// ---- what a transfer remembers of itself ---------------------------------------------------------------------------
//
// Each line a transfer's journal keeps, with the fields it holds: a field no row names never reaches the disk. The first
// line says which shape of journal this is, and is what makes the transfer exist.
export const JOURNAL_SCHEMA = 1;

export const LINES = Object.freeze({
  exported: ["schema", "nth", "package", "digest", "path", "bytes", "counts", "selection"],
  opened: ["schema", "nth", "package", "digest", "plan", "strategy", "asked", "match", "door", "now", "batch", "source", "counts"],
  found: ["batch", "steps"],
  intent: ["batch", "steps"],
  done: ["batch", "results"],
  finished: ["stood"],
  "rollback-started": ["door", "begun"],
  reverted: ["batch", "results"],
  "rolled-back": [],
});

// The lines something else is done on the strength of, and could not be told of without: that a package is about to leave,
// what is about to be written, that the package it came from is not needed any more, and that nobody has to look again at
// what was taken back. Each is on the disk itself before that is done -- and so is whatever was taken back, before the last
// of them says so (src/transfer/apply.mjs `over`). No other line is, nor a record that is new here: waiting for each of
// sixty thousand took half a minute where it was measured, and what a power cut takes of them is looked for. A record that
// takes the place of another is waited for (src/store/atomic.mjs).
export const FLUSHED = Object.freeze(["exported", "opened", "intent", "finished", "rolled-back"]);

// Where a transfer stands, read off the lines it has: the first row whose line is there.
//
//   open      it is not over, and nothing else is brought in or taken back until it is -- finished, or taken back
//   forward   a session that is bringing records in may still go on
//   nothing   why there is nothing to take back, where there is not
export const STAGES = Object.freeze([
  { name: "EXPORTED", on: "exported", open: false, forward: false, nothing: "an export changed nothing here, so there is nothing to take back — delete its file if nobody needs it", says: "written to a file" },
  { name: "ROLLED_BACK", on: "rolled-back", open: false, forward: false, nothing: null, says: "taken back" },
  { name: "ROLLING_BACK", on: "rollback-started", open: true, forward: false, nothing: null, says: "being taken back, and not finished" },
  { name: "IMPORTED", on: "finished", open: false, forward: true, nothing: null, says: "imported" },
  { name: "IMPORTING", on: "opened", open: true, forward: true, nothing: null, says: "an import that is not finished" },
]);

// What is said beside one that is open, whose session nobody here can see: one that was cut short, and one that another
// session is at this very moment, have written the same lines.
export const HOLDS_UP = "and nothing else is brought in or taken back until it is over. It was cut short, unless another session is at it now";

// How a line names a command of this feature; whoever prints it reads the plugin's own path there (src/engined.mjs).
export const TRANSFER = "node <engine>/cli/transfer.mjs";

// A journal whose first line this engine does not read: another shape of one, or a damaged file. Said, and never touched.
export const UNREADABLE = Object.freeze({ name: "UNREADABLE", on: null, open: false, forward: false, nothing: "its journal is not one this engine reads, so nothing of it can be taken back, and its files are left as they are", says: "its journal is not one this engine reads" });

// What a package is NOT, said wherever one is described: a digest tells whether a file is whole, and nothing here tells who
// made it or keeps anybody who holds it from reading it.
export const PLAINLY = Object.freeze({ encryption: "NONE", publisher: "UNSIGNED" });

// Why a record stays behind on an export: this engine's own rules, over every category. An owner has reasons of its own.
export const EXCLUSIONS = Object.freeze({
  "not-valid": "does not hold to its owner's own rules",
  repeated: "is about the same thing as another record here",
  "secret-shaped": "holds a value shaped like a credential",
  unprintable: "holds characters a terminal obeys, or that a reader would not see",
  "speaks-as-orbit": "holds a text that could pass for Orbit's own words: it runs over several lines, or names the plugin's folder by Orbit's placeholder",
  "names-this-machine": "names a machine it was learned on, a folder there or its user",
  "unsafe-path": "cites a path that is not relative to the repository",
  "too-large": "is larger than one record of a package may be",
  "left-out": "was left out by name",
});

// What no package ever holds, whatever is asked for: said on every preview, because "nothing was left out" and "this is
// never put in" are different answers. Each is a room or a field no owner's transfer reads.
export const NEVER = Object.freeze([
  "credentials, tokens and sign-ins",
  "approvals, decisions and policies",
  "sessions, confirmations and journals",
  "registrations and activations",
  "installed tools, running processes and sandboxes",
]);
