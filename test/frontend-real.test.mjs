// The source tree port over a REAL checkout: what it can see of uncommitted work, whatever the path is
// called. A fake cannot say what git prints for a name with a space in it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createSourceTree } from "../src/frontend/composite.mjs";
import { createFrontend } from "../src/frontend/index.mjs";
import { sha } from "../src/hash.mjs";
import { sealed } from "./home.mjs";

const IDENTITY = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8", env: sealed(IDENTITY) });

function repository(t, files) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "orbit-frontend-real-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  for (const args of [["init", "-q", "."], ["add", "-A"], ["commit", "-qm", "init"]]) git(dir, ...args);
  return dir;
}

// A double quote is a legal name on POSIX and a forbidden one on Windows, where nothing could write it.
const NAMES = ["plain/package.json", "dir with space/package.json", "ünï/package.json", ...(process.platform === "win32" ? [] : ['quote"d/package.json'])];

test("an unstaged edit is seen under every kind of name -- spaces, non-ASCII, a quote -- not only the plain ones", (t) => {
  const dir = repository(t, Object.fromEntries(NAMES.map((n) => [n, "{}"])));
  const source = createFrontend([dir]);
  const clean = source.fingerprints(NAMES);
  assert.deepEqual(NAMES.map((n) => clean[n].dirty), NAMES.map(() => 0));
  for (const n of NAMES) writeFileSync(join(dir, n), '{ "edited": true }');
  const dirty = source.fingerprints(NAMES);
  assert.deepEqual(NAMES.map((n) => dirty[n].dirty), NAMES.map(() => 1), "each is reported as edited");
});

test("a rename is one thing that is not committed, under the NEW name", (t) => {
  const dir = repository(t, { "old name/package.json": "{}", "keep/package.json": "{}" });
  git(dir, "mv", "old name/package.json", "old name/renamed.json");
  const source = createFrontend([dir]);
  const got = source.fingerprints(["old name", "keep"]);
  assert.deepEqual([got["old name"].dirty, got.keep.dirty], [1, 0]);
});

test("a file that is only STAGED is listed and not readable: it is in the index and not in the last commit", (t) => {
  const dir = repository(t, { "package.json": "{}" });
  mkdirSync(join(dir, "apps/new"), { recursive: true });
  writeFileSync(join(dir, "apps/new/package.json"), '{ "name": "new" }');
  git(dir, "add", "apps/new/package.json");
  const source = createFrontend([dir]);
  assert.ok(source.files().includes("apps/new/package.json"), "listed");
  assert.equal(source.read("apps/new/package.json"), null, "but there is nothing at HEAD to read");
  git(dir, "commit", "-qm", "add");
  assert.equal(source.read("apps/new/package.json"), '{ "name": "new" }', "and it reads once it is committed");
});

// WHICH FILES LIE UNDER A SCOPE is git's own answer to `ls-files -- <path>`, so git is what this is held to: each scope
// alone and beside every other, whatever their names look like next to each other. One pass over the listing answers all
// of them (0.7.0), where it had been one pass a scope.
const MIXED = ["root.txt", "src.txt", "src/ab.mjs", "src/ab/x.mjs", "src/ab/c/y.mjs", "src/abc/z.mjs", "src/a b/ü.mjs", "docs/kiến-trúc.md", "docs/deep/er/still/n.md"];

const above = (path) => path.split("/").slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join("/"));

test("a scope hashes to exactly what git lists under it, asked alone or beside every other", (t) => {
  const dir = repository(t, Object.fromEntries(MIXED.map((path, i) => [path, String(i)])));
  writeFileSync(join(dir, "src/ab/x.mjs"), "edited");
  mkdirSync(join(dir, "src/new"));
  writeFileSync(join(dir, "src/new/untracked.mjs"), "");
  const listed = (scope, ...verb) => git(dir, ...verb, "-z", "--", `:(literal)${scope}`).stdout.split("\0").filter(Boolean);
  const scopes = [".", ...new Set(MIXED.flatMap((path) => [...above(path), path]))];
  const source = createFrontend([dir]);
  const together = source.fingerprints(scopes);
  for (const scope of scopes) {
    const rows = listed(scope, "ls-files", "-s", "--full-name");
    assert.deepEqual(together[scope], { hash: sha(rows.join("\n")), files: rows.length, dirty: listed(scope, "status", "--porcelain").length }, scope);
    assert.deepEqual(source.fingerprints([scope]), { [scope]: together[scope] }, `${scope}, asked alone`);
  }
  assert.deepEqual([together["."].files, together.src.dirty, together["src/ab"].files], [9, 2, 2]);
});

test("every spelling of a scope is answered under the name it was asked by, and a name nothing lies under is gone", (t) => {
  const source = createFrontend([repository(t, { "src/ab/x.mjs": "1", "src/abc.mjs": "2" })]);
  const got = source.fingerprints(["src/ab", "src\\ab", ".", "", "src/a", "src/ab/", "src/ab/x.mjs/y", "constructor", "__proto__"]);
  assert.deepEqual(got["src\\ab"], got["src/ab"]);
  assert.deepEqual([got[""], got[""].files], [got["."], 2]);
  for (const gone of ["src/a", "src/ab/", "src/ab/x.mjs/y", "constructor"]) assert.equal(got[gone], null, gone);
  assert.deepEqual(source.fingerprints([]), {});
});

