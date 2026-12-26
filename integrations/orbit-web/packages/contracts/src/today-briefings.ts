// THE BRIEFING OF A WORKING DAY (Orbit Web 0.9.0, ADR 0067, F4): made once for each, by the server, at the hour the person
// chose, and without a model: what needs them and what comes first, what happened since the one before, and what could not
// be read.
//
// It keeps REFERENCES: which things it speaks of, why they stood where they did, and which of their events it counts. What
// they are called is read when it is opened, with the person's right to see them as it is then: a briefing of last month
// shows nothing they may not see today. What was Orbit's own then keeps its title.
import type { TodayProvider, TodayRoundEnding } from "./today.js";
import type { TodayChange, TodayDue, TodayItemView, TodaySourceStanding, TodayTier } from "./today-items.js";
import type { TodayTrouble } from "./today-sources.js";

// Where things stood, each in one of the first five; and what happened since the briefing before, each in one of the next
// three.
//   decide     decisions inside Orbit that wait for the person
//   overdue, due_today, review, messages   theirs to do, by why it presses
//   new        became theirs
//   changed    was theirs already, and is something else now
//   done       ended
//   stale      nothing happened to it for as many days as the person chose
export const TODAY_BRIEFING_SECTIONS = ["decide", "overdue", "due_today", "review", "messages", "new", "changed", "done", "stale"] as const;
export type TodayBriefingSection = (typeof TODAY_BRIEFING_SECTIONS)[number];

export const TODAY_BRIEFING_LIMITS = {
  // What comes first.
  top: 3,
  // Of each section, how many are named (all are counted); of one thing, how many of its changes; how many sources that
  // were behind.
  lines: 10,
  changes: 5,
  behind: 10,
  page: 20,
} as const;

export interface TodayBriefingSummary {
  id: string;
  // The local day it is for, and the time zone it was made in.
  period: string;
  timezone: string;
  dueAt: string;
  madeAt: string;
  readAt: string | null;
  // There was none before it: it says how things stand, and not what happened.
  first: boolean;
  // When the one before was made: what `news` counts from.
  since: string | null;
  needsYou: number;
  pressing: Record<TodayTier, number>;
  news: { new: number; changed: number; done: number };
  // Whether everything watched had been read.
  complete: boolean;
}

export interface TodayBriefingLine {
  key: string;
  // Why it stood where it did then.
  tier: TodayTier;
  pinned: boolean;
  due: TodayDue | null;
  // The thing as it is now. Null: it is not to be shown any more -- nothing proves now that the person may see it, or it is
  // long over.
  item: TodayItemView | null;
  // What it was called then, when it was Orbit's own.
  title: string | null;
  // What had happened to it since the briefing before, the last first.
  changes: TodayChange[];
  // How it had ended; since when nothing had happened to it.
  ended: { at: string; how: TodayRoundEnding | "settled"; said: string | null } | null;
  stillSince: string | null;
}

export interface TodayBriefingPart {
  section: TodayBriefingSection;
  total: number;
  lines: TodayBriefingLine[];
}

// A source that was behind then. What it is called is read now (null: it is not watched any more).
export interface TodayBriefingBehind {
  sourceId: string;
  provider: TodayProvider | null;
  title: string | null;
  standing: TodaySourceStanding;
  trouble: TodayTrouble | null;
  lastSuccessAt: string | null;
}

export interface TodayBriefingView extends TodayBriefingSummary {
  // The day it is for the person as they read it.
  day: string;
  // What came first, and why.
  top: TodayBriefingLine[];
  parts: TodayBriefingPart[];
  sources: { watched: number; updated: number; paused: number; hidden: number; behind: TodayBriefingBehind[] };
  asOf: string;
}

export interface TodayBriefingPage {
  briefings: TodayBriefingSummary[];
  nextCursor: string | null;
  asOf: string;
}
