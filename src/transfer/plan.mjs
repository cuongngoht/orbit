// WHAT AN IMPORT WOULD DO, decided once: every incoming record against what is here, its state, and the action the
// strategy asks its owner for. A plan writes nothing, and its id is over everything it stands on -- the package, this
// project, what was asked for, and the revision each local record had -- so an apply that arrives at another plan than
// the one a person read can say so.
//
//   planned(providers, doc, asked, key) -> { id, package, key, strategy, rows, circles }
//     asked   { strategy, only, dependencies, reuse, ... } and whatever else was asked for, which its owner's select() reads
//     a row   { category, id, label, state, says, action, why, before, ... what its owner added }
//
// The states are one record's (src/portable.mjs STATES); what follows from one is the strategy's row, and whether it can
// be done is the owner's. Nothing here tests a category or a strategy by name.
import { canonicalJson, short } from "../hash.mjs";
import { leastFirst, listed, remembered, stateRow } from "../portable.mjs";
import { circlesOf, graphOf, widened } from "./graph.mjs";
import { refused } from "./guard.mjs";
import { brokenBy, chosenBy } from "./providers.mjs";
import { strategyRow } from "./vocab.mjs";

export function planned(providers, doc, asked, key) {
  readable(providers, doc, asked.only);
  const parts = asked.dependencies ? withNeeds(providers, doc, asked) : askedFor(providers, doc, asked);
  const plan = { package: doc.packageId, file: doc.integrity.fileDigest, key, strategy: asked.strategy, rows: weighedAll(providers, doc, asked, parts) };
  return { id: planIdOf(plan, asked), ...plan, circles: circlesOf(graphOf(wholeOf(parts))) };
}

function weighedAll(providers, doc, asked, parts) {
  const found = parts.map((part) => ({ provider: part.provider, rows: rowsOf(part, doc) }));
  const w = { providers, held: heldIn(doc), known: new Set(found.flatMap(({ provider, rows }) => rows.filter(arrives).map((r) => named(provider.category, r.id)))) };
  return found.flatMap(({ provider, rows }) => rows.map((r) => decided(provider, linked(provider, r, w), asked)));
}

const named = (category, id) => `${category}\u0000${id}`;

const heldIn = (doc) => new Set(Object.entries(doc.categories).flatMap(([name, c]) => c.entries.map((e) => named(name, e.id))));

// ---- which records -------------------------------------------------------------------------------------------------
//
// [{ provider, judged: [{ e, broken }] }]: what was asked for, each entry held to its owner's rules first -- and, with
// what they need, everything else of the package that is whole and that this import may bring. One that crosses from
// another project by being asked for brings only what belongs to no project, whatever it needs.
const judges = () => remembered((provider) => remembered((e) => ({ e, broken: brokenBy(provider, e) })));

const entriesOf = (doc, provider) => doc.categories[provider.category]?.entries ?? [];

const askedFor = (providers, doc, asked, judge = judges()) => chosenBy(providers, asked.only).map((provider) => ({ provider, judged: provider.select(entriesOf(doc, provider), asked).map(judge(provider)) }));

const wholeOf = (parts) => parts.map(({ provider, judged }) => ({ provider, entries: judged.filter((j) => !j.broken).map((j) => j.e) }));

const mayCome = (providers, doc, asked) => ((strange) => providers.filter((p) => !strange.has(p.category) && (!asked.reuse || p.projectFree === true)))(new Set(strangeTo(providers, doc).map((s) => s.category)));