test("ten thousand scopes of ten thousand files are one pass over what git lists, and two questions of git", () => {
  const files = Array.from({ length: 10_000 }, (_, i) => `src/area-${i % 100}/part-${i}/index.mjs`);
  const asked = [];
  const exec = (_git, args) => (asked.push(args[2]), args[2] === "ls-files" ? files.map((path, i) => `100644 ${sha(String(i))} 0\t${path}`).join("\0") : "");
  const at = performance.now();
  const got = createFrontend([process.cwd()], exec).fingerprints(files.map((path) => dirname(path)));
  assert.ok(performance.now() - at < 1500, `took ${Math.round(performance.now() - at)} ms`);
  assert.deepEqual([asked, Object.keys(got).length, got["src/area-7/part-7"].files], [["ls-files", "status"], 10_000, 1]);
});

// A task's workspace is a clone with uncommitted edits: HEAD would answer with what it began from. `staged` reads the INDEX,
// and names the TREE, which is what a run of exactly this source is evidence about.
test("a staged source reads what the workspace holds -- the edit, the new file, the tree -- where HEAD still says what it began as", (t) => {
  const dir = repository(t, { "web/package.json": '{"scripts":{"dev":"vite"}}', "web/package-lock.json": "{}" });
  writeFileSync(join(dir, "web/package.json"), '{"scripts":{"dev":"vite","serve":"node s.js"}}');
  writeFileSync(join(dir, "web/added.json"), "{}");
  git(dir, "add", "-A");
  const head = createFrontend([dir]);
  const staged = createFrontend([dir], undefined, { staged: true });
  assert.equal(head.read("web/package.json"), '{"scripts":{"dev":"vite"}}');
  assert.equal(staged.read("web/package.json"), '{"scripts":{"dev":"vite","serve":"node s.js"}}');
  assert.equal(staged.read("web/added.json"), "{}");
  assert.equal(head.read("web/added.json"), null, "a file HEAD never had");
  assert.equal(staged.commit(), git(dir, "write-tree").stdout.trim(), "the tree itself, whole");
  assert.deepEqual(staged.fingerprints(["web"]).web.dirty, 0, "a change the index holds is not a change it cannot see");
  assert.equal(head.fingerprints(["web"]).web.dirty, 2, "while against HEAD both are uncommitted");
});

test("an unstaged edit or an untracked file is what a staged source says it cannot see", (t) => {
  const dir = repository(t, { "web/package.json": "{}" });
  writeFileSync(join(dir, "web/package.json"), '{"edited":true}');
  assert.equal(createFrontend([dir], undefined, { staged: true }).fingerprints(["web"]).web.dirty, 1);
});

// `git grep` exits 1 when nothing matched: an ANSWER, the empty one. Only a search that could not run at all is null,
// so "nothing here uses it" and "this is not a checkout" stay two different things for every caller (0.5.0: what an
// identifier search for a host's proposed symbol was refusing as "could not be searched").
test("a search that matches nothing answers an empty list; only a search that could not run is null", (t) => {
  const dir = repository(t, { "src/orders.mjs": "export function createOrder() {}\n" });
  const source = createFrontend([dir]);
  assert.deepEqual(source.search("createOrder").map((h) => [h.path, h.line]), [["src/orders.mjs", 1]]);
  assert.deepEqual(source.search("notAnywhereInThisTree"), [], "nothing matched is an answer");
  assert.equal(createFrontend([join(dir, "missing")]).search("createOrder"), null, "no checkout to ask is not one");
});

test("whether the project says a word is a yes or a no -- in any case, whole, and taken as it is written", (t) => {
  const dir = repository(t, { "README.md": "Ask Alice.Nguyen about --refunds\n", "sub/app.mjs": "// kiosk-berlin\n" });
  writeFileSync(join(dir, "notes.txt"), "only on this disk: laptop-a\n");
  const source = createFrontend([dir]);
  assert.deepEqual(["alice.nguyen", "ALICE", "--refunds", "kiosk-berlin"].map(source.says), [true, true, true, true]);
  assert.deepEqual(["alic", "aliceXnguyen", ".*", "laptop-a"].map(source.says), [false, false, false, false], "part of a word, a pattern, and what nobody committed are not said");
  assert.equal(createFrontend([join(dir, "sub")]).says("alice"), false, "a root that is a folder of the repository answers for itself");
  assert.equal(createFrontend([join(dir, "missing")]).says("alice"), null, "and nobody to ask is no answer");
});

test("a project of several checkouts says what any one of them says, and is not known to say nothing while one cannot be asked", (t) => {
  const [app, worker] = [repository(t, { "a.md": "alice\n" }), repository(t, { "b.md": "bob\n" })];
  const both = createSourceTree([app, worker]);
  assert.deepEqual(["alice", "bob", "carol"].map(both.says), [true, true, false]);
  rmSync(join(worker, ".git"), { recursive: true });
  assert.deepEqual([both.says("alice"), both.says("carol")], [true, null]);
});
