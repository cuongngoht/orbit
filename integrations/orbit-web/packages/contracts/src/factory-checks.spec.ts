import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { checkFactoryCheckNote, requiredWorkflowsOf, type ProjectRequiredWorkflow } from "./factory-checks.js";
import { checkCreateProjectBinding } from "./factory.js";

const REPOSITORY = "3f0c2a52-8a5c-4b57-9b1a-2f1d7a6f0c11";
const OTHER = "6b0c2a52-8a5c-4b57-9b1a-2f1d7a6f0c22";
const ci: ProjectRequiredWorkflow = { provider: "github_actions", repositoryId: REPOSITORY, workflowId: "161335", name: "CI", path: ".github/workflows/ci.yml", revision: null };

const listed = (v: unknown, allowed: string[] = [REPOSITORY]): { list: ProjectRequiredWorkflow[]; why: string } => {
  const errors: string[] = [];
  return { list: requiredWorkflowsOf(v, allowed, errors), why: errors.join("; ") };
};

describe("the checks a project requires", () => {
  test("are named by their provider's own id, in one of the project's repositories -- and by whom may be believed about them, nobody", () => {
    assert.deepEqual(listed([ci, { ...ci, workflowId: "161336", name: " Docs ", path: null, revision: "9f2c" }]), { list: [ci, { ...ci, workflowId: "161336", name: "Docs", path: null, revision: "9f2c" }], why: "" });
    assert.deepEqual(listed([{ provider: "azure_pipelines", repositoryId: REPOSITORY, workflowId: "7", name: "Build" }]).list, [{ provider: "azure_pipelines", repositoryId: REPOSITORY, workflowId: "7", name: "Build", path: null, revision: null }]);
    assert.deepEqual(listed(undefined), { list: [], why: "" });
    const wrong: [unknown, RegExp][] = [
      [{ ...ci, provider: "jenkins" }, /\[0\]\.provider is one of: github_actions, azure_pipelines/],
      [{ ...ci, workflowId: "ci.yml" }, /\[0\]\.workflowId is the number its provider gave it/],
      [{ ...ci, workflowId: 161335 }, /workflowId is the number its provider gave it, as text/],
      [{ ...ci, repositoryId: "acme/tools" }, /repositoryId is the id of one of the company's repositories/],
      [{ ...ci, name: "" }, /name is required/],
      [{ ...ci, path: "a\nb" }, /path is the file it is written in/],
      [{ ...ci, revision: "x".repeat(129) }, /revision is the version of it that counts/],
      [{ ...ci, trusted: true }, /\[0\]\.trusted is not a field of this request/],
      ["ci.yml", /\[0\] must be an object/],
    ];
    for (const [v, why] of wrong) assert.match(listed([v]).why, why);
  });

  test("each once, of a repository the project names, and not without end", () => {
    assert.match(listed([ci, { ...ci, name: "CI again" }]).why, /name each workflow of a repository once/);
    assert.equal(listed([ci, { ...ci, repositoryId: OTHER }], [REPOSITORY, OTHER]).why, "");
    assert.match(listed([{ ...ci, repositoryId: OTHER }]).why, /"CI" is of a repository the project does not name/);
    assert.match(listed(Array.from({ length: 21 }, (_, i) => ({ ...ci, workflowId: String(i + 1) }))).why, /at most 20 workflows/);
    assert.match(listed("ci").why, /at most 20 workflows/);
  });

  test("stand on the project's binding, whose version changes with them; one that names none says so with an empty list", () => {
    const bound = (config: Record<string, unknown>) => checkCreateProjectBinding({ name: "Freight", config: { allowedRepositoryIds: [REPOSITORY], ...config } });
    const kept = bound({ requiredWorkflows: [ci] });
    assert.ok(kept.ok && kept.value.config.requiredWorkflows[0]?.workflowId === "161335");
    const none = bound({});
    assert.ok(none.ok && none.value.config.requiredWorkflows.length === 0);
    const old = bound({ gateDefinitions: ["ci"] });
    assert.ok(!old.ok && /config\.gateDefinitions is not a field/.test(old.errors.join("; ")));
  });
});

describe("what a person notes of a check", () => {
  const note = { repositoryRef: "acme/tools", headSha: "a".repeat(40), workflowKey: "CI", workflowRevision: "9f2c", runKey: "12", attemptNo: 1, conclusion: "success" };

  test("is a note: who may be believed about it is no part of it", () => {
    assert.deepEqual(checkFactoryCheckNote(note), { ok: true, value: note });
    for (const [k, v] of Object.entries({ trusted: true, trustedProvider: "github_actions", rejectionReason: null })) {
      const r = checkFactoryCheckNote({ ...note, [k]: v });
      assert.ok(!r.ok && new RegExp(`${k} is not a field.*believes nobody's word for it`).test(r.errors.join("; ")), k);
    }
  });

  test("names a whole commit, a run and how it ended", () => {
    const { workflowRevision: _version, ...without } = note;
    const r = checkFactoryCheckNote(without);
    assert.ok(r.ok && r.value.workflowRevision === "unknown");
    const wrong: [Record<string, unknown>, RegExp][] = [
      [{ headSha: "abc" }, /headSha is the whole id of a commit/],
      [{ workflowKey: " " }, /workflowKey is required/],
      [{ runKey: 12 }, /runKey is required/],
      [{ attemptNo: 0 }, /attemptNo is a whole number from 1/],
      [{ conclusion: "green" }, /conclusion is one of: success/],
      [{ repositoryRef: "" }, /repositoryRef is required/],
      [{ order: "x" }, /order is not a field of this request/],
    ];
    for (const [over, why] of wrong) {
      const bad = checkFactoryCheckNote({ ...note, ...over });
      assert.ok(!bad.ok && why.test(bad.errors.join("; ")), JSON.stringify(over));
    }
    assert.equal(checkFactoryCheckNote([]).ok, false);
  });
});
