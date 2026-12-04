// DELIVERIES (Delivery context, 0.8.2): when a mission is completed -- its owner accepted its root's result -- that result
// is delivered to whom the mission's schedule names and where its template sends its missions' results, and acceptance and
// delivery stay two states. Each delivery is made once, under its key (the hand-in, and whom or where it goes), so a
// completion handled twice delivers once:
//
//   a schedule's recipient     `inbox` -- a person of the account, by their verified address -- or `external`, which
//                              nothing of Orbit Web sends to (a person delivers it and says so);
//   a template's destination   each address of an inbox destination; ONE post to a webhook; ONE mail to all of an email
//                              destination's recipients -- each pinned to the destination's revision in force, with exactly
//                              what it sends written then (its bytes and their digest), so that what an approval binds is
//                              what goes.
//
// How each is decided, sent and ended: delivery-engine.ts and delivery-sender.ts. Here: the deliveries a completion
// makes, what the owner reads of them, and a person's word about one (`resolve`, If-Match: the version they read) --
// recorded with its reason, and only a person's, never a key's, an automation's or an employee's:
//
//   delivered  it reached its receiver some other way: SENT, their word the receipt;
//   resend     it goes again, decided again from the start -- a destination's to the destination as it delivers NOW
//              (its revision in force, what it sends written again), an approval asked again when the policy asks for
//              one -- with as many tries again as a delivery starts with; a schedule's outside address cannot be;
//   cancel     nothing more is done for it (never while a try is under way: what that try did is not known yet).
import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import {
  checkResolveDelivery,
  DELIVERY_ATTESTABLE,
  DELIVERY_CANCELLABLE,
  DELIVERY_CHANNELS,
  DELIVERY_LIMITS,
  DELIVERY_RESENDABLE,
  DELIVERY_STATE_TEXT,
  DELIVERY_STATES,
  isWorkforceId,
  type DeliveryChannel,
  type DeliveryContent,
  type DeliveryDetail,
  type DeliveryPage,
  type DeliveryState,
  type DeliveryView,
  type IntegrationEvent,
  type ResolveDeliveryRequest,
} from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { accepted } from "../../../common/errors.js";
import { sha256 } from "../../../infra/governance/stores.js";
import { AuditService } from "../../../modules/governance/audit.service.js";
import { assertPerson, OfficeGovernance, systemActor, type Actor } from "../../shared/application/commands.js";
import { idFilter, nextCursorOf, pageOf, stateFilter } from "../../shared/application/paging.js";
import { conflictWith, missing, stale } from "../../shared/domain.js";
import { EventDispatcher } from "../../shared/infrastructure/consumers.js";
import { JobQueue } from "../../shared/infrastructure/jobs.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { mailOf, mailOfPayload, mailPayloadOf, webhookBodyOf, type DeliveryFacts } from "../domain/payload.js";
import { DeliveryRepository, viewOf, type DeliveryChange, type DeliveryRecord, type DestinationStanding, type NewDelivery } from "../infrastructure/deliveries.repository.js";
import { DELIVERY_MAIL, type DeliveryMail } from "./delivery-mail.port.js";
import { DeliveryEngine, SEND_JOB, sendResourceOf, type Cause } from "./delivery-engine.js";

const DELIVERY = "Delivery";
// The most tries a delivery is ever given (the column's own bound), however often it is sent again.
const ATTEMPT_CEILING = 1000;
// A mail's Message-ID when its mailbox is no address a mail is sent from: such a mail is never sent (it fails as it is
// decided), so the name only keeps its id unique.
const NOT_SENT_FROM = "orbit-web.invalid";
const now = (): string => new Date().toISOString();

// What a delivery of an accepted result says of it (its own id apart).
type Facts = Omit<DeliveryFacts, "deliveryId">;
// Whom a delivery goes to, and exactly what it sends.
type Content = Pick<NewDelivery, "recipient" | "payload" | "payloadDigest" | "messageId">;

// A schedule's recipient as its revision keeps it (anything else in its list is passed over).
function recipientOf(v: unknown): { address: string; channel: DeliveryChannel } | null {
  if (typeof v !== "object" || v === null) return null;
  const { address, channel } = v as Record<string, unknown>;
  return typeof address === "string" && address.length > 0 && (DELIVERY_CHANNELS as readonly unknown[]).includes(channel) ? { address, channel: channel as DeliveryChannel } : null;
}

// Exactly what a delivery sends, as the owner reads it (null: an inbox's or an outside address's, which carry the result
// itself).
function contentOf(d: DeliveryRecord): DeliveryContent | null {
  if (d.payload === null) return null;
  if (d.route === "webhook") return { kind: "webhook", body: d.payload };
  const m = mailOfPayload(d.payload);
  return m === null ? null : { kind: "email", subject: m.subject, text: m.text };
}

