// WHAT NEEDS WHAT among the records of a transfer (0.7.0, ADR 0066): which others a request brings along, what the machine
// they go to has to provide by itself, and which of them wait for each other. Pure, and it knows no category.
//
// An owner says what its record needs and what it offers, in words, and the words are the whole join: a record is never
// compared with another record, so this costs what is SAID and never the square of how many there are.
//
//   record      another record, by its category and id -- which every record offers of itself
//   capability  whatever says it provides it
//   subject     whatever describes the thing a claim is about, or the thing that is a part of. Advice and never a
//               dependency: two owners name one thing in their own ways, so this only ever brings a description along
//   evidence    a file of the repository, which no package holds: the checkout a record arrives in answers for it
//
//   graphOf([{ provider, entries }]) -> graph
//   widened(asked, whole)            what was asked for, and everything of the whole that it needs
//   requiresOf(graph)                [{ capability, by, count }] nothing among them provides
//   circlesOf(graph)                 [[{ category, id }]] that wait for each other
//   namersOf(graph, { category, id })  [{ category, id }] among them that name that record, whether or not it is there
import { leastFirst } from "../portable.mjs";
import { identifierTokens } from "../tokens.mjs";

const word = (...parts) => parts.join("\u0000");

const byWord = leastFirst((x) => x);

const beginnings = (tokens) => tokens.map((_, i) => tokens.slice(0, i + 1).join(" "));

// `binds` is a need something has to meet, and what `advice` finds is only worth having beside it.
const KINDS = {
  record: { binds: true, asks: (n) => [word("record", n.category, n.id)] },
  capability: { binds: true, asks: (n) => [word("capability", n.id)], offers: (o) => word("capability", o.id) },
  subject: { binds: false, asks: (n) => beginnings(identifierTokens(n.id)).map((w) => word("subject", w)), offers: (o) => word("subject", identifierTokens(o.id).join(" ")) },
  evidence: { binds: false, asks: () => [] },
};

// ---- the graph ---------------------------------------------------------------------------------------------------

const keyOf = (category, id) => word("node", category, id);

const nodeOf = (provider, entry) => ({ key: keyOf(provider.category, entry.id), category: provider.category, id: entry.id, needs: provider.needs(entry.value), offers: [word("record", provider.category, entry.id), ...(provider.offers?.(entry.value) ?? []).map((o) => KINDS[o.kind].offers(o))] });

const asksOf = (node, all) => node.needs.filter((n) => all || KINDS[n.kind].binds).flatMap((n) => KINDS[n.kind].asks(n));

export function graphOf(parts) {
  const nodes = parts.flatMap(({ provider, entries }) => entries.map((entry) => nodeOf(provider, entry)));
  return { nodes: new Map(nodes.map((n) => [n.key, n])), offered: indexed(nodes, (n) => n.offers), asked: indexed(nodes, (n) => asksOf(n, false)) };
}

function indexed(nodes, wordsOf) {
  const index = new Map();
  for (const node of nodes) for (const w of wordsOf(node)) (index.get(w) ?? index.set(w, []).get(w)).push(node.key);
  return index;
}

// ---- what a request brings along -----------------------------------------------------------------------------------

// `asked` and `whole` are both [{ provider, entries }]. A record that was asked for is the one that was asked for, whatever
// else of the whole goes by its id: a version somebody named is never swapped for another on the way.
export function widened(asked, whole) {
  const mine = new Map(asked.map((a) => [a.provider.category, new Map(a.entries.map((e) => [e.id, e]))]));
  const parts = whole.map(({ provider, entries }) => ({ provider, entries: over(mine.get(provider.category), entries) }));
  const reached = reachedFrom(graphOf(parts), asked.flatMap((a) => a.entries.map((e) => keyOf(a.provider.category, e.id))));
  return parts.map(({ provider, entries }) => ({ provider, entries: entries.filter((e) => reached.has(keyOf(provider.category, e.id))) }));
}

const over = (mine = new Map(), entries) => [...mine.values(), ...entries.filter((e) => !mine.has(e.id))].sort(leastFirst((e) => e.id));

// Each word is followed once, however many ask it.
function reachedFrom(graph, keys) {
  const at = { seen: new Set(keys), followed: new Set(), left: [...keys] };
  while (at.left.length) followed(graph, at, graph.nodes.get(at.left.pop()));
  return at.seen;
}

function followed(graph, at, node) {
  for (const w of asksOf(node, true).filter((x) => !at.followed.has(x))) follow(graph, at, w);
}

function follow(graph, at, w) {
  at.followed.add(w);
  for (const key of (graph.offered.get(w) ?? []).filter((k) => !at.seen.has(k))) at.left.push(at.seen.add(key) && key);
}

// ---- what the other machine has to bring ---------------------------------------------------------------------------

// The capabilities these records need and none of them offers: how many ask for each, and in which categories. What is
// optional is nobody's to provide.
export function requiresOf(graph) {
  const rows = new Map();
  for (const node of graph.nodes.values()) for (const n of node.needs.filter((x) => x.kind === "capability" && !x.optional && !graph.offered.has(word("capability", x.id)))) counted(rows, n.id, node.category);
  return [...rows].map(([capability, r]) => ({ capability, by: [...r.by].sort(byWord), count: r.count })).sort(leastFirst((r) => r.capability));
}

function counted(rows, capability, category) {
  const row = rows.get(capability) ?? rows.set(capability, { by: new Set(), count: 0 }).get(capability);
  row.by.add(category);
  row.count += 1;
}

// ---- who speaks of one ----------------------------------------------------------------------------------------------

export const namersOf = (graph, { category, id }) => recordsIn(graph, graph.asked.get(word("record", category, id)) ?? []);

// ---- which wait for each other --------------------------------------------------------------------------------------
//
// The records and the words between them, walked twice: once along what is needed, and once back again in the order the
// first walk left them, among only what that walk reached -- a word nobody asks for leads nowhere. What the second walk
// reaches in one go are things that each reach the other. Both walks keep their own list of what is left, because how
// long a chain a package holds is its writer's choice.
export function circlesOf(graph) {
  const order = [];
  const reached = new Set();
  for (const key of graph.nodes.keys()) walked(key, (v) => onwards(graph, v), reached, (v) => order.push(v));
  return togetherIn(graph, order.reverse(), reached).filter((group) => group.length > 1).map((group) => recordsIn(graph, group));
}

const recordsIn = (graph, group) => group.map((v) => graph.nodes.get(v)).filter(Boolean).map(({ category, id }) => ({ category, id })).sort(leastFirst((x) => word(x.category, x.id)));

function togetherIn(graph, order, reached) {
  const seen = new Set();
  return order.map((from) => ((group) => (walked(from, (v) => backwards(graph, v).filter((x) => reached.has(x)), seen, (v) => group.push(v)), group))([]));
}

const onwards = (graph, v) => (graph.nodes.has(v) ? asksOf(graph.nodes.get(v), false) : graph.offered.get(v) ?? []);

const backwards = (graph, v) => graph.nodes.get(v)?.offers ?? graph.asked.get(v) ?? [];

function walked(from, nextOf, seen, leave) {
  const left = [{ at: from, done: false }];
  while (left.length) stepped(left, left.pop(), { nextOf, seen, leave });
}

function stepped(left, { at, done }, w) {
  if (done) return w.leave(at);
  if (w.seen.has(at)) return;
  w.seen.add(at);
  left.push({ at, done: true });
  for (const next of w.nextOf(at)) if (!w.seen.has(next)) left.push({ at: next, done: false });
}
