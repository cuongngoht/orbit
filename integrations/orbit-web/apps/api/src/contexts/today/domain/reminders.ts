// WHAT A PERSON IS TO BE REMINDED OF, AND WHEN (pure). It is worked out anew from the list each time, never added to: a
// reminder whose reason is gone is not among what is wanted, and is taken back by whoever keeps them. One is the same for
// as long as it marks the same thing -- the time a person chose, the due date it is about, the round that waits, the event
// that mattered -- so it is told once, however often it is worked out.
//
//   chosen by the person   the time something is put off until, and the start of a time set aside for it. Told then,
//                          whatever the hour, whatever became of the rest of the plan, and with reminders turned off:
//                          choosing a time is asking to be told of it.
//   by Orbit itself        a due date that is near or past, a review that has waited as long as the person said, and
//                          something that changed and matters: a due date given or moved, a thing that is theirs again, a
//                          move of what they wait for, what a mission they gave it to is about. Only what comes about
//                          after Orbit first saw the thing, and since reminders are on: what was so before is on the list,
//                          and is no news. It waits for a moment of the person's that is not quiet.
//   somebody wrote         once for a conversation each time they had caught up with it, however many messages follow; and
//                          for each message that names them. It is told as it comes -- but a word in the middle of a talk
//                          the person was in a moment ago is let wait a little: mostly they see it there themselves.
import type { TodayChange, TodayEventType, TodayPreferences, TodayReminderKind } from "@orbit-web/contracts";
import { addDays, instantAt } from "./day.js";
import { isGivenAway } from "./entry.js";
import { isAbout } from "./links.js";
import { speaksFrom } from "./quiet.js";
import type { Placed } from "./ranking.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// Somebody who read or wrote in a conversation this lately is taken to be there still.
export const THERE_MS = 10 * MINUTE;
const iso = (at: number): string => new Date(at).toISOString();

// How long after its time a reminder is still told (the server was away, or its source): one the person chose longer than
// one of Orbit's own. Both far shorter than a settled one is kept, so none is ever told again for having been forgotten.
export const STILL_TOLD = { chosen: 30 * DAY, own: 7 * DAY } as const;

export interface WantedReminder {
  subject: string;
  itemId: string | null;
  round: number;
  kind: TodayReminderKind;
  mark: string;
  dueAt: string;
}

export interface ReminderRules {
  preferences: TodayPreferences;
  // Since when Orbit reminds of something by itself (null: it does not).
  ownSince: string | null;
  // Whether the person said how their day runs. Until they did, only what is written to them is told, whatever the hour:
  // that is what they added the account for, and there are no quiet hours of theirs yet.
  chosen: boolean;
}

interface Mark {
  kind: TodayReminderKind;
  mark: string;
  at: number;
}

const wanted = (e: Placed, m: Mark, at: number): WantedReminder => ({ subject: e.view.key, itemId: e.itemId, round: e.round, kind: m.kind, mark: m.mark, dueAt: iso(at) });

// `happened`: by the items' ids, what the person has not seen of the last weeks, the first first.
export function wantedReminders(entries: readonly Placed[], happened: ReadonlyMap<string, readonly TodayChange[]>, rules: ReminderRules, now: number): WantedReminder[] {
  return entries
    .filter((e) => e.view.done === null)
    .flatMap((e) => {
      const lately = happened.get(e.itemId ?? "") ?? [];
      return [...chosen(e, now), ...ofItself(e, lately, rules, now), ...written(e, lately, rules, now)];
    });
}

function chosen(e: Placed, now: number): WantedReminder[] {
  const marks: Mark[] = [];
  const { snoozedUntil, slot } = e.planned ?? { snoozedUntil: null, slot: null };
  if (snoozedUntil !== null) marks.push({ kind: "snooze", mark: snoozedUntil, at: Date.parse(snoozedUntil) });
  // A time set aside is worth telling of while it lasts.
  if (slot !== null && now < Date.parse(slot.end)) marks.push({ kind: "slot", mark: slot.start, at: Date.parse(slot.start) });
  return marks.filter((m) => now - m.at <= STILL_TOLD.chosen).map((m) => wanted(e, m, m.at));
}

