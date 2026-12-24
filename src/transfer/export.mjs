// WHAT LEAVES, and where it is put (0.7.0, ADR 0066).
//
//   listing(world, request)    what this project keeps that another machine could use, and what stays here and why
//   exporting(world, request)  the same sealed into one file: a preview of it, or -- applied -- the file
//
// A file is written whole or not at all: under another name first, read back, and only then given its own. Nothing is ever
// written over, which is looked at again right before that. And nothing is written inside a repository: what a project's
// machines learned would then be one commit away from everybody who may read the code.
//
// `world` is what the composition root binds (skills/orbit-transfer/bind.mjs).
import { dirname, join } from "node:path";
import { Blocked } from "../errors.mjs";
import { canonicalJson, short } from "../hash.mjs";
import { physical, repositoryAt } from "../project/boundary.mjs";
import { present } from "../portable.mjs";
import { moveRetried } from "../store/atomic.mjs";
import { namedOpen } from "./account.mjs";
import { newId } from "./apply.mjs";
import { excludedCounts, gathered, reasonSays } from "./gather.mjs";
import { refused, textOf } from "./guard.mjs";
import { projectOf } from "./identity.mjs";
import { blockedBy } from "./machine.mjs";
import { openPackage, opened, packageText, sealed, unsaid } from "./package.mjs";
import { EXTENSION, LIMITS, NEVER, PLAINLY, TRANSFER, UNDONE } from "./vocab.mjs";

// `away` is what whoever looked for the project ran into in a checkout that is there, and is said as it was found.
export function atHome(world) {
  if (!world.here) throw world.away ?? refused("NO_CHECKOUT", "a transfer moves what ONE project knows, and no Git checkout of one can be seen here — run it inside the project's checkout, on a machine where `git` can be run");
  return world.here;
}

// What is here, judged. Where an import has come or gone while it was looked at, all of it is asked again, by owners bound
// anew: one may keep what it has read.
async function leaving(world, request) {
  const { again, ...x } = await lookedOver(world, request.asked);
  return again ? leaving(world, request) : x;
}

// `unreadable` is what an owner could not read as it was asked: no record of it can leave, and somebody who carries the
// file away should know that there was more. Of an import that is not over (`open`) they should know that this may be a
// part of what it brings.
async function lookedOver(world, asked) {
  const [here, { providers, t, notes, names, meanwhile }] = [atHome(world), await world.reads()];
  const found = gathered(providers, asked, names);
  return { here, providers, packages: t.packages, asked, names, found, unreadable: [...new Set(notes)], ...meanwhile() };
}

// ---- what there is -----------------------------------------------------------------------------------------------------

const WHOLE = [{ run: `${TRANSFER} export --all`, says: "shows what one package of all of it would be, and writes nothing" }];

export async function listing(world, request) {
  const x = await leaving(world, request);
  const categories = partsOf(x, request.asked.only ? recordsOf : () => ({}));
  return { project: projectOf(x.here), categories, unfinished: namedOpen(x.open), unreadable: x.unreadable, never: NEVER, next: categories.some((c) => c.leaves) ? WHOLE : [] };
}

const partsOf = (x, more = () => ({})) => x.providers.filter((p) => Object.hasOwn(x.found.categories, p.category)).map((provider) => partOf(provider, x.found, more));

function partOf(provider, found, more) {
  const [entries, stayed] = [found.categories[provider.category].entries, found.excluded.filter((e) => e.category === provider.category)];
  return { category: provider.category, title: provider.title, leaves: entries.length, stays: excludedCounts(stayed).map(({ reason, count }) => ({ reason, says: reasonSays(provider, reason), count })), ...more(provider, entries, stayed) };
}

// Each record by name, for whoever asked about one category. One that stays is named by its id and never by its words:
// what is wrong with it may be what it says.
const recordsOf = (provider, entries, stayed) => ({ records: [...entries.map((e) => ({ id: e.id, label: provider.label(e.value), stays: null })), ...stayed.map((e) => ({ id: e.id, label: null, stays: reasonSays(provider, e.reason) }))] });

// ---- one package of it -------------------------------------------------------------------------------------------------

// One that another session was quicker with is asked for again from the start: what it would have written is there by now.
export async function exporting(world, request) {
  const x = await packed(world, request);
  const { state, writes, does, next } = OUTCOMES.find((o) => o.when(x));
  const transfer = await does(world, x);
  return writes && transfer === null ? exporting(world, request) : { state, ...answerOf(world, x), transfer, next: next(x) };
}

