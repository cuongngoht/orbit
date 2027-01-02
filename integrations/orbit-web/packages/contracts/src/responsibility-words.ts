// A RESPONSIBILITY, IN WORDS (Orbit Web 0.9.1, ADR 0069; pure): what each word of its vocabulary means to a person, and what a
// whole document says will happen. It is said in one place, so that a form, a draft written from somebody's own words, a list
// and a comparison of two revisions all say the same -- and so that an AI that is asked for one is told what a person is told.
import type { ConditionNode, FieldCondition } from "./automation.js";
import {
  WEBHOOK_FIELD_PREFIX,
  type FindingField, type OrbitReach, type ResponsibilityAction, type ResponsibilityDocument, type ResponsibilityEvent, type ResponsibilityKind, type ResponsibilityResources, type ResponsibilitySource,
  type ResponsibilityTrigger, type StandingCondition, type ThresholdMeasure, type TimeRule, type TimeWindow, type WorkType,
} from "./responsibilities.js";
import type { EvidenceKind } from "./verification.js";

// ---- the vocabulary ------------------------------------------------------------------------------------------------

export const RESPONSIBILITY_KIND_TEXT: Record<ResponsibilityKind, string> = {
  monitor: "Keep an eye on something", investigate: "Find out why", review: "Review", verify: "Check", research: "Research", report: "Report", maintenance: "Keep in order", follow_up: "Follow up", customer_support: "Customer support",
  business_analysis: "Business analysis", custom: "Something else",
};

// Several of each.
export const WORK_TYPE_TEXT: Record<WorkType, string> = {
  bug: "bugs", issue: "issues", task: "tasks", user_story: "user stories", pull_request: "pull requests", check: "failed checks", message: "messages", mail: "mails", webhook: "events of other systems", mission: "missions", result: "results", question: "questions",
  approval: "approvals", requirement: "requirements", objective: "objectives", problem: "blocked work and problems",
};

// As what comes after "when".
export const RESPONSIBILITY_EVENT_TEXT: Record<ResponsibilityEvent, string> = {
  "github.issue_opened": "an issue is opened on GitHub",
  "github.issue_assigned": "an issue on GitHub is assigned",
  "github.issue_reopened": "an issue on GitHub is opened again",
  "github.issue_labelled": "an issue on GitHub gets a label",
  "github.pull_request_opened": "a pull request is opened on GitHub",
  "github.pull_request_updated": "a pull request on GitHub gets new commits",
  "github.review_requested": "a review is asked for on GitHub",
  "github.changes_requested": "a review on GitHub asks for changes",
  "github.check_failed": "a check fails on GitHub",
  "github.workflow_failed": "a workflow fails on GitHub",
  "azure.work_item_created": "a work item is created in Azure DevOps",
  "azure.work_item_assigned": "a work item in Azure DevOps is assigned",
  "azure.work_item_changed": "a work item in Azure DevOps comes to another state",
  "azure.work_item_reopened": "a work item in Azure DevOps is opened again",
  "azure.pull_request_opened": "a pull request is opened in Azure DevOps",
  "azure.pull_request_updated": "a pull request in Azure DevOps gets new commits",
  "azure.review_requested": "a review is asked for in Azure DevOps",
  "azure.build_failed": "a build fails in Azure DevOps",
  "teams.message_received": "somebody writes in a Teams conversation",
  "email.mail_received": "a mail comes in",
  "webhook.received": "another system sends an event",
  "orbit.mission_completed": "a mission is completed",
  "orbit.result_submitted": "a result is handed in",
  "orbit.question_asked": "an employee asks a question",
  "orbit.work_blocked": "a piece of work is blocked",
  "orbit.verification_failed": "a verification of the Software Factory fails",
  "orbit.approval_granted": "an approval is given",
  "orbit.requirement_accepted": "a requirement is accepted",
  "orbit.objective_changed": "an objective changes",
  "orbit.problem_raised": "somebody's responsibility cannot go on by itself",
};