function ofItself(e: Placed, happened: readonly TodayChange[], { preferences: p, ownSince }: ReminderRules, now: number): WantedReminder[] {
  // Somebody else's move is theirs to be reminded of; what is only to be read presses nobody; a conversation has its own.
  if (ownSince === null || e.view.turn !== null || e.view.notice || e.view.talk !== null) return [];
  const from = Math.max(Date.parse(ownSince), Date.parse(e.firstSeenAt));
  return [...ofItsDue(e, p, now), ...ofItsWait(e, p), ...ofItsChanges(e, happened)]
    .filter((m) => m.at >= from)
    .flatMap((m) => {
      const at = speaksFrom(p, m.at);
      return at === null || now - at > STILL_TOLD.own ? [] : [wanted(e, m, at)];
    });
}

// ---- what somebody wrote -------------------------------------------------------------------------------------------------------

const BEGINNINGS: readonly TodayEventType[] = ["found", "round_started", "message"];

function written(e: Placed, happened: readonly TodayChange[], { preferences: p, ownSince, chosen: said }: ReminderRules, now: number): WantedReminder[] {
  if (e.view.talk === null || e.watchedSince === null || (said && ownSince === null)) return [];
  const from = Math.max(Date.parse(e.watchedSince), ownSince === null ? 0 : Date.parse(ownSince));
  return happened
    .filter((h) => h.round === e.round && BEGINNINGS.includes(h.type) && typeof h.detail.wroteAt === "string" && Date.parse(h.detail.wroteAt) >= from)
    .flatMap((h) => {
      const due = toldOf(h);
      const at = said ? speaksFrom(p, due) : due;
      return at === null || now - at > STILL_TOLD.own ? [] : [wanted(e, { kind: "message", mark: String(h.seq), at: due }, at)];
    });
}

// When one is told: as it was written; unless the person had just been there, and it does not name them.
function toldOf({ detail }: TodayChange): number {
  const wrote = Date.parse(String(detail.wroteAt));
  const there = typeof detail.thereAt === "string" ? Date.parse(detail.thereAt) : Number.NEGATIVE_INFINITY;
  return detail.mention !== true && wrote - there < THERE_MS ? there + THERE_MS : wrote;
}

// ---- what comes about at a provider ----------------------------------------------------------------------------------------------

// A day without a time is reached when it begins, and over when it ends.
function ofItsDue({ view: { due } }: Placed, p: TodayPreferences, now: number): Mark[] {
  if (due === null) return [];
  const reached = due.at === null ? instantAt(p.timezone, due.day, "00:00") : Date.parse(due.at);
  const over = due.at === null ? instantAt(p.timezone, addDays(due.day, 1), "00:00") : reached;
  const mark = due.at ?? due.day;
  const past: Mark = { kind: "overdue", mark, at: over };
  return over <= now ? [past] : [{ kind: "due_soon", mark, at: reached - p.dueSoonHours * HOUR }, past];
}

// Nobody knows how long one waits that was there at the first reading. One the person planned something with, or gave to
// a team, is not forgotten.
function ofItsWait(e: Placed, p: TodayPreferences): Mark[] {
  const { since } = e.view;
  const k = e.planned;
  const cared = isGivenAway(e) || (k !== null && (k.slot !== null || k.snoozedUntil !== null || k.waitingOn !== null));
  return !e.reviews || since.basis === "found" || cared ? [] : [{ kind: "review_wait", mark: iso(Date.parse(since.at)), at: Date.parse(since.at) + p.reviewWaitHours * HOUR }];
}

// What moves when somebody works on a thing.
const MOVES: readonly TodayEventType[] = ["state", "assignee", "head", "base", "draft"];

// `asks`: a mission is at work on it, and what it is about changed since it was given.
function matters(h: TodayChange, waitsSince: string | null, asks: boolean): boolean {
  if (h.type === "due") return h.detail.to !== null || asks;
  if (h.type === "round_started") return h.round > 1;
  return (asks && isAbout(h)) || (waitsSince !== null && MOVES.includes(h.type) && Date.parse(h.at) > Date.parse(waitsSince));
}

// What one reading saw is told once, by the first of it that matters.
function ofItsChanges(e: Placed, happened: readonly TodayChange[]): Mark[] {
  const waitsSince = e.planned?.waitingOn?.since ?? null;
  const asks = e.view.mission?.asks === true;
  const first = new Map<string, TodayChange>();
  for (const h of happened) if (h.round === e.round && matters(h, waitsSince, asks) && !first.has(h.at)) first.set(h.at, h);
  return [...first.values()].map((h) => ({ kind: "changed", mark: String(h.seq), at: Date.parse(h.at) }));
}
