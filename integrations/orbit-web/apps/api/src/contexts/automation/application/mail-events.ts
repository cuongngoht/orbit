// A MAILBOX'S MAIL AS EVENTS (0.8.2, P4-3): what the email context's sync hands on (MAIL_EVENTS) -- one mail that arrived
// in a watched folder -- kept as one incoming event of each email source watching that folder that takes mail: not
// retired, and made by the time the mail was received (a source takes what arrives from when it is made, never what
// arrived before). Each event is kept and evaluated as any event is (event-keeper.ts), under the source's revision as it
// stands; a paused source keeps it ignored (`source_paused`), so it is seen and never evaluated. Nothing here decides
// anything or makes work: rules do, later, under the account's grants and policy.
//
// The event is the mail's own (its id is the provider's id for the message, its body key a digest of its Message-ID), so
// a mail read again -- by a sync that read again after the provider lost its place, or named again by another id -- is
// the same event of each source, and nothing is queued twice.
import { Inject, Injectable } from "@nestjs/common";
import { EMAIL_EVENT_TYPES } from "@orbit-web/contracts";
import { createHash, randomUUID } from "node:crypto";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import type { ArrivedMail, MailEvents } from "../../email/application/mail-events.port.js";
import { projectPayload } from "../domain/projection.js";
import { EventSourceRepository } from "../infrastructure/sources.repository.js";
import { EventKeeper } from "./event-keeper.js";

const EVENT_TYPE = EMAIL_EVENT_TYPES[0];

@Injectable()
export class MailEventKeeper implements MailEvents {
  constructor(
    @Inject(EventSourceRepository) private readonly sources: EventSourceRepository,
    @Inject(EventKeeper) private readonly keeper: EventKeeper,
    @Inject(Outbox) private readonly outbox: Outbox,
  ) {}

  async keep(orbitId: string, sourceIds: readonly string[], mail: ArrivedMail): Promise<number> {
    const sources = await this.sources.mail(orbitId, sourceIds, EVENT_TYPE, mail.receivedAt);
    if (sources.length === 0) return 0;
    const body = JSON.stringify(mail.fields);
    const digest = createHash("sha256").update(body).digest("hex");
    const projection = projectPayload(mail.fields);
    const at = new Date().toISOString();
    let kept = 0;
    for (const src of sources) {
      const ignored = src.state === "paused" ? "source_paused" : mail.ignored;
      const created = await this.keeper.keep({
        id: randomUUID(),
        accountId: orbitId,
        sourceId: src.id,
        sourceRevision: src.revision,
        externalEventId: mail.externalEventId,
        eventType: EVENT_TYPE,
        occurredAt: mail.receivedAt,
        receivedAt: at,
        payloadDigest: digest,
        payloadBytes: Buffer.byteLength(body),
        bodyKey: mail.bodyKey,
        projection,
        correlationId: null,
        causalDepth: mail.causalDepth,
        state: ignored === null ? "received" : "ignored",
        ignoredReason: ignored,
      });
      if (created) kept += 1;
    }
    if (kept > 0) await this.outbox.touched(orbitId, ["automation"]);
    return kept;
  }
}
