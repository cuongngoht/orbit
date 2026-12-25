// The ONE real binding of a transfer (src/transfer/, 0.7.0, ADR 0066): every owner of something portable, built over this
// checkout's store the way its own CLI builds it, handed to an engine that imports none of them. cli/transfer.mjs calls
// it, and so would a page: there is one way in.
//
//   transferWorld(env, { cwd, pluginRoot, nativeFactory, door, actor }) -> the `world` src/transfer/index.mjs names
//
// Three bindings. A preview gets the one that cannot write: reading a damaged record otherwise logs that it was read. And a
// rollback the one that waits for the disk with every record it writes, where an import waits only with those that take the
// place of another (src/store/atomic.mjs).
// None gets a git that can reach a network (`offline`): a package names commits this checkout may not have.
// Whatever a command does not ask for is not built -- `history` loads no extension, and `export` no registry.
import { homedir, hostname, userInfo } from "node:os";
import { basename, resolve } from "node:path";
import { architectureContext, scanRoots } from "../../src/architecture/context.mjs";
import { trackedSet } from "../../src/architecture/record.mjs";
import { architectureTransfer } from "../../src/architecture/transfer.mjs";
import { engineeringContext } from "../../src/engineering/context.mjs";
import { engineeringTransfer } from "../../src/engineering/transfer.mjs";
import { Blocked, Refused } from "../../src/errors.mjs";
import { withExtensions } from "../../src/extensions/index.mjs";
import { createSourceTree } from "../../src/frontend/composite.mjs";
import { asRead } from "../../src/frontend/reading.mjs";
import { knowledgeContext } from "../../src/knowledge/context.mjs";
import { declaredClaims } from "../../src/knowledge/declared.mjs";
import { organizationPaths } from "../../src/knowledge/store.mjs";
import { knowledgeTransfers } from "../../src/knowledge/transfer.mjs";
import { catalogLayer, offerLayers, roomLayers } from "../../src/knowledge/vocabulary.mjs";
import { learnContext } from "../../src/learn/context.mjs";
import { lessonsTransfer, machinesOf } from "../../src/learn/transfer.mjs";
import { hostNames, namesOneOf } from "../../src/portable.mjs";
import { physical } from "../../src/project/boundary.mjs";
import { projectIdentity, revisionRelation } from "../../src/project/identity.mjs";
import { gitValue, offline, storeBase } from "../../src/project/repository.mjs";
import { effectiveResourcesOf } from "../../src/resources/compose.mjs";
import { createContext } from "../../src/run/context.mjs";
import { runtimeProject } from "../../src/runtime/context.mjs";
import { createGeneratedSkills } from "../../src/skill-factory/store.mjs";
import { playbookTransfer } from "../../src/skill-factory/transfer.mjs";
import { ALWAYS } from "../../src/store/atomic.mjs";
import { damageHeard, readOnlyIo } from "../../src/store/guard.mjs";
import { realIo } from "../../src/store/io.mjs";
import { watched } from "../../src/transfer/apply.mjs";
import { namesThisMachine } from "../../src/transfer/guard.mjs";
import { blockedBy } from "../../src/transfer/machine.mjs";
import { providersOf } from "../../src/transfer/providers.mjs";
import { createTransfers } from "../../src/transfer/room.mjs";
import { engineVersion } from "../../src/version.mjs";
import { automationAt, realWorld } from "../orbit-control/world.mjs";
import { depsOf } from "../orbit-help/factory.mjs";
import { resolvedOne } from "../orbit-help/invoke.mjs";

const now = () => new Date().toISOString();

const lazy = (make) => {
  let made = null;
  return () => (made ??= make());
};

// What a transfer may not look at is said, and never taken for what is not there.
const diskOf = (deps = {}) => realIo({ ...deps, strict: true });

export function transferWorld(env, opts) {
  const { paths, away } = checkoutAt(env, opts.cwd);
  const c = { env, opts, paths, exec: offline(env), readable: readOnlyIo(diskOf()) };
  c.shipped = lazy(() => contractOf(c, null).shipped.provides);
  return { here: paths && hereOf(paths, (root, args) => gitValue(root, args, c.exec)), away, reads: () => bound(c, false), writes: () => bound(c, true), undoes: () => bound(c, ALWAYS), files: diskOf(), at: (path) => resolve(opts.cwd, fromHome(path)), stores: storesOf(env, paths), ships: (capability) => c.shipped().has(capability), door: opts.door, actor: opts.actor, now, engine: engineVersion() };
}

// A shell reads `~` where a word begins, and leaves it alone behind `--output=`.
const fromHome = (path) => path.replace(/^~(?=$|[\\/])/, () => homedir());

// No paths where there is no checkout: a package can still be looked at there, and nothing else. `away` is why there are
// none in one that is there: its store is damaged, may not be entered, or was put where none may be. A project known by an
// id somebody declared is known by its binding alone, so one that may not be looked at is said too: the store its remote
// names is another, and empty.
function checkoutAt(env, cwd) {
  try { return { paths: seen(runtimeProject(env, cwd).paths), away: null }; }
  catch (e) { return { paths: null, away: awayOf(blockedBy(e), cwd) }; }
}

