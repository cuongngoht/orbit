// THE WORDS ORBIT TODAY IS SAID IN (0.9.0), wherever a page shows it. What Orbit does not know is not said: a time it was
// given is that time, one it only noticed is "noticed", and a thing found already there was "first seen". A time of day is
// said by the person's own clock, whatever zone the browser is in.
import type { BadgeProps } from "@fluentui/react-components";
import {
  INBOX_KIND_TEXT,
  TODAY_TALK_LIMITS,
  type InboxKind,
  type MissionState,
  type ReviewStatusCode,
  type TodayBriefingSection,
  type TodayChange,
  type TodayClock,
  type TodayConnectionState,
  type TodayDue,
  type TodayFit,
  type TodayGroup,
  type TodayItemView,
  type TodayOrigin,
  type TodayPlan,
  type TodayProvider,
  type TodayReason,
  type TodayReminderKind,
  type TodayReminderView,
  type TodayRoundEnding,
  type TodaySince,
  type TodaySlot,
  type TodaySourceKind,
  type TodaySourceState,
  type TodayTalk,
  type TodayTier,
} from "@orbit-web/contracts";
import type { I18nContextValue, MessageKey } from "../../i18n";
import type { MarkedSource } from "../../components/SourceMark";
import { humanActionLabel } from "../governance/humanize";
import { REVIEW_STATUS_KEYS } from "../office/PendingReviews";

type T = I18nContextValue["t"];

export interface StateWord {
  key: MessageKey;
  color: BadgeProps["color"];
}

export const PROVIDER_NAME: Readonly<Record<TodayProvider, MessageKey>> = {
  github: "today.provider.github",
  azure_devops: "today.provider.azureDevOps",
  microsoft_teams: "today.provider.microsoftTeams",
};

// The mark a provider is shown with (components/SourceMark.tsx).
export const PROVIDER_MARK: Readonly<Record<TodayProvider, MarkedSource>> = { github: "github", azure_devops: "azure", microsoft_teams: "teams" };

export const CONNECTION_STATE: Readonly<Record<TodayConnectionState, StateWord>> = {
  connected: { key: "today.connections.state.connected", color: "success" },
  reauth_required: { key: "today.connections.state.reauthRequired", color: "warning" },
  ended: { key: "today.connections.state.ended", color: "subtle" },
};

export const SOURCE_STATE: Readonly<Record<TodaySourceState, StateWord>> = {
  active: { key: "today.sources.state.active", color: "success" },
  paused: { key: "today.sources.state.paused", color: "subtle" },
  unconfirmed: { key: "today.sources.state.unconfirmed", color: "warning" },
  access_lost: { key: "today.sources.state.accessLost", color: "danger" },
  removed: { key: "today.sources.state.removed", color: "subtle" },
};

// Why something is the person's.
export const REASON: Readonly<Record<TodayReason, MessageKey>> = {
  assigned: "today.item.assigned",
  review_requested: "today.item.reviewRequested",
  messaged: "today.item.messaged",
  mentioned: "today.item.mentioned",
};

// ---- days and times ---------------------------------------------------------------------------------------------------

// The moment a page is read at, by the person's own clock.
export interface Moment extends TodayClock {
  now: string;
}

const MINUTE = 60_000;
const DAY = 86_400_000;

// A day of the calendar (YYYY-MM-DD) as a person writes it: the same day wherever the browser is.
const noon = (day: string): Date => new Date(`${day}T12:00:00Z`);
export const calendarDay = (day: string): string => noon(day).toLocaleDateString(undefined, { dateStyle: "medium", timeZone: "UTC" });
export const longDay = (day: string): string => noon(day).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
// A day of the week, by its number (1 Monday to 7 Sunday).
export const weekday = (n: number): string => new Date(Date.UTC(2024, 0, n)).toLocaleDateString(undefined, { weekday: "long", timeZone: "UTC" });
const shortDay = (day: string): string => noon(day).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
export const daysLater = (day: string, n: number): string => new Date(noon(day).getTime() + n * DAY).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string): number => Math.round((noon(to).getTime() - noon(from).getTime()) / DAY);

