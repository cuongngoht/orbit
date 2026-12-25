// WHAT IS PUT BACK where several imports brought one record (0.7.0, ADR 0066). Two packages from one project hold much the
// same records, so a later import writes over what an earlier one left, or finds it there saying the very same -- and they
// may be taken back in any order.
//
// A record is a pile. Every import that writes it lays a layer on it, and what stands is what lies on top. An import that
// finds there what it brings lays none: the layer on top is its own as well from then on. So taking an import back takes it
// off its layer, wherever in the pile that lies, and a layer goes with the last of those it belongs to:
//
//   another's as well    and that one is in force: the layer stays, and the record is left to that one.
//   under a later one    that is in force: nothing of this layer stands any more. The record is left to that one, and what it
//                        had found there goes back when it is taken back itself, by this same rule.
//   on top               what was found there when this layer was laid goes back. Where that was a layer that is gone by now,
//                        it is what was found when THAT was laid, and so on down: put back, it would stand there and be
//                        nobody's.
//   on top of nothing    though an import before it was in force: somebody had taken the file away. What that one had put it
//                        in the place of is by then only in its journal, so it is looked for there in the same way --
//                        unless they had decided about the record meanwhile, and that is the `mark` its owner keeps.
//
// What an import writes says so of itself, so nobody here ever wrote the very same: words that are a layer's are that
// layer's, and what an import found there that no layer has is somebody's here. WHICH layer's, where several say the same,
// and whether it was in force when another import came, is told by numbers this project counts itself, and by no clock: each
// import has its own (src/transfer/journal.mjs nthOf), and before one is taken back its journal says how many had been
// begun by then (begunBy).
//
//   beneath(t, run) -> (category, outcomes) -> each of them this import has anything to say or do about, with
//     left           why nothing is to be done about it, or null: { way, to }
//                      shared             it is left to the import `to`, which had brought the very same
//                      later              it is left to the import `to`, which has written it since
//                      changed, decided   somebody here had written over it, or decided about it, before a later one came
//     before, image  what goes back: its revision, and it
//     after, mark    what is to stand there now, and what its owner had last been known to have decided about it
//     remains        what imports had left there that are gone by now and lay beneath this layer: the power may go before the
//                    disk has got to what took its place, and what stands then is that
//     past           the imports that had had to leave the record to this one, and go with it
//
// It is read off the journals alone. What an import left and what the next one found are one revision, and each owner says
// both the same way; so an owner is asked nothing, and a record somebody here has touched in between is nobody's to take.
// test/transfer-order.test.mjs holds it against such piles, over histories drawn by lot.
import { leastFirst } from "../portable.mjs";
import { begunBy, nthOf, outcomesOf, placeOf, stageOf } from "./journal.mjs";

export function beneath(t, run) {
  const known = new Map();
  return (category, outcomes) => ((x) => outcomes.flatMap((o) => placed(o, x)))(outcomes.length ? { category, own: whenOf(run.id, run.fold), others: othersOf(t, known, run.id) } : null);
}

// Every other transfer as its journal says it by now. Each is read ONCE however many batches are asked about, and again only
// where another session has written since. This rollback's own journal, which grows with every batch, is none of them: read
// again for each, that is what no large import could be taken back for.
const othersOf = (t, known, mine) => t.list().filter((id) => id !== mine).map((id) => asLeft(t, known.get(id)) ?? readIn(t, known, id));

const asLeft = (t, e) => (e && e.size === t.size(e.transfer) ? e : null);

const readIn = (t, known, id) => ((fold) => known.set(id, { ...whenOf(id, fold), size: fold.size, outcomes: outcomesOf(fold) }).get(id))(t.fold(id));

const whenOf = (transfer, fold) => ({ transfer, place: placeOf(transfer, fold), nth: nthOf(fold), begun: begunBy(fold), back: !stageOf(fold).forward });

// ---- the pile ------------------------------------------------------------------------------------------------------------

// One import's part in a record. What it found is not its own to have done anything about: that it is taken back says so.
const partOf = ({ transfer, place, nth, begun, back }, o) => ({ ...o, transfer, place, nth, begun, gone: o.found ? back : o.reverted || o.stayed !== null });

const partsOf = ({ own, others, category }, o) => [partOf(own, o), ...others.flatMap((e) => ((theirs) => (theirs?.after ? [partOf(e, theirs)] : []))(e.outcomes.get(category)?.get(o.id)))].sort(leastFirst((e) => e.place));

// The layers of one record, the lowest first: whoever laid one, and with them (`by`) every import that found it there.
const pileOf = (parts) => parts.reduce((pile, e) => (e.found ? sharedBy(pile, e) : [...pile, { ...e, by: [e] }]), []);

