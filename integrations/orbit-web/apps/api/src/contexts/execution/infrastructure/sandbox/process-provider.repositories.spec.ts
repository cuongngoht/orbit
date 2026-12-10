// AN EMPLOYEE'S MANAGED REPOSITORIES, made by the storage worker's own program (repositoryScript) with real git, as the
// development provider runs it: the upstream's own commits and its shallow boundary kept, only what a copy lacks carried,
// accepted work promoted (a fast-forward, a merge, or kept aside when it conflicts), the local line never overwritten --
// and a clone the employee wrote read as DATA: its hooks, fsmonitor and configuration never run, a link never followed, a
// hostile submodule refused, a name with `..` refused before anything runs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { nodeScript, repositoryScript } from "../../../../allocator/scripts/node-scripts.js";
import { NodeProcessPort } from "../../../../infra/process/node-process.js";
import type { RepositoryPromoted, RepositorySynced, RepositoryTransfer } from "../../application/sandbox.port.js";
import { REPOSITORY_GIT, repositoryDir, scratchArea } from "./ids.js";
import { ProcessSandboxProvider } from "./process-provider.js";

const O = "0f1e2d3c-0000-4000-8000-0000000000bb";
const ids = { orbitId: O, employeeId: "emp-1", sandboxId: "sbx-1" };
const REPO = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const OTHER = "16fd2706-8baf-433b-82eb-8c7fada847da";
const COMMITTER = { name: "Nam", email: "emp-1@employees.orbit-web.invalid" };

