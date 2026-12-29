// THE WORDS OF SETTINGS › ACTIVITY (0.9.0): what each thing Orbit does by itself is called, where it is dealt with, what puts a
// trouble right, and what one line of the log is about. The server says which thing, which place and which remedy; what they
// are called is said here and nowhere else.
import type { BadgeProps } from "@fluentui/react-components";
import type { ActivityAllowance, ActivityEntryView, ActivityFeature, ActivityFeatureState, ActivityPage, ActivityPlace, ActivityResult, ActivityTroubleView, ActivityWork, TodayReminderKind, TodaySyncReason } from "@orbit-web/contracts";
import { hrefOf, officeHref, settingsHref, type AutomationPage } from "../../hooks/useHashRoute";
import type { I18nContextValue, MessageKey } from "../../i18n";
import { calendarDay, PROVIDER_NAME, REMINDER } from "../today/words";
import { OPERATION_NAME } from "../office/FactoryEffects";

type T = I18nContextValue["t"];

export interface Word {
  key: MessageKey;
  color: BadgeProps["color"];
}

export const FEATURE: Readonly<Record<ActivityFeature, { name: MessageKey; about: MessageKey; watched: MessageKey | null }>> = {
  reading: { name: "activity.feature.reading.name", about: "activity.feature.reading.about", watched: "activity.watched.places" },
  teams: { name: "activity.feature.teams.name", about: "activity.feature.teams.about", watched: "activity.watched.places" },
  briefings: { name: "activity.feature.briefings.name", about: "activity.feature.briefings.about", watched: null },
  reminders: { name: "activity.feature.reminders.name", about: "activity.feature.reminders.about", watched: "activity.watched.set" },
  ceo: { name: "activity.feature.ceo.name", about: "activity.feature.ceo.about", watched: null },
  rules: { name: "activity.feature.rules.name", about: "activity.feature.rules.about", watched: "activity.watched.on" },
  reviews: { name: "activity.feature.reviews.name", about: "activity.feature.reviews.about", watched: "activity.watched.on" },
  deliveries: { name: "activity.feature.deliveries.name", about: "activity.feature.deliveries.about", watched: "activity.watched.followed" },
  sending: { name: "activity.feature.sending.name", about: "activity.feature.sending.about", watched: "activity.watched.leaving" },
};

export const FEATURE_STATE: Readonly<Record<ActivityFeatureState, Word>> = {
  on: { key: "activity.state.on", color: "success" },
  off: { key: "activity.state.off", color: "subtle" },
  unset: { key: "activity.state.unset", color: "subtle" },
};

export const RESULT: Readonly<Record<ActivityResult, Word>> = {
  waiting: { key: "activity.result.waiting", color: "informative" },
  running: { key: "activity.result.running", color: "brand" },
  done: { key: "activity.result.done", color: "success" },
  partly: { key: "activity.result.partly", color: "warning" },
  skipped: { key: "activity.result.skipped", color: "subtle" },
  unknown: { key: "activity.result.unknown", color: "warning" },
  failed: { key: "activity.result.failed", color: "danger" },
};

export const ALLOWANCE: Readonly<Record<ActivityAllowance, MessageKey>> = {
  ceo_day: "activity.allow.of.ceo_day",
  per_hour: "activity.allow.of.per_hour",
  per_day: "activity.allow.of.per_day",
  open: "activity.allow.of.open",
};

// ---- where a thing is dealt with ----------------------------------------------------------------------------------------------

const automation = (page: AutomationPage) => (id: string | null) => officeHref("automation", page, id);
const inToday = (kind: "" | "briefing:" | "plan:") => (id: string | null) => officeHref("today", id === null ? null : `${kind}${id}`);

