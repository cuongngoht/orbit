// Turning ONE candidate into a decision about the store, without ever letting a
// single observation flatter itself into a certainty or a rule.
//
// This is the ordered-table discipline src/learn/confidence.mjs already applies
// to a lesson, over a different question: a lesson asks "how sure is the tool
// allowed to be", this asks "what does one more piece of evidence do to a fact
// that may already exist". First match wins, the last row always matches, and
// reading the rows in order is reading the policy.
//
// It is the ONLY way a fact changes: src/engineering/ingest.mjs is its one
// production caller and the one place a fact is saved. Four rules are
// structural here rather than promises in a comment:
//
//   CONFIDENCE is derived, never carried. `derive(support)` is the one function
//   that says it -- two or more independent sessions and nothing against is
//   `certain`, anything else is `possible` -- so a candidate cannot arrive
//   certain, and a fact cannot stay certain once a session contradicts it.
//
//   SESSIONS are a set, not a counter beside the last one seen. `support.seen`
//   holds the hashed marks of every session that supported the fact, so A, B, A
//   is two sessions and never three, and a hook's real session and a hand-typed
//   record the same day on the same machine are one. What a session IS stays
//   src/memory/session.mjs's one definition.
//
//   STRENGTH moves only on the `adopt` row, and only for an explicit human
//   record (`opts.human`). An observer confirming a fact a thousand times leaves
//   `observed` observed and an `adopted` fact adopted -- repetition is not
//   adoption, and an observation cannot demote a decision either.
//
//   a CONTRADICTION never overwrites. The statement, scope, evidence and
//   strength stay exactly as they were; the contradicting session is counted in
//   `support.contested`, which is what makes the derived confidence honest, and
//   a drift finding goes to a person. A different statement for the same
//   subject is not silently kept or dropped either: it is a `restated` finding.
//
// The first two rules -- what confidence is, and how sessions are counted --
// live in src/memory/support.mjs, because project knowledge (src/knowledge/)
// reconciles its claims by the very same ones. Both consumers import them directly.
//
// Three rows are about ANOTHER MACHINE'S word (0.7.0, ADR 0066), as they are for
// a claim, and what such a fact counts for is one leaf for both
// (src/memory/carried.mjs). It is kept with no session behind it, however often
// it is carried here (`imported`); it never touches what a session here
// established (`kept`) -- unless a PERSON put it in that one's place, which is
// the one thing about a fact's wording anybody can decide here; and the first
// session that sees the subject for itself takes it over from the start, in its
// own words (`localize`). Taken over in the package's words, a sentence nobody
// here wrote would be made certain by sessions that only met its subject.
import { carriedIn, disputed, established } from "../memory/carried.mjs";
import { NO_SUPPORT, counted, settled, supportOf } from "../memory/support.mjs";
import { isImported } from "../portable.mjs";
import { worded } from "./model.mjs";
import { claimableByObserver } from "./vocab.mjs";
import { credited } from "../memory/evidence.mjs";

export const OUTCOMES = ["kept", "imported", "contradict", "new", "localize", "adopt", "confirm", "extend"];

// `credits`: this row counts the candidate's session for the fact.
const RULES = [
  {
    outcome: "kept",
    credits: false,
    when: (c, existing, opts) => isImported(c) && established(existing) !== null && !opts.human,
    result: () => ({ outcome: "kept", fact: null, finding: null }),
  },
  {
    outcome: "imported",
    credits: false,
    when: (c) => isImported(c),
    result: (c, existing) => ({ outcome: "imported", fact: carriedIn(c, existing), finding: null }),
  },
  {
    outcome: "contradict",
    credits: false,
    when: (c, existing) => Boolean(c.contradicts) && existing != null,
    result: contradicted,
  },
  {
    outcome: "new",
    credits: true,
    when: (c, existing) => existing == null,
    result: (c) => fresh("new", c, NO_SUPPORT),
  },
  {
    outcome: "localize",
    credits: true,
    when: (c, existing) => isImported(existing),
    result: (c, existing) => fresh("localize", { ...c, unknowns: [...(c.unknowns ?? []), ...saidThere(c, existing)] }, disputed(existing)),
  },
  {
    outcome: "adopt",
    credits: true,
    when: (c, existing, opts) => Boolean(opts.human) && c.strength !== existing.strength,
    result: adopted,
  },
  {
    outcome: "confirm",
    credits: true,
    when: (c, existing) => sameEvidence(c.evidence, existing.evidence),
    result: (c, existing) => merged("confirm", existing, c, existing.evidence),
  },
  {
    outcome: "extend",
    credits: true,
    when: () => true,
    result: (c, existing) => merged("extend", existing, c, union(existing.evidence, c.evidence)),
  },
];

