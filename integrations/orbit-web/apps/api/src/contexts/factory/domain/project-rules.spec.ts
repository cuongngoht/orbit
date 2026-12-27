import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { judge, type JudgedChange, type ProjectRules } from "./project-rules.js";

const REPOSITORY = "11111111-1111-4111-8111-111111111111";
const change = (o: Partial<JudgedChange> = {}): JudgedChange => ({ repositoryId: REPOSITORY, headBranch: "feat/export", baseBranch: "main", defaultBranch: "main", protectedBranches: [], touched: ["src/a.ts"], ...o });
const rules = (o: Partial<ProjectRules["config"]> = {}, archived = false): ProjectRules => ({
  name: "Billing",
  archived,
  config: { allowedRepositoryIds: [REPOSITORY], baseBranches: [], branchPrefix: null, protectedPaths: ["db/**"], allowSensitiveChanges: false, automaticPullRequests: false, ...o },
});
const code = (r: ProjectRules | null, c: JudgedChange): string | null => judge(r, c).refusal?.code ?? null;

describe("what a project lets a pull request be", () => {
  test("one of its repositories, onto one of its branches, from a branch it would call its own", () => {
    assert.equal(code(rules(), change()), null);
    assert.equal(code(rules({ allowedRepositoryIds: [] }), change()), "repository_outside_binding", "a binding that names none lets none");
    assert.equal(code(rules({}, true), change()), "project_archived");
    assert.equal(code(rules({ baseBranches: ["develop"] }), change()), "base_outside_binding");
    assert.equal(code(rules({ baseBranches: ["develop"] }), change({ baseBranch: "develop" })), null);
    assert.equal(code(rules({ branchPrefix: "orbit/" }), change()), "branch_outside_binding");
    assert.equal(code(rules(), change({ headBranch: "release", protectedBranches: ["Release"] })), "protected_branch_forbidden");
  });

  test("a file held apart is named, and refused unless its owner lets such changes", () => {
    const touched = ["src/a.ts", "db/one.sql", ".github/workflows/ci.yml"];
    const no = judge(rules(), change({ touched }));
    assert.deepEqual([no.refusal?.code, no.guarded], ["protected_paths", ["db/one.sql", ".github/workflows/ci.yml"]]);
    assert.deepEqual(judge(rules({ allowSensitiveChanges: true }), change({ touched })), { refusal: null, guarded: ["db/one.sql", ".github/workflows/ci.yml"] });
  });

  test("work of no project goes onto the repository's default branch, and says which files decide how it is built", () => {
    assert.equal(code(null, change()), null);
    assert.equal(code(null, change({ baseBranch: "develop" })), "base_outside_binding");
    assert.deepEqual(judge(null, change({ touched: ["db/one.sql", "Dockerfile"] })), { refusal: null, guarded: ["Dockerfile"] });
  });
});
