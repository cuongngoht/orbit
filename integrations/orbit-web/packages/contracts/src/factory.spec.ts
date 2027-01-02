import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  checkCreateProjectBinding,
  checkDraftFromResult,
  checkFactoryCancelProposal,
  checkFactoryIntentDecision,
  checkFactoryProposal,
  checkFactoryReleaseObservation,
  checkPreparedRequirement,
  checkUpdateProjectBinding,
  FACTORY_ONE_STEP_OPERATIONS,
  isPathRule,
  PREPARED_REQUIREMENT_FORM,
  readPreparedRequirement,
  type ProjectBindingConfig,
} from "./factory.js";

const REPOSITORY = "3f0c2a52-8a5c-4b57-9b1a-2f1d7a6f0c11";
const config = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ allowedRepositoryIds: [REPOSITORY], ...over });
const read = (over: Record<string, unknown> = {}): ProjectBindingConfig => {
  const r = checkCreateProjectBinding({ name: "Freight", config: config(over) });
  assert.ok(r.ok, r.ok ? "" : r.errors.join("; "));
  return r.value.config;
};
const refused = (over: Record<string, unknown>, why: RegExp): void => {
  const r = checkCreateProjectBinding({ name: "Freight", config: config(over) });
  assert.equal(r.ok, false, JSON.stringify(over));
  if (!r.ok) assert.match(r.errors.join("; "), why);
};

describe("a project binding", () => {
  test("lets nothing by itself: a pull request waits for the owner, and a sensitive file is refused, unless the binding says so", () => {
    const c = read();
    assert.deepEqual([c.baseBranches, c.branchPrefix, c.automaticPullRequests, c.allowSensitiveChanges], [[], null, false, false]);
    const open = read({ baseBranches: ["main", "release/4.2"], branchPrefix: "orbit/", automaticPullRequests: true, allowSensitiveChanges: true, protectedPaths: ["docker/**", "/docs/adr/", "**/*.pem"] });
    assert.deepEqual([open.baseBranches, open.branchPrefix, open.automaticPullRequests, open.allowSensitiveChanges], [["main", "release/4.2"], "orbit/", true, true]);
    assert.deepEqual(open.protectedPaths, ["docker/**", "/docs/adr/", "**/*.pem"]);
  });

  test("names the branches a change goes onto exactly, and what a branch of the Factory begins with", () => {
    refused({ baseBranches: ["main", "feat/*"] }, /baseBranches must name branches exactly/);
    refused({ baseBranches: ["main", "main"] }, /name each branch once/);
    refused({ baseBranches: "main" }, /baseBranches must be an array/);
    refused({ branchPrefix: "orbit/*" }, /branchPrefix must be the beginning of a branch name/);
    refused({ branchPrefix: "-x" }, /branchPrefix must be/);
    refused({ branchPrefix: "x".repeat(81) }, /branchPrefix must be/);
    assert.equal(read({ branchPrefix: "feat-" }).branchPrefix, "feat-");
    refused({ automaticPullRequests: "yes" }, /automaticPullRequests must be true or false/);
    refused({ allowSensitiveChanges: 1 }, /allowSensitiveChanges must be true or false/);
  });

  test("a rule nobody would read is refused, never dropped: an unknown field, one nothing holds work to, a path that names nothing", () => {
    refused({ allowedBranches: ["main", "feat/*"] }, /config\.allowedBranches is not a field/);
    for (const f of ["permittedApis", "mcpServerIds", "observabilityResources", "dependencySources", "pipelineIds", "deploymentTargets", "rollbackConstraints", "maxDurationMinutes"]) refused({ [f]: [] }, new RegExp(`config\\.${f} is not a field`));
    const u = checkUpdateProjectBinding({ config: config({ protectedPath: ["x"] }) });
    assert.equal(u.ok, false);
    for (const p of ["../secrets", "a//b", "a\\b", "./a", "/"]) refused({ protectedPaths: [p] }, /names no path of a repository/);
    assert.deepEqual(["docker", "docker/", "/docker", ".github/workflows/**", "**/*.pem", "a?c"].map(isPathRule), [true, true, true, true, true, true]);
  });
});

