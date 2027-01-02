// ORBIT TODAY (Orbit Web 0.9.0, ADR 0067): what a person of an account has to do, and why. The work itself is at its
// provider (GitHub, Azure DevOps) or inside Orbit; Today keeps what it SAW of it, when, and how a person plans it.
//
// The words here are the database's too: each list below is the CHECK of its column (migration 23), and a test holds the
// two to one another (tests/integration/today-data.spec.ts).
//
// Four things Today never confuses:
//   - what the provider says of an item (its state, its due date) and what Orbit concludes of it (`TodayItemStatus`);
//   - an item, and each time it became the person's (a ROUND: assigned again, asked for a review again);
//   - the provider's dates and a person's own plan (pinned, ordered, a slot, snoozed, waiting);
//   - a source that has nothing, and one that could not be read.
//
// What a person was written in Teams is one more kind of work here, with one difference: its text is somebody's words to
// them. Of it Today keeps who wrote, where, when, and the beginning of one message, for as long as it waits.
import type { Checked } from "./validate.js";
import { isTimeZone } from "./workforce.js";

export const TODAY_PROVIDERS = ["github", "azure_devops", "microsoft_teams"] as const;
export type TodayProvider = (typeof TODAY_PROVIDERS)[number];

// Where a person signs in through the provider's own program on the server, with one identity of the account at a time. At
// Microsoft Teams they sign in in their own browser, with as many accounts as they have (microsoft.ts).
export const TODAY_CLI_PROVIDERS = ["github", "azure_devops"] as const satisfies readonly TodayProvider[];
export type TodayCliProvider = (typeof TODAY_CLI_PROVIDERS)[number];

export const TODAY_PROVIDER_TEXT: Record<TodayProvider, string> = { github: "GitHub", azure_devops: "Azure DevOps", microsoft_teams: "Microsoft Teams" };

export const isTodayCliProvider = (v: unknown): v is TodayCliProvider => typeof v === "string" && (TODAY_CLI_PROVIDERS as readonly string[]).includes(v);

// A CONNECTION is an identity a person of the account proved at a provider by signing in. `reauth_required`: the provider
// no longer takes that sign-in, and nothing it read is shown until the same person signs in again. `ended`: disconnected,
// or another identity took its place, or the app it signed in through was removed -- it never comes back.
export const TODAY_CONNECTION_STATES = ["connected", "reauth_required", "ended"] as const;
export type TodayConnectionState = (typeof TODAY_CONNECTION_STATES)[number];

export const TODAY_CONNECTION_ENDINGS = ["disconnected", "identity_changed", "app_removed"] as const;
export type TodayConnectionEnding = (typeof TODAY_CONNECTION_ENDINGS)[number];

// A SOURCE is one scope a person chose to watch with a connection -- but the chats of a Teams account, which are what the
// account is added for: they come with it.
export const TODAY_SOURCE_KINDS = ["github_repository", "azure_project", "azure_repository", "teams_chats", "teams_channel"] as const;
export type TodaySourceKind = (typeof TODAY_SOURCE_KINDS)[number];

// unconfirmed: it was chosen with an identity that ended, and is not read until a person confirms it with this one.
export const TODAY_SOURCE_STATES = ["active", "paused", "unconfirmed", "access_lost", "removed"] as const;
export type TodaySourceState = (typeof TODAY_SOURCE_STATES)[number];

// What is read of a source, each with its own place: a repository's issues and its pull requests, a project's work items,
// what was written in a person's chats or in a channel.
export const TODAY_STREAMS = ["issues", "reviews", "work_items", "messages"] as const;
export type TodayStream = (typeof TODAY_STREAMS)[number];

export const STREAMS_OF: Record<TodaySourceKind, readonly TodayStream[]> = {
  github_repository: ["issues", "reviews"],
  azure_project: ["work_items"],
  azure_repository: ["reviews"],
  teams_chats: ["messages"],
  teams_channel: ["messages"],
};

