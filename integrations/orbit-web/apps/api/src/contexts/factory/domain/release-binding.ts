// PURE RELEASE BINDING, PROVENANCE, POST-RELEASE VERIFICATION & ROLLBACK RULES (Factory domain; ADR 0065 §§16.2–16.4):
// Zero Node/framework imports (enforced by boundaries.spec.ts).

const SHA256_RE = /^[0-9a-f]{64}$/;
const MUTABLE_REFS = new Set(["main", "master", "develop", "dev", "staging", "prod", "production", "latest", "HEAD"]);

export interface ReleaseProposalCheckInput {
  readonly workflowKey: string;
  readonly workflowRevision: string;
  readonly verifiesPinnedInput: boolean;
  readonly revision: string;
  readonly artifactDigest: string;
  readonly dependencyPins: Record<string, string>;
  readonly rollbackPlan: { targetRevision?: string; targetArtifactDigest?: string; dbCompatible?: boolean; notes?: string } | null;
  readonly environment: "staging" | "production";
  readonly migrationDigest?: string | null;
  readonly recoveryReadinessVerified?: boolean;
}

export interface ReleaseProposalCheckResult {
  readonly ok: boolean;
  readonly errors: string[];
}

export function validateReleaseBinding(input: ReleaseProposalCheckInput): ReleaseProposalCheckResult {
  const errors: string[] = [];

  if (!input.workflowKey.trim()) {
    errors.push("Trusted workflowKey is required.");
  }
  const wfRev = input.workflowRevision.trim();
  if (!wfRev || MUTABLE_REFS.has(wfRev) || wfRev.length < 7) {
    errors.push(`Workflow definition revision "${wfRev || "(empty)"}" is mutable or unpinned; pin an immutable workflow commit/digest.`);
  }
  if (!input.verifiesPinnedInput) {
    errors.push("Pipeline workflow does not verify pinned input digests before side effects; require a governed pipeline upgrade first.");
  }
  const rev = input.revision.trim();
  if (!rev || MUTABLE_REFS.has(rev) || rev.length < 7) {
    errors.push(`Release revision "${rev || "(empty)"}" is mutable or unpinned; require an immutable commit SHA or digest.`);
  }
  if (!SHA256_RE.test(input.artifactDigest)) {
    errors.push("Verified artifactDigest must be a 64-character lowercase SHA-256 hex digest.");
  }
  if (input.migrationDigest !== undefined && input.migrationDigest !== null && !SHA256_RE.test(input.migrationDigest)) {
    errors.push("migrationDigest must be a 64-character lowercase SHA-256 hex digest.");
  }
  if (input.rollbackPlan === null || !input.rollbackPlan.notes || input.rollbackPlan.notes.trim().length < 5) {
    errors.push("An explicit rollbackPlan with documented recovery notes is required.");
  }
  if (input.environment === "production" && input.migrationDigest && input.recoveryReadinessVerified !== true) {
    errors.push("Production database migration requires verified backup/recovery readiness evidence.");
  }

  return { ok: errors.length === 0, errors };
}

export interface PostReleaseObservation {
  readonly expectedRevision: string;
  readonly expectedArtifactDigest: string;
  readonly servingRevision: string | null;
  readonly servingArtifactDigest: string | null;
  readonly healthOk: boolean;
  readonly smokeOk: boolean;
  readonly migrationExpected: boolean;
  readonly migrationState: "applied" | "pending" | "failed" | "not_applicable";
  readonly knownGoodRevision: string | null;
  readonly knownGoodArtifactDigest: string | null;
}

export interface PostReleaseVerdict {
  readonly state: "verified" | "unverified" | "failed";
  readonly problems: string[];
  readonly rollbackRecommended: boolean;
  readonly rollbackTarget: { revision: string; artifactDigest: string } | null;
  readonly requiresDbCompatibilityCheck: boolean;
}

// Compares actual post-release observations against the approved pinned release.
// Conflicts mark the release unverified/failed and propose rollback without assuming app rollback undoes DB changes.
export function evaluatePostReleaseVerification(obs: PostReleaseObservation): PostReleaseVerdict {
  const problems: string[] = [];

  if (!obs.servingRevision) {
    problems.push("Actual serving revision could not be observed.");
  } else if (obs.servingRevision !== obs.expectedRevision) {
    problems.push(`Serving revision "${obs.servingRevision}" conflicts with approved revision "${obs.expectedRevision}".`);
  }

  if (!obs.servingArtifactDigest) {
    problems.push("Actual serving artifact/image digest could not be observed.");
  } else if (obs.servingArtifactDigest !== obs.expectedArtifactDigest) {
    problems.push(`Serving artifact digest "${obs.servingArtifactDigest.slice(0, 12)}" conflicts with approved digest "${obs.expectedArtifactDigest.slice(0, 12)}".`);
  }

  if (!obs.healthOk) {
    problems.push("Post-release health checks failed.");
  }
  if (!obs.smokeOk) {
    problems.push("Required post-release smoke checks failed.");
  }
  if (obs.migrationExpected && obs.migrationState !== "applied") {
    problems.push(`Required migration state is "${obs.migrationState}", expected "applied".`);
  }
  if (!obs.migrationExpected && obs.migrationState === "failed") {
    problems.push("Database migration reported a failed state.");
  }

  if (problems.length === 0) {
    return {
      state: "verified",
      problems: [],
      rollbackRecommended: false,
      rollbackTarget: null,
      requiresDbCompatibilityCheck: false,
    };
  }

  const hardFailure = !obs.healthOk || !obs.smokeOk || obs.migrationState === "failed" || (obs.servingRevision !== null && obs.servingRevision !== obs.expectedRevision);
  const rollbackTarget =
    obs.knownGoodRevision && obs.knownGoodArtifactDigest
      ? { revision: obs.knownGoodRevision, artifactDigest: obs.knownGoodArtifactDigest }
      : null;

  return {
    state: hardFailure ? "failed" : "unverified",
    problems,
    rollbackRecommended: rollbackTarget !== null,
    rollbackTarget,
    requiresDbCompatibilityCheck: obs.migrationExpected || obs.migrationState === "applied" || obs.migrationState === "failed",
  };
}
