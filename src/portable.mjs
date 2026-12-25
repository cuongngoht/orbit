// A LEAF: what a record carries when it came from ANOTHER MACHINE, and the words a transfer may say about one.
//
// Seven owners need both -- the architecture, the knowledge, its vocabulary and its gaps, the skill factory, the
// engineering facts and the lessons -- and so does the engine that carries their records (src/transfer/). None of them
// may import another for it, so it sits here beside src/freshness.mjs, for that file's reason.
//
// The one rule everything here serves: what is true because of the repository's CONTENT travels, and what is true
// because of THIS machine or THIS person stays. So an imported record keeps its content, and says where it came from
// in `origin` -- the package, and the source, confidence, commit and time it had THERE. That is provenance. It is never
// authority: how far an imported record is trusted here is read off its owner's own source table, like any other.
import { canonicalJson, short } from "./hash.mjs";

// What a transfer may say about one incoming record, against what is here. `settled` is a record with nothing left to
// do; `writes` is one the default strategy may write as it is; everything else is a person's to look at. `differs` is one
// that says something nothing here says: whatever is done about it, whoever asked is told of it.
export const STATES = Object.freeze([
  { name: "NEW", settled: false, writes: true, differs: true, doc: "nothing here says it yet" },
  { name: "IDENTICAL", settled: true, writes: false, differs: false, doc: "it is already here, saying the same thing" },
  { name: "LOCAL_NEWER", settled: true, writes: false, differs: true, doc: "what is here was read from this tree as it is now, and the package's was not — or a person here already decided" },
  { name: "INCOMING_NEWER", settled: false, writes: false, differs: true, doc: "the package's was read from this tree as it is now, and what is here was not" },
  { name: "CONFLICT", settled: false, writes: false, differs: true, doc: "both speak about one thing, they disagree, and nothing here settles which is right" },
  { name: "STALE", settled: false, writes: true, differs: true, doc: "the files it was read from have changed here since — it reads as stale, which means re-read it and never means false" },
  { name: "MISSING_EVIDENCE", settled: false, writes: false, differs: true, doc: "it cites a file this repository does not track" },
  { name: "MISSING_DEPENDENCY", settled: false, writes: true, differs: true, doc: "it needs something nothing here provides yet" },
  { name: "INCOMPATIBLE", settled: false, writes: false, differs: true, doc: "this engine cannot set it beside what is here: it was made for another one, or what is kept under its name cannot be read" },
  { name: "POLICY_BLOCKED", settled: false, writes: false, differs: true, doc: "a policy on this machine does not allow what it needs" },
  { name: "INVALID", settled: false, writes: false, differs: true, doc: "it does not hold to its owner's own rules" },
]);

export const STATE_NAMES = STATES.map((s) => s.name);

const BY_STATE = Object.fromEntries(STATES.map((s) => [s.name, s]));

export const stateRow = (name) => BY_STATE[name] ?? null;

export const PACKAGE_ID = "^pkg-[0-9a-f]{12}$";

// The one word every owner's source table has for a record that arrived this way: never verified, because nobody HERE
// looked, and `stamped`, because only a transfer's own door may say it -- a candidate typing it is guessing.
export const IMPORTED = "imported";

// The field an owner's table gives an imported record. It is STAMPED by the door that imports, so a candidate arriving
// any other way that carries it is guessing about its own provenance.
export const ORIGIN_FIELD = { type: "object", doc: "Where an imported record came from: the package that carried it, the source, confidence, commit and time it had there, and what each of its scopes hashed to when it was read. Stamped by the transfer's door alone. Provenance, never authority." };

// Dropped when absent, never written as null: a null is a value nobody declared.
export const present = (fields) => Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined && v !== null));

// `carried` is what the package says about the record's reading; `said` is what the record said about ITSELF there, in
// its owner's words (a source, a confidence, a strength). `via` is the package it had already come from, when the
// machine that exported it had imported it: a second hop is said, and never hidden behind the first. `scopes` is always
// there, if only empty: a record with none would be measured against this store's baseline, as one read here is.
export const originOf = (carried, pkg, said = {}) => present({ package: pkg, ...said, stood: carried?.stood, commit: carried?.commit, at: carried?.at, scopes: carried?.scopes ?? {}, via: carried?.via });

