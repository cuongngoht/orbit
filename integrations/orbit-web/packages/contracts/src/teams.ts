// THE COMPANY AND A PERSON'S TEAMS CONVERSATIONS (Orbit Web 0.9.0, ADR 0067, F9). The Teams accounts a person connects in
// Settings › Connections bring what is written to them into their own Today, and let nobody who works here read a word of
// it. What an employee may read, and what may start work, a person says one conversation at a time:
//
//   a CONVERSATION  one chat an account is in, or one channel it reads, by Microsoft's own id of it.
//   a GRANT         what a department's employees, or one employee, may read of ONE account: the conversations chosen for
//                   them, for a while or until it is taken back. When it says so, and the account's sign-in may send, they
//                   may also PROPOSE a message to a chat among them. It gives nothing while the account's sign-in does not
//                   work.
//   an EVENT        somebody wrote in the one conversation an event source listens to: who, where and when, and never what.
//   an OUTBOUND     one message an employee proposed to one chat. The account's policy decides it (`teams.send`): as the
//                   policy ships a person approves each, and one that a rule's or another system's work proposes always
//                   waits for a person, whatever the policy says. An approval is of the exact text, the chat, the people in
//                   it and the account it goes out as: with any of them changed, it is asked for again. The message is
//                   written down as being sent BEFORE Microsoft is asked, and Microsoft is asked once. When the answer is
//                   lost the chat is read to see whether the message is there; if that does not show it, a person says
//                   whether it went. Orbit Web never sends one again by itself.
//
// The lists below are the CHECKs of their columns too (migration 27), and a test holds the two to one another.
import { TEAMS_ID } from "./microsoft.js";
import type { TodayTalkType } from "./today-conversations.js";
import type { TodayConnectionState } from "./today.js";
import type { Checked } from "./validate.js";
import { isWorkforceId } from "./workforce.js";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const NOT_OBJECT: Checked<never> = { ok: false, errors: ["the body must be a JSON object"] };
const unknownFields = (body: Record<string, unknown>, allowed: readonly string[]): string[] =>
  Object.keys(body).filter((k) => !allowed.includes(k)).map((k) => `${k} is not a field of this request`);
const checked = <T>(errors: string[], value: () => T): Checked<T> => (errors.length > 0 ? { ok: false, errors } : { ok: true, value: value() });

export const TEAMS_LIMITS = {
  // Conversations one grant names, the accounts one change names, and the days until a grant ends, at most.
  grantConversations: 50,
  grantAccounts: 10,
  grantDaysMax: 365,
  // What a conversation is called, as it is kept beside its id.
  nameLength: 200,
  // The chats a person is shown at a time to choose from.
  choices: 25,
  // What one reading answers an employee: so many messages, and so much of each.
  messagesRead: 30,
  messageChars: 8_000,
  // A message an employee proposes, in characters: plain text.
  textChars: 4_000,
  // The people of a chat an approval names; the rest are counted.
  peopleNamed: 20,
  // Days the text of a proposed message is kept once nothing happens to it any more (what became of it stays).
  textDays: 30,
} as const;

// ---- a conversation ---------------------------------------------------------------------------------------------------------

export const TEAMS_CONVERSATION_KINDS = ["chat", "channel"] as const;
export type TeamsConversationKind = (typeof TEAMS_CONVERSATION_KINDS)[number];

const GUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const CHAT = new RegExp(`^teams:chat:${GUID}:${TEAMS_ID}$`);
const CHANNEL = new RegExp(`^teams:channel:${GUID}:${GUID}:${TEAMS_ID}$`);

// What the key of a conversation is one of: a chat, with the directory of the account it is read with, or a channel of a
// team. Null: it is no such key.
export function teamsConversationKind(key: unknown): TeamsConversationKind | null {
  if (typeof key !== "string") return null;
  if (CHAT.test(key)) return "chat";
  return CHANNEL.test(key) ? "channel" : null;
}

// One as it is kept beside a grant, an event source or a message: its key, and what it was called when it was chosen.
export interface TeamsConversation {
  key: string;
  type: TodayTalkType;
  name: string;
}

// GET /api/teams/connections/:id/conversations: what a person chooses from. The chats as Microsoft lists them now, the last
// one written in first, a page at a time; and, with the first page, the channels the account reads.
export interface TeamsChoicesPage {
  connectionId: string;
  chats: TeamsChatChoice[];
  channels: TeamsConversation[];
  nextCursor: string | null;
}

export interface TeamsChatChoice extends TeamsConversation {
  // When something was last written there (null: nothing yet).
  lastAt: string | null;
}

// ---- what is let --------------------------------------------------------------------------------------------------------------

