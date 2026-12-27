// The change of a pull request, taken from real repositories with real git: nothing here is a stand-in but the sign-in.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { AppConfig } from "../../../config/config.js";
import { NodeProcessPort } from "../../../infra/process/node-process.js";
import type { ProcessPort, RunResult } from "../../../infra/process/process.port.js";
import type { SourcesService } from "../../../modules/sources/sources.module.js";
import { GitRepository } from "../../../testing/git-repository.js";
import { ShownChange } from "../domain/change.js";
import { BUNDLE, handoverOf, listedFiles } from "../domain/handover.js";
import { ChangeGit, type ChangeRepository, type Compared, type NotTaken, type TakenChange } from "./change-git.js";
import { ReviewFiles } from "./review-files.js";

const ORBIT = "11111111-1111-4111-8111-111111111111";

describe("a pull request's change, taken with git", () => {
  let data: string;
  let files: ReviewFiles;
  let git: ChangeGit;
  let config: AppConfig;
  let sources: SourcesService;
  let at: GitRepository;
  let listed = true;
  const repository = (orbitId = ORBIT): ChangeRepository => ({ orbitId, id: randomUUID(), source: "github", externalId: "octo/one" });
  let one: ChangeRepository;

  before(() => {
    data = mkdtempSync(join(tmpdir(), "orbit-change-"));
    const control = join(data, "control");
    config = { binaries: { git: "git" }, data: { control, home: join(data, "home") }, controlHome: join(data, "home"), governance: { deployment: "single" }, limits: { commandTimeoutMs: 30_000, cloneTimeoutMs: 60_000 }, sourceEnv: process.env } as unknown as AppConfig;
    files = new ReviewFiles(config);
    at = new GitRepository();
    sources = {
      pushRemote: () => (listed ? Promise.resolve({ url: at.url, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" }, helper: [] }) : Promise.reject(new Error("GitHub does not list octo/one"))),
    } as unknown as SourcesService;
    git = new ChangeGit(config, sources, new NodeProcessPort(), files);
    one = repository();
  });
  after(() => {
    at.gone();
    rmSync(data, { recursive: true, force: true });
  });

  const compared = async (head: string, branch = "main", r = one): Promise<Compared> => {
    const c = await git.compare(r, head, branch);
    assert.ok(c.ok, c.ok ? "" : c.why.words);
    return c;
  };
  const taken = async (head: string, withRepository = false, branch = "main"): Promise<TakenChange & { compared: Compared }> => {
    const c = await compared(head, branch);
    const t = await git.take(one, { mergeBase: c.mergeBase, headSha: head }, withRepository);
    assert.ok(t.ok, t.ok ? "" : t.why.words);
    return { ...t, compared: c };
  };
  const refused = (r: { ok: true } | NotTaken): [string, boolean] => (r.ok ? ["taken", false] : [r.why.code, r.passes]);

  test("what the change shows is what it did since it left its branch, wherever that branch is now", async () => {
    const left = at.commit("main", { "a.txt": "one\ntwo\nthree\n", "b.txt": "kept\n" }, "Start");
    const first = at.commit("feature", { "a.txt": "one\n2\nthree\n" }, "Count in digits", left);
    const head = at.commit("feature", { "c.txt": "new\n" }, "Add c\u2028and more");
    const main = at.commit("main", { "b.txt": "changed on main\n" });
    const t = await taken(head);
    assert.deepEqual([t.compared.mergeBase, t.compared.baseSha, t.compared.count], [left, main, 2]);
    assert.deepEqual(t.compared.commits.map((c) => c.sha), [head, first]);
    assert.deepEqual(t.change.files.map((f) => [f.path, f.kind, f.additions, f.deletions]), [["a.txt", "modified", 1, 1], ["c.txt", "added", 1, 0]]);
    assert.deepEqual(t.texts.map((x) => [t.change.files[x.wanted.file]?.path, x.wanted.side, x.bytes.toString()]), [["a.txt", "after", "one\n2\nthree\n"], ["c.txt", "after", "new\n"], ["a.txt", "before", "one\ntwo\nthree\n"]]);
    assert.doesNotMatch(t.patch, /b\.txt/, "what others did on the branch is no part of the change");
    assert.equal(t.bundle, null);
    // The commits stay, and no text with them: a branch that moves on is compared again for little.
    const kept = files.repositoryOf(ORBIT, one.id);
    assert.throws(() => execFileSync("git", ["cat-file", "-e", `${head}^{tree}`], { cwd: kept, stdio: "pipe", env: { ...process.env, GIT_ALLOW_PROTOCOL: "none" } }));
    assert.deepEqual(readdirSync(join(kept, "..", "..", "scratch")), [], "what was only of the moment is gone");
  });

  test("a branch that moves on changes nothing, until it takes part of the change in", async () => {
    const head = at.tip("feature");
    const first = await compared(head);
    at.commit("main", { "d.txt": "more on main\n" });
    const later = await compared(head);
    assert.deepEqual([later.mergeBase, later.baseSha === first.baseSha], [first.mergeBase, false]);
    at.merge("main", "feature~1");
    const after = await compared(head);
    assert.notEqual(after.mergeBase, first.mergeBase);
    assert.deepEqual((await taken(head)).change.files.map((f) => f.path), ["c.txt"], "what is in the branch already is not reviewed again");
    assert.deepEqual([...(((await git.tips(one, ["main", "feature", "nowhere"])) as { tips: Map<string, string> }).tips)], [["feature", head], ["main", at.tip("main")]]);
  });

  test("every kind of change is told as it is, whatever a file is called, and nothing in it can hide a part of it", async () => {
    const start = at.commit("main", { "to-link": "text\n", "to-move.txt": "1\n2\n3\n4\n5\n6\n7\n8\n", "to-go.txt": "bye\n", "logo.bin": Buffer.from([0, 1, 2, 3]), "hidden.txt": "before\n" }, "All kinds");
    const odd = 'dir "x"/né\tw.txt';
    const head = at.commit("kinds", { "to-link": { link: "to-move.txt" }, "to-move.txt": null, "moved.txt": "1\n2\n3\n4\n5\n6\n7\neight\n", "to-go.txt": null, "logo.bin": Buffer.from([0, 9, 9]), [odd]: "odd\n", "hidden.txt": "after\n", ".gitattributes": "* -diff\nhidden.txt binary\n" }, "All kinds", start);
    const t = await taken(head);
    assert.deepEqual(Object.fromEntries(t.change.files.map((f) => [f.path, [f.kind, f.was, f.additions]])), {
      ".gitattributes": ["added", null, 2],
      [odd]: ["added", null, 1],
      "hidden.txt": ["modified", null, 1],
      "logo.bin": ["modified", null, null],
      "moved.txt": ["renamed", "to-move.txt", 1],
      "to-go.txt": ["removed", null, 0],
      "to-link": ["retyped", null, 1],
    });
    const shown = new ShownChange(t.change.files, t.patch);
    assert.deepEqual([shown.line("hidden.txt", "new", 1), shown.line("hidden.txt", "old", 1)], ["after", "before"], "its own attributes are not asked");
    assert.deepEqual([shown.line("to-link", "old", 1), shown.line("to-link", "new", 1), shown.line(odd, "new", 1), shown.line("moved.txt", "new", 8)], ["text", "to-move.txt", "odd", "eight"]);
  });

  test("it looks back as far as it takes, and is not taken in by an older place where the two meet too", async () => {
    const root = at.commit("long", { "start.txt": "start\n" }, "Start");
    at.commit("old", { "old.txt": "an old line of work\n" }, "Old", root);
    const left = at.commits("long", 20);
    const head = at.commit("change", { "start.txt": "changed\n" }, "The change", left);
    at.commits("long", 150);
    // An old branch taken in at last: its few commits lead straight to the start, past the place where the change left.
    at.merge("long", "old");
    const c = await compared(head, "long");
    assert.deepEqual([c.mergeBase, c.count], [left, 1]);
    assert.deepEqual((await taken(head, false, "long")).change.files.map((f) => f.path), ["start.txt"]);
  });

  test("what cannot be compared is said, and whether it may pass", async () => {
    const orphan = at.commit("orphan", { "alone.txt": "alone\n" }, "Alone");
    assert.deepEqual(refused(await git.compare(one, orphan, "main")), ["no_common_commit", false]);
    const head = at.tip("feature");
    assert.deepEqual(refused(await git.compare(one, head, "nowhere")), ["base_missing", true]);
    assert.deepEqual(refused(await git.compare(one, "f".repeat(40), "main")), ["version_gone", false]);
    assert.deepEqual(refused(await git.compare(one, "main; rm -rf /", "main")), ["not_fetched", false]);
    assert.deepEqual(refused(await git.compare(one, head, "--upload-pack=x")), ["not_fetched", false]);
    listed = false;
    const gone = await git.compare(one, head, "main");
    listed = true;
    assert.deepEqual(refused(gone), ["not_fetched", true]);
    assert.match(gone.ok ? "" : gone.why.words, /does not list the repository \(GitHub does not list octo\/one\)/);
    // A change the branch already holds.
    const same = await compared(at.tip("feature~1"));
    assert.deepEqual(refused(await git.take(one, { mergeBase: same.mergeBase, headSha: at.tip("feature~1") }, false)), ["nothing_to_review", false]);
  });

  test("a git that was stopped says nothing of the change: it is asked again, and only one that took too long is told of", async () => {
    const head = at.tip("main");
    const ended = (over: Partial<RunResult>): ChangeGit => {
      const node = new NodeProcessPort();
      const port: ProcessPort = { run: async (file, args, o) => (args.includes("fetch") ? { code: null, signal: "SIGTERM", spawnError: null, stdout: "", stderr: "", timedOut: false, truncated: false, ...over } : node.run(file, args, o)), spawn: node.spawn.bind(node), runBinary: node.runBinary.bind(node) };
      return new ChangeGit(config, sources, port, files);
    };
    const elsewhere = "22222222-2222-4222-8222-222222222222";
    await assert.rejects(ended({}).compare(repository(elsewhere), head, "main"), /git was stopped by SIGTERM/);
    const slow = await ended({ timedOut: true }).compare(repository(elsewhere), head, "main");
    assert.deepEqual([slow.ok, slow.ok ? null : slow.why.words], [false, "Its commits could not be fetched: git timed out"]);
  });

  test("a change larger than one review is about is refused with its size", async () => {
    const from = at.tip("main");
    const many = at.commit("many", Object.fromEntries(Array.from({ length: 301 }, (_, i) => [`many/${i}.txt`, `${i}\n`])), "Many", from);
    const files301 = await git.take(one, { mergeBase: from, headSha: many }, false);
    assert.deepEqual(refused(files301), ["change_too_large", false]);
    assert.match(files301.ok ? "" : files301.why.words, /touches 301 files, more than the 300/);
    const big = at.commit("big", { "big.txt": `${"x".repeat(79)}\n`.repeat(30_000) }, "Big", from);
    const large = await git.take(one, { mergeBase: from, headSha: big }, false);
    assert.match(large.ok ? "" : large.why.words, /more than 2 MiB of text/);
  });

  test("it is handed over as files that say what they are, and the repository can be cloned from one of them", async () => {
    const head = at.tip("kinds");
    const t = await taken(head, true);
    const handed = handoverOf(t, { repository: "octo/one", label: "#12", baseRef: "main", mergeBase: t.compared.mergeBase, headSha: head, commands: true, count: t.compared.count, commits: t.compared.commits });
    assert.deepEqual(handed.map((f) => f.name).slice(0, 4), ["how-to-review.md", "files.json", "change-01.diff", "commits.txt"]);
    const review = randomUUID();
    const kept = await files.write(ORBIT, review, handed);
    assert.deepEqual(kept.map((k) => [k.name, k.size]), handed.map((f) => [f.name, f.bytes.length]));
    const read = async (name: string): Promise<Buffer> => files.read(ORBIT, review, kept.find((k) => k.name === name) as (typeof kept)[number]);
    const again = new ShownChange(listedFiles((await read("files.json")).toString()), (await read("change-01.diff")).toString());
    assert.equal(again.line("to-link", "new", 1), "to-move.txt", "a draft is held to what was handed over");
    const list = JSON.parse((await read("files.json")).toString()) as { file: string; before: string | null; after: string | null; diff: string[] }[];
    const moved = list.find((f) => f.file === "moved.txt");
    assert.deepEqual(moved?.diff, ["change-01.diff"]);
    assert.equal((await read(moved?.before as string)).toString(), "1\n2\n3\n4\n5\n6\n7\n8\n");
    // What an employee does with it in its sandbox.
    const work = mkdtempSync(join(data, "work-"));
    writeFileSync(join(work, BUNDLE), await read(BUNDLE));
    const run = (...args: string[]): string => execFileSync("git", args, { cwd: work, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } }).trim();
    run("clone", "--quiet", BUNDLE, "-b", "change", "change");
    assert.equal(readFileSync(join(work, "change", "hidden.txt"), "utf8"), "after\n");
    assert.match(run("-C", "change", "diff", "--name-status", "origin/before"), /^D\tto-go\.txt$/m);
    assert.deepEqual(run("-C", "change", "log", "--format=%an %s").split("\n"), ["Orbit Web The change", "Orbit Web Before the change"], "nobody is named by it");
  });

  test("a file that is not what was written down is not handed to anybody, and what is removed is gone", async () => {
    const review = randomUUID();
    const [kept] = await files.write(ORBIT, review, [{ name: "a.txt", kind: "text", bytes: Buffer.from("a"), about: "A." }]);
    assert.ok(kept !== undefined);
    const path = join(data, "control", "pull-reviews", ORBIT, "reviews", review, "a.txt");
    writeFileSync(path, "b");
    await assert.rejects(files.read(ORBIT, review, kept), /not what was written down/);
    await files.write(ORBIT, review, [{ name: "a.txt", kind: "text", bytes: Buffer.from("a"), about: "A." }]);
    assert.equal((await files.read(ORBIT, review, kept)).toString(), "a", "written again, it takes the place of what was there");
    await assert.rejects(files.write(ORBIT, review, [{ name: "../out", kind: "text", bytes: Buffer.from("a"), about: "" }]), /no folder takes/);
    await files.remove(ORBIT, review);
    assert.equal(existsSync(path), false);
    assert.throws(() => files.repositoryOf(ORBIT, "../../etc"), /named by their account/);
    assert.deepEqual(await files.repositories(ORBIT), [one.id]);
    await files.removeRepository(ORBIT, one.id);
    assert.deepEqual(await files.repositories(ORBIT), []);
  });
});
