// WHAT A PERSON DOES WITH THE MESSAGES EMPLOYEES PROPOSE: reads them, writes one in their own words before it is approved,
// calls one off that Microsoft was not asked for yet, and says what became of one that nobody knows the fate of. Whether one
// goes at all is said where every approval is: in Governance.
//
// An approval is of one text. With another, what was asked for is turned down in the person's name, and a new approval is
// asked for in the employee's, so nobody ever approves words they were not shown.
import { Inject, Injectable } from "@nestjs/common";
import {
  checkEditTeamsOutbound,
  checkReconcileTeamsOutbound,
  isWorkforceId,
  TEAMS_OUTBOUND_CANCELLABLE,
  TEAMS_OUTBOUND_STATES,
  type TeamsOutboundPage,
  type TeamsOutboundView,
  type TeamsReconcileOutcome,
} from "@orbit-web/contracts";
import { accepted } from "../../../common/errors.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { ApprovalService } from "../../../modules/governance/approvals.service.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { idFilter, nextCursorOf, pageOf, stateFilter } from "../../shared/application/paging.js";
import { conflictWith, missing, stale } from "../../shared/domain.js";
import { JobQueue } from "../../shared/infrastructure/jobs.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { outboundViewOf, TeamsOutboundRepository, type OutboundChange, type OutboundRecord } from "../infrastructure/outbound.repository.js";
import { digestOf, OutboundRights, proposedOf } from "./outbound-rights.js";
import { SEND_JOB, sendKey } from "./outbound-sender.js";

export interface OutboundQuery {
  state?: unknown;
  connectionId?: unknown;
  cursor?: unknown;
  limit?: unknown;
}

// What a person's word on a message makes of it.
const SAID: Record<TeamsReconcileOutcome, (at: string) => OutboundChange> = {
  sent: (at) => ({ state: "sent", sentAt: at, reason: "A person of the account said it is in the chat." }),
  not_sent: () => ({ state: "failed", reason: "A person of the account said it is not in the chat." }),
  resend: () => ({ state: "ready", reason: "A person of the account said it is not in the chat, and to send it." }),
};

