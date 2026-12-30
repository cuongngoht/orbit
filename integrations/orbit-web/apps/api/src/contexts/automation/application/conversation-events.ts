// WHAT IS WRITTEN IN A TEAMS CONVERSATION AS EVENTS (0.9.0, ADR 0067 F9): one turn of it, as the Teams context found it
// (CONVERSATION_EVENTS), kept as one incoming event of the source that listens there. It is kept and evaluated as any event is
// (event-keeper.ts), under the source's revision as it stands; a paused source keeps it ignored. Nothing here decides
// anything or makes work: rules do, later, under the account's grants and policy.
import { Inject, Injectable } from "@nestjs/common";
import { TEAMS_EVENT_TYPES } from "@orbit-web/contracts";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import type { ConversationEvents } from "../../teams/application/conversation-events.port.js";
import type { TurnEvent } from "../../teams/domain/turns.js";
import { EventSourceRepository } from "../infrastructure/sources.repository.js";
import { EventKeeper, foundEvent } from "./event-keeper.js";

const KIND = "microsoft_teams";

@Injectable()
export class ConversationEventKeeper implements ConversationEvents {
  constructor(
    @Inject(EventSourceRepository) private readonly sources: EventSourceRepository,
    @Inject(EventKeeper) private readonly keeper: EventKeeper,
    @Inject(Outbox) private readonly outbox: Outbox,
  ) {}

  async takes(orbitId: string, sourceId: string): Promise<boolean> {
    return (await this.sources.taking(orbitId, sourceId, KIND)) !== null;
  }

  async keep(orbitId: string, sourceId: string, turn: TurnEvent): Promise<boolean> {
    const src = await this.sources.taking(orbitId, sourceId, KIND);
    if (src === null) return false;
    const kept = await this.keeper.keep(foundEvent(orbitId, src, { externalEventId: turn.externalEventId, eventType: TEAMS_EVENT_TYPES[0], occurredAt: turn.at, fields: turn.fields, bodyKey: null, causalDepth: 0, ignored: null }));
    if (kept) await this.outbox.touched(orbitId, ["automation"]);
    return kept;
  }
}