// The other direction: what a package says about a record's reading. A record this machine itself imported keeps the
// reading it was imported with -- nobody here read it again -- and names the package it came in.
export const carriedOf = (record, local) => present(record.origin ? { stood: record.origin.stood, commit: record.origin.commit, at: record.origin.at, scopes: record.origin.scopes, via: record.origin.package } : local);

export const isImported = (record) => typeof record?.origin?.package === "string";

// This machine's own first, and what a package brought after it, each in the order it had: wherever a list is cut at a
// bound, what is cut is the other machine's.
export const ownFirst = (items, brought = isImported) => [...items.filter((x) => !brought(x)), ...items.filter((x) => brought(x))];

// What a list of this machine's own records says beside one of them that was brought here.
export const UNCONFIRMED = "imported — nothing here has confirmed it";

export const markOf = (record) => (isImported(record) ? `  [${UNCONFIRMED}]` : "");

// What a record IS, as one short hash: everything but the fields its owner re-stamps on a read or a re-measurement. A
// plan names the revision it was made against, and a rollback undoes a record only while it is still the one it left.
export const revisionOf = (record, volatile = []) => (record ? short(canonicalJson(Object.fromEntries(Object.entries(record).filter(([k]) => !volatile.includes(k)))), 16) : null);

// What stands under each of `ids`, and the revision its owner knows it by: what a rollback would put back, and what tells
// whether anything has been done about it yet.
export const imagesOf = (ids, find, revision = (record) => revisionOf(record)) => ids.map((id) => ((image) => ({ id, image, revision: revision(image) }))(find(id)));

// Which of its owner's rules a record from a package broke, as the names of the FIELDS they are about. Never the owner's
// own sentence: that one quotes what it was given, and this one was given somebody else's file.
const brokenFields = (findings, table) => Object.keys(table).filter((field) => findings.some((f) => new RegExp(`\\b${field}\\b`).test(f)));

export const breaks = (what, findings, table) => (findings.length ? [`it does not hold to what ${what} is held to${((fields) => (fields.length ? ` — ${fields.join(", ")}` : ""))(brokenFields(findings, table))}`] : []);

// At most `most` of a list, each of them in short, and how many more there are: a preview names what it found, and stays
// one line -- however much of one somebody else's file put into a name.
export const listed = (items, most = 3) => `${items.slice(0, most).map(inShort).join(", ")}${items.length > most ? ` and ${items.length - most} more` : ""}`;

// How many a line about a whole checkout names: every scope that moved, say, when an import brought thousands of them.
export const MANY = 12;

const LONGEST = 160;

const inShort = (item) => ((s) => (s.length > LONGEST ? `${s.slice(0, LONGEST - 1)}…` : s))(String(item).replace(/\s+/g, " "));

// Two records about one thing that say different things: the one read from the tree as it is NOW beats the one read
// from something older, and two that stand alike are a conflict nothing here can settle. Never decided by a date.
const RIVALS = [
  { state: "LOCAL_NEWER", when: (here, there) => here === "fresh" && there !== "fresh", says: "what is here was read from this tree as it is now, and the package's was not" },
  { state: "INCOMING_NEWER", when: (here, there) => here !== "fresh" && there === "fresh", says: "the package's was read from this tree as it is now, and what is here was not" },
  { state: "CONFLICT", when: () => true, says: "they disagree, and nothing here settles which is right" },
];

export const rivalOf = (here, there) => RIVALS.find((r) => r.when(here, there));

export const UNREADABLE_HERE = "what is kept here under its name cannot be read, so it is left exactly as it is and nothing is written over it";

// One incoming record against what is here, in the one order every owner of facts asks it. `x` is
//   { damaged: what is kept here under its name cannot be read · missing: the paths it cites that this repository does
//     not track · held: something here is about the same thing ·
//     same: and says the same · imported: and is itself an import nobody confirmed · decided: and is what a person here
//     decided · here, there: how fresh each reads }
const WEIGHED = [
  { state: "INCOMPATIBLE", when: (x) => x.damaged === true, says: () => UNREADABLE_HERE },
  { state: "MISSING_EVIDENCE", when: (x) => x.missing.length > 0, says: (x) => `it cites ${listed(x.missing)}, which this repository does not track` },
  { state: "STALE", when: (x) => !x.held && x.there === "stale", says: () => "what it was read from has changed here since, so it will read as stale until something re-reads it" },
  { state: "NEW", when: (x) => !x.held && x.there === "fresh", says: () => "the files it was read from are the same here" },
  { state: "NEW", when: (x) => !x.held, says: () => "whether the files it was read from are the same here cannot be settled" },
  { state: "INCOMING_NEWER", when: (x) => x.same && x.imported && x.here !== "fresh" && x.there === "fresh", says: () => "an earlier package brought it from an older tree, and this one read it from the tree as it is now" },
  { state: "IDENTICAL", when: (x) => x.same, says: () => "already here, saying the same" },
  { state: "LOCAL_NEWER", when: (x) => x.decided === true, says: () => "a person here already decided otherwise" },
];