// As what comes after "it may".
export const RESPONSIBILITY_ACTION_TEXT: Record<ResponsibilityAction, string> = {
  "workspace.execute": "work in its own sandbox: read, write and run commands there",
  "repository.read": "have a copy of its repositories in its sandbox",
  "tool.connector": "look things up at GitHub and Azure DevOps, and ask the MCP servers it names",
  "tool.web": "search the web and read it",
  "network.egress": "let commands in its sandbox reach the internet",
  "email.read": "read the mailboxes it names",
  "teams.read": "read the Teams conversations its employee was given",
  "work.delegate": "give parts of its work to the departments it names",
  "connector.write": "comment, change the state of a work item, or propose a change as a pull request from a new branch",
  "email.send": "propose mails to the addresses it names",
  "teams.send": "propose messages to the chats it names",
};

// As what is seen to of a result.
export const EVIDENCE_TEXT: Record<EvidenceKind, string> = {
  deliverables: "every file it had to hand in can be opened and says something",
  criteria: "it answers each of its criteria, with what shows it",
  sources: "what it claims says where it is from",
  limits: "it says what it does not know, took for granted or is unsure of",
  revision: "what it is about is still what it was when the work began",
  commands: "what it ran to try its result ended well",
  checks: "what runs on the change it proposes went well there",
};

export const ORBIT_REACH_TEXT: Record<OrbitReach, string> = { own: "its own work", team: "the work of whoever it manages", department: "its department's work", company: "the whole company's work" };

export const MEASURE_TEXT: Record<ThresholdMeasure, string> = {
  open_missions: "missions are open", results_waiting: "results wait for you", questions_waiting: "questions wait for an answer", blocked_work: "pieces of work are blocked", overdue_missions: "missions are past their deadline", problems_open: "problems of responsibilities are open",
};

// ---- when ----------------------------------------------------------------------------------------------------------

export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

const listed = (of: readonly string[], last = "and"): string => (of.length < 2 ? of.join("") : `${of.slice(0, -1).join(", ")} ${last} ${of.at(-1)}`);

// Days of the week (1 Monday .. 7 Sunday): "every day", "Monday to Friday", "Tuesday and Thursday".
export function daysInWords(days: readonly number[]): string {
  if (days.length === 7) return "every day";
  const named = [...days].sort((a, b) => a - b).map((d) => WEEKDAYS[d - 1] ?? "");
  const inARow = days.length > 2 && Math.max(...days) - Math.min(...days) === days.length - 1;
  return inARow ? `${named[0]} to ${named.at(-1)}` : listed(named);
}

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const long = (n: number): string => (n >= 60 && n % 60 === 0 ? count(n / 60, "hour") : count(n, "minute"));
const every = (n: number): string => (n === 60 ? "every hour" : `every ${long(n)}`);
const within = ({ hours, days }: TimeWindow): string => `${hours === undefined ? "" : `, ${hours.from} to ${hours.until}`}${days === undefined ? "" : `, ${daysInWords(days)}`}`;

// "every 30 minutes, 08:00 to 17:00, Monday to Friday".
export function timeInWords(r: TimeRule): string {
  switch (r.kind) {
    case "once": return `once, on ${r.on} at ${r.at}`;
    case "every": return `${every(r.minutes)}${within(r)}`;
    case "hourly": return `every hour at ${String(r.minute).padStart(2, "0")} past${within(r)}`;
    case "daily": return `every day at ${r.at}`;
    case "working_days": return `every working day at ${r.at}`;
    case "weekdays": return `${r.days.length === 7 ? "every day" : daysInWords(r.days)} at ${r.at}`;
    case "monthly": return `on day ${r.day} of every month at ${r.at}`;
    case "quarterly": return `on day ${r.day} of every quarter at ${r.at}`;
    case "day_begins": return r.after === 0 ? "when its working day begins" : `${long(r.after)} after its working day begins`;
    case "day_ends": return r.before === 0 ? "when its working day ends" : `${long(r.before)} before its working day ends`;
  }
}

