// WHAT WAITS FOR THE OWNER IS SAID AS IT STANDS (Factory context, application; ADR 0067 F8): the review of a delivery in
// Needs me says where its pull request and its checks stand. They go on after the hand-in -- a check ends, a commit is put on
// the branch, the project asks for another check -- and so does what is said of them.
//
// Always the last but one thing of whoever's transaction moved them: only the office's pages are told after it.
import { Inject, Injectable } from "@nestjs/common";
import type { FactoryDeliveryReviewView } from "@orbit-web/contracts";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { acceptanceKey, DecisionRepository } from "../../work/infrastructure/decisions.js";
import { HandoffRepository } from "../../work/infrastructure/repositories.js";
import { formatFactoryDecisionReason } from "../domain/delivery-review.js";
import { DeliveryChecksRepository } from "../infrastructure/delivery-checks.repository.js";
import { FactoryRepository } from "../infrastructure/factory.repository.js";

@Injectable()
export class DeliveryStanding {
  constructor(
    @Inject(FactoryRepository) private readonly factory: FactoryRepository,
    @Inject(DeliveryChecksRepository) private readonly checks: DeliveryChecksRepository,
    @Inject(HandoffRepository) private readonly handoffs: HandoffRepository,
    @Inject(DecisionRepository) private readonly decisions: DecisionRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // Said anew, where a hand-in of the order waits for its owner.
  async retell(orbitId: string, orderId: string): Promise<void> {
    const order = await this.factory.orderById(orbitId, orderId);
    if (order === null || order.assignmentState !== "AWAITING_ACCEPTANCE") return;
    const h = await this.handoffs.latest(orbitId, order.rootAssignmentId);
    const view = h === null || h.status !== "submitted" ? null : await this.factory.getOrder(orbitId, orderId);
    if (h !== null && view !== null) await this.decisions.reword(orbitId, acceptanceKey(order.rootAssignmentId), formatFactoryDecisionReason(view.deliveryReview, h.missing));
  }

  // Of these assignments, those that are the Factory's: how the delivery of each stands now.
  async ofAssignments(orbitId: string, assignmentIds: readonly string[]): Promise<Map<string, FactoryDeliveryReviewView>> {
    const reviews = new Map<string, FactoryDeliveryReviewView>();
    for (const { orderId, assignmentId } of await this.factory.ordersOf(orbitId, assignmentIds)) {
      const view = await this.factory.getOrder(orbitId, orderId);
      if (view !== null) reviews.set(assignmentId, view.deliveryReview);
    }
    return reviews;
  }

  // A project asks for something else than it did: its deliveries are held to that from now on, and read again for it.
  async projectChanged(orbitId: string, bindingId: string): Promise<void> {
    for (const orderId of await this.checks.dueOfProject(orbitId, bindingId, this.clock.now().toISOString())) await this.retell(orbitId, orderId);
  }
}
