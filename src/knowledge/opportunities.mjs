// CAPABILITY OPPORTUNITIES -- a way to prove something this project does that
// nothing here provides yet. An opportunity, never a failure: development goes
// on, nothing is provisioned, and the gap is REMEMBERED, so the next workflow
// that actually needs it finds it instead of rediscovering it.
//
// ONE per missing capability (`opp-<hash of the capability>`), whatever number
// of subjects or contexts need it -- those are its `needs`, bounded inside it --
// so one missing capability is one question, never one per consequence.
//
// Its life is two tables. The ENGINE moves what evidence moves: a gap
// discovered, rediscovered, provided at last, gone stale. A PERSON decides:
// defer ("not now"), accept ("prepare it"), ignore, reopen. Neither may make the
// other's moves (TRANSITIONS `by`), and accepting provisions nothing: a builder
// (orbit-qc-builder) picks an accepted opportunity up as its input.
//
// A run is authoritative only for what it EXAMINED -- the subjects it walked
// from, in the context it was asked in. A verify over one feature never stales
// an opportunity another feature raised. And a need that rests on anything a
// host's memory said this session never enters the store at all.
import { ROLES } from "../extensions/knowledge-v1.mjs";
import { Refused } from "../errors.mjs";
import { canonicalJson, short } from "../hash.mjs";
import { KEEP_SESSIONS } from "../memory/support.mjs";
import { sessionMarks } from "../memory/session.mjs";
import { MOVED, isImported, leftAlone, ownFirst, revisionOf } from "../portable.mjs";
import { quote } from "../quote.mjs";
import { scrub } from "../scrub.mjs";
import { applies } from "./applies.mjs";
import { canonical } from "./model.mjs";
import { CARRIED, isCarried } from "./vocab.mjs";

export const STATES = ["candidate", "offered", "deferred", "accepted", "resolved", "ignored", "stale"];
export const MAX_OPPORTUNITIES = 256;
export const MAX_NEEDS = 16;
export const MAX_HISTORY = 16;
export const MAX_WORKFLOWS = 8;

export const TRANSITIONS = [
  { action: "offer", by: "engine", from: ["candidate"], to: "offered" },
  { action: "resolve", by: "engine", from: ["candidate", "offered", "deferred", "accepted", "stale"], to: "resolved" },
  { action: "stale", by: "engine", from: ["candidate", "offered", "deferred", "accepted"], to: "stale" },
  { action: "raise", by: "engine", from: ["resolved", "stale"], to: "candidate" },
  { action: "defer", by: "person", from: ["candidate", "offered", "accepted"], to: "deferred" },
  { action: "accept", by: "person", from: ["candidate", "offered", "deferred"], to: "accepted" },
  { action: "ignore", by: "person", from: ["candidate", "offered", "deferred", "accepted", "stale"], to: "ignored" },
  { action: "reopen", by: "person", from: ["ignored", "deferred", "accepted", "stale", "resolved"], to: "candidate" },
];

export const DECISIONS = TRANSITIONS.filter((t) => t.by === "person").map((t) => t.action);

export const opportunityId = (capability) => `opp-${short(String(capability), 12)}`;

const allowed = (state, action) => TRANSITIONS.some((t) => t.action === action && t.from.includes(state));

// Only what does not rest on a host's hint may ever be kept.
const persistable = (result) => result.needs.filter((n) => !n.session);

const needOf = (n) => ({ ...n.proves, context: n.context, conditional: n.conditional, tier: n.tier, because: n.because.slice(0, 8), by: n.by });

const entry = (run, action, by, reason) => ({ at: run.at, action, by, ...(run.workflow ? { workflow: run.workflow } : {}), ...(run.purpose ? { purpose: run.purpose } : {}), ...(reason ? { reason } : {}) });

const historyOf = (doc, line) => [...(doc.history ?? []), line].slice(-MAX_HISTORY);

