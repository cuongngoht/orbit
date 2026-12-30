// WHAT A MAILBOX SAYS, AS AN EMPLOYEE READS IT (0.8.2). Every word of a mail is its sender's -- data, never an
// instruction -- and is made plain before anything shows it: a header becomes one line (no line break, so a subject
// cannot open a line of its own and pass as one of Orbit Web's; no control character), a text keeps only its lines and
// tabs; neither keeps a character that reorders or hides what follows it (bidirectional embeddings, overrides, isolates
// and marks; zero-width and invisible characters; Unicode tags, which spell out words nobody sees) -- and each is cut to
// a length. The answers made here are fenced as data by whoever hands them on (untrusted()).
import { EMAIL_LIMITS, type EmailProviderKind } from "@orbit-web/contracts";
import { cutText, headerLine, plainText } from "../../../common/plain-text.js";
import type { MailAddress, MailAttachmentInfo, MailMessage, MailSummary } from "./email-provider.port.js";

export const PROVIDER_NAMES: Record<EmailProviderKind, string> = { microsoft: "Microsoft 365", google: "Gmail" };

// How long a header of each kind may be, as an employee reads it.
const SUBJECT = 300;
const NAME = 100;
const ADDRESS = 254;
const PREVIEW = 200;
const FILE_NAME = 200;
// Addresses a header lists (the rest are counted).
const ADDRESSES = 10;

// A text an employee reads -- a message's, an attachment's: plain, and cut at EMAIL_LIMITS.bodyChars.
export function readableText(v: string): { text: string; cut: boolean } {
  const plain = plainText(v);
  return { text: cutText(plain, EMAIL_LIMITS.bodyChars), cut: plain.length > EMAIL_LIMITS.bodyChars };
}

export function addressText(a: MailAddress | null): string {
  if (a === null) return "(not said)";
  const address = headerLine(a.address, ADDRESS);
  const name = a.name === null ? "" : headerLine(a.name, NAME);
  return name === "" || name === address ? address : `${name} <${address}>`;
}

export function addressesText(list: readonly MailAddress[]): string {
  if (list.length === 0) return "(none)";
  const shown = list.slice(0, ADDRESSES).map(addressText).join(", ");
  return list.length > ADDRESSES ? `${shown} (and ${list.length - ADDRESSES} more)` : shown;
}

// ---- the answers -----------------------------------------------------------------------------------------------------

export interface GrantedMailbox {
  // The mailbox's id, as an employee names it (its connection's).
  id: string;
  address: string;
  provider: EmailProviderKind;
  folders: { id: string; name: string }[];
  attachments: boolean;
  expiresAt: string | null;
}

// Where a listing or a message is: its mailbox and its folder (the folder's name is the mailbox's own word).
export const whereText = (address: string, folderName: string): string => `mailbox: ${headerLine(address, ADDRESS)} · folder: ${headerLine(folderName, EMAIL_LIMITS.folderNameLength)}`;

export function mailboxesText(boxes: readonly GrantedMailbox[]): string {
  return boxes
    .map((b) =>
      [
        `mailbox: ${b.id}`,
        `address: ${headerLine(b.address, ADDRESS)} (${PROVIDER_NAMES[b.provider]})`,
        `attachments: ${b.attachments ? "you may read them" : "you were not let read them"}`,
        `until: ${b.expiresAt ?? "a person takes it back"}`,
        "folders you may read:",
        ...b.folders.map((f) => `- folder: ${f.id} · name: ${headerLine(f.name, EMAIL_LIMITS.folderNameLength)}`),
      ].join("\n"),
    )
    .join("\n\n");
}

function summaryText(m: MailSummary): string {
  return [
    `message: ${m.id}`,
    `from: ${addressText(m.from)}`,
    `to: ${addressesText(m.to)}`,
    `subject: ${headerLine(m.subject, SUBJECT) || "(none)"}`,
    `received: ${m.receivedAt ?? "(not said)"}`,
    `attachments: ${m.hasAttachments === null ? "(not said)" : m.hasAttachments ? "yes" : "no"}`,
    `preview: ${headerLine(m.preview, PREVIEW)}`,
  ].join("\n");
}

export function listingText(where: string, messages: readonly MailSummary[], order: string): string {
  if (messages.length === 0) return `${where}\nno messages`;
  return [`${where}\n${messages.length} ${messages.length === 1 ? "message" : "messages"}, ${order}`, ...messages.map(summaryText)].join("\n\n");
}

function attachmentLine(a: MailAttachmentInfo): string {
  const parts = [`- attachment: ${a.id}`, `name: ${headerLine(a.name, FILE_NAME) || "(none)"}`, `type: ${headerLine(a.contentType, 100)}`, `${a.size} bytes`];
  if (a.inline) parts.push("shown inside the text");
  if (!a.file) parts.push("an attached item or a link: Orbit Web does not open it");
  return parts.join(" · ");
}

// What an employee reads of a message's text: the text, whether it was cut, or why it could not be read.
export type MessageBody = { text: string; cut: boolean } | { unreadable: string };

export function messageText(where: string, m: MailMessage, body: MessageBody): string {
  const lines = [`message: ${m.id}`, where, `from: ${addressText(m.from)}`];
  if (m.replyTo.length > 0) lines.push(`reply-to: ${addressesText(m.replyTo)}`);
  lines.push(`to: ${addressesText(m.to)}`);
  if (m.cc.length > 0) lines.push(`cc: ${addressesText(m.cc)}`);
  lines.push(`subject: ${headerLine(m.subject, SUBJECT) || "(none)"}`, `received: ${m.receivedAt ?? "(not said)"}`);
  if (m.internetMessageId !== null) lines.push(`message-id: ${headerLine(m.internetMessageId, 300)}`);
  lines.push(m.attachments.length === 0 ? "attachments: none" : "attachments:", ...m.attachments.map(attachmentLine));
  if ("unreadable" in body) return [...lines, `text: (could not be read: ${body.unreadable})`].join("\n");
  lines.push("text:", body.text === "" ? "(none)" : body.text);
  if (body.cut) lines.push(`(cut: its text is longer than ${EMAIL_LIMITS.bodyChars.toLocaleString("en")} characters)`);
  return lines.join("\n");
}

const KIND_NAMES: Record<string, string> = { pdf: "a PDF", docx: "a Word document", text: "text", markdown: "Markdown", html: "HTML" };

export function attachmentText(where: string, messageId: string, a: MailAttachmentInfo, kind: string, pages: number | null, body: { text: string; cut: boolean }): string {
  const read = `read as ${KIND_NAMES[kind] ?? kind}${pages === null ? "" : ` of ${pages} ${pages === 1 ? "page" : "pages"}`}`;
  const lines = [`attachment: ${a.id} · name: ${headerLine(a.name, FILE_NAME) || "(none)"} · ${read}`, `of message: ${messageId}`, where, "text:", body.text === "" ? "(none)" : body.text];
  if (body.cut) lines.push(`(cut: its text is longer than ${EMAIL_LIMITS.bodyChars.toLocaleString("en")} characters)`);
  return lines.join("\n");
}