describe("what is asked to be done outside Orbit Web", () => {
  const asked = { operationKind: "staging_deploy", environment: "staging", providerTarget: "acme/tools", payload: { version: "4.2" } };
  const why = (over: Record<string, unknown>): string => {
    const r = checkFactoryProposal({ ...asked, ...over });
    return r.ok ? "" : r.errors.join("; ");
  };

  test("an owner asks for one thing done in one step, named whole; a pull request is its engineer's to propose", () => {
    for (const operationKind of FACTORY_ONE_STEP_OPERATIONS) assert.equal(why({ operationKind }), "", operationKind);
    assert.match(why({ operationKind: "pull_request" }), /proposed by the work order's own engineer, of the candidate that was verified/);
    for (const operationKind of ["git_push", undefined, "anything"]) assert.match(why({ operationKind }), /operationKind is one of/);
    assert.match(why({ environment: " ", providerTarget: "", payload: [] }), /environment is required.*providerTarget is required.*payload must be an object/);
    assert.match(why({ ttlSeconds: 0.5, summary: "" }), /summary is text.*ttlSeconds is a whole number/);
    assert.match(why({ trusted: true }), /trusted is not a field/);
    assert.equal(checkFactoryProposal(null).ok, false);
  });

  test("whoever asks for a merge does not say what has to pass before it: the project's binding does", () => {
    const flow = { workflowKey: "ci.yml", expectedProvider: "github" };
    assert.match(why({ operationKind: "git_merge", requiredWorkflows: [flow] }), /requiredWorkflows is not a field/);
    assert.match(why({ operationKind: "git_merge", payload: { prNumber: 12, requiredWorkflows: [] } }), /payload\.requiredWorkflows is not a field.*the project's binding names the checks that have to pass/);
  });

  test("a person says again or stop, and why they call one off", () => {
    for (const decision of ["again", "stop"] as const) assert.deepEqual(checkFactoryIntentDecision({ decision }), { ok: true, value: { decision } });
    for (const v of [{}, { decision: "yes" }, { decision: "again", force: true }, null]) assert.equal(checkFactoryIntentDecision(v).ok, false);
    assert.deepEqual(checkFactoryCancelProposal({ reason: "  not now " }), { ok: true, value: { reason: "not now" } });
    for (const v of [undefined, {}, { reason: " " }]) assert.deepEqual(checkFactoryCancelProposal(v), { ok: true, value: { reason: "Cancelled by its owner." } });
    for (const v of [{ reason: 1 }, { reason: "x".repeat(501) }, { why: "x" }, []]) assert.equal(checkFactoryCancelProposal(v).ok, false);
  });

  test("what a person saw where a release was put is said whole: what runs there, and whether it is well", () => {
    const seen = { servingRevision: "f".repeat(40), servingArtifactDigest: `sha256:${"7".repeat(64)}`, healthOk: true, smokeOk: true };
    const not = (over: Record<string, unknown>): string => {
      const r = checkFactoryReleaseObservation({ ...seen, ...over });
      return r.ok ? "" : r.errors.join("; ");
    };
    assert.deepEqual(checkFactoryReleaseObservation(seen), { ok: true, value: seen });
    assert.equal(not({ servingRevision: null, servingArtifactDigest: null, healthOk: false, smokeOk: false }), "", "nobody could tell what runs there: that is an answer too");
    assert.equal(not({ migrationState: "applied" }), "");
    assert.match(not({ servingRevision: undefined, servingArtifactDigest: " " }), /servingRevision is text.*servingArtifactDigest is text/);
    assert.match(not({ healthOk: "yes", smokeOk: undefined }), /healthOk is true or false.*smokeOk is true or false/);
    assert.match(not({ migrationState: "done" }), /migrationState is one of: applied, pending, failed, not_applicable/);
    assert.match(not({ verified: true }), /verified is not a field/);
    for (const v of [null, undefined, [], "ok"]) assert.equal(checkFactoryReleaseObservation(v).ok, false);
  });
});

describe("a requirement an employee prepared", () => {
  const PREPARED = { objective: "Freight is rounded to whole cents.", acceptanceCriteria: [{ id: "AC-1", description: "12.505 kg cost what the tariff says." }], risks: ["Old invoices keep what they say."] };

  test("says what is to be changed and how that is shown; what it leaves out is nothing to say", () => {
    const r = checkPreparedRequirement(PREPARED);
    assert.ok(r.ok);
    assert.deepEqual(r.value, { ...PREPARED, functionalRequirements: [], nonFunctionalRequirements: [], constraints: [], exclusions: [] });
  });

  test("and nothing about where, by whom or on whose word: each other field is refused, and so is one that proves nothing", () => {
    const wrong = (v: unknown): string => {
      const r = checkPreparedRequirement(v);
      return r.ok ? "" : r.errors.join("; ");
    };
    for (const field of ["projectBindingId", "sourceKind", "sourceRecordIds", "handoffHashes", "deliverables", "deliveryTarget", "approved"]) assert.match(wrong({ ...PREPARED, [field]: null }), new RegExp(`^${field} is not one of its fields`));
    assert.match(wrong({ ...PREPARED, acceptanceCriteria: [] }), /acceptanceCriteria must contain 1\.\.50/);
    assert.match(wrong({ acceptanceCriteria: PREPARED.acceptanceCriteria }), /objective is required/);
    for (const v of [null, [PREPARED], "text"]) assert.equal(wrong(v), "it is not one JSON object");
  });

  test("it is read from its file as it stands there", () => {
    assert.equal(readPreparedRequirement(`\uFEFF${JSON.stringify(PREPARED, null, 2)}\n`).ok, true);
    assert.deepEqual(readPreparedRequirement("# A requirement"), { ok: false, errors: ["it is not valid JSON"] });
  });

  test("whoever writes one is told every field there is", () => {
    for (const field of ["objective", "acceptanceCriteria", "functionalRequirements", "nonFunctionalRequirements", "constraints", "exclusions", "risks"]) assert.ok(PREPARED_REQUIREMENT_FORM.includes(`"${field}"`), field);
  });

  test("a draft is asked for by the mission it came of, and by a project where its owner names one", () => {
    const [missionId, projectBindingId] = [REPOSITORY, "3f0c2a52-8a5c-4b57-9b1a-2f1d7a6f0c12"];
    for (const body of [{ missionId }, { missionId, projectBindingId }, { missionId, projectBindingId: null }]) assert.deepEqual(checkDraftFromResult(body), { ok: true, value: body });
    for (const body of [{}, { missionId: "m1" }, { missionId, projectBindingId: 7 }, { missionId, objective: "Another" }, null]) assert.equal(checkDraftFromResult(body).ok, false, JSON.stringify(body));
  });
});
