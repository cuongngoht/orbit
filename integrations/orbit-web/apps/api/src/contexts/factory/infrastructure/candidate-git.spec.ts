// A Factory change made and sent with real git, to real repositories: nothing here is a stand-in but the sign-in.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { isBranchName } from "@orbit-web/contracts";
import type { AppConfig } from "../../../config/config.js";
import { NodeProcessPort } from "../../../infra/process/node-process.js";
import type { ProcessPort, RunOptions, RunResult } from "../../../infra/process/process.port.js";
import { GitRepository } from "../../../testing/git-repository.js";
import { CandidateGit, patchDigestOf, pushedOf, type Candidate, type GitRemote, type MadeCandidate, type NotMade } from "./candidate-git.js";

const AT = "2027-03-04T05:06:07.890Z";

// Runs the real program, unless a test says how one command ends.
class Meddled implements Pick<ProcessPort, "run"> {
  readonly pushes: string[][] = [];
  next: ((ran: RunResult) => RunResult) | null = null;
  private readonly real = new NodeProcessPort();

  async run(file: string, args: readonly string[], options: RunOptions): Promise<RunResult> {
    const ran = await this.real.run(file, [...args], options);
    if (!args.includes("push")) return ran;
    this.pushes.push([...args]);
    const meddle = this.next;
    this.next = null;
    return meddle === null ? ran : meddle(ran);
  }
}

