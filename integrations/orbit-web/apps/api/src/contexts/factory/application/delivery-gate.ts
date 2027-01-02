// THE FACTORY'S TWO GATES (Factory context, application; ADR 0065 §§14, 17; ADR 0067 F8): whether what an engineer hands in
// may be taken, and whether its owner may accept it.
//
//   the hand-in      the change was verified here, on its own (factory-verifier.service.ts); and, where it is to come to a
//                    pull request, one was proposed for that very change and nothing of it has failed. What is still under
//                    way out there -- an approval, the opening, a check -- is not the engineer's any more
//   the acceptance   the same verification; and the delivery is what its target says: its pull request is of the verified
//                    commit, every check its project requires passed on it, and the release it asks for was verified. All of
//                    it as it was read for this very acceptance: what cannot be read now accepts nothing
//
// A target is never made less of. A report that says what is missing may always be handed in, and is not accepted as a
// delivery. What was accepted is kept as it was judged, and nothing that is read later changes it.
import { Inject, Injectable } from "@nestjs/common";
import type { FactoryChecksReview, FactoryDeliveryReviewView } from "@orbit-web/contracts";
import { AuditService } from "../../../modules/governance/audit.service.js";
import type { Actor } from "../../shared/application/commands.js";
import type { FactoryAcceptance, FactoryGateEvaluation, FactoryHandoffEnrichment, FactoryLook, FactoryRefusal, FactoryVerificationGate } from "../../work/application/factory-verification-gate.port.js";
import { acceptedAs, enrichFactoryHandoffSummary, formatFactoryDecisionReason, pullRequestLabel } from "../domain/delivery-review.js";
import { checksInWords, failuresInWords } from "../domain/delivery-way.js";
import { sentence } from "../domain/pull-request.js";
import type { VerificationGateResult } from "../domain/workflow.js";
import { FactoryRepository } from "../infrastructure/factory.repository.js";
import { DeliveryChecks } from "./delivery-checks.service.js";
import { FactoryVerifierService } from "./factory-verifier.service.js";