export const PROVIDER_OF_SOURCE: Record<TodaySourceKind, TodayProvider> = {
  github_repository: "github",
  azure_project: "azure_devops",
  azure_repository: "azure_devops",
  teams_chats: "microsoft_teams",
  teams_channel: "microsoft_teams",
};

// How often everything of a source at Microsoft Teams is read, in minutes: once a day. Microsoft lets an app ask what is new
// in a person's Teams no more often than that; between two such readings it says itself that something was written
// somewhere, and that one place is read.
export const TODAY_TEAMS_MINUTES = 1440;

// webhook: the provider said that something happened. reminder: a reminder is due, and what it is about is asked for again
// before it is told. visit: the person opened Orbit Today, and the conversations that wait there are looked at again.
// review: the draft of a review is about to be prepared, or to be shown, and the pull request it is about is looked at
// again.
export const TODAY_SYNC_REASONS = ["schedule", "manual", "webhook", "retry", "resume", "reminder", "visit", "review"] as const;
export type TodaySyncReason = (typeof TODAY_SYNC_REASONS)[number];

// partial: some sources were read and some were not.
export const TODAY_SYNC_STATES = ["queued", "running", "completed", "partial", "failed", "cancelled"] as const;
export type TodaySyncState = (typeof TODAY_SYNC_STATES)[number];

export const TODAY_SOURCE_READINGS = ["queued", "running", "completed", "failed", "skipped"] as const;
export type TodaySourceReading = (typeof TODAY_SOURCE_READINGS)[number];

// conversation: a chat, or one thread of a channel.
export const TODAY_ITEM_KINDS = ["issue", "pull_request", "work_item", "conversation"] as const;
export type TodayItemKind = (typeof TODAY_ITEM_KINDS)[number];

// What Orbit concludes, and only from a read of the object itself or a list that names it: never from its absence.
//   open               it is the person's now
//   unassigned         it is open, and somebody else's or nobody's
//   request_withdrawn  the review is no longer asked of them
//   reviewed           they gave their review
//   answered           they wrote in the conversation themselves since
//   read               they read what was written there, as the provider says
//   handled            they said in Orbit Web that they are done with the conversation
//   closed             closed or merged at the provider
//   moved              it left what is watched (another project, another repository)
//   access_lost        the provider no longer lets this identity read it
//   unknown            it could not be read: neither open nor closed is claimed
export const TODAY_ITEM_STATUSES = ["open", "unassigned", "request_withdrawn", "reviewed", "answered", "read", "handled", "closed", "moved", "access_lost", "unknown"] as const;
export type TodayItemStatus = (typeof TODAY_ITEM_STATUSES)[number];

// messaged: somebody wrote in a chat they are in. mentioned: somebody named them in a channel.
export const TODAY_REASONS = ["assigned", "review_requested", "messaged", "mentioned"] as const;
export type TodayReason = (typeof TODAY_REASONS)[number];

// When a round began, and who says so.
//   provider   the provider named the time
//   observed   Orbit read the source before it and after it: it began between the two, and this is when Orbit first saw it
//   found      it was so already when Orbit first read the source: it began some time before, nobody here knows when
export const TODAY_ROUND_BASES = ["provider", "observed", "found"] as const;
export type TodayRoundBasis = (typeof TODAY_ROUND_BASES)[number];

export const TODAY_ROUND_ENDINGS = ["unassigned", "request_withdrawn", "reviewed", "answered", "read", "handled", "closed", "moved", "connection_ended"] as const;
export type TodayRoundEnding = (typeof TODAY_ROUND_ENDINGS)[number];

// message: something was written that the person is told of -- who wrote, when, and whether it names them; never what.
export const TODAY_EVENT_TYPES = ["found", "round_started", "round_ended", "state", "assignee", "due", "title", "head", "base", "draft", "message", "access_lost", "access_back"] as const;
export type TodayEventType = (typeof TODAY_EVENT_TYPES)[number];

export const TODAY_REMINDER_KINDS = ["snooze", "slot", "due_soon", "overdue", "review_wait", "changed", "message"] as const;
export type TodayReminderKind = (typeof TODAY_REMINDER_KINDS)[number];