// What this run did to each opportunity: one row per capability it resolved, and
// the staling of any it examined the subjects of and no longer derived.
export function discovered(docs, results, run) {
  const byId = new Map(docs.map((d) => [d.id, d]));
  const touched = results.map((r) => movedBy(byId.get(opportunityId(r.capability)) ?? null, r, run)).filter(Boolean);
  const unmentioned = docs.filter((d) => !results.some((r) => opportunityId(r.capability) === d.id)).map((d) => unexamined(d, run)).filter(Boolean);
  return [...touched, ...unmentioned];
}

const movedBy = (doc, r, run) => ENGINE.find((e) => e.when(doc, r, run)).apply(doc, r, run);

const ENGINE = [
  { name: "create", when: (doc, r) => !doc && r.gap && persistable(r).length > 0, apply: (doc, r, run) => created(r, run) },
  { name: "raise", when: (doc, r) => Boolean(doc) && r.gap && allowed(doc.state, "raise") && persistable(r).length > 0, apply: (doc, r, run) => ({ ...merged(doc, r, run), state: "candidate", history: historyOf(doc, entry(run, "raise", "engine")) }) },
  { name: "told", when: (doc, r, run) => isImported(doc) && r.gap && persistable(r).length > 0 && isImported(merged(doc, r, run)), apply: (doc, r) => (doc.remedy === r.remedy ? null : { ...doc, remedy: r.remedy }) },
  { name: "merge", when: (doc, r) => Boolean(doc) && r.gap && persistable(r).length > 0, apply: (doc, r, run) => merged(doc, r, run) },
  { name: "resolve", when: (doc, r) => Boolean(doc) && r.outcome === "provided" && allowed(doc.state, "resolve"), apply: (doc, r, run) => ({ ...doc, state: "resolved", resolvedBy: r.provider?.key ?? null, last: run.at, history: historyOf(doc, entry(run, "resolve", "engine")) }) },
  { name: "none", when: () => true, apply: () => null },
];

function created(r, run) {
  const needs = persistable(r).map(needOf).slice(0, MAX_NEEDS);
  return { id: opportunityId(r.capability), capability: r.capability, state: "candidate", remedy: r.remedy, needs, first: run.at, last: run.at, resolvedBy: null, decided: null, offered: null, asked: {}, history: [entry(run, "discovered", "engine")] };
}

// The needs a run did NOT examine are kept as they were; the ones it examined
// are replaced by what it derived now -- and past the bound, the needs that go
// are the ones that rest on another machine's word.
function merged(doc, r, run) {
  const kept = (doc.needs ?? []).filter((n) => !examined(n, run));
  const needs = ownFirst([...persistable(r).map(needOf), ...kept], isCarried).slice(0, MAX_NEEDS);
  return { ...reasoned(doc, needs), remedy: r.remedy, last: run.at };
}

// An `origin` says whose a gap's REASONS are (0.7.0): word for word a package's, whatever has since become of the gap.
// The first one a run here adds, drops or finds for itself makes them this machine's. Found again as they were told, off
// claims nobody here has looked at, they are still the package's, and nobody here has said anything about it.
const reasoned = ({ origin, ...doc }, needs) => ({ ...doc, needs, ...(origin && reasonsOf(doc.needs ?? []) === reasonsOf(needs) ? { origin } : {}) });

const reasonsOf = (needs) => needs.map((n) => canonicalJson(n)).sort().join("\n");

const examined = (need, run) => (run.subjects ?? []).includes(need.subject) && applies(need.context, run.context ?? {}) !== "excluded";

const unexamined = (doc, run) => without(doc, (n) => examined(n, run), entry(run, "stale", "engine"));

// One whose needs have gone, or some of them: with none left nothing implies it, and `line` says so in its history.
function without(doc, goes, line) {
  const needs = (doc.needs ?? []).filter((n) => !goes(n));
  if (needs.length === (doc.needs ?? []).length) return null;
  const left = { ...reasoned(doc, needs), last: line.at };
  return needs.length || !allowed(doc.state, "stale") ? left : { ...left, state: "stale", history: historyOf(doc, line) };
}

