// SOFTWARE FACTORY WORKFLOW, VERIFICATION GATE & EVIDENCE FRESHNESS RULES (Factory context, pure domain; ADR 0065 §§10, 13, 14):
// Zero Node/framework imports (enforced by boundaries.spec.ts).
import {
  FACTORY_STAGES,
  type AcceptanceCriterionSpec,
  type DeliveryTarget,
  type FactoryEvidenceRecordView,
  type FactoryStage,
  type FactoryVerificationReceiptView,
} from "@orbit-web/contracts";
import { targetSpecification } from "./targets.js";

export const DEFAULT_MAX_REPAIRS = 2;

const STAGE_INDEX = new Map<FactoryStage, number>(FACTORY_STAGES.map((s, i) => [s, i]));

export function isStageExcluded(target: DeliveryTarget, stage: FactoryStage): boolean {
  return targetSpecification(target).excludedStages.some((e) => e.stage === stage);
}

export function applicableStagesFor(target: DeliveryTarget): FactoryStage[] {
  return FACTORY_STAGES.filter((s) => !isStageExcluded(target, s));
}

export type StageTransitionDecision =
  | { ok: true; from: FactoryStage; to: FactoryStage }
  | { ok: false; code: "stage_excluded" | "invalid_stage_transition" | "repair_budget_exhausted"; message: string };

// Allows forward progression across applicable stages of the immutable target, bounded repair loops
// (VERIFICATION -> BOUNDED_REPAIR -> IMPLEMENTATION -> VERIFICATION) up to maxRepairs, and post-candidate /
// post-PR_AND_CI re-implementation or re-verification (e.g. failed push/CI or owner revision request).
export function validateStageTransition(input: {
  target: DeliveryTarget;
  from: FactoryStage;
  to: FactoryStage;
  repairCount: number;
  maxRepairs?: number;
}): StageTransitionDecision {
  const maxRepairs = input.maxRepairs ?? DEFAULT_MAX_REPAIRS;
  if (isStageExcluded(input.target, input.to)) {
    return { ok: false, code: "stage_excluded", message: `Stage ${input.to} is excluded for delivery target ${input.target}.` };
  }
  if (input.from === input.to) return { ok: true, from: input.from, to: input.to };
  if (input.from === "VERIFICATION" && input.to === "BOUNDED_REPAIR") {
    if (input.repairCount >= maxRepairs) {
      return {
        ok: false,
        code: "repair_budget_exhausted",
        message: `Bounded repair limit (${maxRepairs}) exhausted: cannot enter BOUNDED_REPAIR again.`,
      };
    }
    return { ok: true, from: input.from, to: input.to };
  }
  if (input.from === "BOUNDED_REPAIR" && (input.to === "IMPLEMENTATION" || input.to === "VERIFICATION")) {
    return { ok: true, from: input.from, to: input.to };
  }
  if ((input.from === "CANDIDATE" || input.from === "PR_AND_CI") && (input.to === "IMPLEMENTATION" || input.to === "VERIFICATION")) {
    return { ok: true, from: input.from, to: input.to };
  }
  const fromIdx = STAGE_INDEX.get(input.from) ?? -1;
  const toIdx = STAGE_INDEX.get(input.to) ?? -1;
  if (toIdx <= fromIdx) {
    return { ok: false, code: "invalid_stage_transition", message: `Cannot transition backwards from ${input.from} to ${input.to} outside bounded repair.` };
  }
  return { ok: true, from: input.from, to: input.to };
}

export interface VerificationGateInput {
  readonly requirementDigest: string;
  readonly transferDigest: string;
  readonly candidateTree: string | null;
  readonly criteria: readonly AcceptanceCriterionSpec[];
  readonly receipts: readonly FactoryVerificationReceiptView[];
  readonly verifySignature: (receipt: FactoryVerificationReceiptView) => boolean;
  readonly evidence?: readonly FactoryEvidenceRecordView[];
  readonly nowMs?: number;
  readonly requireFreshEvidence?: boolean;
}

export interface VerificationGateResult {
  readonly ok: boolean;
  readonly problems: string[];
  readonly verifiedCriteria: string[];
  readonly missingCriteria: string[];
  readonly staleEvidenceIds: string[];
  readonly unresolvedConflicts: string[];
}

const isWorkflowToolRecorder = (recordedBy: string): boolean => recordedBy.startsWith("system:factory-workflow-tools");

// Where something was seen is whatever name its recorder gives that. What the control plane itself saw goes by names of its
// own, which nobody else may give theirs: a note that calls itself the verification is still a note.
const CONTROL_PLANE = "control_plane.";
const VERIFIER = "system:factory-verifier";
export const VERIFICATION_EVIDENCE = `${CONTROL_PLANE}sandbox_verification`;

export const mayRecordAs = (sourceKind: string, recordedBy: string): boolean => recordedBy === VERIFIER || !sourceKind.toLowerCase().startsWith(CONTROL_PLANE);

// What the independent verifier itself ran, and what came of it.
export const isVerification = (e: Pick<FactoryEvidenceRecordView, "sourceKind" | "recordedBy">): boolean => e.recordedBy === VERIFIER && e.sourceKind === VERIFICATION_EVIDENCE;

