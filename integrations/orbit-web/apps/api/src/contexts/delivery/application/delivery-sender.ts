// HOW A DELIVERY GOES OUT (0.8.2): the job that sends one, the owner's approval of one, and how one that waited on an
// approval ends without it.
//
// A delivery let go (READY) is sent by the one job its row names (`send_job`). In a transaction of its own it is checked
// again -- what it stands on as it is now, and the account's policy, decided again (an approval spent on exactly it is
// not asked for again; a policy that now asks for one asks the owner; one that now refuses ends it) -- and its try is
// written (`SENDING`, an attempt `sending`) BEFORE the receiver is asked, outside any transaction. Only the try that
// wrote it settles it, in a third transaction:
//
//   SENT                  a webhook's 2xx: the receiver's own receipt;
//   ACCEPTED_BY_PROVIDER  a mailbox's provider took the mail to send -- never "delivered": nothing says anyone got it;
//   RETRY_WAIT            nothing was taken and it may be tried again: the same job, later (its last try fails instead);
//   FAILED                nothing was taken, and trying again would not change that -- or it no longer stands;
//   NEEDS_RECONCILIATION  it may have arrived and no answer said so: never sent again by Orbit Web itself -- a person asks
//                         the receiver, then marks it delivered or sends it again.
//
// A try found unsettled -- it outran its job's deadline, or Orbit Web stopped -- may have arrived as well: the same.
//
// The owner's approval binds the delivery exactly (its id, its destination and revision, whom, how, the result's digest
// and the digest of exactly what is sent): when it is spent the delivery is checked again as the delivery task would
// check it, and let go in the transaction that spends it. A rejected approval cancels the delivery that waited on it; one
// that ran out of time, or whose letting go failed, fails it.
import { Inject, Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { DELIVERY_EVENT_TYPE, DELIVERY_HEADERS, isWorkforceId } from "@orbit-web/contracts";
import { fingerprintOf } from "@orbit-web/governance-core";
import { Db } from "../../../infra/db/db.js";
import { sha256, type ApprovalRecord } from "../../../infra/governance/stores.js";
import { SecretBox, SecretBoxError } from "../../../infra/security/secret-box.js";
import { ApprovalService, type ExecutionResult, type Executor } from "../../../modules/governance/approvals.service.js";
import { AuditService } from "../../../modules/governance/audit.service.js";
import { PolicyService } from "../../../modules/governance/policy.service.js";
import { systemActor } from "../../shared/application/commands.js";
import { EventDispatcher } from "../../shared/infrastructure/consumers.js";
import { backoffMs, JobQueue, type JobOutcome, type JobRecord } from "../../shared/infrastructure/jobs.js";
import { signatureHeader, signatureOf, signedPrefix } from "../../shared/infrastructure/orbit-signature.js";
import { mailOfPayload } from "../domain/payload.js";
import { lastTry, webhookAnswered, webhookUnanswered, type Settlement } from "../domain/settlement.js";
import { DeliveryRepository, type DeliveryChange, type DeliveryRecord, type DestinationStanding } from "../infrastructure/deliveries.repository.js";
import { destinationSecretBinding, webhookUrlBinding } from "../infrastructure/destination-secrets.js";
import { DELIVERY_MAIL, type DeliveryMail, type DeliveryMailAnswer, type DeliveryMailRequest } from "./delivery-mail.port.js";
import { DeliveryEngine, ENVIRONMENT, SEND_ACTION, SEND_JOB, sendParams, sendResourceOf } from "./delivery-engine.js";
import { WEBHOOK_TRANSPORT, type WebhookAnswer, type WebhookPost, type WebhookTransport } from "./webhook-transport.port.js";

// The longest one try may take, waiting for a mailbox's turn included; a webhook's answer is waited for this long.
const DEADLINE_MS = 180_000;
export const WEBHOOK_TIMEOUT_MS = 30_000;

const brief = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 300);

