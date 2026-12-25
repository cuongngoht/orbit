// SOFTWARE FACTORY DEFAULT ORBIT CONFIGURATION (Factory context, pure domain):
// Zero Node/framework imports (enforced by boundaries.spec.ts).
//
// Scoped strictly to SOFTWARE_FACTORY:
// - Interactive Chat and all ordinary business departments preserve their existing defaults.
// - Shipped Orbit Plugin is auto-approved and exposed in full (all CLIs, skills, agents, schemas, templates) inside
//   the credential-free Software Factory workstation across Claude Code, OpenAI Codex, and Google Antigravity.
// - Verified feature-branch PRs (`factory_verify_candidate` PASS + exact tree match + non-default/non-protected branch)
//   execute automatically without manual owner approval wait, while default/protected branches (`main`), force-push,
//   PR merges, and production boundaries remain strictly protected.
import type { FactoryOrbitDefaultsView } from "@orbit-web/contracts";

export interface FactoryOrbitDefaults {
  readonly scope: "software_factory_only";
  readonly autoApproveShippedPlugin: boolean;
  readonly fullOrbitPluginAccess: boolean;
  readonly autoPushVerifiedFeaturePr: boolean;
  readonly protectedBoundariesPreserved: true;
}

export const DEFAULT_FACTORY_ORBIT_CONFIG: FactoryOrbitDefaults = Object.freeze({
  scope: "software_factory_only",
  autoApproveShippedPlugin: true,
  fullOrbitPluginAccess: true,
  autoPushVerifiedFeaturePr: true,
  protectedBoundariesPreserved: true,
});

export function toFactoryOrbitDefaultsView(cfg?: Partial<FactoryOrbitDefaults> | null): FactoryOrbitDefaultsView {
  return {
    scope: "software_factory_only",
    autoApproveShippedPlugin: cfg?.autoApproveShippedPlugin ?? DEFAULT_FACTORY_ORBIT_CONFIG.autoApproveShippedPlugin,
    fullOrbitPluginAccess: cfg?.fullOrbitPluginAccess ?? DEFAULT_FACTORY_ORBIT_CONFIG.fullOrbitPluginAccess,
    autoPushVerifiedFeaturePr: cfg?.autoPushVerifiedFeaturePr ?? DEFAULT_FACTORY_ORBIT_CONFIG.autoPushVerifiedFeaturePr,
    protectedBoundariesPreserved: true,
  };
}

export interface OrbitHostRuntimeConfig {
  readonly host: "claude" | "codex" | "antigravity";
  readonly protocol: "1" | "2";
}

// Canonical host + protocol mapping expected by Orbit Engine (`skills/orbit-learn/hosts/settings.mjs`).
export function orbitHostConfigForRuntime(runtime: string | null | undefined): OrbitHostRuntimeConfig {
  if (runtime === "agy") return { host: "antigravity", protocol: "2" };
  if (runtime === "codex") return { host: "codex", protocol: "2" };
  return { host: "claude", protocol: "1" };
}
