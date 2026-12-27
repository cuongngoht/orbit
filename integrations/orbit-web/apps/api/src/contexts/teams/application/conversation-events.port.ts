// WHAT WAS WRITTEN IN A CONVERSATION, AS AN EVENT OF THE SOURCE THAT LISTENS TO IT (0.9.0, ADR 0067 F9). The Teams context reads
// the conversation and says what one turn of it was (domain/turns.ts); automation keeps the event -- under which revision,
// evaluated or not -- as it keeps every other (EventKeeper). Bound by the composition (office.module.ts) to automation; the
// Teams context never writes an event.
import type { TurnEvent } from "../domain/turns.js";

export const CONVERSATION_EVENTS = Symbol("CONVERSATION_EVENTS");

export interface ConversationEvents {
  // Inside the caller's transaction, before it holds anything else: whether the source still takes what is written there (one
  // that is paused does; one that is retired does not), held to the transaction's end.
  takes(orbitId: string, sourceId: string): Promise<boolean>;
  // Inside the same transaction: the turn as one event of the source -- ignored (`source_paused`) while it is paused. False:
  // it has that event already.
  keep(orbitId: string, sourceId: string, turn: TurnEvent): Promise<boolean>;
}
