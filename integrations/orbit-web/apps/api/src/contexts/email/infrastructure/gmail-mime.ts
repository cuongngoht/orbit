// A GMAIL MESSAGE, AS ITS PARTS (0.8.2). `format=full` answers a tree of MIME parts, which a stranger who sent the mail
// shaped: it is walked at most MIME_DEPTH levels deep and MIME_PARTS parts in all, for its text -- the first plain-text
// part that is not an attachment, else the first HTML one -- and its attachments, each named by its PART id (Gmail's id
// for an attachment's content changes from one read of the message to the next: it is looked up by part id each time it
// is read). Headers are read the way a mail writes them: an address list, a name in quotes, words encoded as RFC 2047
// says (Gmail may hand them on as written), each bounded.
import type { MailAddress } from "../application/email-provider.port.js";
import { addressOf, clipped, contentTypeOf, cut, idOf, listOf, MAIL_BOUNDS, recordOf, sizeOf } from "./mail-fields.js";

export const MIME_DEPTH = 10;
export const MIME_PARTS = 200;
// Headers of one part read, at most, and how long one's value may be.
const HEADERS = 200;
const HEADER_CHARS = 16_384;

export interface MimeText {
  kind: "text" | "html";
  // Its content, base64url -- or null when Gmail keeps it apart (`attachmentId`), as it does a large part.
  data: string | null;
  attachmentId: string | null;
  size: number;
  charset: string;
}

export interface MimeFile {
  partId: string;
  name: string;
  contentType: string;
  size: number;
  inline: boolean;
  // Where its content is: in the part (small ones), or apart, by this id (good for this read only).
  data: string | null;
  attachmentId: string | null;
}

export interface MimeWalk {
  text: MimeText | null;
  files: MimeFile[];
  // The message's parts went deeper, or were more, than were read.
  truncated: boolean;
}

// A part's headers, by name in lower case: the first value of each.
export function headersOf(v: unknown): Map<string, string> {
  const headers = new Map<string, string>();
  for (const h of listOf(v).slice(0, HEADERS)) {
    const { name, value } = recordOf(h);
    if (typeof name !== "string" || typeof value !== "string") continue;
    const key = name.trim().toLowerCase();
    if (!headers.has(key)) headers.set(key, value.length > HEADER_CHARS ? value.slice(0, HEADER_CHARS) : value);
  }
  return headers;
}

const PART_ID = /^\d{1,6}(\.\d{1,6}){0,20}$/;

export function walkMime(payload: unknown): MimeWalk {
  const stack: Array<{ part: Record<string, unknown>; depth: number }> = [{ part: recordOf(payload), depth: 0 }];
  const files: MimeFile[] = [];
  let plain: MimeText | null = null;
  let html: MimeText | null = null;
  let seen = 0;
  let truncated = false;
  while (stack.length > 0) {
    if (seen === MIME_PARTS) {
      truncated = true;
      break;
    }
    seen += 1;
    const { part, depth } = stack.pop() as { part: Record<string, unknown>; depth: number };
    const headers = headersOf(part.headers);
    const type = contentTypeOf(part.mimeType);
    const disposition = (headers.get("content-disposition") ?? "").trim().toLowerCase();
    const name = clipped(part.filename, MAIL_BOUNDS.fileName);
    // An attachment: named, or said to be one -- never walked into.
    if (name !== "" || disposition.startsWith("attachment")) {
      const file = fileOf(part, name, type, disposition);
      if (file !== null && files.length < MAIL_BOUNDS.attachments) files.push(file);
      continue;
    }
    const children = listOf(part.parts);
    if (type.startsWith("multipart/") || children.length > 0) {
      if (depth === MIME_DEPTH) truncated = true;
      // The first child is read first.
      else for (let i = children.length - 1; i >= 0; i -= 1) stack.push({ part: recordOf(children[i]), depth: depth + 1 });
      continue;
    }
    if (type === "text/plain" && plain === null) plain = textOf(part, "text", headers);
    else if (type === "text/html" && html === null) html = textOf(part, "html", headers);
  }
  return { text: plain ?? html, files, truncated };
}

