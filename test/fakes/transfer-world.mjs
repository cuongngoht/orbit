// ONE MACHINE WITH EVERY OWNER on a disk in memory, and PROCESSES that come and go on it: what a transfer leaves behind is
// asked by killing one at a write of its own and letting the next one find the disk as it was left.
//
//   diskOf()                      the disk, and a clock that moves only when something waits or a test says so
//   processOn(disk, { dies })     an io over it that throws at its `dies`-th write, and at every write after that: a dead
//                                 process releases no lock and tidies nothing. Every process has a pid of its own
//   sleepyOn(disk, { at, run })   one that sleeps right before its `at`-th write, while `run` happens
//   fullOn(disk, { at, lasts })   one whose disk has no room left at its `at`-th write, for `lasts` of them: what takes no
//                                 room still works, and of what did take some, the part that fitted is there
//   settledOn(disk)               the disk, with everything on it written long ago
//   powerCut(disk, seed)          what is on it when the power comes back: what was flushed, and of what was written since
//                                 whatever it had got to, file by file and in no order -- another of them for every seed
//   ownersOn(io, opts)            { providers, t, stands() }: every provider and the transfers room, built the way a new
//                                 command builds them -- nothing remembered from the last one. opts: { source, files,
//                                 resolve(capability) for a machine where not everything is provided }
//   packageHolding(records, at)   a package holding exactly these values, as another machine would have sealed it
//   commandWorld(disk, opts)      the `world` src/transfer/index.mjs runs its commands in, over that machine: what the real
//                                 one binds (skills/orbit-transfer/bind.mjs), and every owner built again per command
import { createArchitecture } from "../../src/architecture/store.mjs";
import { architectureTransfer } from "../../src/architecture/transfer.mjs";
import { effectiveOf } from "../../src/automation/settings.mjs";
import { createEngineering } from "../../src/engineering/store.mjs";
import { engineeringTransfer } from "../../src/engineering/transfer.mjs";
import { createKnowledgeParts } from "../../src/extensions/knowledge-parts.mjs";
import { knowledgeTransfers } from "../../src/knowledge/transfer.mjs";
import { offerLayers, roomLayers } from "../../src/knowledge/vocabulary.mjs";
import { createLessons } from "../../src/learn/lessons.mjs";
import { lessonsTransfer } from "../../src/learn/transfer.mjs";
import { createGeneratedSkills } from "../../src/skill-factory/store.mjs";
import { playbookTransfer } from "../../src/skill-factory/transfer.mjs";
import { byId } from "../../src/portable.mjs";
import { readOnlyIo } from "../../src/store/guard.mjs";
import { blank } from "../../src/store/atomic.mjs";
import { realIo } from "../../src/store/io.mjs";
import { COMMANDS } from "../../src/transfer/index.mjs";
import { entryOf, opened, packageText, sealed } from "../../src/transfer/package.mjs";
import { providersOf } from "../../src/transfer/providers.mjs";
import { createTransfers } from "../../src/transfer/room.mjs";
import { depsOf } from "../../skills/orbit-help/factory.mjs";
import { knowledgeWorld } from "./knowledge.mjs";
import { fakeIo } from "./io.mjs";
import { memorySource } from "./source.mjs";

export const ROOT = "/store";

export const TREE = { "src/orders/place.mjs": "place", "src/stock/reserve.mjs": "reserve", "src/billing/invoice.mjs": "invoice", "test/orders.test.mjs": "tests" };

export const diskOf = (opts = {}) => fakeIo({ now: () => "2026-12-23T09:00:00.000Z", nowMs: Date.parse("2026-12-23T09:00:00.000Z"), ...opts });

const WRITES = ["write", "writePrivate", "append", "mkdir", "ensureDir", "ensurePrivateDir", "copy", "rename", "remove", "removeFile"];

export class Died extends Error {}

// `torn`: what it was appending when it died reached the disk only in part, as a write cut short does.
const pids = { next: 5000 };

export function processOn(disk, { dies = Infinity, torn = false } = {}) {
  const life = { writes: 0, appends: [] };
  const written = (name) => (...args) => {
    life.writes += 1;
    if (name === "append") life.appends.push(life.writes);
    if (life.writes < dies) return disk[name](...args);
    if (life.writes === dies && torn && name === "append") disk.append(args[0], args[1].slice(0, Math.floor(args[1].length / 2)));
    throw new Died(`the process died at write ${life.writes} (${name})`);
  };
  return { life, io: { ...disk, pid: (pids.next += 1), ...Object.fromEntries(WRITES.map((name) => [name, written(name)])) } };
}