// An instant by a clock of that zone; by the browser's own, when it does not know the zone.
function inZone<V>(timezone: string, of: (timeZone: string | undefined) => V): V {
  try {
    return of(timezone);
  } catch {
    return of(undefined);
  }
}
// A time of day (HH:MM) as a person writes it, and the time from one to another.
const clockText = (time: string): string => new Date(`2024-01-01T${time}:00Z`).toLocaleTimeString(undefined, { timeStyle: "short", timeZone: "UTC" });
export const hoursText = ({ from, until }: { from: string; until: string }): string => `${clockText(from)}–${clockText(until)}`;
const clock = (at: string, timezone: string): string => inZone(timezone, (timeZone) => new Date(at).toLocaleTimeString(undefined, { timeStyle: "short", timeZone }));
export const exactly = (at: string, timezone: string): string => inZone(timezone, (timeZone) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short", timeZone }));

// The day and the time of day an instant is there, as an input takes them (YYYY-MM-DD, HH:MM).
export function localIn(at: string, timezone: string): { day: string; time: string } {
  const how: Intl.DateTimeFormatOptions = { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
  const parts = inZone(timezone, (timeZone) => new Intl.DateTimeFormat("en-US", { ...how, timeZone }).formatToParts(new Date(at)));
  const of = (type: Intl.DateTimeFormatPartTypes): string => parts.find((p) => p.type === type)?.value ?? "";
  return { day: `${of("year")}-${of("month")}-${of("day")}`, time: `${of("hour")}:${of("minute")}` };
}

export const momentIn = (now: string, timezone: string): Moment => ({ now, timezone, day: localIn(now, timezone).day });

// A time as a person names it from the day they are in: today's by its hour alone, any other with its day.
function onDay(day: string, time: string, m: Moment, t: T): string {
  const days = daysBetween(m.day, day);
  if (days === 0) return time;
  if (days === 1) return t("today.at.tomorrow", { time });
  return days === -1 ? t("today.at.yesterday", { time }) : t("today.at.day", { day: shortDay(day), time });
}
export const momentText = (at: string, m: Moment, t: T): string => onDay(localIn(at, m.timezone).day, clock(at, m.timezone), m, t);
export const slotText = ({ start, end }: TodaySlot, m: Moment, t: T): string => onDay(localIn(start, m.timezone).day, `${clock(start, m.timezone)}–${clock(end, m.timezone)}`, m, t);

// How long before `now` something was.
export function ago(at: string, now: string, t: T): string {
  const minutes = Math.floor((Date.parse(now) - Date.parse(at)) / MINUTE);
  if (minutes < 1) return t("today.ago.now");
  if (minutes < 60) return t(minutes === 1 ? "today.ago.minute" : "today.ago.minutes", { n: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t(hours === 1 ? "today.ago.hour" : "today.ago.hours", { n: hours });
  const days = Math.floor(hours / 24);
  return t(days === 1 ? "today.ago.day" : "today.ago.days", { n: days });
}

// When something is due, from where the person is (null: only the day it is), with what gives it the date.
export function dueText(due: TodayDue, m: Moment | null, t: T): string {
  const said = m === null ? t("today.due.day", { day: calendarDay(due.day) }) : dueFrom(due, m, t);
  return due.from === null ? said : t("today.due.from", { due: said, from: due.from });
}

function dueFrom(due: TodayDue, m: Moment, t: T): string {
  const days = daysBetween(m.day, due.day);
  if (days === 0 && due.at !== null) return t(Date.parse(due.at) <= Date.parse(m.now) ? "today.due.todayPast" : "today.due.todayAt", { time: clock(due.at, m.timezone) });
  if (days === 0) return t("today.due.today");
  if (days === 1) return t("today.due.tomorrow");
  if (days === -1) return t("today.due.yesterday");
  return t(days < 0 ? "today.due.past" : "today.due.day", { day: calendarDay(due.day) });
}

// Until when a thing on the list waits: an approval nobody gave by then is no longer asked.
export function untilText(i: TodayItemView, m: Moment | null, t: T): string | null {
  if (i.due === null) return null;
  const said = dueText(i.due, i.done === null ? m : null, t);
  return i.kind === "approval" ? t("today.due.expires", { due: said }) : said;
}

// Since when it is the person's, or waits.
export function sinceText(since: TodaySince, reason: TodayReason | null, now: string, t: T): string {
  const when = { ago: ago(since.at, now, t) };
  if (since.basis === "found") return t("today.since.found", when);
  if (since.basis === "observed") return t("today.since.observed", when);
  if (reason === null) return t("today.since.opened", when);
  return t(reason === "review_requested" ? "today.since.asked" : "today.since.assigned", when);
}

// ---- what the person plans, and is told ----------------------------------------------------------------------------------

// What they plan with a thing, a few words each.
export function planTexts(p: TodayPlan, m: Moment, t: T): string[] {
  const out: string[] = [];
  if (p.slot !== null) out.push(t("today.plan.slotIs", { when: slotText(p.slot, m, t) }));
  if (p.snoozedUntil !== null) out.push(t("today.plan.putOffIs", { when: momentText(p.snoozedUntil, m, t) }));
  if (p.waitingOn !== null) out.push(t("today.plan.waitingIs", { who: p.waitingOn.who, when: momentText(p.waitingOn.since, m, t) }));
  return out;
}

// Why Orbit speaks of it.
export const REMINDER: Readonly<Record<TodayReminderKind, StateWord>> = {
  snooze: { key: "today.notices.kind.snooze", color: "brand" },
  slot: { key: "today.notices.kind.slot", color: "brand" },
  due_soon: { key: "today.notices.kind.dueSoon", color: "warning" },
  overdue: { key: "today.notices.kind.overdue", color: "danger" },
  review_wait: { key: "today.notices.kind.reviewWait", color: "warning" },
  changed: { key: "today.notices.kind.changed", color: "informative" },
  message: { key: "today.notices.kind.message", color: "brand" },
};

// What it says of it. Of a thing that may not be shown now, only that.
export function reminderText(r: TodayReminderView, m: Moment, t: T): string {
  if (r.kind === "message") return r.change === null ? t("today.notices.message") : wroteText(r.change.detail, t);
  if (r.kind === "changed") return r.change === null ? t("today.notices.changed") : eventText(r.change, t);
  if (r.kind === "due_soon" || r.kind === "overdue") return r.due === null ? t("today.notices.due") : dueText(r.due, m, t);
  const when = momentText(r.at ?? r.dueAt, m, t);
  if (r.kind === "snooze") return t("today.notices.snooze", { when });
  return t(r.kind === "slot" ? "today.notices.slot" : "today.notices.reviewWait", { when });
}

export const BRIEFING_SECTION: Readonly<Record<TodayBriefingSection, MessageKey>> = {
  decide: "today.briefing.section.decide",
  overdue: "today.briefing.section.overdue",
  due_today: "today.briefing.section.dueToday",
  review: "today.briefing.section.review",
  messages: "today.briefing.section.messages",
  new: "today.briefing.section.new",
  changed: "today.briefing.section.changed",
  done: "today.briefing.section.done",
  stale: "today.briefing.section.stale",
};

// ---- where things are, and what they are ---------------------------------------------------------------------------------

export const originName = (o: TodayOrigin, t: T): string => (o === "orbit" ? t("today.origin.orbit") : t(PROVIDER_NAME[o]));

// The provider's own page of it, if that is where the address leads.
const HOST: Readonly<Record<TodayProvider, string>> = { github: "github.com", azure_devops: "dev.azure.com", microsoft_teams: "teams.microsoft.com" };
export function outside(i: TodayItemView): string | null {
  if (i.origin === "orbit" || i.url === null || !URL.canParse(i.url)) return null;
  const { protocol, host } = new URL(i.url);
  return protocol === "https:" && host === HOST[i.origin] ? i.url : null;
}

export const kindName = (kind: TodayItemView["kind"], t: T): string => t(`today.kind.${kind}`);

// What waits in a conversation, in a few words.
export function talkText(talk: TodayTalk, now: string, t: T): string {
  if (talk.lastAt === null) return t("today.talk.none");
  const last = ago(talk.lastAt, now, t);
  if (talk.messages === 1) return t("today.talk.one", { ago: last });
  return t(talk.messages < TODAY_TALK_LIMITS.counted ? "today.talk.many" : "today.talk.most", { n: talk.messages, ago: last });
}

// What it is, in the word of whoever keeps it.
export function whatItIs(i: TodayItemView, t: T): string {
  if (i.talk !== null) return t(`today.talk.type.${i.talk.type}`);
  if (i.kind === "pull_request") return t(i.draft ? "today.kind.draft" : "today.kind.pull_request");
  if (i.type === null) return kindName(i.kind, t);
  if (i.kind === "decision") return INBOX_KIND_TEXT[i.type as InboxKind] ?? kindName(i.kind, t);
  if (i.kind === "review") return i.type in REVIEW_STATUS_KEYS ? t(REVIEW_STATUS_KEYS[i.type as ReviewStatusCode]) : kindName(i.kind, t);
  return i.kind === "email" || i.kind === "message" || i.kind === "approval" ? kindName(i.kind, t) : i.type;
}

// What an approval is asked for.
export const approvalFor = (i: TodayItemView): string | null => (i.kind === "approval" && i.type !== null ? humanActionLabel(i.type) : null);

export const GROUP: Readonly<Record<TodayGroup, { title: MessageKey; about: MessageKey }>> = {
  decide: { title: "today.group.decide", about: "today.group.decideAbout" },
  today: { title: "today.group.today", about: "today.group.todayAbout" },
  waiting: { title: "today.group.waiting", about: "today.group.waitingAbout" },
  delegated: { title: "today.group.delegated", about: "today.group.delegatedAbout" },
  done: { title: "today.group.done", about: "today.group.doneAbout" },
};

// Why it stands where it does; what is only followed up needs no word.
export const TIER: Readonly<Partial<Record<TodayTier, StateWord>>> = {
  blocking: { key: "today.tier.blocking", color: "danger" },
  overdue: { key: "today.tier.overdue", color: "danger" },
  due_today: { key: "today.tier.due_today", color: "warning" },
  review: { key: "today.tier.review", color: "brand" },
  message: { key: "today.tier.message", color: "brand" },
  new: { key: "today.tier.new", color: "informative" },
};
// Of a conversation in which the person is named: more than that somebody wrote.
export const MENTION: StateWord = { key: "today.tier.mention", color: "brand" };

export const MISSION_STATE: Readonly<Record<MissionState, MessageKey>> = {
  open: "today.missionState.open",
  completed: "today.missionState.completed",
  cancelled: "today.missionState.cancelled",
  failed: "today.missionState.failed",
};

// How it ended.
export const endedText = (how: TodayRoundEnding | "settled", said: string | null, t: T): string => (how === "settled" && said !== null ? t("today.ended.settledAs", { said }) : t(`today.ended.${how}`));

// ---- what happened to it --------------------------------------------------------------------------------------------------

const word = (v: unknown, none: string): string => (typeof v === "string" && v !== "" ? v : none);

function dueEvent(from: unknown, to: unknown, t: T): string {
  if (typeof to !== "string") return t("today.event.dueUnset", { from: typeof from === "string" ? calendarDay(from) : "—" });
  return typeof from === "string" ? t("today.event.due", { from: calendarDay(from), to: calendarDay(to) }) : t("today.event.dueSet", { to: calendarDay(to) });
}

const isReason = (v: unknown): v is TodayReason => typeof v === "string" && Object.hasOwn(REASON, v);
const reasonText = (v: unknown, t: T): string => (isReason(v) ? t(REASON[v]) : "");
const SHA = 12;

// Who wrote to the person, and whether they named them.
const wroteText = ({ by, mention }: TodayChange["detail"], t: T): string => t(mention === true ? "today.event.mentioned" : "today.event.wrote", { by: word(by, t("today.talk.somebody")) });
// Why it became theirs: a conversation, by who wrote.
const whyText = (detail: TodayChange["detail"], t: T): string => (typeof detail.wroteAt === "string" ? wroteText(detail, t) : reasonText(detail.reason, t));

export function eventText(e: TodayChange, t: T): string {
  const { from, to } = e.detail;
  const nobody = t("today.one.nobody");
  switch (e.type) {
    case "found":
      return t("today.event.found", { why: whyText(e.detail, t) });
    case "round_started":
      return t("today.event.roundStarted", { why: whyText(e.detail, t) });
    case "round_ended":
      return t("today.event.roundEnded", { how: endedText(e.detail.reason as TodayRoundEnding, null, t) });
    case "state":
      return t("today.event.state", { from: word(from, "—"), to: word(to, "—") });
    case "assignee":
      return t("today.event.assignee", { from: word(from, nobody), to: word(to, nobody) });
    case "due":
      return dueEvent(from, to, t);
    case "title":
      return t("today.event.title", { from: word(from, "—") });
    case "head":
      return t("today.event.head", { to: word(to, "—").slice(0, SHA) });
    case "base":
      return t("today.event.base", { from: word(from, "—"), to: word(to, "—") });
    case "draft":
      return t(to === true ? "today.event.draftOn" : "today.event.draftOff");
    case "message":
      return wroteText(e.detail, t);
    case "access_lost":
      return t("today.event.accessLost");
    case "access_back":
      return t("today.event.accessBack");
  }
}

// What speaks for giving a thing to a department, each a fact of its own: whether it may read where the thing is (`place`,
// null: it is in no place of the company's), the words both speak of, and what its people have in hand -- naming nothing
// there is none of.
export function fitTexts({ reads, words, open, executing, waiting, reviews }: TodayFit, place: string | null, t: T): string[] {
  const inHand = [
    [open, "today.give.inHand.open"],
    [executing, "today.give.inHand.executing"],
    [waiting, "today.give.inHand.waiting"],
    [reviews, "today.give.inHand.reviews"],
  ] as const;
  const some = inHand.filter(([n]) => n > 0).map(([n, key]) => t(key, { n }));
  return [
    reads === null || place === null ? null : t(reads ? "today.give.reads" : "today.give.readsNot", { place }),
    words.length === 0 ? null : t("today.give.answersFor", { words: words.join(", ") }),
    some.length === 0 ? t("today.give.free") : t("today.give.inHand", { what: some.join(", ") }),
  ].filter((x) => x !== null);
}

// Whom a mission waits for, where its state alone does not say it: by the word Work keeps for it.
const WAITS: Readonly<Record<string, MessageKey>> = {
  owner_review: "today.work.waits.acceptance",
  information: "today.work.waits.answer",
  owner: "today.work.waits.decision",
  team: "today.work.waits.team",
  security_review: "today.work.waits.security",
};
export const waitsText = (waitingOn: string | null, t: T): string | null => {
  const key = waitingOn === null ? undefined : WAITS[waitingOn];
  return key === undefined ? null : t(key);
};

// What of a source is the person's work.
export const SOURCE_KIND: Readonly<Record<TodaySourceKind, MessageKey>> = {
  github_repository: "today.sources.kind.githubRepository",
  azure_project: "today.sources.kind.azureProject",
  azure_repository: "today.sources.kind.azureRepository",
  teams_chats: "today.sources.kind.teamsChats",
  teams_channel: "today.sources.kind.teamsChannel",
};