export function reconcile(candidate, existing, opts = {}) {
  const row = RULES.find((r) => r.when(candidate, existing, opts));
  const decision = row.result(candidate, existing, opts);
  return row.credits && opts.evidence ? evidenceDecision(decision, candidate, established(existing), opts) : decision;
}

function evidenceDecision(decision, candidate, existing, opts) {
  const support = credited(existing, decision.fact.support, candidate.seenBy, opts.evidence);
  return { ...decision, fact: settled(decision.fact, support, decision.fact.because) };
}

function fresh(outcome, c, standing) {
  const { seenBy, contradicts: _contradicts, ...rest } = c;
  const support = counted({ ...standing, examples: (rest.evidence ?? []).length }, seenBy, "seen");
  const fact = settled({ ...rest, lastSeenBy: seenBy, ...adoption(rest, seenBy) }, support, rest.because);
  return { outcome, fact, finding: null };
}

// The sentence, in the words it comes to today: one an earlier release kept over several lines is that sentence still.
const says = (fact) => worded(fact).statement;

// One subject has one fact, so what the other machine had said of it in other words is not kept as one: it is said on
// the fact that takes its place, as what nothing here has settled.
const saidThere = (c, existing) => (says(c) === says(existing) ? [] : [`on the machine it was first imported from this read "${existing.statement}" (${existing.origin.strength} there) — nothing here has settled which wording holds`]);

// A strength only a person may set is dated to that person's record.
const adoption = (fact, seenBy) => (claimableByObserver(fact.strength) ? {} : { adoptedBy: seenBy });

function contradicted(c, existing) {
  const support = counted(supportOf(existing), c.seenBy, "contested");
  const fact = settled(existing, support, existing.because);
  const finding = { kind: "engineering-drift", factId: existing.id, candidateKey: c.key, say: `a new observation about "${c.key}" contradicts ${existing.id} (${existing.strength} · ${fact.confidence}) — its statement, evidence and strength are left exactly as they are; this is a drift candidate for a person to resolve` };
  return { outcome: "contradict", fact, finding };
}

// Everything that is a JUDGEMENT -- kind, key, statement, scope, strength -- is
// carried from the EXISTING fact untouched: reconciliation is evidence
// bookkeeping, never a rewrite of what was decided.
function merged(outcome, existing, c, evidence) {
  const support = { ...counted(supportOf(existing), c.seenBy, "seen"), examples: evidence.length };
  const fact = settled({ ...existing, evidence, lastSeenBy: c.seenBy }, support, existing.because);
  return { outcome, fact, finding: restated(existing, c) };
}

// The one row that moves strength: an explicit human record, and it is dated.
function adopted(c, existing) {
  const base = merged("adopt", existing, c, union(existing.evidence, c.evidence));
  const gate = c.enforcedBy ? { enforcedBy: c.enforcedBy } : {};
  return { ...base, fact: { ...base.fact, strength: c.strength, adoptedBy: c.seenBy, ...gate } };
}

const restated = (existing, c) => (c.statement && says(c) !== says(existing) ? { kind: "engineering-restated", factId: existing.id, candidateKey: c.key, say: `an observation about "${c.key}" words it differently from ${existing.id} — the recorded statement is kept; a person decides whether the new wording is better` } : null);

const sameEvidence = (a, b) => (a ?? []).length === (b ?? []).length && union(a, b).length === (a ?? []).length;

const union = (a, b) => [...new Set([...(a ?? []), ...(b ?? [])])];
