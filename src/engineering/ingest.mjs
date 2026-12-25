// The ONE door an engineering fact is written through.
//
// Validated candidates in (src/engineering/record.mjs has already held them to
// src/engineering/candidate.mjs), decisions out. Nothing else in this engine
// calls `eng.save`, and test/engineering-ingest.test.mjs greps for it: a second
// writer would be a way round reconciliation, and every rule reconcile.mjs
// holds -- confidence derived, sessions a set, strength moved only by a person,
// a contradiction never overwriting -- would be a rule with a side entrance.
//
// What this adds is everything that is not a judgement, stamped by
// infrastructure rather than asked of the candidate:
//
//   the SESSION     `{ host, at }` off the store's own io, unless a caller that
//                   knows better (a hook with the host's session) passes one
//   the COMMIT      the source port's, once for the batch
//   the FINGERPRINT one `ls-files -s` for every scope the batch names, and the
//                   status that follows from it: `fresh` when the scope hashed
//                   clean, `unknown` when it is dirty or gone. A fact recorded
//                   over uncommitted edits is not claimed current.
//
// The whole batch is one lock on the engineering state: reconciliation is
// read-modify-write over facts another session may be reconciling right now.
//
// A fact a transfer brings (0.7.0, ADR 0066: `source: imported`, with an
// `origin`) comes through here too, and is stamped with none of it: nobody here
// read it, so it has no commit and no fingerprint of ours, moves no baseline,
// and its status is what it was read from THERE against this tree.
import { JOURNAL_VERSION, pendingResult, readOnce } from "../memory/journal.mjs";
import { established, movedFrom, withdrawal } from "../memory/carried.mjs";
import { factId, makeFact, revision, VOLATILE, watched, worded } from "./model.mjs";
import { replayed } from "./replay.mjs";
import { reconcile } from "./reconcile.mjs";
import { factState, scopeState } from "../freshness.mjs";
import { sha } from "../hash.mjs";
import { isImported, leftAlone } from "../portable.mjs";
import { scrubEngineering } from "../scrub.mjs";

export { JOURNAL_VERSION };
import { evidenceOf } from "../memory/evidence.mjs";

// This memory, in the words src/memory/carried.mjs asks for one.
export const memoryOf = (eng) => ({ find: eng.find, has: eng.has, revision, reading: () => readOnce(eng, "observations", "factId") });

// opts: { seenBy, human, operation } and, from a transfer, `expected` (a map from fact id to the revision a plan saw,
// null where nothing stood: a fact that is no longer what the plan saw is left alone) and `still`, asked once the room's
// turn is taken (src/store/lock.mjs).
export function ingest(ctx, candidates, opts = {}) {
  const seenBy = opts.seenBy ?? ctx.seenBy ?? { host: ctx.eng.host, at: ctx.now() };
  const stamps = stampsFor(ctx, candidates);
  return ctx.eng.transact(() => batch(ctx, candidates.map(worded), seenBy, stamps, opts), opts.still);
}

// Returns the fact AS SAVED -- id, stamps and masking applied -- so what a
// caller prints is what the store holds, never the draft before makeFact.
//
// What an operation has already done is not done again, and which question says
// so depends on whose it is: an observer's is known by the line it journaled,
// whatever the fact has come to since; a transfer's by the fact still being what
// its plan saw, because one a session has touched since is that session's.
function one(ctx, candidate, stamps, opts) {
  recoverPending(ctx, factId(candidate));
  if (opts.expected) return planned(ctx, candidate, stamps, opts);
  const prior = opts.operation ? ctx.eng.within(opts.operation, factId(candidate)) : null;
  if (prior) return recovered(ctx, prior);
  return reconciled(ctx, candidate, stamps, opts);
}

function planned(ctx, candidate, stamps, opts) {
  const id = factId(candidate);
  if (movedFrom(memoryOf(ctx.eng), id, ctx.eng.find(id), opts.expected)) return { outcome: "kept", fact: null, finding: null };
  return reconciled(ctx, candidate, stamps, opts);
}

function reconciled(ctx, candidate, stamps, opts) {
  const existing = ctx.eng.find(factId(candidate));
  const evidence = isImported(candidate) ? null : evidenceOf(candidate, stamped(candidate, stamps), candidate.seenBy, established(existing));
  const trusted = { ...opts, evidence };
  const decision = reconcile(candidate, existing, trusted);
  return decision.fact || decision.finding ? recorded(ctx, candidate, decision, stamps, trusted) : decision;
}

function recorded(ctx, candidate, decision, stamps, trusted) {
  const fact = decision.fact ? makeFact(decision.fact, stamped(decision.fact, stamps)) : null;
  written(ctx, journalEntry(ctx, candidate, decision, stamps, trusted, fact), decision.finding, fact);
  return { ...decision, fact };
}

// Journal first, then the finding, then the fact -- the order a crash can be
// explained from.
function written(ctx, line, finding, fact) {
  ctx.eng.journal(line);
  if (finding) ctx.eng.addFinding(finding);
  if (fact) ctx.eng.save(fact);
}

// Written AHEAD of the save: a journal line with no fact behind it is a crash
// `replay` can report; a fact with no journal line behind it would be a claim
// nobody could explain. The candidate is kept as reconciliation received it --
// scrubbed, and without its session, which travels separately and hashed.
function entry(candidate, decision, stamps, opts) {
  const { seenBy, ...claim } = candidate;
  return { v: JOURNAL_VERSION, ...(opts.evidence ? { evidence: opts.evidence } : {}), at: stamps.at, factId: factId(candidate), outcome: decision.outcome, human: Boolean(opts.human), seenBy, commit: stamps.commit, candidate: scrubEngineering(claim) };
}