// Its page, what one of them is called, and what the page of all of them is, where that is another.
const PLACE: Readonly<Record<ActivityPage, { href: (id: string | null) => string; one: MessageKey; all?: MessageKey }>> = {
  connections: { href: () => settingsHref("connections"), one: "activity.place.connections" },
  connectors: { href: () => settingsHref("connectors"), one: "activity.place.connectors" },
  today_settings: { href: () => settingsHref("today"), one: "activity.place.today_settings" },
  ceo_settings: { href: () => settingsHref("ceo"), one: "activity.place.ceo_settings" },
  today: { href: inToday(""), one: "activity.place.today" },
  today_item: { href: inToday(""), one: "activity.place.today_item", all: "activity.place.today" },
  briefing: { href: inToday("briefing:"), one: "activity.place.briefing", all: "activity.place.today" },
  plan: { href: inToday("plan:"), one: "activity.place.plan", all: "activity.place.today" },
  needs_me: { href: () => officeHref("inbox"), one: "activity.place.needs_me" },
  policy: { href: () => hrefOf({ view: { view: "governance", page: "policy", item: null }, settings: null }), one: "activity.place.policy" },
  source: { href: automation("sources"), one: "activity.place.source", all: "activity.places.source" },
  rule: { href: automation("rules"), one: "activity.place.rule", all: "activity.places.rule" },
  template: { href: automation("templates"), one: "activity.place.template", all: "activity.places.template" },
  grant: { href: automation("grants"), one: "activity.place.grant", all: "activity.places.grant" },
  execution: { href: automation("history"), one: "activity.place.execution", all: "activity.places.execution" },
  mission: { href: (id) => officeHref("mission", id), one: "activity.place.mission" },
  factory: { href: () => officeHref("company", "integrations"), one: "activity.place.factory" },
};

export const placeHref = ({ page, id }: ActivityPlace): string => PLACE[page].href(id);
export function placeName({ page, id }: ActivityPlace, t: T): string {
  const { one, all } = PLACE[page];
  return t(id === null ? (all ?? one) : one);
}
export const openText = (p: ActivityPlace, t: T): string => t("activity.place.open", { place: placeName(p, t) });

// ---- what stands in the way -----------------------------------------------------------------------------------------------------

// `called`: what it goes by where it names nothing; most are of something that goes on by itself, and go by that (null).
export const WORK: Readonly<Record<ActivityWork, { gaveUp: MessageKey; does: MessageKey; goesOut: boolean; called: MessageKey | null }>> = {
  judge_event: { gaveUp: "activity.work.judgeEvent", does: "activity.work.does.judgeEvent", goesOut: false, called: null },
  start_rule: { gaveUp: "activity.work.startRule", does: "activity.work.does.startRule", goesOut: false, called: null },
  withdraw_approval: { gaveUp: "activity.work.withdrawApproval", does: "activity.work.does.withdrawApproval", goesOut: false, called: null },
  // What leaves Orbit is asked for once more before it does.
  send_mail: { gaveUp: "activity.work.sendMail", does: "activity.work.does.send", goesOut: true, called: null },
  send_message: { gaveUp: "activity.work.sendMessage", does: "activity.work.does.send", goesOut: true, called: null },
  withdraw_experience: { gaveUp: "activity.work.withdrawExperience", does: "activity.work.does.withdrawExperience", goesOut: false, called: "activity.work.called.withdrawExperience" },
  judge_objective: { gaveUp: "activity.work.judgeObjective", does: "activity.work.does.judgeObjective", goesOut: false, called: "activity.work.called.judgeObjective" },
  follow_up: { gaveUp: "activity.work.followUp", does: "activity.work.does.followUp", goesOut: false, called: "activity.work.called.followUp" },
};

export const featureNames = (features: readonly ActivityFeature[], t: T): string => features.map((f) => t(FEATURE[f].name)).join(", ");

// What it is about: the things it names; where it names none, what it stands in the way of, or what kind of work it was.
export function troubleName(x: ActivityTroubleView, t: T): string {
  if (x.names.length === 0) return x.features.length > 0 ? featureNames(x.features, t) : t((x.work === null ? null : WORK[x.work].called) ?? "activity.place.today");
  const names = x.names.join(", ");
  return x.more === 0 ? names : t("activity.trouble.more", { names, n: x.more });
}

// What its person does about it (null: nothing, or it is done right there).
export function remedyText({ remedy, place, again }: ActivityTroubleView, t: T): string | null {
  if (remedy === "wait" || again !== null) return null;
  if (remedy === "access") return t(place?.page === "connectors" ? "activity.remedy.accessCompany" : "activity.remedy.accessMine");
  return t(REMEDY[remedy]);
}
const REMEDY: Readonly<Record<"sign_in" | "confirm" | "change" | "settle" | "again", MessageKey>> = {
  sign_in: "activity.remedy.signIn",
  confirm: "activity.remedy.confirm",
  change: "activity.remedy.change",
  settle: "activity.remedy.settle",
  again: "activity.remedy.askAgain",
};

// ---- what one line of the log is about --------------------------------------------------------------------------------------------

const READ_BECAUSE: Readonly<Record<TodaySyncReason, MessageKey>> = {
  schedule: "activity.entry.reading.schedule",
  manual: "activity.entry.reading.manual",
  webhook: "activity.entry.reading.webhook",
  retry: "activity.entry.reading.retry",
  resume: "activity.entry.reading.resume",
  reminder: "activity.entry.reading.reminder",
  visit: "activity.entry.reading.visit",
  review: "activity.entry.reading.review",
};
const PLAN_ASKED_BY: Readonly<Record<string, MessageKey>> = { briefing: "activity.entry.plan.briefing", person: "activity.entry.plan.person", again: "activity.entry.plan.again" };

