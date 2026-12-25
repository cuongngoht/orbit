// THE CONTRACT every category of a transfer is served through, the one list of who serves what, and the one list of what
// a record is held to on BOTH sides of a transfer.
//
// A provider lives inside the subject that owns its records -- src/architecture/transfer.mjs, src/knowledge/transfer.mjs
// and so on -- and is built by the composition root (skills/orbit-transfer/bind.mjs), which hands them here. This engine
// carries records, and decides nothing about one: what may leave, what a record that arrives is worth, whether two agree,
// and how one is written and taken back are the owner's, through the owner's own rules and the owner's own door.
//
//   leaving    list()                every record kept, each with a reason when it stays behind
//              select(rows, asked)   the ones a request means
//              serialize(row)        -> { id, value, origin }: what it says, and how it was read
//   arriving   validate(entry)       -> sentences; any one of them and it is INVALID
//              compare(entries, doc) -> { id, state, says, before, ... } for each, reading this store once; `doc` is the
//                                    whole package, for an owner whose records mean something only beside others. One that
//                                    is IDENTICAL is what `before` is of, or it is here `elsewhere`, and that is another
//              plan(row, action, asked)  -> null when the owner takes the action, else why it does not
//              apply(steps, by)      -> { id, after } or { id, kept }: writes one only while it is still at `before`
//              verify(steps, by)     -> { id, revision, stands }: is what stands there now what this import writes?
//                                    `revision` is null where nothing stands, and what nobody can read is not nothing
//   and back   images(ids)           -> { id, image, revision }: what stands there before it is written over
//              revert(steps, by)     -> { id, reverted } or { id, kept }: puts `image` back only while the record is still
//                                    at `after`, or at one of `remains`, or where nothing stands -- unless somebody here
//                                    has done away with it, which is { id, kept, gone: true }
//              recover(ids)          before a batch is read back: whoever was writing in the owner's room is through, or
//                                    writes nothing more, and a write that was cut short between two steps is settled
//              madeSure()            whatever was taken out of the owner's room or put back there, by this session or one
//                                    that is gone, is on the disk itself, and so is what the owner keeps a journal of
//   about one  idOf(value) · label(value) · paths(value) · needs(value) · has(id)
//
// `by` is { package, operation, now, still }: the package, the transfer, when that was opened, and the question whose turn
// it still is. An owner looks and writes in ONE turn of its own room, and asks `still` once it has that (src/store/lock.mjs):
// a step was decided in the transfer's turn, and is worth nothing once that is another session's.
//
// Optional: `bound` (-> { most, held }: how many records its room takes, so an import that would not fit is refused before
// any of it is written), `decided(ids)` (-> { id, mark, says }, for an owner whose records also go by what somebody decides
// about them -- a draft that is registered, a lesson that is forgotten: `mark` is a word that is another after each time, or
// null. It is asked before a record is written and handed back when it is taken back, so nothing that was decided about
// since is brought back, and nothing else is taken for decided: a file that is gone says nothing of who took it, and a clock
// nothing of what came first. `says` is what is told of one that was), `reasons` (its own words for what stays behind), `under` (the category it is asked for with),
// `projectFree` (its records belong to no project, so one asked for by name may cross), `offers(value)` (what a record is
// good for to another, in the words of src/transfer/graph.mjs), `lines(value)` (what of a record is shown a line at a time,
// for an owner whose records hold whole documents too), `report(ids)` (what each record that landed still waits for: a
// reading, after everything is written), `next(ids)` (-> { run, says }: the line that shows what the records that landed
// came to -- shown, and never run -- or null, where none of them is there to be shown any more) and `foundSince(isGone)`
// (-> { records: [{ id, label }], next }: what a run HERE has found by records that were taken out since, and no run has
// looked at again: `isGone(category, id)` says which were, and `next` is the line that has one look).
//
// RECORDS ARE ALL THERE IS: an owner writes what a package holds and says nothing else because of it -- not that this
// machine has read, scanned or decided anything. What it keeps about itself is its own.
import { refused, secretShaped, speaksAsOrbit, unprintable, unsafePath } from "./guard.mjs";
import { entryFindings, oversized } from "./package.mjs";
import { EXCLUSIONS } from "./vocab.mjs";

export const CONTRACT = Object.freeze(["list", "select", "serialize", "validate", "compare", "plan", "apply", "verify", "images", "revert", "recover", "madeSure", "idOf", "label", "paths", "needs", "has"]);

export function providersOf(list) {
  const broken = list.flatMap((p) => CONTRACT.filter((name) => typeof p[name] !== "function").map((name) => `${p.category}.${name}`));
  if (broken.length) throw new TypeError(`a transfer provider does not hold to its contract: ${broken.join(", ")}`);
  return list;
}

// The categories a person may name: a category that travels with another is not one of its own.
export const categoriesOf = (providers) => providers.filter((p) => !p.under).map((p) => p.category);

export function chosenBy(providers, names) {
  if (!names) return providers;
  const strangers = names.filter((n) => !categoriesOf(providers).includes(n));
  if (strangers.length) throw refused("CATEGORY_UNKNOWN", `there is no category called that — ask for ${categoriesOf(providers).join(", ")}`);
  return providers.filter((p) => names.includes(p.category) || names.includes(p.under));
}

// ---- what a record is held to ------------------------------------------------------------------------------------
//
// One list for both directions, so a package this engine writes is one it would open: a record that would be refused on
// arrival stays behind instead. In order, and the first that fails is the reason -- what a record IS comes before what
// it says, and a value is looked at only once its owner says it has the shape its owner writes. `names` answers whether
// a value names this machine, which only a record that is LEAVING is asked.
const HELD = [
  { reason: "not-valid", broken: (p, e) => [...p.validate(e), ...(entryFindings(e).length ? [EXCLUSIONS["not-valid"]] : [])] },
  { reason: "not-valid", broken: (p, e) => (p.idOf(e.value) === e.id ? [] : ["its id is not the one its content has"]) },
  { reason: "secret-shaped", broken: (p, e) => said("secret-shaped", secretShaped(e.value)) },
  { reason: "unprintable", broken: (p, e) => said("unprintable", unprintable(e.value)) },
  { reason: "speaks-as-orbit", broken: (p, e) => said("speaks-as-orbit", speaksAsOrbit(p.lines?.(e.value) ?? e.value)) },
  { reason: "names-this-machine", broken: (p, e, names) => said("names-this-machine", names(e.value)) },
  { reason: "unsafe-path", broken: (p, e) => said("unsafe-path", p.paths(e.value).some(unsafePath)) },
  { reason: "too-large", broken: (p, e) => said("too-large", oversized(e)) },
];

const said = (reason, broken) => (broken ? [EXCLUSIONS[reason]] : []);

const NAMES_NOTHING = () => false;

// -> { reason, says } for the first rule a record breaks, or null. What it says is the rule, never the value.
export function brokenBy(provider, entry, names = NAMES_NOTHING) {
  for (const rule of HELD) {
    const says = rule.broken(provider, entry, names);
    if (says.length) return { reason: rule.reason, says: says[0] };
  }
  return null;
}
