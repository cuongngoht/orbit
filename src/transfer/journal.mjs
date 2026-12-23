// WHAT A TRANSFER'S JOURNAL SAYS, read one way (0.7.0, ADR 0066). A journal is lines, and what a transfer is -- how far it
// got, what it wrote, what stood there before -- is a fold of them and is kept nowhere else.
//
//   foldOf(lines)        -> { first, lines: Map(kind -> the last of it), batches: Map(name -> { images, results, reverted }) }
//   folded(x, line)      one line more, for a writer that knows its own
//   stageOf(x)           the row of STAGES it is at
//   writtenBy(x, batch)  the records of a batch the import wrote: each with what it was left as and what stood there
//   outcomesOf(x)        what became of every record it acted on: Map(category -> Map(id -> { after | kept, reverted, stayed }))
import { JOURNAL_SCHEMA, LINES, STAGES, UNREADABLE } from "./vocab.mjs";

const NOTHING = Object.freeze({ images: null, results: null, reverted: null });

// Two sessions may both have finished one batch -- one was asleep, and its lock was taken for a dead one's. What was done
// to a record is then in one of the two lines and "left alone" in the other, whichever came first: so what was DONE stands.
const togetherOf = (had, more, done) => ((was) => more.map((r) => (r[done] ? r : was.get(r.id) ?? r)))(new Map((had ?? []).filter((r) => r[done]).map((r) => [r.id, r])));

const ABOUT_A_BATCH = {
  intent: (line) => ({ images: new Map(line.images) }),
  done: (line, was) => ({ results: togetherOf(was.results, line.results, "after") }),
  reverted: (line, was) => ({ reverted: togetherOf(was.reverted, line.results, "reverted") }),
};

export const emptyFold = () => ({ first: null, lines: new Map(), batches: new Map() });

export function folded(x, line) {
  const was = x.batches.get(line.batch) ?? NOTHING;
  x.first ??= line;
  x.lines.set(line.kind, line);
  if (Object.hasOwn(ABOUT_A_BATCH, line.kind)) x.batches.set(line.batch, { ...was, ...ABOUT_A_BATCH[line.kind](line, was) });
  return x;
}

export const foldOf = (lines) => lines.reduce((x, line) => folded(x, line), emptyFold());

export const isLine = (line) => typeof line === "object" && line !== null && Object.hasOwn(LINES, line.kind);

// A journal begins with the line that made the transfer exist, in a shape this engine writes.
const readable = (x) => ["exported", "opened"].includes(x.first?.kind) && x.first.schema === JOURNAL_SCHEMA;

export const stageOf = (x) => (readable(x) ? STAGES.find((s) => x.lines.has(s.on)) : UNREADABLE);

// `steps` are the plan's; a record the import left alone is in none of this.
export function writtenBy(x, batch) {
  const was = x.batches.get(batch.name) ?? NOTHING;
  const left = new Map((was.results ?? []).map((r) => [r.id, r.after]));
  return batch.steps.filter((s) => left.get(s.id)).map((s) => ({ ...s, after: left.get(s.id), image: was.images?.get(s.id) ?? null }));
}

// A batch is named for its category: `knowledge/3`.
export const categoryOf = (batch) => batch.slice(0, batch.lastIndexOf("/"));

export function outcomesOf(x) {
  const became = new Map([...x.batches.keys()].map((name) => [categoryOf(name), new Map()]));
  for (const [name, was] of x.batches) for (const r of was.results ?? []) became.get(categoryOf(name)).set(r.id, { after: r.after ?? null, kept: r.kept ?? null, reverted: false, stayed: null });
  for (const [name, was] of x.batches) for (const r of was.reverted ?? []) Object.assign(became.get(categoryOf(name)).get(r.id) ?? {}, { reverted: r.reverted === true, stayed: r.kept ?? null });
  return became;
}
