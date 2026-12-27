// FACTORY VERIFICATION GATE PORT (Work context, application; ADR 0065 §§14, 17; ADR 0067 F8):
// What Work asks of the Software Factory about the one assignment a hand-in or an acceptance is of, without importing
// Factory internals. There are two gates, each asked where it can be answered:
//
//   what was verified HERE        before anybody outside saw the change: of a hand-in, and again of its acceptance
//   what became of it OUT THERE   its pull request, and the checks that ran on it: known only once it is out. So what is
//                                 still under way there holds no hand-in back, and every acceptance
//
// Whoever is outside is asked with no transaction open: `lookedAt` comes first, and what it read is judged inside.
import type { FactoryDeliveryReviewView } from "@orbit-web/contracts";
import type { Actor } from "../../shared/application/commands.js";

export const FACTORY_VERIFICATION_GATE = Symbol("FACTORY_VERIFICATION_GATE");

export interface FactoryGateEvaluation {
  readonly isFactoryOrder: boolean;
  readonly orderId: string | null;
  readonly ok: boolean;
  readonly problems: string[];
}

// Why something may not be: to be said as it stands.
export interface FactoryRefusal {
  readonly kind: "conflict" | "unavailable";
  readonly code: string;
  readonly message: string;
  readonly details: Record<string, unknown>;
}

export interface FactoryHandoffEnrichment {
  readonly summary: string;
  readonly decisionReason: string;
  // Why it is not taken as a delivery (null: it is), and what a report that is taken all the same is said to lack.
  readonly refusal: FactoryRefusal | null;
  readonly lacks: string | null;
}

// A look at what is out there: what was read is at least as new as `at`.
export interface FactoryLook {
  readonly at: string;
  // Why it could not be read (null: it was).
  readonly problem: string | null;
}

// A delivery as it was judged: what is accepted is this, whatever is read of it later.
export interface FactoryAcceptance {
  readonly orderId: string;
  readonly delivery: FactoryDeliveryReviewView;
  // Of the project whose checks it was held to (null: of none).
  readonly bindingRevision: number | null;
  // Why it may not be accepted (null: it may).
  readonly refusal: FactoryRefusal | null;
}

export interface FactoryVerificationGate {
  evaluateForAssignment(orbitId: string, assignmentId: string): Promise<FactoryGateEvaluation>;
  // Reads its pull request and what ran on it at their provider, now (null: there is none to read).
  lookedAt(orbitId: string, assignmentId: string, before: "hand_in" | "acceptance"): Promise<FactoryLook | null>;
  prepareHandoff(orbitId: string, assignmentId: string, input: { summary: string; missingNames: readonly string[] }): Promise<FactoryHandoffEnrichment | null>;
  // Whether its owner may accept it, by what was read since `look` (null: it is no work of the Factory's).
  judged(orbitId: string, assignmentId: string, look: FactoryLook | null): Promise<FactoryAcceptance | null>;
  // Its owner accepted it: what they accepted is kept as it was judged, and recorded.
  wasAccepted(actor: Actor, judged: FactoryAcceptance, at: string): Promise<void>;
}