// One that found what no layer says found somebody's here, and has no part in any.
const sharedBy = (pile, e) => ((layer) => pile.map((l) => (l === layer ? { ...l, by: [...l.by, e] } : l)))(layerUnder(e, pile));

const inForce = (layer) => layer.by.some((e) => !e.gone);

const under = (layer, pile) => pile.slice(0, pile.indexOf(layer));

const since = (layer, e) => layer.by.filter((x) => x.place < e.place);

// The layer that lay on top when `e` came: the last one that was in force then, of those that say what it found there -- or
// of all, where it found nothing. Where none that says so was in force, one stood there all the same that was gone: it had
// been left to a later import, and what that one had written over it went with the power.
function layerUnder(e, below) {
  const same = e.before === null ? below : below.filter((l) => l.after === e.before);
  return same.findLast((l) => since(l, e).some((x) => !x.gone || x.begun >= e.nth)) ?? (e.before === null ? undefined : same.at(-1));
}

// Whether nothing stood there when `e` came because somebody here had decided about what `at` is: whoever had it in hand
// last had known of fewer decisions.
const isDecided = (at, e) => e.before === null && since(at, e).at(-1).mark !== e.mark;

// ---- one record of it ----------------------------------------------------------------------------------------------------

function placed(o, x) {
  const parts = partsOf(x, o);
  const pile = pileOf(parts);
  const mine = parts.find((e) => e.transfer === x.own.transfer);
  const layer = pile.find((l) => l.by.includes(mine));
  return layer ? spokenOf(o, { left: leftTo(layer, mine, pile), past: leftWith(mine, parts) }, () => foundUnder(layer, pile)) : [];
}

// Of what an import found, and somebody else still answers for, there is nothing to say -- unless it had been left to this
// one, and is passed on.
const spokenOf = (o, { left, past }, found) => (o.found && left && !past.length ? [] : [{ ...o, left, ...found(), past: past.filter((e) => !e.found).map((e) => e.transfer) }]);

// Those that had had to leave it to this import, or to one that has left it to this one in its turn.
const leftWith = (mine, parts) => parts.filter((e) => e.to === mine.transfer).flatMap((e) => [e, ...leftWith(e, parts)]);

// One whose journal has lost what it found cannot be taken back for the record, so nothing is left to it.
function leftTo(layer, mine, pile) {
  const also = layer.by.findLast((e) => e !== mine && !e.gone);
  if (also) return { way: "shared", to: also.transfer };
  const over = pile.slice(pile.indexOf(layer) + 1).findLast((l) => inForce(l) && !l.untold);
  return over ? { way: between(over, layer, pile), to: over.by.findLast((e) => !e.gone).transfer } : null;
}

// What had become of a layer by the time the one over it was laid, in order: down from there, one at a time. That the later
// one has written it since is so in any case, and is what is said where a journal has lost the rest.
const BETWEEN = [
  { when: ({ at }) => at === undefined, way: () => "changed" },
  { when: ({ at }) => at.untold, way: () => "later" },
  { when: ({ at, over }) => isDecided(at, over), way: () => "decided" },
  { when: ({ at, layer, pile }) => pile.indexOf(at) <= pile.indexOf(layer), way: () => "later" },
  { when: () => true, way: ({ at, layer, pile }) => between(at, layer, pile) },
];

const between = (over, layer, pile) => ((x) => BETWEEN.find((b) => b.when(x)).way(x))({ at: layerUnder(over, under(over, pile)), over, layer, pile });

const foundUnder = (layer, pile) => (({ past, ...back }) => ({ ...back, untold: layer.untold, after: layer.after, mark: layer.by.at(-1).mark, remains: past.map((l) => l.after) }))(foundBy(layer, under(layer, pile)));

// Where the look ends, and what was found there is what goes back. `at` is the layer it was found on, `e` the one it lay
// under.
const ENDS = [
  // somebody's here, or nobody's
  (at) => at === undefined,
  // one that is in force, and so its own; or one whose journal has lost what lay beneath it
  (at) => inForce(at) || at.untold,
  // nothing, because somebody here had decided about it in between
  isDecided,
];

// What goes back in the place of a layer, and the layers that are gone it had to be looked for beneath.
function foundBy(e, below) {
  const at = layerUnder(e, below);
  if (ENDS.some((ends) => ends(at, e))) return { before: e.before, image: e.image, past: [] };
  const { past, ...back } = foundBy(at, under(at, below));
  return { ...back, past: [at, ...past] };
}
