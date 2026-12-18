// HOW A DELIVERY IS DECIDED, AND HOW IT ENDS (0.8.2) -- the one place that moves a delivery, whoever asks: a mission's
// completion, the job that sends it, the owner's approval, a person's word.
//
// DECIDED, by its route, as Orbit Web's own delivery task (a system principal, never a person or an employee) -- and the
// account's policy records each decision:
//
//   inbox     a person of the account by that verified address, and `notification.send` (recipient, digest): allowed --
//             the result is put in their Needs me, that item its receipt (SENT); denied -- FAILED; asking for an approval
//             (an action no approval is ever asked for) -- left to a person (PENDING_CHANNEL). No such person: the same;
//   external  a schedule's outside recipient: nothing here delivers to it (PENDING_CHANNEL) -- a person delivers it
//             themselves and says so, or names a destination instead;
//   webhook,  first what it stands on as it is NOW -- its destination enabled and still at the revision it was decided
//   email     for (a mailbox connected whose sign-in may send), the result still the mission's accepted one -- else FAILED;
//             then `delivery.send` (the delivery, its destination and revision, whom, how, the result's digest, the
//             digest of exactly what is sent): allowed -- READY, and a job of its own sends it; asking for an approval --
//             AWAITING_APPROVAL (Governance → Approvals: the approval binds all of that); denied -- FAILED.
//
// ENDED -- written only on the version it was read at; an end recorded in the account's audit (`delivery.settled`); one
// that waits for a person (PENDING_CHANNEL, FAILED, NEEDS_RECONCILIATION) put in their Needs me, and that item closed
// when it moves on. Delivered and accepted stay two states: a delivery that fails leaves the mission accepted.
import { Inject, Injectable } from "@nestjs/common";
import type { DeliveryState } from "@orbit-web/contracts";
import { fingerprintOf } from "@orbit-web/governance-core";
import { sha256 } from "../../../infra/governance/stores.js";
import { labelOf, systemContext, type GovernanceContext } from "../../../modules/auth/principal.js";
import { ApprovalService } from "../../../modules/governance/approvals.service.js";
import { AuditService } from "../../../modules/governance/audit.service.js";
import { PolicyService } from "../../../modules/governance/policy.service.js";
import { systemActor } from "../../shared/application/commands.js";
import { JobQueue } from "../../shared/infrastructure/jobs.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { DecisionRepository } from "../../work/infrastructure/decisions.js";
import { mailOfPayload } from "../domain/payload.js";
import { DeliveryRepository, type DeliveryChange, type DeliveryRecord, type DestinationStanding } from "../infrastructure/deliveries.repository.js";
import { DELIVERY_MAIL, type DeliveryMail } from "./delivery-mail.port.js";

export const SEND_JOB = "delivery.send";
export const SEND_ACTION = "delivery.send";
const INBOX_ACTION = "notification.send";
export const ENVIRONMENT = "local";

// The states that wait for a person: each has an item in Needs me while it lasts.
const ASKS_A_PERSON: ReadonlySet<DeliveryState> = new Set(["PENDING_CHANNEL", "FAILED", "NEEDS_RECONCILIATION"]);
// The states recorded as how Orbit Web settled a delivery (or a person called it off).
const SETTLED: ReadonlySet<DeliveryState> = new Set(["SENT", "ACCEPTED_BY_PROVIDER", "PENDING_CHANNEL", "FAILED", "NEEDS_RECONCILIATION", "CANCELLED"]);

const ASKED = "The account's policy asks its owner to approve it before it is sent (Governance → Approvals).";
// When the very same send was approved already (an approval granted and not yet carried out -- its delivery called off
// while it waited, say, and now sent again as it was): it goes once a person carries that approval out.
const APPROVED = "The account's owner approved exactly this already: it is sent once that approval is carried out (Governance → Approvals).";

export const NO_CHANNEL = "Nothing in Orbit Web delivers to a schedule's outside recipient: deliver it yourself, then mark it delivered -- or have a template deliver its missions' results to a destination.";

// What started a decision: its thread, and the record that caused it.
export interface Cause {
  correlationId: string;
  causationId: string | null;
}

// Why a delivery may no longer go as it was decided (null: it may), with what it stands on when it may.
export type Standing = { ok: DestinationStanding } | { why: string };

// What `delivery.send` is decided on, and an approval of it binds: the delivery (its id: two deliveries are two
// approvals), its destination and the revision it was decided for, whom it goes to and how, the accepted result's digest
// and the digest of exactly what is sent.
export const sendParams = (d: DeliveryRecord): Record<string, string | number | null> => ({
  deliveryId: d.id,
  destination: d.destinationId,
  destinationRevision: d.destinationRevision,
  recipient: d.recipient,
  operation: d.route === "email" ? "email.send" : "webhook.post",
  artifactDigest: d.digest,
  payloadDigest: d.payloadDigest,
});

