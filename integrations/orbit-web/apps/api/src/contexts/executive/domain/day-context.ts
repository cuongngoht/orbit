// WHAT THE CEO IS GIVEN OF ITS OWNER'S DAY (Executive, pure; 0.9.0, ADR 0067 F6). Orbit Today's own list, in its own order
// (ranking.ts): the first things that wait for the owner, each one line under its label (W1), with what is known of it --
// where it is, why it stands where it does, who waits, when it is due and who says so, the mission that works on it, what
// the owner planned -- and what the whole of it is worth: how many there are, whose were kept back, what was not read.
//
// A title, a name or the beginning of a message was written by somebody else: it stands between quotation marks, cut short,
// as data. A description, a comment, a diff and the rest of a conversation are never here; nor is an address or an id.
import { INBOX_KIND_TEXT, TODAY_PROVIDER_TEXT, type InboxKind, type TodayGroup, type TodayOrbitKind, type TodayProvider, type TodayReason, type TodaySlot, type TodaySourceBehind, type TodaySourceStanding, type TodayTier } from "@orbit-web/contracts";
import { localOf, weekdayOf } from "../../today/domain/day.js";
import type { Placed } from "../../today/domain/ranking.js";
import { flat, type ContextLabels } from "./context.js";

export const DAY_CONTEXT_LIMITS = { things: 30, line: 460, title: 160, place: 100, who: 80, said: 160, excerpt: 160, unread: 8, busy: 12 } as const;

export interface DayFacts {
  now: number;
  timezone: string;
  // When the owner's day ends.
  ends: number;
  // The first of what waits for them and may be given, the most pressing first; and how many wait in all.
  things: readonly Placed[];
  waited: number;
  // Whose work the owner keeps back.
  withheld: readonly TodayProvider[];
  // Of the others, what was not read as it should be (Orbit's own words for each); and whether what is listed is all there is.
  unread: readonly TodaySourceBehind[];
  complete: boolean;
  // Whether anything is watched at the providers that are given. Where nothing is, only what waits inside Orbit is known.
  watches: boolean;
  // The times they set aside already, of whatever is on their list.
  busy: readonly (TodaySlot & { key: string })[];
  // The missions this answer is given under a label of their own.
  missions: ContextLabels["missions"];
}

// The same, before the run's missions have their labels.
export type DayTold = Omit<DayFacts, "missions">;

export interface DayContext {
  lines: string[];
  labels: ContextLabels["work"];
}

// Why the CEO is given nothing of it, as the CEO reads it.
export const DAY_NOT_GIVEN = {
  off: "It is not given to you: the owner has not allowed that. They can, in Settings → Your CEO.",
  runtime_not_allowed: "It is not given to you: the owner allowed another AI connection than the one you run on. They can allow this one in Settings → Your CEO.",
  policy: "It is not given to you: the company's policy does not let the AI you run on have it.",
} as const;

// What stands in an answer's place that was written from things that may not be given to this run.
export const DAY_ANSWER_WITHHELD = "(An answer about the owner's day. What it said is not given to you now.)";

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

const TIER: Record<TodayTier, string | null> = {
  blocking: "other work stands still until the owner settles it",
  overdue: "overdue",
  due_today: "due today",
  review: null,
  message: null,
  new: "new to the owner",
  follow_up: null,
};
const REASON: Record<TodayReason, string> = {
  assigned: "assigned to the owner",
  review_requested: "the owner is asked to review it",
  messaged: "somebody wrote to the owner there",
  mentioned: "somebody mentioned the owner there",
};
const GROUP: Record<TodayGroup, string | null> = {
  decide: "the owner has to decide it",
  today: null,
  waiting: "not the owner's move now",
  delegated: "handed over already",
  done: "over",
};
const ORBIT_KIND: Record<TodayOrbitKind, string> = { decision: "a decision in Needs me", approval: "an approval in Governance", review: "a result its team lead reviews", email: "a mail whose fate nobody knows", message: "a Teams message whose fate nobody knows" };
const PROVIDER_KIND: Record<string, string> = { issue: "issue", pull_request: "pull request", work_item: "work item", conversation: "conversation" };
const STANDING: Record<TodaySourceStanding, string> = {
  updated: "up to date",
  reading: "not read to its end yet",
  late: "not read lately",
  failing: "its last reading failed",
  access_lost: "the provider no longer lets the owner read it",
  unconfirmed: "it waits for the owner to confirm it",
  signed_out: "the owner's sign-in there ended",
  paused: "the owner paused it",
};

// A moment as the owner's own clock and calendar say it.
const when = (f: Pick<DayFacts, "timezone">, at: string | number): string => {
  const { day, time } = localOf(f.timezone, typeof at === "number" ? at : Date.parse(at));
  return `${day} ${time}`;
};
const timeOf = (f: Pick<DayFacts, "timezone">, at: string | number): string => when(f, at).slice(11);
const quoted = (s: string, n: number): string => `"${flat(s, n)}"`;

