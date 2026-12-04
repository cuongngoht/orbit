// MAIL A DELIVERY SENDS (0.8.2): an email destination's deliveries go out through the email context -- the mailbox's one
// way in (its sign-in, its turns), Orbit Web's own way of writing a mail -- which says back what its provider said:
// taken (never "delivered"), not taken now, not taken for good, or not known.
export const DELIVERY_MAIL = Symbol("DELIVERY_MAIL");

export interface DeliveryMailRequest {
  orbitId: string;
  connectionId: string;
  deliveryId: string;
  // The mailbox it is sent from, and the Message-ID Orbit Web gave it (messageIdOf).
  mailbox: string;
  messageId: string;
  to: readonly string[];
  subject: string;
  text: string;
  date: Date;
  // This try's number (the pause before the next grows with it).
  attempt: number;
}

export type DeliveryMailAnswer =
  | { kind: "accepted"; internetMessageId: string | null }
  | { kind: "later"; reason: string; waitMs: number }
  | { kind: "failed"; reason: string }
  | { kind: "unknown"; reason: string };

export interface DeliveryMail {
  // The Message-ID a delivery's mail from this mailbox goes out with (null: not an address a mail is sent from).
  messageIdOf(deliveryId: string, mailbox: string): string | null;
  // Whether it can be written at all, as it would be written (null: it can; else why not).
  problemOf(m: { deliveryId: string; messageId: string; mailbox: string; to: readonly string[]; subject: string; text: string }): string | null;
  // Handed to the mailbox's provider once its turn comes -- unless `stillStands` (asked then) names why it may not go.
  send(r: DeliveryMailRequest, stillStands: () => Promise<string | null>): Promise<DeliveryMailAnswer>;
}

