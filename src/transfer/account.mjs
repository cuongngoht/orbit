// WHAT A TRANSFER CAME TO, read back off what it left (0.7.0, ADR 0066): its journal, the plan it was made from, and what
// the owners say of the records that stand. `import --apply` ends with it, `status` answers it later and a rollback reports
// it, so no two of them can tell one story in two ways. The journal is what makes any of it true; what the plan adds is
// what each record says, and which of them the import never came to.
//
//   historyOf(t)               every transfer of this project, in the order they were begun
//   transfersOf(t, packageId)  those of one very package, the latest first
//   namedOpen(open)            how one that is not over is spoken of beside what else is said
//   accountOf(ports, id)       one of them -- `ports` is { t, providers, files, notes }: what the room and the owners are
//                              asked through, and what none of them can read here by now
import { leastFirst, remembered } from "../portable.mjs";
import { groupedBy } from "../grouped.mjs";
import { unknown, waysOut } from "./apply.mjs";
import { outcomesOf, placeOf, stageOf } from "./journal.mjs";
import { forReview, passedOver } from "./plan.mjs";
import { ACTIONS, TRANSFER } from "./vocab.mjs";

const total = (counts) => Object.values(counts ?? {}).reduce((n, count) => n + count, 0);

// A transfer whose journal this engine does not read is listed as that and as nothing else: what its lines say is then
// only somebody's guess.
const readable = (stage) => stage.on !== null;

export function historyOf(t) {
  const all = t.list().map((id) => ((fold) => ({ place: placeOf(id, fold), row: rowOf(id, fold, stageOf(fold)) }))(t.fold(id)));
  return { transfers: all.sort(leastFirst((x) => x.place)).map((x) => x.row) };
}

const rowOf = (id, fold, stage) => ({ id, stage: stage.name, says: stage.says, at: fold.first?.at ?? null, ...(readable(stage) ? { package: fold.first.package, open: stage.open, records: RECORDS[fold.first.kind](fold) } : {}) });

const everyOutcome = (fold) => [...outcomesOf(fold)].flatMap(([category, became]) => [...became.values()].map((o) => ({ ...o, category })));

// Those a file left with; those an import wrote, which for one that is not over is how far it has come.
const RECORDS = {
  exported: ({ first }) => total(first.counts),
  opened: (fold) => everyOutcome(fold).filter((o) => o.after && !o.found).length,
};

// Whoever has the file in hand knows neither its id nor the id of what brought it in.
export const transfersOf = (t, packageId) => historyOf(t).transfers.filter((r) => r.package === packageId).reverse();

export const namedOpen = (open) => open && { id: open.id, says: open.stage.says };

export function accountOf(ports, id) {
  const x = ports.t.exists(id) ? ports.t.whole(id) : unknown(id);
  const { fold, stage } = x;
  const about = readable(stage) ? ABOUT[fold.first.kind](ports, x) : { next: [] };
  return isFurther(ports.t, x) ? accountOf(ports, id) : { id, stage: stage.name, says: stage.says, open: stage.open, at: fold.first?.at ?? null, lost: fold.lost, ...about };
}

// Its owners are asked about its records after its journal was read, so one that has come to another stage since is read
// again: another session has finished it, or taken it back. There are four of them, and none goes back to an earlier one.
const isFurther = (t, { id, fold, stage }) => t.size(id) !== fold.size && stageOf(t.fold(id)) !== stage;

const ABOUT = {
  exported: ({ files }, { fold: { first } }) => ({ kind: "export", package: first.package, path: first.path, there: files.kind(first.path) === "file", bytes: first.bytes, counts: first.counts, next: [] }),
  opened: (ports, x) => imported(ports, x),
};

const NO_PLAN = "what it was going to do can no longer be read, so this is its journal's word alone: the records it began to write, by their ids";

const isTakenBack = ({ stage }) => !stage.open && !stage.forward;

