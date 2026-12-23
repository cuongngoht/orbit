// WHAT AN IMPORT WOULD DO, decided once: every incoming record against what is here, its state, and the action the
// strategy asks its owner for. A plan writes nothing, and its id is over everything it stands on -- the package, this
// project, what was asked for, and the revision each local record had -- so an apply that arrives at another plan than
// the one a person read can say so.
//
//   planned(providers, doc, asked, key) -> { id, package, key, strategy, rows }
//     asked   { strategy, only, ... } and whatever else was asked for, which its owner's select() reads
//     a row   { category, id, label, state, says, action, why, before, ... what its owner added }
//
// The states are one record's (src/portable.mjs STATES); what follows from one is the strategy's row, and whether it can
// be done is the owner's. Nothing here tests a category or a strategy by name.
import { canonicalJson, short } from "../hash.mjs";
import { listed, stateRow } from "../portable.mjs";
import { refused } from "./guard.mjs";
import { brokenBy, chosenBy } from "./providers.mjs";
import { strategyRow } from "./vocab.mjs";

export function planned(providers, doc, asked, key) {
  readable(providers, doc, asked.only);
  const plan = { package: doc.packageId, file: doc.integrity.fileDigest, key, strategy: asked.strategy, rows: weighedAll(providers, doc, asked) };
  return { id: planIdOf(plan, asked), ...plan };
}

function weighedAll(providers, doc, asked) {
  const found = chosenBy(providers, asked.only).map((p) => ({ provider: p, rows: rowsOf(p, doc, asked) }));
  const known = new Set(found.flatMap(({ provider, rows }) => rows.filter(arrives).map((r) => named(provider.category, r.id))));
  return found.flatMap(({ provider, rows }) => rows.map((r) => decided(provider, linked(r, providers, known), strategyRow(asked.strategy))));
}

const named = (category, id) => `${category}\u0000${id}`;

// What a package holds that this engine has no owner for: a category it does not know, or one written in a schema its
// owner does not read. Nothing is converted and nothing is guessed at. A category nobody asked for is not asked about,
// so the part of a newer package this engine does read can still be imported by name.
export function strangeTo(providers, doc) {
  const reads = Object.fromEntries(providers.map((p) => [p.category, p.schemaVersion]));
  return Object.entries(doc.categories).filter(([name, c]) => reads[name] !== c.schemaVersion).map(([name, c]) => ({ category: name, schemaVersion: c.schemaVersion, reads: reads[name] ?? null }));
}

function readable(providers, doc, only) {
  const chosen = chosenBy(providers, only).map((p) => p.category);
  const strange = strangeTo(providers, doc).filter((s) => !only || chosen.includes(s.category));
  if (strange.length) throw refused("SCHEMA_UNSUPPORTED", `this engine does not read what the package holds: ${strange.map((s) => (s.reads === null ? `${s.category} is a category it does not have` : `${s.category} is schema ${s.schemaVersion}, and it reads ${s.reads}`)).join("; ")}. Ask for the rest by name, with --only`);
}

// A plan is another plan when anything it was decided from is: which file, which project, what was asked, and for every
// record its state, what would be done, and what stood here.
const planIdOf = (p, asked) => `pln-${short(canonicalJson([p.file, p.key, asked, p.rows.map((r) => [r.category, r.id, r.state, r.action, r.before])]), 12)}`;

// ---- one record --------------------------------------------------------------------------------------------------

// An entry that breaks a rule is INVALID, and its owner is never asked to compare it: what it holds is not what its
// owner writes, so nothing its owner would read off it means anything.
function rowsOf(provider, doc, asked) {
  const judged = provider.select(doc.categories[provider.category]?.entries ?? [], asked).map((e) => ({ e, broken: brokenBy(provider, e) }));
  const rows = new Map(provider.compare(judged.filter((j) => !j.broken).map((j) => j.e), doc).map((r) => [r.id, r]));
  return judged.map(({ e, broken }) => ({ category: provider.category, entry: e, ...(broken ? { id: e.id, state: "INVALID", says: broken.says, before: null, label: null } : { label: provider.label(e.value), ...rows.get(e.id) }) }));
}

// Whether a record will be here once this import is done: it already is, or a strategy may write it.
const arrives = (row) => ((state) => state.settled || state.writes)(stateRow(row.state));

// What a record names that will not be here afterwards. Said, and never a reason to leave it out: a fact about a part
// nobody described is still a fact, and the part is what the reader goes looking for.
function linked(row, providers, known) {
  if (!stateRow(row.state).writes) return row;
  const missing = providers.find((p) => p.category === row.category).needs(row.entry.value).filter((n) => n.kind === "record" && !present(n, providers, known));
  return missing.length ? { ...row, state: "MISSING_DEPENDENCY", says: `it names ${listed(missing.map((n) => n.name))}, which neither this package nor this project describes; ${row.says}` } : row;
}

const present = (need, providers, known) => known.has(named(need.category, need.id)) || (providers.find((p) => p.category === need.category)?.has(need.id) ?? true);

// The first action the strategy asks for that its owner takes; when it takes none, why the last was refused.
function decided(provider, row, strategy) {
  const asked = (strategy.does[row.state] ?? []).map((action) => ({ action, why: provider.plan(row, action) }));
  const taken = asked.find((a) => a.why === null);
  return { ...row, action: taken?.action ?? null, why: taken ? null : asked.at(-1)?.why ?? null };
}

// The rooms this plan would overfill, each with the most it takes and what it holds: said on the preview, and refused
// before any of it is written. Half an import is worse than none.
export const overfull = (providers, plan) => providers.filter((p) => p.bound).map((p) => ({ category: p.category, title: p.title, ...p.bound(), adds: plan.rows.filter((r) => r.category === p.category && r.action && r.before === null).length })).filter((x) => x.held + x.adds > x.most);

// What each written row hands its owner, and what the owner needs beside it.
export const stepsOf = (rows) => rows.filter((r) => r.action).map((r) => ({ ...r, value: r.entry.value, origin: r.entry.origin }));