const may = (states: readonly DeliveryState[], d: DeliveryRecord): boolean => states.includes(d.state);
const isNow = (d: DeliveryRecord): string => DELIVERY_STATE_TEXT[d.state].toLowerCase();

@Injectable()
export class DeliveriesService implements OnModuleInit {
  constructor(
    @Inject(DeliveryRepository) private readonly deliveries: DeliveryRepository,
    @Inject(DeliveryEngine) private readonly engine: DeliveryEngine,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(EventDispatcher) private readonly dispatcher: EventDispatcher,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(DELIVERY_MAIL) private readonly mail: DeliveryMail,
  ) {}

  onModuleInit(): void {
    this.dispatcher.register({ id: "delivery.completed", types: ["MissionCompleted"], handle: (e) => this.onCompleted(e) });
  }

  // ---- a completed mission ---------------------------------------------------------------------------------------------

  // Its accepted result delivered to whom its schedule's revision names and where its template's revision sends it --
  // read from the mission itself, never from what the event says -- each once, in the transaction that records the
  // completion handled.
  private async onCompleted(e: IntegrationEvent): Promise<void> {
    const handoffId = e.payload.handoffId;
    if (e.aggregateType !== "mission" || !isWorkforceId(e.aggregateId) || typeof handoffId !== "string" || !isWorkforceId(handoffId)) return;
    const orbitId = e.accountId;
    // Deciding a delivery records it: the account's chain is held before any delivery is.
    await this.audit.holdChain(orbitId);
    const facts = await this.deliveries.factsOf(orbitId, e.aggregateId, handoffId);
    const origin = facts === null ? null : await this.deliveries.deliveredBy(orbitId, e.aggregateId);
    if (facts === null || origin === null) return;
    const recipients = origin.occurrenceId === null ? [] : await this.deliveries.scheduleRecipientsOf(orbitId, origin.occurrenceId);
    const planned = [...this.toRecipients(facts, recipients), ...(origin.template === null ? [] : await this.toDestinations(orbitId, facts, origin.template))];
    const actor = systemActor(orbitId, "delivery", e.correlationId, e.id);
    for (const p of planned) await this.made(actor, p, { correlationId: e.correlationId, causationId: e.id });
  }

  // One delivery per recipient of the schedule, by its channel.
  private toRecipients(facts: Facts, recipients: readonly unknown[]): NewDelivery[] {
    const planned: NewDelivery[] = [];
    for (const r of recipients.map(recipientOf)) {
      if (r === null) continue;
      const key = `${facts.handoff.id}:${r.channel}:${r.address.toLowerCase()}`;
      planned.push({ ...this.base(facts, randomUUID(), key), route: r.channel, recipient: r.address, destinationId: null, destinationRevision: null, payload: null, payloadDigest: null, messageId: null });
    }
    return planned;
  }

  // The deliveries to each destination the template's revision names, as each delivers now: one per address of an inbox
  // destination, one of a webhook or an email destination. A destination gone, or retired, is passed over; one turned
  // off is not -- its delivery fails as it is decided, and says why.
  private async toDestinations(orbitId: string, facts: Facts, template: { id: string; revision: number }): Promise<NewDelivery[]> {
    const planned: NewDelivery[] = [];
    for (const destinationId of await this.deliveries.templateDestinationsOf(orbitId, template.id, template.revision)) {
      const x = isWorkforceId(destinationId) ? await this.deliveries.destinationFor(orbitId, destinationId, null, true) : null;
      if (x === null || x.state === "retired") continue;
      const pinned = { destinationId, destinationRevision: x.revision };
      if (x.kind === "inbox") {
        for (const address of x.addresses) {
          const id = randomUUID();
          planned.push({ ...this.base(facts, id, `${facts.handoff.id}:dest:${destinationId}:${address.toLowerCase()}`), route: "inbox", ...pinned, ...this.content(id, facts, x, address) });
        }
        continue;
      }
      const id = randomUUID();
      planned.push({ ...this.base(facts, id, `${facts.handoff.id}:dest:${destinationId}`), route: x.kind, ...pinned, ...this.content(id, facts, x, null) });
    }
    return planned;
  }

  private base(facts: Facts, id: string, idempotencyKey: string): Pick<NewDelivery, "id" | "missionId" | "handoffId" | "digest" | "idempotencyKey"> {
    return { id, missionId: facts.missionId, handoffId: facts.handoff.id, digest: facts.handoff.digest, idempotencyKey };
  }