export function weighed(x) {
  const row = WEIGHED.find((r) => r.when(x));
  return row ? { state: row.state, says: row.says(x) } : ((r) => ({ state: r.state, says: r.says }))(rivalOf(x.here, x.there));
}

// What a record is kept for when it moved between the look and the write.
export const MOVED = "what stands here is no longer what this was planned on";

// And when an import is taken back, and what it had left there is not what stands there now.
export const CHANGED = "it was changed here after the import";

// What stands under a name, as one word: its revision, or that there is something there which nothing here can read, or
// null. What cannot be read is not nothing, and is asked about only where nothing was read.
const UNREAD = "unread";

export const standsAs = (revision, unread) => revision ?? (unread() ? UNREAD : null);

// TAKING ONE BACK, the rule every owner follows, in order: `is` is what stands there, `was` what is to stand there again,
// and `left` what the import had left there, or another that is gone by now and lay beneath it (src/transfer/beneath.mjs).
//
// What no row holds for is the owner's to do: `step.image` goes back in its place. That is a record still exactly as
// the import left it -- and a place where nothing stands any more. Nothing is written over there, and what the import
// had replaced, somebody's own word perhaps, is by then nowhere but in its journal. That a record is gone is not yet
// that somebody here did away with it: an owner that knows a way for one to be decided about says how often it was, and
// asks that first (src/transfer/providers.mjs `decided`).
const ALONE = [
  { when: (x) => x.is === UNREAD, then: { kept: "what was kept here under its name could not be read, so it was left exactly as it was" } },
  { when: (x) => x.is === x.was, then: { reverted: true } },
  { when: (x) => x.is !== null && !x.left.includes(x.is), then: { kept: CHANGED } },
];

export function leftAlone(here, step, volatile = [], unread = () => false) {
  const x = { is: standsAs(revisionOf(here, volatile), unread), was: revisionOf(step.image ?? null, volatile), left: [step.after, ...(step.remains ?? [])] };
  const row = ALONE.find((r) => r.when(x));
  return row ? { id: step.id, ...row.then } : null;
}

// One question asked once, however many records ask it: `ask` answered from memory for a key it was asked before.
export function remembered(ask) {
  const known = new Map();
  return (key) => (known.has(key) ? known.get(key) : known.set(key, ask(key)).get(key));
}

// WHO AND WHERE, as words: what a machine, and whoever uses it, are called. A record that says one of them is about that
// machine or that person -- unless the project says the word itself (`said(name)`): then it is the project's, and whoever
// has the repository has read it there.
//
//   namesOneOf(names, said) -> (text) => does it say one of them, in any case, as a word of its own
//
// Never a name every machine has, nor one of two letters, which is a word long before it is somebody's name.
const EVERY_MACHINES = new Set(["localhost", "root", "administrator"]);

const tellsOneApart = (name) => name.length > 2 && /\p{L}/u.test(name) && !EVERY_MACHINES.has(name.split(".")[0]);

export const literally = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function namesOneOf(names, said = () => false) {
  const own = [...new Set(names.filter(Boolean).map((n) => String(n).toLowerCase()))].filter(tellsOneApart).map((name) => ({ name, word: new RegExp(`(?<![\\p{L}\\p{N}])${literally(name)}(?![\\p{L}\\p{N}])`, "iu") }));
  const theirs = remembered(said);
  return (text) => own.some(({ name, word }) => word.test(text) && !theirs(name));
}

// What follows the first dot of a machine's name is its network's: of `kiosk.local`, `kiosk` is what people call it.
export const hostNames = (host) => [host, String(host ?? "").split(".")[0]];

// The order every package, plan and report lists records in: by code unit, the same on every machine and in every
// locale, which `localeCompare` is not.
export const leastFirst = (keyOf) => (a, b) => ((x, y) => (x < y ? -1 : x > y ? 1 : 0))(keyOf(a), keyOf(b));

export const byId = leastFirst((x) => x.id);
