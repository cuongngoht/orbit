// THE INDEPENDENT VERIFIER'S SIGNATURE: a receipt it signed is known as its own after a restart, and one that was changed is not.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { FactoryVerificationReceiptView } from "@orbit-web/contracts";
import type { AppConfig } from "../../../config/config.js";
import type { OfficeGovernance } from "../../shared/application/commands.js";
import type { Outbox } from "../../shared/infrastructure/outbox.js";
import type { FactoryRepository } from "../infrastructure/factory.repository.js";
import { FactoryVerifierService } from "./factory-verifier.service.js";

const RECEIPT: FactoryVerificationReceiptView = {
  id: "vr-1",
  orderId: "ord-1",
  criterionKey: "AC-1",
  requirementDigest: "a".repeat(64),
  transferDigest: "b".repeat(64),
  sourceCommit: "1".repeat(40),
  candidateTree: "3".repeat(40),
  suiteKey: "control-plane-sandbox-verifier",
  suiteVersion: "1.0.0",
  fixtureRevision: "111111111111",
  environment: "sandbox-clean-archive",
  runtime: "claude",
  runnerKey: "sandbox-verifier-v22",
  expectedTests: ["build", "unit"],
  executedTests: ["build", "unit"],
  passedCount: 15,
  failedCount: 0,
  skippedCount: 0,
  verdict: "PASS",
  invalidationReason: null,
  artifactHash: "4".repeat(64),
  verifierSignature: "5".repeat(64),
  verifiedAt: "2026-12-18T08:01:00.000Z",
};

describe("the independent verifier", () => {
  test("persists HMAC receipt signing key under data.control so signed receipts survive restarts and upgrades", () => {
    const dir = mkdtempSync(join(tmpdir(), "orbit-verifier-key-"));
    try {
      const config = {
        sourceEnv: {},
        accessToken: null,
        data: { control: dir },
      } as unknown as AppConfig;
      const v1 = new FactoryVerifierService(config, {} as FactoryRepository, {} as OfficeGovernance, {} as Outbox, null, null);
      const baseReceipt = RECEIPT;
      const sig = v1.signReceiptPayload({
        id: baseReceipt.id,
        orderId: baseReceipt.orderId,
        criterionKey: baseReceipt.criterionKey,
        requirementDigest: baseReceipt.requirementDigest,
        transferDigest: baseReceipt.transferDigest,
        sourceCommit: baseReceipt.sourceCommit,
        candidateTree: baseReceipt.candidateTree,
        suiteKey: baseReceipt.suiteKey,
        suiteVersion: baseReceipt.suiteVersion,
        fixtureRevision: baseReceipt.fixtureRevision,
        environment: baseReceipt.environment,
        runtime: baseReceipt.runtime,
        runnerKey: baseReceipt.runnerKey,
        expectedTests: baseReceipt.expectedTests,
        executedTests: baseReceipt.executedTests,
        passedCount: baseReceipt.passedCount,
        failedCount: baseReceipt.failedCount,
        skippedCount: baseReceipt.skippedCount,
        verdict: baseReceipt.verdict,
        artifactHash: baseReceipt.artifactHash,
        verifiedAt: baseReceipt.verifiedAt,
      });
      const signed = { ...baseReceipt, verifierSignature: sig };
      assert.equal(v1.verifyReceiptSignature(signed), true);
      assert.equal(statSync(join(dir, "factory-verifier.key")).mode & 0o777, 0o600);

      // Simulate container restart/upgrade: brand-new FactoryVerifierService instance reads the persisted key.
      const v2 = new FactoryVerifierService(config, {} as FactoryRepository, {} as OfficeGovernance, {} as Outbox, null, null);
      assert.equal(v2.verifyReceiptSignature(signed), true, "receipt signed before restart must verify after restart");
      assert.equal(v2.verifyReceiptSignature({ ...signed, candidateTree: "0".repeat(40) }), false, "tampered receipt must still fail");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