// `looked`: whether a record its journal never speaks of was looked for in the store, and not there. Taking an import back
// does that; until then the journal's word is all there is, and the end of a journal is what a power cut takes.
function imported(ports, x) {
  const [{ first }, rows] = [x.fold, x.rows];
  const came = becameOf(ports, x.fold, rows);
  const { since, silent } = isTakenBack(x) ? besideOne(ports, x, came) : NOTHING_BESIDE;
  return { kind: "import", package: first.package, source: first.source, match: first.match, strategy: first.strategy, damaged: rows ? null : NO_PLAN, looked: isTakenBack(x), compared: titled(ports.providers, first.counts), came, along: takenAlong(x.fold), foundSince: since.map(({ next: _next, ...s }) => s), ...(x.stage.forward ? newsOf(ports.providers, came, rows ?? []) : NO_NEWS), next: [...nextOf(ports, x, came), ...since.map((s) => s.next)], unreadable: [...silent, ...unreadIn(ports)] };
}

// Whether another import had brought a record too, or had found it here, only its own journal tells. Where that is damaged,
// a record it had a part in was taken out all the same, and nobody knows to look for it.
const SILENT = [
  { when: (stage) => !readable(stage), because: (stage) => stage.says },
  { when: (stage, fold) => stage.forward && fold.lost > 0, because: (_stage, fold) => `${fold.lost} line(s) of its journal are lost` },
];

const silentOf = (fold, stage = stageOf(fold)) => SILENT.find((s) => s.when(stage, fold))?.because(stage, fold);

function silentBeside(t, id) {
  const others = t.list().filter((other) => other !== id).sort().map((other) => [other, silentOf(t.fold(other))]);
  return others.filter(([, because]) => because).map(([other, because]) => `${other} may have brought some of what was taken back as well, and nobody can tell: ${because}. Import its file again, and what is missing of it comes back`);
}

// What its owners could not read as they were asked: said last, when each of them has been.
const unreadIn = ({ notes = () => [] }) => notes();

// What its drafts still wait for, and what it wrote nothing of though nothing here said it: once it is taken back, or is
// being, none of that is news of it any more.
const newsOf = (providers, came, rows) => ({ drafts: waitingIn(providers, came), review: forReview(rows).map(shownRow), stands: passedOver(rows).map(shownRow) });

const NO_NEWS = Object.freeze({ drafts: [], review: [], stands: [] });

// What there is to say beside one that was taken back, of records and of imports that are none of its own.
const besideOne = ({ t, providers }, { id, fold }, came) => ({ since: foundSince(providers, fold), silent: came.some((c) => c.undone) ? silentBeside(t, id) : [] });

const NOTHING_BESIDE = Object.freeze({ since: [], silent: [] });

// What a run here has found by what is gone now. That is this machine's own and no part of what the import wrote: its owner
// names it, with the line that settles it, for as long as nobody has run that.
function foundSince(providers, fold) {
  const outcomes = outcomesOf(fold);
  const isGone = (category, id) => outcomes.get(category)?.get(id)?.reverted === true;
  return providers.filter((p) => p.foundSince).map((p) => ({ category: p.category, title: p.title, ...p.foundSince(isGone) })).filter((s) => s.records.length);
}

const titleIn = (providers, category) => providers.find((p) => p.category === category)?.title ?? category;

export const titled = (providers, counts) => counts.map((c) => ({ ...c, title: titleIn(providers, c.category) }));

// What a reader is shown of one record's row: an allow-list, so what an owner notes for itself stays its own.
export const shownRow = ({ category, id, label, state, says, action, why, here, readiness }) => ({ category, id, label: label ?? null, state, says, action: action ?? null, why: why ?? null, here: here ?? null, ...(readiness ? { readiness } : {}) });

// ---- what became of each record ----------------------------------------------------------------------------------------

// In order, and the last always holds.
const FATES = [
  { fate: "unreached", when: (o) => !o },
  { fate: "unsettled", when: (o) => !o.settled },
  { fate: "left", when: (o) => o.after === null, why: (o) => o.kept },
  { fate: "undone", when: (o) => o.reverted },
  { fate: "left", when: (o) => o.away, why: (o) => o.stayed },
  { fate: "passed", when: (o) => o.to !== null, why: (o) => o.stayed },
  { fate: "stayed", when: (o) => o.stayed !== null, why: (o) => o.stayed },
  { fate: "written", when: () => true },
];