  // Whom a destination's delivery goes to and exactly what it sends, as the destination delivers now: an inbox's one
  // address (`address`); a webhook's body, to its origin; an email destination's mail, to its recipients.
  private content(id: string, facts: Facts, x: DestinationStanding, address: string | null): Content {
    if (x.kind === "inbox") return { recipient: address ?? "", payload: null, payloadDigest: null, messageId: null };
    if (x.kind === "webhook") {
      const body = webhookBodyOf({ ...facts, deliveryId: id });
      return { recipient: x.origin ?? "a webhook", payload: body, payloadDigest: sha256(body), messageId: null };
    }
    const mail = mailPayloadOf(mailOf({ ...facts, deliveryId: id }, x.name));
    return { recipient: x.recipients.join(", "), payload: mail, payloadDigest: sha256(mail), messageId: this.mail.messageIdOf(id, x.connection?.mailbox ?? "") ?? `<${id}@${NOT_SENT_FROM}>` };
  }

  // A delivery kept under its key -- then decided -- or nothing, when one is already kept under it.
  private async made(actor: Actor, p: NewDelivery, cause: Cause): Promise<void> {
    const orbitId = actor.command.orbitId;
    const at = now();
    if (!(await this.deliveries.insert(orbitId, p, at))) return;
    await this.outbox.append(actor.command, [{ type: "DeliveryRequested", aggregateType: "delivery", aggregateId: p.id, aggregateVersion: 1, missionId: p.missionId, payload: { route: p.route, destinationId: p.destinationId } }]);
    const d = await this.deliveries.get(orbitId, p.id, true);
    if (d !== null) await this.engine.decide(orbitId, d, cause, at);
  }

  // ---- reading (the owner's) ---------------------------------------------------------------------------------------------

  async ofMission(orbitId: string, missionId: string): Promise<DeliveryView[]> {
    return (await this.deliveries.ofMission(orbitId, missionId)).map(viewOf);
  }

  // The account's deliveries, newest first, a page at a time -- to one destination, or in one state.
  async page(orbitId: string, q: { destinationId?: unknown; state?: unknown; cursor?: unknown; limit?: unknown }): Promise<DeliveryPage> {
    const destinationId = idFilter(q.destinationId);
    const state = stateFilter(q.state, DELIVERY_STATES);
    const { limit, cursor } = pageOf(q);
    if (destinationId === false) return { items: [], nextCursor: null };
    const rows = await this.deliveries.page(orbitId, { state, destinationId, cursor, limit });
    const items = rows.slice(0, limit).map(viewOf);
    const last = items.at(-1);
    return { items, nextCursor: nextCursorOf(rows.length > limit, last === undefined ? undefined : { at: last.createdAt, id: last.id }) };
  }

  // One delivery, its tries and exactly what it sends.
  async detail(orbitId: string, id: string): Promise<DeliveryDetail> {
    const d = isWorkforceId(id) ? await this.deliveries.get(orbitId, id) : null;
    if (d === null) throw missing(DELIVERY);
    return { delivery: viewOf(d), attempts: await this.deliveries.attempts(orbitId, id), content: contentOf(d) };
  }

  // ---- a person's word ---------------------------------------------------------------------------------------------------

  async resolve(actor: Actor, id: string, body: unknown, expectedVersion: number): Promise<DeliveryView> {
    const req = accepted(checkResolveDelivery(body));
    const orbitId = actor.command.orbitId;
    await this.governance.command(actor, "delivery.resolve", id, async () => {
      // Its word is recorded, and moving the delivery records how it settled: the chain is held before the delivery is.
      await this.audit.holdChain(orbitId);
      assertPerson(actor, "says what becomes of a delivery");
      const read = isWorkforceId(id) ? await this.deliveries.get(orbitId, id) : null;
      if (read === null) throw missing(DELIVERY);
      await this.governance.authorize(actor, "delivery.configure", sendResourceOf(read), { destination: read.destinationId ?? read.route });
      const d = await this.deliveries.get(orbitId, id, true);
      if (d === null) throw missing(DELIVERY);
      if (d.version !== expectedVersion) throw stale("This delivery changed since you read it: load the latest.", { version: d.version });
      await this.said(actor, d, req, now());
      const after = (await this.deliveries.get(orbitId, id)) as DeliveryRecord;
      await this.outbox.append(actor.command, [{ type: "DeliveryReconciled", aggregateType: "delivery", aggregateId: id, aggregateVersion: after.version, missionId: after.missionId, payload: { outcome: req.outcome } }]);
      await this.governance.recorded(actor, "delivery.resolve", "delivery", id, after.version, `${req.outcome}: ${req.reason}`);
    });
    return (await this.detail(orbitId, id)).delivery;
  }