@Injectable()
export class OutboundService {
  constructor(
    @Inject(TeamsOutboundRepository) private readonly outbound: TeamsOutboundRepository,
    @Inject(OutboundRights) private readonly rights: OutboundRights,
    @Inject(ApprovalService) private readonly approvals: ApprovalService,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async page(orbitId: string, q: OutboundQuery): Promise<TeamsOutboundPage> {
    const state = stateFilter(q.state, TEAMS_OUTBOUND_STATES);
    const connectionId = idFilter(q.connectionId);
    const { limit, cursor } = pageOf(q);
    if (connectionId === false) return { items: [], nextCursor: null };
    const rows = await this.outbound.page(orbitId, { state, connectionId, cursor, limit });
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    return { items: items.map(outboundViewOf), nextCursor: nextCursorOf(rows.length > limit, last === undefined ? undefined : { at: last.createdAt, id: last.id }) };
  }

  async get(orbitId: string, id: string): Promise<TeamsOutboundView> {
    return outboundViewOf(await this.read(orbitId, id));
  }

  async edit(actor: Actor, id: string, body: unknown, expectedVersion: number): Promise<TeamsOutboundView> {
    assertPerson(actor, "changes what an employee proposed to write");
    const { text } = accepted(checkEditTeamsOutbound(body));
    const read = await this.read(actor.command.orbitId, id);
    // The same words: what waits to be approved is just that.
    if (read.version === expectedVersion && read.state === "awaiting_approval" && read.text === text) return outboundViewOf(read);
    await this.governance.command(actor, "teams.outbound.edit", id, async () => {
      await this.askedNoMore(actor, id);
      const o = await this.owned(actor, id, expectedVersion);
      if (o.state !== "awaiting_approval") throw conflictWith("outbound_not_editable", `This message is ${o.state}: only one that waits to be approved can be changed.`);
      const binding = await this.rights.proposerOf(o.orbitId, o);
      if (binding === null) throw conflictWith("outbound_not_editable", "The attempt that proposed this message is not known any more, so nobody could be asked for it again: turn it down.");
      const textDigest = digestOf(text);
      const asked = await this.rights.letGo(binding, { ...proposedOf(o), textDigest }, { ask: true });
      await this.outbound.write(o, { ...asked, text, textDigest, edited: true }, this.clock.now().toISOString());
      await this.told(actor, "teams.outbound.edit", o, asked.state);
    });
    return this.get(actor.command.orbitId, id);
  }

  async cancel(actor: Actor, id: string, expectedVersion: number): Promise<TeamsOutboundView> {
    assertPerson(actor, "calls off a message an employee proposed");
    await this.governance.command(actor, "teams.outbound.cancel", id, async () => {
      await this.askedNoMore(actor, id);
      const o = await this.owned(actor, id, expectedVersion);
      if (!TEAMS_OUTBOUND_CANCELLABLE.includes(o.state)) throw conflictWith("outbound_not_cancellable", `This message is ${o.state}: only one Microsoft Teams was not asked for yet can be called off.`);
      await this.outbound.write(o, { state: "cancelled", reason: "A person of the account called it off." }, this.clock.now().toISOString());
      await this.told(actor, "teams.outbound.cancel", o, o.state);
    });
    return this.get(actor.command.orbitId, id);
  }

  async reconcile(actor: Actor, id: string, body: unknown, expectedVersion: number): Promise<TeamsOutboundView> {
    assertPerson(actor, "says whether a message was sent");
    const { outcome } = accepted(checkReconcileTeamsOutbound(body));
    await this.governance.command(actor, "teams.outbound.reconcile", id, async () => {
      // The account's audit chain first: whoever changes a message holds it before the row.
      await this.governance.holdChain(actor);
      const o = await this.owned(actor, id, expectedVersion);
      if (o.state !== "unknown") throw conflictWith("outbound_not_reconcilable", `This message is ${o.state}: a person says whether one was sent only while nobody knows.`);
      const at = this.clock.now().toISOString();
      await this.outbound.write(o, { ...SAID[outcome](at), lookAt: null }, at);
      if (outcome === "resend") await this.jobs.enqueue(o.orbitId, SEND_JOB, sendKey(o.id, o.version + 1), { outboundId: o.id });
      await this.told(actor, "teams.outbound.reconcile", o, outcome);
    });
    return this.get(actor.command.orbitId, id);
  }

  // ---- inside -----------------------------------------------------------------------------------------------------------------

  private async read(orbitId: string, id: string, lock = false): Promise<OutboundRecord> {
    const o = isWorkforceId(id) ? await this.outbound.get(orbitId, id, lock) : null;
    if (o === null) throw missing("Message");
    return o;
  }

  // The approval a message waits for is turned down, before anything else of the command: whoever decides an approval holds
  // it first and the account's audit chain after, and so does this. A command that is refused later takes this back too.
  private async askedNoMore(actor: Actor, id: string): Promise<void> {
    const o = await this.read(actor.command.orbitId, id);
    if (o.state !== "awaiting_approval" || o.approvalId === null) return;
    const asked = await this.approvals.view(o.orbitId, o.approvalId);
    if (asked.state === "pending") await this.approvals.reject(actor.governance, asked.id, { fingerprint: asked.fingerprint });
  }

  // The message a person's command is about, decided (recorded) and held, as they read it.
  private async owned(actor: Actor, id: string, expectedVersion: number): Promise<OutboundRecord> {
    await this.governance.authorize(actor, "connection.manage", `teams:outbound/${id}`, { connection: "microsoft_teams" });
    const o = await this.read(actor.command.orbitId, id, true);
    if (o.version !== expectedVersion) throw stale("This message changed since you read it: load the latest.", { version: o.version });
    return o;
  }

  private async told(actor: Actor, command: string, o: OutboundRecord, detail: string): Promise<void> {
    await this.outbox.touched(o.orbitId, ["teams"]);
    await this.governance.recorded(actor, command, "teams_outbound", o.id, o.version + 1, detail);
  }
}
