// WHAT AN EMPLOYEE MAY USE OF THE COMPANY'S REPOSITORIES, MCP SERVERS, MAILBOXES AND TEAMS CONVERSATIONS, as its Access page
// shows and changes it (0.8.2): what it holds of each, and which layer decided that (access.ts), and the employee's OWN settings -- a
// restriction below what its department gives, or an exception a person authorizes (never above the company's
// ceiling). The GitHub and Azure DevOps sign-ins of Settings → Connectors are used ON ITS BEHALF by Orbit Web -- the
// sign-in never enters its sandbox -- for the registered repositories it may read, and the account's MCP servers for
// those it may use.
import type { AccessRule, AccessRuleChange, EffectiveAccessView } from "./access.js";
import { checkAccessRules } from "./access.js";
import { mailboxAccessOf, type MailboxGrantView, type UpdateMailboxAccess } from "./email.js";
import { conversationAccessOf, type ConversationGrantView, type UpdateConversationAccess } from "./teams.js";
import type { Checked } from "./validate.js";

export const ACCESS_CONNECTORS = ["github", "azure"] as const;
export type AccessConnector = (typeof ACCESS_CONNECTORS)[number];
export const ACCESS_CONNECTOR_LABELS: Record<AccessConnector, string> = { github: "GitHub", azure: "Azure DevOps" };

export interface EmployeeAccess {
  employeeId: string;
  departmentId: string | null;
  // A temporary assistant holds at most what its engaging lead holds.
  assistantOf: { employeeId: string; name: string } | null;
  // Its own settings (restrictions and exceptions); what is not here, it inherits.
  rules: AccessRule[];
  // What it holds of every resource of the company, and which layer decided it.
  effective: EffectiveAccessView[];
  // Its own mailbox grants (the folders it reads, beyond or instead of its department's), each mailbox of the account.
  mailboxes: MailboxGrantView[];
  // Its own grants of conversations, the same way: each Teams account a person connected.
  conversations: ConversationGrantView[];
}

// What a change of an employee's or a department's access names: its rules, its mailbox grants, its grants of Teams
// conversations -- any of them, at least one.
interface AccessChanges {
  rules?: AccessRuleChange[];
  mailboxes?: UpdateMailboxAccess[];
  conversations?: UpdateConversationAccess[];
}
export type UpdateEmployeeAccessRequest = AccessChanges;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const CHANGES = ["rules", "mailboxes", "conversations"];

function changesOf(body: unknown, scope: "employee" | "department"): Checked<Required<AccessChanges>> {
  if (!isRecord(body)) return { ok: false, errors: ["the body must be a JSON object"] };
  const errors = Object.keys(body).filter((k) => !CHANGES.includes(k)).map((k) => `${k} is not a field of this request`);
  if (CHANGES.every((k) => body[k] === undefined)) errors.push("name the rules, the mailboxes or the conversations to change");
  let rules: AccessRuleChange[] = [];
  if (body.rules !== undefined) {
    const r = checkAccessRules({ rules: body.rules }, scope);
    if (r.ok) rules = r.value.rules;
    else errors.push(...r.errors);
  }
  const mailboxes = body.mailboxes === undefined ? [] : mailboxAccessOf(body.mailboxes, errors);
  const conversations = body.conversations === undefined ? [] : conversationAccessOf(body.conversations, errors);
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: { rules, mailboxes, conversations } };
}

export const checkUpdateEmployeeAccess = (body: unknown): Checked<Required<UpdateEmployeeAccessRequest>> => changesOf(body, "employee");

// A department's access, as its Settings page shows and changes it: its rules, what INHERIT resolves to for its members,
// and its grants of mailboxes and of Teams conversations (every member reads what they name, unless its own grant says
// otherwise).
export interface DepartmentAccess {
  departmentId: string;
  name: string;
  rules: AccessRule[];
  effective: EffectiveAccessView[];
  mailboxes: MailboxGrantView[];
  conversations: ConversationGrantView[];
}

export type UpdateDepartmentAccessRequest = AccessChanges;

export const checkUpdateDepartmentAccess = (body: unknown): Checked<Required<UpdateDepartmentAccessRequest>> => changesOf(body, "department");
