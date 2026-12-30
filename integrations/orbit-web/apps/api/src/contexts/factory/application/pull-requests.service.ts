// WHAT A PERSON DOES ABOUT A PULL REQUEST OF THE FACTORY'S (Factory context, application; ADR 0067 F8): call it off, look at
// what is out there, say what becomes of one nobody else can settle, or have one that came to nothing proposed again.
//
// Looking is only that: what is found is written down, and nothing is sent because of it. Of one that is open it is where it
// and its checks stand (delivery-checks.service.ts). Only "go on" has anything written out there again, and then everything
// it needs is asked again first.
import { Inject, Injectable } from "@nestjs/common";
import { isWorkforceId, type FactoryIntentDecision } from "@orbit-web/contracts";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, missing } from "../../shared/domain.js";
import type { ExternalProposalRecord } from "../domain/external-effects.js";
import { EffectsRepository } from "../infrastructure/effects.repository.js";
import { FactoryRepository } from "../infrastructure/factory.repository.js";
import { DeliveryChecks } from "./delivery-checks.service.js";
import { PullRequestProposals } from "./pull-request-proposals.service.js";
import { PullRequestRecord, type HeldIntent } from "./pull-request-record.js";
import { PullRequestWorker } from "./pull-request-worker.js";

const MOVED = "What becomes of this pull request changed meanwhile: read it again.";

@Injectable()
export class PullRequestsService {
  constructor(
    @Inject(EffectsRepository) private readonly effects: EffectsRepository,
    @Inject(FactoryRepository) private readonly factory: FactoryRepository,
    @Inject(PullRequestRecord) private readonly record: PullRequestRecord,
    @Inject(PullRequestWorker) private readonly worker: PullRequestWorker,
    @Inject(PullRequestProposals) private readonly proposals: PullRequestProposals,
    @Inject(DeliveryChecks) private readonly checks: DeliveryChecks,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
  ) {}

  // Whether a proposal is one of these at all (the other effects are external-effects.service.ts's).
  async isOne(orbitId: string, by: { proposalId: string } | { intentId: string }): Promise<boolean> {
    return (await this.found(orbitId, by))?.operationKind === "pull_request";
  }

  private async found(orbitId: string, by: { proposalId: string } | { intentId: string }): Promise<ExternalProposalRecord | null> {
    const id = "proposalId" in by ? by.proposalId : isWorkforceId(by.intentId) ? ((await this.effects.intent(orbitId, by.intentId))?.proposalId ?? "") : "";
    return isWorkforceId(id) ? this.effects.proposal(orbitId, id) : null;
  }

  // Called off. What was not begun is not begun; what may be out there already is read until it is known, and nothing more of
  // it is written; what is out there stays, and is said.
  async cancel(actor: Actor, proposalId: string, reason: string): Promise<{ orderId: string }> {
    assertPerson(actor, "calls a pull request off");
    return this.act(actor, "factory.pull_request.cancel", { proposalId }, reason, async ({ proposal, intent }, by) => {
      if (proposal.state === "completed") throw conflictWith("already_open", "This pull request is open: it is closed where it is, at its provider.");
      if (["cancelled", "failed", "superseded"].includes(proposal.state) || proposal.cancelledAt !== null) throw conflictWith("already_over", "This pull request was called off or came to nothing already.");
      if (intent?.state === "in_flight" || intent?.state === "unknown") return this.record.calledOff({ proposal, intent }, reason);
      return this.record.ended({ proposal, intent }, { state: "cancelled", why: reason, by });
    });
  }

  // What is out there now, for whoever asks.
  async look(actor: Actor, intentId: string): Promise<{ orderId: string; said: string }> {
    assertPerson(actor, "has a pull request looked for");
    const orbitId = actor.command.orbitId;
    const p = await this.found(orbitId, { intentId });
    if (p === null) throw missing("The pull request");
    return { orderId: p.orderId, ...(p.state === "completed" ? await this.checks.lookNow(orbitId, p.id) : await this.worker.lookNow(orbitId, intentId, actor.command.actor)) };
  }

  // One nobody but a person can settle: Orbit Web goes on with it, or it ends where it is.
  async decide(actor: Actor, intentId: string, decision: FactoryIntentDecision): Promise<{ orderId: string }> {
    assertPerson(actor, "says what becomes of a pull request");
    const p = await this.found(actor.command.orbitId, { intentId });
    if (p === null) throw missing("The pull request");
    return this.act(actor, "factory.pull_request.decide", { proposalId: p.id }, decision, async ({ proposal, intent }, by) => {
      if (intent === null || intent.state !== "needs_human_reconciliation") throw conflictWith("nothing_to_decide", "This pull request does not wait for a person's word.");
      if (decision === "again" && proposal.cancelledAt !== null) throw conflictWith("called_off", "This pull request was called off, and nothing more of it is written: end it where it is.");
      if (decision === "again" && (await this.factory.position(proposal.orbitId))?.suspendedAt !== null) throw conflictWith("factory_suspended", "The Software Factory is suspended, and nothing new is begun: let it go on first.");
      const held: HeldIntent = { proposal, intent };
      if (decision === "again") return this.record.goesOn(held, await this.effects.latestAttempt(intent.orbitId, intent.id), by);
      return this.record.ended(held, { state: "cancelled", why: "A person of the account ended it there.", by });
    });
  }

  async again(actor: Actor, proposalId: string): Promise<{ orderId: string }> {
    return this.proposals.again(actor, proposalId);
  }

  // One command: its proposal and intent held, decided under the account's policy, recorded.
  private async act(actor: Actor, command: string, by: { proposalId: string }, detail: string, work: (h: { proposal: ExternalProposalRecord; intent: HeldIntent["intent"] | null }, who: string) => Promise<unknown>): Promise<{ orderId: string }> {
    const orbitId = actor.command.orbitId;
    if (!(await this.isOne(orbitId, by))) throw missing("The pull request");
    return this.governance.command(actor, command, by.proposalId, async () => {
      const h = await this.record.hold(orbitId, by.proposalId);
      if (h === null) throw missing("The pull request");
      await this.governance.authorize(actor, "factory.manage", h.proposal.orderId, { account: orbitId, order: h.proposal.orderId });
      if ((await work(h, actor.command.actor)) === null) throw conflictWith("changed_meanwhile", MOVED);
      await this.governance.recorded(actor, command, "factory_proposal", h.proposal.id, h.intent?.version ?? 1, detail);
      return { orderId: h.proposal.orderId };
    });
  }
}