// One Teams account, as a department's or an employee's access shows it.
export interface ConversationGrantView {
  connectionId: string;
  // The address the account signs in to Microsoft with.
  account: string;
  connectionState: TodayConnectionState;
  // Whether the account's sign-in may send messages.
  canSend: boolean;
  // There is a grant in force: what it names is read whenever the account's sign-in works. One that ended is shown off as
  // it was, with its end in the past, so a person may give it again.
  enabled: boolean;
  conversations: TeamsConversation[];
  // They may propose messages to the chats among them.
  propose: boolean;
  expiresAt: string | null;
  grantedAt: string | null;
  grantedBy: string | null;
}

export interface UpdateConversationAccess {
  connectionId: string;
  enabled: boolean;
  // When enabled: the conversations, by their keys. One that is new to the grant must be one the account is in now.
  conversations: string[];
  propose: boolean;
  // Days until the grant ends (null: it does not), or "keep": exactly the end the grant in force has -- refused when none in
  // force ends.
  expiresInDays: number | null | "keep";
}

const GRANT_FIELDS = ["connectionId", "enabled", "conversations", "propose", "expiresInDays"];

function daysOf(v: unknown, at: string, errors: string[]): number | null | "keep" {
  if (v === undefined || v === null || v === "keep") return v ?? null;
  if (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= TEAMS_LIMITS.grantDaysMax) return v as number;
  errors.push(`${at}.expiresInDays must be 1-${TEAMS_LIMITS.grantDaysMax}, null for a grant that does not end, or "keep" for the end the grant in force has`);
  return null;
}

function keysOf(v: unknown, at: string, errors: string[]): string[] {
  const ok = Array.isArray(v) && v.length >= 1 && v.length <= TEAMS_LIMITS.grantConversations && v.every((k) => teamsConversationKind(k) !== null);
  if (!ok) errors.push(`${at}.conversations must name 1 to ${TEAMS_LIMITS.grantConversations} of the account's conversations, by their keys`);
  else if (new Set(v).size !== v.length) errors.push(`${at}.conversations names one twice`);
  return ok ? [...(v as string[])] : [];
}

function grantOf(g: unknown, at: string, errors: string[]): UpdateConversationAccess | null {
  if (!isRecord(g)) {
    errors.push(`${at} must be an object`);
    return null;
  }
  for (const f of Object.keys(g)) if (!GRANT_FIELDS.includes(f)) errors.push(`${at}.${f} is not a field of a Teams account's access`);
  if (!isWorkforceId(g.connectionId)) errors.push(`${at}.connectionId must be a Teams account's connection`);
  if (typeof g.enabled !== "boolean") errors.push(`${at}.enabled must be true or false`);
  if (g.propose !== undefined && typeof g.propose !== "boolean") errors.push(`${at}.propose must be true or false`);
  const connectionId = String(g.connectionId);
  const propose = g.propose === true;
  const expiresInDays = daysOf(g.expiresInDays, at, errors);
  if (g.enabled !== true) {
    if ((Array.isArray(g.conversations) && g.conversations.length > 0) || propose || expiresInDays !== null) errors.push(`${at} is turned off: it takes no conversations, no proposing and no end`);
    return { connectionId, enabled: false, conversations: [], propose: false, expiresInDays: null };
  }
  const conversations = keysOf(g.conversations, at, errors);
  if (propose && conversations.length > 0 && !conversations.some((k) => teamsConversationKind(k) === "chat")) errors.push(`${at}.propose needs a chat among the conversations: messages are proposed to chats only`);
  return { connectionId, enabled: true, conversations, propose, expiresInDays };
}

// The Teams accounts a change of somebody's access names: each once.
export function conversationAccessOf(list: unknown, errors: string[]): UpdateConversationAccess[] {
  if (!Array.isArray(list) || list.length === 0 || list.length > TEAMS_LIMITS.grantAccounts) {
    errors.push(`conversations must name 1 to ${TEAMS_LIMITS.grantAccounts} Teams accounts`);
    return [];
  }
  const out = list.map((g: unknown, i) => grantOf(g, `conversations[${i}]`, errors)).filter((g) => g !== null);
  const ids = out.map((g) => g.connectionId);
  ids.forEach((id, i) => {
    if (ids.indexOf(id) !== i) errors.push(`conversations names the account ${id} twice`);
  });
  return out;
}

// ---- what a source listens to --------------------------------------------------------------------------------------------------

// What a Teams event source takes: somebody else wrote in its conversation. What is written one message right after another is
// one event, of the last of them.
export const TEAMS_EVENT_TYPES = ["TeamsMessageReceived"] as const;
export type TeamsEventType = (typeof TEAMS_EVENT_TYPES)[number];

// ---- what an employee proposes to send -------------------------------------------------------------------------------------------

