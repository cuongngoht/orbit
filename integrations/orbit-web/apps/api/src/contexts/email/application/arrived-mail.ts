// A MAIL THAT ARRIVED, AS AN EVENT (0.8.2, P4-3; pure): what an email source takes of one mail its folder received.
//
//   - its id is the provider's own for the message (an immutable id at Microsoft, Gmail's id) -- or a digest of one no
//     event id can be (longer than an event id may be, or not plain characters);
//   - a digest of its Message-ID names it too (its body key): a mail its provider names again by another id, or one the
//     mailbox received twice, is the same mail, taken once;
//   - what it says is what the mail IS -- who sent it, to whom, its subject, when, whether it answers a mail, whether it
//     has attachments -- never a word of its text: a name and the subject made one plain line each, as an employee reads
//     them (headerLine), and lists of addresses cut short;
//   - it starts nothing -- it is kept IGNORED, so it is seen -- when the mailbox sent it itself or Orbit Web did
//     (`own_mail`); when a machine sent it by itself: Auto-Submitted other than "no" (RFC 3834), Precedence bulk, junk
//     or auto_reply, or another's X-Orbit-Web-Outbound (`auto_reply`); or when work it started would be deeper in
//     automation than any chain goes (`too_deep`);
//   - its causal depth is one more than that of the deepest of Orbit Web's own mails it answers -- named by its
//     In-Reply-To or References, else the provider's thread they went into -- and 0 when it answers none of them.
import { AUTOMATION_LIMITS, isWorkforceId } from "@orbit-web/contracts";
import { createHash } from "node:crypto";
import { cutText, headerLine } from "../../../common/plain-text.js";
import { messageIdsIn } from "../domain/outbound.js";
import type { MailAddress, MailArrival, MailHeaders } from "./email-provider.port.js";
import type { ArrivedMail, MailIgnoredReason } from "./mail-events.port.js";

// How long what an event says of a mail may be: a subject and a name as an employee reads them, and so many addresses
// of each list (an event's fields are bounded: what does not fit is left out).
const SUBJECT_CHARS = 300;
const NAME_CHARS = 100;
const ADDRESSES = 20;
// The Message-IDs of the mails a mail answers that are looked for among Orbit Web's own.
export const ANSWERED_IDS = 20;
// The column the depth is kept in takes no more.
const DEPTH_CEILING = 100;

const EXTERNAL_ID = /^[\x21-\x7e]{1,200}$/;
const AUTOMATIC_PRECEDENCE = new Set(["bulk", "junk", "auto_reply"]);

const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");

// The event's own id: the provider's id for the message, or a digest of one no event id can be.
export const externalIdOf = (messageId: string): string => (EXTERNAL_ID.test(messageId) ? messageId : `sha256:${sha256(messageId)}`);

// What else names the mail: a digest of its Message-ID, in lower case (null: it has none).
export const bodyKeyOf = (internetMessageId: string | null): string | null => (internetMessageId === null ? null : sha256(`email-imid\u0000${internetMessageId.toLowerCase()}`));

// The outbound of Orbit Web's a mail says it is (its X-Orbit-Web-Outbound), when it names one by an id Orbit Web gives.
export function outboundIdOf(headers: MailHeaders): string | null {
  const v = headers["x-orbit-web-outbound"]?.trim().toLowerCase();
  return v !== undefined && isWorkforceId(v) ? v : null;
}

// The Message-IDs of the mails a mail answers, its In-Reply-To first, none twice -- what is looked for among Orbit Web's
// own mails.
export function answeredIdsOf(headers: MailHeaders): string[] {
  const ids = [...messageIdsIn(headers["in-reply-to"]), ...messageIdsIn(headers.references).reverse()];
  return [...new Set(ids)].slice(0, ANSWERED_IDS);
}

// Whether a machine sent the mail by itself: an automatic reply, a notice, a bulk mailing (RFC 3834's Auto-Submitted --
// any value but "no" -- and the Precedence such senders write).
export function isAutomatic(headers: MailHeaders): boolean {
  const submitted = (headers["auto-submitted"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (submitted !== "" && submitted !== "no") return true;
  return AUTOMATIC_PRECEDENCE.has((headers.precedence ?? "").trim().toLowerCase());
}

const domainOf = (address: string): string => address.slice(address.lastIndexOf("@") + 1).toLowerCase();
const nameOf = (a: MailAddress): string | null => {
  const n = a.name === null ? "" : headerLine(a.name, NAME_CHARS);
  return n === "" ? null : n;
};
const addressesOf = (list: readonly MailAddress[]): Array<{ address: string; name: string | null }> => list.slice(0, ADDRESSES).map((a) => ({ address: a.address, name: nameOf(a) }));

// What Orbit Web knows of a mail beside the mail: where it arrived, and which of Orbit Web's own mails it is or answers.
export interface ArrivalContext {
  connectionId: string;
  // The connected mailbox's own address.
  mailbox: string;
  folder: { id: string; name: string };
  // The mail is one of Orbit Web's own of this account (its X-Orbit-Web-Outbound names one of them).
  ownOutbound: boolean;
  // The causal depth of the deepest of Orbit Web's own mails it answers (null: it answers none of them).
  answeredDepth: number | null;
}

function ignoredOf(a: MailArrival, ctx: ArrivalContext, depth: number): MailIgnoredReason | null {
  if (ctx.ownOutbound || (a.from !== null && a.from.address.toLowerCase() === ctx.mailbox.toLowerCase())) return "own_mail";
  if (isAutomatic(a.headers) || a.headers["x-orbit-web-outbound"] !== undefined) return "auto_reply";
  return depth > AUTOMATION_LIMITS.maxCausalDepth ? "too_deep" : null;
}

// The mail as an event of the sources that watch its folder (null: it says no time it was received, so it cannot be
// told apart from mail received before a source was made -- nothing takes it).
export function arrivedMailOf(a: MailArrival, ctx: ArrivalContext): ArrivedMail | null {
  if (a.receivedAt === null) return null;
  const depth = ctx.answeredDepth === null ? 0 : Math.min(ctx.answeredDepth + 1, DEPTH_CEILING);
  const fields = {
    message: { id: a.id, internetMessageId: a.internetMessageId, threadId: a.threadId },
    mailbox: ctx.mailbox,
    folder: { id: ctx.folder.id, name: headerLine(ctx.folder.name, NAME_CHARS) },
    from: a.from === null ? null : { address: a.from.address, name: nameOf(a.from), domain: domainOf(a.from.address) },
    to: addressesOf(a.to),
    cc: addressesOf(a.cc),
    replyTo: addressesOf(a.replyTo),
    subject: cutText(headerLine(a.subject, SUBJECT_CHARS), SUBJECT_CHARS),
    receivedAt: a.receivedAt,
    hasAttachments: a.hasAttachments,
    isReply: a.headers["in-reply-to"] !== undefined,
    answersOwnMail: ctx.answeredDepth !== null,
  };
  return {
    connectionId: ctx.connectionId,
    folderId: ctx.folder.id,
    externalEventId: externalIdOf(a.id),
    bodyKey: bodyKeyOf(a.internetMessageId),
    receivedAt: a.receivedAt,
    fields,
    causalDepth: depth,
    ignored: ignoredOf(a, ctx, depth),
  };
}