export const sendResourceOf = (d: DeliveryRecord): string => `delivery:${d.destinationId ?? d.route}/${d.id}`;

const clipped = (v: string, max: number): string => (v.length <= max ? v : `${v.slice(0, max - 1)}…`);

// What the owner reads an approval by: what is delivered where -- a webhook by its address's origin, never the address.
function summaryOf(d: DeliveryRecord, x: DestinationStanding): string {
  const what = `the accepted result of "${clipped(d.missionTitle, 80)}"`;
  if (d.route === "webhook") return clipped(`Deliver ${what} to the webhook "${clipped(x.name, 60)}" (${x.origin ?? "its address"}).`, 300);
  const whom = `${x.recipients.slice(0, 3).join(", ")}${x.recipients.length > 3 ? ` and ${x.recipients.length - 3} more` : ""}`;
  return clipped(`Mail ${what} to ${whom} from ${x.connection?.mailbox ?? "a connected mailbox"} (destination "${clipped(x.name, 60)}").`, 300);
}

// Whom a Needs-me item says it goes to.
const whomOf = (d: DeliveryRecord): string => (d.destinationId === null ? d.recipient : `"${d.destinationName ?? "a destination"}" (${d.recipient})`);

// What closes a delivery's Needs-me item when it moves on: how, and in words.
const CLOSED_AS: Partial<Record<DeliveryState, { state: "resolved" | "withdrawn"; words: string }>> = {
  SENT: { state: "resolved", words: "delivered" },
  ACCEPTED_BY_PROVIDER: { state: "resolved", words: "its mailbox's provider took it to send" },
  CANCELLED: { state: "withdrawn", words: "cancelled" },
};

@Injectable()
export class DeliveryEngine {
  constructor(
    @Inject(DeliveryRepository) private readonly deliveries: DeliveryRepository,
    @Inject(PolicyService) private readonly policy: PolicyService,
    @Inject(ApprovalService) private readonly approvals: ApprovalService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(DecisionRepository) private readonly decisions: DecisionRepository,
    @Inject(DELIVERY_MAIL) private readonly mail: DeliveryMail,
  ) {}

  // A delivery decided, by its route (the caller holds the account's audit chain, then the delivery).
  async decide(orbitId: string, d: DeliveryRecord, cause: Cause, at: string): Promise<DeliveryRecord | null> {
    if (d.route === "external") return this.moved(orbitId, d, { state: "PENDING_CHANNEL", detail: NO_CHANNEL, sendJob: null, nextAttemptAt: null }, at);
    if (d.route === "inbox") return this.decideInbox(orbitId, d, cause, at);
    return this.decideSend(orbitId, d, cause, at);
  }

  // What a delivery stands on now: its destination enabled, at the revision it was decided for (an inbox destination's
  // still naming its address; an email destination's mailbox connected, its sign-in able to send) -- and the result it
  // delivers still the mission's accepted one, with the digest it was decided for. `hold`: the destination is held.
  async standing(orbitId: string, d: DeliveryRecord, hold: boolean): Promise<Standing> {
    if (d.destinationId === null || d.destinationRevision === null) return { why: "it names no destination" };
    const x = await this.deliveries.destinationFor(orbitId, d.destinationId, d.destinationRevision, hold);
    if (x === null) return { why: "its destination is not there" };
    if (x.state !== "enabled") return { why: `its destination "${x.name}" is ${x.state === "disabled" ? "turned off" : "retired"}` };
    if (x.currentRevision !== d.destinationRevision) return { why: `its destination "${x.name}" changed since it was decided (revision ${d.destinationRevision}, now ${x.currentRevision}) -- send it again to deliver it where the destination delivers now` };
    if (d.route === "inbox" && !x.addresses.includes(d.recipient.toLowerCase())) return { why: `its destination "${x.name}" no longer names ${d.recipient}` };
    if (d.route === "email") {
      const c = x.connection;
      if (c === null || c.state === "disconnected") return { why: "its destination's mailbox is disconnected" };
      if (c.state !== "connected") return { why: `its destination's mailbox ${c.mailbox} waits for a person of the account to sign in to it again` };
      if (!c.canSend) return { why: `its destination's mailbox ${c.mailbox} is signed in without leave to send` };
    }
    if (!(await this.deliveries.stillAccepted(orbitId, d.missionId, d.handoffId, d.digest))) return { why: "the result it delivers is no longer the mission's accepted one" };
    return { ok: x };
  }

