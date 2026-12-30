import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { FactoryEvidenceRecordView, FactoryVerificationReceiptView } from "@orbit-web/contracts";
import { evaluateVerificationGate, mayRecordAs, validateStageTransition, VERIFICATION_EVIDENCE } from "./workflow.js";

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

    // Re-implementation and re-verification after CANDIDATE or PR_AND_CI (e.g. failed push/CI or owner revision) are allowed,
    // while jumping back to DISCOVERY or DESIGN stays refused.
    assert.equal(validateStageTransition({ target: "PR_VERIFIED", from: "PR_AND_CI", to: "VERIFICATION", repairCount: 0 }).ok, true);
    assert.equal(validateStageTransition({ target: "PR_VERIFIED", from: "PR_AND_CI", to: "IMPLEMENTATION", repairCount: 0 }).ok, true);
    assert.equal(validateStageTransition({ target: "LOCAL_VERIFIED", from: "CANDIDATE", to: "VERIFICATION", repairCount: 0 }).ok, true);
    assert.equal(validateStageTransition({ target: "PR_VERIFIED", from: "PR_AND_CI", to: "DISCOVERY", repairCount: 0 }).ok, false);
  });

  test("supersedes workflow-tool BLOCKED evidence once a newer OBSERVED entry resolves the same sourceKind, while keeping verifier/owner blocks enforced", () => {
    const criteria = [{ id: "AC-1", description: "Feature works" }];
    const agentBlocked: FactoryEvidenceRecordView = {
      id: "00000000-0000-4000-8000-000000000101",
      orderId: "00000000-0000-4000-8000-000000000001",
      criterionKey: null,
      classification: "BLOCKED",
      sourceKind: "github.oauth_scope",
      environment: "sandbox-workstation",
      revision: "rev-1",
      observedAt: "2026-12-18T06:00:00.000Z",
      freshnessSeconds: 86_400,
      redactedRef: "workspace://github.oauth_scope",
      summary: "OAuth missing workflow scope",
      conflictWithId: null,
      recordedBy: "system:factory-workflow-tools:order:1:run:1",
      createdAt: "2026-12-18T06:00:00.000Z",
    };

    // Unresolved agent BLOCKED evidence still fails the gate.
    const stillBlocked = evaluateVerificationGate({
      requirementDigest: REQ_DIGEST,
      transferDigest: TR_DIGEST,
      candidateTree: TREE,
      criteria,
      receipts: [receipt()],
      verifySignature: () => true,
      evidence: [agentBlocked],
    });
    assert.equal(stillBlocked.ok, false);

    // Newer OBSERVED evidence for the same sourceKind from workflow-tools supersedes the agent's own BLOCKED note.
    const agentResolved: FactoryEvidenceRecordView = {
      ...agentBlocked,
      id: "00000000-0000-4000-8000-000000000102",
      classification: "OBSERVED",
      observedAt: "2026-12-18T07:00:00.000Z",
      createdAt: "2026-12-18T07:00:00.000Z",
      summary: "Split workflows out; clean branch verified",
    };
    const unblocked = evaluateVerificationGate({
      requirementDigest: REQ_DIGEST,
      transferDigest: TR_DIGEST,
      candidateTree: TREE,
      criteria,
      receipts: [receipt()],
      verifySignature: () => true,
      evidence: [agentBlocked, agentResolved],
    });
    assert.equal(unblocked.ok, true, JSON.stringify(unblocked.problems));

    // A control-plane/verifier BLOCKED entry CANNOT be bypassed by an agent's OBSERVED workflow-tool entry!
    const verifierBlocked: FactoryEvidenceRecordView = {
      ...agentBlocked,
      id: "00000000-0000-4000-8000-000000000103",
      recordedBy: "system:factory-verifier",
    };
    const cannotBypass = evaluateVerificationGate({
      requirementDigest: REQ_DIGEST,
      transferDigest: TR_DIGEST,
      candidateTree: TREE,
      criteria,
      receipts: [receipt()],
      verifySignature: () => true,
      evidence: [verifierBlocked, agentResolved],
    });
    assert.equal(cannotBypass.ok, false);
  });

  test("what the control plane itself saw goes by names nobody else may give what they record", () => {
    const [verifier, engineer, owner] = ["system:factory-verifier", "system:factory-workflow-tools", "owner:1"];
    for (const by of [engineer, owner]) for (const kind of [VERIFICATION_EVIDENCE, "Control_Plane.anything"]) assert.equal(mayRecordAs(kind, by), false, `${by} ${kind}`);
    assert.deepEqual([mayRecordAs(VERIFICATION_EVIDENCE, verifier), mayRecordAs("repo.architecture", engineer), mayRecordAs("control_plane", owner)], [true, true, true]);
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
