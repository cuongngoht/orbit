// PURE ATTEMPT-BOUNDARY RUNTIME SELECTION (Factory context, domain; ADR 0065 §9):
// Zero Node/framework imports (enforced by boundaries.spec.ts).
// Supports FIXED (default) and owner-authorized AUTO_AUTHORIZED selection across Claude Code, Codex and Antigravity.
// Unknown subscription quota & cost stay strictly UNKNOWN (never treated as 0); mandatory spend limits block UNKNOWN
// unless a measurable pre-authorized fallback exists.
import type { RuntimeKind } from "@orbit-web/contracts";

export type RuntimeSelectionMode = "FIXED" | "AUTO_AUTHORIZED";
export type CostVisibility = "MEASURED" | "UNKNOWN";

export interface RuntimeCandidate {
  readonly connectionId: string;
  readonly label: string;
  readonly runtime: RuntimeKind;
  readonly ready: boolean;
  readonly readinessReason: string | null;
  readonly models: readonly { id: string; efforts: readonly string[] }[];
  readonly isolationSupported: boolean;
  readonly costVisibility: CostVisibility;
  readonly estimatedSpendUsd: number | null;
}

export interface RuntimeSelectionInput {
  readonly mode: RuntimeSelectionMode;
  readonly preferredRuntime: RuntimeKind | null;
  readonly preferenceOrder: readonly RuntimeKind[];
  readonly allowedProviders: readonly RuntimeKind[];
  readonly requiredModel?: string | null;
  readonly requiredEffort?: string | null;
  readonly requireIsolation: boolean;
  readonly mandatoryMaxSpendUsd: number | null;
  readonly candidates: readonly RuntimeCandidate[];
}

export interface ExcludedCandidate {
  readonly connectionId: string;
  readonly runtime: RuntimeKind;
  readonly reason: string;
}

export type RuntimeSelectionResult =
  | {
      readonly ok: true;
      readonly selected: {
        readonly connectionId: string;
        readonly runtime: RuntimeKind;
        readonly model: string;
        readonly effort: string | null;
        readonly costVisibility: CostVisibility;
      };
      readonly reasons: string[];
      readonly excluded: ExcludedCandidate[];
    }
  | {
      readonly ok: false;
      readonly code: "no_eligible_runtime" | "mandatory_spend_unmeasurable";
      readonly message: string;
      readonly excluded: ExcludedCandidate[];
    };

export function selectAttemptRuntime(input: RuntimeSelectionInput): RuntimeSelectionResult {
  const excluded: ExcludedCandidate[] = [];
  const eligible: { c: RuntimeCandidate; model: string; effort: string | null }[] = [];
  const allowedSet = new Set<RuntimeKind>(input.allowedProviders);
  let blockedByUnknownSpend = false;

  for (const c of input.candidates) {
    if (input.mode === "FIXED" && input.preferredRuntime !== null && c.runtime !== input.preferredRuntime) {
      excluded.push({ connectionId: c.connectionId, runtime: c.runtime, reason: `fixed_runtime_is_${input.preferredRuntime}` });
      continue;
    }
    if (!allowedSet.has(c.runtime)) {
      excluded.push({ connectionId: c.connectionId, runtime: c.runtime, reason: `provider_${c.runtime}_disallowed_by_data_export_policy` });
      continue;
    }
    if (!c.ready) {
      excluded.push({ connectionId: c.connectionId, runtime: c.runtime, reason: `not_ready:${c.readinessReason ?? "unavailable"}` });
      continue;
    }
    if (input.requireIsolation && !c.isolationSupported) {
      excluded.push({ connectionId: c.connectionId, runtime: c.runtime, reason: "mandatory_isolation_not_supported" });
      continue;
    }
    if (input.mandatoryMaxSpendUsd !== null) {
      if (c.costVisibility === "UNKNOWN") {
        blockedByUnknownSpend = true;
        excluded.push({ connectionId: c.connectionId, runtime: c.runtime, reason: "cost_unknown_under_mandatory_spend_limit" });
        continue;
      }
      if (c.estimatedSpendUsd !== null && c.estimatedSpendUsd > input.mandatoryMaxSpendUsd) {
        excluded.push({ connectionId: c.connectionId, runtime: c.runtime, reason: `estimated_spend_exceeds_${input.mandatoryMaxSpendUsd}` });
        continue;
      }
    }
    const chosenModel = input.requiredModel
      ? c.models.find((m) => m.id === input.requiredModel) ?? null
      : (c.models[0] ?? null);
    if (chosenModel === null) {
      excluded.push({ connectionId: c.connectionId, runtime: c.runtime, reason: `model_unavailable:${input.requiredModel ?? "none"}` });
      continue;
    }
    let effort: string | null = null;
    if (chosenModel.efforts.length > 0) {
      if (input.requiredEffort && chosenModel.efforts.includes(input.requiredEffort)) effort = input.requiredEffort;
      else if (input.requiredEffort) {
        excluded.push({ connectionId: c.connectionId, runtime: c.runtime, reason: `effort_unavailable:${input.requiredEffort}` });
        continue;
      } else {
        effort = chosenModel.efforts[0] ?? null;
      }
    }
    eligible.push({ c, model: chosenModel.id, effort });
  }

  if (eligible.length === 0) {
    if (blockedByUnknownSpend) {
      return {
        ok: false,
        code: "mandatory_spend_unmeasurable",
        message: "Mandatory spend limit cannot be enforced because available provider subscription cost is UNKNOWN and no measurable fallback is authorized.",
        excluded,
      };
    }
    return {
      ok: false,
      code: "no_eligible_runtime",
      message: "No eligible AI runtime connection satisfies readiness, isolation, provider export policy, and model requirements.",
      excluded,
    };
  }

  // Respect owner preference order BEFORE availability order!
  const rank = (rt: RuntimeKind): number => {
    const idx = input.preferenceOrder.indexOf(rt);
    return idx === -1 ? 999 : idx;
  };
  eligible.sort((a, b) => rank(a.c.runtime) - rank(b.c.runtime));
  const best = eligible[0]!;

  const reasons: string[] = [
    `mode=${input.mode}`,
    `selected=${best.c.runtime}/${best.model}`,
    `cost_visibility=${best.c.costVisibility}`,
  ];
  if (input.preferenceOrder.length > 0) reasons.push(`preference_order=${input.preferenceOrder.join(">")}`);

  return {
    ok: true,
    selected: {
      connectionId: best.c.connectionId,
      runtime: best.c.runtime,
      model: best.model,
      effort: best.effort,
      costVisibility: best.c.costVisibility,
    },
    reasons,
    excluded,
  };
}
