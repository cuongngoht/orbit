// WHAT A MAILBOX'S SYNC HANDS ON (0.8.2, P4-3): a mail that arrived in a watched folder, as an event of each email source
// that watches the folder. The email context reads the mailbox and says what each mail is (arrived-mail.ts); automation
// keeps the event -- of which sources, under which revision, evaluated or not -- as it keeps every other event
// (EventKeeper). Bound by the composition (office.module.ts) to automation; the email context never writes an event.
export const MAIL_EVENTS = Symbol("MAIL_EVENTS");

export type MailIgnoredReason = "own_mail" | "auto_reply" | "too_deep";

export interface ArrivedMail {
  connectionId: string;
  folderId: string;
  // The event's own id (the provider's id for the message, or a digest of one no event id can be), and a digest of its
  // Message-ID (null: it has none) -- a mail its provider names again by another id is the same mail.
  externalEventId: string;
  bodyKey: string | null;
  receivedAt: string;
  // What a rule may read of it, as JSON: ids, addresses, its subject, when, flags -- never a word of its text.
  fields: Record<string, unknown>;
  causalDepth: number;
  // Why it starts nothing whatever source takes it (null: it may).
  ignored: MailIgnoredReason | null;
}

export interface MailEvents {
  // Inside the caller's transaction: one event of each of these sources (those that watch the mail's folder) that is
  // still an email source taking mail -- not retired -- and was made by the time the mail was received; a paused one
  // keeps it ignored (`source_paused`). How many sources took it as a new event.
  keep(orbitId: string, sourceIds: readonly string[], mail: ArrivedMail): Promise<number>;
}
