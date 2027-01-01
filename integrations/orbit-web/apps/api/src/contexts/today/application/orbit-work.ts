// THE WORK OF ORBIT'S OWN THAT WAITS FOR SOMEBODY (Orbit Today, F2). It is read through whoever decides on it, in one
// snapshot, every time it is looked at -- never copied, so there is no second state of it to fall behind, and nothing of
// it is decided here:
//   - what a person owes a decision (Needs me): a result to accept, a question, work that is blocked or can never start, a
//     run or an outside effect to reconcile, a delivery or a publication that needs them -- and, apart, what was delivered
//     to them to read. (A result of the Factory's is theirs once it is what was asked for, or once it is short of that for
//     good: until its provider has checked it, it waits.)
//   - an approval asked of them that still can be given;
//   - a result a LEAD reviews: the lead's to decide, and said so. What a person must do first for it is a decision of its
//     own, and is named on it;
//   - a mail an employee sent, or a message to a Teams chat, whose fate nobody knows: a person says whether it went. (A
//     message is looked for in its chat first: it is theirs to say once that found nothing.)
//
// And, for a while, what of it was settled: the decisions and the approvals that ended, each with how.
//
// Of a company being deleted (0.9.1, ADR 0068) nothing waits and nothing was settled: what is still here is what a chat or a
// research workspace of the person's asked.
import { Inject, Injectable } from "@nestjs/common";
import { isWorkforceId, NOTICE_KINDS, type ApprovalView, type InboxItem, type PendingReview } from "@orbit-web/contracts";
import { Db } from "../../../infra/db/db.js";
import { ApprovalService } from "../../../modules/governance/approvals.service.js";
import { OutboundRepository, type OutboundRecord } from "../../email/infrastructure/outbound.repository.js";
import { DeliveryStanding } from "../../factory/application/delivery-standing.js";
import { TeamsOutboundRepository, type OutboundRecord as TeamsOutboundRecord } from "../../teams/infrastructure/outbound.repository.js";
import { PendingReviewsQueries } from "../../work/application/pending-reviews.queries.js";
import { DecisionRepository } from "../../work/infrastructure/decisions.js";
import { aheadOf, orbitKey, type MissionNamed, type OrbitWork } from "../domain/orbit-work.js";
import { WorkPlacesReader, type WorkPlace } from "../infrastructure/work-places.reader.js";

// How many of each are read: far more than a person can have open, and never without an end.
const LIMIT = 1_000;
// How many of those that ended.
const SETTLED_LIMIT = 200;

export interface OrbitWorkRead {
  work: OrbitWork[];
  // Some kind had more than was read.
  more: boolean;
}