// As what comes after "whether".
export function standingInWords(c: StandingCondition): string {
  switch (c.kind) {
    case "unresolved": return `something is still open ${count(c.hours, "hour")} after it was opened`;
    case "review_waiting": return `something has waited ${count(c.hours, "hour")} for somebody to look at it`;
    case "no_progress": return `a mission has not moved for ${count(c.workingDays, "working day")}`;
    case "failing_repeatedly": return `the same check has failed ${count(c.times, "time")} within ${count(c.hours, "hour")}`;
    case "due_soon": return `something is due within ${count(c.workingDays, "working day")} and not done`;
    case "deliverable_missing": return "a mission's deadline has passed without everything it asked for";
    case "threshold": return `more than ${c.above} ${MEASURE_TEXT[c.measure]}`;
  }
}

// ---- what it asks of what it finds -------------------------------------------------------------------------------------

const FIELD_TEXT: Record<FindingField, string> = {
  title: "its title", type: "its kind", state: "its state", open: "it is still open", labels: "its labels", priority: "its priority", severity: "its severity", author: "whoever wrote it", assignees: "who it is assigned to", repository: "its repository",
  project: "its project", branch: "its branch", base: "the branch it goes into", draft: "it is a draft", fork: "it comes from somebody's fork", check: "the check", conclusion: "how it ended", sender: "the sender", conversation: "the conversation",
  employee: "its employee", department: "its department", hours: "the hours it has been so", times: "how often", dueInDays: "the days until it is due",
};
const YES_NO: readonly string[] = ["open", "draft", "fork"];
const quoted = (v: unknown): string => (typeof v === "string" ? `"${v}"` : String(v));
const fieldInWords = (f: string): string => (f.startsWith(WEBHOOK_FIELD_PREFIX) ? `"${f.slice(WEBHOOK_FIELD_PREFIX.length)}" of what was sent` : (FIELD_TEXT[f as FindingField] ?? f));

function leafInWords({ field, op, value }: FieldCondition): string {
  const what = fieldInWords(field);
  if (YES_NO.includes(field) && (op === "eq" || op === "neq")) return (value === true) === (op === "eq") ? what : `not that ${what}`;
  const each = Array.isArray(value) ? value : [value];
  switch (op) {
    case "eq": return `${what} is ${quoted(value)}`;
    case "neq": return `${what} is not ${quoted(value)}`;
    case "in": return `${what} is ${listed(each.map(quoted), "or")}`;
    case "contains": return `${what} ${field === "labels" || field === "assignees" ? "include" : "contains"} ${quoted(value)}`;
    case "startsWith": return `${what} begins with ${quoted(value)}`;
    case "gt": return `${what} is more than ${quoted(value)}`;
    case "lt": return `${what} is less than ${quoted(value)}`;
    case "exists": return value === false ? `nothing says ${what}` : `something says ${what}`;
  }
}

export function conditionsInWords(n: ConditionNode): string {
  if ("field" in n) return leafInWords(n);
  const parts = ("all" in n ? n.all : n.any).map((x) => ("field" in x ? leafInWords(x) : `(${conditionsInWords(x)})`));
  return parts.length === 0 ? ("all" in n ? "nothing more" : "nothing it ever is") : listed(parts, "all" in n ? "and" : "or");
}

// ---- a whole document ------------------------------------------------------------------------------------------------

export type ResponsibilityPart = keyof ResponsibilityDocument;
export interface ResponsibilityWords {
  part: ResponsibilityPart;
  words: string;
}
// Whose it is, and what the ids it names are called (one that is not there: it is gone).
export interface ResponsibilityNames {
  employee: string;
  timezone: string;
  of: Readonly<Record<string, string>>;
}

