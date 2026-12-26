import assert from "node:assert/strict";
import { test } from "node:test";
import { projectPayload } from "./projection.js";
import { placeOf } from "./event-place.js";

const REPOSITORY = "3411EBC1-D5AA-464F-9615-0B527BC66719";
const PROJECT = "be9b3917-87e6-42a4-a549-2bc06a7a878f";

test("a GitHub event's repository is its number", () => {
  assert.deepEqual(placeOf("github", { action: "opened", repository: { id: 1296269, full_name: "octo/app" } }), { repositoryId: "1296269", projectId: null });
  for (const body of [{}, { repository: null }, { repository: { id: "1296269" } }, { repository: { id: -1 } }, { repository: [{ id: 1 }] }, null, "text", []]) assert.deepEqual(placeOf("github", body), { repositoryId: null, projectId: null });
});

test("an Azure DevOps event names its repository and its project, in lower case", () => {
  const none = { repositoryId: null, projectId: null };
  assert.deepEqual(placeOf("azure_devops", { eventType: "workitem.updated", resource: { id: 2 }, resourceContainers: { project: { id: PROJECT } } }), { ...none, projectId: PROJECT });
  assert.deepEqual(placeOf("azure_devops", { eventType: "git.pullrequest.updated", resource: { repository: { id: REPOSITORY, project: { id: PROJECT.toUpperCase() } } } }), { repositoryId: REPOSITORY.toLowerCase(), projectId: PROJECT });
  assert.deepEqual(placeOf("azure_devops", { resource: { repository: { id: "app" } }, resourceContainers: { project: { id: 7 } } }), none);
});

test("a pull request's event names its repository however much it says before it", () => {
  const fields = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`field_${i}`, i]));
  const body = { action: "review_requested", number: 7, pull_request: { id: 1, ...fields }, repository: { id: 42 } };
  assert.equal(projectPayload(body)?.["repository.id"], undefined, "past what a projection keeps");
  assert.equal(placeOf("github", body).repositoryId, "42");
});
