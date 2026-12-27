// A TEAMS SOURCE'S CONVERSATION (0.9.0, ADR 0067 F9): what automation asks of the Teams context about the one conversation a
// Teams source listens to. Automation keeps the source (its name, its state, its revisions, its events); the Teams context
// keeps which conversation of which account it is and how far it was heard, and reads it. Bound by the composition
// (office.module.ts); automation never reads a conversation itself.
import type { MissionTarget, SourceConversationRequest, SourceConversationView, TeamsConversation } from "@orbit-web/contracts";

export const TEAMS_SOURCES = Symbol("TEAMS_SOURCES");

// The conversation a new Teams source would listen to, as its account has it now, and from when on.
export interface PreparedConversation {
  connectionId: string;
  conversation: TeamsConversation;
  // At what place Microsoft says that something was written there: all chats of the account, or the channel.
  scopeKey: string;
  // What was written up to then is no event of the source: by Microsoft's clock.
  beganAt: string;
}

export interface TeamsSources {
  // The conversation a new source would listen to -- refused when the account is not signed in, or does not have it now.
  // Asked of Microsoft, so never inside a transaction.
  prepare(orbitId: string, conversation: SourceConversationRequest): Promise<PreparedConversation>;
  // Inside the new source's transaction: the account read again under a lock (still signed in), and listened to.
  listen(orbitId: string, sourceId: string, prepared: PreparedConversation, at: string): Promise<void>;
  // The conversations these sources listen to, and how (a source that is not a Teams source is absent).
  describe(orbitId: string, sourceIds: readonly string[]): Promise<Map<string, SourceConversationView>>;
  // Why the work a rule of the source starts may not go where its template revision sends it (null: it may): it is about
  // what was written there, and reading that is what the work takes, so whoever receives it is somebody who is let read the
  // conversation. Said as a clause, for an answer to the owner, an execution's reason and a simulation's blockers alike.
  gap(orbitId: string, sourceId: string, target: MissionTarget): Promise<{ code: string; words: string } | null>;
}