function fileOf(part: Record<string, unknown>, name: string, contentType: string, disposition: string): MimeFile | null {
  const partId = typeof part.partId === "string" && PART_ID.test(part.partId) ? part.partId : null;
  if (partId === null) return null;
  const body = recordOf(part.body);
  return { partId, name: name || "attachment", contentType, size: sizeOf(body.size), inline: disposition.startsWith("inline"), data: typeof body.data === "string" ? body.data : null, attachmentId: idOf(body.attachmentId, 4096) };
}

function textOf(part: Record<string, unknown>, kind: "text" | "html", headers: Map<string, string>): MimeText {
  const body = recordOf(part.body);
  return { kind, data: typeof body.data === "string" ? body.data : null, attachmentId: idOf(body.attachmentId, 4096), size: sizeOf(body.size), charset: charsetOf(headers.get("content-type")) };
}

// The charset a Content-Type names ("utf-8" when it names none, or one that is not a charset's name).
export function charsetOf(contentType: string | undefined): string {
  const m = /;\s*charset\s*=\s*"?([A-Za-z0-9._:-]{1,40})"?/i.exec(contentType ?? "");
  return m?.[1]?.toLowerCase() ?? "utf-8";
}

// Bytes as text in a charset; one this runtime does not know is read as UTF-8 (nothing is refused for its charset).
export function decodeText(bytes: Uint8Array, charset: string): string {
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

// Words a header encoded as RFC 2047 says (`=?utf-8?B?…?=`, `=?iso-8859-1?Q?…?=`), decoded; a header Gmail already decoded
// is as it was. Two encoded words with only space between them are one text.
const ENCODED = /=\?([A-Za-z0-9._-]{1,40})(?:\*[A-Za-z-]{1,20})?\?([BbQq])\?([^?\s]{0,2000})\?=/g;
export function decodeWords(s: string): string {
  return s.replace(/(\?=)\s+(?==\?)/g, "$1").replace(ENCODED, (_all, charset: string, encoding: string, text: string) => decodeText(encoding.toUpperCase() === "B" ? Buffer.from(text, "base64") : qBytes(text), charset));
}

function qBytes(text: string): Buffer {
  const out: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charAt(i);
    const hex = text.slice(i + 1, i + 3);
    if (c === "_") out.push(0x20);
    else if (c === "=" && /^[0-9A-Fa-f]{2}$/.test(hex)) {
      out.push(Number.parseInt(hex, 16));
      i += 2;
    } else out.push(text.charCodeAt(i) & 0xff);
  }
  return Buffer.from(out);
}

// A header's text: decoded, on one line, cut.
export const headerText = (v: string | undefined, max: number): string => cut(decodeWords(v ?? "").replace(/\s+/g, " ").trim(), max);

// The addresses of an address-list header -- `"Lovelace, Ada" <ada@x.example>, bob@y.example` -- up to
// MAIL_BOUNDS.addresses: a comma inside quotes or angle brackets separates nothing, and what is no address is skipped.
export function addressesOf(header: string | undefined): MailAddress[] {
  const out: MailAddress[] = [];
  let current = "";
  let quoted = false;
  let angle = false;
  let escaped = false;
  const take = (): void => {
    const a = oneAddress(current);
    if (a !== null && out.length < MAIL_BOUNDS.addresses) out.push(a);
    current = "";
  };
  for (const ch of (header ?? "").slice(0, HEADER_CHARS)) {
    if (escaped) escaped = false;
    else if (quoted && ch === "\\") escaped = true;
    else if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === "<") angle = true;
    else if (!quoted && ch === ">") angle = false;
    else if (!quoted && !angle && ch === ",") {
      take();
      continue;
    }
    current += ch;
  }
  take();
  return out;
}

function oneAddress(s: string): MailAddress | null {
  const t = s.trim();
  const m = /^(.*)<([^<>]*)>\s*$/s.exec(t);
  if (m === null) return addressOf(null, t);
  const name = decodeWords((m[1] ?? "").trim())
    .replace(/^"(.*)"$/s, "$1")
    .replace(/\\(.)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return addressOf(name, m[2] ?? "");
}

// A Gmail snippet's text: Gmail writes it with HTML's escapes for a few characters.
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
export function unescapeSnippet(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|[a-z]{2,6});/g, (all, ref: string) => {
    if (ref.startsWith("#")) {
      const code = ref[1] === "x" ? Number.parseInt(ref.slice(2), 16) : Number.parseInt(ref.slice(1), 10);
      return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : all;
    }
    return NAMED[ref] ?? all;
  });
}
