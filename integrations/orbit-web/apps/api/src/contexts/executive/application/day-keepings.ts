// WHAT THE CEO WROTE FROM THE OWNER'S DAY GOES WHEN THAT GOES (Executive, application; 0.9.0, ADR 0067 F6). Orbit Today lets
// go of a title, a name or a message once nothing proves its person's right to it any more -- a connection was ended,
// another identity signed in, a place is not watched -- and says here which things those were, in the same transaction. An
// answer in CEO Chat, or a plan of the day, that was written from one of them loses its words with it: a summary of a
// thing says what the thing says. What is being written from one is stopped, and not kept.
import { Inject, Injectable, Logger } from "@nestjs/common";
import { Db, type Row } from "../../../infra/db/db.js";
import { ConversationRunRepository } from "../../execution/infrastructure/conversation-runs.repository.js";
import type { TodayWritings } from "../../today/application/writings.port.js";
import { OrgReader } from "../../work/infrastructure/org.reader.js";
import { DayRepository } from "../infrastructure/day.repository.js";
import { ExecutiveRepository, messageView } from "../infrastructure/executive.repository.js";
import { ExecutiveStream } from "../infrastructure/executive-stream.js";

@Injectable()
export class DayKeepings implements TodayWritings {
  private readonly logger = new Logger("CeoDay");

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(DayRepository) private readonly days: DayRepository,
    @Inject(ExecutiveRepository) private readonly messages: ExecutiveRepository,
    @Inject(ExecutiveStream) private readonly stream: ExecutiveStream,
    @Inject(ConversationRunRepository) private readonly runs: ConversationRunRepository,
    @Inject(OrgReader) private readonly org: OrgReader,
  ) {}

  // Its caller holds the account's audit chain and its things (TodayKeepings): an answer that is being kept is kept before
  // that, and found here, or finds afterwards that what it was given is gone.
  async forget(orbitId: string, itemIds: readonly string[], at: string): Promise<void> {
    await this.days.emptied(orbitId, itemIds, at);
    const emptied = await this.messages.emptied(orbitId, itemIds, at);
    for (const runId of [...(await this.days.runsWith(orbitId, itemIds)), ...(await this.messages.runsWith(orbitId, itemIds))]) await this.runs.requestStop(orbitId, runId, "withdrawn");
    // The pages that show them are told afterwards: a conversation's stream is held by whoever writes to it, and they may
    // wait for the chain.
    if (emptied.length > 0) this.db.afterCommit(() => void this.told(orbitId, emptied));
  }

  private async told(orbitId: string, emptied: readonly Row[]): Promise<void> {
    try {
      const current = (await this.org.slot(orbitId, { kind: "ceo" }, false)).incumbent?.appointmentId ?? null;
      for (const r of emptied) await this.stream.publish(orbitId, String(r.conversation_id), "executive.message.changed", { message: messageView(r, current) }, null);
    } catch (err) {
      this.logger.warn(`Pages were not told of ${emptied.length} answer(s) that are not shown any more: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