export function sleepyOn(disk, { at, run }) {
  const { io, life } = processOn(disk);
  const slept = { yet: false };
  const waits = (name) => (...args) => {
    if (life.writes + 1 === at && !slept.yet) (slept.yet = true, run());
    return io[name](...args);
  };
  return { ...io, ...Object.fromEntries(WRITES.map((name) => [name, waits(name)])) };
}

// What needs room on a disk, and what is there of it when there was not enough. A full disk still renames and removes, and
// gives back what it holds.
const half = (text) => text.slice(0, Math.floor(text.length / 2));

const FITTED = {
  write: (disk, [path, text]) => disk.write(path, half(text)),
  writePrivate: (disk, [path, text]) => disk.writePrivate(path, half(text)),
  append: (disk, [path, text]) => disk.append(path, half(text)),
  copy: (disk, [from, to]) => disk.write(to, half(disk.read(from) ?? "")),
  mkdir: () => {},
  ensureDir: () => {},
  ensurePrivateDir: () => {},
  // a system that says a write is done before it has looked for room finds out here
  flush: () => {},
};

// A folder that is there already is made again for nothing.
const takesNone = (disk, name, [path]) => name.startsWith("ensure") && disk.exists(path);

export const systemError = (code, syscall, path) => Object.assign(new Error(`${code}: as the system says it, ${syscall}${path ? ` '${path}'` : ""}`), { code, syscall, errno: -1, ...(path ? { path } : {}) });

export function fullOn(disk, { at, lasts = Infinity }) {
  const life = { writes: 0 };
  const written = (name) => (...args) => {
    if (takesNone(disk, name, args) || (life.writes += 1) < at || life.writes >= at + lasts) return disk[name](...args);
    FITTED[name](disk, args);
    throw systemError("ENOSPC", "write");
  };
  return { life, io: { ...disk, pid: (pids.next += 1), ...Object.fromEntries(Object.keys(FITTED).map((name) => [name, written(name)])) } };
}

export function settledOn(disk) {
  disk.state.flushed.clear();
  for (const path of disk.files.keys()) disk.flush(path);
  return disk;
}

// What may be there of a file, by what of it was on the disk for certain and what a program would have read there. A new
// one may be nothing but a name. In order, and the last always holds.
const HALF_WRITTEN = [
  { when: (sure, now) => sure === now, as: (sure) => [sure] },
  { when: (sure) => sure === undefined, as: (_, now) => [null, "", now] },
  { when: (_, now) => now === undefined, as: (sure) => [sure, null] },
  { when: (sure, now) => now.startsWith(sure), as: (sure, now) => [sure, sure + half(now.slice(sure.length)), now] },
  { when: () => true, as: (sure, now) => [sure, now] },
];

export function powerCut(disk, seed) {
  const [left, next] = [diskOf({ nowMs: disk.state.nowMs }), numbersFrom(seed)];
  disk.dirs.forEach((path) => left.dirs.add(path));
  disk.state.mtimes.forEach((at, path) => left.state.mtimes.set(path, at));
  for (const path of new Set([...disk.state.flushed.keys(), ...disk.files.keys()])) {
    const [sure, now] = [disk.state.flushed.get(path), disk.files.get(path)];
    const found = HALF_WRITTEN.find((h) => h.when(sure, now)).as(sure, now);
    const text = found[Math.floor(next() * found.length)];
    if (text !== null) left.files.set(path, text);
  }
  return left;
}

// The same ones for the same seed, so a cut that went wrong can be looked at again.
function numbersFrom(seed) {
  const at = { now: seed * 7919 };
  return () => (at.now = (at.now * 1103515245 + 12345) % 2147483648) / 2147483648;
}

// Long enough for the lock a dead process left to be known for what it is.
export const later = (disk) => void (disk.state.nowMs += 10 * 60 * 1000);

const PROVIDED = (capability) => ({ capability, outcome: "provided", met: true, status: "selected", provider: { kind: "capability", id: "x", key: "project:x", ownership: "project" } });

const shippedWith = (resolve) => depsOf(new URL("../..", import.meta.url).pathname, realIo(), resolve);

const SHIPPED = shippedWith(PROVIDED);

const SETTINGS = effectiveOf([{ by: "machine", content: { skillFactory: { reuseFirst: false } } }]).values;

