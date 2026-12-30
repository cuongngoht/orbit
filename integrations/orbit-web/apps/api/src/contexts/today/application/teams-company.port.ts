// WHAT ELSE A PERSON'S TEAMS ACCOUNTS ARE USED FOR HERE (0.9.0, ADR 0067 F9). An account is a connection of Orbit Today's,
// and Today is told by Microsoft that something was written, or knows that something may have been missed. Whoever lets the
// company work with a conversation -- the grants, the sources that listen to one, the messages that wait to be sent -- hears
// of it here, and is told when an account goes. Today knows nothing of what they do with that.
export const TEAMS_COMPANY = Symbol("TEAMS_COMPANY");

export interface TeamsCompany {
  // Something was written in these conversations of a place, or taken back from them: a chat, or one thread of a channel, by
  // the key Today knows it by. `scopeKey`: the place Microsoft told of -- an account's chats, or a channel.
  written(scopeKey: string, objectKeys: readonly string[]): Promise<void>;
  // Something may have been written at a place that Microsoft said nothing of.
  missed(scopeKey: string): Promise<void>;
  // An account is removed: what was let of it ends with it, in the caller's transaction, which holds the account's audit
  // chain. Returns what went, in words for the record of it (none: nothing did).
  ended(orbitId: string, connectionId: string, by: string, at: string): Promise<string[]>;
  // An account is to send nothing any more: what was let go and Microsoft was not asked for yet is called off with it, so that
  // none of it goes when the account may send again. In the caller's transaction, and answered, as `ended` is.
  silenced(orbitId: string, connectionId: string, at: string): Promise<string[]>;
}
