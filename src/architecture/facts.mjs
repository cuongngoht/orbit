// Everything the decision table reasons over, assembled in one place.
//
// Split from `ensure.mjs` for the reason src/query/triage.mjs splits `facts()`
// from `BANDS`: the table stays pure and a test can describe a stale scope or an
// unanswered capability rather than having to produce one. Nothing in the suite
// needs a clock, a disk or a commit to cover every path through the decision.
//
// What this DOES ask the tree is deliberately narrow: one `rev-parse` to know
// there is a checkout at all, and one `ls-files -s` per distinct scope the facts
// already name. It never lists the tree and never reads a file -- those are what
// a SCAN is, and whether to pay for one is the question being answered.
import { capabilityTokens, unanswered } from "./tokens.mjs";
import { STALE, factState, measure, movedScopes } from "../freshness.mjs";
import { flag, words } from "../learn/args.mjs";
import { isImported } from "../portable.mjs";

export function ensureFacts(ctx, args = []) {
  const state = ctx.arch.model();
  const all = ctx.arch.all();
  const asked = askedOf(args);
  return { ...counted(all, state), asked, forced: args.includes("--rescan"), ...judged(all, state.model, ctx.source, asked), readable: ctx.source.commit() !== null };
}

const counted = (all, state) => ({ facts: all, count: all.length, brought: all.filter(isImported).length, model: state.model, modelWhy: state.why });

// `--capability=` says it outright; `--for=` finds the proper name in a
// sentence. Both, when both are given -- somebody naming one explicitly has not
// stopped meaning the rest of what they typed.
function askedOf(args) {
  const named = (flag(args, "capability") ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  return [...new Set([...named, ...capabilityTokens(flag(args, "for") ?? words(args).join(" "))])];
}

// A capability question is answered by a CAPABILITY fact and by nothing else. A
// module that happens to share a word with the question is a coincidence, and
// letting it answer is how a token search starts sounding certain about things
// it never looked at.
function judged(all, model, source, asked) {
  const theirs = onlyTheirs(all);
  const scopes = all.length ? measure(all, { scopes: { ...theirs, ...model?.scopes } }, source) : {};
  const moved = movedScopes(scopes).filter((s) => !(scopes[s].gone && Object.hasOwn(theirs, s)));
  const caps = all.filter((f) => f.kind === "capability");
  return { scopes, moved, theirs: Object.keys(theirs), outdated: all.filter((f) => isImported(f) && describesWhatWas(f, scopes)).length, unanswered: asked.length ? unanswered(caps, asked) : [] };
}

// The paths only a package's facts cite, each with what it hashed to where they were read (0.7.0, ADR 0066). That stands
// in for a baseline this machine has none of: such a path needs no reading here for as long as it still hashes to it, and
// none at all once it is gone. Never a path a fact of this machine's own cites, which would then read as fresh against a
// hash nobody here ever saw.
function onlyTheirs(all) {
  const ours = new Set(all.filter((f) => !isImported(f)).flatMap((f) => f.scope ?? []));
  return Object.fromEntries(all.filter(isImported).flatMap((f) => (f.scope ?? []).filter((s) => !ours.has(s)).map((s) => [s, { hash: f.origin.scopes?.[s] }])));
}

const describesWhatWas = (fact, scopes) => factState(fact, scopes) === STALE || (fact.scope ?? []).some((s) => scopes[s]?.gone);