export function ownersOn(io, opts = {}) {
  const source = opts.source ?? memorySource(opts.files ?? TREE);
  const parts = createKnowledgeParts();
  const world = knowledgeWorld({ io, source, parts, relations: [{ id: "causes", role: "consequence" }, { id: "made-with", role: "implementation", cardinality: "one" }] });
  offerLayers(parts, roomLayers(io, world.know.paths.vocabulary, "project"));
  const arch = createArchitecture(ROOT, io);
  const store = createGeneratedSkills(ROOT, io);
  const building = { eng: createEngineering(ROOT, io), io, source, now: io.now };
  const learn = createLessons(ROOT, io);
  const providers = providersOf([...knowledgeTransfers(world).slice(0, 1), architectureTransfer({ arch, source }), ...knowledgeTransfers(world).slice(1), playbookTransfer({ store, deps: () => (opts.resolve ? shippedWith(opts.resolve) : SHIPPED), values: () => SETTINGS }), engineeringTransfer(building), lessonsTransfer({ learn, head: () => HEAD })]);
  return { arch, know: world.know, world, eng: building.eng, building, learn, store, source, providers, t: createTransfers(ROOT, io), stands: () => standing(io, { arch, know: world.know, store, eng: building.eng, learn }) };
}

// What each owner would answer about everything it keeps -- never how its files happen to be spelled or in which order a
// disk lists them, nor what a process that died in the middle of writing one left beside it under a name nobody reads, nor
// a file with nothing in it.
const standing = (io, { arch, know, store, eng, learn }) => ({
  facts: arch.all().sort(byId),
  baselines: arch.model().model?.scopes ?? null,
  claims: know.all().sort(byId),
  gaps: know.opportunities(),
  words: io.list(know.paths.vocabulary).filter((name) => name.endsWith(".json")).sort().map((name) => [name, io.read(`${know.paths.vocabulary}/${name}`)]).filter(([, text]) => !blank(text)),
  drafts: store.drafts().sort().map((id) => [id, io.list(store.draftDir(id)).sort().map((name) => [name, io.read(`${store.draftDir(id)}/${name}`)])]),
  registry: store.registry(),
  building: eng.all().sort(byId),
  lessons: learn.all().sort(byId),
});

export const REMOTE = `repo-${"b".repeat(64)}`;

// The build this machine's checkout is at, which is the one a package says it was read at unless a test says otherwise.
export const HEAD = "abcdef1";

// records: [[provider, value, origin]]
export function packageHolding(records, { at = "2026-12-22T08:00:00.000Z" } = {}) {
  const rooms = [...new Set(records.map(([p]) => p.category))];
  const entries = (category) => records.filter(([p]) => p.category === category).map(([p, value, origin = {}]) => entryOf(p.idOf(value), value, { commit: HEAD, at, ...origin }));
  const categories = Object.fromEntries(rooms.map((category) => [category, { schemaVersion: 1, entries: entries(category) }]));
  return opened(packageText(sealed({ project: { bound: REMOTE, remote: REMOTE, commit: HEAD, branch: "main" }, selection: {}, categories, createdAt: at, engine: "0.7.0" })));
}

// ---- the commands, over one machine -----------------------------------------------------------------------------------

const HERE = { name: "product", key: REMOTE, identity: { bound: REMOTE, remote: REMOTE, lineage: ["1".repeat(40)], commit: "abcdef1".padEnd(40, "0"), branch: "main" }, relationTo: () => "same" };

// opts: { here (null outside a checkout), io (a process's own), actor(planId, preview), names, ships, ...what ownersOn takes }
export function commandWorld(disk, opts = {}) {
  const io = opts.io ?? disk;
  const notes = [];
  const preview = () => ownersOn(readOnlyIo(io, (n) => notes.push(n.say)), opts);
  return {
    here: opts.here === undefined ? HERE : opts.here && { ...HERE, ...opts.here },
    reads: () => ({ ...preview(), notes, names: opts.names ?? (() => false) }),
    writes: () => ownersOn(io, opts),
    files: io,
    at: (path) => path,
    stores: [ROOT],
    ships: opts.ships ?? ((capability) => capability === "repository.read"),
    door: "terminal",
    actor: opts.actor ?? (() => ({ door: "terminal", human: false, tty: false, confirmed: null })),
    now: io.now,
    engine: "0.7.0",
  };
}

// One command as a terminal runs it: its answer, what it says, and the code it exits with.
export async function asked(world, name, ...args) {
  const entry = COMMANDS[name];
  const answer = await entry.run(world, args);
  return { answer, says: entry.say(answer), code: entry.code?.(answer) ?? 0 };
}
