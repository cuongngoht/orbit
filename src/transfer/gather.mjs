// What leaves: the records a request means, each held to every rule a package is held to when it arrives
// (src/transfer/providers.mjs). One that would be refused there stays behind here -- counted, and said by its reason,
// never by its value.
//
//   gathered(providers, asked, names) -> { categories, requires, circles, excluded: [{ category, id, reason }], heldBack,
//                                          named }
//     names(value)   does it name a machine it was learned on, a folder there or its user (src/transfer/guard.mjs
//                    namesThisMachine)
//     requires       the capabilities these records need and none of them provides: the other machine's to bring
//     circles        the ones that wait for each other
//     heldBack       [{ capability, id, reason }]: a record here that provides one of `requires`, and why it stays
//     named          [{ category, id, by: [{ category, id }] }]: a record that was asked to stay, and what leaves and still
//                    speaks of it
//
// With `asked.dependencies`, everything the records need comes along, whatever category it is kept in
// (src/transfer/graph.mjs) -- held to the same rules, and only while it is one that may leave at all. A record named in
// `asked.except` is not one: it stays, whatever else needs it.
import { byId, listed, remembered } from "../portable.mjs";
import { circlesOf, graphOf, namersOf, requiresOf, widened } from "./graph.mjs";
import { refused } from "./guard.mjs";
import { entryOf } from "./package.mjs";
import { brokenBy, chosenBy } from "./providers.mjs";
import { EXCLUSIONS, TRANSFER } from "./vocab.mjs";

export function gathered(providers, asked, names) {
  const kept = remembered((provider) => ({ provider, rows: provider.list(asked), judged: remembered((row) => judgedOne(provider, row, names)) }));
  const back = keptBack(asked, () => providers.flatMap((p) => kept(p).rows.map(({ id }) => ({ category: p.category, id }))));
  const chosen = chosenBy(providers, asked.only).map((p) => partOf(kept(p), asked));
  const whole = asked.dependencies ? providers.map((p) => partOf(kept(p), { ...asked, ...EVERYTHING })) : chosen;
  return { ...joined(asked.dependencies ? together(chosen, whole) : chosen, { whole, back }), excluded: chosen.flatMap((x) => x.excluded.map(({ category, id, reason }) => ({ category, id, reason }))) };
}

// The records somebody named to stay. A name that is no record's is refused: passed over in silence, it would send the very
// one it was meant for.
function keptBack({ except = [] }, rows) {
  const names = new Set(except);
  const back = names.size ? rows().filter((r) => names.has(r.id)) : [];
  const unknown = except.filter(((found) => (id) => !found.has(id))(new Set(back.map((r) => r.id))));
  if (!unknown.length) return back;
  throw refused("RECORD_UNKNOWN", `there is no record called ${listed(unknown.map((id) => (NAMED.test(id) ? id : "that")))} here, and nothing was written — \`${TRANSFER} list --only=knowledge\` names every record of a category`);
}

const NAMED = /^[a-z0-9][a-z0-9._-]{0,127}$/;

const staying = ({ except = [] }) => ((names) => (j) => (names.has(j.id) ? { ...j, reason: j.reason ?? "left-out" } : j))(new Set(except));

function joined(parts, { whole, back }) {
  const graph = graphOf(parts);
  const requires = requiresOf(graph);
  const named = back.map((r) => ({ ...r, by: namersOf(graph, r) })).filter((r) => r.by.length > 0);
  return { categories: Object.fromEntries(parts.map((x) => [x.provider.category, categoryOf(x)])), requires, circles: circlesOf(graph), heldBack: heldBackIn(whole, requires), named };
}

const EVERYTHING = { only: null, skills: null, provides: null };

const categoryOf = ({ provider, entries }) => ({ schemaVersion: provider.schemaVersion, meta: provider.meta?.() ?? {}, entries });

// A category nobody asked for is there only while something in it was needed.
const together = (chosen, whole) => widened(chosen, whole).filter((x) => x.entries.length > 0 || chosen.some((c) => c.provider === x.provider));

// The rows a request means, in the order their owner lists them. Of two that go by one id, the first is the one that goes.
function partOf({ provider, rows, judged }, asked) {
  const seen = new Set();
  const all = provider.select(rows, asked).map(judged).map(staying(asked)).map((j) => (j.entry && seen.has(j.entry.id) ? { ...j, reason: "repeated" } : (seen.add(j.entry?.id), j)));
  return { provider, entries: all.filter((j) => !j.reason).map((j) => j.entry).sort(byId), excluded: all.filter((j) => j.reason).map((j) => ({ category: provider.category, ...j })) };
}

function judgedOne(provider, row, names) {
  if (row.reason) return { id: row.id, reason: row.reason, row };
  const entry = (({ id, value, origin }) => entryOf(id, value, origin))(provider.serialize(row));
  return { id: row.id, entry, reason: brokenBy(provider, entry, names)?.reason ?? null, row };
}

// ---- what stays, and what it would have been good for ---------------------------------------------------------------

function heldBackIn(whole, requires) {
  const wanted = new Set(requires.map((r) => r.capability));
  return whole.flatMap(({ provider, excluded }) => excluded.flatMap((x) => offeredBy(provider, x.row).filter((cap) => wanted.has(cap)).map((capability) => ({ capability, category: x.category, id: x.id, reason: x.reason }))));
}

// A record that stays may be one its owner cannot even read: then nothing says what it was good for.
function offeredBy(provider, row) {
  try { return (provider.offers?.(provider.serialize(row).value) ?? []).filter((o) => o.kind === "capability").map((o) => o.id); }
  catch { return []; }
}

// How many stayed behind for each reason, for the manifest: a count and a word, never which.
export function excludedCounts(excluded) {
  const counts = excluded.reduce((m, x) => m.set(`${x.category}\u0000${x.reason}`, (m.get(`${x.category}\u0000${x.reason}`) ?? 0) + 1), new Map());
  return [...counts].map(([key, count]) => ({ category: key.split("\u0000")[0], reason: key.split("\u0000")[1], count })).sort((a, b) => (`${a.category} ${a.reason}` < `${b.category} ${b.reason}` ? -1 : 1));
}

export const reasonSays = (provider, reason) => provider?.reasons?.[reason] ?? EXCLUSIONS[reason] ?? reason;