// A try nobody settled, its job dead since: it may have gone out.
const unsettled = (why: string): string =>
  `Orbit Web may have sent it, and its try ended before it was settled (${why}): it may have arrived. Orbit Web never sends it again by itself -- ask the receiver, then mark it delivered, or send it again.`;

// A try nobody settled -- it outran its deadline, or Orbit Web stopped -- found by the next.
const RECLAIMED =
  "Orbit Web sent it and stopped before it heard the answer (its try ran out of time, or Orbit Web stopped): it may have arrived. Orbit Web never sends it again by itself -- ask the receiver, then mark it delivered, or send it again.";

// What an approval that ended without being spent does to the delivery that waited on it.
const APPROVAL_ENDS = new Map<string, DeliveryChange & { state: "CANCELLED" | "FAILED" }>([
  ["rejected", { state: "CANCELLED", detail: "The account's owner did not approve it." }],
  ["expired", { state: "FAILED", detail: "Nobody approved it in time: send it again to ask again." }],
  ["failed", { state: "FAILED", detail: "It was approved, but by then it could not be let go as it stood: send it again to ask again." }],
]);

// A try about to be made: the delivery as it was written `SENDING`, what it stands on, and the request itself.
type Prepared = { d: DeliveryRecord; x: DestinationStanding } & ({ route: "webhook"; post: WebhookPost } | { route: "email"; mail: DeliveryMailRequest });
// What the try heard.
type Heard = { route: "webhook"; answer: WebhookAnswer } | { route: "email"; answer: DeliveryMailAnswer };

// A mail's answer, other than taken, as a try's end.
function mailSettlement(a: Exclude<DeliveryMailAnswer, { kind: "accepted" }>): Settlement {
  if (a.kind === "later") return { state: "RETRY_WAIT", detail: a.reason, waitMs: a.waitMs, httpStatus: null };
  if (a.kind === "failed") return { state: "FAILED", detail: a.reason, httpStatus: null };
  return { state: "NEEDS_RECONCILIATION", detail: a.reason, httpStatus: null };
}

// How a try's own row ends, by how the delivery settled.
const attemptState = (s: Settlement["state"]): "succeeded" | "failed" | "unknown" => (s === "SENT" ? "succeeded" : s === "NEEDS_RECONCILIATION" ? "unknown" : "failed");