  private said(actor: Actor, d: DeliveryRecord, req: ResolveDeliveryRequest, at: string): Promise<DeliveryRecord> {
    if (req.outcome === "delivered") return this.attested(actor, d, req.reason, at);
    if (req.outcome === "cancel") return this.cancelled(actor, d, req.reason, at);
    return this.resent(actor, d, req.reason, at);
  }

  // It reached its receiver some other way: their word, with its reason, the receipt.
  private async attested(actor: Actor, d: DeliveryRecord, reason: string, at: string): Promise<DeliveryRecord> {
    if (!may(DELIVERY_ATTESTABLE, d)) throw conflictWith("delivery_not_attestable", `This delivery is ${isNow(d)}: only one that is not known to have arrived is marked delivered.`);
    return this.written(await this.engine.moved(actor.command.orbitId, d, { state: "SENT", receipt: `attested by ${actor.command.actor} at ${at}: ${reason}`, detail: null, sendJob: null, nextAttemptAt: null }, at, actor.governance));
  }

  // Nothing more is done for it: the job that would send it next does nothing (and is called off).
  private async cancelled(actor: Actor, d: DeliveryRecord, reason: string, at: string): Promise<DeliveryRecord> {
    if (!may(DELIVERY_CANCELLABLE, d)) throw conflictWith("delivery_not_cancellable", `This delivery is ${isNow(d)}: ${d.state === "SENDING" ? "a try is under way, and what it did is not known yet -- wait for it to end" : "there is nothing to call off"}.`);
    const next = this.written(await this.engine.moved(actor.command.orbitId, d, { state: "CANCELLED", detail: `Cancelled by a person of the account: ${reason}`, sendJob: null, nextAttemptAt: null }, at, actor.governance));
    if (d.sendJob !== null) await this.jobs.cancel(actor.command.orbitId, SEND_JOB, d.sendJob);
    return next;
  }

  // It goes again, decided again from the start -- with as many tries again as a delivery starts with.
  private async resent(actor: Actor, d: DeliveryRecord, reason: string, at: string): Promise<DeliveryRecord> {
    const orbitId = actor.command.orbitId;
    if (!may(DELIVERY_RESENDABLE, d)) throw conflictWith("delivery_not_resendable", `This delivery is ${isNow(d)}: only one that ended without arriving is sent again.`);
    if (d.route === "external") throw conflictWith("delivery_no_channel", "Nothing in Orbit Web sends to a schedule's outside recipient: deliver it yourself, then mark it delivered -- or have a template deliver its missions' results to a destination.");
    const where = d.destinationId === null ? {} : await this.repinned(orbitId, d);
    const change: DeliveryChange & { state: "PENDING" } = {
      state: "PENDING",
      attemptLimit: Math.min(d.attempts + DELIVERY_LIMITS.attempts, ATTEMPT_CEILING),
      approvalId: null,
      decisionId: null,
      receipt: null,
      detail: `To be sent again: ${reason}`,
      sendJob: null,
      nextAttemptAt: null,
      sendingSince: null,
      ...where,
    };
    const pending = this.written(await this.engine.moved(orbitId, d, change, at, actor.governance));
    return (await this.engine.decide(orbitId, pending, { correlationId: actor.command.correlationId, causationId: null }, at)) ?? pending;
  }

  // A destination's delivery made again to the destination as it delivers now -- its revision in force, whom it goes to,
  // exactly what it sends -- or refused when it can go nowhere.
  private async repinned(orbitId: string, d: DeliveryRecord): Promise<Content & Pick<DeliveryChange, "destinationRevision">> {
    const x = await this.deliveries.destinationFor(orbitId, d.destinationId as string, null, true);
    if (x === null || x.state === "retired") throw conflictWith("destination_retired", "Its destination is retired: nothing is delivered to it again. Mark it delivered, or cancel it.");
    if (x.state !== "enabled") throw conflictWith("destination_disabled", `Its destination "${x.name}" is turned off: turn it on first.`);
    if (d.route === "inbox" && !x.addresses.includes(d.recipient.toLowerCase())) throw conflictWith("destination_changed", `Its destination "${x.name}" no longer names ${d.recipient}.`);
    const facts = await this.deliveries.factsOf(orbitId, d.missionId, d.handoffId);
    if (facts === null || facts.handoff.digest !== d.digest) throw conflictWith("result_changed", "The result it delivers is no longer the mission's accepted one.");
    return { destinationRevision: x.revision, ...this.content(d.id, facts, x, d.recipient) };
  }

  // A move made on the row this command holds (it cannot have changed meanwhile; if it did, nothing was written).
  private written(d: DeliveryRecord | null): DeliveryRecord {
    if (d === null) throw stale("This delivery changed meanwhile: load the latest.");
    return d;
  }
}
