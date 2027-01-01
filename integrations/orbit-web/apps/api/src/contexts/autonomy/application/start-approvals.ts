// WORK THAT WAITS FOR THE OWNER'S APPROVAL BEFORE IT BEGINS (0.9.1, ADR 0069): what the approval is bound to, whether it may
// still begin when the approval is presented, and what becomes of it, in the transaction that spends the approval. What a
// person had it run begins there and then. What was found is ready, and begins in its employee's turn, within its limits, as
// it was approved: a yes is no reason to begin everything at once. An approval lets one piece of work begin: what the work
// then does is decided as it does it.
import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { CLOCK, type Clock } from "../../../core/clock.js";
import type { ApprovalRecord } from "../../../infra/governance/stores.js";
import { ApprovalService, type ExecutionResult, type Executor } from "../../../modules/governance/approvals.service.js";
import { OfficeGovernance } from "../../shared/application/commands.js";
import { EventDispatcher } from "../../shared/infrastructure/consumers.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { NOTHING_AGAINST } from "../../work/application/missions.service.js";
import { isOnlyNotNow } from "../domain/evaluation.js";
import { isByHand } from "../domain/occurrence.js";
import { reasonOf, REASONS } from "../domain/reasons.js";
import { covers } from "../domain/responsibility.js";
import { OccurrencesRepository } from "../infrastructure/occurrences.repository.js";
import { AutonomyProfilesRepository } from "../infrastructure/profiles.repository.js";
import { ResponsibilitiesRepository } from "../infrastructure/responsibilities.repository.js";
import { OpenFindings } from "./open-findings.js";
import { ResponsibilityViews } from "./responsibility-views.js";
import { Standings } from "./standings.js";
import { BEGIN, WorkStarts, type Start } from "./work-starts.js";

const NOT_WAITING = "what it was asked for no longer waits for it";
const ENDED = { rejected: "declined", expired: "not_approved", failed: "start_failed" } as const;

// A sentence said inside another: its first letter small, its full stop dropped.
const clause = (sentence: string): string => `${sentence.charAt(0).toLowerCase()}${sentence.slice(1)}`.replace(/\.$/, "");

