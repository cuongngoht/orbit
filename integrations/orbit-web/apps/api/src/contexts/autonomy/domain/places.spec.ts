// Which of the company's repositories something outside is about.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { NewsPlace } from "../../automation/domain/provider-news.js";
import { areasOf, namesOf, repositoriesAt, type Repository } from "./places.js";

const LOGISTICS = "4bc14d40-c903-45e2-872e-0462c7748079";
const github = (id: string, fullName: string): Repository => {
  const [owner = "", name = ""] = fullName.split("/");
  return { id, source: "github", externalId: fullName, fullName, owner, project: null, name };
};
const azure = (id: string, project: string, name: string, guid: string): Repository => ({ id, source: "azure", externalId: `fabrikam/${guid}`, fullName: `fabrikam/${project}/${name}`, owner: "fabrikam", project, name });
const ALL = [github("tools", "acme/tools"), github("site", "acme/site"), azure("logistics", "Fiber", "logistics", LOGISTICS), azure("billing", "Fiber", "billing", "b"), azure("hr", "People", "hr", "c")];

const at = (thing: string, kind: "issue" | "work_item" | "pull_request" | "build", over: Partial<NewsPlace> = {}): string[] | null =>
  repositoriesAt(ALL, { thing, kind, place: { owner: "fabrikam", project: null, projectId: null, repository: null, repositoryId: null, ...over } })?.map((r) => r.id) ?? null;

test("a repository of GitHub's is that one, however its name is written, and never one of Azure DevOps's", () => {
  assert.deepEqual(at("github:issue:1:2", "issue", { owner: "Acme", repository: "Tools", repositoryId: "1" }), ["tools"]);
  assert.deepEqual(at("github:issue:1:2", "issue", { owner: "acme", repository: "other" }), []);
  assert.deepEqual(at("github:issue:1:2", "issue", { owner: "fabrikam", repository: "logistics" }), []);
});
test("a work item is about every repository of its project that is watched", () => {
  assert.deepEqual(at("azure:work_item:fabrikam:1", "work_item", { project: "fiber" }), ["logistics", "billing"]);
  assert.deepEqual(at("azure:work_item:other:1", "work_item", { owner: "other", project: "fiber" }), []);
  assert.equal(at("azure:work_item:fabrikam:1", "work_item"), null, "it does not say which project");
});
test("a pull request and a build are about the repository they name, and about none where that is another's", () => {
  assert.deepEqual(at("azure:pull:x:3", "pull_request", { project: "Fiber", repositoryId: LOGISTICS }), ["logistics"]);
  assert.deepEqual(at("azure:build:fabrikam:main:9", "build", { project: "Fiber", repository: "secret", repositoryId: "d" }), []);
  assert.deepEqual(at("azure:build:fabrikam:main:9", "build", { project: "Fiber", repository: "acme/tools" }), [], "a pipeline of a repository of GitHub's");
  assert.equal(at("azure:build:fabrikam:main:9", "build", { projectId: "p" }), null);
});
test("they are asked for by their places, each once, and named in one clause", () => {
  assert.deepEqual(areasOf(ALL), ["github:acme/tools", "github:acme/site", "azure:fabrikam/fiber", "azure:fabrikam/people"]);
  assert.deepEqual([0, 1, 2, 3, 5].map((n) => namesOf(ALL.slice(0, n))), ["", "acme/tools", "acme/tools and acme/site", "acme/tools, acme/site and fabrikam/Fiber/logistics", "acme/tools, acme/site, fabrikam/Fiber/logistics and 2 more"]);
});
