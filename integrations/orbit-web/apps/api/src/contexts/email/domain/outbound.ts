// WHAT AN EMPLOYEE MAY PROPOSE TO SEND (0.8.2, P4-3), held before anything is kept: plain text an employee wrote, to
// addresses a person allowed it -- every recipient, a reply's sender too -- and, for a reply, the thread it continues,
// read from the mail it answers. What the mail it answers says (its sender, its subject, its headers) is the provider's
// word: an address is kept only as an allow-list keeps one (lower case, plain characters), a subject only as one line,
// and a Message-ID only as one a header can carry.
import { EMAIL_LIMITS, recipientAllowed, recipientEntryOf } from "@orbit-web/contracts";
import { isOutboundMessageId, REFERENCES_KEPT } from "./mime-builder.js";

// Characters a text never holds: controls other than a tab and a line's end, and those that reorder how text reads
// (bidirectional overrides and isolates) -- what could make a person read a mail other than as it is.
// eslint-disable-next-line no-control-regex -- control characters are what is refused
const TEXT_CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u;
const REORDERS = /[\u202a-\u202e\u2066-\u2069]/u;
// A subject is one line: no control character and no line or paragraph separator either.
// eslint-disable-next-line no-control-regex -- control characters are what is refused
const SUBJECT_BREAKS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;
// eslint-disable-next-line no-control-regex -- control characters are what is replaced
const SUBJECT_BREAKS_ALL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu;

// Why an employee's text is not one Orbit Web sends (null: it is).
export function textProblem(text: string): string | null {
  if (text.trim() === "") return "text must say something";
  if (text.length > EMAIL_LIMITS.outboundBodyChars) return `text must be at most ${EMAIL_LIMITS.outboundBodyChars} characters`;
  if (TEXT_CONTROLS.test(text)) return "text holds a control character (a tab and line breaks are all it may hold)";
  if (REORDERS.test(text)) return "text holds a character that reorders how text reads (a bidirectional override or isolate)";
  return null;
}

// Why an employee's subject is not one Orbit Web sends (null: it is).
export function subjectProblem(subject: string): string | null {
  if (subject.trim() === "") return "subject must say something";
  if (subject.length > EMAIL_LIMITS.subjectLength) return `subject must be at most ${EMAIL_LIMITS.subjectLength} characters`;
  if (SUBJECT_BREAKS.test(subject)) return "subject is one line: it holds no line break and no control character";
  if (REORDERS.test(subject)) return "subject holds a character that reorders how text reads (a bidirectional override or isolate)";
  return null;
}

// At most `max` characters, never splitting one.
const cut = (s: string, max: number): string => [...s].slice(0, max).join("");

// A reply's subject: the mail it answers' own, made one plain line, said to be a reply ("Re: ") unless it already is.
export function replySubjectOf(original: string): string {
  const line = original.replace(SUBJECT_BREAKS_ALL, " ").replace(/\s+/g, " ").trim();
  const subject = /^re\s*:/i.test(line) ? line : `Re: ${line}`.trim();
  return cut(subject, EMAIL_LIMITS.subjectLength);
}

// An address as an allow-list keeps one (lower case, plain) -- null when it is not one, or names a whole domain.
const addressOf = (v: string | null | undefined): string | null => {
  const a = recipientEntryOf(v ?? null);
  return a === null || a.startsWith("@") ? null : a;
};

const unique = (list: readonly string[]): string[] => [...new Set(list)];

// How a party the mail names that is no plain address is said: in Orbit Web's own words, never the provider's (what a
// header holds may be any text at all).
export const NOT_PLAIN = "(an address that is no plain one)";

// Whom a reply goes to.
export interface Recipients {
  to: string[];
  cc: string[];
  // Whom the mail it answers would have a reply go to, left out because they are not on the allow-list (or are no plain
  // address, said as NOT_PLAIN): named to the employee.
  left: string[];
}

// The parties of the mail a reply answers, as its provider named them.
export interface ReplyParties {
  from: string | null;
  replyTo: readonly string[];
  to: readonly string[];
  cc: readonly string[];
}

