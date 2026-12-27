import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, test } from "node:test";
import type { ProjectBindingConfig } from "@orbit-web/contracts";
import { computeActionFingerprint, computeBindingDigest, computeCandidateManifestDigest, computeRequirementDigest, computeTransferDigest } from "./digests.js";

const sha256 = (t: string): string => createHash("sha256").update(t, "utf8").digest("hex");

describe("Factory canonical digests", () => {
  test("requirementDigest sorts set-like provenance arrays while preserving ordered requirement lists", () => {
    const base = {
      sourceKind: "direct" as const,
      conversationId: null,
      proposalId: null,
      sourceMissionIds: ["m-2", "m-1"],
      sourceRecordIds: ["r-2", "r-1"],
      handoffHashes: ["b".repeat(64), "a".repeat(64)],
      fileHashes: ["d".repeat(64), "c".repeat(64)],
      objective: "Fix quote validity",
      functionalRequirements: ["First", "Second"],
      nonFunctionalRequirements: ["Tenant isolated"],
      acceptanceCriteria: [{ id: "AC-1", description: "Exclude expired" }],
      constraints: ["Zero deps"],
      exclusions: ["No prod deploy"],
      risks: ["Off by one"],
      deliverables: [{ name: "report.md", required: true }],
      projectBindingId: null,
    };
    const reorderedSets = {
      ...base,
      sourceMissionIds: ["m-1", "m-2", "m-1"],
      sourceRecordIds: ["r-1", "r-2"],
      handoffHashes: ["a".repeat(64), "b".repeat(64)],
      fileHashes: ["c".repeat(64), "d".repeat(64)],
    };
    const reorderedFunctional = { ...base, functionalRequirements: ["Second", "First"] };

    assert.equal(computeRequirementDigest(base, sha256), computeRequirementDigest(reorderedSets, sha256));
    assert.notEqual(computeRequirementDigest(base, sha256), computeRequirementDigest(reorderedFunctional, sha256));
  });

  test("transfer, binding, candidate manifest, and action fingerprint digests stay distinct and change on any material field", () => {
    const ci = { provider: "github_actions" as const, repositoryId: "r1", workflowId: "7", name: "ci", path: ".github/workflows/ci.yml", revision: null };
    const binding = (over: Partial<ProjectBindingConfig> = {}): string =>
      computeBindingDigest(
        {
          allowedRepositoryIds: ["r1"],
          baseBranches: ["main"],
          branchPrefix: null,
          automaticPullRequests: false,
          allowSensitiveChanges: false,
          environments: ["local"],
          databaseConnectionIds: [],
          protectedPaths: [],
          requiredWorkflows: [ci],
          dataExportPolicy: { allowedProviders: ["claude"], allowRawDataExport: false },
          maxSpendUsd: 5,
          ...over,
        },
        sha256,
      );
    const b1 = binding();
    const b2 = binding({ dataExportPolicy: { allowedProviders: ["codex"], allowRawDataExport: false } });
    assert.notEqual(b1, b2);
    // Which checks a project requires is a set, and which of them, and which version of one, is all part of it.
    const lint = { ...ci, workflowId: "9", name: "lint" };
    assert.equal(binding({ requiredWorkflows: [ci, lint] }), binding({ requiredWorkflows: [lint, ci] }));
    for (const requiredWorkflows of [[], [lint], [{ ...ci, revision: "a".repeat(40) }], [{ ...ci, repositoryId: "r2" }]]) assert.notEqual(binding({ requiredWorkflows }), b1);

    const t1 = computeTransferDigest({
      requirementDigest: "1".repeat(64),
      projectBindingId: "b-1",
      bindingRevision: 1,
      bindingDigest: b1,
      deliveryTarget: "LOCAL_VERIFIED",
      mandatoryChecks: ["approved_scope", "independent_verification"],
      excludedStages: [],
      priority: 5,
      deadline: null,
      workOrderCpuCeilingMillis: null,
      workOrderMemoryCeilingMiB: null,
    }, sha256);
    const t2 = computeTransferDigest({
      requirementDigest: "1".repeat(64),
      projectBindingId: "b-1",
      bindingRevision: 1,
      bindingDigest: b2,
      deliveryTarget: "LOCAL_VERIFIED",
      mandatoryChecks: ["independent_verification", "approved_scope"],
      excludedStages: [],
      priority: 5,
      deadline: null,
      workOrderCpuCeilingMillis: null,
      workOrderMemoryCeilingMiB: null,
    }, sha256);
    assert.notEqual(t1, t2);

    const cm = computeCandidateManifestDigest({
      transferDigest: t1,
      baseSha: "a".repeat(40),
      candidateCommit: "b".repeat(40),
      candidateTree: "c".repeat(40),
      patchDigest: "d".repeat(64),
      suites: ["unit", "integration"],
      inputArtifacts: [{ name: "spec.md", sha256: "e".repeat(64) }],
    }, sha256);
    const fp = computeActionFingerprint({
      action: "repository.push",
      accountId: "acc-1",
      orderId: "ord-1",
      candidateOrArtifact: cm,
      destination: "github:octo/sum",
      approvedParameters: { branch: "feat/fix" },
      preconditions: { baseSha: "a".repeat(40) },
    }, sha256);
    assert.equal(cm.length, 64);
    assert.equal(fp.length, 64);
    assert.notEqual(cm, fp);
  });
});
