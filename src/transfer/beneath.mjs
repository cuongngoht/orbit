// WHAT IS PUT BACK where one import had written over another (0.7.0, ADR 0066). Two packages from one project hold much the
// same records, so a later import writes over what an earlier one left -- and the two may be taken back in any order.
//
// The earlier one, taken back first, has to leave such a record alone: what stands there is not what it wrote. When the
// later one goes too, what IT found there is an import's that is gone, and putting that back would strand it: nothing would
// ever take it out again, nor bring back what a person had it replace. So what is put back is what stood before the
// EARLIER one, and so on down for as long as what lies beneath is an import that is gone. What an import writes carries
// its mark, so no session here ever wrote the very same: what one that is gone left is never this machine's to have back.
//
//   beneath(t, run)            -> { under(category, outcomes), sayingSo(went) }
//     under                    the same outcomes, each with what is to be put back as its `image`, as `gone` the imports
//                              it had to look beneath: [{ transfer, batch }], and as `again` whether a later import
//                              brought the very same once more, and can take it back itself
//     sayingSo                 tells each of those that what it had to leave has gone with this one
//
// It is read off the journals alone. What an import left and what the next one found are one revision, and each owner says
// both the same way; so an owner is asked nothing, and a record somebody here has touched in between is nobody's to take.
import { groupedBy } from "../grouped.mjs";
import { leastFirst } from "../portable.mjs";
import { outcomesOf, placeOf, stageOf } from "./journal.mjs";

export function beneath(t, run) {
  const known = new Map();
  const own = placeOf(run.id, run.fold);
  const around = (all) => ({ run, above: all.filter((e) => e.place > own), below: all.filter((e) => e.place < own) });
  const under = (category, outcomes) => lookedAround(outcomes, { category, ...around(outcomes.length ? othersOf(t, known, run) : []) });
  return { under, sayingSo: (went) => sayingSo(t, known, run, went) };
}

// Every other transfer as its journal says it by now, the latest first. Each is read ONCE however many batches are asked
// about, and again only where another session has written since. What this rollback tells one of them is no news to itself,
// and its own journal, which grows with every batch, is none of them: read again for each, that is what no large import
// could be taken back for.
const othersOf = (t, known, run) => t.list().filter((id) => id !== run.id).map((id) => asLeft(t, known.get(id)) ?? readIn(t, known, id)).sort(leastFirst((e) => e.place)).reverse();

const asLeft = (t, e) => (e && e.size === t.size(e.id) ? e : null);

// A journal in another engine's shape says nothing here.
function readIn(t, known, id) {
  const fold = t.fold(id);
  known.set(id, { id, size: fold.size, place: placeOf(id, fold), outcomes: stageOf(fold).on === null ? new Map() : outcomesOf(fold) });
  return known.get(id);
}

const lookedAround = (outcomes, x) => outcomes.map((o) => ({ ...lookedBeneath({ ...o, gone: [] }, x), again: x.above.some((e) => broughtBy(e, x.category, o)) }));

// Some of what an import writes says nothing of when, so what an earlier one wrote and is gone, and a later one wrote again,
// is told apart by nothing but their journals. One that only FOUND it there, having begun on a plan made before, cannot
// say what stood there first: left to that one, nobody would ever take it out.
const broughtBy = (e, category, o) => ((left) => left?.after === o.after && !left.reverted && !left.untold)(theirs(e, category, o));

// The last import before this one that left exactly what was found, and only when that one is gone: it had to leave the
// record to this one, or had put back what stood before it -- and a third had brought the very same again, or a power cut.
function lookedBeneath(o, { run, category, below }) {
  const at = o.before ? below.findIndex((e) => theirs(e, category, o)?.after === o.before) : -1;
  const left = at < 0 ? null : theirs(below[at], category, o);
  if (!left || left.untold || !(left.stayed || left.reverted)) return o;
  const told = left.stayed || left.with === run.id ? [{ transfer: below[at].id, batch: left.batch }] : [];
  return lookedBeneath({ ...o, before: left.before, image: left.image, gone: [...o.gone, ...told] }, { run, category, below: below.slice(at + 1) });
}

const theirs = (earlier, category, { id }) => earlier.outcomes.get(category)?.get(id);

// Said before this import says it of itself: whoever finishes a rollback that stops between the two finds it again.
function sayingSo(t, known, run, went) {
  const told = groupedBy(went.flatMap((o) => o.gone.map((g) => ({ ...g, id: o.id }))), (g) => `${g.transfer} ${g.batch}`);
  for (const rows of told.values()) known.get(rows[0].transfer).size += t.append(rows[0].transfer, "reverted", { batch: rows[0].batch, results: rows.map(({ id }) => ({ id, reverted: true, with: run.id })) }).bytes;
}