export const TODAY_REMINDER_STATES = ["scheduled", "told", "cancelled"] as const;
export type TodayReminderState = (typeof TODAY_REMINDER_STATES)[number];

// What a person made of an item: a mission given from it, one that was there already, or a software requirement drafted
// from it.
export const TODAY_LINK_PURPOSES = ["delegation", "mission", "requirement"] as const;
export type TodayLinkPurpose = (typeof TODAY_LINK_PURPOSES)[number];

export const TODAY_LIMITS = {
  syncMinutesMin: 5,
  syncMinutesMax: 1440,
  reviewWaitHoursMax: 336,
  staleDaysMax: 90,
  dueSoonHoursMax: 168,
  daysOff: 60,
} as const;

// ---- how the account's day runs --------------------------------------------------------------------------------------

export interface TodayPreferences {
  // The IANA time zone every time of day below is in.
  timezone: string;
  // ISO weekdays, 1 Monday to 7 Sunday: the days a briefing is made for, and "the next working day" of a snooze.
  workDays: number[];
  // Days off among them (YYYY-MM-DD).
  daysOff: string[];
  // Whether the chosen sources are read on their schedule, and how often a source is that says nothing of its own.
  discoveryOn: boolean;
  syncMinutes: number;
  // One briefing for each working day, made at this local time. It is also when a snoozed item comes back that day.
  briefingOn: boolean;
  briefingAt: string;
  // Whether Orbit reminds of something by itself, and the local hours in which it does not (from after until: over
  // midnight; null: none). It does not on a day off either. A time the person chose is told when it comes, whatever is
  // set here.
  remindersOn: boolean;
  quietHours: { from: string; until: string } | null;
  // How long a review waits before it is said to wait long; how long an item has not moved before that is said; and how
  // near a due date is near.
  reviewWaitHours: number;
  staleDays: number;
  dueSoonHours: number;
}

export interface TodayPreferencesView extends TodayPreferences {
  // False until a person saved them: what is shown is what Orbit suggests. No briefing is made, and Orbit reminds of
  // nothing by itself -- only when a time comes that the person chose.
  saved: boolean;
  // The next briefing: when, and the local date it is for. Null: none is due (not saved, or briefings are off).
  nextBriefing: { at: string; period: string } | null;
  updatedAt: string | null;
  // 0 before the first save: what the first save says it saw (If-Match: "0").
  version: number;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const NOT_OBJECT: Checked<never> = { ok: false, errors: ["the request must be a JSON object"] };
const unknownFields = (body: Record<string, unknown>, allowed: readonly string[]): string[] => Object.keys(body).filter((k) => !allowed.includes(k)).map((k) => `${k} is not a field of this request`);
const checked = <T>(errors: string[], value: () => T): Checked<T> => (errors.length > 0 ? { ok: false, errors } : { ok: true, value: value() });

const LOCAL_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|[+-]\d{2}:\d{2})$/;

export const isLocalTime = (v: unknown): v is string => typeof v === "string" && LOCAL_TIME.test(v);

// Between two local times of a day, "HH:MM". `until` before `from` is the next morning (22:00 until 06:00).
export interface LocalHours {
  from: string;
  until: string;
}

export function checkLocalHours(v: unknown, at: string): Checked<LocalHours | null> {
  if (v === null || v === undefined) return { ok: true, value: null };
  if (!isRecord(v)) return { ok: false, errors: [`${at} must be { from: "HH:MM", until: "HH:MM" } or null`] };
  const errors = Object.keys(v).filter((k) => k !== "from" && k !== "until").map((k) => `${k} is not a field of ${at}`);
  if (!isLocalTime(v.from) || !isLocalTime(v.until)) errors.push(`${at} must be { from: "HH:MM", until: "HH:MM" } or null`);
  else if (v.from === v.until) errors.push(`${at} begins and ends at the same time: use null for the whole day`);
  return checked(errors, () => ({ from: v.from as string, until: v.until as string }));
}

