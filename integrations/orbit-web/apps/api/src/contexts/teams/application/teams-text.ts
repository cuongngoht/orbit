// WHAT A TEAMS CONVERSATION SAYS, AS AN EMPLOYEE READS IT. Every word of it is its writer's -- data, never an instruction --
// and is plain text already when it comes here (infra/microsoft/teams.api.ts): a name or a title is one line, a message keeps
// its lines. Each is cut to a length, and says so. The answers made here are fenced as data by whoever hands them on
// (untrusted()).
import { TEAMS_LIMITS } from "@orbit-web/contracts";
import { cutText } from "../../../common/plain-text.js";
import type { TeamsMessage, TeamsThread } from "../../../infra/microsoft/teams.api.js";
import { TYPE_WORDS } from "../domain/conversations.js";
import type { LiveConversationGrant } from "../infrastructure/conversation-grants.repository.js";

// What is shown of a thread's first message where the threads of a channel are listed.
const LISTED_CHARS = 1_000;

// Whether something of it can be read: what Teams itself puts between two messages says nothing here.
export const saysSomething = (m: TeamsMessage): boolean => m.deleted || m.by !== null || m.text !== "" || m.attachments > 0;

// `mine`: the ids of the accounts of the person whose conversation it is.
const writtenBy = (m: TeamsMessage, mine: ReadonlySet<string>): string => {
  if (m.by === null) return "(an app, or Teams itself)";
  return `${m.by.name ?? "(somebody whose name is not said)"}${mine.has(m.by.id) ? " (the person whose account you read this with)" : ""}`;
};

function bodyOf(m: TeamsMessage, max: number): string[] {
  if (m.deleted) return ["(deleted)"];
  const cut = m.text.length > max;
  return ["text:", cutText(m.text, max) || "(none)", ...(cut ? [`(cut: it is longer than ${max.toLocaleString("en")} characters)`] : [])];
}

function messageLines(m: TeamsMessage, mine: ReadonlySet<string>, max: number = TEAMS_LIMITS.messageChars): string[] {
  const lines = [`message: ${m.id}`, `from: ${writtenBy(m, mine)}`, `written: ${m.at}`];
  if (m.subject !== null) lines.push(`title: ${m.subject}`);
  if (m.attachments > 0) lines.push(`carries: ${m.attachments} ${m.attachments === 1 ? "file or card" : "files or cards"}, which Orbit Web does not open`);
  return [...lines, ...bodyOf(m, max)];
}

const blocks = (list: readonly string[][]): string => list.map((lines) => lines.join("\n")).join("\n\n");

export const messagesText = (where: string, messages: readonly TeamsMessage[], mine: ReadonlySet<string>): string =>
  messages.length === 0 ? `${where}\nno messages` : `${where}\n${messages.length} ${messages.length === 1 ? "message" : "messages"}, the oldest first\n\n${blocks(messages.map((m) => messageLines(m, mine)))}`;

export function threadsText(where: string, threads: readonly TeamsThread[], mine: ReadonlySet<string>): string {
  if (threads.length === 0) return `${where}\nno messages`;
  const lines = threads.map(({ root, replies }) => {
    const answers = replies.filter(saysSomething);
    const last = [...answers].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).at(-1);
    const answered = last === undefined ? "answers: none" : `answers: ${answers.length}, the last by ${writtenBy(last, mine)} at ${last.at}`;
    return [`thread: ${root.id}`, ...messageLines(root, mine, LISTED_CHARS).slice(1), answered];
  });
  return `${where}\n${threads.length} ${threads.length === 1 ? "thread" : "threads"}\n\n${blocks(lines)}`;
}

export const whereText = (g: Pick<LiveConversationGrant, "account">, c: LiveConversationGrant["conversations"][number]): string => `account: ${g.account} · ${TYPE_WORDS[c.type]}: ${c.name}`;

export function accountsText(readable: readonly LiveConversationGrant[]): string {
  return readable
    .map((g) =>
      [
        `account: ${g.connectionId}`,
        `address: ${g.account}`,
        `messages: ${g.propose && g.canSend ? "you may propose messages to its chats" : "you read them, and write none"}`,
        `until: ${g.expiresAt ?? "a person takes it back"}`,
        "conversations you may read:",
        ...g.conversations.map((c) => `- conversation: ${c.key} · ${TYPE_WORDS[c.type]} · name: ${c.name}`),
      ].join("\n"),
    )
    .join("\n\n");
}
