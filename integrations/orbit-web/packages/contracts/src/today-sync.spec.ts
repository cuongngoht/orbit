import assert from "node:assert/strict";
import { test } from "node:test";
import { checkAskTodaySync, checkPreviewScope } from "./today-sync.js";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const errorsOf = (c: { ok: boolean; errors?: string[] }): string[] => (c.ok ? [] : (c.errors as string[]));

test("a request to read now names nothing (everything), a connection, or sources -- each once", () => {
  assert.deepEqual(checkAskTodaySync(undefined), { ok: true, value: { connectionId: null, sourceIds: null } });
  assert.deepEqual(checkAskTodaySync({}), { ok: true, value: { connectionId: null, sourceIds: null } });
  assert.deepEqual(checkAskTodaySync({ connectionId: A, sourceIds: [B, B] }), { ok: true, value: { connectionId: A, sourceIds: [B] } });
});

test("what is not one is said, field by field", () => {
  assert.deepEqual(errorsOf(checkAskTodaySync([])), ["the body must be a JSON object"]);
  assert.deepEqual(errorsOf(checkAskTodaySync({ connectionId: "github" })), ["connectionId must be a connection's id"]);
  assert.deepEqual(errorsOf(checkAskTodaySync({ sourceIds: [] })), ["sourceIds must list 1 to 200 sources' ids"]);
  assert.deepEqual(errorsOf(checkAskTodaySync({ sourceIds: [A, "x"] })), ["sourceIds must list 1 to 200 sources' ids"]);
  assert.deepEqual(errorsOf(checkAskTodaySync({ account: A })), ["account is not a field of this request"]);
});

test("a look at a scope names it as a choice does", () => {
  assert.deepEqual(checkPreviewScope({ kind: "github_repository", organization: "octo", name: "one" }), { ok: true, value: { kind: "github_repository", organization: "octo", project: null, name: "one", scopeKey: null } });
  assert.deepEqual(checkPreviewScope({ kind: "azure_repository", organization: "contoso", project: "Web", name: "site", scopeKey: `azure:repo:${A}:${B}` }), {
    ok: true,
    value: { kind: "azure_repository", organization: "contoso", project: "Web", name: "site", scopeKey: `azure:repo:${A}:${B}` },
  });
  // A project's name says nothing of a repository of GitHub's.
  assert.deepEqual(checkPreviewScope({ kind: "github_repository", organization: "octo", project: "x", name: "one" }), { ok: true, value: { kind: "github_repository", organization: "octo", project: null, name: "one", scopeKey: null } });
  assert.deepEqual(errorsOf(checkPreviewScope({ kind: "team", organization: "", name: "x".repeat(201), scopeKey: "github:repo:0" })), [
    "kind must be one of github_repository, azure_project, azure_repository",
    "organization must be 1 to 120 characters",
    "name must be 1 to 200 characters",
    "scopeKey is not one",
  ]);
  assert.deepEqual(errorsOf(checkPreviewScope({ kind: "azure_repository", organization: "contoso", name: "site" })), ["project must be 1 to 200 characters"]);
  // What people write to each other is not shown before it is watched.
  for (const kind of ["teams_chats", "teams_channel"]) assert.deepEqual(errorsOf(checkPreviewScope({ kind, organization: "Platform", name: "Support" })), ["kind must be one of github_repository, azure_project, azure_repository"]);
});