// A day that exists (2026-02-30 does not).
export function isLocalDay(v: unknown): v is string {
  const m = typeof v === "string" ? DAY.exec(v) : null;
  if (m === null) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, d));
  return y >= 2000 && t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

const inRange = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const isWeekday = (v: unknown): v is number => inRange(v, 1, 7);

const PREFERENCE_FIELDS = ["timezone", "workDays", "daysOff", "discoveryOn", "syncMinutes", "briefingOn", "briefingAt", "remindersOn", "quietHours", "reviewWaitHours", "staleDays", "dueSoonHours"] as const;

function quietErrors(v: unknown): string[] {
  if (v === null) return [];
  if (!isRecord(v)) return ["quietHours must be null, or have from and until"];
  const errors = unknownFields(v, ["from", "until"]).map((e) => `quietHours.${e}`);
  if (!isLocalTime(v.from) || !isLocalTime(v.until)) errors.push("quietHours.from and quietHours.until must be HH:MM");
  else if (v.from === v.until) errors.push("quietHours.from and quietHours.until must differ: quiet all day is reminders turned off");
  return errors;
}

// A moment as a browser says one back, in one spelling (null: it is none).
export const todayInstant = (v: unknown): string | null => (typeof v === "string" && INSTANT.test(v) && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);

// The whole of them, replaced at once: a field left out is a mistake, never a default nobody chose.
export function checkTodayPreferences(body: unknown): Checked<TodayPreferences> {
  if (!isRecord(body)) return NOT_OBJECT;
  const L = TODAY_LIMITS;
  const errors = unknownFields(body, PREFERENCE_FIELDS);
  if (!isTimeZone(body.timezone)) errors.push("timezone must be an IANA time zone (Asia/Ho_Chi_Minh)");
  if (!Array.isArray(body.workDays) || body.workDays.length === 0 || !body.workDays.every(isWeekday)) errors.push("workDays must list at least one day, 1 (Monday) to 7 (Sunday)");
  if (!Array.isArray(body.daysOff) || body.daysOff.length > L.daysOff || !body.daysOff.every(isLocalDay)) errors.push(`daysOff must be a list of at most ${L.daysOff} days, each YYYY-MM-DD`);
  for (const k of ["discoveryOn", "briefingOn", "remindersOn"] as const) if (typeof body[k] !== "boolean") errors.push(`${k} must be true or false`);
  if (!inRange(body.syncMinutes, L.syncMinutesMin, L.syncMinutesMax)) errors.push(`syncMinutes must be a whole number from ${L.syncMinutesMin} to ${L.syncMinutesMax}`);
  if (!isLocalTime(body.briefingAt)) errors.push("briefingAt must be HH:MM");
  errors.push(...quietErrors(body.quietHours));
  if (!inRange(body.reviewWaitHours, 1, L.reviewWaitHoursMax)) errors.push(`reviewWaitHours must be a whole number from 1 to ${L.reviewWaitHoursMax}`);
  if (!inRange(body.staleDays, 1, L.staleDaysMax)) errors.push(`staleDays must be a whole number from 1 to ${L.staleDaysMax}`);
  if (!inRange(body.dueSoonHours, 1, L.dueSoonHoursMax)) errors.push(`dueSoonHours must be a whole number from 1 to ${L.dueSoonHoursMax}`);
  return checked(errors, () => ({
    timezone: body.timezone as string,
    workDays: [...new Set(body.workDays as number[])].sort((a, b) => a - b),
    daysOff: [...new Set(body.daysOff as string[])].sort(),
    discoveryOn: body.discoveryOn as boolean,
    syncMinutes: body.syncMinutes as number,
    briefingOn: body.briefingOn as boolean,
    briefingAt: body.briefingAt as string,
    remindersOn: body.remindersOn as boolean,
    quietHours: body.quietHours === null ? null : { from: (body.quietHours as { from: string }).from, until: (body.quietHours as { until: string }).until },
    reviewWaitHours: body.reviewWaitHours as number,
    staleDays: body.staleDays as number,
    dueSoonHours: body.dueSoonHours as number,
  }));
}