@Injectable()
export class OrbitWorkReader {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(DecisionRepository) private readonly decisions: DecisionRepository,
    @Inject(PendingReviewsQueries) private readonly reviews: PendingReviewsQueries,
    @Inject(ApprovalService) private readonly approvals: ApprovalService,
    @Inject(OutboundRepository) private readonly mail: OutboundRepository,
    @Inject(TeamsOutboundRepository) private readonly messages: TeamsOutboundRepository,
    @Inject(DeliveryStanding) private readonly deliveries: DeliveryStanding,
    @Inject(WorkPlacesReader) private readonly places: WorkPlacesReader,
  ) {}

  waiting(orbitId: string): Promise<OrbitWorkRead> {
    return this.db.snapshot(async () => {
      if (await this.deleted(orbitId)) return this.toApprove(orbitId, true);
      const read = [await this.toDecide(orbitId), await this.toApprove(orbitId), await this.withLeads(orbitId), await this.unknownMail(orbitId), await this.unknownMessages(orbitId)];
      return { work: read.flatMap((r) => r.work), more: read.some((r) => r.more) };
    });
  }

  // What of it ended since then, the last first. What was delivered to be read is not among it: nothing was settled.
  settled(orbitId: string, since: string): Promise<OrbitWork[]> {
    return this.db.snapshot(async () => {
      const approved = await this.approvals.settledSince(orbitId, since, SETTLED_LIMIT);
      if (await this.deleted(orbitId)) return this.asApprovals(orbitId, approved.filter(ofAPerson));
      const decided = (await this.decisions.settledSince(orbitId, since, SETTLED_LIMIT)).filter((d) => !NOTICE_KINDS.includes(d.kind));
      return [...(await this.asDecisions(orbitId, decided)), ...(await this.asApprovals(orbitId, approved))];
    });
  }

  private async deleted(orbitId: string): Promise<boolean> {
    return (await this.db.one("SELECT workforce.company_deleting($1) AS going", [orbitId]))?.going === true;
  }

  private async toDecide(orbitId: string): Promise<OrbitWorkRead> {
    const lists = [await this.decisions.list(orbitId, true, null, LIMIT + 1), await this.decisions.list(orbitId, true, null, LIMIT + 1, "notices")];
    return { work: await this.asDecisions(orbitId, lists.flatMap((l) => l.slice(0, LIMIT))), more: lists.some((l) => l.length > LIMIT) };
  }

  private async asDecisions(orbitId: string, items: readonly InboxItem[]): Promise<OrbitWork[]> {
    const places = await this.places.ofAssignments(orbitId, items.flatMap((d) => d.assignmentId ?? []));
    const missions = await this.places.missions(orbitId, items.map((d) => d.missionId));
    const deliveries = await this.deliveries.ofAssignments(orbitId, items.flatMap((d) => (d.kind === "acceptance" && d.state === "open" ? (d.assignmentId ?? []) : [])));
    const settles = (d: InboxItem): string[] => items.filter((x) => x.kind === "reconciliation" && x.assignmentId === d.assignmentId).map((x) => orbitKey("decision", x.id));
    return items.map((d) => this.decision(d, places.get(d.assignmentId ?? "") ?? null, missions.get(d.missionId) ?? null, d.kind === "acceptance" ? aheadOf(deliveries.get(d.assignmentId ?? ""), settles(d)) : aheadOf(undefined, [])));
  }

  private decision(d: InboxItem, place: WorkPlace | null, mission: MissionNamed | null, ahead: Pick<OrbitWork, "turn" | "needs">): OrbitWork {
    return {
      ...ahead,
      key: orbitKey("decision", d.id),
      kind: "decision",
      type: d.kind,
      title: d.title,
      reason: d.reason,
      mission,
      assignmentId: d.assignmentId,
      waiting: place?.employee ?? null,
      since: d.createdAt,
      dueAt: d.deadline,
      notice: NOTICE_KINDS.includes(d.kind),
      settled: d.state === "open" ? null : { at: d.resolvedAt ?? d.createdAt, how: d.resolution ?? d.state },
    };
  }

  // Those that can still be given: one past its time is no longer asked, and reading it here changes nothing.
  private async toApprove(orbitId: string, aPersonsOnly = false): Promise<OrbitWorkRead> {
    const { approvals, nextCursor } = await this.approvals.page(orbitId, { state: "pending", before: null, limit: LIMIT });
    return { work: await this.asApprovals(orbitId, aPersonsOnly ? approvals.filter(ofAPerson) : approvals), more: nextCursor !== null };
  }

  private async asApprovals(orbitId: string, approvals: readonly ApprovalView[]): Promise<OrbitWork[]> {
    const places = await this.places.ofRuns(orbitId, approvals.flatMap((a) => (isWorkforceId(a.runId) ? [a.runId] : [])));
    return approvals.map((a) => this.approval(a, places.get(a.runId ?? "") ?? null));
  }

  private approval(a: ApprovalView, place: WorkPlace | null): OrbitWork {
    return {
      key: orbitKey("approval", a.id),
      kind: "approval",
      type: a.action,
      title: a.summary,
      reason: null,
      mission: place?.mission ?? null,
      assignmentId: place?.assignmentId ?? null,
      turn: null,
      waiting: place?.employee ?? null,
      needs: [],
      since: a.requestedAt,
      dueAt: a.expiresAt,
      notice: false,
      settled: a.state === "pending" ? null : { at: a.decidedAt ?? a.expiresAt, how: endedAs(a) },
    };
  }

  // A result the person reviews is in Needs me already, as the decision it is.
  private async withLeads(orbitId: string): Promise<OrbitWorkRead> {
    const { reviews, total } = await this.reviews.pending(orbitId);
    const places = await this.places.ofAssignments(orbitId, reviews.map((r) => r.assignmentId));
    return { work: reviews.flatMap((r) => this.review(r, places.get(r.assignmentId) ?? null) ?? []), more: total > reviews.length };
  }

  private review(r: PendingReview, place: WorkPlace | null): OrbitWork | null {
    if (r.reviewer.kind === "owner") return null;
    return {
      key: orbitKey("review", r.assignmentId),
      kind: "review",
      type: r.status.code,
      title: r.title,
      reason: r.status.text,
      mission: place?.mission ?? null,
      assignmentId: r.assignmentId,
      turn: { id: r.reviewer.employeeId, name: r.reviewer.name },
      waiting: { id: r.producer.employeeId, name: r.producer.name },
      needs: r.needsPerson.map((d) => orbitKey("decision", d.itemId)),
      since: r.waitingSince,
      dueAt: place?.deadline ?? null,
      notice: false,
      settled: null,
    };
  }

  private async unknownMail(orbitId: string): Promise<OrbitWorkRead> {
    const lists: OutboundRecord[][] = [];
    for (const state of ["unknown", "needs_reconciliation"] as const) lists.push(await this.mail.page(orbitId, { state, connectionId: null, cursor: null, limit: LIMIT }));
    const mails = lists.flatMap((l) => l.slice(0, LIMIT));
    const missions = await this.places.missions(orbitId, mails.flatMap((m) => m.missionId ?? []));
    return { work: mails.map((m) => this.sent(m, missions.get(m.missionId ?? "") ?? null)), more: lists.some((l) => l.length > LIMIT) };
  }

  private async unknownMessages(orbitId: string): Promise<OrbitWorkRead> {
    const found = await this.messages.unsettled(orbitId, LIMIT + 1);
    const messages = found.slice(0, LIMIT);
    const missions = await this.places.missions(orbitId, messages.flatMap((m) => m.mission?.id ?? []));
    return { work: messages.map((m) => this.written(m, missions.get(m.mission?.id ?? "") ?? null)), more: found.length > LIMIT };
  }

  private written(m: TeamsOutboundRecord, mission: MissionNamed | null): OrbitWork {
    return {
      key: orbitKey("message", m.id),
      kind: "message",
      type: m.state,
      title: m.conversation.name,
      reason: m.reason,
      mission,
      assignmentId: m.assignmentId,
      turn: null,
      waiting: { id: m.employeeId, name: m.employeeName },
      needs: [],
      since: m.handedAt ?? m.updatedAt,
      dueAt: null,
      notice: false,
      settled: null,
    };
  }

  private sent(m: OutboundRecord, mission: MissionNamed | null): OrbitWork {
    return {
      key: orbitKey("email", m.id),
      kind: "email",
      type: m.state,
      title: m.subject,
      reason: m.reason,
      mission,
      assignmentId: m.assignmentId,
      turn: null,
      waiting: { id: m.employeeId, name: m.employeeName },
      needs: [],
      since: m.updatedAt,
      dueAt: null,
      notice: false,
      settled: null,
    };
  }
}

// An approval a chat or a research workspace of the person's asked for; the company's names none.
const ofAPerson = (a: ApprovalView): boolean => a.workspaceId !== null;

// What became of an approval that is not asked for any more, in a word or two.
function endedAs(a: ApprovalView): string {
  if (a.state === "rejected" || a.state === "expired") return a.state;
  return a.result === "failed" ? "approved, but it could not be carried out" : "approved";
}