const evidenceTimestampMs = (ev: FactoryEvidenceRecordView): number => {
  const obs = Date.parse(ev.observedAt);
  const created = Date.parse(ev.createdAt);
  if (!Number.isNaN(created) && !Number.isNaN(obs)) return Math.max(obs, created);
  return !Number.isNaN(created) ? created : !Number.isNaN(obs) ? obs : 0;
};

function isSupersededBlockedEvidence(ev: FactoryEvidenceRecordView, all: readonly FactoryEvidenceRecordView[]): boolean {
  const evTime = evidenceTimestampMs(ev);
  const fromWorkflowTool = isWorkflowToolRecorder(ev.recordedBy);
  return all.some((other) => {
    if (other.id === ev.id || other.classification === "BLOCKED") return false;
    if (other.sourceKind !== ev.sourceKind || other.criterionKey !== ev.criterionKey) return false;
    if (evidenceTimestampMs(other) <= evTime) return false;
    if (other.classification === "VERIFIED" || !isWorkflowToolRecorder(other.recordedBy)) return true;
    return fromWorkflowTool;
  });
}

// Pure evaluation of whether a Factory order has earned independent verification on its exact candidate tree:
// - Rejects missing candidate tree.
// - Rejects any receipt with invalid signature (e.g. fabricated employee-authored PASS).
// - Rejects stale/mismatched requirementDigest, transferDigest, or candidateTree.
// - Rejects missing/disabled/skipped tests or expected/executed test identity mismatch.
// - Requires every acceptance criterion to be covered by a valid PASS receipt.
// - Optionally validates evidence freshness and unresolved drift/conflicts (F7b).
export function evaluateVerificationGate(input: VerificationGateInput): VerificationGateResult {
  const problems: string[] = [];
  const verifiedCriteria = new Set<string>();
  const staleEvidenceIds: string[] = [];
  const unresolvedConflicts: string[] = [];

  if (input.candidateTree === null || input.candidateTree.trim().length === 0) {
    problems.push("No verified candidate tree is pinned for this order.");
  }

  for (const r of input.receipts) {
    if (r.verdict !== "PASS") continue;
    if (!input.verifySignature(r)) {
      problems.push(`Receipt ${r.id} for ${r.criterionKey} failed verifier signature verification and cannot be trusted.`);
      continue;
    }
    if (r.requirementDigest !== input.requirementDigest || r.transferDigest !== input.transferDigest) {
      problems.push(`Receipt ${r.id} for ${r.criterionKey} is bound to a stale requirement or transfer digest.`);
      continue;
    }
    if (input.candidateTree !== null && r.candidateTree !== input.candidateTree) {
      problems.push(`Receipt ${r.id} for ${r.criterionKey} was issued for a different candidate tree (${r.candidateTree.slice(0, 12)}).`);
      continue;
    }
    if (r.failedCount > 0 || r.skippedCount > 0) {
      problems.push(`Receipt ${r.id} for ${r.criterionKey} has failures (${r.failedCount}) or skipped tests (${r.skippedCount}).`);
      continue;
    }
    if (r.expectedTests.length === 0 || r.passedCount < r.expectedTests.length) {
      problems.push(`Receipt ${r.id} for ${r.criterionKey} did not pass all expected tests (${r.passedCount}/${r.expectedTests.length}).`);
      continue;
    }
    const executedSet = new Set(r.executedTests);
    const missingTests = r.expectedTests.filter((t) => !executedSet.has(t));
    if (missingTests.length > 0) {
      problems.push(`Receipt ${r.id} for ${r.criterionKey} is missing expected tests: ${missingTests.join(", ")}.`);
      continue;
    }
    verifiedCriteria.add(r.criterionKey);
  }

  const missingCriteria = input.criteria.map((c) => c.id).filter((id) => !verifiedCriteria.has(id));
  if (missingCriteria.length > 0) {
    problems.push(`Missing independent PASS verification receipts for acceptance criteria: ${missingCriteria.join(", ")}.`);
  }

  if (input.evidence !== undefined && input.evidence.length > 0) {
    const now = input.nowMs ?? Date.now();
    for (const ev of input.evidence) {
      if (ev.classification === "BLOCKED" && !isSupersededBlockedEvidence(ev, input.evidence)) {
        problems.push(`Evidence ${ev.id} (${ev.sourceKind}) is BLOCKED: ${ev.summary}`);
      }
      if (ev.conflictWithId !== null) {
        unresolvedConflicts.push(ev.id);
        problems.push(`Evidence ${ev.id} (${ev.sourceKind}) records unresolved drift/conflict against ${ev.conflictWithId}.`);
      }
      if (input.requireFreshEvidence === true) {
        const observedMs = Date.parse(ev.observedAt);
        if (Number.isNaN(observedMs) || now - observedMs > ev.freshnessSeconds * 1000) {
          staleEvidenceIds.push(ev.id);
          problems.push(`Evidence ${ev.id} (${ev.sourceKind}) is stale (freshness window ${ev.freshnessSeconds}s exceeded).`);
        }
      }
    }
  } else if (input.requireFreshEvidence === true) {
    problems.push("Required fresh discovery evidence witnesses are missing.");
  }

  return {
    ok: problems.length === 0 && missingCriteria.length === 0,
    problems,
    verifiedCriteria: [...verifiedCriteria].sort(),
    missingCriteria,
    staleEvidenceIds,
    unresolvedConflicts,
  };
}