@Injectable()
export class StartApprovals implements OnModuleInit, Executor {
  constructor(
    @Inject(ApprovalService) private readonly approvals: ApprovalService,
    @Inject(EventDispatcher) private readonly dispatcher: EventDispatcher,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(AutonomyProfilesRepository) private readonly profiles: AutonomyProfilesRepository,
    @Inject(Standings) private readonly standings: Standings,
    @Inject(ResponsibilitiesRepository) private readonly responsibilities: ResponsibilitiesRepository,
    @Inject(OccurrencesRepository) private readonly occurrences: OccurrencesRepository,
    @Inject(ResponsibilityViews) private readonly views: ResponsibilityViews,
    @Inject(OpenFindings) private readonly findings: OpenFindings,
    @Inject(WorkStarts) private readonly starts: WorkStarts,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  onModuleInit(): void {
    this.approvals.registerExecutor(BEGIN, this);
    this.dispatcher.register({
      id: "autonomy.approvals",
      types: ["ApprovalSettled"],
      handle: async (e) => {
        const ended = ENDED[String(e.payload.state) as keyof typeof ENDED];
        if (e.payload.action === BEGIN && ended !== undefined) await this.ended(e.accountId, String(e.payload.approvalId), ended, e.actor);
      },
    });
  }

  async fingerprintNow(approval: ApprovalRecord): Promise<string> {
    const s = await this.waiting(approval);
    if (s === null) throw new Error(NOT_WAITING);
    return this.starts.fingerprint(s);
  }

  // What the connectors say of the repositories it would bring.
  async outside(approval: ApprovalRecord): Promise<string | null> {
    const s = await this.waiting(approval);
    if (s === null) return null;
    const [refusal] = (await this.starts.refusals(this.starts.scopeOf(s), s.repositories)).values();
    return refusal === undefined ? null : clause(refusal.message);
  }

  // Whether it may still begin: the yes it rests on, whatever is in its way now, and the policy in effect, asked again as the
  // employee's own work. (Held from here on, in the order every command holds them.)
  async revalidate(approval: ApprovalRecord): Promise<string | null> {
    const orbitId = approval.accountId;
    const seen = await this.waiting(approval);
    if (seen === null) return NOT_WAITING;
    await this.governance.holdChain(this.starts.actorOf(seen));
    const now = this.clock.now().getTime();
    const stand = await this.standings.of(orbitId, seen.o.employeeId, now, true);
    const r = await this.responsibilities.get(orbitId, seen.o.responsibilityId, true);
    const s = await this.waiting(approval, true);
    if (stand === null || r === null || s === null) return NOT_WAITING;
    // (That what was found cannot begin right now -- its employee rests, or is away -- is no reason against a yes to it.)
    const found = !isByHand(s.o);
    if (found && (stand.state.state === "off" || stand.state.state === "expired")) return "its employee's autonomy is not switched on any more";
    const yes = s.o.authorizationId === null ? null : await this.responsibilities.authorizationOf(orbitId, s.o.authorizationId);
    if (!covers(yes, r.digest, now)) return "the yes it rests on holds no more";
    const barred = await this.starts.barred(orbitId, r, s.e, s.o, await this.views.started(orbitId, r.id));
    if (barred !== null && !(found && isOnlyNotNow(barred))) return clause(barred.message);
    const d = await this.starts.decide(s);
    return d.verdict === "deny" ? `the account's policy in effect denies it now (decision ${d.decisionId})` : null;
  }

  async commitInConsume(approval: ApprovalRecord): Promise<ExecutionResult> {
    const orbitId = approval.accountId;
    const s = await this.waiting(approval, true);
    if (s === null) return { ok: false, outcome: NOT_WAITING };
    const since = { orbitId, by: { kind: "person" as const, id: approval.decidedBy ?? "" }, at: this.clock.now().toISOString() };
    if (!isByHand(s.o)) {
      await this.occurrences.step(orbitId, s.o, "READY", "system", { decision: "CREATE_NEW_WORK", reason: reasonOf("approved") }, since.at, { by: since.by, evidence: { approval: approval.id } });
      await this.mayAsk(orbitId, s.o, since.at);
      await this.outbox.touched(orbitId, ["autonomy"]);
      return { ok: true, outcome: "approved: it begins in its employee's turn" };
    }
    const made = await this.starts.tried(s, NOTHING_AGAINST);
    if ("missionId" in made) await this.occurrences.step(orbitId, s.o, "LINKED", "system", { decision: "CREATE_NEW_WORK", reason: reasonOf("started"), missionId: made.missionId, began: true }, since.at, { by: since.by });
    else await this.findings.over(since, s.o, "NO_ACTION", reasonOf("start_failed", `${REASONS.start_failed} ${made.why}`));
    await this.outbox.touched(orbitId, ["autonomy"]);
    return "missionId" in made ? { ok: true, outcome: `mission ${made.missionId} begun` } : { ok: false, outcome: `it could not be begun: ${made.why}` };
  }

  // The approval ended without its work begun, and so did the work -- but for what was found, and nobody answered about: that
  // is asked again.
  private async ended(orbitId: string, approvalId: string, why: (typeof ENDED)[keyof typeof ENDED], by: string): Promise<void> {
    const seen = await this.occurrences.ofApproval(orbitId, approvalId);
    if (seen !== null) await this.profiles.get(orbitId, seen.employeeId, true);
    const o = await this.occurrences.ofApproval(orbitId, approvalId, true);
    if (o === null) return;
    const at = this.clock.now().toISOString();
    const since = { orbitId, by: { kind: why === "declined" ? ("person" as const) : ("system" as const), id: by }, at };
    if (why === "not_approved" && !isByHand(o)) await this.findings.unanswered(since, o);
    else await this.findings.over(since, o, "NO_ACTION", reasonOf(why));
    await this.mayAsk(orbitId, o, at);
    await this.outbox.touched(orbitId, ["autonomy"]);
  }

  // What could not be asked for while so many were waiting may be now. (Its employee's profile is held.)
  private async mayAsk(orbitId: string, o: { responsibilityId: string }, at: string): Promise<void> {
    await this.occurrences.wake(orbitId, { responsibilityId: o.responsibilityId }, ["READY"], at);
  }

  // What waits for this approval, as its responsibility said it then (null: nothing does any more).
  private async waiting(approval: ApprovalRecord, hold = false): Promise<Start | null> {
    const o = await this.occurrences.ofApproval(approval.accountId, approval.id, hold);
    return o === null ? null : this.starts.of(approval.accountId, o);
  }
}
