import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { covered, covers, DECIDING_FILES, guardedOf, notPlain, pathWords, touchedOf, type TouchedFile } from "./touched.js";

const SHA = "a".repeat(40);
const NONE = "0".repeat(40);
const line = (was: string, now: string, letter: string, path: string): string => `:${was} ${now} ${was === "000000" ? NONE : SHA} ${now === "000000" ? NONE : SHA} ${letter}\0${path}\0`;
const plain = (...paths: string[]): TouchedFile[] => paths.map((path) => ({ path, kind: "changed", was: "100644", now: "100644" }));

describe("what a change touches", () => {
  test("git's own list says it, whatever characters a name holds", () => {
    const raw = line("100644", "100644", "M", "src/quotes.mjs") + line("000000", "100755", "A", 'ghi chú/"một" b/hai.md') + line("100644", "000000", "D", "old\tname.txt") + line("100644", "120000", "T", "link");
    assert.deepEqual(touchedOf(raw), [
      { path: "src/quotes.mjs", kind: "changed", was: "100644", now: "100644" },
      { path: 'ghi chú/"một" b/hai.md', kind: "added", was: null, now: "100755" },
      { path: "old\tname.txt", kind: "removed", was: "100644", now: null },
      { path: "link", kind: "changed", was: "100644", now: "120000" },
    ]);
    assert.deepEqual(touchedOf(""), []);
  });

  test("a list that is cut off, or says something else, is refused and never half read", () => {
    const whole = line("100644", "100644", "M", "a.txt");
    assert.throws(() => touchedOf(whole.slice(0, -1)), /not whole/);
    assert.throws(() => touchedOf(`${whole}:100644`), /not whole/);
    assert.throws(() => touchedOf(line("100644", "100644", "U", "a.txt")), /could not be read/);
    assert.throws(() => touchedOf("M\0a.txt\0"), /could not be read/);
  });

  test("only plain files may be proposed: a link or a submodule, come, gone or changed, is named", () => {
    assert.deepEqual(notPlain(plain("a", "b")), []);
    assert.deepEqual(notPlain(touchedOf(line("000000", "100755", "A", "run.sh") + line("100755", "000000", "D", "old.sh"))), []);
    assert.deepEqual(notPlain(touchedOf(line("000000", "120000", "A", "a") + line("120000", "000000", "D", "b") + line("160000", "160000", "M", "vendor/c") + line("100644", "120000", "T", "d"))), [
      "a is a symbolic link",
      "b is a symbolic link",
      "vendor/c is a submodule",
      "d is a symbolic link",
    ]);
  });
});

describe("a rule over paths", () => {
  test("a name covers itself and what is beneath it, from the root", () => {
    for (const rule of ["docker", "docker/", "/docker", "docker/**", "DOCKER/**"]) {
      assert.equal(covers(rule, "docker/base/Dockerfile"), true, rule);
      assert.equal(covers(rule, "docker"), true, rule);
      assert.equal(covers(rule, "src/docker/base"), false, rule);
      assert.equal(covers(rule, "docker-compose.yaml"), false, rule);
    }
    assert.equal(covers("src/billing", "src/billing.ts"), false);
    assert.equal(covers("ghi chú/**", "ghi chú/a.md".normalize("NFD")), true, "one name, written two ways");
  });

  test("a star stays within one name, two stars cross any number of folders", () => {
    assert.equal(covers("*.pem", "key.pem"), true);
    assert.equal(covers("*.pem", "certs/key.pem"), false);
    for (const p of ["key.pem", "certs/key.pem", "a/b/c/key.pem"]) assert.equal(covers("**/*.pem", p), true, p);
    assert.equal(covers("src/**/secrets/*.json", "src/secrets/a.json"), true);
    assert.equal(covers("src/**/secrets/*.json", "src/a/b/secrets/a.json"), true);
    assert.equal(covers("src/**/secrets/*.json", "src/a/b/a.json"), false);
    assert.equal(covers("release-?.md", "release-4.md"), true);
    assert.equal(covers("release-?.md", "release-42.md"), false);
    assert.equal(covers("a.b", "axb"), false, "a dot is a dot");
    assert.equal(covers("**", "anything/at/all"), true);
  });

  test("the files that decide how a change is built and checked are found wherever git puts a letter's case or a quote", () => {
    const hits = [".github/workflows/ci.yml", ".GitHub/Workflows/đường.yml", ".github/actions/setup/action.yml", "azure-pipelines.yml", "azure-pipelines.release.yaml", "Dockerfile", "dockerfile", "docker/base.sh", "infra/main.tf", "terraform/x.tf", "Jenkinsfile", ".github/CODEOWNERS"];
    assert.deepEqual(covered(DECIDING_FILES, [...hits, "src/a.ts", "docs/readme.md", ".github/ISSUE_TEMPLATE/bug.md", "src/Dockerfile.md"]), hits);
    assert.deepEqual(guardedOf(["src/a.ts", "db/one.sql", "Dockerfile"], ["db/**"]), ["db/one.sql", "Dockerfile"], "and those the project's own rules protect");
  });

  test("a few are named, and the rest counted", () => {
    assert.equal(pathWords(["a", "b"]), "a, b");
    assert.equal(pathWords(["a", "b", "c", "d"], 2), "a, b and 2 more");
  });

  test("a rule made to take long takes no time", () => {
    const [rule, path] = [`${"*a".repeat(60)}b`, "a".repeat(4000)];
    const from = performance.now();
    assert.equal(covers(rule, path), false);
    assert.equal(covers(Array.from({ length: 40 }, () => "**/a").join("/"), Array.from({ length: 1000 }, () => "a").join("/").concat("/b")), true);
    assert.ok(performance.now() - from < 1000);
  });
});