// One git call for every scope in the batch -- the reason `fingerprints` takes
// a list (src/frontend/index.mjs).
function stampsFor(ctx, candidates) {
  const scopes = [...new Set(candidates.flatMap(watched))];
  const now = (scopes.length ? ctx.source.fingerprints(scopes) : null) ?? {};
  return { commit: ctx.source.commit() ?? undefined, now, at: ctx.now() };
}

// Compared against ITSELF: at the moment of recording, a clean scope is by
// definition what was observed, so the only honest answers are fresh (clean)
// and unknown (dirty, gone, or no checkout to ask).
function stamped(fact, stamps) {
  const states = Object.fromEntries(watched(fact).map((s) => [s, scopeState(stamps.now[s] ?? null, stamps.now[s]?.hash)]));
  const status = factState({ scope: watched(fact), origin: fact.origin }, states);
  return { ...(isImported(fact) ? {} : readHere(fact, stamps)), status, now: () => stamps.at };
}

function readHere(fact, stamps) {
  const hashes = watched(fact).map((s) => stamps.now[s]?.hash);
  return { commit: stamps.commit, fingerprint: hashes.every(Boolean) ? sha(hashes.join("\n")) : undefined };
}

// The scope hashes the freshness check will compare against later. Kept in
// state, never on a fact file, because two facts sharing a scope share one
// baseline -- src/architecture/store.mjs's same split. Only a scope that was
// READ here moves it: moved for an import, every fact here that shares the scope
// would read as if somebody had looked at it again.
function remembered(ctx, stamps, observed) {
  if (!observed.length) return;
  const model = ctx.eng.model().model ?? ctx.eng.emptyModel(stamps.at);
  const scopes = Object.fromEntries([...new Set(observed.flatMap(watched))].filter((s) => stamps.now[s]?.hash).map((s) => [s, { hash: stamps.now[s].hash }]));
  (ctx.eng.setModelLocked ?? ctx.eng.setModel)({ ...model, at: stamps.at, commit: stamps.commit ?? model.commit, scopes: { ...model.scopes, ...scopes } });
}

function batch(ctx, candidates, seenBy, stamps, opts) {
  const locked = reading(ctx);
  const decided = candidates.map((c) => one(locked, { ...c, seenBy }, stamps, opts));
  remembered(ctx, stamps, candidates.filter((c) => !isImported(c)));
  return decided;
}

const reading = (ctx) => ({ ...ctx, eng: readOnce(ctx.eng, "observations", "factId") });

function journalEntry(ctx, candidate, decision, stamps, opts, fact) {
  const line = entry(candidate, decision, stamps, opts);
  return { ...line, v: JOURNAL_VERSION, sequence: ctx.eng.next(), result: fact, operation: opts.operation, stamp: { at: fact?.at, commit: fact?.commit, fingerprint: fact?.fingerprint, status: fact?.status } };
}

function recovered(ctx, prior) {
  const lines = ctx.eng.observations();
  const latest = lines.filter((l) => l.factId === prior.factId).sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0)).at(-1);
  const stamp = stampOf(latest);
  return repaired(ctx, makeFact(replayed(lines).get(prior.factId), { ...stamp, now: () => stamp?.at ?? latest.at }), prior.outcome);
}

// A line that took an import back stamps nothing: it carries what stood before it, stamps and all.
const stampOf = (line) => line.stamp ?? line.result;

function repaired(ctx, fact, outcome) {
  ctx.eng.save(fact);
  return { fact, outcome, finding: null, recovered: true };
}

function recoverPending(ctx, id) {
  const result = pendingResult(ctx.eng.latest(id), ctx.eng.find(id));
  if (result) ctx.eng.save(result);
}

// The same for facts nobody is recording now, for src/knowledge/ingest.mjs's own reason: what a write that was cut
// short had come to is finished before anybody asks what stands.
export const recover = (ctx, ids) => ctx.eng.transact(() => ((locked) => ids.forEach((id) => recoverPending(locked, id)))(reading(ctx)));

// ---- an import taken back ------------------------------------------------------------------------------------------
//
// By the transfer that made it, and no further than it went (src/knowledge/ingest.mjs's own `withdraw`): each fact is
// put back as it stood before, only while it is still exactly what that transfer left. Journaled first, like every
// other decision, so `engineering replay` ends where the store does.
//
// steps: [{ id, after (the revision the import left), image (what is to stand there again, or null) }]
export function withdraw(ctx, steps, opts = {}) {
  const at = ctx.now();
  return ctx.eng.transact(() => ((locked) => steps.map((s) => withdrawn(locked, s, { ...opts, at })))(reading(ctx)), opts.still);
}

function withdrawn(ctx, step, opts) {
  recoverPending(ctx, step.id);
  return leftAlone(ctx.eng.find(step.id), step, VOLATILE, () => ctx.eng.damaged(step.id)) ?? putBack(ctx, step, opts);
}

function putBack(ctx, { id, image }, opts) {
  ctx.eng.journal(withdrawal("factId", { id, image }, { ...opts, sequence: ctx.eng.next() }));
  if (image) ctx.eng.save(image);
  if (!image) ctx.eng.remove(id);
  return { id, reverted: true };
}
