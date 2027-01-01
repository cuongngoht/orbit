// WHAT AN EMPLOYEE MAY PROPOSE TO SEND, AS ITS TOOLS (0.8.2, P4-3): a reply to a mail it may read -- drafted, or proposed
// -- and a new mail, offered only while a mailbox it may use lets it reply or send, by a sign-in that may send. What the
// tools do is OutboundService's; here are their names, their words (Orbit Web's own: no mailbox's word is in one) and
// what their arguments must be.
import { Inject, Injectable } from "@nestjs/common";
import { EMAIL_LIMITS } from "@orbit-web/contracts";
import type { GovernanceContext } from "../../../modules/auth/principal.js";
import type { ConnectorTools } from "../../execution/application/connector-tools.port.js";
import type { ToolAnswer, ToolSpec } from "../../execution/application/tools.service.js";
import { MAIL_BOUNDS } from "../infrastructure/mail-fields.js";
import { ReadableMailboxes } from "./readable-mailboxes.js";
import { MailRefusal } from "./email-broker.js";
import { OutboundService, proposerOf, type Proposer } from "./outbound.service.js";

const obj = (properties: Record<string, unknown>, required: string[]): Record<string, unknown> => ({ type: "object", properties, required, additionalProperties: false });
const str = (description: string, maxLength: number) => ({ type: "string", description, maxLength });
const addresses = (description: string) => ({ type: "array", description, items: { type: "string", maxLength: EMAIL_LIMITS.addressLength }, maxItems: EMAIL_LIMITS.outboundRecipients });

const MAILBOX = str("The mailbox's id (or its address), as email_mailboxes names it.", EMAIL_LIMITS.addressLength);
const FOLDER = str("The folder (Outlook) or label (Gmail) the message is in: its id, or its name, as email_mailboxes names them.", EMAIL_LIMITS.folderIdLength);
const MESSAGE = str("The id of the message you reply to, as email_list or email_search named it.", MAIL_BOUNDS.id);
const TEXT = str(`The mail's text: plain text, at most ${EMAIL_LIMITS.outboundBodyChars} characters (no HTML, no attachment).`, EMAIL_LIMITS.outboundBodyChars);
const REPLY_ALL = { type: "boolean", description: "Also to those the message was sent to (its To and Cc) that are on your allow-list, as Cc. Without it: no." };
const DRAFT = str("The id of a draft email_draft_reply made: proposed as it was drafted. Name it alone.", 36);

const WHOM = "It goes to whom the message asks replies to go to (its Reply-To) that are on your allow-list for that mailbox -- else to its sender, when on it; with replyAll also, as Cc, those it was sent to that are on it. Whoever is not on it is left out, and named to you.";
const DECIDED = "The account's policy decides it: Orbit Web sends it next, asks the account's owner to approve it first, or refuses it. A mailbox's provider that takes a mail says only that it took it to send -- never that anyone received it.";

const DRAFT_REPLY: ToolSpec = {
  name: "email_draft_reply",
  description: `Draft a reply to a message of a folder you may read, for you to propose later: Orbit Web writes it (plain text) and keeps it, and nothing sends it by itself. ${WHOM} Propose it with email_propose_reply and its draft id.`,
  inputSchema: obj({ mailbox: MAILBOX, folder: FOLDER, message: MESSAGE, text: TEXT, replyAll: REPLY_ALL }, ["mailbox", "folder", "message", "text"]),
};
const PROPOSE_REPLY: ToolSpec = {
  name: "email_propose_reply",
  description: `Propose a reply to a message of a folder you may read (mailbox, folder, message and text) -- or a draft you made (draft, alone). ${WHOM} ${DECIDED}`,
  inputSchema: obj({ mailbox: MAILBOX, folder: FOLDER, message: MESSAGE, text: TEXT, replyAll: REPLY_ALL, draft: DRAFT }, []),
};
const PROPOSE_SEND: ToolSpec = {
  name: "email_propose_send",
  description: `Propose a new mail from a mailbox you may send from, to plain addresses on your allow-list for it: at most ${EMAIL_LIMITS.outboundRecipients} in To and ${EMAIL_LIMITS.outboundRecipients} in Cc. ${DECIDED}`,
  inputSchema: obj(
    {
      mailbox: MAILBOX,
      to: addresses("Whom it goes to: plain addresses (no name), each on your allow-list for this mailbox."),
      cc: addresses("Whom it is copied to: plain addresses, each on your allow-list for this mailbox."),
      subject: str(`Its subject: one line, at most ${EMAIL_LIMITS.subjectLength} characters.`, EMAIL_LIMITS.subjectLength),
      text: TEXT,
    },
    ["mailbox", "to", "subject", "text"],
  ),
};
const NAMES = new Set([DRAFT_REPLY, PROPOSE_REPLY, PROPOSE_SEND].map((t) => t.name));

