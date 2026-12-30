// WHERE EACH THING STANDS ON A PERSON'S LIST (pure). One function decides it, for the page, its counts, the briefing and
// what the CEO is told, so none of them can say something else than the others.
//
// A thing is in the group of whose move it is, at the first tier of TODAY_TIERS that holds for it. What the person pinned
// comes first, as they ordered it. Within a tier the nearest due date comes first, then what has waited longest, then the
// key -- so two looks at the same facts at the same moment give the same order, and a page that goes on from another
// (`order`) skips nothing and repeats nothing.
import { TODAY_GROUPS, TODAY_TIERS, type TodayFilter, type TodayGroup, type TodayTier } from "@orbit-web/contracts";
import { addDays, instantAt, isWorkDay, localOf, type WorkDays } from "./day.js";
import { isGivenAway, type Entry } from "./entry.js";
import { isPutOff } from "./plan.js";

// The moment a list is made for, in the person's day.
export interface Moment {
  now: number;
  timezone: string;
  day: string;
  // What became theirs from here on is new: their last working day began then.
  newSince: number;
}

export interface Placed extends Entry {
  group: TodayGroup;
  tier: TodayTier;
  // What the list is sorted by, as one text: a page ends at one, and the next begins after it. And the same without its
  // group: which of all that is theirs comes first.
  order: string;
  rank: string;
}

export function momentOf(p: WorkDays, now: number): Moment {
  const { day } = localOf(p.timezone, now);
  let before = addDays(day, -1);
  for (let i = 0; i < 14 && !isWorkDay(p, before); i += 1) before = addDays(before, -1);
  return { now, timezone: p.timezone, day, newSince: instantAt(p.timezone, before, "00:00") };
}

// Work a person gave away goes on, and what it is about changed since -- it may even have ended where it is kept: whether the
// work goes on as it is is theirs to say. (What somebody wrote since in a conversation just waits for them, as ever.)
const isToSettle = ({ view: { mission, talk } }: Entry): boolean => talk === null && mission?.asks === true;

// A decision that cannot be made before another one of the person's: that one is asked of them first.
const comesAfter = (e: Entry): boolean => e.decides && e.view.needs.length > 0;

function groupOf(e: Entry): TodayGroup {
  if (e.view.done !== null && !isToSettle(e)) return "done";
  if (e.view.turn !== null || isPutOff(e) || comesAfter(e)) return "waiting";
  if (e.decides || isToSettle(e)) return "decide";
  return isGivenAway(e) && e.view.mission?.asks === false ? "delegated" : "today";
}

const isOverdue = ({ due }: Entry["view"], m: Moment): boolean => due !== null && (due.at === null ? due.day < m.day : Date.parse(due.at) <= m.now);
// Nobody knows how long ago something began that was there at the first reading: it is not called new.
const isNew = ({ since, notice }: Entry["view"], m: Moment): boolean => !notice && since.basis !== "found" && Date.parse(since.at) >= m.newSince;

function tierOf(e: Entry, needed: boolean, m: Moment): TodayTier {
  if (e.view.done !== null) return "follow_up";
  if (e.blocks || needed) return "blocking";
  if (isOverdue(e.view, m)) return "overdue";
  if (e.view.due?.day === m.day) return "due_today";
  if (e.reviews) return "review";
  if (e.talks) return "message";
  return isNew(e.view, m) ? "new" : "follow_up";
}

// A day without a time ends when it does.
const duePart = ({ due }: Entry["view"], m: Moment): string => (due === null ? "9999-12-31T99" : `${due.day}T${due.at === null ? "24:00" : localOf(m.timezone, Date.parse(due.at)).time}`);
const instant = (at: string): string => new Date(at).toISOString();
// The last that ended comes first: a later moment is a smaller text.
const lastFirst = (at: string): string => String(9_999_999_999_999 - Date.parse(at)).padStart(13, "0");

// What is pinned stands before everything that is not ("p" is a smaller text than "~").
const pinPart = (e: Entry): string => (e.planned === null || e.planned.position === null ? "~" : `p${String(e.planned.position).padStart(10, "0")}`);

function rankOf(e: Entry, tier: TodayTier, m: Moment): string {
  const { done, since, key } = e.view;
  return (done === null || isToSettle(e) ? [pinPart(e), TODAY_TIERS.indexOf(tier), duePart(e.view, m), instant(since.at), key] : [lastFirst(done.at), key]).join("|");
}

const textOrder = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
export const byOrder = (a: Placed, b: Placed): number => textOrder(a.order, b.order);
// What comes first of all of it, whatever group it is in.
export const byRank = (a: Placed, b: Placed): number => textOrder(a.rank, b.rank);

// Every one in its place, in order. A decision that somebody's review needs first holds that review up, whatever it is.
export function placed(entries: readonly Entry[], m: Moment): Placed[] {
  const needed = new Set(entries.flatMap((e) => (e.view.done === null ? e.view.needs.map((n) => n.key) : [])));
  return entries
    .map((e) => {
      const group = groupOf(e);
      const tier = tierOf(e, needed.has(e.view.key), m);
      const rank = rankOf(e, tier, m);
      return { ...e, group, tier, rank, order: `${TODAY_GROUPS.indexOf(group)}|${rank}` };
    })
    .sort(byOrder);
}

// What is the person's own to do: what was only delivered to them to read is not.
export const isTheirs = (p: Placed): boolean => (p.group === "decide" || p.group === "today") && !p.view.notice;

export const passes = (e: Entry, f: TodayFilter): boolean =>
  (f.origin === null || e.view.origin === f.origin) && (f.source === null || e.sources.includes(f.source)) && (f.kind === null || e.view.kind === f.kind) && (f.state === null || e.view.state === f.state);
