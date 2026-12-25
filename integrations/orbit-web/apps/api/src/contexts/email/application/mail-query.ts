// A SEARCH OF A MAILBOX, as an employee asks one (0.8.2): never the provider's own syntax (Graph's KQL, Gmail's search
// box), which an employee could bend to reach past what it asked -- only four things, each held to what cannot be read
// as an operator there:
//   text     words of letters and digits (a word may hold . @ _ ' - after its first character), matched in any case
//   from     a sender's address
//   after    received on or after this day (YYYY-MM-DD, UTC)
//   before   received before this day
// Each adapter writes them in its provider's syntax (infrastructure/), and checks them again as it does.
import { EMAIL_LIMITS } from "@orbit-web/contracts";
import type { MailQuery } from "./email-provider.port.js";

// A word: no quote, backslash, colon, parenthesis, asterisk or space, and never a leading mark (`-word` excludes, in
// both providers' syntax).
const WORD = /^[\p{L}\p{N}][\p{L}\p{N}.@_'-]*$/u;
// A sender's address: plain characters only, no quote, space, parenthesis or colon.
const ADDRESS = /^[A-Za-z0-9._%+'-]{1,64}@[A-Za-z0-9.-]{1,253}$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const FIELDS = ["text", "from", "after", "before"];

// The words of a search, lower case (so `OR`, `AND`, `NOT` are words, never operators), or null when one is not a word.
export function queryWords(text: string): string[] | null {
  const words = text.trim().split(/\s+/u).filter((w) => w !== "");
  return words.length > 0 && words.length <= 20 && words.every((w) => WORD.test(w)) ? words.map((w) => w.toLowerCase()) : null;
}

export const isQueryAddress = (v: string): boolean => v.length <= EMAIL_LIMITS.addressLength && ADDRESS.test(v) && !v.includes("..");

// A day as YYYY-MM-DD that is a day of the calendar, as [year, month, day] -- or null.
export function queryDay(v: string): [number, number, number] | null {
  const m = DAY.exec(v);
  if (m === null) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const at = new Date(Date.UTC(y, mo - 1, d));
  return y >= 1970 && at.getUTCFullYear() === y && at.getUTCMonth() === mo - 1 && at.getUTCDate() === d ? [y, mo, d] : null;
}

// Whether a query holds only what these rules let through (what an adapter asks before writing it).
export function isSafeQuery(q: MailQuery): boolean {
  return (q.text === null || (q.text.length <= EMAIL_LIMITS.queryChars && queryWords(q.text) !== null)) && (q.from === null || isQueryAddress(q.from)) && (q.after === null || queryDay(q.after) !== null) && (q.before === null || queryDay(q.before) !== null);
}

const optional = (v: unknown): string | null | undefined => (v === undefined || v === null ? null : typeof v === "string" ? v.trim() || null : undefined);

// A search as an employee's tool call names it: at least one of the four, each as the rules above say.
export function mailQueryOf(args: Record<string, unknown>, errors: string[]): MailQuery {
  const [text, from, after, before] = FIELDS.map((f) => optional(args[f]));
  if (text === undefined || (text !== null && (text.length > EMAIL_LIMITS.queryChars || queryWords(text) === null))) errors.push(`text must be up to 20 words of letters and digits (a word may hold . @ _ ' - after its first character), at most ${EMAIL_LIMITS.queryChars} characters`);
  if (from === undefined || (from !== null && !isQueryAddress(from))) errors.push("from must be an email address");
  if (after === undefined || (after !== null && queryDay(after) === null)) errors.push("after must be a day, YYYY-MM-DD");
  if (before === undefined || (before !== null && queryDay(before) === null)) errors.push("before must be a day, YYYY-MM-DD");
  if ([text, from, after, before].every((v) => v === null)) errors.push("name text, from, after or before to search for");
  return { text: text ?? null, from: from ?? null, after: after ?? null, before: before ?? null };
}