const among = <V>(table: Readonly<Record<string, V>>, word: string | null): V | null => (word !== null && Object.hasOwn(table, word) ? (table[word] as V) : null);

function stepText({ detail, name }: ActivityEntryView, t: T): string {
  const said = { name: name ?? "—" };
  if (detail === "branch") return t("activity.entry.step.branch", said);
  if (detail === "pull_request") return t("activity.entry.step.pull_request", said);
  const operation = among(OPERATION_NAME, detail);
  return t("activity.entry.step.other", { ...said, what: operation === null ? (detail ?? "—") : t(operation) });
}

export function entryName(e: ActivityEntryView, t: T): string {
  const name = e.name ?? "—";
  if (e.kind === "reading") return t("activity.entry.reading", { provider: e.provider === null ? "—" : t(PROVIDER_NAME[e.provider]), name });
  if (e.kind === "briefing") return t("activity.entry.briefing", { day: calendarDay(name) });
  if (e.kind === "plan") return t("activity.entry.plan", { day: calendarDay(name) });
  if (e.kind === "step") return stepText(e, t);
  if (e.kind === "result") return e.name === null ? t("activity.entry.result.nowhere") : t("activity.entry.result", { name });
  if (e.kind !== "reminder") return t(ENTRY[e.kind], { name });
  const what = among<{ key: MessageKey }>(REMINDER as Record<TodayReminderKind, { key: MessageKey }>, e.detail);
  return what === null ? t("activity.entry.reminder") : t("activity.entry.reminder.what", { what: t(what.key) });
}
const ENTRY: Readonly<Record<"event" | "review" | "mail" | "message", MessageKey>> = { event: "activity.entry.event", review: "activity.entry.review", mail: "activity.entry.mail", message: "activity.entry.message" };

// Why it was done at all, of the kinds that say so.
export function askedText({ kind, detail }: ActivityEntryView, t: T): string | null {
  const key = kind === "reading" ? among(READ_BECAUSE, detail) : kind === "plan" ? among(PLAN_ASKED_BY, detail) : null;
  return key === null ? null : t(key);
}

// ---- how long something took ---------------------------------------------------------------------------------------------------------

const SECOND = 1000;
const SPANS: readonly { ms: number; one: MessageKey; many: MessageKey }[] = [
  { ms: 86_400_000, one: "activity.span.day", many: "activity.span.days" },
  { ms: 3_600_000, one: "activity.span.hour", many: "activity.span.hours" },
  { ms: 60_000, one: "activity.span.minute", many: "activity.span.minutes" },
  { ms: SECOND, one: "activity.span.second", many: "activity.span.seconds" },
];

// In the largest measure there are two of, so that little of it is lost: 90 minutes are 90 minutes, and 3 days are 3 days.
export function spanText(ms: number, t: T): string {
  const span = SPANS.find((x) => ms >= 2 * x.ms) ?? SPANS.at(-1);
  const n = span === undefined ? 0 : Math.floor(ms / span.ms);
  if (span === undefined || n < 1) return t("activity.span.less");
  return n === 1 ? t(span.one) : t(span.many, { n });
}

const between = (from: string | null, until: string | null): number => (from === null || until === null ? 0 : Math.max(0, Date.parse(until) - Date.parse(from)));

// How it went: how much of it was read, how long it waited and took, how often it was tried, and what it asked for.
export function howText(e: ActivityEntryView, t: T): string[] {
  const [waited, took] = [between(e.askedAt, e.beganAt), between(e.beganAt, e.endedAt)];
  const r = e.requests;
  return [
    ...(e.parts === null ? [] : [t("activity.log.parts", { ...e.parts })]),
    ...(waited >= SECOND ? [t("activity.log.waited", { span: spanText(waited, t) })] : []),
    ...(took > 0 ? [t("activity.log.took", { span: spanText(took, t) })] : []),
    ...(e.tries !== null && e.tries > 1 ? [t("activity.log.tried", { n: e.tries })] : []),
    ...(r === null || r.made === 0 ? [] : [r.again > 0 ? t("activity.log.requestsAgain", { n: r.made, again: r.again }) : r.made === 1 ? t("activity.log.requestsOne") : t("activity.log.requests", { n: r.made })]),
  ];
}
