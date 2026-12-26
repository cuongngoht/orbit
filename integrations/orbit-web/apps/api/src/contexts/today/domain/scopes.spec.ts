import assert from "node:assert/strict";
import { test } from "node:test";
import { SCOPE_KEY } from "@orbit-web/contracts";
import { azureIdentity, azureProjectScope, azureRepositoryScope, githubIdentity, githubRepositoryScope, githubUserOf, isScopeOf, objectKeyOf, objectNumberOf, sourceTitle, sourceUrl } from "./scopes.js";

const ORG = "0a6f6f8e-5a0f-4c3b-8f43-1c1a7c1f7a10";
const ID = "6f1a7a52-3f5b-4a2e-9d0c-2b8a4f0c1d11";

test("a scope's key is what the contract takes, and says its own kind", () => {
  const keys = { github_repository: githubRepositoryScope(42), azure_project: azureProjectScope(ORG, ID), azure_repository: azureRepositoryScope(ORG, ID) } as const;
  for (const [kind, key] of Object.entries(keys)) {
    assert.match(key, SCOPE_KEY);
    for (const other of ["github_repository", "azure_project", "azure_repository"] as const) assert.equal(isScopeOf(other, key), other === kind, `${key} as ${other}`);
  }
});

test("one person at two tenants is two identities, and no name is in either", () => {
  assert.notEqual(azureIdentity(ORG, ID), azureIdentity(ID, ID));
  assert.equal(githubIdentity(583231), "github.com:583231");
});

test("a source's page is built from its names, each in its own place", () => {
  assert.equal(sourceUrl({ kind: "github_repository", organization: "acme", project: null, name: "app" }), "https://github.com/acme/app");
  assert.equal(sourceUrl({ kind: "azure_project", organization: "fabrikam", project: null, name: "HR portal" }), "https://dev.azure.com/fabrikam/HR%20portal");
  assert.equal(sourceUrl({ kind: "azure_repository", organization: "fabrikam", project: "HR portal", name: "a/../b?x#y" }), "https://dev.azure.com/fabrikam/HR%20portal/_git/a%2F..%2Fb%3Fx%23y");
  assert.equal(sourceTitle({ kind: "azure_repository", organization: "fabrikam", project: "HR portal", name: "web" }), "fabrikam/HR portal/web");
  assert.equal(sourceTitle({ kind: "azure_project", organization: "fabrikam", project: null, name: "HR portal" }), "fabrikam/HR portal");
});

test("an object is known by its number inside the scope that number is unique in", () => {
  const org = "11111111-1111-4111-8111-111111111111";
  const project = "22222222-2222-4222-8222-222222222222";
  const repo = "33333333-3333-4333-8333-333333333333";
  // GitHub counts issues and pull requests together, each repository its own.
  assert.equal(objectKeyOf("issue", githubRepositoryScope(41), 7), "github:issue:41:7");
  assert.equal(objectKeyOf("pull_request", githubRepositoryScope(42), 7), "github:pull:42:7");
  assert.equal(objectKeyOf("pull_request", azureRepositoryScope(org, repo), 7), `azure:pull:${org}:${repo}:7`);
  // A work item keeps its number when it moves to another project: its key names none.
  assert.equal(objectKeyOf("work_item", azureProjectScope(org, project), 7), `azure:work_item:${org}:7`);
  assert.equal(objectNumberOf(`azure:work_item:${org}:7`), 7);
  assert.equal(githubUserOf(githubIdentity(99)), 99);
});
