// WHAT ORBIT WEB DOES BY ITSELF (0.9.0, ADR 0067): of each thing it goes on with while nobody looks, whether it is on, when
// it last did its work and when it does so next; what stands in its way; how much waits for its turn; how much of what an AI
// may be set to by itself is used; and what ran, a line each, with when it was due, how long it took and how often it was
// tried.
//
// It is a place to look. Everything on it is switched, settled and put right in a place of its own, and that place is named.
// One thing has no other place, so it is done here: what Orbit Web gave up on is asked for again (DeadLetters). Nothing that
// was written in a message, a ticket or a change is on it, and what is said of a failure is Orbit Web's own sentence, or one
// that went through the filter everything it keeps of a failure goes through.
import type { TodayProvider } from "./today.js";
import type { RequeueDeadLetterRequest } from "./workforce.js";

// ---- the features --------------------------------------------------------------------------------------------------------

export const ACTIVITY_FEATURES = [
  // GitHub and Azure DevOps, read for Orbit Today.
  "reading",
  // Teams: the conversations of each account, and what Microsoft tells of them.
  "teams",
  "briefings",
  "reminders",
  // The plan of the day the CEO writes.
  "ceo",
  // What an event from outside, or one of Orbit Web's own, starts.
  "rules",
  // Drafts of reviews that waited too long.
  "reviews",
  // The Software Factory's pull requests, and the checks that run on them.
  "deliveries",
  // Mail, Teams messages and results on their way out.
  "sending",
] as const;
export type ActivityFeature = (typeof ACTIVITY_FEATURES)[number];

// "on": it goes on by itself. "off": a person switched it off; what it did before is kept. "unset": there is nothing yet
// that it could go on with.
export const ACTIVITY_FEATURE_STATES = ["on", "off", "unset"] as const;
export type ActivityFeatureState = (typeof ACTIVITY_FEATURE_STATES)[number];

export interface ActivityFeatureView {
  feature: ActivityFeature;
  state: ActivityFeatureState;
  // Something of it is under way now.
  atWork: boolean;
  // How many things it looks after: repositories and projects, conversations, rules, pull requests, what is on its way out
  // (null: it is one thing by itself).
  watched: number | null;
  // When it last did its work (null: never), and when something of it is due next (null: nothing is; it may still answer to
  // what happens). `lateMinutes`: for how long that has been due and not begun (0: it is not late).
  lastAt: string | null;
  nextAt: string | null;
  lateMinutes: number;
  // Where it is switched on and off, or begun.
  place: ActivityPlace;
}

// ---- where a thing is dealt with -------------------------------------------------------------------------------------------

export const ACTIVITY_PAGES = [
  // Settings.
  "connections",
  "connectors",
  "today_settings",
  "ceo_settings",
  // Orbit Today: the day itself, one thing of it by its key, the briefing of a day, a plan of the CEO's.
  "today",
  "today_item",
  "briefing",
  "plan",
  // What waits for a decision of theirs, and the rules every decision is made by.
  "needs_me",
  "policy",
  // Automation's: what events come from, a rule, the template and the grant it starts work under, and what one rule made of
  // one event.
  "source",
  "rule",
  "template",
  "grant",
  "execution",
  "mission",
  // The company's Software Factory.
  "factory",
] as const;
export type ActivityPage = (typeof ACTIVITY_PAGES)[number];

export interface ActivityPlace {
  page: ActivityPage;
  // Which one of them, where each has a page of its own (null: the page they are all on).
  id: string | null;
}

// ---- what stands in the way ------------------------------------------------------------------------------------------------

// What puts it right:
//   wait      nothing: Orbit Web goes on by itself (`nextAt`, where that is known)
//   sign_in   to sign in there again
//   access    to be given access there again, or to stop asking for it
//   confirm   to say that it is still to be watched, now that somebody else is signed in
//   change    to change what was set, for it keeps this from going on
//   settle    to look there and say what became of it, for Orbit Web cannot know
//   again     to have it done again: Orbit Web gave it up
export const ACTIVITY_REMEDIES = ["wait", "sign_in", "access", "confirm", "change", "settle", "again"] as const;
export type ActivityRemedy = (typeof ACTIVITY_REMEDIES)[number];

// The work of Orbit Web's own that stands still once it was given up, by what it does. (Everything else it does begins anew
// by itself, or its failure is told where the thing itself is.)
export const ACTIVITY_WORKS = [
  "judge_event",
  "start_rule",
  "withdraw_approval",
  "send_mail",
  "send_message",
  "withdraw_experience",
  "judge_objective",
  // What follows from something that happened in the office.
  "follow_up",
] as const;
export type ActivityWork = (typeof ACTIVITY_WORKS)[number];