describe("a Factory change, made and sent with git", () => {
  let data: string;
  let port: Meddled;
  let git: CandidateGit;
  const open: GitRepository[] = [];

  before(() => {
    data = mkdtempSync(join(tmpdir(), "orbit-candidate-"));
    const config = { binaries: { git: "git" }, data: { control: join(data, "control"), home: join(data, "home") }, controlHome: join(data, "home"), governance: { deployment: "single" }, limits: { commandTimeoutMs: 30_000, cloneTimeoutMs: 60_000 }, sourceEnv: process.env } as unknown as AppConfig;
    port = new Meddled();
    git = new CandidateGit(config, port as unknown as ProcessPort);
  });
  after(() => {
    for (const r of open) r.gone();
    rmSync(data, { recursive: true, force: true });
  });

  const moments = (): string[] => (existsSync(join(data, "control", "factory-candidates")) ? readdirSync(join(data, "control", "factory-candidates")) : []);
  const remoteOf = (at: GitRepository): GitRemote => ({ url: at.url, env: { ...(process.env as Record<string, string>), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" }, helper: [] });

  // A repository with a first commit, and what a change of it is made of: the very tree of a commit made elsewhere.
  function repository(first: Parameters<GitRepository["commit"]>[1] = { "src/a.ts": "export const a = 1;\n", "docs/old.md": "old\n" }): GitRepository {
    const at = new GitRepository(`octo/r${open.length}`);
    open.push(at);
    at.commit("main", first, "First");
    return at;
  }
  function change(at: GitRepository, files: Parameters<GitRepository["commit"]>[1], base = "main"): Candidate {
    const baseCommit = at.tip(base);
    at.commit("elsewhere", files, "Made elsewhere", base);
    const of = { baseBranch: base, baseCommit, tree: at.git("rev-parse", "elsewhere^{tree}"), patch: `${at.git("diff", "--binary", "--no-renames", baseCommit, "elsewhere")}\n`, message: "Change a\n\nOrbit-Proposal: 1\n", at: AT };
    at.drop("elsewhere");
    return of;
  }
  const made = (r: MadeCandidate | NotMade): MadeCandidate => {
    assert.ok(r.ok, r.ok ? "" : r.why);
    return r;
  };
  const refused = (r: MadeCandidate | NotMade): NotMade => {
    assert.ok(!r.ok, "it was made");
    return r;
  };

  test("the same change is the same commit whoever makes it, and another time or another word makes another", async () => {
    const at = repository();
    const c = change(at, { "src/a.ts": "export const a = 2;\n", "docs/old.md": null, "docs/h\u00e9 \"q\".md": "new\n" });
    const one = made(await git.make(remoteOf(at), c));
    const two = made(await git.make(remoteOf(at), c));
    assert.equal(one.commit, two.commit);
    assert.notEqual(one.dir, two.dir);
    assert.deepEqual(one.touched.map((t) => t.path).sort(), ["docs/h\u00e9 \"q\".md", "docs/old.md", "src/a.ts"], "every path as it is, whatever is in its name");
    assert.deepEqual([one.change.files, one.change.insertions, one.change.deletions], [3, 2, 2]);
    assert.match(one.change.diffstat, /src\/a\.ts/);
    for (const other of [{ ...c, at: "2027-03-04T05:06:08.000Z" }, { ...c, message: "Another word" }]) {
      const m = made(await git.make(remoteOf(at), other));
      assert.notEqual(m.commit, one.commit);
      await m.release();
    }
    assert.equal((await git.push(remoteOf(at), one, "feat/a")).what, "pushed");
    assert.equal(at.tip("feat/a"), one.commit);
    assert.equal(at.git("rev-parse", "feat/a^{tree}"), c.tree);
    assert.equal(at.git("rev-parse", "feat/a^"), c.baseCommit);
    assert.equal(at.git("log", "-1", "--format=%an <%ae> %at %B", "feat/a").trim(), `Orbit Web <orbit-web@localhost> ${Math.floor(Date.parse(AT) / 1000)} Change a\n\nOrbit-Proposal: 1`);
    await one.release();
    await two.release();
    assert.deepEqual(moments(), []);
  });

  test("what cannot be made is said for what it is, and nothing of it stays", async () => {
    const at = repository();
    const c = change(at, { "src/a.ts": "export const a = 2;\n" });
    const other = refused(await git.make(remoteOf(at), { ...c, tree: "0".repeat(40) }));
    assert.deepEqual([other.code, other.moved, other.passes], ["other_tree", false, false]);
    const noFit = refused(await git.make(remoteOf(at), { ...c, patch: c.patch.replace("export const a = 1;", "export const a = 7;") }));
    assert.equal(noFit.code, "does_not_apply");
    const first = at.git("rev-parse", "main^{tree}");
    const nothing = refused(await git.make(remoteOf(at), { ...c, tree: first, patch: "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-export const a = 1;\n+export const a = 1;\n" }));
    assert.equal(nothing.code, "changes_nothing");
    const missing = refused(await git.make(remoteOf(at), { ...c, baseBranch: "gone" }));
    assert.deepEqual([missing.code, missing.moved, missing.passes], ["base_missing", true, false]);
    const now = at.commit("main", { "src/b.ts": "b\n" }, "Somebody else");
    const moved = refused(await git.make(remoteOf(at), c));
    assert.deepEqual([moved.code, moved.moved, moved.baseNow], ["base_moved", true, now]);
    const away = refused(await git.make({ ...remoteOf(at), url: `${at.url}-nowhere` }, c));
    assert.deepEqual([away.code, away.moved, away.passes], ["not_fetched", false, true]);
    assert.deepEqual(moments(), []);
  });

  test("it is sent only as a new branch: one that is there is never moved, whoever made it", async () => {
    const at = repository();
    const c = change(at, { "src/a.ts": "export const a = 2;\n" });
    const theirs = at.commit("feat/theirs", { "src/theirs.ts": "1\n" }, "Theirs", "main");
    const m = made(await git.make(remoteOf(at), c));
    const taken = await git.push(remoteOf(at), m, "feat/theirs");
    assert.deepEqual(taken, { what: "refused", why: "a branch of that name is there already" });
    assert.equal(at.tip("feat/theirs"), theirs);
    // Not even one that could be moved forward to it.
    at.git("branch", "feat/behind", c.baseCommit);
    assert.equal((await git.push(remoteOf(at), m, "feat/behind")).what, "refused");
    assert.equal(at.tip("feat/behind"), c.baseCommit);
    // One that stands at this very commit is this one.
    assert.equal((await git.push(remoteOf(at), m, "feat/mine")).what, "pushed");
    assert.equal((await git.push(remoteOf(at), m, "feat/mine")).what, "pushed");
    assert.equal(at.tip("feat/mine"), m.commit);
    assert.ok(port.pushes.every((args) => !args.includes("--force") && !args.includes("-f") && !args.some((a) => a.startsWith("+"))));
    await m.release();
  });

  test("whether it was sent is known, or is said not to be", async () => {
    const at = repository();
    const c = change(at, { "src/a.ts": "export const a = 2;\n" });
    const m = made(await git.make(remoteOf(at), c));
    port.next = (ran) => ({ ...ran, code: null, signal: "SIGKILL", timedOut: true, stdout: "", stderr: "" });
    assert.equal((await git.push(remoteOf(at), m, "feat/late")).what, "unknown");
    assert.equal(at.tip("feat/late"), m.commit, "it had been taken");
    port.next = (ran) => ({ ...ran, code: 128, stdout: "", stderr: "fatal: unable to access 'https://github.com/o/r/': Could not resolve host: github.com" });
    assert.equal((await git.push(remoteOf(at), m, "feat/away")).what, "unsent");
    port.next = (ran) => ({ ...ran, code: 128, stdout: "", stderr: "remote: Permission to o/r.git denied to u.\nfatal: unable to access 'https://github.com/o/r/': The requested URL returned error: 403" });
    const notLetIn = await git.push(remoteOf(at), m, "feat/not-let-in");
    assert.ok(notLetIn.what === "refused" && /may not push there/.test(notLetIn.why));
    port.next = (ran) => ({ ...ran, code: 1, stdout: `!\t${m.commit}:refs/heads/feat/flow\t[remote rejected] (refusing to allow an OAuth App to create or update workflow \`.github/workflows/ci.yml\` without \`workflow\` scope)\nDone\n`, stderr: "" });
    const flow = await git.push(remoteOf(at), m, "feat/flow");
    assert.ok(flow.what === "refused" && /Reconnect GitHub in Settings/.test(flow.why));
    port.next = () => ({ code: null, signal: null, spawnError: "ENOENT", stdout: "", stderr: "", timedOut: false, truncated: false });
    assert.equal((await git.push(remoteOf(at), m, "feat/no-git")).what, "unsent");
    // A repository's own rule.
    at.git("config", "receive.denyCreates", "false");
    const { writeFileSync, chmodSync } = await import("node:fs");
    writeFileSync(join(at.path, ".git", "hooks", "pre-receive"), "#!/bin/sh\necho 'branches are made by release managers' >&2\nexit 1\n");
    chmodSync(join(at.path, ".git", "hooks", "pre-receive"), 0o755);
    const ruled = await git.push(remoteOf(at), m, "feat/ruled");
    assert.ok(ruled.what === "refused" && /release managers/.test(ruled.why), JSON.stringify(ruled));
    await m.release();
  });

  test("what is no branch's name is told to git by nobody, and what is taken for one is one git takes", async () => {
    const at = repository();
    const m = made(await git.make(remoteOf(at), change(at, { "src/a.ts": "export const a = 2;\n" })));
    const [refs, sent] = [at.git("for-each-ref"), port.pushes.length];
    const blob = at.git("rev-parse", "main:src/a.ts");
    for (const name of ["feat/a b", "feat/*", "feat/x.lock", "feat/.x", "a..b", `x:${blob}:refs/tags/v9`, ""]) assert.equal((await git.push(remoteOf(at), m, name)).what, "refused", name);
    assert.deepEqual([at.git("for-each-ref"), port.pushes.length], [refs, sent]);
    await m.release();
    const parts = ["a", ".a", "a.", "a.lock", "a.lock.b", "@", "@{", "~", "^", "?", "*", "[", "\\", " ", "..", "", "ü", "-a", "HEAD"];
    for (const name of parts.flatMap((x) => [x, ...parts.map((y) => `${x}/${y}`)])) {
      if (isBranchName(name)) assert.equal(spawnSync("git", ["check-ref-format", `refs/heads/${name}`]).status, 0, name);
    }
  });

  test("where the branches stand is asked once, by their whole names", async () => {
    const at = repository();
    at.git("branch", "team/main");
    at.git("branch", "feat/a");
    const t = await git.tips(remoteOf(at), ["main", "feat/a", "feat/none"]);
    assert.deepEqual([t.defaultBranch, [...t.at.keys()].sort()], ["main", ["feat/a", "main"]]);
    assert.equal(t.at.get("main"), at.tip("main"));
    await assert.rejects(git.tips({ ...remoteOf(at), url: `${at.url}-nowhere` }, ["main"]), /could not be read/);
  });

  test("what a stopped server left is swept when it is old, and never while it may be in use", async () => {
    const at = repository();
    const m = made(await git.make(remoteOf(at), change(at, { "src/a.ts": "2\n" })));
    await git.sweep();
    assert.deepEqual(moments().length, 1);
    const old = new Date(Date.now() - 3 * 3_600_000);
    utimesSync(m.dir, old, old);
    await git.sweep();
    assert.deepEqual(moments(), []);
  });

  test("git's report is read for the one branch that was sent", () => {
    const sha = "a".repeat(40);
    const of = (line: string): unknown => pushedOf(`To https://x/y\n${line}\nDone\n`, "feat/a");
    assert.deepEqual(of(`*\t${sha}:refs/heads/feat/a\t[new branch]`), { flag: "*", words: "[new branch]" });
    assert.deepEqual(of(`=\t${sha}:refs/heads/feat/a\t[up to date]`), { flag: "=", words: "[up to date]" });
    assert.deepEqual(of(`!\t${sha}:refs/heads/feat/a\t[rejected] (stale info)`), { flag: "!", words: "[rejected] (stale info)" });
    assert.equal(of(`*\t${sha}:refs/heads/other/feat/ab\t[new branch]`), null);
    assert.equal(pushedOf("", "feat/a"), null);
    assert.equal(patchDigestOf("a").length, 64);
  });
});
