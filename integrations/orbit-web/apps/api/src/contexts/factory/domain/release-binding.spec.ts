import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, test } from "node:test";
import { evaluatePostReleaseVerification, validateReleaseBinding } from "./release-binding.js";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

describe("factory release binding & post-release verification", () => {
  test("accepts fully pinned staging/production release and rejects mutable refs, unpinned workflows, missing recovery evidence", () => {
    const ok = validateReleaseBinding({
      workflowKey: ".github/workflows/deploy-staging.yml",
      workflowRevision: "9f8e7d6c5b4a",
      verifiesPinnedInput: true,
      revision: "a1b2c3d4e5f6",
      artifactDigest: sha("img-v1"),
      dependencyPins: { lockfile: sha("pkg-lock") },
      rollbackPlan: { targetRevision: "000111222333", targetArtifactDigest: sha("img-v0"), dbCompatible: true, notes: "Rollback to previous verified image." },
      environment: "staging",
    });
    assert.equal(ok.ok, true);

    const mutable = validateReleaseBinding({
      workflowKey: "deploy.yml",
      workflowRevision: "main",
      verifiesPinnedInput: false,
      revision: "latest",
      artifactDigest: "not-a-sha",
      dependencyPins: {},
      rollbackPlan: null,
      environment: "production",
      migrationDigest: sha("mig-1"),
      recoveryReadinessVerified: false,
    });
    assert.equal(mutable.ok, false);
    assert.ok(mutable.errors.some((e) => e.includes("mutable")));
    assert.ok(mutable.errors.some((e) => e.includes("verify pinned input")));
    assert.ok(mutable.errors.some((e) => e.includes("recovery readiness")));
  });

  test("marks release verified only when serving revision, artifact, health, smoke and migration all match; flags DB check on rollback", () => {
    const rev = "a1b2c3d4e5f6";
    const art = sha("img-v2");
    const prevRev = "000111222333";
    const prevArt = sha("img-v1");

    const pass = evaluatePostReleaseVerification({
      expectedRevision: rev,
      expectedArtifactDigest: art,
      servingRevision: rev,
      servingArtifactDigest: art,
      healthOk: true,
      smokeOk: true,
      migrationExpected: false,
      migrationState: "not_applicable",
      knownGoodRevision: prevRev,
      knownGoodArtifactDigest: prevArt,
    });
    assert.equal(pass.state, "verified");
    assert.equal(pass.rollbackRecommended, false);

    const wrongRev = evaluatePostReleaseVerification({
      expectedRevision: rev,
      expectedArtifactDigest: art,
      servingRevision: "deadbeef1234",
      servingArtifactDigest: art,
      healthOk: true,
      smokeOk: false,
      migrationExpected: true,
      migrationState: "applied",
      knownGoodRevision: prevRev,
      knownGoodArtifactDigest: prevArt,
    });
    assert.equal(wrongRev.state, "failed");
    assert.equal(wrongRev.rollbackRecommended, true);
    assert.deepEqual(wrongRev.rollbackTarget, { revision: prevRev, artifactDigest: prevArt });
    assert.equal(wrongRev.requiresDbCompatibilityCheck, true);
  });
});
