import assert from "node:assert/strict";
import { test } from "node:test";
import { changeOf, linesOf, patchesOf, ShownChange } from "./change.js";
import { heldTo } from "./draft.js";

const X = "02c2d37337c407f7ea6e48573211749b530f156a";
const Y = "4ad7bd4797f9309cf199b33db6833135c7d458c4";
const Z = "0".repeat(40);
const RAW = [
  `:100644 100644 ${X} ${Y} M`, "bin.dat",
  `:100644 100644 ${X} ${Y} M`, "src/a.txt",
  `:100644 100755 ${X} ${Y} R087`, "src/b c.txt", 'src/é "q"\t.txt',
  `:000000 100644 ${Z} ${Y} A`, "src/new.txt",
  `:100644 000000 ${X} ${Z} D`, "src/gone.txt",
  `:160000 160000 ${X} ${Y} M`, "vendor/lib",
  "-\t-\tbin.dat",
  "2\t1\tsrc/a.txt",
  "1\t1\t", "src/b c.txt", 'src/é "q"\t.txt',
  "3\t0\tsrc/new.txt",
  "0\t2\tsrc/gone.txt",
  "1\t1\tvendor/lib",
  "",
].join("\0");

test("a change's files are read by their exact names, with what each side is and how much changed", () => {
  const c = changeOf(RAW);
  assert.deepEqual(c.files.map((f) => [f.path, f.was, f.kind, f.before === null, f.after === null, f.additions, f.deletions]), [
    ["bin.dat", null, "modified", false, false, null, null],
    ["src/a.txt", null, "modified", false, false, 2, 1],
    ['src/é "q"\t.txt', "src/b c.txt", "renamed", false, false, 1, 1],
    ["src/new.txt", null, "added", true, false, 3, 0],
    ["src/gone.txt", null, "removed", false, true, 0, 2],
    // A submodule is a commit of another repository: there is no text of it here.
    ["vendor/lib", null, "modified", true, true, 1, 1],
  ]);
  assert.deepEqual([c.additions, c.deletions], [7, 5]);
  assert.deepEqual(changeOf(""), { files: [], additions: 0, deletions: 0 });
  assert.throws(() => changeOf(RAW.slice(0, RAW.indexOf("-\t-"))), /fewer files/);
});

const PATCH = `diff --git a/src/a.txt b/src/a.txt
index 5626abf..f719efd 100644
--- a/src/a.txt
+++ b/src/a.txt
@@ -1,3 +1,4 @@ first
 one
-diff --git a/x b/x
+diff --git a/y b/y
+two and a half
 three
@@ -20 +21,0 @@ later
-gone
\\ No newline at end of file
diff --git a/src/b c.txt b/src/d.txt
similarity index 87%
rename from src/b c.txt
rename to src/d.txt
--- a/src/b c.txt
+++ b/src/d.txt
@@ -7 +7 @@
--- a comment
+++ a comment
`;

const file = (path: string, was: string | null = null, kind: "modified" | "renamed" | "retyped" = was === null ? "modified" : "renamed") => ({ path, was, kind });
const FILES = [file("src/a.txt"), file("src/d.txt", "src/b c.txt")];

test("the lines a patch shows are known by their numbers on each side, whatever they hold", () => {
  const [a, b] = patchesOf(FILES, PATCH) as [string, string];
  assert.equal(a + b, PATCH, "a line that looks like a file's first is a line of text");
  const shown = linesOf(a);
  assert.deepEqual([...shown.new], [[1, "one"], [2, "diff --git a/y b/y"], [3, "two and a half"], [4, "three"]]);
  assert.deepEqual([...shown.old], [[1, "one"], [2, "diff --git a/x b/x"], [3, "three"], [20, "gone"]]);
  assert.deepEqual([[...linesOf(b).old], [...linesOf(b).new]], [[[7, "-- a comment"]], [[7, "++ a comment"]]]);
  assert.deepEqual(patchesOf([], ""), []);
});

test("a file that became something else is shown twice, and both are that file's", () => {
  const twice = "diff --git a/x b/x\ndeleted file mode 100644\n--- a/x\n+++ /dev/null\n@@ -1 +0,0 @@\n-text\ndiff --git a/x b/x\nnew file mode 120000\n--- /dev/null\n+++ b/x\n@@ -0,0 +1 @@\n+y.txt\n\\ No newline at end of file\n";
  const change = new ShownChange([file("x", null, "retyped"), ...FILES], twice + PATCH);
  assert.deepEqual([change.line("x", "old", 1), change.line("x", "new", 1), change.line("src/a.txt", "new", 1)], ["text", "y.txt", "one"]);
});

const change = (): ShownChange => new ShownChange(FILES, PATCH);
const finding = (over: Record<string, unknown>) => ({ severity: "minor", area: "tests", file: "src/a.txt", side: "new", line: 3, title: "t", evidence: "e", effect: "e", fix: "f", test: "t", ...over });
const draft = (...findings: unknown[]): string => JSON.stringify({ summary: "s", findings });

test("a finding is held to a line the change shows, and keeps that line", () => {
  const held = heldTo(change(), draft(finding({}), finding({ side: "old", line: 20 }), finding({ file: "src/b c.txt", side: "old", line: 7 })));
  assert.ok(held.ok);
  assert.deepEqual(held.draft.findings.map((f) => f.code), ["two and a half", "gone", "-- a comment"]);
  assert.deepEqual([held.draft.read, held.draft.unverified], [[], []]);
});

test("what matters most of a draft stands first, and the rest as it was written", () => {
  const held = heldTo(change(), draft(...(["note", "minor", "blocker", "minor", "major"] as const).map((severity, i) => finding({ severity, title: `${i}` }))));
  assert.ok(held.ok);
  assert.deepEqual(held.draft.findings.map((f) => f.title), ["2", "4", "1", "3", "0"]);
});

test("one that names another file or another line is not taken, and says which lines there are", () => {
  const problems = (text: string): string => {
    const h = heldTo(change(), text);
    return h.ok ? "" : h.problems.join(" | ");
  };
  assert.equal(problems(draft(finding({ line: 5 }))), "findings[0]: line 5 of src/a.txt (as the change leaves it) is not shown by the change: it shows 1-4");
  assert.equal(problems(draft(finding({}), finding({ side: "old", line: 19 }))), "findings[1]: line 19 of src/a.txt (as it was) is not shown by the change: it shows 1-3, 20");
  assert.equal(problems(draft(finding({ file: "src/other.txt" }))), 'findings[0]: "src/other.txt" is no file of this change');
  assert.equal(problems("{"), "review.json is not JSON");
  assert.match(problems(JSON.stringify({ findings: [] })), /summary must be/);
  assert.match(problems(draft(...Array.from({ length: 9 }, () => finding({ line: 99 })))), /findings\[4\].*\| and 4 more$/);
});

test("git's two answers must name the same files", () => {
  assert.throws(() => new ShownChange([file("src/a.txt")], PATCH), /different files/);
  assert.throws(() => new ShownChange([...FILES, file("src/c.txt")], PATCH), /different files/);
});
