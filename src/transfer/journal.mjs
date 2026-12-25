// WHAT A TRANSFER'S JOURNAL SAYS, read one way (0.7.0, ADR 0066). A journal is lines, and what a transfer is -- how far it
// got, what it wrote, what stood there before -- is a fold of them and is kept nowhere else.
//
//   foldOf(lines)        -> { first, lines: Map(kind -> the last of it), batches: Map(name -> { steps, results, reverted }) }
//   grown(x, added)      the same with one line more, for whoever has just written it (src/transfer/room.mjs append)
//   stageOf(x)           the row of STAGES it is at
//   nthOf(x)             the how-manieth transfer of this project it is
//   placeOf(id, x)       where it stands among the others, as text that sorts
//   begunBy(x)           how many of them had been begun when it was taken back
//   broughtBy(x, name)   the records of a batch the import wrote, or had found
//   outcomesOf(x)        every record it found, or began to act on, and what became of it: Map(category -> Map(id -> outcome))
//
//   an outcome           { id, batch, action, before, image    what was to be done, and what stood there: its revision and it
//                          found                               it stood there already and said the very same, so nothing was
//                                                              done: `before` and `after` are one
//                          mark                                what its owner had decided about it by then, as one word
//                                                              (src/transfer/providers.mjs `decided`)
//                          untold                              no line says what stood there, and nobody may guess at it
//                          settled, after | kept               whether its batch is over, and what it was left as, or why not
//                          reverted | stayed                   what became of it when the import was taken back: `to` names
//                          to, away                            the import it was left to, and it is `away` where it is gone
//                                                              and was not put back either
//                          past }                              the imports that had had to leave it to this one, and went
//                                                              with it (src/transfer/beneath.mjs)
import { JOURNAL_SCHEMA, LINES, STAGES, UNREADABLE } from "./vocab.mjs";

const NOTHING = Object.freeze({ steps: null, results: null, reverted: null });

// What is said of a record later stands -- but two sessions may both have finished one batch: one was asleep, and its lock
// was taken for a dead one's. What was done to a record is then in one of the two lines and "left alone" in the other,
// whichever came first: so what was DONE stands.
function togetherOf(had, more, done) {
  const all = new Map((had ?? []).map((r) => [r.id, r]));
  for (const r of more) if (r[done] || !all.get(r.id)?.[done]) all.set(r.id, r);
  return [...all.values()];
}

const foundThere = ([id, before, mark = null]) => [id, { action: null, before, image: null, mark, found: true }];

// What stood there before is what the FIRST line said, which was written before anything of the batch was: a session that
// woke up in the middle of saying it again may have read what the import itself had put there meanwhile.
const ABOUT_A_BATCH = {
  found: (line) => ({ steps: new Map(line.steps.map(foundThere)), results: line.steps.map(([id, after]) => ({ id, after })) }),
  intent: (line, was) => ({ steps: was.steps ?? new Map(line.steps.map(([id, action, before = null, image = null, mark = null]) => [id, { action, before, image, mark }])) }),
  done: (line, was) => ({ results: togetherOf(was.results, line.results, "after") }),
  reverted: (line, was) => ({ reverted: togetherOf(was.reverted, line.results, "reverted") }),
};

// One bit that a disk loses may cost a line one word, and what is left of it is a line all the same. The first one is what
// every command tells a transfer by, so what it does not say any more is said to be lost.
const NO_WORD = "(its journal has lost it)";

const UNSAID = Object.freeze({
  exported: { package: NO_WORD, path: NO_WORD, bytes: 0, counts: {} },
  opened: { package: NO_WORD, strategy: NO_WORD, source: {}, counts: [] },
});

const emptyFold = () => ({ first: null, lines: new Map(), batches: new Map() });

function folded(x, line) {
  const was = x.batches.get(line.batch) ?? NOTHING;
  x.first ??= { ...UNSAID[line.kind], ...line };
  x.lines.set(line.kind, line);
  if (Object.hasOwn(ABOUT_A_BATCH, line.kind)) x.batches.set(line.batch, { ...was, ...ABOUT_A_BATCH[line.kind](line, was) });
  return x;
}

export const foldOf = (lines) => lines.reduce((x, line) => folded(x, line), emptyFold());

export const grown = (x, { line, bytes }) => Object.assign(folded(x, line), { size: x.size + bytes });

const about = (line, field, idOf) => typeof line.batch === "string" && Array.isArray(line[field]) && line[field].every((x) => typeof idOf(x ?? {}) === "string");

const byItsRows = (line) => about(line, "results", (r) => r.id);

const byItsSteps = (line) => about(line, "steps", (s) => s[0]);

const SHAPES = { found: byItsSteps, intent: byItsSteps, done: byItsRows, reverted: byItsRows };

// One this engine can fold: of a kind it writes, and saying what that kind says.
export const isLine = (line) => typeof line === "object" && line !== null && Object.hasOwn(LINES, line.kind) && (SHAPES[line.kind]?.(line) ?? true);

// A journal begins with the line that made the transfer exist, in a shape this engine writes.
const readable = (x) => ["exported", "opened"].includes(x.first?.kind) && x.first.schema === JOURNAL_SCHEMA;

export const stageOf = (x) => (readable(x) ? STAGES.find((s) => x.lines.has(s.on)) : UNREADABLE);

// Counted when it began, under the lock, and it is what says which of two came first: a clock is set back between them, or
// was a year ahead until somebody noticed. Nothing counts one whose first line is lost.
export const nthOf = (x) => (Number.isSafeInteger(x.first?.nth) ? x.first.nth : 0);

// Two sessions of which one slept through its lock may be counted alike.
export const placeOf = (id, x) => `${String(nthOf(x)).padStart(16, "0")} ${id}`;

// Said once, before anything is taken back, so it tells which imports came while this one was still in force.
export const begunBy = (x) => ((n) => (Number.isSafeInteger(n) ? n : 0))(x.lines.get("rollback-started")?.begun);

// ---- one record of it --------------------------------------------------------------------------------------------------

// A batch is named for its category: `knowledge/3`.
export const categoryOf = (batch) => batch.slice(0, batch.lastIndexOf("/"));

const LOST = Object.freeze({ action: null, before: null, image: null, mark: null });

const isUntold = (step) => step === LOST || (step.before !== null && step.image === null && !step.found);

const byItsId = (rows) => new Map((rows ?? []).map((r) => [r.id, r]));

function outcomesIn(x, name) {
  const { steps, results, reverted } = x.batches.get(name) ?? NOTHING;
  const [done, back] = [byItsId(results), byItsId(reverted)];
  return [...new Set([...(steps?.keys() ?? []), ...done.keys()])].map((id) => ({ id, batch: name, ...outcomeOf(steps?.get(id) ?? LOST, done.get(id), back.get(id)) }));
}

const outcomeOf = (step, done, back) => ({ ...step, untold: isUntold(step), settled: done !== undefined, after: done?.after ?? null, kept: done?.kept ?? null, reverted: back?.reverted === true, stayed: back?.kept ?? null, to: back?.to ?? null, away: back?.gone === true, past: back?.past ?? [] });

export const broughtBy = (x, name) => outcomesIn(x, name).filter((o) => o.after);

// Nothing, of a journal in another engine's shape.
export function outcomesOf(x) {
  if (!readable(x)) return new Map();
  const became = new Map([...x.batches.keys()].map((name) => [categoryOf(name), new Map()]));
  for (const name of x.batches.keys()) for (const o of outcomesIn(x, name)) became.get(categoryOf(name)).set(o.id, o);
  return became;
}
