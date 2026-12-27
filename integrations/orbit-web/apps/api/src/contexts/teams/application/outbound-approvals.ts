// A PERSON APPROVES A MESSAGE (the executor of `teams.send`). The approval is of the exact text, the chat, who is in it, and
// the account it goes out as: they are worked out again from what is kept when it is spent, and whatever let the employee
// propose it is asked again. What a person approved is let go in the transaction that spends the approval; it is sent after
// that, by a job (outbound-sender.ts). One that ends without being spent ends its message too.
import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { CLOCK, type Clock } from "../../../core/clock.js";
import type { ApprovalRecord } from "../../../infra/governance/stores.js";
import { ApprovalService, type ExecutionResult, type Executor } from "../../../modules/governance/approvals.service.js";
import { AuditService } from "../../../modules/governance/audit.service.js";
import { EventDispatcher } from "../../shared/infrastructure/consumers.js";
import { JobQueue } from "../../shared/infrastructure/jobs.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { TeamsOutboundRepository, type OutboundChange } from "../infrastructure/outbound.repository.js";
import { digestOf, fingerprintFor, OutboundRights, proposedOf, SEND } from "./outbound-rights.js";
import { SEND_JOB, sendKey } from "./outbound-sender.js";

const NOT_WAITING = "the message it was asked for does not wait for it any more";

// What an approval that ended without being spent does to the message that waited on it.
const ENDS = new Map<string, OutboundChange>([
  ["rejected", { state: "rejected", reason: "A person of the account did not approve it." }],
  ["expired", { state: "expired", reason: "Nobody approved it in time." }],
  ["failed", { state: "refused", reason: "It was approved, but could not be let go as it stood then." }],
]);

@Injectable()
export class OutboundApprovals implements OnModuleInit, Executor {
  constructor(
    @Inject(TeamsOutboundRepository) private readonly outbound: TeamsOutboundRepository,
    @Inject(OutboundRights) private readonly rights: OutboundRights,
    @Inject(ApprovalService) private readonly approvals: ApprovalService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(EventDispatcher) private readonly dispatcher: EventDispatcher,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  onModuleInit(): void {
    this.approvals.registerExecutor(SEND, this);
    this.dispatcher.register({
      id: "teams.outbound",
      types: ["ApprovalSettled"],
      handle: async (e) => {
        if (e.payload.action === SEND) await this.ended(e.accountId, String(e.payload.approvalId), String(e.payload.state));
      },
    });
  }

  // The message as it stands now, its text read again.
  async fingerprintNow(a: ApprovalRecord): Promise<string> {
    const o = await this.outbound.byApproval(a.accountId, a.id);
    if (o === null || o.state !== "awaiting_approval" || o.text === null) throw new Error(NOT_WAITING);
    return fingerprintFor({ ...o, textDigest: digestOf(o.text) });
  }

  async revalidate(a: ApprovalRecord): Promise<string | null> {
    await this.audit.holdChain(a.accountId);
    const o = await this.outbound.byApproval(a.accountId, a.id, true);
    if (o === null || o.state !== "awaiting_approval") return NOT_WAITING;
    const why = await this.rights.standing(a.accountId, proposedOf(o));
    if (why !== null) return why;
    const binding = await this.rights.proposerOf(a.accountId, o);
    return binding === null ? "the attempt that proposed it is not known any more" : this.rights.denied(binding, proposedOf(o));
  }

  async commitInConsume(a: ApprovalRecord): Promise<ExecutionResult> {
    await this.audit.holdChain(a.accountId);
    const o = await this.outbound.byApproval(a.accountId, a.id, true);
    if (o === null || o.state !== "awaiting_approval") return { ok: false, outcome: NOT_WAITING };
    if (!(await this.outbound.write(o, { state: "ready", reason: null }, this.clock.now().toISOString()))) return { ok: false, outcome: "the message changed meanwhile" };
    await this.jobs.enqueue(a.accountId, SEND_JOB, sendKey(o.id, o.version + 1), { outboundId: o.id });
    await this.outbox.touched(a.accountId, ["teams"]);
    return { ok: true, outcome: "let go: Orbit Web sends it next" };
  }

  private async ended(orbitId: string, approvalId: string, state: string): Promise<void> {
    const end = ENDS.get(state);
    const o = end === undefined ? null : await this.outbound.byApproval(orbitId, approvalId, true);
    if (end === undefined || o === null || o.state !== "awaiting_approval") return;
    await this.outbound.write(o, end, this.clock.now().toISOString());
    await this.outbox.touched(orbitId, ["teams"]);
  }
}
