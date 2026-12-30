// TAKING BACK AN APPROVAL NOBODY NEEDS ANY MORE (Factory context, application; ADR 0067 F8). A proposal that ended before it
// was let go leaves its approval standing: a person would be asked about what will not happen, or could let go what was
// called off. The end of the proposal and the end of its approval cannot be one transaction -- a decision on an approval
// takes the approval first and the account's audit chain after it, and a proposal is changed the other way round -- so the
// first leaves a job behind in its own transaction, and the job does the second. In between, an approval of a proposal that
// ended is refused when it is presented.
import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { isWorkforceId } from "@orbit-web/contracts";
import { ApprovalService } from "../../../modules/governance/approvals.service.js";
import { JobQueue } from "../../shared/infrastructure/jobs.js";
import type { ExternalProposalRecord, ProposalState } from "../domain/external-effects.js";
import { EffectsRepository } from "../infrastructure/effects.repository.js";

const WITHDRAW_JOB = "factory.approval.withdraw";
const ENDED: readonly ProposalState[] = ["cancelled", "failed", "superseded", "completed"];

@Injectable()
export class ProposalApprovals implements OnModuleInit {
  constructor(
    @Inject(EffectsRepository) private readonly effects: EffectsRepository,
    @Inject(ApprovalService) private readonly approvals: ApprovalService,
    @Inject(JobQueue) private readonly jobs: JobQueue,
  ) {}

  onModuleInit(): void {
    this.jobs.register({ kind: WITHDRAW_JOB, deadlineMs: 60_000, handle: (job) => this.taken(job.accountId, job.payload.proposalId) });
  }

  // In the transaction that ends the proposal. `afterMs`: not before -- what is being said of the approval at this moment is
  // said first.
  async withdrawLater(p: ExternalProposalRecord, afterMs = 0): Promise<void> {
    if (p.approvalKey === null) return;
    await this.jobs.enqueue(p.orbitId, WITHDRAW_JOB, p.id, { proposalId: p.id }, { runAt: new Date(Date.now() + afterMs).toISOString() });
  }

  private async taken(orbitId: string, proposalId: unknown): Promise<undefined> {
    const p = isWorkforceId(proposalId) ? await this.effects.proposal(orbitId, proposalId) : null;
    if (p === null || p.approvalKey === null || !ENDED.includes(p.state)) return undefined;
    // (One that was spent, rejected or ran out by now ended by itself.)
    await this.approvals.withdraw(orbitId, p.approvalKey, p.endedReason ?? `The proposal it was asked for is ${p.state}.`);
    return undefined;
  }
}