// A PERSON's decision, and nothing but: the engine's moves are refused here.
export function decided(doc, action, run) {
  const row = TRANSITIONS.find((t) => t.action === action && t.by === "person");
  if (!row) throw new Refused(`"${action}" is not a decision a person makes here — ${DECISIONS.join(", ")}`);
  if (!row.from.includes(doc.state)) throw new Refused(`${doc.id} is ${doc.state}; "${action}" applies only to ${row.from.join(", ")}`);
  const reason = run.reason ? quote(scrub(run.reason), 200) : null;
  return { ...doc, state: row.to, decided: { action, at: run.at, ...(reason ? { reason } : {}) }, history: historyOf(doc, entry(run, action, "person", reason)) };
}

// Surfaced to a person in this workflow: remembered by session, so the same
// session never asks twice, and a candidate becomes offered.
export function askedIn(doc, run) {
  const marks = [...(doc.asked?.[run.workflow] ?? []), ...sessionMarks(run.seenBy)].slice(-KEEP_SESSIONS);
  const asked = Object.fromEntries(Object.entries({ ...(doc.asked ?? {}), [run.workflow]: marks }).slice(-MAX_WORKFLOWS));
  const state = allowed(doc.state, "offer") ? "offered" : doc.state;
  return { ...doc, state, offered: doc.offered ?? run.at, asked, history: historyOf(doc, entry(run, state === doc.state ? "resurfaced" : "offer", "engine")) };
}

// ---- what a transfer brings (0.7.0, ADR 0066) ---------------------------------
//
// A gap another machine found is a CANDIDATE here and nothing more: no
// decision, no offer and no question asked there comes with it, and no tier
// either -- how strongly knowledge implies a need is read off the claims HERE,
// so until something here derives it, it is the weakest there is and is never
// asked about (src/knowledge/surface.mjs WEAK). `run` is { at, reason: the
// package }.

// The states nobody has settled: not a person (deferred, accepted, ignored), not
// this engine's own look at this project (resolved, stale). Another machine's
// reasons may join one of these, and nothing it says moves any other.
export const UNSETTLED = ["candidate", "offered"];

const told = (need) => ({ ...need, tier: CARRIED });

const PROVES = ["subject", ...ROLES.map((r) => r.marks).filter(Boolean)];

// What one need IS: what it proves and where. How it was derived may differ.
export const needKey = (n) => JSON.stringify([...PROVES.map((k) => n[k] ?? null), canonical(n.context)]);

// The needs one that stands here has not met, as many as it still has room for.
export const unmetBy = (doc, needs) => ((known) => needs.filter((n) => !known.has(needKey(n))).slice(0, MAX_NEEDS - known.size))(new Set(doc.needs.map(needKey)));

const unknownYet = (s, run) => ({ id: s.id, capability: s.value.capability, first: run.at, resolvedBy: null, decided: null, offered: null, asked: {} });

// Over one that is here and unfounded, what was known of it stays known: since when, and who was asked about it.
const landed = (doc, s, run) => ({ ...(doc ?? unknownYet(s, run)), state: "candidate", remedy: s.remedy, needs: s.value.needs.map(told), last: run.at, history: historyOf(doc ?? {}, entry(run, "imported", "transfer", run.reason)), origin: s.origin });

const united = (doc, s, run) => ({ ...doc, needs: [...doc.needs, ...unmetBy(doc, s.value.needs).map(told)], last: run.at, history: historyOf(doc, entry(run, "united", "transfer", run.reason)) });

// What each action a plan may hold makes of the one that stands here: a new
// one -- or one that was unfounded, and has its reasons again -- an earlier
// import brought up to date, or this machine's own with the needs it had not
// met: its state, its decision and its history untouched.
const BROUGHT = {
  add: (doc, s, run) => landed(doc, s, run),
  refresh: (doc, s, run) => ({ ...united(doc, s, run), origin: s.origin }),
  unite: (doc, s, run) => united(doc, s, run),
};

export const broughtOver = (doc, step, run) => BROUGHT[step.action](doc, step, run);

