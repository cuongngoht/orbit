import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { evaluateTrustedCi, misnamed, validateBranchTarget, validatePatchFidelity } from "./git-ci.js";

describe("factory git patch fidelity, branch protection & trusted CI binding", () => {
  const CLEAN = `diff --git a/src/quotes.mjs b/src/quotes.mjs
--- a/src/quotes.mjs
+++ b/src/quotes.mjs
@@ -1 +1 @@
-return at <= to;
+return at < to;
`;

  test("a patch is text that can be made again: plain files, of a size a person reads", () => {
    assert.deepEqual(validatePatchFidelity(CLEAN), { ok: true, normalizedPatch: CLEAN, errors: [] });
    assert.equal(validatePatchFidelity(CLEAN.trimEnd()).normalizedPatch, CLEAN, "its last line is ended");
    const refused = (patch: string, why: RegExp): void => {
      const r = validatePatchFidelity(patch);
      assert.equal(r.ok, false, patch.slice(0, 60));
      assert.match(r.errors.join(" "), why);
    };
    refused("", /non-empty/);
    refused("just words\n", /`diff --git`/);
    refused("diff --git a/a.bin b/a.bin\nGIT binary patch\nliteral 4\n", /binary/);
    refused("diff --git a/a.bin b/a.bin\nBinary files a/a.bin and b/a.bin differ\n", /binary/);
    refused("diff --git a/link b/link\nnew file mode 120000\n", /symlink/);
    refused("diff --git a/sub b/sub\ndeleted file mode 160000\n", /submodule/);
    refused("diff --git a/x b/x\nnew mode 100600\n", /file mode/);
    refused(`${CLEAN}+${"é".repeat(300_000)}\n`, /512 KiB/);
  });

  test("a branch of the Factory's own goes onto a branch its project names, and is never one that is somebody else's", () => {
    const rules = { headBranch: "orbit/fix-1", baseBranch: "main", defaultBranch: "main", protectedBranches: ["release/4.2"], baseBranches: [], branchPrefix: null };
    const of = (over: Partial<typeof rules> | Record<string, unknown>): string => {
      const r = validateBranchTarget({ ...rules, ...over } as typeof rules);
      return r.ok ? "ok" : r.code;
    };
    assert.equal(of({}), "ok");
    assert.equal(of({ headBranch: "" }), "invalid_branch");
    // What git would read as more than one name, or as none, is refused before it is asked about.
    for (const headBranch of ["feat/a b", "feat/*", "feat/x.lock", "feat/.x", "HEAD", "head", " main", `x:${"a".repeat(40)}:refs/tags/v9`, "+main", "-f"]) assert.equal(of({ headBranch }), headBranch === "+main" ? "ok" : "invalid_branch", headBranch);
    assert.equal(of({ baseBranch: "ma:in" }), "invalid_branch");
    assert.match(misnamed({ headBranch: "feat/a b", baseBranch: "main" }) ?? "", /"feat\/a b" is no name git takes for a branch/);
    assert.match(misnamed({ headBranch: " ", baseBranch: "main" }) ?? "", /are required/);
    // Where nothing says otherwise, the repository's default branch, and only that.
    assert.equal(of({ baseBranch: "release/4.2" }), "base_outside_binding");
    assert.equal(of({ defaultBranch: null }), "base_outside_binding");
    assert.equal(of({ baseBranches: ["release/4.2"], baseBranch: "release/4.2" }), "ok");
    assert.equal(of({ baseBranches: ["release/4.2"] }), "base_outside_binding", "the default branch is none the project names");
    for (const headBranch of ["main", "MAIN"]) assert.equal(of({ headBranch }), "direct_push_to_base_forbidden");
    for (const headBranch of ["release/4.2", "Release/4.2", "master", "production"]) assert.equal(of({ headBranch }), "protected_branch_forbidden", headBranch);
    assert.equal(of({ headBranch: "main", baseBranches: ["dev"], baseBranch: "dev" }), "protected_branch_forbidden");
    assert.equal(of({ branchPrefix: "orbit/" }), "ok");
    assert.equal(of({ branchPrefix: "feat/" }), "branch_outside_binding");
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
