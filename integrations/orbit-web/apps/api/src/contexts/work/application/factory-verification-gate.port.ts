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

export interface FactoryVerificationGate {
  evaluateForAssignment(orbitId: string, assignmentId: string): Promise<FactoryGateEvaluation>;
  markOrderAccepted(orbitId: string, orderId: string, at: string): Promise<void>;
}
