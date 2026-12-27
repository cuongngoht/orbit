// A PERSON APPROVES A PULL REQUEST (the executor of `repository.pull_request`; ADR 0067 F8). The approval is of one proposal:
// its commit, its branch, its base, its words. When it is presented, the proposal is read again and its digest worked out
// again from what is kept, whoever has the say is asked again, and the repository is looked at once more -- before the
// transaction that spends the approval, which waits for nobody out there. Spending it and letting the pull request go are one
// transaction. Making it is the worker's (pull-request-worker.ts).
//
// An approval that ends without being spent ends its proposal with it.
import { Inject, Injectable, Optional, type OnModuleInit } from "@nestjs/common";
import { fingerprintOf } from "@orbit-web/governance-core";
import { Db } from "../../../infra/db/db.js";
import { sha256, type ApprovalRecord } from "../../../infra/governance/stores.js";
import { ApprovalService, type ExecutionResult, type Executor } from "../../../modules/governance/approvals.service.js";
import { EventDispatcher } from "../../shared/infrastructure/consumers.js";
import { asEnvironment, fingerprintParamsFor, operationDigestOf } from "../domain/external-effects.js";
import { sentence } from "../domain/pull-request.js";
import { EffectsRepository } from "../infrastructure/effects.repository.js";
import { EXTERNAL_EFFECT_DRIVER, EXTERNAL_EFFECT_FAULT, type ExternalEffectDriver, type ExternalEffectFaultHook } from "./effect-driver.port.js";
import { PullRequestRecord, type Ended, type HeldProposal } from "./pull-request-record.js";
import { PullRequestRights } from "./pull-request-rights.js";

const ACTION = "repository.pull_request";
const NOT_WAITING = "the pull request it was asked for does not wait for it any more";
// What a refusal says to whoever presented the approval is said before the approval is taken back.
const SAID_FIRST_MS = 10_000;

// What an approval that ended without being spent does to the proposal that waited on it.
const ENDS = new Map<string, Ended>([
  ["rejected", { state: "cancelled", why: "A person of the account did not approve it." }],
  ["expired", { state: "cancelled", why: "Nobody approved it in time." }],
  ["failed", { state: "failed", why: "It was approved, and could not be let go as it stood then." }],
]);

@Injectable()
export class PullRequestApprovals implements OnModuleInit, Executor {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(EffectsRepository) private readonly effects: EffectsRepository,
    @Inject(PullRequestRecord) private readonly record: PullRequestRecord,
    @Inject(PullRequestRights) private readonly rights: PullRequestRights,
    @Inject(ApprovalService) private readonly approvals: ApprovalService,
    @Inject(EventDispatcher) private readonly dispatcher: EventDispatcher,
    @Inject(EXTERNAL_EFFECT_DRIVER) private readonly driver: ExternalEffectDriver,
    @Optional() @Inject(EXTERNAL_EFFECT_FAULT) private readonly fault: ExternalEffectFaultHook | null = null,
  ) {}

  onModuleInit(): void {
    this.approvals.registerExecutor(ACTION, this);
    this.dispatcher.register({
      id: "factory.pull-requests",
      types: ["ApprovalSettled"],
      handle: async (e) => {
        if (e.payload.action === ACTION) await this.settled(e.accountId, String(e.payload.approvalId), String(e.payload.state));
      },
    });
  }

  async fingerprintNow(a: ApprovalRecord): Promise<string> {
    const p = await this.effects.proposalByApproval(a.accountId, a.id);
    if (p === null) throw new Error(NOT_WAITING);
    return fingerprintOf(p.actionKind, asEnvironment(p.environment), fingerprintParamsFor({ ...p, operationDigest: operationDigestOf(p, sha256) }), sha256);
  }

  async revalidate(a: ApprovalRecord): Promise<string | null> {
    const h = await this.waiting(a);
    if (h === null) return NOT_WAITING;
    const { proposal: p } = h;
    if (this.fault !== null) await this.fault("before_consume", { proposalId: p.id, approvalId: a.id });
    if (p.state !== "approval_requested") return p.endedReason ?? NOT_WAITING;
    if (Date.parse(p.expiresAt) <= this.record.now()) return "its time ran out";
    // Asked, and not decided: a refusal takes this transaction back, and a decision's record with it. The decisions the pull
    // request goes out on are made, and kept, just before each write.
    const may = await this.rights.standing(p.orbitId, p);
    return may.ok ? null : may.why;
  }

  // A branch that moved ends the proposal at once: whoever approves it is told why, and nobody is asked about it again.
  async outside(a: ApprovalRecord): Promise<string | null> {
    const p = await this.effects.proposalByApproval(a.accountId, a.id);
    if (p === null || p.state !== "approval_requested") return null;
    const found = await this.driver.checkPreconditions(p, "branch");
    if (found.ok) return null;
    const why = found.reason ?? "what is out there does not fit it any more";
    if (found.moved === true) {
      await this.db.tx(async () => {
        const h = await this.record.hold(p.orbitId, p.id);
        if (h?.proposal.state === "approval_requested") await this.record.ended(h, { state: "superseded", why: sentence(why), approvalStandsMs: SAID_FIRST_MS });
      });
    }
    return why;
  }

  async commitInConsume(a: ApprovalRecord): Promise<ExecutionResult> {
    const h = await this.waiting(a);
    const p = h?.proposal.state === "approval_requested" ? await this.effects.writeProposal(h.proposal, { state: "dispatched" }, new Date(this.record.now()).toISOString()) : null;
    if (p === null) return { ok: false, outcome: NOT_WAITING };
    await this.record.letGo(p, a.id);
    return { ok: true, outcome: "let go: Orbit Web makes its branch next, then opens it" };
  }

  private async waiting(a: ApprovalRecord): Promise<HeldProposal | null> {
    const p = await this.effects.proposalByApproval(a.accountId, a.id);
    return p === null ? null : this.record.hold(p.orbitId, p.id);
  }

  private async settled(orbitId: string, approvalId: string, state: string): Promise<void> {
    const end = ENDS.get(state);
    const p = end === undefined ? null : await this.effects.proposalByApproval(orbitId, approvalId);
    if (end === undefined || p === null || p.state !== "approval_requested") return;
    const h = await this.record.hold(orbitId, p.id);
    if (h?.proposal.state === "approval_requested") await this.record.ended(h, end);
  }
}