const GONE = "something that is gone";
const SHOWN = 5;
const some = (names: readonly string[]): string => (names.length > SHOWN ? `${names.slice(0, SHOWN).join(", ")} and ${names.length - SHOWN} more` : listed(names));
const MISSED = { skip: "A time nobody was there for is passed over.", run_once: "Of times nobody was there for, one is made up for." } as const;

function triggerWords(t: ResponsibilityTrigger, n: ResponsibilityNames): string {
  if (t.kind === "manual") return "It looks for nothing by itself: a person has it run.";
  if (t.kind === "event") return `It acts when ${listed(t.events.map((e) => RESPONSIBILITY_EVENT_TEXT[e]), "or")}, in ${n.employee}'s working time.`;
  if (t.kind === "condition") return `It looks ${every(t.everyMinutes)}, in ${n.employee}'s working time, whether ${standingInWords(t.condition)}.`;
  const often = t.rule.kind === "every" || t.rule.kind === "hourly";
  const kept = often && (t.rule as TimeWindow).hours === undefined && (t.rule as TimeWindow).days === undefined ? `, in ${n.employee}'s working time` : "";
  const missed = t.missed === "catch_up" ? `Of times nobody was there for, the last ${t.catchUp === 1 ? "one is" : `${t.catchUp} are`} made up for.` : MISSED[t.missed];
  return `It begins ${timeInWords(t.rule)}${kept} (${t.timezone ?? n.timezone}). ${missed}`;
}

function sourceWords(s: ResponsibilitySource, n: ResponsibilityNames): string {
  if (s.kind === "orbit") return `${ORBIT_REACH_TEXT[s.reach]} in Orbit Web`;
  const where = some(s.repositories.map((r) => n.of[r] ?? GONE));
  if (s.kind === "today") return `what is yours on your Orbit Today, in ${where}`;
  const source = n.of[s.sourceId] ?? GONE;
  return where === "" ? `what ${source} hears` : `what ${source} hears of ${where}`;
}

const NAMED: [Exclude<keyof ResponsibilityResources, "recipients">, string, string][] = [
  ["repositories", "the repository", "the repositories"], ["mcpServers", "the MCP server", "the MCP servers"], ["databases", "the database (read only)", "the databases (read only)"], ["mailboxes", "the mailbox", "the mailboxes"],
  ["teamsAccounts", "the Teams account", "the Teams accounts"], ["departments", "people of the department", "people of the departments"],
];
function resourceWords(r: ResponsibilityResources, n: ResponsibilityNames): string {
  const uses = NAMED.flatMap(([k, one, many]) => (r[k].length === 0 ? [] : [`${r[k].length === 1 ? one : many} ${some(r[k].map((id) => n.of[id] ?? GONE))}`]));
  const to = r.recipients.length === 0 ? "" : ` It may write to ${some(r.recipients.map((x) => n.of[x] ?? x))}, and to nobody else.`;
  return `${uses.length === 0 ? "It uses nothing beside its own sandbox." : `It uses ${listed(uses)}.`}${to}`;
}

const YOURS = "You accept a result, or do not: nothing is accepted for you.";
function verificationWords({ verification: v }: ResponsibilityDocument, n: ResponsibilityNames): string {
  if (v.by === "nobody") return `Nobody looks at a result before you do. ${YOURS}`;
  const seen = v.evidence.length === 0 ? "" : `Orbit Web sees to it that ${listed(v.evidence.map((e) => EVIDENCE_TEXT[e]))}. `;
  const by = v.by === "employee" ? `${n.of[v.reviewerId ?? ""] ?? GONE} checks it next. ` : "";
  return `${seen}${by}What is wrong goes back to ${n.employee} as often as their limits allow, and then to you with what was found. ${YOURS}`;
}

const line = (s: string): string => s.trim().replace(/\s+/g, " ").replace(/[.;:\s]+$/, "");
function inZone(iso: string, zone: string): string {
  const parts = new Intl.DateTimeFormat("sv-SE", { timeZone: zone, dateStyle: "short", timeStyle: "short" }).format(new Date(iso));
  return `${parts} (${zone})`;
}

