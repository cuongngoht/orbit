// PURE DELIVERY TARGET CHECK SETS & STAGE EXCLUSIONS (Factory domain, ADR 0065 §7):
// Each delivery target freezes its mandatory check set and explicitly records inapplicable stages with a reason.
// Never silently downgrade a blocked target to a lower target. (Which workflows out there have to pass is the project's to
// say, on its binding: checks.ts.)
import type { DeliveryTarget, FactoryStage } from "@orbit-web/contracts";
import type { ExternalOperationKind } from "./external-effects.js";

// What has to be done outside Orbit Web before a delivery is what its target says. Work is given no target that asks for
// something nothing here carries out: it could never be reached.
const ASKS_FOR: Record<DeliveryTarget, readonly ExternalOperationKind[]> = {
  LOCAL_VERIFIED: [],
  PR_VERIFIED: ["pull_request"],
  STAGING_VERIFIED: ["pull_request", "staging_deploy"],
  PRODUCTION_VERIFIED: ["pull_request", "staging_deploy", "production_deploy"],
};
export const asksFor = (target: DeliveryTarget): readonly ExternalOperationKind[] => ASKS_FOR[target];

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

export function targetSpecification(target: DeliveryTarget): TargetSpecification {
  if (target === "LOCAL_VERIFIED") {
    return {
      target,
      mandatoryChecks: LOCAL_CHECKS,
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
      mandatoryChecks: PR_CHECKS,
      excludedStages: [
        { stage: "RELEASE", reason: "Delivery target is PR_VERIFIED (no merge or deployment authorized)." },
        { stage: "POST_RELEASE_VERIFICATION", reason: "Delivery target is PR_VERIFIED (no deployment authorized)." },
      ],
    };
  }
  if (target === "STAGING_VERIFIED") {
    return {
      target,
      mandatoryChecks: STAGING_CHECKS,
      excludedStages: [],
    };
  }
  return {
    target,
    mandatoryChecks: PRODUCTION_CHECKS,
    excludedStages: [],
  };
}
