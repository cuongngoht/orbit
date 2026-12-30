// WHAT A PROVIDER SAYS OF A MESSAGE, bounded the same way by both adapters (0.8.2) before anything else reads it: an id
// is plain characters, a text is cut (never in the middle of a character), a date is a date, an address is one, and a
// list is only so long. What survives is still the provider's word -- and what a mail says, never an instruction.
import type { MailFolderKind } from "@orbit-web/contracts";
import { EgressError } from "../../../infra/egress/pinned-request.js";
import { EmailProviderError, isMailHeaderName, MAIL_HEADER_CHARS, type MailAddress, type MailFolder, type MailHeaders } from "../application/email-provider.port.js";
import { problemOf } from "./sign-in-protocol.js";

export const MAIL_BOUNDS = {
  id: 1024,
  subject: 1000,
  preview: 500,
  name: 200,
  address: 320,
  addresses: 50,
  attachments: 50,
  messageId: 1000,
  contentType: 255,
  fileName: 255,
  // A provider's way to a next page, as Orbit Web keeps it in a cursor.
  next: 4096,
} as const;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
export const recordOf = (v: unknown): Record<string, unknown> => (isRecord(v) ? v : {});
export const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

// The first `max` UTF-16 units of a text, never half of a character outside the basic plane.
export function cut(s: string, max: number): string {
  if (s.length <= max) return s;
  const end = max > 0 && /[\uD800-\uDBFF]/.test(s.charAt(max - 1)) ? max - 1 : max;
  return s.slice(0, end);
}

// A text the provider gave, trimmed and cut ("" when it gave none).
export const clipped = (v: unknown, max: number): string => (typeof v === "string" ? cut(v.trim(), max) : "");

// A provider's id: printable characters without a space, not too long, and never dots alone -- or null. Dots alone would
// be a path's own "." or ".." once the id is put into a request's path (encoding leaves a dot as it is), and the request
// would name another resource than the one meant.
export const idOf = (v: unknown, max: number = MAIL_BOUNDS.id): string | null => (typeof v === "string" && v.length >= 1 && v.length <= max && /^[\x21-\x7e]+$/.test(v) && !/^\.+$/.test(v) ? v : null);

// A date the provider gave, as an ISO date -- or null.
export function dateOf(v: unknown): string | null {
  const ms = typeof v === "string" ? Date.parse(v) : typeof v === "number" ? v : Number.NaN;
  return Number.isFinite(ms) && ms >= 0 && ms < 253_402_300_800_000 ? new Date(ms).toISOString() : null;
}

// An address: something@something, nothing in it a space or a bracket -- or null.
const ADDRESS = /^[^\s@<>()",;]{1,200}@[^\s@<>()",;]{1,200}$/;
export function addressOf(name: unknown, address: unknown): MailAddress | null {
  if (typeof address !== "string") return null;
  const a = address.trim();
  if (a.length > MAIL_BOUNDS.address || !ADDRESS.test(a)) return null;
  const n = clipped(name, MAIL_BOUNDS.name);
  return { name: n === "" || n === a ? null : n, address: a };
}

// A Message-ID as a header names one: <something>, or null.
export const messageIdOf = (v: unknown): string | null => {
  const t = typeof v === "string" ? v.trim() : "";
  return t.length >= 3 && t.length <= MAIL_BOUNDS.messageId && /^<[\x21-\x7e]+>$/.test(t) ? t : null;
};

// A media type as a provider names an attachment's ("application/pdf"), lower case -- else the type that says nothing.
export const contentTypeOf = (v: unknown): string => {
  const t = typeof v === "string" ? v.trim().toLowerCase().split(";")[0]?.trim() ?? "" : "";
  return t.length <= MAIL_BOUNDS.contentType && /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(t) ? t : "application/octet-stream";
};

// A byte count the provider said: a whole number, or 0.
export const sizeOf = (v: unknown): number => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : 0);

// Folders as a person chooses among them: the inbox, sent, drafts and archive first, a person's own next, junk and
// trash last -- each kind by name.
const KIND_ORDER: readonly MailFolderKind[] = ["inbox", "sent", "drafts", "archive", "other", "junk", "trash"];
export const byKindThenName = (a: MailFolder, b: MailFolder): number => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

// Why a request of a mailbox got no answer: the mailbox's turn never came (the provider's error, as it is), an answer
// larger than Orbit Web reads of it (refused: asking again changes nothing), or the way out's own problem.
export function readProblemOf(err: unknown, what: string, provider: string): EmailProviderError {
  if (err instanceof EmailProviderError) return err;
  if (err instanceof EgressError && err.problem === "too_large") return new EmailProviderError("refused", `${what}: ${provider}'s answer is larger than Orbit Web reads`);
  return problemOf(err, what);
}

// How many of a message's header fields are looked at, at most, for those Orbit Web reads.
const HEADER_FIELDS = 500;

// The headers Orbit Web reads (MAIL_HEADERS) of a message's header fields as a provider lists them (`{name, value}`): the
// first value of each, unfolded into one line -- and none longer than MAIL_HEADER_CHARS (left out, as though absent).
export function mailHeadersOf(list: unknown): MailHeaders {
  const out: MailHeaders = {};
  const seen = new Set<string>();
  for (const h of listOf(list).slice(0, HEADER_FIELDS)) {
    const { name, value } = recordOf(h);
    if (typeof name !== "string" || typeof value !== "string") continue;
    const key = name.trim().toLowerCase();
    if (!isMailHeaderName(key) || seen.has(key)) continue;
    seen.add(key);
    const line = value.replace(/[\r\n]+[ \t]*/g, " ").trim();
    if (line.length <= MAIL_HEADER_CHARS) out[key] = line;
  }
  return out;
}
