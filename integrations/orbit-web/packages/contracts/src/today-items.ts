// WHAT WAITS FOR A PERSON TODAY (Orbit Web 0.9.0, ADR 0067, F3): the work Orbit found at their providers and what waits
// for them inside Orbit, in one list -- each thing once, in one of five groups, with why it stands where it does.
//
// Nothing here is a decision or a state of its own. What is at a provider is said as Orbit last saw it, with when; what is
// inside Orbit is read from whoever decides on it as the list is made. And nothing is said that nobody knows: no due date
// that was not given, no waiting time that was not seen.
import {
  TODAY_ITEM_KINDS,
  TODAY_PROVIDERS,
  type TodayEventType,
  type TodayItemKind,
  type TodayLinkPurpose,
  type TodayProvider,
  type TodayReason,
  type TodayRoundBasis,
  type TodayRoundEnding,
} from "./today.js";
import type { TodayBriefingSummary } from "./today-briefings.js";
import type { TodayTalk } from "./today-conversations.js";
import type { TodayLinkView, TodayNamedMission } from "./today-delegation.js";
import { isTodayKey, type TodayAgendaEntry, type TodayPlan } from "./today-plan.js";
import type { TodayTrouble } from "./today-sources.js";
import type { TodayPrepared } from "./pull-reviews.js";
import type { Checked } from "./validate.js";
import { isWorkforceId, type MissionState } from "./workforce.js";

// WHOSE MOVE IT IS.
//   decide     a decision inside Orbit that is the person's; and work they gave away whose item changed since: whether it
//              goes on as it is
//   today      theirs to do: work and reviews at a provider, conversations that wait for them, and what was delivered to
//              them to read
//   waiting    somebody else's move, which they wait for; and what they put off themselves, until its time comes
//   delegated  theirs at the provider, with a mission of Orbit's working on it
//   done       what ended in the last days, and how
export const TODAY_GROUPS = ["decide", "today", "waiting", "delegated", "done"] as const;
export type TodayGroup = (typeof TODAY_GROUPS)[number];

// The two that are the person's own to do.
export const TODAY_NEEDS_YOU: readonly TodayGroup[] = ["decide", "today"];

// WHY SOMETHING STANDS WHERE IT DOES, the most pressing first: nothing goes on until the person decides; it is past its
// day; it is due today; a review waits for them; somebody wrote to them; it became theirs since their last working day
// began; all the rest.
export const TODAY_TIERS = ["blocking", "overdue", "due_today", "review", "message", "new", "follow_up"] as const;
export type TodayTier = (typeof TODAY_TIERS)[number];

// What waits inside Orbit: a decision in Needs me, an approval in Governance, a result its lead reviews, a mail or a Teams
// message nobody knows the fate of.
export const TODAY_ORBIT_KINDS = ["decision", "approval", "review", "email", "message"] as const;
export type TodayOrbitKind = (typeof TODAY_ORBIT_KINDS)[number];

// Where a thing is kept: at a provider, or in Orbit itself.
export type TodayOrigin = TodayProvider | "orbit";
export const TODAY_ORIGINS: readonly TodayOrigin[] = [...TODAY_PROVIDERS, "orbit"];

export const TODAY_ENTRY_KINDS: readonly (TodayItemKind | TodayOrbitKind)[] = [...TODAY_ITEM_KINDS, ...TODAY_ORBIT_KINDS];

// How long what was found is shown without its source having been read again: past that, the right to see it is not proven
// any more. And how long what ended is still listed: a conversation that was read or answered, for a day.
export const TODAY_PROOF_HOURS = 72;
export const TODAY_DONE_DAYS = 7;
export const TODAY_TALK_DONE_HOURS = 24;

// How much of each group one look brings, and at most; how much of an item's history; how many sources that are behind;
// how many things a page asks for by their keys.
export const TODAY_LIST_LIMITS = { first: 20, max: 100, history: 50, behind: 10, named: 30 } as const;

export interface TodayPerson {
  name: string;
  // Of the company's AI employees, which one (null: somebody at the provider, or the provider itself, or Orbit Web).
  employeeId: string | null;
}

