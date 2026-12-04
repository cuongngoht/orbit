// MAIL A DELIVERY SENDS, THROUGH ITS MAILBOX (0.8.2): the email context's side of DELIVERY_MAIL. A delivery's mail is
// written as every mail Orbit Web sends is (domain/mime-builder.ts: plain text, a Message-ID of Orbit Web's own, the
// headers that tell an automation sent it -- the delivery's id in X-Orbit-Web-Outbound, so Orbit Web knows it when it
// comes back) and handed to its provider through the mailbox's one way in (its sign-in, its turns), checked once more
// when its turn comes, just before. What the provider said comes back as it was: taken (never "delivered"), not taken now
// (tried again later), not taken for good -- or not known, once it was handed over and no answer said it was not sent:
// Orbit Web never hands that one over again by itself.
import { Inject, Injectable } from "@nestjs/common";
import type { DeliveryMail, DeliveryMailAnswer, DeliveryMailRequest } from "../../delivery/application/delivery-mail.port.js";
import { backoffMs } from "../../shared/infrastructure/jobs.js";
import { isOutboundMessageId, mimeOf, MimeRefusal, outboundMessageId } from "../domain/mime-builder.js";
import { subjectProblem, textProblem } from "../domain/outbound.js";
import { EmailProviderError, type EmailProviderProblem } from "./email-provider.port.js";
import { MailboxReader } from "./mailbox-reader.js";

// How long a delivery waits while Orbit Web's own registration with its provider does not work (the installation's to
// fix), and a provider's "retry after", held to between a second and an hour.
const REGISTRATION_WAIT_MS = 15 * 60_000;
const waitOf = (ms: number): number => Math.min(3_600_000, Math.max(1000, ms));
const brief = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 300);
const lowered = (s: string): string => `${s.charAt(0).toLowerCase()}${s.slice(1)}`;

const UNKNOWN =
  "Its mailbox's provider may have taken it to send, and whether it did is not known: Orbit Web never sends it again by itself -- a person says whether it was sent (the mailbox's sent mail shows it), or sends it again.";

// A provider's answer that says the mail was NOT taken, by what it says. Each one tried again says so last (a delivery's
// last try reads it back without those words).
type NotTaken = Exclude<DeliveryMailAnswer, { kind: "accepted" | "unknown" }>;
const NOT_TAKEN: Record<EmailProviderProblem, (e: EmailProviderError, attempt: number) => NotTaken> = {
  auth: (e) => ({ kind: "failed", reason: `Not sent: its mailbox's sign-in no longer works (${e.message}). A person of the account signs in to it again, then sends it again.` }),
  registration: (e) => ({ kind: "later", reason: `Orbit Web's registration with its mailbox's provider does not work now (${e.message}): it is tried again later.`, waitMs: REGISTRATION_WAIT_MS }),
  refused: (e) => ({ kind: "failed", reason: `Not sent: its mailbox's provider refused it (${e.message}).` }),
  throttled: (e, n) => ({ kind: "later", reason: "Its mailbox's provider asked Orbit Web to wait: it is tried again later.", waitMs: waitOf(e.retryAfterMs ?? backoffMs(n)) }),
  unavailable: (e, n) => ({ kind: "later", reason: `Its mailbox's provider could not be reached, or failed before taking it (${e.message}): it is tried again later.`, waitMs: backoffMs(n) }),
  // Before the mail was handed over (its sign-in's renewal went unanswered, say): it was not sent.
  unknown: (e, n) => ({ kind: "later", reason: `It could not be handed to its mailbox's provider (${e.message}): it is tried again later.`, waitMs: backoffMs(n) }),
};

// The mail no longer stood when its mailbox's turn came, just before its provider was asked: nothing was handed over.
class StoodDown extends Error {
  constructor(readonly why: string) {
    super(why);
  }
}

// How a hand-over that failed ends: `pending` -- the mail was handed to the provider, and no answer said it was not
// sent -- is never handed over again.
export function deliveryMailAnswerOf(err: unknown, pending: boolean, attempt: number): Exclude<DeliveryMailAnswer, { kind: "accepted" }> {
  if (err instanceof StoodDown) return { kind: "failed", reason: `Not sent: ${err.why}.` };
  if (pending) return { kind: "unknown", reason: UNKNOWN };
  if (!(err instanceof EmailProviderError)) return { kind: "later", reason: `Orbit Web could not hand it to its mailbox's provider (${brief(err)}): it is tried again later.`, waitMs: backoffMs(attempt) };
  return NOT_TAKEN[err.problem](err, attempt);
}

@Injectable()
export class DeliveryMailer implements DeliveryMail {
  constructor(@Inject(MailboxReader) private readonly reader: MailboxReader) {}

  messageIdOf(deliveryId: string, mailbox: string): string | null {
    return outboundMessageId(deliveryId, mailbox);
  }

  // Whether the mail can be written at all -- as it would be written, by the one writer of Orbit Web's mail.
  problemOf(m: { deliveryId: string; messageId: string; mailbox: string; to: readonly string[]; subject: string; text: string }): string | null {
    const subject = subjectProblem(m.subject);
    if (subject !== null) return `its ${subject}`;
    const text = textProblem(m.text);
    if (text !== null) return `its ${text}`;
    if (!isOutboundMessageId(m.messageId)) return `${m.mailbox} is not an address a mail is sent from`;
    try {
      mimeOf({ from: m.mailbox, to: m.to, cc: [], subject: m.subject, text: m.text, messageId: m.messageId, inReplyTo: null, references: [], date: new Date(), outboundId: m.deliveryId });
      return null;
    } catch (err) {
      if (err instanceof MimeRefusal) return lowered(err.message);
      throw err;
    }
  }

  // Handed to the mailbox's provider in its turn (the provider's own limit, shared by every reader of the mailbox) --
  // unless, when that turn comes, the delivery no longer stands. `pending` from the moment the mail is handed over until
  // a provider's answer says it was not sent.
  async send(r: DeliveryMailRequest, stillStands: () => Promise<string | null>): Promise<DeliveryMailAnswer> {
    let mime: string;
    try {
      mime = mimeOf({ from: r.mailbox, to: r.to, cc: [], subject: r.subject, text: r.text, messageId: r.messageId, inReplyTo: null, references: [], date: r.date, outboundId: r.deliveryId });
    } catch (err) {
      if (err instanceof MimeRefusal) return { kind: "failed", reason: `Not sent: ${lowered(err.message)}.` };
      throw err;
    }
    const handing = { pending: false };
    try {
      const sent = await this.reader.read(r.orbitId, r.connectionId, (provider, call) =>
        call.turn(async () => {
          const why = await stillStands();
          if (why !== null) throw new StoodDown(why);
          handing.pending = true;
          try {
            return await provider.send({ ...call, turn: (request) => request() }, { mime, threadId: null });
          } catch (err) {
            if (err instanceof EmailProviderError && err.problem !== "unknown") handing.pending = false;
            throw err;
          }
        }),
      );
      return { kind: "accepted", internetMessageId: isOutboundMessageId(sent.internetMessageId) ? sent.internetMessageId : null };
    } catch (err) {
      return deliveryMailAnswerOf(err, handing.pending, r.attempt);
    }
  }
}