const STANDS = ["written", "stayed"];

// Every record something was to be done about, by the plan; or every one it began on, by the journal. And of those it had
// only found here, the ones that had been left to it, and did not go with it.
function becameOf({ t, providers }, fold, planned) {
  const [all, answer] = [everyOutcome(fold), answeredIn(t)];
  const outcomes = outcomesOf(fold);
  const rows = [...(planned?.filter((r) => r.action) ?? all.filter((o) => !o.found)), ...all.filter((o) => o.found && o.stayed !== null)];
  const stood = fold.lines.get("finished")?.stood ?? null;
  return [...groupedBy(rows.map((r) => fateOf(r, answer(r.category, outcomes.get(r.category)?.get(r.id)))), (f) => f.category)].map(([category, fates]) => summed(titleIn(providers, category), category, fates, stood && (stood[category] ?? 0)));
}

const fateOf = ({ category, id, label = null, action, found = false }, o) => ((f) => ({ category, id, label, action, found, fate: f.fate, why: f.why?.(o) ?? null }))(FATES.find((f) => f.when(o)));

// Whoever a record was left to answers for it from then on. So what is said of it is what became of it there, once that
// import is gone too, and so on: which of them went first is no difference in the end. A journal somebody has damaged may
// name one that is none, or lead round in a circle.
function answeredIn(t) {
  const of = remembered((id) => (t.exists(id) ? outcomesOf(t.fold(id)) : new Map()));
  return function answer(category, o, met = []) {
    const next = o?.to && !met.includes(o.to) ? of(o.to).get(category)?.get(o.id) : null;
    return next?.reverted || next?.stayed ? answer(category, next, [...met, o.to]) : o;
  };
}

// `stood`: how many of them were read back once all of them were written, and null of an import that never came so far.
function summed(title, category, rows, stood) {
  const by = groupedBy(rows, (r) => r.fate);
  const count = (fate) => by.get(fate)?.length ?? 0;
  const named = (fate) => (by.get(fate) ?? []).map(({ id, label, why }) => ({ id, label, why }));
  return { category, title, planned: rows.filter((r) => !r.found).length, wrote: wroteBy(by.get("written") ?? []), stood, stands: rows.filter((r) => STANDS.includes(r.fate)).map((r) => r.id), undone: count("undone"), unreached: count("unreached"), unsettled: count("unsettled"), left: named("left"), passed: named("passed"), stayed: named("stayed") };
}

const wroteBy = (written) => ((by) => Object.fromEntries(Object.keys(ACTIONS).filter((action) => by.has(action)).map((action) => [action, by.get(action).length])))(groupedBy(written, (r) => r.action));

// What other imports had had to leave to this one, and has gone with it (src/transfer/beneath.mjs).
const takenAlong = (fold) => [...groupedBy(everyOutcome(fold).flatMap((o) => o.past), (id) => id)].map(([transfer, records]) => ({ transfer, records: records.length }));

// What each record that stands still waits for, from the owners that have something to say about it.
const waitingIn = (providers, came) => providers.filter((p) => p.report).flatMap((p) => p.report(came.find((c) => c.category === p.category)?.stands ?? []));

// ---- and what to do next -----------------------------------------------------------------------------------------------

// Lines to read and choose from. Nothing here runs one.
const NEXT = [
  { when: ({ stage }) => stage.open, lines: (ports, x) => waysOut(x) },
  { when: ({ stage }, came) => stage.forward && came.some((c) => c.stands.length), lines: ({ providers }, { id }, came) => [...providers.flatMap((p) => shownBy(p, came)), { run: `${TRANSFER} rollback ${id}`, says: "takes back what still stands as this import left it" }] },
  { when: () => true, lines: () => [] },
];

const shownBy = (provider, came) => ((ids) => (ids.length && provider.next ? [provider.next(ids)].filter(Boolean) : []))(came.find((c) => c.category === provider.category)?.stands ?? []);

const nextOf = (ports, x, came) => NEXT.find((n) => n.when(x, came)).lines(ports, x, came);
