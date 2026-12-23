// The words and the limits of a transfer, as tables. Nothing below this file tests a name: a strategy, a match and a
// limit are each asked for a column.
export const FORMAT = "orbit-transfer";
export const FORMAT_VERSION = 1;
export const EXTENSION = ".orbit";

// Explicit, and checked before anything is read, parsed or walked. Generous for a real project -- ten thousand facts
// and fifty thousand claims fit with room to spare -- and finite, because the file is somebody else's.
export const LIMITS = Object.freeze({ packageBytes: 128 * 1024 * 1024, entryBytes: 256 * 1024, entries: 200000, depth: 16, pathLength: 1024, batch: 200 });

// Whether the project a package came from is this one. `allows` is what may be imported: everything; everything once a
// PERSON says the two are one project; or only what belongs to no project, and only when it was asked for by name.
export const MATCHES = Object.freeze([
  { name: "SAME", allows: "all", doc: "the same project: the same remote, or the same declared id" },
  { name: "RELATED", allows: "mapped", doc: "the same history under another identity — a fork, or a repository whose address changed on one side only" },
  { name: "UNKNOWN", allows: "mapped", doc: "one side has nothing another machine could recognise it by — no remote and no declared id, or a shallow clone" },
  { name: "DIFFERENT", allows: "reuse", doc: "another project" },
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

// What an owner may be asked to do with a record. `says` is the preview's word for it.
export const ACTIONS = Object.freeze({
  add: { says: "will be added" },
  refresh: { says: "will refresh an earlier import" },
  unite: { says: "will be kept beside the local one" },
  replace: { says: "will replace the local one" },
});

// Why a record stays behind on an export: this engine's own rules, over every category. An owner has reasons of its own.
export const EXCLUSIONS = Object.freeze({
  "not-valid": "does not hold to its owner's own rules",
  repeated: "is about the same thing as another record here",
  "secret-shaped": "holds a value shaped like a credential",
  unprintable: "holds characters a terminal obeys, or that a reader would not see",
  "names-this-machine": "names a folder of this machine",
  "unsafe-path": "cites a path that is not relative to the repository",
  "too-large": "is larger than one record of a package may be",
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
