// A MAIL THAT ARRIVED, AND WHAT OTHERS WROTE IN A TEAMS CONVERSATION, AS SOMETHING FOUND (pure). Their events say who wrote,
// where and when, and never a word of what was written; so does what is found. Whoever works on it reads the rest by the ids
// that are kept with it, with their own tools, as far as they are let read it: nobody reads it for them.
//
// A mail is one thing wherever it arrived, and what was written in one go is one thing; whatever is written next is another.
import type { EventProjection } from "@orbit-web/contracts";
import { inKey } from "../../automation/domain/provider-news.js";
import { lineOf } from "../../shared/domain.js";
import type { EventTaken } from "./event-findings.js";
import { factsWithin } from "./facts.js";
import type { Found, OccurrenceFacts } from "./occurrence.js";

export interface From {
  id: string;
  name: string;
}

const text = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const known = (f: Record<string, EventProjection[string] | undefined>): OccurrenceFacts => factsWithin(Object.fromEntries(Object.entries(f).filter((e): e is [string, OccurrenceFacts[string]] => e[1] !== undefined && e[1] !== null)));
const taken = (e: EventTaken, source: From): Pick<Found, "round" | "source" | "entry" | "correlationId" | "causalDepth" | "reference" | "repositories"> =>
  ({ round: "1", source: `event_source:${source.id}`, entry: e.id, correlationId: e.correlationId ?? `event:${e.id}`, causalDepth: e.causalDepth, reference: lineOf(source.name, 200), repositories: [] });

export function ofMail(e: EventTaken, source: From): Found {
  const p = e.projection ?? {};
  const id = text(p["message.internetMessageId"]) ?? `${source.id}:${text(p["message.id"]) ?? e.id}`;
  return {
    ...taken(e, source), subject: `mail:${inKey(id.toLowerCase())}`, what: "email.mail_received", workType: "mail", title: lineOf(text(p.subject) ?? "", 300) || "(no subject)", url: null,
    facts: known({
      sender: p["from.address"], senderName: p["from.name"], senderDomain: p["from.domain"], mailbox: p.mailbox, folder: p["folder.name"], message: p["message.id"], receivedAt: p.receivedAt, hasAttachments: p.hasAttachments, isReply: p.isReply,
      answersOwnMail: p.answersOwnMail, to: p["to.address"], cc: p["cc.address"],
    }),
  };
}

export function ofTurn(e: EventTaken, source: From): Found {
  const p = e.projection ?? {};
  const [who, where] = [text(p["from.name"]) ?? "Somebody", text(p["conversation.name"]) ?? source.name];
  const n = typeof p.messages === "number" ? p.messages : 1;
  return {
    ...taken(e, source), subject: `teams:message:${inKey(text(p["conversation.key"]) ?? source.id)}:${inKey(text(p.message) ?? e.id)}`, what: "teams.message_received", workType: "message",
    title: lineOf(`${who} wrote${n > 1 ? ` ${n} messages` : ""} in ${where}`, 300), url: text(p.url),
    facts: known({
      sender: p["from.name"], senderId: p["from.id"], conversation: p["conversation.name"], conversationKey: p["conversation.key"], kind: p["conversation.kind"], account: p.account, thread: p.thread, message: p.message, messages: p.messages, more: p.more, people: p.people,
      namesYou: p.namesYou, answered: p.answered, firstAt: p.firstAt, lastAt: p.lastAt,
    }),
  };
}
