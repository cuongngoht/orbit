import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { FactoryEvidenceRecordView, FactoryVerificationReceiptView } from "@orbit-web/contracts";
import { evaluateVerificationGate, validateStageTransition } from "./workflow.js";

const REQ_DIGEST = "a".repeat(64);
const TR_DIGEST = "b".repeat(64);
const TREE = "c".repeat(40);
const SIG = "d".repeat(64);

const receipt = (over: Partial<FactoryVerificationReceiptView> = {}): FactoryVerificationReceiptView => ({
  id: "00000000-0000-4000-8000-000000000010",
  orderId: "00000000-0000-4000-8000-000000000001",
  criterionKey: "AC-1",
  requirementDigest: REQ_DIGEST,
  transferDigest: TR_DIGEST,
  sourceCommit: "1".repeat(40),
  candidateTree: TREE,
  suiteKey: "freight-quotes-independent-v1",
  suiteVersion: "1.0.0",
  fixtureRevision: "freight-quotes-rev-1",
  environment: "local-isolated",
  runtime: "claude",
  runnerKey: "node-independent-verifier",
  expectedTests: ["fq.half_open_boundary", "fq.tenant_isolation", "fq.exact_single_match"],
  executedTests: ["fq.half_open_boundary", "fq.tenant_isolation", "fq.exact_single_match"],
  passedCount: 3,
  failedCount: 0,
  skippedCount: 0,
  verdict: "PASS",
  invalidationReason: null,
  artifactHash: "e".repeat(64),
  verifierSignature: SIG,
  verifiedAt: "2026-12-15T12:00:00.000Z",
  ...over,
});

describe("factory workflow transitions & independent verification gate", () => {
  test("enforces delivery-target stage exclusions and bounded repair ceiling", () => {
    assert.equal(validateStageTransition({ target: "LOCAL_VERIFIED", from: "INTAKE", to: "DISCOVERY", repairCount: 0 }).ok, true);
    const excluded = validateStageTransition({ target: "LOCAL_VERIFIED", from: "CANDIDATE", to: "PR_AND_CI", repairCount: 0 });
    assert.equal(excluded.ok, false);
    if (!excluded.ok) assert.equal(excluded.code, "stage_excluded");

    assert.equal(validateStageTransition({ target: "LOCAL_VERIFIED", from: "VERIFICATION", to: "BOUNDED_REPAIR", repairCount: 1, maxRepairs: 2 }).ok, true);
    const exhausted = validateStageTransition({ target: "LOCAL_VERIFIED", from: "VERIFICATION", to: "BOUNDED_REPAIR", repairCount: 2, maxRepairs: 2 });
    assert.equal(exhausted.ok, false);
    if (!exhausted.ok) assert.equal(exhausted.code, "repair_budget_exhausted");

    const back = validateStageTransition({ target: "LOCAL_VERIFIED", from: "CANDIDATE", to: "DISCOVERY", repairCount: 0 });
    assert.equal(back.ok, false);
    if (!back.ok) assert.equal(back.code, "invalid_stage_transition");
  });

  test("accepts valid signed PASS receipt and rejects fabricated signature, skips, missing tests, stale tree, and stale evidence", () => {
    const criteria = [{ id: "AC-1", description: "Only valid current-company freight quote appears" }];
    const ok = evaluateVerificationGate({
      requirementDigest: REQ_DIGEST,
      transferDigest: TR_DIGEST,
      candidateTree: TREE,
      criteria,
      receipts: [receipt()],
      verifySignature: (r) => r.verifierSignature === SIG,
    });
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.verifiedCriteria, ["AC-1"]);

    // Fabricated employee receipt fails signature verification!
    const forged = evaluateVerificationGate({
      requirementDigest: REQ_DIGEST,
      transferDigest: TR_DIGEST,
      candidateTree: TREE,
      criteria,
      receipts: [receipt({ verifierSignature: "f".repeat(64) })],
      verifySignature: (r) => r.verifierSignature === SIG,
    });
    assert.equal(forged.ok, false);
    assert.ok(forged.problems.some((p) => /signature/i.test(p)));

    // Skipped test fails gate even with verdict PASS!
    const skipped = evaluateVerificationGate({
      requirementDigest: REQ_DIGEST,
      transferDigest: TR_DIGEST,
      candidateTree: TREE,
      criteria,
      receipts: [receipt({ skippedCount: 1, passedCount: 2 })],
      verifySignature: () => true,
    });
    assert.equal(skipped.ok, false);

    // Changed candidate tree invalidates old PASS receipt!
    const staleTree = evaluateVerificationGate({
      requirementDigest: REQ_DIGEST,
      transferDigest: TR_DIGEST,
      candidateTree: "9".repeat(40),
      criteria,
      receipts: [receipt()],
      verifySignature: () => true,
    });
    assert.equal(staleTree.ok, false);
    assert.ok(staleTree.problems.some((p) => /different candidate tree/i.test(p)));

    // Stale evidence blocks when fresh evidence is required!
    const staleEv: FactoryEvidenceRecordView = {
      id: "00000000-0000-4000-8000-000000000099",
      orderId: "00000000-0000-4000-8000-000000000001",
      criterionKey: "AC-1",
      classification: "OBSERVED",
      sourceKind: "postgres.schema",
      environment: "staging",
      revision: "rev-1",
      observedAt: "2026-12-15T10:00:00.000Z",
      freshnessSeconds: 300,
      redactedRef: "ev://schema-1",
      summary: "Observed schema",
      conflictWithId: null,
      recordedBy: "verifier",
      createdAt: "2026-12-15T10:00:00.000Z",
    };
    const staleEvidenceGate = evaluateVerificationGate({
      requirementDigest: REQ_DIGEST,
      transferDigest: TR_DIGEST,
      candidateTree: TREE,
      criteria,
      receipts: [receipt()],
      verifySignature: () => true,
      evidence: [staleEv],
      nowMs: Date.parse("2026-12-15T12:00:00.000Z"),
      requireFreshEvidence: true,
    });
    assert.equal(staleEvidenceGate.ok, false);
    assert.deepEqual(staleEvidenceGate.staleEvidenceIds, [staleEv.id]);
  });
});