async function packed(world, request) {
  const x = await leaving(world, request);
  const text = packageText(sealed({ project: projectSaid(x), selection: askedSaid(x), categories: x.found.categories, requires: x.found.requires, excluded: excludedCounts(x.found.excluded), createdAt: world.now(), engine: world.engine }));
  const made = { ...x, request, text, bytes: Buffer.byteLength(text), doc: held(text) };
  return { ...made, records: Object.values(made.doc.manifest.counts).reduce((n, count) => n + count, 0), place: placeOf(world, made) };
}

// A branch is called whatever whoever made it called it, and often after themselves: one that says whose machine this is
// stays, like one no package may say, and the commit says as well which tree this was read from.
const projectSaid = ({ here, names }) => ((branch) => ({ ...here.identity, branch: names(branch) || unsaid(branch) ? null : branch }))(here.identity.branch);

// What was asked for is said in the file, for what of it is there. What stayed is only counted, whether it was asked to
// stay or could not leave: a name that was left out and written down beside it is not left out.
const askedSaid = ({ asked: { except, skills, provides, ...selection }, providers, found }) => ((went) => present({ ...selection, skills: skills?.filter(went), provides: provides?.filter(went) }))(among(providers, found));

function among(providers, found) {
  const went = new Set(providers.flatMap((p) => (found.categories[p.category]?.entries ?? []).flatMap((e) => [e.id, ...(p.offers?.(e.value) ?? []).map((o) => o.id)])));
  return (word) => went.has(word.split(":")[0]);
}

// Opened the way the other machine will open it, before anybody is told it is there.
function held(text) {
  if (Buffer.byteLength(text) > LIMITS.packageBytes) throw refused("PACKAGE_TOO_LARGE", `all of it is more than the ${LIMITS.packageBytes / 1024 / 1024} MiB one package may be — export part of it by name, with --only`);
  return opened(text);
}

const CARRIED = [{ run: null, says: "carry the file to the other machine, and import it from inside its checkout of this project: `transfer.mjs import`, or /orbit-transfer import" }];

// In order: what becomes of the file.
const OUTCOMES = [
  { state: "NOTHING", when: (x) => x.records === 0, does: (world, x) => nothing(x), next: () => [] },
  { state: "UNCHANGED", when: (x) => x.place.same, does: () => null, next: () => CARRIED },
  { state: "PREVIEW", when: (x) => !x.request.apply, does: () => null, next: (x) => [{ ...x.request.again("--apply"), says: "writes it" }] },
  { state: "WRITTEN", writes: true, when: () => true, does: (world, x) => put(world, x), next: () => CARRIED },
];

function nothing(x) {
  const stays = partsOf(x).flatMap((p) => p.stays.map((s) => `${p.title}: ${s.count}, and each ${s.says}`));
  if (x.request.apply) throw refused("NOTHING_TO_EXPORT", stays.length ? `there is nothing to export, because all of what was asked for stays here — ${stays.join("; ")}` : "there is nothing to export: this project keeps nothing of what was asked for yet");
  return null;
}

const answerOf = (world, x) => ({ project: projectOf(x.here), categories: partsOf(x), records: x.records, package: { id: x.doc.packageId, bytes: x.bytes, ...PLAINLY }, path: x.place.path, needs: needsOf(world, x.found), circles: x.found.circles, named: namedIn(x), unfinished: namedOpen(x.open), unreadable: x.unreadable, never: NEVER });

// What the other machine has to provide itself, and what provides it here and cannot leave.
const needsOf = (world, found) => found.requires.map((r) => ({ ...r, shipped: world.ships(r.capability), held: found.heldBack.filter((h) => h.capability === r.capability).map(({ category, id, reason }) => ({ category, id, reason })) }));

// What a record that was kept back is still spoken of by, in the words of what leaves.
const namedIn = ({ providers, found }) => found.named.map(({ id, by }) => ({ id, by: by.map((r) => ({ ...r, label: labelOf(providers, found, r) })) }));

const labelOf = (providers, found, { category, id }) => providers.find((p) => p.category === category).label(found.categories[category].entries.find((e) => e.id === id).value);

// ---- where it goes -----------------------------------------------------------------------------------------------------

