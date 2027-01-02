// WHAT GITHUB AND AZURE DEVOPS SAID, AS SOMETHING A RESPONSIBILITY FINDS (pure). Everything is asked of the whole that is kept
// of one thing, never of one event alone: events come late, twice and out of order, and what one says may be over by the next.
//
//   - WHAT HAPPENED is the newest event that says so and is still so: an issue that was assigned and then closed is no work,
//     and a review asked for of a commit that is not the last one is not asked for any more.
//   - HOW IT STANDS -- its title, its labels, whose it is -- is what the newest word on it says, whatever that was about. So an
//     issue that gets its label a minute after it was opened is an issue opened with that label.
//   - ITS ROUND is what makes it new work: another life of an issue that was closed, another commit of a pull request or of a
//     build, another state of a work item, another review. Nothing else is.
import type { ResponsibilityDocument, ResponsibilityEvent, StandingCondition, WorkType } from "@orbit-web/contracts";
import { inKey, type NewsKind, type NewsOf, type ProviderNews, type ToldOfThing } from "../../automation/domain/provider-news.js";
import { isItsBusiness } from "./evaluation.js";
import { factsWithin } from "./facts.js";
import type { ToDo } from "./gathering.js";
import { cameTo, exactly, known, lifeBegan, lifeCalled, REOPENED, type Moment } from "./moments.js";
import type { Found, Occurrence, OccurrenceFacts } from "./occurrence.js";
import type { Repository } from "./places.js";

// Everything there is to know of one thing where it is looked at.
export interface Thing {
  // What was said of it, the newest by when it was so first; never empty.
  history: readonly ToldOfThing[];
  // What happened to it that others tell of too, by its one name.
  moments: readonly Moment[];
  // The repositories it is about, of those that are watched and may be read.
  at: readonly Repository[];
}

const HOUR = 3_600_000;
const ms = (at: string): number => Date.parse(at);
const newest = (t: Pick<Thing, "history">): ToldOfThing => t.history[0] as ToldOfThing;

// ---- which event of a responsibility's an event of a provider's is ------------------------------------------------------

type Called = Partial<Record<NewsOf, ResponsibilityEvent>>;
const EVENTS: Record<string, Called> = {
  "github.issue": { opened: "github.issue_opened", assigned: "github.issue_assigned", reopened: "github.issue_reopened", labelled: "github.issue_labelled" },
  "github.pull_request": { opened: "github.pull_request_opened", updated: "github.pull_request_updated", review_requested: "github.review_requested", changes_requested: "github.changes_requested" },
  "github.check": { failed: "github.check_failed" },
  "github.workflow": { failed: "github.workflow_failed" },
  "azure.work_item": { opened: "azure.work_item_created", assigned: "azure.work_item_assigned", changed: "azure.work_item_changed", reopened: "azure.work_item_reopened" },
  "azure.pull_request": { opened: "azure.pull_request_opened", updated: "azure.pull_request_updated", review_requested: "azure.review_requested" },
  "azure.build": { failed: "azure.build_failed" },
};
const SAID = new Map<string, NewsOf>(Object.values(EVENTS).flatMap((c) => Object.entries(c).map(([said, event]) => [event, said as NewsOf])));
const kindOf = (n: ProviderNews): string => `${n.thing.slice(0, n.thing.indexOf(":"))}.${n.kind}`;
// (What nothing is started by has a name too, where it is one of several things to do about.)
const calledOf = (n: ProviderNews, said: NewsOf | undefined): string => (said === undefined ? kindOf(n) : (EVENTS[kindOf(n)]?.[said] ?? `${kindOf(n)}_${said}`));

// ---- whether it is still so ------------------------------------------------------------------------------------------------

type Was = Pick<ProviderNews, "commit" | "state">;
const sameCommit = (was: Was, is: ProviderNews): boolean => was.commit === is.commit;
const STILL: Partial<Record<NewsOf, (was: Was, is: ProviderNews) => boolean>> = {
  opened: (_, is) => is.open,
  reopened: (_, is) => is.open,
  assigned: (_, is) => is.open && is.assignees.length > 0,
  labelled: (_, is) => is.open && is.labels.length > 0,
  updated: (was, is) => is.open && sameCommit(was, is),
  review_requested: (was, is) => is.open && sameCommit(was, is) && is.reviewers.length > 0,
  changes_requested: (was, is) => is.open && sameCommit(was, is),
  // (Being over is a state like any other; being gone is none.)
  changed: (was, is) => was.state === is.state,
  failed: (was, is) => is.open && sameCommit(was, is),
};

// ---- what it is, as a responsibility knows it --------------------------------------------------------------------------------