// Git as the test's own shell runs it: never a hook or an fsmonitor of what it works in, nothing of the machine's
// configuration. `who`: the identity it commits as (none: the repository's own, as an employee's shell in its clone).
const ENV = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const SAFE = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "protocol.file.allow=always"];
const UPSTREAM_DEV = ["-c", "user.name=Upstream Dev", "-c", "user.email=dev@upstream.example"];
function git(cwd: string, args: string[], who: string[] = UPSTREAM_DEV): string {
  const r = spawnSync("git", [...SAFE, ...who, ...args], { cwd, encoding: "utf8", env: ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
const at = (repo: string, ref: string): string | null => {
  const r = spawnSync("git", ["--git-dir", repo, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { encoding: "utf8", env: ENV });
  return r.status === 0 ? r.stdout.trim() : null;
};
function commit(dir: string, files: Record<string, string>, message: string, who: string[] = UPSTREAM_DEV): string {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  git(dir, ["add", "-A"], who);
  git(dir, ["commit", "-q", "--no-verify", "-m", message], who);
  return git(dir, ["rev-parse", "HEAD"], who);
}

// The control plane's side, as RepositoryMirror does it: a bare mirror fetched at a bounded depth, and a pack of what a
// copy lacks (`have`: the upstream revision it holds) -- never thin -- with the boundary commits the pack carries.
function fetchMirror(mirror: string, upstream: string, depth: number): string {
  git(mirror, ["fetch", "--quiet", "--no-tags", `--depth=${depth}`, "--", `file://${upstream}`, "+refs/heads/main:refs/heads/main"]);
  return git(mirror, ["rev-parse", "refs/heads/main"]);
}
function packOf(mirror: string, tip: string, have: string | null): RepositoryTransfer {
  if (have === tip) return { tip, shallow: [], pack: Buffer.alloc(0) };
  const revs = `${tip}\n${have === null ? "" : `^${have}\n`}`;
  const pack = spawnSync("git", ["pack-objects", "--revs", "--stdout", "--quiet"], { cwd: mirror, input: revs, env: ENV }).stdout;
  const commits = new Set(spawnSync("git", ["rev-list", "--stdin"], { cwd: mirror, input: revs, encoding: "utf8", env: ENV }).stdout.split("\n").filter(Boolean));
  const shallow = existsSync(join(mirror, "shallow")) ? readFileSync(join(mirror, "shallow"), "utf8").split("\n").filter((c) => commits.has(c)) : [];
  return { tip, shallow, pack };
}
const objectsIn = (pack: Buffer): number => (pack.length >= 12 ? pack.readUInt32BE(8) : 0);

function wasSynced(r: RepositorySynced): Extract<RepositorySynced, { synced: true }> {
  assert.equal(r.synced, true, JSON.stringify(r));
  return r as Extract<RepositorySynced, { synced: true }>;
}
function wasAnswered(r: RepositoryPromoted): Extract<RepositoryPromoted, { refusal: null }> {
  assert.equal(r.refusal, null, JSON.stringify(r));
  return r as Extract<RepositoryPromoted, { refusal: null }>;
}

describe("an employee's managed repositories, with real git (the development provider)", () => {
  let data: string;
  let upstream: string;
  let mirror: string;
  let provider: ProcessSandboxProvider;
  const marker = (): string => join(data, "ran");
  const managed = (repositoryId = REPO): string => join(data, "root", "workforce", repositoryDir(ids, repositoryId), REPOSITORY_GIT);
  const cloneOf = (assignmentId: string, leaf = "app"): string => join(data, "root", "workforce", scratchArea(ids, assignmentId), "work", "repos", leaf);
  const inClone = (assignmentId: string, files: Record<string, string>, message: string): string => commit(cloneOf(assignmentId), files, message, []);
  // A work tree with a clone of the managed repository, as an attempt of `assignmentId` is given one.
  const cloned = async (assignmentId: string) => {
    await provider.prepareWorkspace(ids, assignmentId, 256);
    return provider.cloneRepositories(ids, assignmentId, [{ id: REPO, leaf: "app", branch: "main" }], COMMITTER);
  };
  const promote = (assignmentId: string, version: number, waiting: string[] = []) => provider.promoteRepository(ids, assignmentId, { id: REPO, leaf: "app", branch: "main", version, waiting }, COMMITTER);
  let tips: string[] = [];
  let boundary = "";

  before(async () => {
    data = mkdtempSync(join(tmpdir(), "managed-repositories-"));
    upstream = join(data, "upstream");
    mirror = join(data, "mirror.git");
    mkdirSync(upstream);
    git(upstream, ["init", "-q", "-b", "main"]);
    tips = [1, 2, 3, 4].map((n) => commit(upstream, { [`${n}.txt`]: `${n}\n`, ...(n === 1 ? { "app.txt": "alpha\nbeta\ngamma\n" } : {}) }, `upstream ${n}`));
    git(data, ["init", "-q", "--bare", mirror]);
    provider = new ProcessSandboxProvider({ dataRoot: join(data, "root"), process: new NodeProcessPort() });
    assert.equal((await provider.provisionEmployee(ids, { deskMiB: 256, cacheMiB: 64 })).state, "READY");
  });
  after(() => rmSync(data, { recursive: true, force: true }));

  test("its first sync takes in the upstream's own commits at a bounded depth, the shallow boundary kept: no commit of Orbit's", async () => {
    const tip = fetchMirror(mirror, upstream, 2);
    assert.equal(tip, tips[3]);
    const transfer = packOf(mirror, tip, null);
    assert.equal(transfer.pack.subarray(0, 4).toString("latin1"), "PACK", "git's own objects: no credential, no file of anyone's");
    assert.equal(transfer.shallow.length, 1);
    boundary = transfer.shallow[0] as string;
    assert.equal(boundary, tips[2], "the mirror's boundary: two commits deep");
    const r = wasSynced(await provider.syncRepository(ids, REPO, "main", 4096, transfer));
    assert.deepEqual([r.created, r.transferred, r.state, r.upstream, r.local, r.ahead, r.behind, r.shallow], [true, true, "READY", tip, tip, 0, 0, 1]);
    assert.ok(r.bytes > 0);
    const repo = managed();
    assert.equal(at(repo, "refs/remotes/upstream/main"), tip, "the upstream's real commit id");
    assert.equal(at(repo, "refs/heads/main"), tip);
    assert.deepEqual(readFileSync(join(repo, "shallow"), "utf8").split("\n").filter(Boolean), [boundary]);
    assert.deepEqual(git(repo, ["log", "--format=%H %an %s", "refs/heads/main"]).split("\n"), [`${tips[3]} Upstream Dev upstream 4`, `${tips[2]} Upstream Dev upstream 3`]);
    assert.match(readFileSync(join(repo, "config"), "utf8"), /hooksPath = \/dev\/null/, "a repository of Orbit's own: no hook");
  });

  test("an unchanged upstream sends nothing, and a moved one only what the copy lacks", async () => {
    const same = packOf(mirror, tips[3] as string, tips[3] as string);
    assert.equal(same.pack.length, 0);
    const again = wasSynced(await provider.syncRepository(ids, REPO, "main", 4096, same));
    assert.deepEqual([again.created, again.transferred, again.state, again.upstream], [false, false, "READY", tips[3]]);
    tips.push(commit(upstream, { "5.txt": "5\n" }, "upstream 5"));
    const tip = fetchMirror(mirror, upstream, 2);
    const moved = packOf(mirror, tip, tips[3] as string);
    assert.equal(objectsIn(moved.pack), 3, "one commit, its tree and its new file: nothing the copy holds");
    const r = wasSynced(await provider.syncRepository(ids, REPO, "main", 4096, moved));
    assert.deepEqual([r.transferred, r.state, r.upstream, r.local, r.behind], [true, "READY", tips[4], tips[4], 0], "a line with no accepted work follows the upstream");
    assert.deepEqual(readFileSync(join(managed(), "shallow"), "utf8").split("\n").filter(Boolean), [boundary], "the boundary it had is kept");
  });

  test("a pack that does not connect to what the copy holds is refused, and the copy left as it was", async () => {
    const orphanRoot = join(data, "orphan");
    git(data, ["init", "-q", "-b", "main", orphanRoot]);
    const orphan = commit(orphanRoot, { "x.txt": "x\n" }, "unrelated");
    const child = commit(orphanRoot, { "y.txt": "y\n" }, "unrelated child");
    // Only the child: its parent is nowhere the copy can reach.
    const pack = spawnSync("git", ["pack-objects", "--revs", "--stdout", "--quiet"], { cwd: orphanRoot, input: `${child}\n^${orphan}\n`, env: ENV }).stdout;
    const r = await provider.syncRepository(ids, REPO, "main", 4096, { tip: child, shallow: [], pack });
    assert.deepEqual([r.synced, r.synced ? null : r.refusal], [false, "disconnected"]);
    assert.equal(at(managed(), "refs/remotes/upstream/main"), tips[4]);
    assert.notEqual(spawnSync("git", ["--git-dir", managed(), "cat-file", "-e", child], { env: ENV }).status, 0, "nothing of it reached the copy");
  });

  test("an attempt's clone borrows the copy's objects (nothing copied), the upstream beside it, committing as the employee", async () => {
    const r = await cloned("asg-1");
    assert.deepEqual(r, [{ leaf: "app", cloned: true, head: tips[4], upstream: tips[4], reason: null }]);
    const dir = cloneOf("asg-1");
    assert.equal(git(dir, ["rev-parse", "HEAD"], []), tips[4]);
    assert.equal(git(dir, ["rev-parse", "upstream/main"], []), tips[4]);
    assert.deepEqual([git(dir, ["config", "user.name"], []), git(dir, ["config", "user.email"], [])], [COMMITTER.name, COMMITTER.email]);
    assert.equal(readFileSync(join(dir, ".git", "objects", "info", "alternates"), "utf8").trim(), join(managed(), "objects"));
    assert.match(git(dir, ["count-objects", "-v"], []), /^count: 0$[\s\S]*^packs: 0$/m, "it borrows, never copies");
    assert.equal(readFileSync(join(dir, "app.txt"), "utf8"), "alpha\nbeta\ngamma\n");
    // A later attempt of the assignment finds it as it left it.
    assert.deepEqual(await provider.cloneRepositories(ids, "asg-1", [{ id: REPO, leaf: "app", branch: "main" }], COMMITTER), [{ leaf: "app", cloned: false, head: null, upstream: null, reason: "kept: the work tree's clone is already there" }]);
  });

  test("accepted committed work is promoted: the local line fast-forwarded, the line it replaced kept as a version", async () => {
    const work = inClone("asg-1", { "app.txt": "alpha\nBETA\ngamma\n" }, "the employee's change");
    assert.equal(git(cloneOf("asg-1"), ["log", "-1", "--format=%an <%ae>"], []), `${COMMITTER.name} <${COMMITTER.email}>`);
    const r = wasAnswered(await promote("asg-1", 1));
    assert.deepEqual([r.promoted, r.how, r.commit, r.previous, r.local, r.state, r.ahead, r.behind], [true, "fast-forward", work, tips[4], work, "LOCAL_CHANGES", 1, 0]);
    const repo = managed();
    assert.deepEqual([at(repo, "refs/heads/main"), at(repo, "refs/orbit/accepted/asg-1"), at(repo, "refs/orbit/versions/1"), at(repo, "refs/remotes/upstream/main")], [work, work, tips[4], tips[4]]);
    // Asked again: the same answer, nothing new.
    const again = wasAnswered(await promote("asg-1", 1));
    assert.deepEqual([again.how, again.local], ["already", work]);
  });

  test("a clone's hooks, hooks path and fsmonitor never run, whatever Orbit's git does with its commits", async () => {
    const dir = cloneOf("asg-1");
    const hook = `#!/bin/sh\necho "$0" >> "${marker()}"\n`;
    const hooks = join(dir, ".git", "hooks");
    mkdirSync(hooks, { recursive: true });
    for (const name of ["pre-commit", "post-commit", "post-checkout", "post-merge", "pre-push", "pre-receive", "update", "post-update", "reference-transaction", "pre-auto-gc", "post-rewrite", "fsmonitor-watchman", "push-to-checkout"]) {
      writeFileSync(join(hooks, name), hook);
      chmodSync(join(hooks, name), 0o755);
    }
    const elsewhere = join(data, "planted-hooks");
    mkdirSync(elsewhere, { recursive: true });
    for (const name of ["reference-transaction", "post-checkout", "pre-receive"]) {
      writeFileSync(join(elsewhere, name), hook);
      chmodSync(join(elsewhere, name), 0o755);
    }
    writeFileSync(join(data, "fsmonitor.sh"), hook);
    chmodSync(join(data, "fsmonitor.sh"), 0o755);
    git(dir, ["config", "core.hooksPath", elsewhere], []);
    git(dir, ["config", "core.fsmonitor", join(data, "fsmonitor.sh")], []);
    git(dir, ["config", "core.sshCommand", `sh -c 'echo ssh >> ${marker()}'`], []);
    const work = inClone("asg-1", { "notes.md": "more\n" }, "more of the employee's work");
    const r = wasAnswered(await promote("asg-1", 2));
    assert.deepEqual([r.how, r.local], ["fast-forward", work]);
    assert.equal(existsSync(marker()), false, "nothing of the clone's ran");
  });

  test("a link in the clone is never followed: its .git, or its branch's ref, leading elsewhere promotes nothing", async () => {
    const repo = managed();
    const local = at(repo, "refs/heads/main");
    // The branch's ref a link to a file naming a commit the copy holds (the upstream's).
    const dir = cloneOf("asg-1");
    const ref = join(dir, ".git", "refs", "heads", "main");
    const target = join(data, "a-ref");
    writeFileSync(target, `${tips[4]}\n`);
    rmSync(ref);
    symlinkSync(target, ref);
    rmSync(join(dir, ".git", "packed-refs"), { force: true });
    const byLink = wasAnswered(await promote("asg-1", 3));
    assert.deepEqual([byLink.promoted, byLink.how, byLink.local], [false, "nothing", local]);
    assert.match(byLink.reason ?? "", /holds no commit on main/);
    // The clone's .git a link to another repository.
    rmSync(join(dir, ".git"), { recursive: true, force: true });
    symlinkSync(upstream, join(dir, ".git"));
    const byGit = wasAnswered(await promote("asg-1", 3));
    assert.deepEqual([byGit.promoted, byGit.how, byGit.local], [false, "nothing", local]);
    assert.match(byGit.reason ?? "", /is not a folder/);
    assert.equal(at(repo, "refs/heads/main"), local, "the local line is as it was");
  });

  test("a link where a clone or the copy goes is never written through", async () => {
    // Where the work tree's clone goes: a link to a folder elsewhere -- left as it is, and said.
    await provider.prepareWorkspace(ids, "asg-2", 256);
    const elsewhere = join(data, "not-the-work-tree");
    mkdirSync(elsewhere);
    mkdirSync(dirname(cloneOf("asg-2")), { recursive: true });
    symlinkSync(elsewhere, cloneOf("asg-2"));
    const r = await provider.cloneRepositories(ids, "asg-2", [{ id: REPO, leaf: "app", branch: "main" }], COMMITTER);
    assert.equal(r[0]?.cloned, false);
    assert.match(r[0]?.reason ?? "", /something else stands at/);
    assert.deepEqual(readdirSync(elsewhere), []);
    // Where a copy goes: a link -- the sync refused as occupied, nothing written through it.
    const area = dirname(managed(OTHER));
    mkdirSync(area, { recursive: true });
    const target = join(data, "a-folder");
    mkdirSync(target);
    symlinkSync(target, managed(OTHER));
    const tip = at(mirror, "refs/heads/main") as string;
    const s = await provider.syncRepository(ids, OTHER, "main", 4096, packOf(mirror, tip, null));
    assert.deepEqual([s.synced, s.synced ? null : s.refusal], [false, "occupied"]);
    assert.deepEqual(readdirSync(target), []);
  });

  test("a submodule is never followed, and a hostile one is refused whole: the local line untouched", async () => {
    const repo = managed();
    // A fresh work tree; a submodule of a valid name: promoted as a commit that names it, nothing of it fetched.
    await cloned("asg-3");
    const dir = cloneOf("asg-3");
    const sub = join(data, "sub");
    git(data, ["init", "-q", "-b", "main", sub]);
    const subTip = commit(sub, { "s.txt": "s\n" }, "the submodule");
    writeFileSync(join(dir, ".gitmodules"), `[submodule "lib"]\n\tpath = lib\n\turl = file://${sub}\n`);
    mkdirSync(join(dir, "lib"));
    git(dir, ["update-index", "--add", "--cacheinfo", `160000,${subTip},lib`], []);
    const withSubmodule = inClone("asg-3", {}, "a submodule");
    const ok = wasAnswered(await promote("asg-3", 3));
    assert.deepEqual([ok.how, ok.local], ["fast-forward", withSubmodule]);
    assert.equal(existsSync(join(repo, "modules")), false, "nothing of the submodule was fetched");
    assert.equal(spawnSync("git", ["--git-dir", repo, "cat-file", "-e", subTip], { env: ENV }).status === 0, false);
    // A later clone names it and holds nothing of it.
    await cloned("asg-4");
    assert.deepEqual(readdirSync(join(cloneOf("asg-4"), "lib")), []);
    assert.equal(existsSync(join(cloneOf("asg-4"), ".git", "modules")), false);
    // A submodule whose name climbs out of .git/modules (a hostile .gitmodules): every object is checked as it arrives,
    // and the whole of it refused.
    const before = at(repo, "refs/heads/main");
    writeFileSync(join(cloneOf("asg-4"), ".gitmodules"), `[submodule "../../../hooks"]\n\tpath = evil\n\turl = file://${sub}\n`);
    mkdirSync(join(cloneOf("asg-4"), "evil"));
    git(cloneOf("asg-4"), ["update-index", "--add", "--cacheinfo", `160000,${subTip},evil`], []);
    commit(cloneOf("asg-4"), {}, "a hostile submodule", []);
    const refused = await promote("asg-4", 4);
    assert.equal(refused.refusal, "unreadable", JSON.stringify(refused));
    assert.match(refused.reason, /gitmodulesName|disallowed submodule name/, "refused by the check of every object as it arrives");
    assert.equal(at(repo, "refs/heads/main"), before);
    assert.equal(at(repo, "refs/orbit/accepted/asg-4"), null);
  });

  test("two accepted works side by side: the second merged (the employee its committer); a conflicting one kept aside, nothing overwritten", async () => {
    const repo = managed();
    await cloned("asg-5");
    await cloned("asg-6");
    await cloned("asg-7");
    const first = inClone("asg-5", { "five.txt": "five\n", "app.txt": "alpha\nBETA by asg-5\ngamma\n" }, "work of asg-5");
    const second = inClone("asg-6", { "six.txt": "six\n" }, "work of asg-6");
    const previous = at(repo, "refs/heads/main");
    assert.equal(wasAnswered(await promote("asg-5", 5)).how, "fast-forward");
    const merged = wasAnswered(await promote("asg-6", 6));
    assert.deepEqual([merged.promoted, merged.how, merged.commit, merged.previous], [true, "merge", second, first]);
    assert.equal(git(repo, ["log", "-1", "--format=%P|%an <%ae>|%s", merged.local as string]), `${first} ${second}|${COMMITTER.name} <${COMMITTER.email}>|Merge the accepted work of assignment asg-6`);
    assert.equal(at(repo, "refs/orbit/versions/5"), previous);
    assert.equal(at(repo, "refs/orbit/versions/6"), first);
    // asg-7 changed the line asg-5 changed, from before asg-5's was accepted: it does not merge -- kept aside, the line
    // as it was.
    const third = inClone("asg-7", { "app.txt": "alpha\nBETA by asg-7\ngamma\n" }, "work of asg-7");
    const local = merged.local;
    const conflicted = wasAnswered(await promote("asg-7", 7));
    assert.deepEqual([conflicted.promoted, conflicted.how, conflicted.commit, conflicted.local], [false, "conflicted", third, local]);
    assert.equal(at(repo, "refs/heads/main"), local);
    assert.equal(at(repo, "refs/orbit/accepted/asg-7"), third, "kept aside, for a later attempt to merge");
    assert.equal(at(repo, "refs/orbit/versions/7"), null);
    // A later attempt does what it is told: fetches it, merges it, resolves the conflict and commits. Once the local line
    // holds it, it is said settled.
    await cloned("asg-8");
    const dir = cloneOf("asg-8");
    git(dir, ["fetch", "--quiet", "managed", "refs/orbit/accepted/asg-7"], []);
    assert.notEqual(spawnSync("git", [...SAFE, "merge", "--no-edit", "FETCH_HEAD"], { cwd: dir, env: ENV, encoding: "utf8" }).status, 0, "it conflicts");
    writeFileSync(join(dir, "app.txt"), "alpha\nBETA by asg-5 and asg-7\ngamma\n");
    git(dir, ["add", "app.txt"], []);
    git(dir, ["commit", "-q", "--no-verify", "--no-edit"], []);
    const resolved = git(dir, ["rev-parse", "HEAD"], []);
    const settled = wasAnswered(await promote("asg-8", 8, [third]));
    assert.deepEqual([settled.how, settled.local, settled.settled], ["fast-forward", resolved, [third]]);
  });

  test("the upstream moving under accepted work: merging cleanly it is LOCAL_CHANGES, behind; conflicting it is CONFLICTED -- the local line kept", async () => {
    const repo = managed();
    const local = at(repo, "refs/heads/main") as string;
    tips.push(commit(upstream, { "6.txt": "6\n" }, "upstream 6"));
    let tip = fetchMirror(mirror, upstream, 2);
    const clean = wasSynced(await provider.syncRepository(ids, REPO, "main", 4096, packOf(mirror, tip, tips[4] as string)));
    assert.deepEqual([clean.state, clean.upstream, clean.local, clean.behind], ["LOCAL_CHANGES", tip, local, 1]);
    assert.ok(clean.ahead > 0);
    tips.push(commit(upstream, { "app.txt": "alpha\nupstream's own beta\ngamma\n" }, "upstream 7"));
    tip = fetchMirror(mirror, upstream, 2);
    const conflicting = wasSynced(await provider.syncRepository(ids, REPO, "main", 4096, packOf(mirror, tip, tips[5] as string)));
    assert.deepEqual([conflicting.state, conflicting.upstream, conflicting.local, conflicting.behind], ["CONFLICTED", tip, local, 2]);
    assert.equal(at(repo, "refs/heads/main"), local, "nothing overwritten");
    assert.equal(at(repo, "refs/remotes/upstream/main"), tip);
  });

  test("a name with `..`, or a path that is not plain, is refused before anything runs", async () => {
    const tip = at(mirror, "refs/heads/main") as string;
    const transfer = packOf(mirror, tip, null);
    await assert.rejects(provider.syncRepository(ids, "../escape", "main", 4096, transfer), { code: "bad_request" });
    await assert.rejects(provider.syncRepository(ids, REPO, "main/../../escape", 4096, transfer), { code: "bad_request" });
    await assert.rejects(provider.syncRepository(ids, REPO, "-upload-pack=x", 4096, transfer), { code: "bad_request" });
    await assert.rejects(provider.cloneRepositories(ids, "asg-1", [{ id: REPO, leaf: "../escape", branch: "main" }], COMMITTER), { code: "bad_request" });
    await assert.rejects(provider.promoteRepository(ids, "asg-1", { id: REPO, leaf: "app", branch: "a/../b", version: 9, waiting: [] }, COMMITTER), { code: "bad_request" });
    await assert.rejects(provider.promoteRepository(ids, "../asg-1", { id: REPO, leaf: "app", branch: "main", version: 9, waiting: [] }, COMMITTER), { code: "bad_request" });
    // The program itself refuses them too, whoever asks it.
    const run = (op: string, args: Record<string, unknown>) => spawnSync(process.execPath, ["-e", nodeScript(repositoryScript), op, JSON.stringify(args)], { encoding: "utf8", input: "" });
    assert.equal(run("sync", { area: dirname(managed()), branch: "a/../b" }).status, 2);
    assert.equal(run("sync", { area: `${dirname(managed())}/../x`, branch: "main" }).status, 2);
    assert.equal(run("sync", { area: "relative/area", branch: "main" }).status, 2);
    assert.equal(run("promote", { repo: managed(), clone: cloneOf("asg-5"), branch: "main", assignment: "../x", version: 1, name: "Nam", email: "n@x.invalid" }).status, 2);
    mkdirSync(join(data, "w"));
    assert.equal(run("clone", { work: join(data, "w"), repos: [{ repo: managed(), leaf: "../x", branch: "main" }], name: "Nam", email: "n@x.invalid" }).status, 2);
    assert.equal(existsSync(join(data, "x")), false);
  });
});