@Injectable()
export class DeliverySender implements OnModuleInit, Executor {
  private readonly logger = new Logger("DeliverySender");

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(DeliveryRepository) private readonly deliveries: DeliveryRepository,
    @Inject(DeliveryEngine) private readonly engine: DeliveryEngine,
    @Inject(PolicyService) private readonly policy: PolicyService,
    @Inject(ApprovalService) private readonly approvals: ApprovalService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(EventDispatcher) private readonly dispatcher: EventDispatcher,
    @Inject(SecretBox) private readonly box: SecretBox,
    @Inject(WEBHOOK_TRANSPORT) private readonly transport: WebhookTransport,
    @Inject(DELIVERY_MAIL) private readonly mail: DeliveryMail,
  ) {}

  onModuleInit(): void {
    this.jobs.register({ kind: SEND_JOB, deadlineMs: DEADLINE_MS, handle: (job) => this.sendJob(job), dead: (job, why) => this.abandoned(job, why) });
    this.approvals.registerExecutor(SEND_ACTION, this);
    // A delivery waiting for an approval that was rejected, ran out of time, or whose letting go failed: it ends so.
    this.dispatcher.register({
      id: "delivery.approvals",
      types: ["ApprovalSettled"],
      handle: async (e) => {
        if (e.payload.action !== SEND_ACTION) return;
        await this.approvalEnded(e.accountId, String(e.payload.approvalId), String(e.payload.state));
      },
    });
  }

  // ---- the try (a job) -------------------------------------------------------------------------------------------------

  private async sendJob(job: JobRecord): Promise<JobOutcome> {
    const orbitId = job.accountId;
    const id = job.payload.deliveryId;
    if (typeof id !== "string" || !isWorkforceId(id)) return undefined;
    const prepared = await this.db.tx(() => this.handOver(orbitId, id, job));
    if (prepared === null) return undefined;
    const heard = await this.tried(orbitId, prepared);
    return this.db.tx(() => this.settle(orbitId, prepared, heard));
  }

  // The delivery, still let go and still this job's, checked again and written `SENDING` -- its try with it -- before its
  // receiver is asked. Null: nothing is sent (it ended, waits for an approval, or is not this job's to send).
  private async handOver(orbitId: string, id: string, job: JobRecord): Promise<Prepared | null> {
    await this.audit.holdChain(orbitId);
    const d = await this.deliveries.get(orbitId, id, true);
    if (d === null || d.sendJob !== job.dedupKey) return null;
    const at = new Date().toISOString();
    if (d.state === "SENDING") {
      await this.deliveries.attemptEnded(orbitId, d.id, d.attempts, { state: "unknown", httpStatus: null, outcome: "Orbit Web stopped before it heard the answer" }, at);
      await this.engine.moved(orbitId, d, { state: "NEEDS_RECONCILIATION", detail: RECLAIMED, sendingSince: null, sendJob: null, nextAttemptAt: null }, at);
      return null;
    }
    if (d.state !== "READY" && d.state !== "RETRY_WAIT") return null;
    if (d.attempts >= d.attemptLimit) return this.none(this.engine.failed(orbitId, d, `Not delivered in ${d.attempts} tries.`, at));
    const st = await this.engine.standing(orbitId, d, true);
    if ("why" in st) return this.none(this.engine.failed(orbitId, d, `Not sent: ${st.why}.`, at));
    const unwritable = this.engine.unwritable(d, st.ok);
    if (unwritable !== null) return this.none(this.engine.failed(orbitId, d, `Not sent: ${unwritable}.`, at));
    const policy = await this.engine.policyOn(orbitId, d, st.ok, { correlationId: `delivery:${d.id}`, causationId: job.id }, at);
    if (!("go" in policy)) return null;
    const attempt = d.attempts + 1;
    const request = await this.requestOf(orbitId, d, st.ok, attempt, at);
    if (typeof request === "string") return this.none(this.engine.failed(orbitId, d, `Not sent: ${request}.`, at, policy.go));
    const sending = await this.engine.moved(orbitId, d, { state: "SENDING", attempts: attempt, sendingSince: at, decisionId: policy.go, nextAttemptAt: null, detail: null }, at);
    if (sending === null) return null;
    await this.deliveries.attemptStarted(orbitId, d.id, attempt, at);
    return { d: sending, x: st.ok, ...request };
  }

  // The job sending it died (its last try failed, or Orbit Web stopped during it): the delivery is left to a person, never
  // to wait for a try that will not come -- one it may have sent waits for them to say what became of it, one it never
  // sent fails, saying why.
  private async abandoned(job: JobRecord, why: string): Promise<void> {
    const orbitId = job.accountId;
    const id = job.payload.deliveryId;
    if (typeof id !== "string" || !isWorkforceId(id)) return;
    await this.audit.holdChain(orbitId);
    const d = await this.deliveries.get(orbitId, id, true);
    if (d === null || d.sendJob !== job.dedupKey) return;
    const at = new Date().toISOString();
    const cause = brief(why).slice(0, 200);
    if (d.state === "SENDING") {
      await this.deliveries.attemptEnded(orbitId, d.id, d.attempts, { state: "unknown", httpStatus: null, outcome: `its job died before its answer was settled: ${cause}` }, at);
      await this.engine.moved(orbitId, d, { state: "NEEDS_RECONCILIATION", detail: unsettled(cause), sendingSince: null, sendJob: null, nextAttemptAt: null }, at);
      return;
    }
    if (d.state === "READY" || d.state === "RETRY_WAIT") await this.engine.failed(orbitId, d, `Not sent: the job that sends it stopped after its last try (${cause}). Send it again, or cancel it.`, at);
  }

  private async none(ended: Promise<unknown>): Promise<null> {
    await ended;
    return null;
  }

  // What this try sends, as its receiver is asked (a string: why it cannot be sent at all).
  private async requestOf(orbitId: string, d: DeliveryRecord, x: DestinationStanding, attempt: number, at: string): Promise<{ route: "webhook"; post: WebhookPost } | { route: "email"; mail: DeliveryMailRequest } | string> {
    if (d.payload === null || d.destinationId === null) return "what it sends is no longer kept";
    if (d.route === "email") {
      const m = mailOfPayload(d.payload);
      if (m === null || x.connectionId === null || x.connection === null || d.messageId === null) return "what it keeps is not a mail";
      return { route: "email", mail: { orbitId, connectionId: x.connectionId, deliveryId: d.id, mailbox: x.connection.mailbox, messageId: d.messageId, to: x.recipients, subject: m.subject, text: m.text, date: new Date(at), attempt } };
    }
    if (d.route !== "webhook") return `a ${d.route} delivery is never sent by a job`;
    const post = this.webhookPost(orbitId, d.destinationId, d, x, await this.deliveries.depthOf(orbitId, d.missionId), Date.parse(at));
    return typeof post === "string" ? post : { route: "webhook", post };
  }

  // A webhook's POST: its address opened from its seal for this try alone, and what it sends signed by the destination's
  // secret -- and by the one it replaced, while that one still signs beside it -- with the headers a receiver reads.
  private webhookPost(orbitId: string, destinationId: string, d: DeliveryRecord, x: DestinationStanding, missionDepth: number, now: number): WebhookPost | string {
    if (x.urlSealed === null || x.secretSealed === null || d.payload === null) return "its destination keeps no address or no signing secret";
    let url: string;
    const secrets: string[] = [];
    try {
      url = this.box.open(x.urlSealed, webhookUrlBinding(orbitId, destinationId, x.revision));
      secrets.push(this.box.open(x.secretSealed, destinationSecretBinding(orbitId, destinationId)));
      if (x.previousSecretSealed !== null && x.previousSecretUntil !== null && Date.parse(x.previousSecretUntil) > now) secrets.push(this.box.open(x.previousSecretSealed, destinationSecretBinding(orbitId, destinationId)));
    } catch (err) {
      if (err instanceof SecretBoxError) return `its destination's address or signing secret does not open here (${err.message})`;
      throw err;
    }
    const t = Math.floor(now / 1000);
    // The automated steps behind what the receiver gets: the mission's, and this delivery.
    const depth = String(missionDepth + 1);
    const correlation = `mission:${d.missionId}`;
    const body = Buffer.from(d.payload, "utf8");
    const prefix = signedPrefix(t, [d.id, DELIVERY_EVENT_TYPE, depth, correlation]);
    const headers = {
      [DELIVERY_HEADERS.id]: d.id,
      [DELIVERY_HEADERS.type]: DELIVERY_EVENT_TYPE,
      [DELIVERY_HEADERS.depth]: depth,
      [DELIVERY_HEADERS.correlation]: correlation,
      [DELIVERY_HEADERS.signature]: signatureHeader(
        t,
        secrets.map((s) => signatureOf(s, prefix, body)),
      ),
    };
    return { url, internal: x.internal, headers, body, timeoutMs: WEBHOOK_TIMEOUT_MS };
  }

  // The try itself, outside any transaction. A mail waits for its mailbox's turn, and is checked again once it comes.
  private async tried(orbitId: string, p: Prepared): Promise<Heard> {
    if (p.route === "webhook") {
      try {
        return { route: "webhook", answer: await this.transport.post(p.post) };
      } catch (err) {
        // Not one of the ways out's own answers: where it stopped is not known, so it may have been sent.
        this.logger.warn(`a delivery of account ${orbitId} ended without an answer (${p.d.id}): ${brief(err)}`);
        return { route: "webhook", answer: { kind: "unanswered", problem: "cut_off", sent: true, message: "the try ended without an answer" } };
      }
    }
    try {
      return { route: "email", answer: await this.mail.send(p.mail, () => this.stillStands(orbitId, p.d)) };
    } catch (err) {
      this.logger.warn(`a delivery of account ${orbitId} ended without an answer (${p.d.id}): ${brief(err)}`);
      return { route: "email", answer: { kind: "unknown", reason: RECLAIMED } };
    }
  }

  // Why a mail waiting for its mailbox's turn may no longer go (null: it may): this try is still the delivery's, and it
  // still stands as it is now.
  private async stillStands(orbitId: string, sending: DeliveryRecord): Promise<string | null> {
    const d = await this.deliveries.get(orbitId, sending.id);
    if (d === null || d.state !== "SENDING" || d.attempts !== sending.attempts) return "it was settled meanwhile";
    const st = await this.engine.standing(orbitId, d, false);
    return "why" in st ? st.why : null;
  }

  // What the try heard, settled -- only while the delivery is still as this try left it (`SENDING`, this try's number):
  // one settled meanwhile (this try outran its deadline, and the next found it unsettled) stays as it is.
  private async settle(orbitId: string, p: Prepared, heard: Heard): Promise<JobOutcome> {
    await this.audit.holdChain(orbitId);
    const d = await this.deliveries.get(orbitId, p.d.id, true);
    if (d === null || d.state !== "SENDING" || d.attempts !== p.d.attempts) return undefined;
    const at = new Date().toISOString();
    if (heard.route === "email" && heard.answer.kind === "accepted") {
      const messageId = heard.answer.internetMessageId ?? d.messageId;
      await this.deliveries.attemptEnded(orbitId, d.id, d.attempts, { state: "succeeded", httpStatus: null, outcome: "its mailbox's provider took it to send" }, at);
      const receipt = `${p.x.connection?.mailbox ?? "Its mailbox"}'s provider took it to send at ${at}${messageId === null ? "" : ` (Message-ID ${messageId})`}; nothing says anyone received it.`;
      await this.engine.moved(orbitId, d, { state: "ACCEPTED_BY_PROVIDER", receipt, messageId, detail: null, sendingSince: null, sendJob: null, nextAttemptAt: null }, at);
      return undefined;
    }
    let s = lastTry(heard.route === "webhook" ? this.webhookSettlement(p, heard.answer, d.attempts) : mailSettlement(heard.answer as Exclude<DeliveryMailAnswer, { kind: "accepted" }>), d.attempts, d.attemptLimit);
    // Not taken: one that no longer stands (its destination turned off or changed meanwhile, its mailbox's sign-in lost,
    // its result no longer the accepted one) ends now, not at a next try.
    if (s.state === "RETRY_WAIT") {
      const st = await this.engine.standing(orbitId, d, true);
      if ("why" in st) s = { state: "FAILED", detail: `Not sent: ${st.why}.`, httpStatus: s.httpStatus };
    }
    await this.deliveries.attemptEnded(orbitId, d.id, d.attempts, { state: attemptState(s.state), httpStatus: s.httpStatus, outcome: s.state === "SENT" ? s.receipt : s.detail }, at);
    if (s.state === "RETRY_WAIT") {
      const until = new Date(Date.now() + s.waitMs).toISOString();
      const next = await this.engine.moved(orbitId, d, { state: "RETRY_WAIT", detail: s.detail, nextAttemptAt: until, sendingSince: null }, at);
      return next === null ? undefined : { deferUntil: until };
    }
    const end: DeliveryChange & { state: Settlement["state"] } = s.state === "SENT" ? { state: "SENT", receipt: s.receipt, detail: null } : { state: s.state, detail: s.detail };
    await this.engine.moved(orbitId, d, { ...end, sendingSince: null, sendJob: null, nextAttemptAt: null }, at);
    return undefined;
  }

  private webhookSettlement(p: Prepared, a: WebhookAnswer, attempts: number): Settlement {
    if (a.kind === "unanswered") return webhookUnanswered({ problem: a.problem, sent: a.sent, message: a.message, attempts, backoffMs });
    return webhookAnswered({ status: a.status, retryAfter: a.retryAfter, origin: p.x.origin ?? "The webhook", attempts, now: Date.now(), backoffMs });
  }

  // ---- the owner's approval (the executor of delivery.send) ------------------------------------------------------------

  // The delivery as it stands now, as its approval binds it: the digest of what it sends made again.
  async fingerprintNow(approval: ApprovalRecord): Promise<string> {
    const d = await this.deliveries.byApproval(approval.accountId, approval.id);
    if (d === null) throw new Error("no delivery waits on this approval");
    if (d.state !== "AWAITING_APPROVAL") throw new Error(`the delivery it was asked for is no longer waiting for it (it is ${d.state})`);
    if (d.payload === null) throw new Error("what the delivery sends is no longer kept");
    return fingerprintOf(SEND_ACTION, ENVIRONMENT, sendParams({ ...d, payloadDigest: sha256(d.payload) }), sha256);
  }

  // Whether the approved delivery may still go, as it stands now: still waiting for it, what it stands on as it was
  // decided for, what it sends still writable -- and the account's policy, asked again as Orbit Web's delivery task, not
  // denying it. Null: it may.
  async revalidate(approval: ApprovalRecord): Promise<string | null> {
    const orbitId = approval.accountId;
    await this.audit.holdChain(orbitId);
    const d = await this.deliveries.byApproval(orbitId, approval.id, true);
    if (d === null || d.state !== "AWAITING_APPROVAL") return "the delivery it was asked for is no longer waiting for it";
    const st = await this.engine.standing(orbitId, d, true);
    if ("why" in st) return st.why;
    const unwritable = this.engine.unwritable(d, st.ok);
    if (unwritable !== null) return unwritable;
    const actor = systemActor(orbitId, "delivery", `approval:${approval.id}`, d.id);
    const v = await this.policy.decide(actor.governance, { action: SEND_ACTION, resource: sendResourceOf(d), environment: ENVIRONMENT, scope: "ACCOUNT", params: sendParams(d) });
    return v.verdict === "deny" ? `the account's policy in effect no longer lets it be delivered (decision ${v.decisionId})` : null;
  }

  // In the transaction that spends the approval: the delivery is let go, and the job that sends it queued.
  async commitInConsume(approval: ApprovalRecord): Promise<ExecutionResult> {
    const orbitId = approval.accountId;
    await this.audit.holdChain(orbitId);
    const d = await this.deliveries.byApproval(orbitId, approval.id, true);
    if (d === null || d.state !== "AWAITING_APPROVAL") return { ok: false, outcome: "the delivery it was asked for is no longer waiting for it" };
    const next = await this.engine.queued(orbitId, d, { approvalId: d.approvalId }, new Date().toISOString());
    if (next === null) return { ok: false, outcome: "the delivery changed meanwhile" };
    return { ok: true, outcome: "let go: Orbit Web sends it next" };
  }

  private async approvalEnded(orbitId: string, approvalId: string, state: string): Promise<void> {
    const end = APPROVAL_ENDS.get(state);
    if (end === undefined) return;
    await this.audit.holdChain(orbitId);
    const d = await this.deliveries.byApproval(orbitId, approvalId, true);
    if (d === null || d.state !== "AWAITING_APPROVAL") return;
    await this.engine.moved(orbitId, d, { ...end, sendJob: null, nextAttemptAt: null }, new Date().toISOString());
  }
}