export interface ActivityTroubleView {
  // Which one it is, from one reading to the next.
  key: string;
  // Everything it stands in the way of (none: work of the office that none of the features has a name for).
  features: ActivityFeature[];
  // The things it is about, as their own place calls them: the first few of them, and how many there are beside those.
  names: string[];
  more: number;
  // Of what Orbit Web gave up, what it was.
  work: ActivityWork | null;
  code: string;
  why: string;
  // Since when, where that is known, and how often it was tried in vain.
  since: string | null;
  tries: number;
  nextAt: string | null;
  remedy: ActivityRemedy;
  place: ActivityPlace | null;
  // How what Orbit Web gave up on is asked for again (null: it did not give this up).
  again: RequeueDeadLetterRequest | null;
}

// How many things a trouble names before it counts the rest.
export const ACTIVITY_NAMES = 3;

// ---- what waits for its turn, and what an AI may be set to ---------------------------------------------------------------------

export interface ActivityQueueView {
  // Orbit Web's own work: due and not begun; under way; tried and to be tried again; asked for a later time. Since when the
  // oldest of what is due waits (null: nothing is).
  waiting: number;
  running: number;
  retrying: number;
  later: number;
  oldestAt: string | null;
  // The runs of an AI: at work, waiting for their turn and since when the oldest does, and how many may be at work at once
  // (null: nothing was set aside for the account yet, for none ever ran).
  ai: { running: number; waiting: number; oldestAt: string | null; atOnce: number | null };
}

// What an AI may be set to by itself:
//   ceo_day    runs of the CEO's AI for plans of today
//   per_hour, per_day, open   missions a grant of Automation's started in the last hour and in the last day, and those of
//                             them that are not over
export const ACTIVITY_ALLOWANCES = ["ceo_day", "per_hour", "per_day", "open"] as const;
export type ActivityAllowance = (typeof ACTIVITY_ALLOWANCES)[number];

export interface ActivityAllowanceView {
  // The grant's name (null: it is the CEO's).
  grant: string | null;
  // (`allowed` null: no limit was set.)
  limits: { of: ActivityAllowance; used: number; allowed: number | null }[];
  place: ActivityPlace;
}

// GET /api/activity
export interface ActivityView {
  features: ActivityFeatureView[];
  // The features the account's policy lets nobody read now: nothing of them is said.
  withheld: ActivityFeature[];
  // What a person can put right first, the longest first; then what Orbit Web goes on with by itself.
  troubles: ActivityTroubleView[];
  queue: ActivityQueueView;
  allowances: ActivityAllowanceView[];
  asOf: string;
}

// ---- what ran ------------------------------------------------------------------------------------------------------------------

export const ACTIVITY_ENTRY_KINDS = [
  // The sources of one connection, read.
  "reading",
  "briefing",
  "reminder",
  "plan",
  // What one rule made of one event.
  "event",
  "review",
  // One step towards a pull request of the Factory's, at its provider.
  "step",
  "mail",
  "message",
  // An accepted result, on its way to where it goes.
  "result",
] as const;
export type ActivityEntryKind = (typeof ACTIVITY_ENTRY_KINDS)[number];

// "partly": some of it could be done. "skipped": there was a reason not to do it, or a person took it back. "unknown": it was
// sent, and nobody knows what became of it.
export const ACTIVITY_RESULTS = ["waiting", "running", "done", "partly", "skipped", "unknown", "failed"] as const;
export type ActivityResult = (typeof ACTIVITY_RESULTS)[number];

export interface ActivityEntryView {
  id: string;
  feature: ActivityFeature;
  kind: ActivityEntryKind;
  provider: TodayProvider | null;
  // What it was about, as its own place calls it (null: nothing that may be named here).
  name: string | null;
  // More of it, in the words of its kind: why the sources were read (TodaySyncReason), what was to be remembered
  // (TodayReminderKind), who asked for the plan, which step it was (null: there is no more to say).
  detail: string | null;
  result: ActivityResult;
  // Why it did not come to more, where it did not.
  code: string | null;
  why: string | null;
  // When it was due or asked for, when it was begun (null: it was not, or that is not kept once it is over), and when it was
  // over.
  askedAt: string;
  beganAt: string | null;
  endedAt: string | null;
  // How often it was begun (null: that is not counted) -- and, of a reading, how many of its sources were read, of how many,
  // how many requests that took, and how many of them were made again.
  tries: number | null;
  parts: { done: number; all: number } | null;
  requests: { made: number; again: number } | null;
  place: ActivityPlace | null;
  // What everything that was recorded with it is found by in Governance › Audit (null: nothing was).
  correlationId: string | null;
}

// GET /api/activity/log?feature=&result=&cursor=&limit=     the newest first
export interface ActivityLogPage {
  entries: ActivityEntryView[];
  nextCursor: string | null;
  withheld: ActivityFeature[];
  asOf: string;
}
