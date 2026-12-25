// A MAIL, AS ORBIT WEB SENDS ONE (0.8.2, P4-3): what an employee proposed and the account let go, written as RFC 5322
// with MIME -- plain text only, never HTML and never an attachment. Every header is a line Orbit Web wrote: a value
// holding a line break, a control character or anything else a header could be split on is REFUSED (never cleaned into
// something it did not say), a subject that is not plain ASCII is encoded (RFC 2047), a list of addresses is folded one
// address to a line, and the text travels as base64 -- so nothing an employee writes becomes a header, or a part of its
// own. Each mail says that an automation sent it (`Auto-Submitted: auto-generated`: a responder that keeps RFC 3834 does
// not answer it) and that Orbit Web did (`X-Orbit-Web-Outbound`: the outbound's id), which is how Orbit Web knows its
// own mail when it comes back.
import { EMAIL_LIMITS, isWorkforceId, recipientEntryOf } from "@orbit-web/contracts";

export interface OutboundMime {
  // The mailbox's own address.
  from: string;
  // Addresses as an allow-list keeps them (lower case, no name).
  to: readonly string[];
  cc: readonly string[];
  subject: string;
  text: string;
  // Its Message-ID, as Orbit Web made it (outboundMessageId).
  messageId: string;
  // A reply's: the Message-ID of the mail it answers, and the References it continues (the last REFERENCES_KEPT).
  inReplyTo: string | null;
  references: readonly string[];
  date: Date;
  outboundId: string;
}

export class MimeRefusal extends Error {}

// How many of a thread's Message-IDs a reply names (RFC 5322 lets References name every one; mail software reads the
// last few).
export const REFERENCES_KEPT = 10;
// A Message-ID as Orbit Web writes one into a header: printable, no space and no bracket inside, and short enough that a
// header line naming it stays far within RFC 5322's 998 characters.
const MESSAGE_ID = /^<[\x21-\x3b\x3d\x3f-\x7e]{1,250}>$/;
// The mailbox's own address as a From header carries it: RFC 5322's dot-atom -- no name, no quoted part, no comment --
// at a domain of letters, digits and hyphens.
const ATOM = "[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+";
const LABEL = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?";
const MAILBOX = new RegExp(`^(${ATOM}(?:\\.${ATOM})*)@${LABEL}(?:\\.${LABEL})+$`);
// What a header could be broken on, or hide: controls (C0, DEL, C1) and the Unicode line and paragraph separators.
// eslint-disable-next-line no-control-regex -- control characters are what is refused
const BREAKS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;
const PLAIN = /^[\x20-\x7e]*$/;
const CRLF = "\r\n";

const refuse = (why: string): never => {
  throw new MimeRefusal(why);
};

export const isOutboundMessageId = (v: unknown): v is string => typeof v === "string" && MESSAGE_ID.test(v);

// Whether a mail can be sent from this address: one a From header carries as it is.
export function isMailboxAddress(v: string): boolean {
  const local = MAILBOX.exec(v)?.[1];
  return v.length <= EMAIL_LIMITS.addressLength && local !== undefined && local.length <= 64;
}

// The Message-ID Orbit Web gives an outbound: its id at the mailbox's domain (null: not a mailbox a mail is sent from).
export function outboundMessageId(outboundId: string, mailbox: string): string | null {
  if (!isWorkforceId(outboundId) || !isMailboxAddress(mailbox)) return null;
  return `<${outboundId}@${mailbox.slice(mailbox.lastIndexOf("@") + 1).toLowerCase()}>`;
}

const recipient = (v: string): string => (recipientEntryOf(v) === v && !v.startsWith("@") ? v : refuse("A recipient is not an address Orbit Web writes into a mail"));

// A list of addresses, one to a line.
function addressList(list: readonly string[]): string {
  if (list.length > EMAIL_LIMITS.outboundRecipients) refuse(`A mail names at most ${EMAIL_LIMITS.outboundRecipients} recipients in each of To and Cc`);
  return list.map(recipient).join(`,${CRLF} `);
}

const messageId = (v: string | null, what: string): string => (isOutboundMessageId(v) ? v : refuse(`${what} is not a Message-ID Orbit Web writes into a mail`));

// A subject as a header carries it: plain ASCII as it is; anything else -- and plain ASCII that would read as an encoded
// word -- as RFC 2047 encoded words, each at most 75 characters and never splitting a character, one to a line.
export function subjectHeader(subject: string): string {
  if (BREAKS.test(subject)) refuse("A subject is one line: it holds no line break and no control character");
  if (PLAIN.test(subject) && !subject.includes("=?")) return subject;
  const words: string[] = [];
  let chunk = "";
  for (const ch of subject) {
    if (Buffer.byteLength(chunk + ch, "utf8") > 45) {
      words.push(chunk);
      chunk = "";
    }
    chunk += ch;
  }
  if (chunk !== "") words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, "utf8").toString("base64")}?=`).join(`${CRLF} `);
}

// RFC 5322's date, in UTC: "Fri, 04 Dec 2026 09:30:00 +0000".
export function dateHeader(d: Date): string {
  const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${DAYS[d.getUTCDay()]}, ${two(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())} +0000`;
}

// The text, its lines ended as mail ends them, as base64 in lines of 76.
function bodyOf(text: string): string {
  const crlf = text.replace(/\r\n?|\n/g, CRLF);
  return (Buffer.from(crlf, "utf8").toString("base64").match(/.{1,76}/g) ?? []).join(CRLF);
}

// The whole mail, as its provider is handed it.
export function mimeOf(m: OutboundMime): string {
  if (m.to.length === 0) refuse("A mail goes to someone: it names no recipient");
  if (!isMailboxAddress(m.from)) refuse("The mailbox's address is not one a mail is sent from");
  if (!isWorkforceId(m.outboundId)) refuse("An outbound's id is Orbit Web's own");
  if (m.references.length > REFERENCES_KEPT) refuse(`A reply names at most ${REFERENCES_KEPT} earlier mails of its thread`);
  const headers = [
    `From: ${m.from}`,
    `To: ${addressList(m.to)}`,
    ...(m.cc.length > 0 ? [`Cc: ${addressList(m.cc)}`] : []),
    `Subject: ${subjectHeader(m.subject)}`,
    `Date: ${dateHeader(m.date)}`,
    `Message-ID: ${messageId(m.messageId, "Its Message-ID")}`,
    ...(m.inReplyTo === null ? [] : [`In-Reply-To: ${messageId(m.inReplyTo, "The mail it answers")}`]),
    ...(m.references.length === 0 ? [] : [`References: ${m.references.map((r) => messageId(r, "A mail of its thread")).join(`${CRLF} `)}`]),
    "Auto-Submitted: auto-generated",
    `X-Orbit-Web-Outbound: ${m.outboundId}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
  ];
  return `${headers.join(CRLF)}${CRLF}${CRLF}${bodyOf(m.text)}${CRLF}`;
}