const answer = (text: string, isError = false): ToolAnswer => ({ text, isError });

function refuse(message: string): never {
  throw new MailRefusal(message);
}

function textOf(v: unknown, field: string): string {
  if (typeof v !== "string") refuse(`${field} must be text.`);
  return v;
}

function replyAllOf(v: unknown): boolean {
  if (v === undefined || v === null) return false;
  if (typeof v !== "boolean") refuse("replyAll must be true or false.");
  return v;
}

function addressesOf(v: unknown, field: string): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || !v.every((x): x is string => typeof x === "string")) return refuse(`${field} must be a list of addresses.`);
  if (v.length > EMAIL_LIMITS.outboundRecipients) refuse(`${field} names at most ${EMAIL_LIMITS.outboundRecipients} addresses.`);
  return v;
}

@Injectable()
export class EmailSendTools implements ConnectorTools {
  constructor(
    @Inject(ReadableMailboxes) private readonly grants: ReadableMailboxes,
    @Inject(OutboundService) private readonly outbound: OutboundService,
  ) {}

  // The tools, only while a mailbox the employee may use now lets it reply (or send) by a sign-in that may send.
  async tools(orbitId: string, employeeId: string): Promise<ToolSpec[]> {
    const sendable = (await this.grants.readable(orbitId, employeeId)).filter((g) => g.canSend);
    return [...(sendable.some((g) => g.reply) ? [DRAFT_REPLY, PROPOSE_REPLY] : []), ...(sendable.some((g) => g.send) ? [PROPOSE_SEND] : [])];
  }

  owns(name: string): boolean {
    return NAMES.has(name);
  }

  namedBy(): readonly string[] {
    return ["email.send"];
  }

  async call(ctx: GovernanceContext, orbitId: string, employeeId: string, name: string, args: Record<string, unknown>): Promise<ToolAnswer> {
    const uses = new Set<string>();
    const said = await this.answered(ctx, orbitId, employeeId, name, args, uses);
    return uses.size === 0 ? said : { ...said, uses: [...uses] };
  }

  // `uses`: the grants a mailbox is asked under while the mail is proposed (a reply reads the mail it answers).
  private async answered(ctx: GovernanceContext, orbitId: string, employeeId: string, name: string, args: Record<string, unknown>, uses: Set<string>): Promise<ToolAnswer> {
    try {
      const p: Proposer = { ...proposerOf(ctx, orbitId, employeeId), uses };
      if (name === DRAFT_REPLY.name) return await this.outbound.reply(p, args, textOf(args.text, "text"), replyAllOf(args.replyAll), true);
      if (name === PROPOSE_REPLY.name) return await this.proposeReply(p, args);
      if (name === PROPOSE_SEND.name) {
        return await this.outbound.send(p, { mailbox: textOf(args.mailbox, "mailbox"), to: addressesOf(args.to, "to"), cc: addressesOf(args.cc, "cc"), subject: textOf(args.subject, "subject"), text: textOf(args.text, "text") });
      }
      return answer(`${name} is not a tool of the account's mailboxes.`, true);
    } catch (err) {
      if (err instanceof MailRefusal) return answer(err.message, true);
      throw err;
    }
  }

  // A reply proposed as it is written now, or a draft proposed by its id alone.
  private proposeReply(p: Proposer, args: Record<string, unknown>): Promise<ToolAnswer> {
    if (args.draft === undefined || args.draft === null) return this.outbound.reply(p, args, textOf(args.text, "text"), replyAllOf(args.replyAll), false);
    if (Object.entries(args).some(([k, v]) => k !== "draft" && v !== undefined && v !== null)) refuse("A draft is proposed by its id alone: name draft, and nothing else.");
    return this.outbound.proposeDraft(p, textOf(args.draft, "draft"));
  }
}
