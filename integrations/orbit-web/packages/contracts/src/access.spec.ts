// THE COMPANY'S ACCESS SETTINGS AND BRANCHES, as a person sets them (0.8.2).
import assert from "node:assert/strict";
import { test } from "node:test";
import { branchAllowed, branchMatches, checkAccessRules, checkRegisterRepository, isBranchPattern, modesAllowed } from "./access.js";

const ID = "0b5e2a7c-4d1f-4b8e-9c3a-6f7d8e9a0b1c";

test("a branch pattern: git's characters, * within one segment, ** across segments", () => {
  for (const p of ["main", "release/*", "feature/**", "hotfix-1.2", "users/ann+bob/x"]) assert.equal(isBranchPattern(p), true, p);
  for (const p of ["", "-x", "/main", "a//b", "a/", "a..b", "x.lock", "a@{1}", "a b", "a\nb", "***", "x".repeat(201)]) assert.equal(isBranchPattern(p), false, p);
  assert.equal(branchMatches("main", "main"), true);
  assert.equal(branchMatches("main", "main2"), false);
  assert.equal(branchMatches("release/*", "release/1.0"), true);
  assert.equal(branchMatches("release/*", "release/1.0/hotfix"), false);
  assert.equal(branchMatches("feature/**", "feature/a/b"), true);
  assert.equal(branchMatches("v1.*", "v1x2"), false, "a dot is a dot");
});

test("a branch is let only by every layer's list, and written only where nothing protects it", () => {
  const e = { mode: "READ_WRITE" as const, branches: [["main", "feature/*"], ["feature/*"]], protectedBranches: ["main"] };
  assert.equal(branchAllowed(e, "feature/x"), true);
  assert.equal(branchAllowed(e, "main"), false, "the second list does not let main");
  assert.equal(branchAllowed({ ...e, branches: [] }, "main"), true);
  assert.equal(branchAllowed({ ...e, branches: [] }, "main", true), false, "protected");
  assert.equal(branchAllowed({ ...e, mode: "READ_ONLY" }, "feature/x", true), false, "reading only");
  assert.equal(branchAllowed({ ...e, mode: "NO_ACCESS" }, "feature/x"), false);
});

test("what each scope may set: the company always something concrete, with its ceiling; a mailbox rule only as a ceiling or a restriction", () => {
  assert.deepEqual(modesAllowed("company", "repository"), ["NO_ACCESS", "READ_ONLY", "READ_WRITE"]);
  assert.deepEqual(modesAllowed("department", "mcp_server"), ["INHERIT", "NO_ACCESS", "READ_ONLY"]);
  for (const kind of ["mailbox", "teams_account"] as const) {
    assert.deepEqual(modesAllowed("department", kind), []);
    assert.deepEqual(modesAllowed("employee", kind), ["INHERIT", "NO_ACCESS", "READ_ONLY"]);
  }
  const ok = checkAccessRules({ rules: [{ kind: "repository", resourceId: ID, mode: "READ_ONLY", ceiling: "READ_WRITE", branches: ["main"], version: 0 }] }, "company");
  assert.deepEqual(ok, { ok: true, value: { rules: [{ kind: "repository", resourceId: ID, mode: "READ_ONLY", ceiling: "READ_WRITE", branches: ["main"], version: 0 }] } });
  const refused = [
    { rules: [{ kind: "repository", resourceId: ID, mode: "INHERIT", ceiling: "READ_ONLY" }] },
    { rules: [{ kind: "repository", resourceId: ID, mode: "READ_WRITE", ceiling: "READ_ONLY" }] },
    { rules: [{ kind: "mcp_server", resourceId: ID, mode: "READ_ONLY", ceiling: "READ_WRITE" }] },
    { rules: [{ kind: "mailbox", resourceId: ID, mode: "READ_ONLY", ceiling: "READ_ONLY" }] },
    { rules: [{ kind: "server", resourceId: ID, mode: "READ_ONLY" }] },
    { rules: Array.from({ length: 101 }, () => ({ kind: "repository", resourceId: ID, mode: "READ_ONLY" })) },
    { rules: [{ kind: "repository", resourceId: ID, mode: "READ_ONLY" }], extra: 1 },
  ];
  for (const b of refused) assert.equal(checkAccessRules(b, "company").ok, false, JSON.stringify(b).slice(0, 120));
  assert.equal(checkAccessRules({ rules: [{ kind: "mailbox", resourceId: ID, mode: "NO_ACCESS", ceiling: "READ_ONLY" }] }, "company").ok, true, "a mailbox's company rule is its ceiling");
});

test("a refusal names the scope and the kind in words: what that scope may set, and the most that kind may be given", () => {
  const errorsOf = (rule: Record<string, unknown>, scope: Parameters<typeof checkAccessRules>[1]): string[] => {
    const r = checkAccessRules({ rules: [{ resourceId: ID, ...rule }] }, scope);
    return r.ok ? [] : r.errors;
  };
  assert.deepEqual(errorsOf({ kind: "mailbox", mode: "READ_WRITE" }, "employee"), ["rules[0].mode: an employee sets a mailbox to INHERIT, NO_ACCESS, READ_ONLY"]);
  assert.deepEqual(errorsOf({ kind: "mailbox", mode: "READ_ONLY" }, "department"), ["rules[0]: a department's access to a mailbox is not a rule (give a grant of it instead)"]);
  assert.deepEqual(errorsOf({ kind: "mcp_server", mode: "READ_WRITE" }, "employee"), ["rules[0].mode: an employee sets an MCP server to INHERIT, NO_ACCESS, READ_ONLY"]);
  assert.deepEqual(errorsOf({ kind: "mcp_server", mode: "READ_ONLY", ceiling: "READ_WRITE" }, "company"), ["rules[0].ceiling: an MCP server is at most READ_ONLY"]);
  assert.deepEqual(errorsOf({ kind: "repository", mode: "INHERIT" }, "company"), ["rules[0].mode: the company sets a repository to NO_ACCESS, READ_ONLY, READ_WRITE"]);
});

test("a repository is registered by its source and the id its source lists it by, and nothing else", () => {
  assert.deepEqual(checkRegisterRepository({ source: "github", id: "acme/web" }), { ok: true, value: { source: "github", id: "acme/web" } });
  for (const b of [{}, { source: "gitlab", id: "x" }, { source: "github", id: "" }, { source: "github", id: "a\nb" }, { source: "github", id: "a", token: "x" }]) assert.equal(checkRegisterRepository(b).ok, false, JSON.stringify(b));
});