function withNeeds(providers, doc, asked) {
  const judge = judges();
  const mine = askedFor(providers, doc, asked, judge);
  const all = mayCome(providers, doc, asked).map((provider) => ({ provider, judged: entriesOf(doc, provider).map(judge(provider)) }));
  const broken = new Map(mine.map((m) => [m.provider, m.judged.filter((j) => j.broken)]));
  return widened(wholeOf(mine), wholeOf(all)).map(({ provider, entries }) => ({ provider, judged: [...entries.map((e) => ({ e, broken: null })), ...(broken.get(provider) ?? [])].sort(leastFirst((j) => j.e.id)) }));
}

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
function rowsOf({ provider, judged }, doc) {
  const rows = new Map(provider.compare(judged.filter((j) => !j.broken).map((j) => j.e), doc).map((r) => [r.id, r]));
  return judged.map(({ e, broken }) => ({ category: provider.category, entry: e, ...(broken ? { id: e.id, state: "INVALID", says: broken.says, before: null, label: null } : { label: provider.label(e.value), ...rows.get(e.id) }) }));
}

// Whether a record will be here once this import is done: it already is, or a strategy may write it.
const arrives = (row) => ((state) => state.settled || state.writes)(stateRow(row.state));

// What a record names that will not be here afterwards. Said, and never a reason to leave it out: a fact about a part
// nobody described is still a fact, and the part is what the reader goes looking for. One the package does describe, and
// nobody asked for, is a word away.
function linked(provider, row, w) {
  if (!stateRow(row.state).writes) return row;
  const missing = provider.needs(row.entry.value).filter((n) => n.kind === "record" && !present(n, w));
  return missing.length ? { ...row, state: "MISSING_DEPENDENCY", says: `${ABSENT.map((a) => a.says(missing.filter((n) => a.when(n, w)))).filter(Boolean).join("; ")}; ${row.says}` } : row;
}

const inPackage = (n, w) => w.held.has(named(n.category, n.id));

const ABSENT = [
  { when: inPackage, says: (needs) => (needs.length ? `it names ${listed(needs.map((n) => n.name))}, which this package holds and this import does not bring (--with-dependencies does, where it can)` : null) },
  { when: (n, w) => !inPackage(n, w), says: (needs) => (needs.length ? `it names ${listed(needs.map((n) => n.name))}, which neither this package nor this project describes` : null) },
];

const present = (need, { providers, known }) => known.has(named(need.category, need.id)) || (providers.find((p) => p.category === need.category)?.has(need.id) ?? true);

// The first action the strategy asks for that its owner takes; when it takes none, why the last was refused.
function decided(provider, row, asked) {
  const answers = (strategyRow(asked.strategy).does[row.state] ?? []).map((action) => ({ action, why: provider.plan(row, action, asked) }));
  const taken = answers.find((a) => a.why === null);
  return { ...row, action: taken?.action ?? null, why: taken ? null : answers.at(-1)?.why ?? null };
}

// The rooms this plan would overfill, each with the most it takes and what it holds: said on the preview, and refused
// before any of it is written. Half an import is worse than none.
export const overfull = (providers, plan) => providers.filter((p) => p.bound).map((p) => ({ category: p.category, title: p.title, ...p.bound(), adds: plan.rows.filter((r) => r.category === p.category && r.action && r.before === null).length })).filter((x) => x.held + x.adds > x.most);

// How many of what, one row per category in the order they are brought: every state counted, and how many are to be written.
export const talliedBy = (rows) => [...new Set(rows.map((r) => r.category))].map((category) => ((mine) => ({ category, incoming: mine.length, states: statesIn(mine), acts: mine.filter((r) => r.action).length }))(rows.filter((r) => r.category === category)));

const statesIn = (rows) => rows.reduce((counts, r) => ({ ...counts, [r.state]: (counts[r.state] ?? 0) + 1 }), {});

// WHAT A READER IS TOLD OF, record by record: what is to be written, and then what is not, although nothing here says it.
// One that is simply here already is a number. Of those nothing is done about, some are for somebody to look at, and the
// others were passed over because what is here stands -- which is said, or it would look as if they were here.
export const toldOf = (rows) => [...rows.filter((r) => r.action), ...left(rows).filter((r) => stateRow(r.state).differs)];

const left = (rows) => rows.filter((r) => !r.action);

export const forReview = (rows) => left(rows).filter((r) => !stateRow(r.state).settled);

export const passedOver = (rows) => left(rows).filter((r) => ((state) => state.settled && state.differs)(stateRow(r.state)));