  // A delivery let go: READY, with the job that sends it named on it -- the one job that may act on it now.
  async queued(orbitId: string, d: DeliveryRecord, change: DeliveryChange, at: string): Promise<DeliveryRecord | null> {
    const job = `${d.id}:v${d.version + 1}`;
    const next = await this.moved(orbitId, d, { ...change, state: "READY", sendJob: job, nextAttemptAt: null, sendingSince: null, detail: null }, at);
    if (next !== null) await this.jobs.enqueue(orbitId, SEND_JOB, job, { deliveryId: d.id });
    return next;
  }

  // A delivery moved -- only as it was read (null: it changed meanwhile, and nothing was written). How it settled is
  // recorded (as Orbit Web, or as the person whose command it is: `by`), and Needs me told.
  async moved(orbitId: string, d: DeliveryRecord, change: DeliveryChange & { state: DeliveryState }, at: string, by?: GovernanceContext): Promise<DeliveryRecord | null> {
    if (!(await this.deliveries.write(orbitId, d, change, at))) return null;
    const next: DeliveryRecord = { ...d, ...change, version: d.version + 1, updatedAt: at };
    if (SETTLED.has(change.state) && change.state !== d.state) {
      await this.audit.record(by ?? systemContext("orbit-web", orbitId), {
        type: "delivery.settled",
        outcome: change.state,
        data: { deliveryId: d.id, missionId: d.missionId, destinationId: d.destinationId, route: d.route, state: change.state, attempts: next.attempts, cause: clipped(next.detail ?? next.receipt ?? change.state, 300) },
      });
    }
    await this.toldNeedsMe(orbitId, d, next, by);
    await this.outbox.touched(orbitId, ["missions", "inbox", "automation"], d.missionId);
    return next;
  }

  // ---- by route --------------------------------------------------------------------------------------------------------

  private async decideInbox(orbitId: string, d: DeliveryRecord, cause: Cause, at: string): Promise<DeliveryRecord | null> {
    if (d.destinationId !== null) {
      const st = await this.standing(orbitId, d, true);
      if ("why" in st) return this.moved(orbitId, d, { state: "FAILED", detail: `Not delivered: ${st.why}.`, sendJob: null, nextAttemptAt: null }, at);
    }
    const userId = await this.deliveries.personOf(orbitId, d.recipient);
    if (userId === null) return this.moved(orbitId, d, { state: "PENDING_CHANNEL", detail: `No person of this account has the verified email ${d.recipient}: deliver it yourself, then mark it delivered.`, sendJob: null, nextAttemptAt: null }, at);
    const actor = systemActor(orbitId, "delivery", cause.correlationId, cause.causationId);
    const v = await this.policy.decide(actor.governance, { action: INBOX_ACTION, resource: `mission:${d.missionId}`, environment: ENVIRONMENT, scope: "ACCOUNT", params: { recipient: d.recipient.toLowerCase(), digest: d.digest } });
    if (v.verdict === "deny") return this.moved(orbitId, d, { state: "FAILED", decisionId: v.decisionId, detail: `Not delivered: the account's policy in effect does not let it be put in ${d.recipient}'s Needs me (${v.reasonCodes.join(", ") || "deny"}; decision ${v.decisionId}).`, sendJob: null, nextAttemptAt: null }, at);
    if (v.verdict !== "allow") return this.moved(orbitId, d, { state: "PENDING_CHANNEL", decisionId: v.decisionId, detail: `The account's policy asks a person to deliver it (decision ${v.decisionId}): deliver it yourself, then mark it delivered.`, sendJob: null, nextAttemptAt: null }, at);
    await this.decisions.open({ orbitId, kind: "report", missionId: d.missionId, assignmentId: null, title: `Report: ${d.missionTitle}`, reason: `Delivered to ${d.recipient}. Open the mission to read it.`, waiting: d.recipient, deadline: null, pin: { assignmentVersion: null, handoffDigest: d.digest, deliveryId: d.id }, dedupKey: `report:${d.handoffId}:${d.recipient.toLowerCase()}` });
    const attempt = d.attempts + 1;
    await this.deliveries.attemptStarted(orbitId, d.id, attempt, at);
    await this.deliveries.attemptEnded(orbitId, d.id, attempt, { state: "succeeded", httpStatus: null, outcome: "put in their Needs me" }, at);
    return this.moved(orbitId, d, { state: "SENT", attempts: attempt, decisionId: v.decisionId, receipt: `inbox:${userId}:${at}`, detail: null, sendJob: null, nextAttemptAt: null }, at);
  }

