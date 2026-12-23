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
// do; `writes` is one the default strategy may write as it is; everything else is a person's to look at.
export const STATES = Object.freeze([
  { name: "NEW", settled: false, writes: true, doc: "nothing here says it yet" },
  { name: "IDENTICAL", settled: true, writes: false, doc: "it is already here, saying the same thing" },
  { name: "LOCAL_NEWER", settled: true, writes: false, doc: "what is here was read from this tree as it is now, and the package's was not — or a person here already decided" },
  { name: "INCOMING_NEWER", settled: false, writes: false, doc: "the package's was read from this tree as it is now, and what is here was not" },
  { name: "CONFLICT", settled: false, writes: false, doc: "both speak about one thing, they disagree, and nothing here settles which is right" },
  { name: "STALE", settled: false, writes: true, doc: "the files it was read from have changed here since — it reads as stale, which means re-read it and never means false" },
  { name: "MISSING_EVIDENCE", settled: false, writes: false, doc: "it cites a file this repository does not track" },
  { name: "MISSING_DEPENDENCY", settled: false, writes: true, doc: "it needs something nothing here provides yet" },
  { name: "INCOMPATIBLE", settled: false, writes: false, doc: "it was made for an engine this one is not" },
  { name: "POLICY_BLOCKED", settled: false, writes: false, doc: "a policy on this machine does not allow what it needs" },
  { name: "INVALID", settled: false, writes: false, doc: "it does not hold to its owner's own rules" },
]);

export const STATE_NAMES = STATES.map((s) => s.name);

const BY_STATE = Object.fromEntries(STATES.map((s) => [s.name, s]));

export const stateRow = (name) => BY_STATE[name] ?? null;

export const PACKAGE_ID = "^pkg-[0-9a-f]{12}$";

// The field an owner's table gives an imported record. It is STAMPED by the door that imports, so a candidate arriving
// any other way that carries it is guessing about its own provenance.
export const ORIGIN_FIELD = { type: "object", doc: "Where an imported record came from: the package that carried it, the source, confidence, commit and time it had there, and what each of its scopes hashed to when it was read. Stamped by the transfer's door alone. Provenance, never authority." };

// Dropped when absent, never written as null: a null is a value nobody declared.
export const present = (fields) => Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined && v !== null));

// `carried` is what the package says about the record's reading; `said` is what the record said about ITSELF there, in
// its owner's words (a source, a confidence, a strength). `via` is the package it had already come from, when the
// machine that exported it had imported it: a second hop is said, and never hidden behind the first.
export const originOf = (carried, pkg, said = {}) => present({ package: pkg, ...said, commit: carried?.commit, at: carried?.at, scopes: carried?.scopes, via: carried?.via });

// The other direction: what a package says about a record's reading. A record this machine itself imported keeps the
// reading it was imported with -- nobody here read it again -- and names the package it came in.
export const carriedOf = (record, local) => present(record.origin ? { commit: record.origin.commit, at: record.origin.at, scopes: record.origin.scopes, via: record.origin.package } : local);

export const isImported = (record) => typeof record?.origin?.package === "string";

// What a record IS, as one short hash: everything but the fields its owner re-stamps on a read or a re-measurement. A
// plan names the revision it was made against, and a rollback undoes a record only while it is still the one it left.
export const revisionOf = (record, volatile = []) => (record ? short(canonicalJson(Object.fromEntries(Object.entries(record).filter(([k]) => !volatile.includes(k)))), 16) : null);

// Two records about one thing that say different things: the one read from the tree as it is NOW beats the one read
// from something older, and two that stand alike are a conflict nothing here can settle. Never decided by a date.
const RIVALS = [
  { state: "LOCAL_NEWER", when: (here, incoming) => here === "fresh" && incoming !== "fresh" },
  { state: "INCOMING_NEWER", when: (here, incoming) => here !== "fresh" && incoming === "fresh" },
  { state: "CONFLICT", when: () => true },
];

export const rivalOf = (here, incoming) => RIVALS.find((r) => r.when(here, incoming)).state;

// The order every package, plan and report lists records in: by code unit, the same on every machine and in every
// locale, which `localeCompare` is not.
export const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
