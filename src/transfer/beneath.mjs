// WHAT IS PUT BACK where several imports wrote one record (0.7.0, ADR 0066). Two packages from one project hold much the
// same records, so a later import writes over what an earlier one left -- and they may be taken back in any order.
//
// A record is a pile. Every import that writes it lays a layer on it, what somebody writes here themselves is one too, and
// what stands is what lies on top. Taking an import back takes ITS layer out of the pile, wherever in it that lies:
//
//   under a later one    that is still in force, nothing of this import's stands any more. The record is left to that one,
//                        and what it had found there goes back when it is taken back itself, by this same rule.
//   on top               what this import had found there goes back. Where that was the layer of one that is gone by now, it
//                        is what THAT one had found, and so on down: put back, it would stand there and be nobody's.
//   on top of nothing    though an import before it was in force: somebody had taken the file away. What that one had put it
//                        in the place of is by then only in its journal, so it is looked for there in the same way --
//                        unless they had decided about the record meanwhile, and that is the `mark` its owner keeps.
//
// What an import writes says so of itself, so no session here ever wrote the very same: a layer with the words of one is
// one's. WHICH one's, where several brought the same, and whether it was in force when another came, is told by numbers
// this project counts itself, and by no clock: each import has its own (src/transfer/journal.mjs nthOf), and before one is
// taken back its journal says how many had been begun by then (begunBy).
//
//   beneath(t, run)            -> { under(category, outcomes), sayingSo(went) }
//     under                    the same outcomes, each with
//                                later          the transfer it is left to, or null
//                                before, image  what goes back where it is left to none: its revision, and it
//                                remains        what imports had left there that are gone by now and lay beneath this one:
//                                               the power may go before the disk has got to what took its place, and what
//                                               stands then is that
//                                gone           those of them that had had to leave the record to this one:
//                                               [{ transfer, batch }]
//     sayingSo                 tells each of `gone` that what it had to leave has gone with this one
//
// It is read off the journals alone. What an import left and what the next one found are one revision, and each owner says
// both the same way; so an owner is asked nothing, and a record somebody here has touched in between is nobody's to take.
// test/transfer-order.test.mjs holds it against such piles, over histories drawn by lot.
import { groupedBy } from "../grouped.mjs";
import { leastFirst } from "../portable.mjs";
import { begunBy, nthOf, outcomesOf, placeOf, stageOf } from "./journal.mjs";

export function beneath(t, run) {
  const known = new Map();
  const [own, nth] = [placeOf(run.id, run.fold), nthOf(run.fold)];
  const around = (all) => ({ above: all.filter((e) => e.place > own), below: all.filter((e) => e.place < own) });
  const under = (category, outcomes) => ((x) => outcomes.map((o) => placed({ ...o, nth }, { run, category, ...x })))(around(outcomes.length ? othersOf(t, known, run) : []));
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
  known.set(id, { id, size: fold.size, place: placeOf(id, fold), nth: nthOf(fold), begun: begunBy(fold), outcomes: stageOf(fold).on === null ? new Map() : outcomesOf(fold) });
  return known.get(id);
}

function placed(o, { run, category, above, below }) {
  const later = layersOf(above, category, o).find((l) => !isGone(l) && !l.untold)?.transfer ?? null;
  const { past, ...back } = foundBy(o, layersOf(below, category, o));
  const told = past.filter((l) => l.stayed !== null || l.with === run.id);
  return { ...o, ...back, later, remains: past.map((l) => l.after), gone: told.map(({ transfer, batch }) => ({ transfer, batch })) };
}

// Those of some imports that wrote this record: what each left there, and what it had found.
const layersOf = (imports, category, { id }) => imports.flatMap((e) => ((left) => (left?.after ? [{ ...left, transfer: e.id, nth: e.nth, begun: e.begun }] : []))(e.outcomes.get(category)?.get(id)));

const isGone = (l) => l.reverted || l.stayed !== null;

// Where the look ends, and what was found there is what goes back. `at` is the layer it was found on, `e` whoever found it.
const ENDS = [
  // somebody's here, or nobody's
  (at) => at === undefined,
  // an import's that is in force, and so the one that wrote it; or one's whose journal has lost what lay beneath it
  (at) => !isGone(at) || at.untold,
  // nothing, because somebody here had decided about it in between; or `e` has lost what it found, and the mark with it
  (at, e) => e.before === null && at.mark !== e.mark,
];

// What goes back in the place of what `e` left, and the gone imports it had to be looked for beneath.
function foundBy(e, below) {
  const at = layerUnder(e, below);
  if (ENDS.some((ends) => ends(at, e))) return { before: e.before, image: e.image, past: [] };
  const { past, ...back } = foundBy(at, below.slice(below.indexOf(at) + 1));
  return { ...back, past: [at, ...past] };
}

// The layer that lay on top when `e` came: the last one that was in force then, of those with the words it found there --
// or of all, where it found nothing. Where none with those words was in force, one had come back that was gone: that a file
// was removed is not on the disk for certain, and a power cut undoes it.
function layerUnder(e, below) {
  const same = e.before === null ? below : below.filter((l) => l.after === e.before);
  return same.find((l) => !isGone(l) || l.begun >= e.nth) ?? (e.before === null ? undefined : same[0]);
}

// Said before this import says it of itself: whoever finishes a rollback that stops between the two finds it again.
function sayingSo(t, known, run, went) {
  const told = groupedBy(went.flatMap((o) => o.gone.map((g) => ({ ...g, id: o.id }))), (g) => `${g.transfer} ${g.batch}`);
  for (const rows of told.values()) known.get(rows[0].transfer).size += t.append(rows[0].transfer, "reverted", { batch: rows[0].batch, results: rows.map(({ id }) => ({ id, reverted: true, with: run.id })) }).bytes;
}
