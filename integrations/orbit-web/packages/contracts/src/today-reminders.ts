// WHAT ORBIT REMINDS A PERSON OF (Orbit Web 0.9.0, ADR 0067, F4 and F9). A reminder says that something needs them NOW: a
// time they chose has come, a due date is near or past, a review has waited long, something that matters changed, somebody
// wrote to them. So it is told only once it is known to hold still: what it is about is asked for again first, and one that
// is over is never told.
//
// It is told in Orbit Web alone, whether a page is open or not, and each only once. Nothing is mailed, posted or written.
import type { TodayReminderKind } from "./today.js";
import type { TodayChange, TodayClock, TodayDue, TodayOrigin, TodaySourceBehind } from "./today-items.js";
import type { Checked } from "./validate.js";
import { isWorkforceId } from "./workforce.js";

// How many one look brings.
export const TODAY_NOTICES_SHOWN = 20;

export interface TodayReminderView {
  id: string;
  kind: TodayReminderKind;
  // What it is about: its key on the list, and which one it is. No title: nothing proves now that the person may still see
  // it -- only where it is from is said.
  key: string;
  origin: TodayOrigin;
  label: string | null;
  title: string | null;
  // The repository or the project it was found in (null: it is Orbit's own).
  place: string | null;
  // What it says of it: the time a person chose, or since when a review waits (at); the due date (due); what changed, or who
  // wrote (change).
  at: string | null;
  due: TodayDue | null;
  change: TodayChange | null;
  dueAt: string;
  // When it was told. Null: its time has come, and nothing says yet that it still holds.
  toldAt: string | null;
  // Of one not told: the source that could not be read since, and why (null: it is being asked).
  behind: TodaySourceBehind | null;
}

export interface TodayNotices extends TodayClock {
  // Told and not read, the last first; and of how many things something is, in all: two reminders of one thing are one to
  // look at.
  reminders: TodayReminderView[];
  unread: number;
  // Their time has come and their source could not be read since: whether they still hold is not known, and that is said
  // instead of them.
  unchecked: TodayReminderView[];
  // The newest briefing, until it is read.
  briefing: { id: string; period: string } | null;
  asOf: string;
}

// The person has read these.
export function checkReadTodayReminders(body: unknown): Checked<{ ids: string[] }> {
  const v = typeof body === "object" && body !== null && !Array.isArray(body) && Object.keys(body).length === 1 ? (body as { ids?: unknown }).ids : null;
  if (!Array.isArray(v) || v.length === 0 || v.length > 200 || !v.every(isWorkforceId)) return { ok: false, errors: ["the body must be {ids}: 1-200 ids of reminders"] };
  return { ok: true, value: { ids: v } };
}
