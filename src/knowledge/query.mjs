// What project knowledge says about a TASK -- queried, bounded, and never a dump.
//
// Pure: claims in (stored, an organisation's declared ones, and this
// invocation's host-memory ones), a question in, answers out. The question is
// `ask = { tokens, subjects, context, near }`: the words the task used, the
// concept ids it names outright, the context it is asked in, and the scopes the
// session is working in.
//
// Every claim is GRADED against the context (src/knowledge/applies.mjs), ranked
// by AUTHORITY (derived, with freshness measured now), and scored for how
// directly the task touches it. Then claims about one (subject, relation) are
// settled into ONE answer by the WINNER table -- and this is where rivals are
// decided, at read time, never written into anybody's support:
//
//   unknown    nothing holds here (only claims conditional on something the
//              question did not say) -- said as UNKNOWN, with the condition
//   many       the relation does not compete: every holder is an answer
//   known      one object among the strongest holders -- or one holder whose
//              context NESTS every other strongest holder's
//   ambiguous  anything else: two answers nobody can rank. UNKNOWN, not a coin
//
// Support and recency only order what is shown; they never pick a winner.
//
// What a package brought is asked about beside all this, never through it: this
// machine's own claims are chosen, settled and ordered as though nothing had
// been brought, and what was comes after them -- so it fills what is left of a
// list, and the answers that were there before are the answers still.
//
// However many claims speak to one question, it is looked through a fixed
// number of times: one subject and relation may hold as many as the room does.
import { factState, measure } from "../freshness.mjs";
import { groupedBy } from "../grouped.mjs";
import { isImported } from "../portable.mjs";
import { tokens } from "../tokens.mjs";
import { applies, merged, narrower, unmet } from "./applies.mjs";
import { aboutOf, watched } from "./model.mjs";
import { AUTHORITY, authorityOf, competes, isCarried, rankOf, roleRow } from "./vocab.mjs";
import { interpretersOf, relationOf } from "./vocabulary.mjs";

export const LIMIT = 7;
export const MAX_HOPS = 12;

const SUBJECT = 3;
const OBJECT = 2;
const NEAR = 2;
const WORD = 1;

// Freshness as the tree measures it NOW: one fingerprint call for every scope
// the claims watch. A claim that watches nothing (a host's hint, a
// declaration) is `unknown`, which is the truth about it.
export function measured(ctx, claims) {
  const scopes = measure(claims.map((c) => ({ scope: watched(c) })), ctx.know.model().model, ctx.source);
  return Object.fromEntries(claims.map((c) => [c.id, watched(c).length ? factState({ scope: watched(c), origin: c.origin }, scopes) : "unknown"]));
}

export function graded(claims, ask, parts, status = {}) {
  return claims.map((claim) => rowOf(claim, ask, parts, status[claim.id] ?? claim.status));
}

function rowOf(claim, ask, parts, measuredStatus) {
  const relation = relationOf(parts, claim.relation);
  const tier = authorityOf({ ...claim, measured: measuredStatus });
  return { claim, relation, measured: measuredStatus, grade: applies(claim.context, ask.context), tier: tier.tier, binding: tier.binding, minScore: tier.minScore, score: scoreOf(claim, ask) };
}

// A concept is NAMED when every token of its id is among the task's -- so
// "…the ledger entries…" names neither `acme.ledger` nor anything else by
// accident -- or when the task names its id outright.
export const namedBy = (id, ask) => (ask.subjects ?? []).includes(id) || fullyIn(tokens(id), ask.tokens ?? []);

const fullyIn = (want, asked) => want.length > 0 && want.every((t) => asked.includes(t));

const scoreOf = (claim, ask) => (namedBy(claim.subject, ask) ? SUBJECT : 0) + (namedBy(claim.object, ask) ? OBJECT : 0) + nearness(claim, ask.near ?? []) * NEAR + words(claim, ask.tokens ?? []) * WORD;

const words = (claim, asked) => [...tokens(claim.relation), ...Object.values(claim.context ?? {}).flatMap(tokens)].filter((t) => asked.includes(t)).length;

const nearness = (claim, near) => watched(claim).filter((s) => near.some((n) => inside(n, s) || inside(s, n))).length;

const inside = (a, b) => a === b || a.startsWith(`${b}/`);

// One hop out from what the task names: the objects of its claims become
// subjects worth answering too, so "the operation" brings "what it results in"
// along -- bounded, and never further.
export function widened(claims, ask) {
  const hop = [...new Set(claims.filter((c) => namedBy(c.subject, ask)).map((c) => c.object))].slice(0, MAX_HOPS);
  return { ...ask, subjects: [...new Set([...(ask.subjects ?? []), ...hop])] };
}

// With a task, each tier's own threshold decides; with none, only what binds.
const shown = (row, asked) => row.grade !== "excluded" && (asked ? row.score >= row.minScore : row.binding);

const asking = (ask) => Boolean((ask.tokens ?? []).length || (ask.subjects ?? []).length || (ask.near ?? []).length);

export function answers(rows, ask) {
  const relevant = rows.filter((r) => shown(r, asking(ask)));
  return settle(relevant, ask.context ?? {}).sort(byWeight);
}

// Every row, settled per (subject, relation) -- with NO relevance filter: a
// derivation follows what holds, whether or not the task's words named it.
export const settle = (rows, context = {}) => [...groupedBy(rows, (r) => `${r.claim.subject}\u0000${r.claim.relation}`).values()].map((g) => settledGroup(g, context));

