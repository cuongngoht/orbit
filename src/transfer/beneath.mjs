// WHAT IS PUT BACK where one import had written over another (0.7.0, ADR 0066). Two packages from one project hold much the
// same records, so a later import writes over what an earlier one left -- and the two may be taken back in any order.
//
// The earlier one, taken back first, has to leave such a record alone: what stands there is not what it wrote. When the
// later one goes too, what IT found there is an import's that is gone, and putting that back would strand it: nothing would
// ever take it out again, nor bring back what a person had it replace. So what is put back is what stood before the
// EARLIER one, and so on down for as long as what lies beneath is an import that is gone. What an import writes carries
// its mark, so no session here ever wrote the very same: what one that is gone left is never this machine's to have back.
//
//   beneath(t, run)            -> (category, outcomes) -> the same, each with what is to be put back as its `image`, as
//                                 `gone` the imports it had to look beneath: [{ transfer, batch }], and as `again` whether
//                                 a later import brought the very same once more, and can take it back itself
//   sayingSo(t, run, went)     tells each of those that what it had to leave has gone with this one
//
// It is read off the journals alone. What an import left and what the next one found are one revision, and each owner says
// both the same way; so an owner is asked nothing, and a record somebody here has touched in between is nobody's to take.
import { groupedBy } from "../grouped.mjs";
import { leastFirst, remembered } from "../portable.mjs";
import { nthOf, outcomesOf, stageOf } from "./journal.mjs";

// Where an import stands among the others. Two sessions of which one slept through its lock may be counted alike.
const placeOf = (id, fold) => `${String(nthOf(fold)).padStart(16, "0")} ${id}`;

// A journal in another engine's shape says nothing here.
function readIn(t, id) {
  const fold = t.fold(id);
  return { id, place: placeOf(id, fold), outcomes: remembered(() => (stageOf(fold).on === null ? new Map() : outcomesOf(fold))) };
}

export function beneath(t, run) {
  const read = remembered((key) => readIn(t, key.split(" ")[0]));
  const own = placeOf(run.id, run.fold);
  const others = () => t.list().map((id) => read(`${id} ${t.size(id)}`)).sort(leastFirst((e) => e.place)).reverse();
  return (category, outcomes) => ((all) => lookedAround(outcomes, { run, category, above: all.filter((e) => e.place > own), below: all.filter((e) => e.place < own) }))(outcomes.length ? others() : []);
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

const theirs = (earlier, category, { id }) => earlier.outcomes().get(category)?.get(id);

// Said before this import says it of itself: whoever finishes a rollback that stops between the two finds it again.
export function sayingSo(t, run, went) {
  const told = groupedBy(went.flatMap((o) => o.gone.map((g) => ({ ...g, id: o.id }))), (g) => `${g.transfer} ${g.batch}`);
  for (const rows of told.values()) t.append(rows[0].transfer, "reverted", { batch: rows[0].batch, results: rows.map(({ id }) => ({ id, reverted: true, with: run.id })) });
}
