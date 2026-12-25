// The ONE door a knowledge claim is written through -- src/engineering/ingest.mjs's
// discipline. Nothing else in this engine calls `know.save`, and a test greps
// for it: a second writer would be a way round reconciliation.
//
// What this adds is everything that is not a judgement, stamped by
// infrastructure rather than asked of the candidate: the SESSION (`seenBy`),
// the COMMIT, the FINGERPRINT of every scope the claim watches -- in one call
// for the whole batch -- and the status that follows (`fresh` when the scope
// hashed clean, `unknown` when it is dirty or gone: a claim recorded over
// uncommitted edits is never called current). The whole batch is one lock, and
// the BOUND is checked before any of it is written.
//
// A claim a transfer brings (0.7.0, ADR 0066: `source: imported`, with an
// `origin`) comes through here too, and is stamped with none of it: nobody here
// read it, so it has no commit and no fingerprint of ours, moves no baseline,
// and its status is what it was read from THERE against this tree.
import { established, movedFrom, withdrawal } from "../memory/carried.mjs";
import { evidenceOf } from "../memory/evidence.mjs";
import { JOURNAL_VERSION, pendingResult, readOnce } from "../memory/journal.mjs";
import { Refused } from "../errors.mjs";
import { factState, scopeState } from "../freshness.mjs";
import { sha } from "../hash.mjs";
import { isImported, leftAlone } from "../portable.mjs";
import { scrubKnowledge } from "../scrub.mjs";
import { VOLATILE, claimId, makeClaim, revision, watched, worded } from "./model.mjs";
import { reconcile } from "./reconcile.mjs";

export { JOURNAL_VERSION };

// What one project's room holds at most. A question reads the whole room, so this is what bounds a question: over fifty
// thousand claims one was measured to take under a second, and three for `context`; no hook asks one (docs/transfer.md,
// "How much, and how long"). It was 4,096 before a project's knowledge could be carried here whole (0.7.0).
export const MAX_CLAIMS = 65536;

// opts: { seenBy, human } and, from a transfer, `operation` (whose lines these are), `expected` (a map from claim id to
// the revision a plan saw, null where nothing stood: a claim that is no longer what the plan saw is left alone) and
// `still`, asked once the room's turn is taken (src/store/lock.mjs).
export function ingest(ctx, candidates, opts = {}) {
  const seen = candidates.map((c) => ({ ...worded(c), seenBy: opts.seenBy ?? ctx.seenBy ?? { host: ctx.know.host, at: ctx.now() } }));
  const stamps = stampsFor(ctx, seen);
  return ctx.know.transact(() => settled(ctx, seen, stamps, opts), opts.still);
}

// The claims AND the baseline under one lock: the model is read-modify-write
// too, and a second recorder must not interleave between the two.
function settled(ctx, candidates, stamps, opts) {
  const decided = batch(ctx, candidates, stamps, opts);
  remembered(ctx, stamps, candidates.filter((c) => !isImported(c)));
  return decided;
}

function batch(ctx, candidates, stamps, opts) {
  const locked = reading(ctx);
  admitted(locked.know, new Set(candidates.map(claimId).filter((id) => !ctx.know.has(id))).size, candidates.some(isImported));
  return candidates.map((c) => one(locked, c, stamps, opts));
}

// The room is listed once, and after that counted by what is let into it here, for as long as nobody else writes there
// (`readOnce`): brought in two hundred at a time, fifty thousand claims otherwise had it listed two hundred and fifty
// times. What was let in need not have stayed, so it is listed again before anything is refused for it -- and one that
// was never listed is no number, and fits nothing.
//
// What a package brings is counted beside every claim there is, and what a session here records beside what sessions here
// recorded: a room another machine's claims have filled can still be taught. Only a full one is read through to tell the
// two apart.
function admitted({ room, count, all }, fresh, brought) {
  const held = room.held + fresh <= MAX_CLAIMS ? room.held : count();
  const over = held + fresh > MAX_CLAIMS && (brought || recordedHere(all()) + fresh > MAX_CLAIMS);
  if (over) throw new Refused(`the knowledge room would hold more than ${MAX_CLAIMS} claims — the bound; nothing of this batch was written`);
  room.held = held + fresh;
}

const recordedHere = (claims) => claims.filter((c) => !isImported(c)).length;

const reading = (ctx) => ({ ...ctx, know: readOnce(ctx.know, "journalLines", "claimId") });

// Returns the claim AS SAVED -- id, stamps and masking applied -- so what a
// caller prints is what the store holds.
function one(ctx, candidate, stamps, opts) {
  recoverPending(ctx, claimId(candidate));
  const existing = ctx.know.find(claimId(candidate));
  if (opts.expected && movedFrom(memoryOf(ctx.know), claimId(candidate), existing, opts.expected)) return { outcome: "kept", claim: null, finding: null };
  return reconciled(ctx, candidate, existing, stamps, opts);
}

// This memory, in the words src/memory/carried.mjs asks for one.
export const memoryOf = (know) => ({ find: know.find, has: know.has, revision, reading: () => readOnce(know, "journalLines", "claimId") });

