// WHAT IS ON A DISK WHEN THE POWER COMES BACK: what a file system promises, and nothing kinder.
//
//   what a file HOLDS       is there for certain once the file was flushed. Until then a new one may be a name with nothing
//                           in it, or as many zeros; one that was added to may have lost its end; and one written over in
//                           place may be what it was, nothing, or what it became
//   what a file is CALLED   is there for certain once the FOLDER it is in was flushed: until then it may not be there yet,
//                           one that was given up may be back, and of two put in one place either may be found, never neither
//
// A disk of test/fakes/io.mjs writes down what is done to it from the day it is told to (`rememberedFrom`), and
// `powerCut(disk, seed)` is another one, as somebody finds it. Everything there before that day was written long ago. The
// seed says what was lost, so a cut that went wrong can be looked at again; in turn
//
//   everything a disk was told after some moment      a journaling file system, which keeps names in the order they came
//   or folder by folder                               what one that is asked for nothing may do
//   or each change of a name by itself                the same
//
// and always what nobody flushed of each file. A change of a name is never kept without the ones before it of that name.
import { basename, dirname } from "node:path";
import { fakeIo } from "./io.mjs";

const isFolder = (node) => node?.names instanceof Map;

const folder = (names = new Map()) => ({ names, first: new Map(names) });

const parts = (path) => path.split(/[\\/]/).filter(Boolean);

const nodeAt = (d, path) => parts(path).reduce((node, name) => (isFolder(node) ? node.names.get(name) : undefined), d.root);

export function rememberedFrom(disk) {
  disk.state.log = [];
  disk.state.began = { files: new Map(disk.files), dirs: new Set(disk.dirs) };
  return disk;
}

// ---- what was done to it --------------------------------------------------------------------------------------------------

// One change of one name, or the two a rename is: they are kept together, or not at all.
function changed(d, ...names) {
  d.steps.push({ names, sure: false });
  for (const [where, name, node] of names) node ? where.names.set(name, node) : where.names.delete(name);
}

function madeAt(d, path, node) {
  changed(d, [folderAt(d, dirname(path)), basename(path), node]);
  return node;
}

const folderAt = (d, path) => (parts(path).length === 0 ? d.root : nodeAt(d, path) ?? madeAt(d, path, folder()));

const fileAt = (d, path) => nodeAt(d, path) ?? madeAt(d, path, { sure: undefined, now: "" });

function gone(d, path) {
  const node = nodeAt(d, path);
  if (isFolder(node)) for (const name of [...node.names.keys()]) gone(d, `${path}/${name}`);
  if (node) changed(d, [folderAt(d, dirname(path)), basename(path), null]);
}

function flushed(d, path) {
  const node = nodeAt(d, path);
  if (!isFolder(node)) return void (node.sure = node.now);
  for (const step of d.steps) step.sure ||= step.names.some(([where]) => where === node);
}

const DOES = {
  write: (d, path, text) => void (fileAt(d, path).now = text),
  append: (d, path, text) => void (fileAt(d, path).now += text),
  folder: (d, path) => folderAt(d, path),
  rename: (d, from, to) => changed(d, [folderAt(d, dirname(from)), basename(from), null], [folderAt(d, dirname(to)), basename(to), nodeAt(d, from)]),
  gone,
  flush: flushed,
};

function longAgo({ files, dirs }) {
  const d = { root: folder(), steps: [] };
  for (const path of dirs) folderAt(d, path);
  for (const [path, text] of files) Object.assign(fileAt(d, path), { sure: text, now: text });
  for (const where of foldersIn(d.root)) where.first = new Map(where.names);
  return { ...d, steps: [] };
}

const foldersIn = (node) => (isFolder(node) ? [node, ...[...node.names.values()].flatMap(foldersIn)] : []);

// ---- and what became of it --------------------------------------------------------------------------------------------------

// The same numbers for the same seed.
function numbersFrom(seed) {
  const at = { now: seed * 7919 };
  return () => (at.now = (at.now * 1103515245 + 12345) % 2147483648) / 2147483648;
}

const LOST = [
  (next, steps) => ((until) => (_, nth) => nth < until)(Math.floor(next() * (steps.length + 1))),
  (next) => ((drawn) => (step) => step.names.every(([where]) => drawn.get(where) ?? (drawn.set(where, next() < 0.5), drawn.get(where))))(new Map()),
  (next) => () => next() < 0.5,
];

// From the last to the first, so what is kept brings along whatever had to happen to that name before it.
function keptOf(steps, survives) {
  const [kept, needed] = [new Set(), new Map()];
  const isNeeded = ([where, name]) => needed.get(where)?.has(name) ?? false;
  for (const [step, nth] of steps.map((s, i) => [s, i]).reverse()) {
    if (!step.sure && !survives(step, nth) && !step.names.some(isNeeded)) continue;
    kept.add(step);
    for (const [where, name] of step.names) needed.set(where, (needed.get(where) ?? new Set()).add(name));
  }
  return steps.filter((s) => kept.has(s));
}

const half = (text) => text.slice(0, Math.floor(text.length / 2));

// What may be found in a file, by what of it was flushed and what a program would have read there. In order, and the last
// always holds.
const HOLDS = [
  { when: (sure, now) => sure === now, as: (sure) => [sure] },
  { when: (sure) => sure === undefined, as: (_, now) => ["", "\0".repeat(now.length), now] },
  { when: (sure, now) => now.startsWith(sure), as: (sure, now) => [sure, sure + half(now.slice(sure.length)), now] },
  { when: () => true, as: (sure, now) => [sure, "", now] },
];

function heldBy({ sure, now }, next) {
  const may = HOLDS.find((h) => h.when(sure, now)).as(sure, now);
  return may[Math.floor(next() * may.length)];
}

export function powerCut(disk, seed) {
  const [d, next] = [longAgo(disk.state.began), numbersFrom(seed)];
  for (const [name, ...args] of disk.state.log) DOES[name](d, ...args);
  const kept = keptOf(d.steps, LOST[seed % LOST.length](next, d.steps));
  for (const where of new Set([...foldersIn(d.root), ...d.steps.flatMap((s) => s.names.flatMap(([w, , node]) => [w, ...foldersIn(node)]))])) where.names = new Map(where.first);
  for (const step of kept) for (const [where, name, node] of step.names) node ? where.names.set(name, node) : where.names.delete(name);
  return asFound(disk, d.root, next);
}

function asFound(disk, root, next) {
  const left = fakeIo({ now: disk.now, nowMs: disk.state.nowMs });
  const walked = (node, path) => (isFolder(node) ? [left.dirs.add(path), ...[...node.names].map(([name, below]) => walked(below, `${path}/${name}`))] : left.files.set(path, heldBy(node, next)));
  for (const [name, node] of root.names) walked(node, `/${name}`);
  disk.state.mtimes.forEach((at, path) => left.state.mtimes.set(path, at));
  return left;
}
