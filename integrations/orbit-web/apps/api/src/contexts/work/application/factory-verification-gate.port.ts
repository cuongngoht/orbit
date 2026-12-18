// FACTORY VERIFICATION GATE PORT (Work context, application; ADR 0065 §§14, 17):
// Lets Work enforce the independent verification gate on both handoff submission and owner acceptance for any
// assignment linked to a Software Factory order without importing Factory internals.
export const FACTORY_VERIFICATION_GATE = Symbol("FACTORY_VERIFICATION_GATE");

export interface FactoryGateEvaluation {
  readonly isFactoryOrder: boolean;
  readonly orderId: string | null;
  readonly ok: boolean;
  readonly problems: string[];
}

export interface FactoryHandoffEnrichment {
  readonly summary: string;
  readonly decisionReason: string;
  readonly prProblem: string | null;
}

export interface FactoryVerificationGate {
  evaluateForAssignment(orbitId: string, assignmentId: string): Promise<FactoryGateEvaluation>;
  prepareHandoff?(
    orbitId: string,
    assignmentId: string,
    input: { summary: string; missingNames: readonly string[]; diagnosticOnly: boolean },
  ): Promise<FactoryHandoffEnrichment | null>;
  markOrderAccepted(orbitId: string, orderId: string, at: string): Promise<void>;
}
