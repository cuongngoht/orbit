// Turning ONE knowledge candidate into a decision about the store --
// src/engineering/reconcile.mjs's ordered table, over claims, with the same
// four structural rules:
//
//   CONFIDENCE is derived from independent sessions (src/memory/support.mjs,
//   the one definition both memories share), never carried by a candidate;
//   SESSIONS are a set, so A, B, A is two;
//   STRENGTH moves only on the `adopt` row, for an explicit human record;
//   a CONTRADICTION never overwrites -- the contradicting session is counted
//   against the claim, and a person gets the finding.
//
// One row engineering does not need: `unfounded`. A knowledge candidate carries
// no statement of its own -- it IS the triple -- so a contradiction of a claim
// nobody recorded would, by falling through to `new`, store the very triple it
// calls false. It writes nothing instead.
//
// PURE, and it decides about ONE claim. Rivals -- another object for the same
// subject and relation -- are never contested here: whether two objects compete
// is the relation's cardinality, vocabulary can change, and a contest baked
// into `support` could neither be replayed nor undone. Rivals are settled when
// claims are READ (src/knowledge/query.mjs).
//
// Three rows are about another machine's word (0.7.0, ADR 0066). A claim a
// package brought is no session's: it is kept with NONE behind it, however often
// it is carried here (`imported`), it never touches what a session here
// established (`kept`), and the first session here that sees the same thing for
// itself takes it over from the start (`localize`), so nothing another machine
// counted is ever added to what this one did.
import { NO_SUPPORT, counted, settled, supportOf } from "../memory/support.mjs";
import { isImported } from "../portable.mjs";
import { MAX_EVIDENCE } from "./fields.mjs";
import { claimId } from "./model.mjs";
import { claimableByObserver } from "./vocab.mjs";
import { credited } from "../memory/evidence.mjs";

export const OUTCOMES = ["kept", "imported", "contradict", "unfounded", "new", "localize", "adopt", "confirm", "extend"];

// `credits`: this row counts the candidate's session for the claim.
const RULES = [
  { outcome: "kept", credits: false, when: (c, existing) => isImported(c) && established(existing) !== null, result: () => ({ outcome: "kept", claim: null, finding: null }) },
  { outcome: "imported", credits: false, when: (c) => isImported(c), result: landed },
  { outcome: "contradict", credits: false, when: (c, existing) => Boolean(c.contradicts) && existing != null, result: contradicted },
  { outcome: "unfounded", credits: false, when: (c) => Boolean(c.contradicts), result: unfounded },
  { outcome: "new", credits: true, when: (_c, existing) => existing == null, result: (c) => fresh("new", c, NO_SUPPORT) },
  { outcome: "localize", credits: true, when: (_c, existing) => isImported(existing), result: (c, existing) => fresh("localize", c, disputed(existing)) },
  { outcome: "adopt", credits: true, when: (c, existing, opts) => Boolean(opts.human) && c.strength !== existing.strength, result: adopted },
  { outcome: "confirm", credits: true, when: (c, existing) => sameEvidence(c.evidence, existing.evidence), result: (c, existing) => merged("confirm", existing, c, existing.evidence) },
  { outcome: "extend", credits: true, when: () => true, result: (c, existing) => merged("extend", existing, c, union(existing.evidence, c.evidence)) },
];

export function reconcile(candidate, existing, opts = {}) {
  const row = RULES.find((r) => r.when(candidate, existing, opts));
  const decision = row.result(candidate, existing, opts);
  return row.credits && opts.evidence ? evidenceDecision(decision, candidate, established(existing), opts) : decision;
}

// What sessions HERE built up: nothing, for a claim that is still a package's.
export const established = (existing) => (existing == null || isImported(existing) ? null : existing);

function evidenceDecision(decision, candidate, existing, opts) {
  const support = credited(existing, decision.claim.support, candidate.seenBy, opts.evidence);
  return { ...decision, claim: settled(decision.claim, support, decision.claim.because) };
}

function fresh(outcome, c, standing) {
  const { seenBy, contradicts: _contradicts, ...rest } = c;
  const support = counted({ ...standing, examples: (rest.evidence ?? []).length }, seenBy, "seen");
  const claim = settled({ ...rest, lastSeenBy: seenBy, ...adoption(rest, seenBy) }, support, rest.because);
  return { outcome, claim, finding: null };
}

function landed(c, existing) {
  const { seenBy: _seenBy, contradicts: _contradicts, ...rest } = c;
  const claim = settled(rest, { ...disputed(existing), examples: (rest.evidence ?? []).length }, rest.because);
  return { outcome: "imported", claim, finding: null };
}

// What sessions here said AGAINST a claim outlives where the claim came from: they saw it, and neither a newer package
// nor the first session to agree answers them.
const disputed = (existing) => (existing == null ? NO_SUPPORT : ((s) => ({ ...NO_SUPPORT, against: s.against, contested: s.contested }))(supportOf(existing)));

// A strength only a person may set is dated to that person's record.
const adoption = (claim, seenBy) => (claimableByObserver(claim.strength) ? {} : { adoptedBy: seenBy });

function contradicted(c, existing) {
  const support = counted(supportOf(existing), c.seenBy, "contested");
  const claim = settled(existing, support, existing.because);
  const finding = { kind: "knowledge-contradicted", claimId: existing.id, say: `a new observation contradicts ${existing.id} (${existing.strength} · ${claim.confidence}) — it is left exactly as it was, and counted as contested; a person resolves it` };
  return { outcome: "contradict", claim, finding };
}

function unfounded(c) {
  return { outcome: "unfounded", claim: null, finding: { kind: "knowledge-unfounded", claimId: claimId(c), say: `a candidate contradicts ${claimId(c)}, which nobody recorded — nothing was written, because storing it would store the claim it calls false` } };
}

// Everything that is a JUDGEMENT -- the triple, the context, the scope, the
// strength -- is carried from the EXISTING claim untouched: reconciliation is
// evidence bookkeeping, never a rewrite of what was decided.
function merged(outcome, existing, c, evidence) {
  const support = { ...counted(supportOf(existing), c.seenBy, "seen"), examples: evidence.length };
  const claim = settled({ ...existing, evidence, lastSeenBy: c.seenBy }, support, existing.because);
  return { outcome, claim, finding: null };
}

// The one row that moves strength: an explicit human record, and it is dated.
function adopted(c, existing) {
  const base = merged("adopt", existing, c, union(existing.evidence, c.evidence));
  const gate = c.enforcedBy ? { enforcedBy: c.enforcedBy } : {};
  return { ...base, claim: { ...base.claim, strength: c.strength, adoptedBy: c.seenBy, ...gate } };
}

const sameEvidence = (a, b) => (a ?? []).length === (b ?? []).length && union(a, b).length === (a ?? []).length;

// The newest MAX_EVIDENCE, once confirmations extend it: a claim does not grow
// with every session that ever cited another file.
const union = (a, b) => [...new Set([...(a ?? []), ...(b ?? [])])].slice(-MAX_EVIDENCE);