@Injectable()
export class DeliveryGate implements FactoryVerificationGate {
  constructor(
    @Inject(FactoryRepository) private readonly factory: FactoryRepository,
    @Inject(FactoryVerifierService) private readonly verifier: FactoryVerifierService,
    @Inject(DeliveryChecks) private readonly checks: DeliveryChecks,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async evaluateForAssignment(orbitId: string, assignmentId: string): Promise<FactoryGateEvaluation> {
    const order = await this.factory.orderForAssignment(orbitId, assignmentId);
    if (order === null) return { isFactoryOrder: false, orderId: null, ok: true, problems: [] };
    const gate = await this.verifier.checkOrderGate(orbitId, order.id);
    return { isFactoryOrder: true, orderId: order.id, ok: gate.ok, problems: gate.problems };
  }

  async lookedAt(orbitId: string, assignmentId: string, before: "hand_in" | "acceptance"): Promise<FactoryLook | null> {
    const order = await this.factory.orderForAssignment(orbitId, assignmentId);
    if (order === null || order.deliveryTarget === "LOCAL_VERIFIED") return null;
    if (before === "acceptance" && order.assignmentState !== "AWAITING_ACCEPTANCE") return null;
    const pr = (await this.factory.getOrder(orbitId, order.id))?.deliveryReview.pullRequest ?? null;
    return pr === null || pr.status !== "opened" || pr.proposalId === null ? null : this.checks.lookAt(orbitId, pr.proposalId);
  }

  async prepareHandoff(orbitId: string, assignmentId: string, input: { summary: string; missingNames: readonly string[] }): Promise<FactoryHandoffEnrichment | null> {
    const order = await this.factory.orderForAssignment(orbitId, assignmentId);
    const review = order === null ? null : ((await this.factory.getOrder(orbitId, order.id))?.deliveryReview ?? null);
    if (review === null) return null;
    const { refusal, lacks } = notToBeHandedIn(review);
    return { summary: enrichFactoryHandoffSummary(input.summary, review), decisionReason: formatFactoryDecisionReason(review, input.missingNames), refusal, lacks };
  }

  async judged(orbitId: string, assignmentId: string, look: FactoryLook | null): Promise<FactoryAcceptance | null> {
    const ref = await this.factory.orderForAssignment(orbitId, assignmentId);
    const order = ref === null ? null : await this.factory.getOrder(orbitId, ref.id);
    if (order === null) return null;
    const { deliveryReview: delivery } = order;
    const binding = order.projectBindingId === null ? null : await this.factory.getBinding(orbitId, order.projectBindingId);
    return { orderId: order.id, delivery, bindingRevision: binding?.revision ?? null, refusal: notToBeAccepted(delivery, await this.verifier.checkOrderGate(orbitId, order.id), look) };
  }

  async wasAccepted(actor: Actor, { orderId, delivery, bindingRevision }: FactoryAcceptance, at: string): Promise<void> {
    const kept = acceptedAs(delivery, { at, bindingRevision });
    await this.factory.acceptOrder(actor.command.orbitId, orderId, kept);
    await this.audit.record(actor.governance, {
      type: "factory.delivery.accepted",
      outcome: "accepted",
      data: { orderId, deliveryTarget: kept.deliveryTarget, commit: kept.pullRequest.headCommit ?? kept.candidateCommit, tree: kept.candidateTree, pullRequest: kept.pullRequest.url, checks: runsOf(kept.checks), bindingRevision, release: kept.release },
    });
  }
}

const refusal = (code: string, message: string, details: Record<string, unknown>): FactoryRefusal => ({ kind: "conflict", code, message, details });

// Which run of each check it was, by their provider's ids.
const runsOf = (c: FactoryChecksReview): string => c.required.map((r) => `${r.provider}:${r.workflowId}/${r.runNumber ?? "-"}.${r.attempt ?? "-"}`).join(" ").slice(0, 300);

// ---- the hand-in -----------------------------------------------------------------------------------------------------------

const AGAIN = "github_create_pull_request (or azure_devops_create_pull_request) with repositoryLeaf";
const REPORT = "pass diagnostic_only: true to hand in a diagnostic report";
// Where it is not mended any further before its owner has a word (repairs.ts): what its engineer does then.
export const NO_FURTHER = "Hand in a diagnostic report (submit_handoff with diagnostic_only: true) that says what was tried, what still goes wrong and what you would do about it. The work goes on once its owner sends it back.";

function notToBeHandedIn(d: FactoryDeliveryReviewView): Pick<FactoryHandoffEnrichment, "refusal" | "lacks"> {
  const details = { orderId: d.orderId };
  const pull = lacksPullRequest(d);
  const spent = d.repairs?.over ?? null;
  const noFurther = (why: string): FactoryRefusal => refusal("factory_repairs_spent", `Software Factory hand-in refused: ${why} No other pull request is proposed for this work by itself: ${spent}. ${NO_FURTHER}`, details);
  if (pull !== null) return { refusal: spent === null ? refusal("factory_pr_required", `Software Factory hand-in refused: ${pull}`, details) : noFurther(`The change that is verified now has no pull request.`), lacks: "pull_request" };
  if (d.checks.status !== "failed") return { refusal: null, lacks: null };
  const where = d.checks.required.flatMap((c) => (c.state === "failed" && c.url !== null ? [c.url] : [])).join(", ");
  const failed = failuresInWords(d.checks);
  const why = `${checksInWords(d.checks)} on ${(d.checks.commit ?? "").slice(0, 12)} (${where}).${failed === null ? "" : ` What went wrong: ${failed}.`}`;
  if (spent !== null) return { refusal: noFurther(why), lacks: "required_checks" };
  return {
    refusal: refusal("factory_checks_failed", `Software Factory hand-in refused: ${why} Find out why in your clone, mend it there, run factory_verify_candidate on the new commit, and call ${AGAIN} to propose it on a branch of its own; or ${REPORT}.`, details),
    lacks: "required_checks",
  };
}

// What a hand-in that is to come to a pull request lacks of one. One that waits for the owner, or is being opened or read
// back, is none of the engineer's business any more: their work is done.
function lacksPullRequest({ pullRequest: pr, testEvidence: te, deliveryTarget }: FactoryDeliveryReviewView): string | null {
  if (deliveryTarget === "LOCAL_VERIFIED" || (te.candidateRef === null && te.candidateCommit === null)) return null;
  if (pr.status === "not_opened") return `Delivery target is ${deliveryTarget}, but no pull request has been opened or proposed yet. Call ${AGAIN} to propose it, then call submit_handoff again, or ${REPORT}.`;
  if (pr.status === "outdated") return `Delivery target is ${deliveryTarget}, and the pull request there is does not stand for the work any more (${pr.reason ?? "see the Factory's timeline"}). Call ${AGAIN} for the candidate that is verified now, then call submit_handoff again, or ${REPORT}.`;
  if (pr.status === "failed") return `Delivery target is ${deliveryTarget}, and its pull request was not opened (${pr.reason ?? "see the Factory's timeline"}). Settle that and propose it again, or ${REPORT}.`;
  return null;
}

// ---- the acceptance --------------------------------------------------------------------------------------------------------

const wasRead = (c: FactoryChecksReview, look: FactoryLook | null): boolean => look !== null && c.readAt !== null && Date.parse(c.readAt) >= Date.parse(look.at);

function notToBeAccepted(d: FactoryDeliveryReviewView, gate: VerificationGateResult, look: FactoryLook | null): FactoryRefusal | null {
  const { orderId, deliveryTarget } = d;
  if (!gate.ok) return refusal("factory_verification_incomplete", `Cannot accept Software Factory delivery: independent verification gate has not passed (${gate.problems.join(" ")}).`, { orderId, problems: gate.problems });
  if (deliveryTarget !== "LOCAL_VERIFIED" && d.pullRequest.status === "opened" && !wasRead(d.checks, look)) {
    const why = look === null || look.problem === null ? "" : `: ${look.problem}`;
    return { kind: "unavailable", code: "delivery_not_read", message: `${sentence(`Nothing was accepted: ${pullRequestLabel(d.pullRequest)} and its checks could not be read just now${why}`)} It is accepted once they can be.`, details: { orderId } };
  }
  if (d.short.length === 0) return null;
  return refusal("factory_target_not_reached", sentence(`It cannot be accepted as ${deliveryTarget} yet: ${d.short.join("; ")}`), { orderId, short: d.short, next: d.next });
}
