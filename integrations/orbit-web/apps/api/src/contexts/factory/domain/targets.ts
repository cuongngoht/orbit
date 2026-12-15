// PURE DELIVERY TARGET CHECK SETS & STAGE EXCLUSIONS (Factory domain, ADR 0065 §7):
// Each delivery target freezes its mandatory check set and explicitly records inapplicable stages with a reason.
// Never silently downgrade a blocked target to a lower target.
import type { DeliveryTarget, FactoryStage } from "@orbit-web/contracts";

export interface TargetSpecification {
  readonly target: DeliveryTarget;
  readonly mandatoryChecks: readonly string[];
  readonly excludedStages: readonly { stage: FactoryStage; reason: string }[];
}

const LOCAL_CHECKS = [
  "approved_scope",
  "technical_design",
  "isolated_candidate",
  "independent_verification",
  "recoverable_local_artifacts",
] as const;

const PR_CHECKS = [
  ...LOCAL_CHECKS,
  "remote_branch_verified",
  "pull_request_verified",
  "remote_tree_match",
  "required_ci_checks_on_sha",
] as const;

const STAGING_CHECKS = [
  ...PR_CHECKS,
  "integration_evidence",
  "approved_pipeline",
  "pinned_artifact",
  "staging_revision_verified",
  "staging_health_checks",
] as const;

const PRODUCTION_CHECKS = [
  ...STAGING_CHECKS,
  "production_approvals",
  "verified_release_artifact",
  "production_deployment_evidence",
  "production_smoke_tests",
] as const;

export function targetSpecification(target: DeliveryTarget, extraGates: readonly string[] = []): TargetSpecification {
  const withExtra = (base: readonly string[]): string[] => [...new Set([...base, ...extraGates])];
  if (target === "LOCAL_VERIFIED") {
    return {
      target,
      mandatoryChecks: withExtra(LOCAL_CHECKS),
      excludedStages: [
        { stage: "PR_AND_CI", reason: "Delivery target is LOCAL_VERIFIED (no remote write authorized)." },
        { stage: "RELEASE", reason: "Delivery target is LOCAL_VERIFIED (no deployment authorized)." },
        { stage: "POST_RELEASE_VERIFICATION", reason: "Delivery target is LOCAL_VERIFIED (no deployment authorized)." },
      ],
    };
  }
  if (target === "PR_VERIFIED") {
    return {
      target,
      mandatoryChecks: withExtra(PR_CHECKS),
      excludedStages: [
        { stage: "RELEASE", reason: "Delivery target is PR_VERIFIED (no merge or deployment authorized)." },
        { stage: "POST_RELEASE_VERIFICATION", reason: "Delivery target is PR_VERIFIED (no deployment authorized)." },
      ],
    };
  }
  if (target === "STAGING_VERIFIED") {
    return {
      target,
      mandatoryChecks: withExtra(STAGING_CHECKS),
      excludedStages: [],
    };
  }
  return {
    target,
    mandatoryChecks: withExtra(PRODUCTION_CHECKS),
    excludedStages: [],
  };
}
