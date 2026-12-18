// PURE CAPABILITY GAP CLASSIFICATION & TRUST/COLLISION RULES (Factory context, domain; ADR 0065 §12):
// Zero Node/framework imports (enforced by boundaries.spec.ts).
// Implements the exact 6-category resolution matrix and bounded generation/repair ceilings (depth <= 1, repairs <= 2).

export const CAPABILITY_GAP_CATEGORIES = [
  "REUSABLE_CAPABILITY",
  "WORKFLOW_GAP",
  "ADAPTER_GAP_WITH_TRUSTED_PRIMITIVE",
  "ENVIRONMENT_GAP",
  "PERMISSION_OR_CREDENTIAL_GAP",
  "UNSUPPORTED_PRIVILEGED_DRIVER",
] as const;
export type CapabilityGapCategory = (typeof CAPABILITY_GAP_CATEGORIES)[number];

export const MAX_CAPABILITY_GENERATION_DEPTH = 1;
export const MAX_CAPABILITY_DRAFT_REPAIRS = 2;

export const RESERVED_TOOL_NAMES: ReadonlySet<string> = new Set([
  "list_files",
  "read_file",
  "write_file",
  "edit_file",
  "shell",
  "submit_handoff",
  "ask_question",
  "delegate",
  "review_unit",
  "answer_question",
  "escalate_question",
  "propose_policy",
  "experience_validate",
  "orbit_engine_catalog",
  "orbit_engine_exec",
  "db_discover_schema",
  "db_query_read",
  "db_explain_safe",
  "factory_capability_list",
  "factory_capability_describe",
  "factory_capability_invoke",
]);

export interface CapabilityGapInput {
  readonly transport: string;
  readonly semanticContract: string;
  readonly hasActiveCompatibleCapability: boolean;
  readonly activeCapabilityId?: string | null;
  readonly hasLivePermission: boolean;
  readonly hasValidCredentials: boolean;
  readonly hasTrustedPrimitive: boolean;
  readonly requiresPrivilegedDriver: boolean;
  readonly missingEnvironmentDependency: boolean;
  readonly isInstructionWorkflowOnly: boolean;
}

export interface CapabilityGapDecision {
  readonly category: CapabilityGapCategory;
  readonly permittedAction:
    | "reuse"
    | "draft_workflow_playbook"
    | "draft_restricted_adapter"
    | "resolve_environment_within_authority"
    | "block_and_request_human_action"
    | "isolate_and_request_trust_review";
  readonly canAutoDraft: boolean;
  readonly reason: string;
  readonly activeCapabilityId: string | null;
}

// Strict precedence:
// 1. Permission/credential denial ALWAYS blocks first — NEVER generate around a denial!
// 2. Unsupported privileged driver ALWAYS isolates — NEVER install arbitrary credential-holding drivers!
// 3. Existing trusted active compatible capability is reused.
// 4. Environment/config gap stays inside existing authority.
// 5. Instruction-only workflow gap routes to workflow-only playbook path.
// 6. Known capability gap with a trusted primitive (e.g. postgres-wire + PgBroker) permits restricted adapter drafting!
export function classifyCapabilityGap(input: CapabilityGapInput): CapabilityGapDecision {
  if (!input.hasLivePermission || !input.hasValidCredentials) {
    return {
      category: "PERMISSION_OR_CREDENTIAL_GAP",
      permittedAction: "block_and_request_human_action",
      canAutoDraft: false,
      reason: !input.hasLivePermission
        ? "Missing live permission grant for target resource; never generate a capability around an access denial."
        : "Missing valid attested credentials for target resource; human action required.",
      activeCapabilityId: null,
    };
  }
  if (input.requiresPrivilegedDriver && !input.hasTrustedPrimitive) {
    return {
      category: "UNSUPPORTED_PRIVILEGED_DRIVER",
      permittedAction: "isolate_and_request_trust_review",
      canAutoDraft: false,
      reason: `Transport "${input.transport}" requires a privileged credential-holding driver with no trusted primitive installed; request explicit trust review.`,
      activeCapabilityId: null,
    };
  }
  if (input.hasActiveCompatibleCapability && input.activeCapabilityId) {
    return {
      category: "REUSABLE_CAPABILITY",
      permittedAction: "reuse",
      canAutoDraft: false,
      reason: `Active verified capability ${input.activeCapabilityId} already satisfies "${input.transport}" (${input.semanticContract}).`,
      activeCapabilityId: input.activeCapabilityId,
    };
  }
  if (input.missingEnvironmentDependency) {
    return {
      category: "ENVIRONMENT_GAP",
      permittedAction: "resolve_environment_within_authority",
      canAutoDraft: false,
      reason: `Missing environment binding, dependency or attestation for "${input.transport}"; resolve within existing authority.`,
      activeCapabilityId: null,
    };
  }
  if (input.isInstructionWorkflowOnly) {
    return {
      category: "WORKFLOW_GAP",
      permittedAction: "draft_workflow_playbook",
      canAutoDraft: true,
      reason: `Instruction-only workflow gap for "${input.semanticContract}"; use instruction-only playbook validation.`,
      activeCapabilityId: null,
    };
  }
  if (input.hasTrustedPrimitive) {
    return {
      category: "ADAPTER_GAP_WITH_TRUSTED_PRIMITIVE",
      permittedAction: "draft_restricted_adapter",
      canAutoDraft: true,
      reason: `Known capability gap for "${input.transport}" (${input.semanticContract}) backed by a trusted broker primitive; scaffold restricted adapter mapping and run independent conformance.`,
      activeCapabilityId: null,
    };
  }
  return {
    category: "UNSUPPORTED_PRIVILEGED_DRIVER",
    permittedAction: "isolate_and_request_trust_review",
    canAutoDraft: false,
    reason: `No trusted primitive available for "${input.transport}"; cannot generate executable adapter without trust review.`,
    activeCapabilityId: null,
  };
}

export function validateCapabilityCommands(
  commandNames: readonly string[],
  existingActiveCommands: ReadonlySet<string>,
): { ok: true } | { ok: false; collisions: string[] } {
  const collisions: string[] = [];
  const seen = new Set<string>();
  for (const name of commandNames) {
    if (RESERVED_TOOL_NAMES.has(name) || existingActiveCommands.has(name) || seen.has(name)) {
      collisions.push(name);
    }
    seen.add(name);
  }
  return collisions.length === 0 ? { ok: true } : { ok: false, collisions };
}