// The strongest rung any of them stands on, as AUTHORITY orders them.
const rungOf = (rows) => rows.reduce((top, r) => Math.min(top, rankOf(r.tier)), AUTHORITY.length);

const best = (holding) => ((top) => holding.filter((r) => rankOf(r.tier) === top))(rungOf(holding));

const objectsOf = (rows) => [...new Set(rows.map((r) => r.claim.object))];

// The one strongest holder whose context nests every other's -- or null. Looked for among the PLACES they hold in, which
// are as few as the question's own dimensions make: one that holds two objects has no winner in it, and one that holds a
// single object wins over another that holds the same one, or that its context nests.
function nestedWinner(rows) {
  const places = [...groupedBy(rows, (r) => JSON.stringify(r.claim.context)).values()].map((held) => ({ first: held[0], objects: objectsOf(held) }));
  const winners = places.filter((p) => p.objects.length === 1 && places.every((o) => o === p || yields(o, p))).map((p) => p.first);
  return objectsOf(winners).length === 1 ? winners[0] : null;
}

const yields = (o, p) => (o.objects.length === 1 && o.objects[0] === p.objects[0]) || narrower(p.first.claim.context, o.first.claim.context);

const WINNER = [
  { status: "unknown", when: (g) => !g.holding.length, prevails: () => [] },
  { status: "many", when: (g) => !competes(g.relation.cardinality), prevails: (g) => g.holding },
  { status: "known", when: (g) => objectsOf(best(g.holding)).length === 1, prevails: (g) => best(g.holding) },
  { status: "known", when: (g) => nestedWinner(best(g.holding)) !== null, prevails: (g) => [nestedWinner(best(g.holding))] },
  { status: "ambiguous", when: () => true, prevails: () => [] },
];

function settledGroup(rows, context) {
  const g = { rows, relation: rows[0].relation, holding: rows.filter((r) => r.grade === "holds") };
  const row = WINNER.find((w) => w.when(g));
  const prevails = row.prevails(g);
  const sides = { prevails, rivals: besides(g.holding, prevails), conditional: rows.filter((r) => r.grade === "conditional").map((r) => ({ ...r, unmet: unmet(r.claim.context, context) })) };
  return { subject: rows[0].claim.subject, relation: g.relation, role: roleRow(g.relation.role), status: row.status, rows, ...sides, rung: rungOf(Object.values(sides).flat()), score: weighty(rows).reduce((most, r) => Math.max(most, r.score), 0) };
}

const besides = (holding, prevails) => ((won) => holding.filter((r) => !won.has(r.claim.object)))(new Set(objectsOf(prevails)));

// How directly a task touches an answer is how directly it touches what is said HERE, where anything is.
const weighty = (rows) => ((own) => (own.length ? own : rows))(rows.filter((r) => !isCarried(r)));

const byWeight = (a, b) => a.rung - b.rung || b.score - a.score || (a.subject < b.subject ? -1 : a.subject > b.subject ? 1 : 0);

// Everything a question needs, in one call: widen, grade, settle, bound.
export function query(claims, ask, parts, status = {}) {
  const all = answers(askedOf(claims, ask).flatMap((x) => graded(x.claims, x.ask, parts, status)), ask);
  return { answers: all.slice(0, ask.limit ?? LIMIT), total: all.length, uninterpreted: uninterpretedOf(claims, parts) };
}

// This machine's own claims, asked as far as they lead themselves; then what a package brought, as far as either does.
function askedOf(claims, ask) {
  const own = claims.filter((c) => !isImported(c));
  const brought = claims.filter(isImported);
  return [{ claims: own, ask: widened(own, ask) }, { claims: brought, ask: widened([...own, ...brought], ask) }];
}

// Relations in use that nothing here understands: kept and shown, never
// guessed at -- the list an extension author would start from.
const uninterpretedOf = (claims, parts) => [...new Set(claims.map((c) => c.relation))].filter((id) => !relationOf(parts, id).role && !interpretersOf(parts, id).length).sort();

// Rivals of ONE claim -- another object for the same subject and relation in
// the SAME context, when that relation competes. Said by `record`, never stored.
export const rivalsOf = (claims, claim, parts) => (competes(relationOf(parts, claim.relation).cardinality) ? about(claims, claim).filter((c) => c.object !== claim.object) : []);

const about = (claims, claim) => ((key) => claims.filter((c) => c.subject === claim.subject && aboutOf(c) === key))(aboutOf(claim));

// Two of these claims, all of one relation, that name different objects for one subject and can both hold in one place --
// or null. Side by side while the relation holds many, they are rivals the moment something says it holds one.
export const sideBySide = (claims) => firstFrom(groupedBy(claims, (c) => c.subject).values(), pairIn);

function firstFrom(list, look) {
  for (const x of list) {
    const found = look(x);
    if (found) return found;
  }
  return null;
}

function pairIn(claims) {
  if (new Set(claims.map((c) => c.object)).size < 2) return null;
  const parting = partingOf(claims);
  return parting ? firstFrom(groupedBy(claims, (c) => c.context[parting]).values(), pairIn) : firstFrom(claims, (a) => beside(a, claims));
}

// A dimension every one of them names, and not all alike: two on different sides of it never hold in one place, so each
// side is looked through by itself.
const partingOf = (claims) => Object.keys(claims[0].context ?? {}).find((k) => claims.every((c) => k in (c.context ?? {})) && new Set(claims.map((c) => c.context[k])).size > 1);

const beside = (a, claims) => ((b) => (b ? [a, b] : null))(claims.find((c) => c.object !== a.object && merged(a.context, c.context)));