const span = (f: DayFacts, s: TodaySlot): string => {
  const [from, until] = [when(f, s.start), when(f, s.end)];
  return `${from.slice(0, 10) === when(f, f.now).slice(0, 10) ? from.slice(11) : from}-${until.slice(11)}`;
};

function whatItIs({ view: v }: Placed): string {
  const place = v.place === null ? "" : ` in ${flat(v.place, DAY_CONTEXT_LIMITS.place)}`;
  if (v.origin !== "orbit") return `${TODAY_PROVIDER_TEXT[v.origin]} ${v.type === null ? (PROVIDER_KIND[v.kind] ?? v.kind) : flat(v.type, 40)}${v.label === null ? "" : ` ${v.label}`}${place}`;
  const which = v.kind === "decision" ? INBOX_KIND_TEXT[v.type as InboxKind] : undefined;
  return `inside Orbit, ${ORBIT_KIND[v.kind as TodayOrbitKind]}${which === undefined ? "" : ` (${which.toLowerCase()})`}`;
}

function sinceOf(f: DayFacts, { view: { since } }: Placed): string {
  if (since.basis === "provider") return `since ${when(f, since.at)}`;
  return since.basis === "observed" ? `Orbit first saw that ${when(f, since.at)}` : `it waited already when Orbit first looked, ${when(f, since.at)}`;
}

const dueOf = (f: DayFacts, { view: { due } }: Placed): string | null => (due === null ? null : `due ${due.day}${due.at === null ? "" : ` ${timeOf(f, due.at)}`}${due.from === null ? "" : ` (${flat(due.from, 60)})`}`);

function missionOf(f: DayFacts, { view: { mission } }: Placed): string | null {
  if (mission === null) return null;
  const label = Object.entries(f.missions).find(([, m]) => m.id === mission.id)?.[0];
  return `${label === undefined ? `mission ${quoted(mission.title, 100)}` : `mission ${label}`} (${mission.state}) is about it${mission.asks ? ", and it changed since: the owner has to say whether the mission goes on" : ""}`;
}

function plannedOf(f: DayFacts, { view: { plan } }: Placed): string | null {
  const said = [
    plan.pinned ? "the owner pinned it" : null,
    plan.slot === null ? null : `the owner set ${span(f, plan.slot)} aside for it`,
    plan.snoozedUntil === null ? null : `the owner put it off until ${when(f, plan.snoozedUntil)}`,
    plan.waitingOn === null ? null : `the owner waits for ${quoted(plan.waitingOn.who, DAY_CONTEXT_LIMITS.who)} since ${when(f, plan.waitingOn.since)}`,
  ].filter((x) => x !== null);
  return said.length === 0 ? null : said.join(", ");
}

// Of a conversation: how much was written, and how the last of it begins.
function talkOf(f: DayFacts, { view: { talk } }: Placed): string | null {
  if (talk === null || talk.messages === 0) return null;
  const begins = talk.excerpt === null ? "" : `, and begins ${quoted(talk.excerpt, DAY_CONTEXT_LIMITS.excerpt)}`;
  return `${talk.messages} message(s) unanswered; the last${talk.lastAt === null ? "" : ` at ${when(f, talk.lastAt)}`}${begins}`;
}

function thingLine(label: string, f: DayFacts, p: Placed): string {
  const v = p.view;
  const said = [
    whatItIs(p),
    v.reason === null ? null : REASON[v.reason],
    GROUP[p.group],
    TIER[p.tier],
    dueOf(f, p),
    v.waiting === null ? null : `${quoted(v.waiting.name, DAY_CONTEXT_LIMITS.who)} waits for it`,
    v.turn === null ? null : `${quoted(v.turn.name, DAY_CONTEXT_LIMITS.who)} is to act on it`,
    sinceOf(f, p),
    missionOf(f, p),
    plannedOf(f, p),
    v.state === null ? null : `state ${quoted(v.state, 40)}${v.draft ? ", a draft" : ""}`,
    v.unsure ? "it could not be read the last time: whether it still waits is not certain" : null,
    talkOf(f, p),
    v.said === null ? null : `it says ${quoted(v.said, DAY_CONTEXT_LIMITS.said)}`,
  ].filter((x) => x !== null);
  return flat(`${label}: ${quoted(v.title, DAY_CONTEXT_LIMITS.title)} -- ${said.join("; ")}`, DAY_CONTEXT_LIMITS.line);
}

function busyLine(f: DayFacts, labels: ContextLabels["work"]): string | null {
  if (f.busy.length === 0) return null;
  const byKey = new Map(Object.entries(labels).map(([label, w]) => [w.key, label]));
  const more = f.busy.length > DAY_CONTEXT_LIMITS.busy ? `, and ${f.busy.length - DAY_CONTEXT_LIMITS.busy} more` : "";
  return `Times the owner set aside already: ${f.busy.slice(0, DAY_CONTEXT_LIMITS.busy).map((s) => `${span(f, s)} for ${byKey.get(s.key) ?? "something not given here"}`).join(", ")}${more}.`;
}

