import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, test } from "node:test";
import { endOf, FAILURE_LIMITS, failedParts, failureInWords, markOf, runAt, sameWords, saysOf, type FailedPart } from "./run-failure.js";

const hash = (v: unknown): string => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const AT = { provider: "github", owner: "acme", name: "tools", check: 4711 } as const;
const part = (...says: string[]): FailedPart => ({ job: "test (20.x)", step: "Run npm test", says });
const mark = (...parts: FailedPart[]): string | null => markOf(AT, parts, hash);

// As a runner of either provider writes one.
const LOG = (at: string, took: number): string =>
  [
    `\uFEFF${at}:01.1201234Z ##[group]Run npm test`,
    `${at}:01.1201234Z \u001b[36;1mnpm test\u001b[0m`,
    `${at}:02.0000000Z ✔ adds freight (0.4ms)`,
    `${at}:02.0000000Z \u001b[31m✖ rounds international freight to cents (${took}ms)\u001b[39m`,
    `${at}:02.0000000Z   AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: 12.49 !== 12.5`,
    "",
    `${at}:02.0000000Z ℹ tests 41`,
    `${at}:02.5000000Z ##[error]Process completed with exit code 1.`,
    `${at}:03.0000000Z Post job cleanup.`,
    `${at}:03.0000000Z fatal: this is only what puts things away`,
  ].join("\r\n");

describe("what went wrong in a run", () => {
  test("which run it was is read off its address, and off no other", () => {
    assert.deepEqual(runAt("https://github.com/acme/tools/runs/4711"), { provider: "github", owner: "acme", name: "tools", check: 4711 });
    assert.deepEqual(runAt("https://github.com/acme/tools/actions/runs/88/attempts/2"), { provider: "github", owner: "acme", name: "tools", run: 88 });
    assert.deepEqual(runAt("https://dev.azure.com/Fabrikam/Fiber%20Web/_build/results?buildId=501"), { provider: "azure", organization: "Fabrikam", project: "Fiber Web", build: 501 });
    for (const other of ["https://github.com/acme/tools/pull/7", "https://github.com.evil.example/acme/tools/runs/1", "http://github.com/acme/tools/runs/1", "https://dev.azure.com/a/b/_build/results?buildId=x", "https://github.com/a/%E0%A4%A/runs/1", ""]) assert.equal(runAt(other), null, other);
  });

  test("a log is read to its last error, without its moments and its colours; the lines that tell are what it says", () => {
    const end = endOf(LOG("2027-01-04T02:10", 3.2));
    assert.deepEqual([end[0], end.at(-1), end.length], ["##[group]Run npm test", "##[error]Process completed with exit code 1.", 7], "what comes after only puts things away");
    assert.deepEqual(saysOf(["Process completed with exit code 1."], end), ["✖ rounds international freight to cents (3.2ms)", "AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: 12.49 !== 12.5"]);
    assert.deepEqual(saysOf(["Process completed with exit code 1."], []), ["Process completed with exit code 1."], "where nothing says more, that it failed is what it said");
    assert.deepEqual(saysOf(["Bash exited with code '1'.", "rounding.ts(4,1): error TS2322"], []), ["rounding.ts(4,1): error TS2322"]);
    assert.deepEqual(saysOf([], ["✖ draws a map (3ms)", "  TypeError: canvas is not a function", "Caused by: java.lang.NullPointerException", "  at map.test.mjs:3"]), ["✖ draws a map (3ms)", "TypeError: canvas is not a function", "Caused by: java.lang.NullPointerException"], "by the name of what was thrown");
    assert.deepEqual(saysOf([], ["measuring", "Coverage 79% is below 80%", "##[error]Process completed with exit code 1."]), ["measuring", "Coverage 79% is below 80%"], "the last it wrote, where nothing sounds like it");
    assert.deepEqual(endOf(`${"x\n".repeat(900)}the end`).length, FAILURE_LIMITS.end);
    // (Whatever a build prints in one line: a bundle, a picture.)
    const began = performance.now();
    const [long] = endOf(`${"a1".repeat(1_000_000)} error`);
    assert.deepEqual([long?.length, saysOf([], [long as string]).length], [FAILURE_LIMITS.wrote, 1]);
    assert.ok(performance.now() - began < 1_000, "one long line holds nobody up");
  });

  test("the same failure has one mark, whatever changes from run to run; another failure has another", () => {
    const of = (log: string): FailedPart => part(...saysOf(["Process completed with exit code 1."], endOf(log)));
    const first = mark(of(LOG("2027-01-04T02:10", 3.2)));
    assert.equal(mark(of(LOG("2027-01-05T23:59", 17))), first);
    assert.equal(markOf({ provider: "github", owner: "Acme", name: "Tools", run: 88 }, [of(LOG("2027-01-05T23:59", 17))], hash), first, "told of as its whole workflow");
    assert.notEqual(mark(of(LOG("2027-01-04T02:10", 3.2).replace("international", "domestic"))), first, "another test of the same step");
    assert.notEqual(mark({ ...of(LOG("2027-01-04T02:10", 3.2)), step: "Run npm run build" }), first);
    assert.notEqual(markOf({ ...AT, name: "shop" }, [of(LOG("2027-01-04T02:10", 3.2))], hash), first);
  });

  test("the order its parts are told in says nothing, and a word that only looks like an id is a word", () => {
    const a = part("a: no such file", "b");
    const b = { ...part("c"), job: "lint" };
    assert.equal(mark(a, b), mark(b, part("b", "a: no such file"), b));
    assert.equal(sameWords("The facade was defaced"), "the facade was defaced");
    assert.equal(sameWords("commit deadbee1 of 8c1f6d0e-9f6b-4b0e-8a4a-0d5b5b0f7f11 at 2027-01-04 10:00"), "commit <id> of <id> at <time>");
  });

  test("what nobody could read, or said no more than that it failed, has no mark: it is not taken for the same as the last", () => {
    for (const parts of [[], [{ job: "test", step: null, says: [] }], [part("Process completed with exit code 1."), part("Bash exited with code '1'.")]]) assert.equal(mark(...parts), null);
    assert.notEqual(mark(part("Process completed with exit code 1."), part("it says something")), null);
  });

  test("it is kept in so many parts and words, each once, and told in a line", () => {
    const many = failedParts([{ ...part(" two\n lines ", "two lines", "x".repeat(900), ...Array.from({ length: 40 }, (_, n) => `line ${n}`)), end: [] }, { ...part("two lines"), end: [] }, ...Array.from({ length: 20 }, (_, n) => ({ job: `job ${n}`, step: null, says: [], end: [] }))]);
    assert.deepEqual([many.length, many[0]?.says.length, many[0]?.says[0], many[0]?.says[1]?.length], [FAILURE_LIMITS.parts, FAILURE_LIMITS.says, "two lines", FAILURE_LIMITS.line]);
    assert.equal(failureInWords([part("one", "two", "three", "four"), { job: "lint", step: null, says: [] }]), "test (20.x) › Run npm test: one / two / three; lint");
    assert.equal(failureInWords([...many, part("y".repeat(300), "z".repeat(300))]).length, FAILURE_LIMITS.words);
  });
});
