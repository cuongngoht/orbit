import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { evaluateTrustedCi, validateBranchTarget, validatePatchFidelity } from "./git-ci.js";

describe("factory git patch fidelity, branch protection & trusted CI binding", () => {
  test("accepts clean text unified diff and rejects binary, symlink, submodule & protected/workflow edits", () => {
    const cleanPatch = `diff --git a/src/quotes.mjs b/src/quotes.mjs
--- a/src/quotes.mjs
+++ b/src/quotes.mjs
@@ -1 +1 @@
-return at <= to;
+return at < to;
`;
    const ok = validatePatchFidelity(cleanPatch, ["infra/prod"]);
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.touchedPaths, ["src/quotes.mjs"]);

    const bin = validatePatchFidelity("diff --git a/a.bin b/a.bin\nGIT binary patch\nliteral 4\n");
    assert.equal(bin.ok, false);

    const sym = validatePatchFidelity("diff --git a/link b/link\nnew file mode 120000\n");
    assert.equal(sym.ok, false);

    const sub = validatePatchFidelity("diff --git a/sub b/sub\nnew file mode 160000\n");
    assert.equal(sub.ok, false);

    const wf = validatePatchFidelity("diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml\n--- a/.github/workflows/ci.yml\n+++ b/.github/workflows/ci.yml\n");
    assert.equal(wf.ok, false);
    assert.deepEqual(wf.sensitivePipelinePathsTouched, [".github/workflows/ci.yml"]);
  });

  test("forbids force-push, direct push to base/protected branch, and enforces allowed branch patterns", () => {
    assert.equal(validateBranchTarget({ headBranch: "factory/fix-1", baseBranch: "main", allowedBranches: ["factory/*"] }).ok, true);
    assert.equal(validateBranchTarget({ headBranch: "main", baseBranch: "main" }).ok, false);
    assert.equal(validateBranchTarget({ headBranch: "factory/fix-1", baseBranch: "main", force: true }).ok, false);
    assert.equal(validateBranchTarget({ headBranch: "rogue/x", baseBranch: "main", allowedBranches: ["factory/*"] }).ok, false);
  });

  test("binds trusted CI strictly to exact head SHA, trusted provider, expected workflow revision & latest attempt", () => {
    const head = "a".repeat(40);
    const oldHead = "b".repeat(40);
    const req = [{ workflowKey: "ci.yml", expectedProvider: "github-actions", expectedWorkflowRevision: "rev-1" }];

    // Stale green check on old SHA -> rejected!
    const stale = evaluateTrustedCi({
      expectedHeadSha: head,
      requiredWorkflows: req,
      receipts: [{ headSha: oldHead, trustedProvider: "github-actions", workflowKey: "ci.yml", workflowRevision: "rev-1", runKey: "r1", attemptNo: 1, conclusion: "success", trusted: true }],
    });
    assert.equal(stale.ok, false);

    // Untrusted status provider -> rejected!
    const untrusted = evaluateTrustedCi({
      expectedHeadSha: head,
      requiredWorkflows: req,
      receipts: [{ headSha: head, trustedProvider: "rogue-bot", workflowKey: "ci.yml", workflowRevision: "rev-1", runKey: "r2", attemptNo: 1, conclusion: "success", trusted: false }],
    });
    assert.equal(untrusted.ok, false);

    // Latest attempt failed after earlier success -> rejected!
    const rerunFail = evaluateTrustedCi({
      expectedHeadSha: head,
      requiredWorkflows: req,
      receipts: [
        { headSha: head, trustedProvider: "github-actions", workflowKey: "ci.yml", workflowRevision: "rev-1", runKey: "r3", attemptNo: 1, conclusion: "success", trusted: true },
        { headSha: head, trustedProvider: "github-actions", workflowKey: "ci.yml", workflowRevision: "rev-1", runKey: "r3", attemptNo: 2, conclusion: "failure", trusted: true },
      ],
    });
    assert.equal(rerunFail.ok, false);

    // Matching head, trusted provider, workflow revision, latest attempt success -> PASS!
    const good = evaluateTrustedCi({
      expectedHeadSha: head,
      requiredWorkflows: req,
      receipts: [{ headSha: head, trustedProvider: "github-actions", workflowKey: "ci.yml", workflowRevision: "rev-1", runKey: "r4", attemptNo: 1, conclusion: "success", trusted: true }],
    });
    assert.equal(good.ok, true);
  });
});