const KINDS: Record<Exclude<NewsKind, "work_item">, WorkType> = { issue: "issue", pull_request: "pull_request", check: "check", workflow: "check", build: "check" };
const ITEMS: Partial<Record<string, WorkType>> = { bug: "bug", task: "task", issue: "issue", "user story": "user_story", "product backlog item": "user_story", requirement: "user_story" };
const workTypeOf = (n: ProviderNews): WorkType | null => (n.kind === "work_item" ? (ITEMS[(n.type ?? "").toLowerCase()] ?? null) : KINDS[n.kind]);
const ran = (n: ProviderNews): boolean => n.kind === "check" || n.kind === "workflow" || n.kind === "build";

// Its facts as the newest word on it says, those a condition may ask about first. `as`: what it was found as -- of a review
// that is asked for, whoever it is asked of is who it is assigned to.
function factsOf(n: ProviderNews, as: NewsOf | null, at: readonly Repository[], more: OccurrenceFacts): OccurrenceFacts {
  const stands: OccurrenceFacts = ran(n) ? { check: n.name, conclusion: n.state } : { state: n.state, open: n.open, labels: n.labels, assignees: as === "review_requested" ? n.reviewers : n.assignees, author: n.author };
  const where: OccurrenceFacts = { repository: at.length === 1 && n.kind !== "work_item" ? (at[0]?.fullName ?? null) : null, project: n.thing.startsWith("azure:") ? (at[0]?.project ?? n.place.project) : null };
  const rest: OccurrenceFacts = {
    branch: n.branch, base: n.base, draft: n.draft, fork: n.fork, priority: n.priority, severity: n.severity, itemType: n.type, number: n.number, commit: n.commit,
    reviewers: n.reviewers.length > 0 ? n.reviewers : null, reviewer: as === "changes_requested" ? n.by : null, pullRequests: n.pulls.length > 0 ? n.pulls.map((p) => `#${p}`) : null,
  };
  return factsWithin(Object.fromEntries(Object.entries({ ...more, ...stands, ...where, ...rest }).filter(([, v]) => v !== null)));
}

// What its work is called: names as the company knows them, and numbers.
function referenceOf(n: ProviderNews, at: readonly Repository[]): string {
  const [first] = at;
  const place = at.length === 1 && n.kind !== "work_item" ? (first?.fullName ?? "") : first === undefined ? "" : [first.owner, first.project ?? first.name].join("/");
  if (n.number === null) return `${place}${n.commit === null ? "" : `, commit ${n.commit.slice(0, 7)}`}`.slice(0, 200);
  return `${place}${n.thing.startsWith("github:") ? "" : " "}${n.kind === "pull_request" && n.thing.startsWith("azure:") ? "!" : "#"}${n.number}`.slice(0, 200);
}

export interface As {
  what: string;
  as: NewsOf | null;
  round: string;
  // Which of its events made it something to find.
  by: ToldOfThing;
  more?: OccurrenceFacts;
}
export function foundOf(t: Thing, source: string, { what, as, round, by, more = {} }: As): Found {
  const n = newest(t).news;
  return {
    subject: n.thing, round, what, workType: workTypeOf(n), title: n.title, url: n.url, facts: factsOf(n, as, t.at, more), source, entry: by.id, correlationId: by.correlationId ?? `event:${by.id}`, causalDepth: by.causalDepth, reference: referenceOf(n, t.at),
    repositories: t.at.map((r) => r.id),
  };
}

// ---- what happened ------------------------------------------------------------------------------------------------------------

// What happened to it that has to have one name whoever tells of it. (`reopened`: when it was, as far back as anybody knows;
// `states`: whether it matters which state it came to.)
export function momentsOf(history: readonly ToldOfThing[], reopened: readonly string[], states: boolean): Moment[] {
  const said = history.flatMap(({ at, news: n }) => [...(n.says.includes("reopened") ? [exactly(n.thing, REOPENED, at)] : []), ...(states && n.says.includes("changed") && n.state !== null ? [exactly(n.thing, cameTo(inKey(n.state)), at)] : [])]);
  const thing = history[0]?.news.thing;
  return thing === undefined ? [] : [...said, ...reopened.map((at) => exactly(thing, REOPENED, at)).filter((m) => known(said, m) === null)];
}

// (Azure DevOps calls a vote and a new title an update too: what was there when it was opened is none.)
const isUpdate = (h: ToldOfThing, history: readonly ToldOfThing[]): boolean => !history.some((x) => x.news.says.includes("opened") && x.news.commit === h.news.commit && ms(x.at) <= ms(h.at));

function roundOf({ at, news: n }: ToldOfThing, as: NewsOf, moments: readonly Moment[]): string {
  if (as === "changed") return `${inKey(n.state ?? "")}-${known(moments, exactly(n.thing, cameTo(inKey(n.state ?? "")), at))?.at ?? at}`;
  if (n.kind === "issue" || n.kind === "work_item") return lifeCalled(lifeBegan(moments, at));
  return as === "changes_requested" && n.review !== null ? `review-${n.review}` : (n.commit ?? at);
}

