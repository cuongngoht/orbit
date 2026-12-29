// WHAT THE BRIEFING OF A DAY SAYS (pure): made from the same list a person sees, by rule and without a model. Where things
// stand, what comes first, and what happened since the briefing before -- as references: which things, why they stood
// there, which of their events. It copies nothing of a provider's.
//
// WHAT HAPPENED IS COUNTED FOR EACH THING FROM THE LAST BRIEFING THAT COULD SHOW IT, never from a time of day. A briefing
// keeps, for each source it could show, how far that source's things had been told of; for one it could not, what the
// briefing before it kept. So a source that failed for three days brings what happened in them the day it is back, once.
// What waits inside Orbit has no events here: what is new and what is settled of it is what the briefing before did not
// have, by key.
import {
  TODAY_BRIEFING_LIMITS,
  TODAY_BRIEFING_SECTIONS,
  TODAY_TIERS,
  type TodayBriefingSection,
  type TodayDue,
  type TodayItemView,
  type TodaySourceStanding,
  type TodayTier,
  type TodayTrouble,
} from "@orbit-web/contracts";
import { byRank, isTheirs, type Placed } from "./ranking.js";

const DAY = 86_400_000;
// What was settled inside Orbit up to this long before a briefing is kept by it, so that the next one knows it told of it
// -- however the clocks of what settled it and of what made the briefing differ.
export const SETTLED_KEPT_MS = DAY;

export interface BriefingLine {
  key: string;
  tier: TodayTier;
  pinned: boolean;
  due: TodayDue | null;
  // Only of what is Orbit's own.
  title: string | null;
  // What had happened to it, by the numbers of its events, the last first.
  events: number[];
  ended: TodayItemView["done"];
  stillSince: string | null;
}

export interface BriefingDocument {
  v: 1;
  since: string | null;
  needsYou: number;
  pressing: Record<TodayTier, number>;
  news: { new: number; changed: number; done: number };
  complete: boolean;
  top: BriefingLine[];
  parts: { section: TodayBriefingSection; total: number; lines: BriefingLine[] }[];
  sources: { watched: number; updated: number; paused: number; hidden: number; behind: { sourceId: string; standing: TodaySourceStanding; trouble: TodayTrouble | null; lastSuccessAt: string | null }[] };
  // For the next one: how far the things of each source had been told of, and which of Orbit's own there were.
  seen: Record<string, number>;
  own: { open: string[]; done: string[] };
}

// What happened to an item since a briefing could last show it.
export interface ItemNews {
  // It became the person's (again) since.
  began: boolean;
  // How many of its events are a change of it, and the last of them.
  changes: number;
  events: number[];
}

export interface BriefingFacts {
  entries: readonly Placed[];
  // Items by their ids: what happened to those an earlier briefing could show, and when anything last did.
  news: ReadonlyMap<string, ItemNews>;
  lastMoved: ReadonlyMap<string, string>;
  before: { madeAt: string; seen: Record<string, number>; own: BriefingDocument["own"] } | null;
  staleDays: number;
  sources: BriefingDocument["sources"];
  complete: boolean;
  // Everything watched, by whether its things can be shown now; and the last event there is.
  watched: readonly { id: string; shown: boolean }[];
  upTo: number;
  now: number;
}

type News = "new" | "changed" | "done";

// How far the things of each source have been told of once this briefing is: one it cannot show stays where it was.
const seenAfter = (f: BriefingFacts): Record<string, number> =>
  Object.fromEntries(f.watched.flatMap(({ id, shown }) => ((upTo) => (upTo === undefined ? [] : [[id, upTo]]))(shown ? f.upTo : f.before?.seen[id])));

function line(e: Placed, more: Partial<Pick<BriefingLine, "events" | "stillSince">> = {}): BriefingLine {
  const { key, plan, due, title, done } = e.view;
  return { key, tier: e.tier, pinned: plan.pinned, due, title: e.itemId === null ? title.slice(0, 500) : null, events: [], ended: done, stillSince: null, ...more };
}

// The person's own move, or their own to have put off: a due date does not wait with it.
const isTheirsToWatch = (e: Placed): boolean => e.view.done === null && e.view.turn === null && !e.view.notice && e.group !== "decide";