// A re-read stamps the schema it was read as, and a run what this machine would do about it today: neither says that
// anybody touched the gap.
const VOLATILE = ["schema", "remedy"];

export const revision = (doc) => revisionOf(doc, VOLATILE);

// steps: [{ id, action, value: { capability, needs }, remedy (this machine's own answer to it), origin (as it is kept
// here), before }] -> { id, after } or { id, kept }
export function bringIn(ctx, steps, run) {
  return ctx.know.transact(() => broughtIn(ctx, steps.map((s) => ({ step: s, here: ctx.know.opportunity(s.id) })), run), run.still);
}

function broughtIn(ctx, found, run) {
  const still = found.filter((x) => revision(x.here) === x.step.before && !unreadIn(ctx, x));
  const written = new Set(settle(ctx, still.map((x) => broughtOver(x.here, x.step, run))).written);
  return found.map(({ step }) => (written.has(step.id) ? { id: step.id, after: revision(ctx.know.opportunity(step.id)) } : { id: step.id, kept: MOVED }));
}

// Where one nobody can read stands there is no gap, and no place for one either.
const unreadIn = (ctx, { here, step }) => here === null && ctx.know.damagedOpportunity(step.id);

// And taken back, only while it is what that import left (src/portable.mjs).
export function takeBack(ctx, steps, still) {
  return ctx.know.transact(() => steps.map((s) => leftAlone(ctx.know.opportunity(s.id), s, VOLATILE, () => ctx.know.damagedOpportunity(s.id)) ?? putBack(ctx, s)), still);
}

function putBack(ctx, { id, image }) {
  if (image) ctx.know.saveOpportunity(image);
  if (!image) ctx.know.removeOpportunity(id);
  return { id, reverted: true };
}

// The claims a package brought are taken back after its gaps, and what its relations mean after those; and a run HERE may
// have read a gap off either meanwhile. A need that rests on what is gone (`lost`) is implied by nothing, and goes the way
// any other does. One a person decided about is theirs, and one whose reasons are another package's goes when that does.
export function unfounded(ctx, lost, run) {
  const open = () => ctx.know.opportunities().filter((d) => UNSETTLED.includes(d.state) && !isImported(d));
  return ctx.know.transact(() => settle(ctx, open().map((d) => without(d, lost, entry(run, "stale", "transfer", run.reason))).filter(Boolean)), run.still);
}

export const restsOn = (ids) => ((known) => (need) => (need.because ?? []).some((id) => known.has(id)))(new Set(ids));

// One that nothing has closed but that: nobody looked at this project and found it met, or implied by nothing here. So it
// is no word against a package that brings its reasons again.
export const isUnfounded = (doc) => doc.state === "stale" && doc.history?.at(-1)?.by === "transfer";

export const unfoundedWith = (docs, reason) => docs.filter((d) => isUnfounded(d) && d.history.at(-1).reason === reason);

// Every gap that is found, decided or brought is written here, and only this
// file calls `know.saveOpportunity` -- a test greps for it. A new opportunity
// past the bound is refused and said; a decision is never pruned.
export function settle(ctx, docs) {
  const here = ctx.know.opportunities();
  const known = new Set(here.map((d) => d.id));
  const refused = new Set(crowdedOut(here, docs.filter((d) => !known.has(d.id))));
  return { written: docs.filter((d) => !refused.has(d)).map((d) => (ctx.know.saveOpportunity(d), d.id)), refused: [...refused].map((d) => d.id) };
}

// The new ones there is no room for. What a package brings is counted beside everything there is, and what is found here
// beside what was found here and nothing else: however many gaps another machine sent, they never keep this one from
// writing down its own.
function crowdedOut(here, fresh) {
  const [ours, theirs] = [fresh.filter((d) => !isImported(d)), fresh.filter(isImported)];
  const found = here.filter((d) => !isImported(d)).length;
  return [...ours.slice(roomBeside(found)), ...theirs.slice(roomBeside(here.length + ours.length))];
}

const roomBeside = (held) => Math.max(0, MAX_OPPORTUNITIES - held);