// What of what a responsibility waits for happened to it since it is watched (`since`), and is still so: one thing found, by
// the newest of its events -- the newest that makes it the responsibility's business, where one does.
export function happenedTo(t: Thing, source: string, d: Pick<ResponsibilityDocument, "trigger" | "workTypes" | "conditions">, since: string): Found | null {
  const { trigger } = d;
  if (trigger.kind !== "event") return null;
  const is = newest(t).news;
  const found = t.history.flatMap((h) => {
    if (!h.taken || ms(h.receivedAt) < ms(since)) return [];
    return h.news.says.flatMap((as) => {
      const what = EVENTS[kindOf(h.news)]?.[as];
      const waitedFor = what !== undefined && trigger.events.includes(what) && STILL[as]?.(h.news, is) === true && (as !== "updated" || isUpdate(h, t.history));
      return waitedFor ? [foundOf(t, source, { what, as, round: roundOf(h, as, t.moments), by: h })] : [];
    });
  });
  return found.find((f) => isItsBusiness(d, f)) ?? found[0] ?? null;
}

// Everything of it a responsibility would have found by now, had it watched since then: each round of it once, as it was known
// when it was told of -- when it first was the responsibility's business or, where it never was, the last time. (Whether that is
// still so is not said here.)
export function everyRound(t: Thing, source: string, d: Parameters<typeof happenedTo>[2], since: string): Found[] {
  const told = t.history.filter((h) => h.taken && ms(h.receivedAt) >= ms(since)).sort((a, b) => ms(a.receivedAt) - ms(b.receivedAt));
  const rounds = new Map<string, Found>();
  for (const h of told) {
    const found = happenedTo({ ...t, history: t.history.filter((x) => ms(x.receivedAt) <= ms(h.receivedAt)) }, source, d, since);
    const before = found === null ? undefined : rounds.get(found.round);
    if (found !== null && (before === undefined || !isItsBusiness(d, before))) rounds.set(found.round, { ...found, toldAt: h.receivedAt });
  }
  return [...rounds.values()];
}

// ---- what has become so ----------------------------------------------------------------------------------------------------------

// Since when a check, a workflow or a build fails, and how often it did lately.
export interface Failing {
  times: number;
  since: string;
}

function unresolved(t: Thing, source: string, hours: number, now: number): Found | null {
  const l = newest(t);
  if (!l.news.open || (l.news.kind !== "issue" && l.news.kind !== "work_item")) return null;
  const began = lifeBegan(t.moments, l.at);
  const open = Math.floor((now - ms(began?.at ?? l.news.since ?? (t.history.at(-1) as ToldOfThing).at)) / HOUR);
  return open < hours ? null : foundOf(t, source, { what: "condition", as: null, round: lifeCalled(began), by: l, more: { hours: open } });
}

// Whether a condition is true of it (null: it is not). (`failing`: as counted where its events are kept.)
export function standsSo(t: Thing, source: string, c: StandingCondition, failing: Failing | null, now: number): Found | null {
  if (c.kind === "unresolved") return unresolved(t, source, c.hours, now);
  const l = newest(t);
  if (c.kind !== "failing_repeatedly" || failing === null || !l.news.open || !ran(l.news)) return null;
  return foundOf(t, source, { what: "condition", as: null, round: `since-${failing.since}`, by: l, more: { times: failing.times, hours: c.hours } });
}

// ---- what there is now -----------------------------------------------------------------------------------------------------------

// It, as one of several things to do about: how it stands, and everything that was said of it from `from` on.
export function lately(t: Thing, source: string, from: string): ToDo {
  const heard = t.history.filter((h) => h.taken && ms(h.receivedAt) >= ms(from));
  const l = newest(t);
  const happened = [...new Set([...heard].reverse().flatMap((h) => h.news.says))];
  const { entry: _entry, correlationId: _correlation, ...item } = foundOf(t, source, { what: calledOf(l.news, happened.at(-1)), as: null, round: l.at, by: l, more: happened.length === 0 ? {} : { happened } });
  return { item, newsAt: heard.reduce((a, h) => (ms(h.receivedAt) > ms(a) ? h.receivedAt : a), from) };
}

// How what was found of it stands now (null: it is not so any more).
export function asItIs(t: Thing, source: string, o: Pick<Occurrence, "what" | "round" | "facts">, c: StandingCondition | null, now: number): Found | null {
  const l = newest(t);
  const as = SAID.get(o.what) ?? null;
  const text = (v: unknown): string | null => (typeof v === "string" ? v : null);
  if (as !== null) return STILL[as]?.({ commit: text(o.facts.commit), state: text(o.facts.state) }, l.news) === true ? foundOf(t, source, { what: o.what, as, round: o.round, by: l }) : null;
  if (c?.kind === "unresolved") return unresolved(t, source, c.hours, now);
  // (It fails until it passes, however long ago it failed last.)
  const { times, hours } = o.facts;
  return l.news.open ? foundOf(t, source, { what: o.what, as, round: o.round, by: l, more: { ...(times === undefined ? {} : { times }), ...(hours === undefined ? {} : { hours }) } }) : null;
}