function reconciled(ctx, candidate, existing, stamps, opts) {
  const evidence = isImported(candidate) ? null : evidenceOf(candidate, stamped(candidate, stamps), candidate.seenBy, established(existing));
  const trusted = { ...opts, evidence };
  const decision = reconcile(candidate, existing, trusted);
  return decision.claim || decision.finding ? recorded(ctx, candidate, decision, stamps, trusted) : decision;
}

function recorded(ctx, candidate, decision, stamps, trusted) {
  const claim = decision.claim ? makeClaim(decision.claim, stamped(decision.claim, stamps)) : null;
  written(ctx, journalEntry(ctx, candidate, decision, stamps, trusted, claim), decision.finding, claim);
  return { ...decision, claim };
}

// Journal first, then the finding, then the claim -- the order a crash can be
// explained from.
function written(ctx, line, finding, claim) {
  ctx.know.journal(line);
  if (finding) ctx.know.addFinding(finding);
  if (claim) ctx.know.save(claim);
}

function entry(candidate, decision, stamps, opts) {
  const { seenBy, ...claim } = candidate;
  return { v: JOURNAL_VERSION, ...(opts.evidence ? { evidence: opts.evidence } : {}), at: stamps.at, claimId: claimId(candidate), outcome: decision.outcome, human: Boolean(opts.human), seenBy, commit: stamps.commit, candidate: scrubKnowledge(claim) };
}

// One git call for every scope in the batch.
function stampsFor(ctx, candidates) {
  const scopes = [...new Set(candidates.flatMap(watched))];
  const now = (scopes.length ? ctx.source.fingerprints(scopes) : null) ?? {};
  return { commit: ctx.source.commit() ?? undefined, now, at: ctx.now() };
}

// Compared against ITSELF: at recording, a clean scope is by definition what
// was observed, so the honest answers are fresh (clean) and unknown.
function stamped(claim, stamps) {
  const states = Object.fromEntries(watched(claim).map((s) => [s, scopeState(stamps.now[s] ?? null, stamps.now[s]?.hash)]));
  const status = watched(claim).length ? factState({ scope: watched(claim), origin: claim.origin }, states) : "unknown";
  return { ...(isImported(claim) ? {} : readHere(claim, stamps)), status, now: () => stamps.at };
}

function readHere(claim, stamps) {
  const hashes = watched(claim).map((s) => stamps.now[s]?.hash);
  return { commit: stamps.commit, fingerprint: hashes.length && hashes.every(Boolean) ? sha(hashes.join("\n")) : undefined };
}

// The baselines later readers measure against, kept in state rather than on a
// claim, because claims sharing a scope share one baseline. Only a scope that
// was READ here moves it: moved for an import, every claim here that shares the
// scope would read as if somebody had looked at it again.
function remembered(ctx, stamps, observed) {
  if (!observed.length) return;
  const model = ctx.know.model().model ?? ctx.know.emptyModel(stamps.at);
  const scopes = Object.fromEntries([...new Set(observed.flatMap(watched))].filter((s) => stamps.now[s]?.hash).map((s) => [s, { hash: stamps.now[s].hash }]));
  ctx.know.setModel({ ...model, at: stamps.at, commit: stamps.commit ?? model.commit, scopes: { ...model.scopes, ...scopes } });
}

function journalEntry(ctx, candidate, decision, stamps, opts, claim) {
  const line = entry(candidate, decision, stamps, opts);
  return { ...line, result: claim, sequence: ctx.know.next(), ...(opts.operation ? { operation: opts.operation } : {}) };
}

function recoverPending(ctx, id) {
  const result = pendingResult(ctx.know.latest(id), ctx.know.find(id));
  if (result) ctx.know.save(result);
}

// The same for claims nobody is recording now: the journal says what a write came to before the store does, so one that
// was cut short between the two is finished before anybody asks what stands. Left as it was, an import taken back there
// would be brought back by the next session to record that claim.
export const recover = (ctx, ids) => ctx.know.transact(() => ((locked) => ids.forEach((id) => recoverPending(locked, id)))(reading(ctx)));

// ---- an import taken back ------------------------------------------------------------------------------------------
//
// By the transfer that made it, and no further than it went: each claim is put back as it stood before -- an earlier
// import, or nothing -- only while it is still exactly what that transfer left. One a session here has since looked at
// is that session's. Journaled first, like every other decision, so a replay ends where the store does.
//
// steps: [{ id, after (the revision the import left), image (what is to stand there again, or null) }]
export function withdraw(ctx, steps, opts = {}) {
  const at = ctx.now();
  return ctx.know.transact(() => ((locked) => steps.map((s) => withdrawn(locked, s, { ...opts, at })))(reading(ctx)), opts.still);
}

function withdrawn(ctx, step, opts) {
  recoverPending(ctx, step.id);
  return leftAlone(ctx.know.find(step.id), step, VOLATILE, () => ctx.know.damaged(step.id)) ?? putBack(ctx, step, opts);
}

function putBack(ctx, { id, image }, opts) {
  ctx.know.journal(withdrawal("claimId", { id, image }, { ...opts, sequence: ctx.know.next() }));
  if (image) ctx.know.save(image);
  if (!image) ctx.know.remove(id);
  return { id, reverted: true };
}