export interface TodayDue {
  // The day it is due, in the person's own calendar.
  day: string;
  // The moment, when one was given (null: the provider gave a day).
  at: string | null;
  // What gives it the date: a milestone, a field of its process (null: it is its own).
  from: string | null;
}

export interface TodaySince {
  at: string;
  // Who says so (TODAY_ROUND_BASES); of what is inside Orbit, Orbit's own record: "provider".
  basis: TodayRoundBasis;
}

export interface TodayMission {
  id: string;
  title: string;
  state: MissionState;
  // How it came to a provider's item (null: the mission a decision inside Orbit is about).
  purpose: TodayLinkPurpose | null;
  // It is at work, and what it is about changed since: the person has yet to say that it goes on as it is.
  asks: boolean;
}

// A decision of the person's that comes first, listed by itself.
export interface TodayNeed {
  key: string;
  type: string;
  title: string;
}

export interface TodayItemView {
  // The same for as long as it is the same thing, and its address in the page: item:<id>, or orbit:<kind>:<id>.
  key: string;
  group: TodayGroup;
  tier: TodayTier;
  origin: TodayOrigin;
  kind: TodayItemKind | TodayOrbitKind;
  // Which one of its kind, in the word of whoever keeps it: a Bug, a kind of Needs me, the action an approval is for.
  type: string | null;
  // What the provider calls it (#12, !34).
  label: string | null;
  // Of a conversation: what it is called, or who it is with.
  title: string;
  // The repository, the project or the channel it is in.
  place: string | null;
  // Its page at the provider, built here from the names of its place -- never an address an answer gave.
  url: string | null;
  // The provider's own word for its state; whether it is a draft.
  state: string | null;
  draft: boolean;
  // Why it is the person's; of what is inside Orbit, why it waits, in the words of whoever keeps it.
  reason: TodayReason | null;
  said: string | null;
  author: string | null;
  assignee: string | null;
  // Whose move it is (null: the person's), and who goes on once it is made (null: nobody's by name).
  turn: TodayPerson | null;
  waiting: TodayPerson | null;
  needs: TodayNeed[];
  due: TodayDue | null;
  since: TodaySince;
  // Of a conversation, what waits in it (null: it is none).
  talk: TodayTalk | null;
  // When the provider last said this of it (null: it is Orbit's own, read just now), and whether that was the last time
  // it was asked: one that could not be read since is neither open nor closed for certain.
  checkedAt: string | null;
  unsure: boolean;
  mission: TodayMission | null;
  // Of a review that waits for the person, the draft Orbit's people prepare of it (null: none).
  prepared: TodayPrepared | null;
  // Whether the person has opened it, and what happened to it since (null: Orbit's own, which has no history here).
  look: { seen: boolean; changes: number } | null;
  // Something to read and put away: nothing is decided, and nobody waits.
  notice: boolean;
  // What the person plans with it.
  plan: TodayPlan;
  // How it ended, once it did: at the provider, or settled inside Orbit -- with the word of whoever settled it (accepted,
  // rejected, answered).
  done: { at: string; how: TodayRoundEnding | "settled"; said: string | null } | null;
}

// ---- how much of it there is ------------------------------------------------------------------------------------------

// How a source stands for whoever reads the list. Only `updated` says that what it holds is all listed.
//   updated      read whole, lately
//   reading      not read to its end yet
//   late         read whole, longer ago than it should be
//   failing      its last reading failed
//   access_lost  the provider no longer lets this identity read it
//   unconfirmed  chosen with another identity: it waits for the person's word
//   signed_out   the provider no longer takes the connection's sign-in
//   paused       the person paused it
export const TODAY_SOURCE_STANDINGS = ["updated", "reading", "late", "failing", "access_lost", "unconfirmed", "signed_out", "paused"] as const;
export type TodaySourceStanding = (typeof TODAY_SOURCE_STANDINGS)[number];

export interface TodaySourceBehind {
  sourceId: string;
  connectionId: string;
  provider: TodayProvider;
  title: string;
  standing: TodaySourceStanding;
  trouble: TodayTrouble | null;
  lastSuccessAt: string | null;
}