function expiryWords({ expiry: { at, afterStarts } }: ResponsibilityDocument, n: ResponsibilityNames): string {
  const ends = [...(at === null ? [] : [`on ${inZone(at, n.timezone)}`]), ...(afterStarts === null ? [] : [`once ${count(afterStarts, "piece")} of work ${afterStarts === 1 ? "was" : "were"} begun`])];
  return ends.length === 0 ? "It goes on until somebody ends it." : `It ends ${listed(ends, "or")}.`;
}

const SAYS: [ResponsibilityPart, (d: ResponsibilityDocument, n: ResponsibilityNames) => string][] = [
  ["name", (d) => d.name],
  ["objective", (d) => d.objective],
  ["description", (d) => d.description],
  ["kind", (d) => RESPONSIBILITY_KIND_TEXT[d.kind]],
  ["trigger", (d, n) => triggerWords(d.trigger, n)],
  ["sources", (d, n) => (d.sources.length === 0 ? "It watches nothing." : `It watches ${listed(d.sources.map((s) => sourceWords(s, n)))}.`)],
  ["workTypes", (d) => (d.workTypes.length === 0 ? "It is about whatever is found there." : `It is about ${listed(d.workTypes.map((t) => WORK_TYPE_TEXT[t]))} only.`)],
  ["conditions", (d) => `It asks that ${conditionsInWords(d.conditions)}.`.replace("It asks that nothing more.", "It asks nothing more of what it finds.")],
  ["triage", (d) => (d.triage.ai ? `Before any work begins its AI reads what was found, and says whether there is something in it${d.triage.question === "" ? "" : `: ${line(d.triage.question)}`}.` : "No AI is asked before work begins.")],
  ["work", (d) => `${d.work.instructions.trim()}\nIt hands in ${listed(d.work.deliverables.map((x) => (x.required ? x.name : `${x.name} (if there is one)`)))}.\nIt is done when ${listed(d.work.acceptanceCriteria.map(line))}.`],
  ["actions", (d) => `It may ${d.actions.map((a) => RESPONSIBILITY_ACTION_TEXT[a]).join("; ")}. Nothing else.`],
  ["resources", (d, n) => resourceWords(d.resources, n)],
  ["verification", verificationWords],
  ["askBeforeStart", (d, n) => (d.askBeforeStart ? "You are asked before each piece of its work begins." : `It asks nobody before its work begins, as far as ${n.employee}'s settings and the account's policy let it.`)],
  ["limits", ({ limits: l }) => `At most ${count(l.startsPerDay, "piece")} of work a day, ${count(l.minutesPerAttempt, "minute")} an attempt. While ${l.openResults === 1 ? "1 result waits" : `${l.openResults} results wait`} for you it begins nothing new.`],
  ["escalation", (d) => (d.escalation.to === "owner" ? "You are told of what it cannot settle by itself." : `Its manager is told first of what it cannot settle by itself, and you after ${count(d.escalation.afterHours, "hour")}.`)],
  ["notify", ({ notify: x }) => (x.findings ? (x.problems ? "What it found without acting on it, and its problems, are put among what needs you." : "What it found without acting on it is put among what needs you; its problems are not.") : x.problems ? "Its problems are put among what needs you; what it found without acting on it is not." : "Nothing of it is put among what needs you but its results.")],
  ["priority", (d) => `Priority ${d.priority}, of 0 to 9.`],
  ["critical", (d) => (d.critical ? "It comes before everything but what runs already." : "It comes in its turn.")],
  ["independent", (d) => (d.independent ? "It is done even where somebody does the same already." : "What somebody is at already is left to them.")],
  ["expiry", expiryWords],
];

// What it says will happen, part by part, in the order a person asks.
export const responsibilityInWords = (d: ResponsibilityDocument, n: ResponsibilityNames): ResponsibilityWords[] => SAYS.map(([part, says]) => ({ part, words: says(d, n) }));