// Whom a reply goes to, every one on the allow-list: those the mail asks replies to go to (Reply-To) that are on it --
// else its sender, when on it; with `replyAll` also those it was sent to (To and Cc) that are on it, as Cc. Never the
// mailbox itself, never one address twice. A reply nobody on the allow-list would receive is refused (a string: why).
export function replyRecipients(p: ReplyParties, own: string, replyAll: boolean, allowList: readonly string[]): Recipients | string {
  const self = addressOf(own);
  const allowed = (a: string | null): a is string => a !== null && a !== self && recipientAllowed(allowList, a);
  const named = (list: readonly string[]): { ok: string[]; left: string[] } => {
    const ok: string[] = [];
    const left: string[] = [];
    for (const raw of list) {
      const a = addressOf(raw);
      if (a === self && a !== null) continue;
      if (allowed(a)) ok.push(a);
      else left.push(a ?? NOT_PLAIN);
    }
    return { ok: unique(ok), left: unique(left) };
  };
  const replyTo = named(p.replyTo);
  const from = named(p.from === null ? [] : [p.from]);
  const to = replyTo.ok.length > 0 ? replyTo.ok : from.ok;
  // Who a reply would go to without an allow-list: the Reply-To when the mail names one, else its sender.
  const left = p.replyTo.length > 0 ? (replyTo.ok.length > 0 ? replyTo.left : [...replyTo.left, ...from.left]) : from.left;
  if (to.length === 0) {
    const asked = left.length > 0 ? left.join(", ") : "nobody";
    return `a reply to it would go to ${asked}, and nobody of that is on your allow-list for this mailbox`;
  }
  const others = replyAll ? named([...p.to, ...p.cc]) : { ok: [], left: [] };
  const cc = others.ok.filter((a) => !to.includes(a));
  if (to.length > EMAIL_LIMITS.outboundRecipients || cc.length > EMAIL_LIMITS.outboundRecipients) return `a reply to it would go to more than ${EMAIL_LIMITS.outboundRecipients} addresses in To or in Cc`;
  return { to, cc, left: unique([...left, ...others.left]) };
}

// Whom a new mail goes to: each a plain address, every one on the allow-list, none twice (one in both To and Cc goes as
// To). Refused (a string: why) naming those that are not.
export function sendRecipients(to: readonly string[], cc: readonly string[], allowList: readonly string[]): { to: string[]; cc: string[] } | string {
  const plain = (list: readonly string[]): { ok: string[]; bad: string[] } => {
    const ok: string[] = [];
    const bad: string[] = [];
    for (const raw of list) {
      const a = addressOf(raw);
      if (a === null) bad.push(raw);
      else ok.push(a);
    }
    return { ok: unique(ok), bad };
  };
  const t = plain(to);
  const c = plain(cc);
  if (t.bad.length + c.bad.length > 0) return `${[...t.bad, ...c.bad].map((b) => JSON.stringify(cut(b, 80))).join(", ")} ${t.bad.length + c.bad.length === 1 ? "is" : "are"} not a plain address (no name, no route, never a whole domain)`;
  const ccOnly = c.ok.filter((a) => !t.ok.includes(a));
  if (t.ok.length === 0) return "to must name at least one address";
  if (t.ok.length > EMAIL_LIMITS.outboundRecipients || ccOnly.length > EMAIL_LIMITS.outboundRecipients) return `a mail goes to at most ${EMAIL_LIMITS.outboundRecipients} addresses in To and ${EMAIL_LIMITS.outboundRecipients} in Cc`;
  const off = [...t.ok, ...ccOnly].filter((a) => !recipientAllowed(allowList, a));
  if (off.length > 0) return `${off.join(", ")} ${off.length === 1 ? "is" : "are"} not on your allow-list for this mailbox`;
  return { to: t.ok, cc: ccOnly };
}

// The recipients of a mail not on an allow-list (none: every one is).
export const notAllowed = (allowList: readonly string[], to: readonly string[], cc: readonly string[]): string[] => [...to, ...cc].filter((a) => !recipientAllowed(allowList, a));

// The Message-IDs a header names (a References header names several, each in angle brackets), each one a header can
// carry.
export function messageIdsIn(header: string | null | undefined): string[] {
  if (header === null || header === undefined) return [];
  return (header.match(/<[^<>\s]+>/g) ?? []).filter(isOutboundMessageId);
}

// The thread a reply continues (RFC 5322 3.6.4): the References of the mail it answers -- else that mail's In-Reply-To
// -- followed by that mail's own Message-ID, the last REFERENCES_KEPT of them, none twice.
export function referencesOf(parent: { messageId: string; inReplyTo: string | null | undefined; references: string | null | undefined }): string[] {
  const before = messageIdsIn(parent.references);
  const chain = [...(before.length > 0 ? before : messageIdsIn(parent.inReplyTo).slice(0, 1)), parent.messageId];
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const id of chain.reverse()) {
    if (seen.has(id)) continue;
    seen.add(id);
    kept.unshift(id);
  }
  return kept.slice(-REFERENCES_KEPT);
}

// What an approval of a mail is given for, in one canonical form: its addresses, its subject and its text.
export const contentOf = (m: { to: readonly string[]; cc: readonly string[]; subject: string; text: string }): string => JSON.stringify({ to: m.to, cc: m.cc, subject: m.subject, text: m.text });

// Its recipients as one value an approval binds: "to:a@x,b@y;cc:c@z".
export const recipientsParam = (to: readonly string[], cc: readonly string[]): string => `to:${to.join(",")};cc:${cc.join(",")}`;
// The same, read back (null: it is nothing this wrote).
export function recipientsIn(param: string): string[] | null {
  const m = /^to:([^;]*);cc:([^;]*)$/.exec(param);
  return m === null ? null : [m[1], m[2]].flatMap((list) => (list === undefined || list === "" ? [] : list.split(",")));
}