export interface TodayCoverage {
  // Of what is to be read -- everything watched that the person did not pause -- how many there are, and how many are up
  // to date; the others, each with why (the first of them).
  sources: number;
  updated: number;
  behind: TodaySourceBehind[];
  paused: number;
  // Whether the sources are read on their schedule at all.
  readingOn: boolean;
  // Items Orbit keeps and does not show: nothing proves now that the person may still see them.
  hidden: number;
  // Whether the list is all there is. While it is not, an empty group does not mean that nothing waits.
  complete: boolean;
  // When anything was last read whole (null: never).
  lastReadAt: string | null;
}

export interface TodaySetup {
  // Whether the account has its company: handing work to a team, its reviews and the CEO's plan need one.
  company: boolean;
  // How many identities of theirs the person connected, at whichever provider.
  connections: number;
  // Whether they said how their day runs (TodayPreferences): until then no briefing is made, and Orbit reminds of nothing
  // by itself.
  day: boolean;
  // The certificate everything of Microsoft's here is done with runs out then, or did (within MICROSOFT_LIMITS'
  // certificateWarnDays). Null: it does not, or it is not this account that sees to it.
  certificateRunsOutAt: string | null;
}

// ---- the list -----------------------------------------------------------------------------------------------------------

// The person's own clock as something was read: the day it is for them, and the time zone every time of day is said in --
// whatever zone the browser that shows it is in.
export interface TodayClock {
  day: string;
  timezone: string;
}

export interface TodayFilter {
  origin: TodayOrigin | null;
  // One repository or project, by the id of its source.
  source: string | null;
  kind: TodayItemKind | TodayOrbitKind | null;
  // The provider's own word for a state.
  state: string | null;
}

export const NO_TODAY_FILTER: TodayFilter = { origin: null, source: null, kind: null, state: null };

// What there is to choose from, of everything listed.
export interface TodayFilterChoices {
  origins: TodayOrigin[];
  sources: { id: string; provider: TodayProvider; title: string }[];
  kinds: (TodayItemKind | TodayOrbitKind)[];
  states: string[];
}

export interface TodayPage {
  items: TodayItemView[];
  // How many there are in all, of what was asked for.
  total: number;
  // The next page (null: this is the last). It goes on from the same moment: what was due today is due today there too.
  nextCursor: string | null;
}

export interface TodayItemPage extends TodayPage {
  asOf: string;
}

export interface TodayBoard extends TodayClock {
  groups: Record<TodayGroup, TodayPage>;
  // Of everything, whatever the filter: how many each group holds; how many are the person's to do (what was only
  // delivered to them to read is not one), and why those stand where they do; who waits for them, the one with the most
  // first.
  counts: Record<TodayGroup, number>;
  needsYou: number;
  pressing: Record<TodayTier, number>;
  // Who waits, the one with the most first. Nobody says that people of one name at two places are one person: they are two
  // here, each with where they wait.
  waitingForYou: (TodayPerson & { origin: TodayOrigin; items: number })[];
  // The times set aside that are not over, the next first (at most TODAY_PLAN_LIMITS.agenda).
  agenda: TodayAgendaEntry[];
  // All that is pinned, whatever group it is in, as the person ordered it: what a change of that order names whole.
  pins: string[];
  // The newest briefing (null: none was made).
  briefing: TodayBriefingSummary | null;
  choices: TodayFilterChoices;
  coverage: TodayCoverage;
  setup: TodaySetup;
  asOf: string;
}

// ---- one of them ----------------------------------------------------------------------------------------------------------

export interface TodayRoundView {
  number: number;
  reason: TodayReason;
  since: TodaySince;
  requestedBy: string | null;
  endedAt: string | null;
  ended: TodayRoundEnding | null;
}

// Something that happened to an item.
export interface TodayChange {
  seq: number;
  round: number;
  type: TodayEventType;
  // What changed, by the names of today.item_events (a date it is due, as the day it is).
  detail: Record<string, string | number | boolean | null>;
  // When Orbit saw it.
  at: string;
}