function unreadLine(f: DayFacts): string | null {
  if (!f.watches) return `Nothing ${f.withheld.length === 0 ? "" : "else "}is watched at a provider: only what waits inside Orbit is known here.`;
  if (f.unread.length === 0) return f.complete ? null : "Not all of it was read: more may wait than is listed.";
  const each = f.unread.slice(0, DAY_CONTEXT_LIMITS.unread).map((s) => `${quoted(s.title, DAY_CONTEXT_LIMITS.place)} at ${TODAY_PROVIDER_TEXT[s.provider]} (${STANDING[s.standing]}; last read ${s.lastSuccessAt === null ? "never" : when(f, s.lastSuccessAt)})`);
  const more = f.unread.length > each.length ? `, and ${f.unread.length - each.length} more` : "";
  return `Not read as it should be, so more may wait there than is listed: ${each.join(", ")}${more}.`;
}

function clockLine(f: DayFacts): string {
  const [day, time] = when(f, f.now).split(" ") as [string, string];
  return `It is ${WEEKDAYS[weekdayOf(day) - 1]} ${day}, ${time}, where the owner is (${f.timezone}); their day ${f.now < f.ends ? "ends" : "ended"} at ${timeOf(f, f.ends)}.`;
}

// That it is all there is, or that there is nothing, is said only where everything watched was read.
function countLine(given: number, { waited, complete }: DayFacts): string {
  if (waited === 0) return `Nothing of it waits for the owner now${complete ? "" : ", as far as Orbit knows"}.`;
  const how = given < waited ? `The first ${given} of the ${waited}` : `${complete ? "All" : "The"} ${waited}`;
  return `${how} that wait for the owner${complete ? "" : " as far as Orbit knows"}, the most pressing first:`;
}

// What Orbit asks of the CEO when it prepares the plan by itself: for which part of which day, and in which language.
export function dayTaskLines(f: Pick<DayFacts, "now" | "timezone" | "ends">, language: string): string[] {
  const [day, time] = when(f, f.now).split(" ") as [string, string];
  const name = new Intl.DisplayNames(["en"], { type: "language" }).of(language) ?? language;
  return [
    `Orbit asks this, not the owner: plan the rest of the owner's day, ${WEEKDAYS[weekdayOf(day) - 1]} ${day}, from now (${time}) until it ends at ${timeOf(f, f.ends)}.`,
    "Take what the today section holds: first what keeps others from working, what is overdue and what is due today, then what somebody waits for, then the rest as far as the day goes. Leave out what is not the owner's move now.",
    `Write every text of the plan in ${name} (${language}).`,
    "Answer with ONE orbit-day-plan block and then your decision (DIRECT_ANSWER), and nothing else: the owner reads the plan on Orbit Today, not this conversation.",
  ];
}

// How much of it the CEO was given, for the account of what an answer stands on: never what the things are called.
export function dayGivenLine(f: DayTold): string {
  const from = [...new Set(f.things.map((p) => (p.view.origin === "orbit" ? "Orbit itself" : TODAY_PROVIDER_TEXT[p.view.origin])))].sort();
  const kept = f.withheld.length === 0 ? "" : ` ${f.withheld.map((p) => TODAY_PROVIDER_TEXT[p]).join(" and ")} was kept back.`;
  const how = f.things.length < f.waited ? `the first ${f.things.length} of ${f.waited}` : `${f.complete ? "all" : "the"} ${f.waited}`;
  const what = f.waited === 0 ? `nothing of it waited for the owner${f.complete ? "" : ", as far as Orbit knew"}` : `${how} that waited for the owner${f.complete ? "" : " as far as Orbit knew"} (${from.join(", ")})`;
  const unread = f.watches ? (f.complete ? "" : " Not all of it was read.") : ` Nothing ${kept === "" ? "" : "else "}was watched at a provider.`;
  return `Orbit Today, as it was ${when(f, f.now)}: ${what}.${kept}${unread}`;
}

// An earlier answer's words, each thing in them under the label it has now. One that is not given now has none.
export function relabelled(text: string, was: readonly { label: string; key: string }[], now: ContextLabels["work"]): string {
  const [keys, labels] = [new Map(was.map((w) => [w.label, w.key])), new Map(Object.entries(now).map(([label, w]) => [w.key, label]))];
  return text.replace(/\bW\d{1,3}\b/g, (label) => {
    const key = keys.get(label);
    return key === undefined ? label : (labels.get(key) ?? "something that is not listed now");
  });
}

export function dayContextOf(f: DayFacts): DayContext {
  const things = f.things.slice(0, DAY_CONTEXT_LIMITS.things);
  const labels = Object.fromEntries(things.map((p, i) => [`W${i + 1}`, { key: p.view.key }]));
  const withheld = f.withheld.length === 0 ? null : `The owner keeps back what waits for them at ${f.withheld.map((p) => TODAY_PROVIDER_TEXT[p]).join(" and ")}: it is not given to you.`;
  const lines = [clockLine(f), countLine(things.length, f), ...things.map((p, i) => thingLine(`W${i + 1}`, f, p)), busyLine(f, labels), withheld, unreadLine(f)];
  return { lines: lines.filter((l) => l !== null), labels };
}
