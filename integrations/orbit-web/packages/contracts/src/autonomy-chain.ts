// HOW FAR SOMETHING AN EMPLOYEE FOUND HAS COME (0.9.1, ADR 0069), each step as it stands where it is kept. They are told apart
// because none of them says another: a result that was accepted is no accepted requirement, a change that was verified is no
// pull request, one whose checks passed was merged by nobody -- and none of it closes the ticket at its provider, or puts
// anything into production.
import type { FactoryDeliveryStepView } from "./factory-checks.js";
import type { DeliveryTarget, FactoryPullRequestReview, RequirementState } from "./factory.js";

//   at_work · handed_in (it waits for its owner's word) · accepted · ended (it was called off, or came to nothing)
export const CHAIN_WORK_STATES = ["at_work", "handed_in", "accepted", "ended"] as const;
export type ChainWorkState = (typeof CHAIN_WORK_STATES)[number];

export interface AutonomyChainView {
  // Of a check that failed, what went wrong in it, in its own words, and which try at that this is (null: it is none, or nobody
  // could read that. `attempts`: how many there are by itself; null: nobody has to ask yet).
  failure: { words: string; attempt: number; attempts: number | null } | null;
  // The work that was begun on it, or that stands for it (null: none).
  work: { missionId: string; title: string; state: ChainWorkState } | null;
  // The requirement of the Software Factory's that came of its result: prepared in it, and nobody drafted it yet (`id` null), or
  // drafted from it (null: neither).
  requirement: { id: string | null; state: "prepared" | RequirementState } | null;
  // The order that was given with it, and every step of its delivery (null: none).
  order: { id: string; missionId: string; deliveryTarget: DeliveryTarget; steps: FactoryDeliveryStepView[]; pullRequest: Pick<FactoryPullRequestReview, "url" | "number" | "state"> | null } | null;
  // The thing itself, as its provider was last heard of it: closing it is nobody's here (null: nothing was heard).
  there: { state: string | null; open: boolean | null; asOf: string } | null;
}