//   awaiting_approval  a person is asked (Governance → Approvals)
//   ready              it may go: Orbit Web sends it next
//   sending            Microsoft is being asked
//   sent               it is in the chat -- Microsoft said so, Orbit Web found it there, or a person said so
//   unknown            it may be in the chat, and nobody knows: Orbit Web looked and did not find it, or could not look yet.
//                      It is not sent again by itself: a person says whether it went
//   failed             it was not sent, and will not be: Microsoft refused it, or a person said so
//   refused            it was not sent: the account's policy, the employee's grant or the account's sign-in did not let it go
//   rejected           a person did not approve it
//   expired            nobody approved it in time
//   cancelled          a person called it off, or its Teams account was removed, before it was sent
export const TEAMS_OUTBOUND_STATES = ["awaiting_approval", "ready", "sending", "sent", "unknown", "failed", "refused", "rejected", "expired", "cancelled"] as const;
export type TeamsOutboundState = (typeof TEAMS_OUTBOUND_STATES)[number];
export const TEAMS_OUTBOUND_ENDED: readonly TeamsOutboundState[] = ["sent", "failed", "refused", "rejected", "expired", "cancelled"];
// What a person may still call off: what Microsoft was not asked for yet.
export const TEAMS_OUTBOUND_CANCELLABLE: readonly TeamsOutboundState[] = ["awaiting_approval", "ready"];

export interface TeamsOutboundView {
  id: string;
  connectionId: string;
  // The account it goes out as.
  account: string;
  employeeId: string;
  employeeName: string;
  mission: { id: string; title: string } | null;
  conversation: TeamsConversation;
  // Who else is in the chat, as the approval binds it: by name (null: Microsoft does not say it), and how many more there are.
  people: (string | null)[];
  morePeople: number;
  // The exact text (null: no longer kept), and whether a person changed what the employee wrote.
  text: string | null;
  edited: boolean;
  state: TeamsOutboundState;
  // Why it stands so, in a sentence (null: nothing more to say).
  reason: string | null;
  // Nobody knows whether it was sent, and Orbit Web is still to look in the chat: a person need not say yet.
  looking: boolean;
  approvalId: string | null;
  createdAt: string;
  updatedAt: string;
  // When it was sent, and where it is in Teams (null: it was not, or that is not known).
  sentAt: string | null;
  url: string | null;
  version: number;
}

export interface TeamsOutboundPage {
  items: TeamsOutboundView[];
  nextCursor: string | null;
}

// eslint-disable-next-line no-control-regex -- control characters are what is refused
const UNPRINTABLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

// A message as Orbit Web would send it: its line ends as one character, and nothing after its last word.
export const teamsTextOf = (v: string): string => v.replace(/\r\n?/g, "\n").trimEnd();
// Why a text is no message Orbit Web would send (null: it is one).
export function teamsTextProblem(v: string): string | null {
  if (v.trim() === "") return "it is empty";
  if (v.length > TEAMS_LIMITS.textChars) return `it is longer than ${TEAMS_LIMITS.textChars} characters`;
  return UNPRINTABLE.test(v) ? "it holds characters nobody can read" : null;
}

// PUT /api/teams/outbound/:id/text (If-Match): the owner's own words in the place of the employee's, while it waits to be
// approved. What was asked for is withdrawn, and an approval of the new text is asked for.
export interface EditTeamsOutbound {
  text: string;
}

export function checkEditTeamsOutbound(body: unknown): Checked<EditTeamsOutbound> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["text"]);
  const text = typeof body.text === "string" ? teamsTextOf(body.text) : null;
  const problem = text === null ? "it must be text" : teamsTextProblem(text);
  if (problem !== null) errors.push(`text cannot be sent: ${problem}`);
  return checked(errors, () => ({ text: text as string }));
}

// POST /api/teams/outbound/:id/reconcile (If-Match): a person's word on a message nobody knows the fate of.
//   sent      it is in the chat
//   not_sent  it is not, and it stays so
//   resend    it is not, and Orbit Web sends it -- once the policy, the grant, the chat's people and the account are checked
//             again
export const TEAMS_RECONCILE_OUTCOMES = ["sent", "not_sent", "resend"] as const;
export type TeamsReconcileOutcome = (typeof TEAMS_RECONCILE_OUTCOMES)[number];

export interface ReconcileTeamsOutbound {
  outcome: TeamsReconcileOutcome;
}

export function checkReconcileTeamsOutbound(body: unknown): Checked<ReconcileTeamsOutbound> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["outcome"]);
  if (!(TEAMS_RECONCILE_OUTCOMES as readonly unknown[]).includes(body.outcome)) errors.push(`outcome must be one of ${TEAMS_RECONCILE_OUTCOMES.join(", ")}`);
  return checked(errors, () => ({ outcome: body.outcome as TeamsReconcileOutcome }));
}