const seen = (paths) => (diskOf().exists(paths.bindingFile), paths);

function awayOf(e, cwd) {
  if (!(e instanceof Refused || e instanceof Blocked)) throw e;
  return gitValue(cwd, ["rev-parse", "--show-toplevel"]) ? e : null;
}

// The folders no line names by their whole path. One that is refused as the place for a store is named, as it was typed.
function storesOf(env, paths) {
  try { return paths ? [paths.storeRoot, paths.storeBase] : [storeBase(env)]; }
  catch { return []; }
}

const hereOf = (paths, git) => ({ name: basename(paths.root), key: paths.storeKey, identity: projectIdentity(paths, git), relationTo: (commit) => revisionRelation(paths.root, commit, git) });

// ---- what is this machine's alone, and stays on it -------------------------------------------------------------------

const wherever = (...folders) => [...new Set(folders.filter(Boolean).flatMap((p) => [p, physical(p)]))];

// Whoever uses it: their account, and the folder an account is given. A container may run as somebody no file of it names.
function account() {
  try { return userInfo().username; }
  catch { return null; }
}

// Every machine known here: this one, and each one a run or a lesson says it happened on.
const machines = (p, learn) => [hostname(), ...p.base.memory.runs(Infinity).map((r) => r.host), ...machinesOf(learn)];

// The project says a name itself when a tracked file does, or is called by it. Asked only about a name some record says,
// and while git cannot answer, the name is taken for a machine's.
const saidBy = (source) => (name) => source.says(name) === true || (source.files() ?? []).some(namesOneOf([name]));

const ownOf = ({ paths }, p, learn) => namesThisMachine({
  folders: wherever(homedir(), paths.storeRoot, paths.storeBase),
  homes: wherever(homedir()),
  checkouts: wherever(paths.root, paths.repoRoot),
  names: [account(), basename(homedir()), ...new Set(machines(p, learn).flatMap(hostNames))],
  said: saidBy(p.source),
});

// Made when the first record is asked about: an import asks it of none.
const namesOf = (...own) => ((asked) => (value) => asked()(value))(lazy(() => ownOf(...own)));

const contractOf = (c, resolve) => depsOf(c.opts.pluginRoot, c.readable, resolve);

// ---- what this project and its people declared -------------------------------------------------------------------------

// What Orbit learned is not in the screen map, and no owner here asks for it: one that nobody can read stops no transfer.
const NO_MAP = { graph: {} };

async function loaded(c) {
  const base = await withExtensions(createContext(NO_MAP, c.env, c.opts.cwd));
  const x = { base, source: asRead(createSourceTree(scanRoots(base), c.exec)), organization: organizationPaths(storeBase(c.env)) };
  const { know } = knowledgeContext(base, c.env, { io: c.readable, source: x.source });
  offerLayers(base.knowledge, [catalogLayer(c.opts.pluginRoot, c.readable), ...roomLayers(c.readable, x.organization.vocabulary, "organization"), ...roomLayers(c.readable, know.paths.vocabulary, "project")]);
  return { ...x, effective: lazy(() => effectiveResourcesOf({ ...realWorld({ pluginRoot: c.opts.pluginRoot, projectRoot: base.project.root, env: c.env, nativeFactory: c.opts.nativeFactory }), capabilities: () => base.capabilities.list() })) };
}

// ---- every owner, over one store -------------------------------------------------------------------------------------

// The watch begins before anything of the store is read, and what was declared is read each time: an import brings words
// for relations too, and a claim means what they say.
async function bound(c, durable) {
  const [meanwhile, p, damage] = [watched(createTransfers(c.paths.storeRoot, c.readable)), await loaded(c), damageHeard()];
  const deps = { source: p.source, ...(durable ? { durable, strict: true, heard: damage.note } : { io: readOnlyIo(diskOf(), damage.note) }) };
  const ctx = knowledgeContext(p.base, c.env, deps);
  const others = { arch: architectureContext(p.base, c.env, deps), eng: engineeringContext(p.base, c.env, deps), learn: learnContext(p.base, c.env, deps).learn };
  return { providers: ownersOf(c, p, { ctx, ...others }), t: createTransfers(ctx.store.root, ctx.io), meanwhile, notes: damage.says, names: namesOf(c, p, others.learn) };
}

// In the order one needs the next: they are written in it, and taken back in its reverse.
function ownersOf(c, p, { ctx, arch, eng, learn }) {
  const [vocabulary, claims, gaps] = knowledgeTransfers({ ...ctx, parts: p.base.knowledge, now, tracked: () => trackedSet(ctx.source.files() ?? []), declared: () => declaredClaims(ctx.io, p.organization.claims, "organization"), effective: p.effective });
  const deps = () => contractOf(c, (capability) => resolvedOne(p.effective(), capability));
  const playbooks = playbookTransfer({ store: createGeneratedSkills(ctx.store.root, ctx.io), deps, values: () => automationAt(ctx.io, c.env, ctx.store.root) });
  return providersOf([vocabulary, architectureTransfer(arch), claims, gaps, playbooks, engineeringTransfer({ ...eng, now }), lessonsTransfer({ learn, head: () => p.base.frontend.commit() })]);
}
