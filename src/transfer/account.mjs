// WHAT A TRANSFER CAME TO, read back off what it left (0.7.0, ADR 0066): its journal, the plan it was made from, and what
// the owners say of the records that stand. `import --apply` ends with it, `status` answers it later and a rollback reports
// it, so no two of them can tell one story in two ways.
//
//   historyOf(t)               every transfer of this project, in the order they were begun
//   transfersOf(t, packageId)  those of one very package, the latest first
//   accountOf(ports, id)       one of them -- `ports` is { t, providers, files }
import { leastFirst } from "../portable.mjs";
import { unknown, waysOut } from "./apply.mjs";
import { outcomesOf, stageOf } from "./journal.mjs";
import { ACTIONS, TRANSFER } from "./vocab.mjs";

const total = (counts) => Object.values(counts ?? {}).reduce((n, count) => n + count, 0);

// A transfer whose journal this engine does not read is listed as that and as nothing else: what its lines say is then
// only somebody's guess.
const readable = (stage) => stage.on !== null;

export const historyOf = (t) => ({ transfers: t.list().map((id) => ((fold) => rowOf(id, fold, stageOf(fold)))(t.fold(id))).sort(leastFirst((r) => `${r.at ?? ""} ${r.id}`)) });

const rowOf = (id, fold, stage) => ({ id, stage: stage.name, says: stage.says, at: fold.first?.at ?? null, ...(readable(stage) ? { package: fold.first.package, records: total(fold.first.kind === "exported" ? fold.first.counts : fold.lines.get("finished")?.stood) } : {}) });

// Whoever has the file in hand knows neither its id nor the id of what brought it in.
export const transfersOf = (t, packageId) => historyOf(t).transfers.filter((r) => r.package === packageId).reverse();

export function accountOf(ports, id) {
  const fold = ports.t.exists(id) ? ports.t.fold(id) : unknown(id);
  const stage = stageOf(fold);
  const about = readable(stage) ? ABOUT[fold.first.kind](ports, { id, fold, stage }) : { next: [] };
  return { id, stage: stage.name, says: stage.says, open: stage.open, at: fold.first?.at ?? null, lost: fold.lost, ...about };
}

const ABOUT = {
  exported: ({ files }, { fold: { first } }) => ({ kind: "export", package: first.package, path: first.path, there: files.kind(first.path) === "file", bytes: first.bytes, counts: first.counts, next: [] }),
  opened: (ports, x) => imported(ports, { ...x, ...plannedIn(ports.t, x.id) }),
};

// The plan of an import, or why there is none to read: its journal still says how far it got.
function plannedIn(t, id) {
  try { return { rows: t.plan(id).rows, damaged: null }; }
  catch (e) { return { rows: [], damaged: e.message }; }
}

function imported(ports, x) {
  const { first } = x.fold;
  const came = becameOf(ports.providers, x);
  return { kind: "import", package: first.package, source: first.source ?? {}, match: first.match, strategy: first.strategy, damaged: x.damaged, compared: titled(ports.providers, first.counts), came, drafts: waitingIn(ports.providers, came), review: x.stage.forward ? x.rows.filter((r) => !r.action).map(shownRow) : [], next: nextOf(ports, x, came) };
}

const titleIn = (providers, category) => providers.find((p) => p.category === category)?.title ?? category;

export const titled = (providers, counts) => counts.map((c) => ({ ...c, title: titleIn(providers, c.category) }));

// What a reader is shown of one record's row: an allow-list, so what an owner notes for itself stays its own.
export const shownRow = ({ category, id, label, state, says, action, why, here, readiness }) => ({ category, id, label: label ?? null, state, says, action: action ?? null, why: why ?? null, here: here ?? null, ...(readiness ? { readiness } : {}) });

// ---- what became of each record ----------------------------------------------------------------------------------------

// In order, and the last always holds.
const FATES = [
  { fate: "unreached", when: (o) => !o },
  { fate: "left", when: (o) => o.after === null, why: (o) => o.kept },
  { fate: "undone", when: (o) => o.reverted },
  { fate: "stayed", when: (o) => o.stayed !== null, why: (o) => o.stayed },
  { fate: "written", when: () => true },
];

const STANDS = ["written", "stayed"];

function becameOf(providers, { fold, rows }) {
  const outcomes = outcomesOf(fold);
  const fates = rows.filter((r) => r.action).map((r) => ((o) => ((f) => ({ category: r.category, id: r.id, label: r.label ?? null, action: r.action, fate: f.fate, why: f.why?.(o) ?? null }))(FATES.find((f) => f.when(o))))(outcomes.get(r.category)?.get(r.id)));
  return [...new Set(fates.map((f) => f.category))].map((category) => summed(titleIn(providers, category), category, fates.filter((f) => f.category === category), fold.lines.get("finished")?.stood ?? {}));
}

const named = (rows, fate) => rows.filter((r) => r.fate === fate).map(({ id, label, why }) => ({ id, label, why }));

const summed = (title, category, rows, stood) => ({ category, title, planned: rows.length, wrote: Object.fromEntries(Object.keys(ACTIONS).map((action) => [action, rows.filter((r) => r.action === action && r.fate === "written").length]).filter(([, n]) => n)), stood: stood[category] ?? 0, stands: rows.filter((r) => STANDS.includes(r.fate)).map((r) => r.id), undone: rows.filter((r) => r.fate === "undone").length, unreached: rows.filter((r) => r.fate === "unreached").length, left: named(rows, "left"), stayed: named(rows, "stayed") });

// What each record that stands still waits for, from the owners that have something to say about it.
const waitingIn = (providers, came) => providers.filter((p) => p.report).flatMap((p) => p.report(came.find((c) => c.category === p.category)?.stands ?? []));

// ---- and what to do next -----------------------------------------------------------------------------------------------

// Lines to read and choose from. Nothing here runs one.
const NEXT = [
  { when: ({ stage }) => stage.open, lines: ({ t }, { id, stage }) => waysOut(t, { id, stage }) },
  { when: ({ stage }, came) => stage.forward && came.some((c) => c.stands.length), lines: ({ providers }, { id }, came) => [...providers.flatMap((p) => shownBy(p, came)), { run: `${TRANSFER} rollback ${id}`, says: "takes back what still stands as this import left it" }] },
  { when: () => true, lines: () => [] },
];

const shownBy = (provider, came) => ((ids) => (ids.length && provider.next ? [provider.next(ids)] : []))(came.find((c) => c.category === provider.category)?.stands ?? []);

const nextOf = (ports, x, came) => NEXT.find((n) => n.when(x, came)).lines(ports, x, came);