  private async decideSend(orbitId: string, d: DeliveryRecord, cause: Cause, at: string): Promise<DeliveryRecord | null> {
    const st = await this.standing(orbitId, d, true);
    if ("why" in st) return this.failed(orbitId, d, `Not sent: ${st.why}.`, at);
    const unwritable = this.unwritable(d, st.ok);
    if (unwritable !== null) return this.failed(orbitId, d, `Not sent: ${unwritable}.`, at);
    const policy = await this.policyOn(orbitId, d, st.ok, cause, at);
    return "go" in policy ? this.queued(orbitId, d, { decisionId: policy.go, approvalId: null }, at) : policy.ended;
  }

  // The account's policy on sending a delivery as it stands, decided (recorded) as Orbit Web's delivery task: allowed --
  // or asking for an approval already spent on exactly it -- it goes (`go`: that decision); asking for one, the owner is
  // asked (AWAITING_APPROVAL); denied, it ends (FAILED). `ended`: what it became then.
  async policyOn(orbitId: string, d: DeliveryRecord, x: DestinationStanding, cause: Cause, at: string): Promise<{ go: string } | { ended: DeliveryRecord | null }> {
    const actor = systemActor(orbitId, "delivery", cause.correlationId, cause.causationId);
    const params = sendParams(d);
    const v = await this.policy.decide(actor.governance, { action: SEND_ACTION, resource: sendResourceOf(d), environment: ENVIRONMENT, scope: "ACCOUNT", params });
    if (v.verdict === "deny") return { ended: await this.failed(orbitId, d, `Not sent: the account's policy in effect does not let it be delivered (${v.reasonCodes.join(", ") || "deny"}; decision ${v.decisionId}).`, at, v.decisionId) };
    if (v.verdict === "allow" || d.approvalId !== null) return { go: v.decisionId };
    const fingerprint = v.fingerprint ?? fingerprintOf(SEND_ACTION, ENVIRONMENT, params, sha256);
    const approval = await this.approvals.request(actor.governance, { action: SEND_ACTION, environment: ENVIRONMENT, fingerprint, params, summary: summaryOf(d, x), decisionId: v.decisionId, workspaceId: null, agentId: null, runId: null, change: null });
    const asked = approval.state === "granted" ? APPROVED : d.state === "PENDING" ? ASKED : `${ASKED} It asks now: it did not when it was let go.`;
    return { ended: await this.moved(orbitId, d, { state: "AWAITING_APPROVAL", approvalId: approval.id, decisionId: v.decisionId, detail: asked, sendJob: null, nextAttemptAt: null }, at) };
  }

  // A delivery that does not go, and why (a person sends it again, or marks it delivered).
  failed(orbitId: string, d: DeliveryRecord, detail: string, at: string, decisionId?: string): Promise<DeliveryRecord | null> {
    return this.moved(orbitId, d, { state: "FAILED", detail, ...(decisionId !== undefined ? { decisionId } : {}), sendJob: null, nextAttemptAt: null, sendingSince: null }, at);
  }

  // Why what a delivery keeps could never be sent as it is (null: it can be).
  unwritable(d: DeliveryRecord, x: DestinationStanding): string | null {
    if (d.payload === null) return "what it sends is no longer kept";
    if (d.route !== "email") return null;
    const m = mailOfPayload(d.payload);
    if (m === null) return "what it keeps is not a mail";
    if (x.connection === null || d.messageId === null) return "its destination names no mailbox";
    return this.mail.problemOf({ deliveryId: d.id, messageId: d.messageId, mailbox: x.connection.mailbox, to: x.recipients, subject: m.subject, text: m.text });
  }

  // ---- Needs me ----------------------------------------------------------------------------------------------------------

  private async toldNeedsMe(orbitId: string, was: DeliveryRecord, now: DeliveryRecord, by: GovernanceContext | undefined): Promise<void> {
    if (ASKS_A_PERSON.has(now.state)) {
      await this.decisions.open({ orbitId, kind: "delivery_channel", missionId: now.missionId, assignmentId: null, title: `Deliver: ${now.missionTitle}`, reason: `${whomOf(now)}: ${now.detail ?? now.state}`, waiting: null, deadline: null, pin: { assignmentVersion: null, handoffDigest: now.digest, deliveryId: now.id }, dedupKey: `delivery:${now.id}` });
      return;
    }
    if (!ASKS_A_PERSON.has(was.state)) return;
    const closed = CLOSED_AS[now.state] ?? { state: "resolved" as const, words: "sent again" };
    await this.decisions.close(orbitId, `delivery:${now.id}`, closed.state, closed.words, by === undefined ? null : labelOf(by.principal));
  }
}
