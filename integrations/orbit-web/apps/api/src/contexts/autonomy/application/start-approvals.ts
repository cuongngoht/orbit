// WORK THAT WAITS FOR THE OWNER'S APPROVAL BEFORE IT BEGINS (0.9.1, ADR 0069): what the approval is bound to, whether it may
// still begin when the approval is presented, and what becomes of it -- begun in the transaction that spends the approval, or
// over, with why. An approval lets one piece of work begin: what the work then does is decided as it does it.
import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { ApiError } from "../../../common/errors.js";
import type { ApprovalRecord } from "../../../infra/governance/stores.js";
import { ApprovalService, type ExecutionResult, type Executor } from "../../../modules/governance/approvals.service.js";
import { OfficeGovernance } from "../../shared/application/commands.js";
import { DomainError } from "../../shared/domain.js";
import { EventDispatcher } from "../../shared/infrastructure/consumers.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { NOTHING_AGAINST } from "../../work/application/missions.service.js";
import { covers } from "../domain/responsibility.js";
import { reasonOf, REASONS } from "../domain/reasons.js";
import { OccurrencesRepository } from "../infrastructure/occurrences.repository.js";
import { AutonomyProfilesRepository } from "../infrastructure/profiles.repository.js";
import { ResponsibilitiesRepository } from "../infrastructure/responsibilities.repository.js";
import { OpenFindings } from "./open-findings.js";
import { ResponsibilityViews } from "./responsibility-views.js";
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
    await this.profiles.get(orbitId, seen.o.employeeId, true);
    const r = await this.responsibilities.get(orbitId, seen.o.responsibilityId, true);
    const s = await this.waiting(approval, true);
    if (r === null || s === null) return NOT_WAITING;
    const yes = s.o.authorizationId === null ? null : await this.responsibilities.authorizationOf(orbitId, s.o.authorizationId);
    if (!covers(yes, r.digest, this.clock.now().getTime())) return "the yes it rests on holds no more";
    const barred = await this.starts.barred(orbitId, r, s.e, await this.views.started(orbitId, r.id));
    if (barred !== null) return clause(barred.message);
    const d = await this.starts.decide(s);
    return d.verdict === "deny" ? `the account's policy in effect denies it now (decision ${d.decisionId})` : null;
  }

  async commitInConsume(approval: ApprovalRecord): Promise<ExecutionResult> {
    const orbitId = approval.accountId;
    const s = await this.waiting(approval, true);
    if (s === null) return { ok: false, outcome: NOT_WAITING };
    const since = { orbitId, by: { kind: "person" as const, id: approval.decidedBy ?? "" }, at: this.clock.now().toISOString() };
    const made = await this.made(s);
    if ("missionId" in made) await this.occurrences.step(orbitId, s.o, "LINKED", "system", { decision: "CREATE_NEW_WORK", reason: reasonOf("started"), missionId: made.missionId, began: true }, since.at, { by: since.by });
    else await this.findings.over(since, s.o, "NO_ACTION", reasonOf("start_failed", `${REASONS.start_failed} ${made.why}`));
    await this.outbox.touched(orbitId, ["autonomy"]);
    return "missionId" in made ? { ok: true, outcome: `mission ${made.missionId} begun` } : { ok: false, outcome: `it could not be begun: ${made.why}` };
  }

  // What the office refuses is its answer; anything else is no answer.
  private async made(s: Start): Promise<{ missionId: string } | { why: string }> {
    try {
      return { missionId: await this.starts.make(s, NOTHING_AGAINST) };
    } catch (err) {
      if (err instanceof DomainError || err instanceof ApiError) return { why: err.message };
      throw err;
    }
  }

  // The approval ended without its work begun: so did the work.
  private async ended(orbitId: string, approvalId: string, why: (typeof ENDED)[keyof typeof ENDED], by: string): Promise<void> {
    const o = await this.occurrences.ofApproval(orbitId, approvalId, true);
    if (o === null) return;
    await this.findings.over({ orbitId, by: { kind: why === "declined" ? "person" : "system", id: by }, at: this.clock.now().toISOString() }, o, "NO_ACTION", reasonOf(why));
    await this.outbox.touched(orbitId, ["autonomy"]);
  }

  // What waits for this approval, as its responsibility said it then (null: nothing does any more).
  private async waiting(approval: ApprovalRecord, hold = false): Promise<Start | null> {
    const orbitId = approval.accountId;
    const o = await this.occurrences.ofApproval(orbitId, approval.id, hold);
    const said = o === null ? null : await this.responsibilities.revision(orbitId, o.responsibilityId, o.revision);
    if (o === null || said === null) return null;
    return { orbitId, o, e: await this.views.employee(orbitId, o.employeeId), document: said.document, repositories: await this.starts.repositories(orbitId, said.document) };
  }
}