function newsOf(e: Placed, f: BriefingFacts): News | null {
  const { before } = f;
  // Who wrote is said in a part of its own, whenever they did.
  if (before === null || (e.talks && e.view.done === null)) return null;
  if (e.itemId === null) return ownNews(e, before.own);
  if (!e.sources.some((s) => s in before.seen)) return firstShown(e, before.madeAt);
  const n = f.news.get(e.itemId);
  if (n === undefined) return null;
  if (e.view.done !== null) return "done";
  return n.began ? "new" : n.changes > 0 ? "changed" : null;
}

// Of a source no briefing has shown yet: what was there when it was first read is no news, what became the person's since
// the last briefing is.
const firstShown = ({ view: { since, done } }: Placed, madeAt: string): News | null => (done === null && since.basis !== "found" && Date.parse(since.at) >= Date.parse(madeAt) ? "new" : null);

function ownNews(e: Placed, before: BriefingDocument["own"]): News | null {
  if (e.view.done !== null) return before.done.includes(e.view.key) ? null : "done";
  return e.view.turn !== null || before.open.includes(e.view.key) ? null : "new";
}

// Nothing happened to it for as long as the person said, up to when it was last read, and nobody put it off until a time.
function isStale(e: Placed, f: BriefingFacts): boolean {
  const moved = e.itemId === null ? undefined : f.lastMoved.get(e.itemId);
  const { checkedAt, unsure, plan } = e.view;
  if (moved === undefined || checkedAt === null || unsure || !isTheirsToWatch(e)) return false;
  const waits = e.group === "today" || (e.group === "waiting" && plan.snoozedUntil === null);
  return waits && Date.parse(checkedAt) - Date.parse(moved) >= f.staleDays * DAY;
}

const lastDoneFirst = (a: Placed, b: Placed): number => Date.parse(b.view.done?.at ?? "") - Date.parse(a.view.done?.at ?? "");

export function briefingOf(f: BriefingFacts): BriefingDocument {
  const open = f.entries.filter((e) => e.view.done === null).sort(byRank);
  const theirs = open.filter(isTheirs);
  const news = new Map(f.entries.flatMap((e) => ((n) => (n === null ? [] : [[e.view.key, n] as const]))(newsOf(e, f))));
  const are = (n: News): Placed[] => (n === "done" ? f.entries.filter((e) => e.view.done !== null).sort(lastDoneFirst) : open).filter((e) => news.get(e.view.key) === n);
  const presses = (t: TodayTier): Placed[] => open.filter((e) => isTheirsToWatch(e) && e.tier === t);
  const said: Record<TodayBriefingSection, BriefingLine[]> = {
    decide: open.filter((e) => e.group === "decide").map((e) => line(e)),
    overdue: presses("overdue").map((e) => line(e)),
    due_today: presses("due_today").map((e) => line(e)),
    review: theirs.filter((e) => e.group === "today" && e.tier === "review").map((e) => line(e)),
    messages: theirs.filter((e) => e.group === "today" && e.tier === "message").map((e) => line(e)),
    new: are("new").map((e) => line(e)),
    changed: are("changed").map((e) => line(e, { events: f.news.get(e.itemId ?? "")?.events ?? [] })),
    done: are("done").map((e) => line(e)),
    stale: open.filter((e) => isStale(e, f)).map((e) => line(e, { stillSince: f.lastMoved.get(e.itemId ?? "") ?? null })),
  };
  return {
    v: 1,
    since: f.before?.madeAt ?? null,
    needsYou: theirs.length,
    pressing: Object.fromEntries(TODAY_TIERS.map((t) => [t, theirs.filter((e) => e.tier === t).length])) as Record<TodayTier, number>,
    news: { new: said.new.length, changed: said.changed.length, done: said.done.length },
    complete: f.complete,
    top: theirs.slice(0, TODAY_BRIEFING_LIMITS.top).map((e) => line(e)),
    parts: TODAY_BRIEFING_SECTIONS.flatMap((section) => (said[section].length === 0 ? [] : [{ section, total: said[section].length, lines: said[section].slice(0, TODAY_BRIEFING_LIMITS.lines) }])),
    sources: f.sources,
    seen: seenAfter(f),
    own: {
      open: f.entries.filter((e) => e.itemId === null && e.view.done === null && e.view.turn === null).map((e) => e.view.key),
      done: f.entries.filter((e) => e.itemId === null && e.view.done !== null && Date.parse(e.view.done.at) >= f.now - SETTLED_KEPT_MS).map((e) => e.view.key),
    },
  };
}