export interface TodayHistoryEntry extends TodayChange {
  // Not seen by the person yet.
  unseen: boolean;
}

export interface TodayItemDetail extends TodayClock {
  item: TodayItemView;
  // Of a pull request: the branch it goes into, its newest commit, whether it comes from a fork.
  baseRef: string | null;
  headSha: string | null;
  fork: boolean;
  createdAt: string | null;
  foundIn: { sourceId: string; title: string }[];
  // Each time it became theirs, the last first; what happened to it, the last first (at most TODAY_LIST_LIMITS.history).
  rounds: TodayRoundView[];
  history: TodayHistoryEntry[];
  // The last of its history there is: what a page says back once the person has seen it.
  upTo: number;
  lookedAt: string | null;
  // What was made of it: every mission and requirement it is linked to, the last first; and the missions at work that name
  // it and are not (at most TODAY_DELEGATION_LIMITS.named).
  links: TodayLinkView[];
  named: TodayNamedMission[];
  // Whether the account has its company: without one there is nobody to give it to.
  company: boolean;
  asOf: string;
}

// Some things by their keys, for a page that names them somewhere else (an answer in CEO Chat). What may not be shown, and
// what left the list, is not among them.
export interface TodayNamed extends TodayClock {
  items: TodayItemView[];
  asOf: string;
}

// ---- what is asked ----------------------------------------------------------------------------------------------------------

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const given = (v: unknown): v is string => v !== undefined && v !== null && v !== "";

export interface TodayQuery {
  group: TodayGroup | null;
  filter: TodayFilter;
  cursor: string | null;
  limit: number;
}

// A look at the list, as a query names it. What it leaves out is everything.
export function checkTodayQuery(q: Record<string, unknown>): Checked<TodayQuery> {
  const errors: string[] = [];
  const oneOf = <T extends string>(name: string, of: readonly T[]): T | null => {
    const v = q[name];
    if (!given(v)) return null;
    if ((of as readonly string[]).includes(v)) return v as T;
    errors.push(`${name} must be one of ${of.join(", ")}`);
    return null;
  };
  const text = (name: string, max: number): string | null => {
    const v = q[name];
    if (!given(v)) return null;
    if (typeof v === "string" && v.length <= max) return v;
    errors.push(`${name} must be at most ${max} characters`);
    return null;
  };
  // Null: every group, in their order.
  const group = oneOf("group", TODAY_GROUPS);
  const filter: TodayFilter = { origin: oneOf("origin", TODAY_ORIGINS), source: text("source", 80), kind: oneOf("kind", TODAY_ENTRY_KINDS), state: text("state", 80) };
  if (filter.source !== null && !isWorkforceId(filter.source)) errors.push("source must be a source's id");
  const cursor = text("cursor", 600);
  const limit = given(q.limit) ? Number(q.limit) : TODAY_LIST_LIMITS.first;
  if (!Number.isInteger(limit) || limit < 1 || limit > TODAY_LIST_LIMITS.max) errors.push(`limit must be 1-${TODAY_LIST_LIMITS.max}`);
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: { group, filter, cursor, limit } };
}

// Which things are asked for by their keys: ?keys=item:…,orbit:…
export function checkTodayNamed(q: Record<string, unknown>): Checked<{ keys: string[] }> {
  const keys = typeof q.keys === "string" ? [...new Set(q.keys.split(","))] : [];
  return keys.length > 0 && keys.length <= TODAY_LIST_LIMITS.named && keys.every(isTodayKey) ? { ok: true, value: { keys } } : { ok: false, errors: [`keys must name 1 to ${TODAY_LIST_LIMITS.named} things of Orbit Today, with commas between them`] };
}

// How far the person has seen an item's history, and when they last did.
export interface TodaySeen {
  upTo: number;
  lookedAt: string;
}

// The person has seen an item's history up to here.
export function checkTodaySeen(body: unknown): Checked<{ upTo: number }> {
  const v = isRecord(body) && Object.keys(body).every((k) => k === "upTo") ? body.upTo : null;
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? { ok: true, value: { upTo: v } } : { ok: false, errors: ["the body must be {upTo}: the last of the item's history that was shown"] };
}