// Two exports of one state of a project are one file: its name is over everything in it but when it was made, and by
// which engine. It says nothing else -- no project's name and no folder's.
const bodyOf = (doc) => canonicalJson({ ...doc, createdAt: undefined, engine: undefined, integrity: undefined });

const nameOf = (doc) => `${doc.packageId}-${short(bodyOf(doc), 8)}${EXTENSION}`;

const isFolder = (io, path) => io.kind(physical(path)) === "dir";

const PLACES = [
  { when: (p) => p.output === null, path: (p) => join(p.packages, p.name) },
  { when: (p) => isFolder(p.io, p.output), path: (p) => join(p.output, p.name) },
  { when: (p) => p.output.endsWith(EXTENSION) && isFolder(p.io, dirname(p.output)), path: (p) => p.output },
  { when: () => true, path: () => null },
];

const NOT_THERE = [
  { code: "OUTPUT_UNKNOWN", when: (p) => p.path === null, says: `that is no place to write a package — name a folder that is there, or a file in one whose name ends in ${EXTENSION}` },
  { code: "OUTPUT_IN_REPOSITORY", when: (p) => repositoryAt(p.path) !== null, says: "that place is inside a repository, and a package is never kept in one: what this project's machines know would be one commit away from everybody who may read the code — name a folder outside it" },
  { code: "OUTPUT_EXISTS", when: (p) => p.there && !p.same, says: "something else is already there, and an export writes over nothing — name another file" },
];

function placeOf(world, { packages, doc, request }) {
  const asked = { io: world.files, packages, name: nameOf(doc), output: request.output && world.at(request.output) };
  const place = lookedAt(world.files, PLACES.find((p) => p.when(asked)).path(asked), doc);
  const wrong = NOT_THERE.find((n) => n.when(place));
  if (wrong) throw refused(wrong.code, wrong.says);
  return place;
}

const lookedAt = (io, path, doc) => ({ path, there: path !== null && io.kind(path) !== null, same: path !== null && holds(io, path, doc) });

function holds(io, path, doc) {
  try { return bodyOf(openPackage(io, path)) === bodyOf(doc); }
  catch { return false; }
}

// ---- and putting it there ----------------------------------------------------------------------------------------------

// The file first and the line about it after, both while nobody else moves anything in or out of this project. Answers the
// id of what it did, or null where the very same has been put there since it was looked at.
async function put(world, x) {
  const { t } = await world.writes();
  const at = { path: x.place.path, making: `${x.place.path}.${newId()}${UNDONE}`, io: x.request.output ? t.through(world.files) : t.io, files: world.files };
  return t.transact(() => (written(world, x, at) ? noted(t, x, at) : null));
}

function noted(t, x, { io, path }) {
  const id = newId();
  orNoFile(io, path, () => t.begin(id, "exported", { package: x.doc.packageId, digest: x.doc.integrity.fileDigest, path, bytes: x.bytes, counts: x.doc.manifest.counts, selection: x.asked }));
  return id;
}

// Whatever stops it, nothing half written is left where somebody would take it for a package, and no package nothing here
// knows of. And it is on the disk itself, under its name, before anybody is told that it is there: a stick is pulled out
// right after. The name it is made under is its own to do away with, whoever's turn it is by then.
function written(world, x, { io, files, making, path }) {
  const went = orNoFile(files, making, () => moved(world, x, { io, making, path }));
  if (went) orNoFile(io, path, () => (io.flush(path), io.flush(dirname(path))));
  if (!went) files.removeFile(making);
  return went !== null;
}

// Its place was looked at before this had its turn, and may be taken by now: by another export of this project a moment
// ago, or by anything else. Two projects that give one name to two files in the same instant is what is left.
function moved(world, x, { io, making, path }) {
  io.writePrivate(making, x.text);
  readBack(io, making, x.text);
  return placeOf(world, x).same ? null : moveRetried(making, path, io);
}

function orNoFile(io, path, does) {
  try { return does(); }
  catch (e) { throw (io.removeFile(path), unwritten(e)); }
}

function readBack(io, path, text) {
  if (textOf(io, path) !== text) throw new Blocked("what was read back is not what was written, so the package was not kept — write it to another disk");
}

const unwritten = (e) => ((said) => (said === e ? e : new Blocked(`the package could not be written, and nothing of it is left: ${said.message}`)))(blockedBy(e));
