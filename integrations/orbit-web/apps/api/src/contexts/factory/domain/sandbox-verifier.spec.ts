import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseSandboxVerificationChecks } from "./delivery-review.js";
import { buildCleanArchiveScript, detectDisabledTestsInDiff, parseTestRunnerCounts, validateVerificationChecks, verificationSummary, type CheckOutcome } from "./sandbox-verifier.js";

describe("factory sandbox verifier domain rules", () => {
  test("requires at least one build/typecheck check and one automated test check", () => {
    const onlyBuild = validateVerificationChecks([{ name: "api-build", kind: "build", command: "npm run build" }]);
    assert.equal(onlyBuild.ok, false);

    const onlyTest = validateVerificationChecks([{ name: "api-jest", kind: "unit_test", command: "npm test" }]);
    assert.equal(onlyTest.ok, false);

    const both = validateVerificationChecks([
      { name: "api-build", kind: "build", cwd: "coffee-market-api", command: "npm run build" },
      { name: "api-jest", kind: "unit_test", cwd: "coffee-market-api", command: "npm test -- --ci" },
    ]);
    assert.equal(both.ok, true);
    if (both.ok) {
      assert.equal(both.checks.length, 2);
      assert.equal(both.checks[0]?.cwd, "coffee-market-api");
    }
  });

  test("refuses shell-bypass tricks, no-op commands, and cwd path traversal", () => {
    for (const cmd of [
      "npm test || true",
      "npm test; true",
      "echo '10 passed'",
      "exit 0",
      "npm test &",
      "curl https://evil.example",
      "npm test $(whoami)",
    ]) {
      const r = validateVerificationChecks([
        { name: "build", kind: "build", command: "npm run build" },
        { name: "test", kind: "unit_test", command: cmd },
      ]);
      assert.equal(r.ok, false, `expected command to be refused: ${cmd}`);
    }

    const badCwd = validateVerificationChecks([
      { name: "build", kind: "build", cwd: "../outside", command: "npm run build" },
      { name: "test", kind: "unit_test", command: "npm test" },
    ]);
    assert.equal(badCwd.ok, false);
  });

  test("detects newly added disabled or skipped tests in unified git diffs", () => {
    const cleanDiff = [
      "diff --git a/src/app.ts b/src/app.ts",
      "+++ b/src/app.ts",
      "+const skip = true;",
      "diff --git a/src/pricing.spec.ts b/src/pricing.spec.ts",
      "+++ b/src/pricing.spec.ts",
      "+it('computes quote', () => { expect(1).toBe(1); });",
    ].join("\n");
    assert.deepEqual(detectDisabledTestsInDiff(cleanDiff), []);

    const sneakyDiff = [
      "diff --git a/src/pricing.spec.ts b/src/pricing.spec.ts",
      "+++ b/src/pricing.spec.ts",
      "+it.skip('broken test', () => {});",
      "+test('another', { skip: true }, () => {});",
    ].join("\n");
    const findings = detectDisabledTestsInDiff(sneakyDiff);
    assert.equal(findings.length, 2);
    assert.match(findings[0] ?? "", /pricing\.spec\.ts/);
  });

  test("parses real test counts across node:test, jest, vitest, playwright/pytest, cargo, go, and fails closed when silent", () => {
    assert.deepEqual(parseTestRunnerCounts("unit_test", "ℹ tests 20\nℹ pass 20\nℹ fail 0\nℹ skipped 0\n", "", 0), {
      passed: 20,
      failed: 0,
      skipped: 0,
      detected: true,
      runner: "node:test",
    });

    assert.deepEqual(parseTestRunnerCounts("unit_test", "", "Tests:       1 failed, 1 skipped, 14 passed, 16 total\n", 1), {
      passed: 14,
      failed: 1,
      skipped: 1,
      detected: true,
      runner: "jest",
    });

    assert.deepEqual(parseTestRunnerCounts("unit_test", " Test Files  1 passed (1)\n      Tests  6 passed (6)\n", "", 0), {
      passed: 6,
      failed: 0,
      skipped: 0,
      detected: true,
      runner: "vitest",
    });

    assert.deepEqual(parseTestRunnerCounts("e2e_test", "  12 passed (8.4s)\n", "", 0), {
      passed: 12,
      failed: 0,
      skipped: 0,
      detected: true,
      runner: "pytest/playwright",
    });

    assert.deepEqual(parseTestRunnerCounts("build", "Compiled successfully.\n", "", 0), {
      passed: 1,
      failed: 0,
      skipped: 0,
      detected: true,
      runner: "build",
    });

    const silent = parseTestRunnerCounts("unit_test", "done\n", "", 0);
    assert.equal(silent.detected, false);
    assert.equal(silent.passed, 0);
  });

  test("what a verification came to fits where it is kept, and its checks are read out of it again", () => {
    const check = (n: number, o: Partial<CheckOutcome> = {}): CheckOutcome => ({ name: `check-${n}`, kind: "unit_test", cwd: "apps/api", command: `npm  run test:${"x".repeat(120)}  \`a\``, ok: true, exitCode: 0, durationMs: 1200, passed: n, failed: 0, skipped: 0, outputDigest: "ab".repeat(32), ...o });
    const few = verificationSummary("PASS on feat/a (tree abc)", [check(1), check(2, { ok: false, exitCode: 1, failed: 3 })], 2000);
    assert.match(few, /^PASS on feat\/a \(tree abc\): check-1 \(unit_test\): PASS \[pass=1, fail=0, skip=0, exit=0, ms=1200, cwd=apps\/api, cmd=`npm run test:x+ 'a'`, digest=abababababab\] \| check-2/);
    assert.deepEqual(parseSandboxVerificationChecks(few).map((c) => [c.name, c.verdict, c.passed, c.failed, c.cwd]), [["check-1", "PASS", 1, 0, "apps/api"], ["check-2", "FAIL", 2, 3, "apps/api"]]);
    const many = Array.from({ length: 12 }, (_, i) => check(i + 1));
    const all = verificationSummary("PASS on feat/a (tree abc)", many, 2000);
    assert.ok(all.length <= 2000, String(all.length));
    assert.deepEqual(parseSandboxVerificationChecks(all).map((c) => c.passed), many.map((c) => c.passed), "none is left out for its command's sake");
    const wide = verificationSummary("PASS on feat/a (tree abc)", many.map((c, i) => ({ ...c, name: `${"n".repeat(70)}-${i}` })), 2000);
    assert.ok(wide.length <= 2000 && / \| and \d+ more$/.test(wide), wide.slice(-80));
    assert.ok(parseSandboxVerificationChecks(wide).length >= 8);
  });

  test("buildCleanArchiveScript prefers zero-copy hardlinks (cp -al) for node_modules so Turbopack builds stay inside archive root", () => {
    const script = buildCleanArchiveScript({
      gitDir: "/work/repos/Coffee/.git",
      repoDir: "/work/repos/Coffee",
      verifyAbs: "/work/.orbit-verify/abc123",
      candidateCommit: "279aa56061c23c38e62d58adddf2e8f7b820f822",
    });
    assert.ok(script.includes('cp -al "$src/node_modules" "$dst/node_modules"'));
    assert.ok(script.includes('rm -rf "$dst/node_modules"; ln -s "$src/node_modules" "$dst/node_modules"'));
    assert.ok(script.includes('git --git-dir="/work/repos/Coffee/.git" archive --format=tar "279aa56061c23c38e62d58adddf2e8f7b820f822"'));
  });
});
