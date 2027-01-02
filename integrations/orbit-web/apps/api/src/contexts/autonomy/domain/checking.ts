// WHAT A COLLEAGUE IS ASKED WHO CHECKS A RESULT (0.9.1, ADR 0069; pure): whether each thing that was asked for is met, and why --
// one answer each, in a file Orbit Web can read. What was handed in comes to them as files to open; beside it goes what Orbit Web
// knows and its summary does not say: what it found by itself, what the result was sent back for before, what it proposes, and what
// it was begun about.
//
// None of it is in the words they are asked with. Somebody else wrote it, or somebody outside did: it is what is looked at, never
// what says how.
import { VERDICT_FILE, verdictForm, WORKFORCE_LIMITS, type CreateMissionRequest, type MissionRepositoryRequest, type ResponsibilityDocument } from "@orbit-web/contracts";
import { sizeOf } from "./facts.js";
import type { Finding, Proposed, Shown } from "./verification.js";

// What a piece of its work may read, by what its responsibility names: what it finds there is in its result.
export interface Reads {
  repositories: string[];
  mcpServers: string[];
  databases: string[];
  mailboxes: string[];
  teamsAccounts: string[];
  eventSources: string[];
  // What stands on its owner's own list.
  today: boolean;
}
export function readsOf({ sources, resources: r }: Pick<ResponsibilityDocument, "sources" | "resources">): Reads {
  const watched = sources.flatMap((s) => (s.kind === "orbit" ? [] : s.repositories));
  return {
    repositories: [...new Set([...r.repositories, ...watched])], mcpServers: r.mcpServers, databases: r.databases, mailboxes: r.mailboxes, teamsAccounts: r.teamsAccounts,
    eventSources: sources.flatMap((s) => (s.kind === "event_source" ? [s.sourceId] : [])), today: sources.some((s) => s.kind === "today"),
  };
}

// What the files of what is checked begin with, where a colleague reads them: result-to-check-summary.md is what was said of it.
export const TO_CHECK = "to-check";

export interface ToCheck {
  // Whose result it is, what its work is called, and which of its hand-ins this is.
  by: string;
  title: string;
  revision: number;
  goal: string;
  criteria: readonly string[];
  // What its employee says of each of them (`met`), by its number.
  says: ReadonlyMap<number, string>;
  found: readonly Finding[];
  // What it names, and what Orbit Web found under that name.
  named: Shown;
  // What it was sent back for before.
  corrections: readonly string[];
  proposed: readonly Proposed[];
  // Where its copies of the company's repositories stood when it began.
  repositories: readonly { repository: string; branch: string; revision: string | null }[];
  // What its work was begun about, as that was given to it (null: its colleague may not know of that, or there is nothing).
  about: Readonly<Record<string, unknown>> | null;
}

const cut = (s: string, max: number): string => (s.length <= max ? s : `${s.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, "").trimEnd()}…`);

export const checkTitle = (title: string): string => cut(`Check of ${title}`, WORKFORCE_LIMITS.titleLength);

const goalOf = (by: string, criteria: number): string => `${by} worked on something nobody gave them, and handed in a result. Say of ${criteria === 1 ? "its one acceptance criterion" : `each of its ${criteria} acceptance criteria`} whether it is met, by what you find yourself. Its owner is asked about it after you were.

What was handed in is in /input: result-${TO_CHECK}-summary.md says what was done, how each criterion is said to be met and what is said to show that; the other files that begin with result-${TO_CHECK}- are the result itself. /input/request.json says what was asked for, what Orbit Web found by itself, what it was sent back for before, and what it proposes: where a change is proposed, look at exactly the commit it names.

Write what you find into /output/${VERDICT_FILE}. ${verdictForm(criteria)}`;

export function checkOf(reviewerId: string, c: Pick<ToCheck, "by" | "title" | "criteria">, repositories: readonly MissionRepositoryRequest[]): Omit<CreateMissionRequest, "priority"> {
  return {
    title: checkTitle(c.title), goal: goalOf(c.by, c.criteria.length), target: { kind: "employee", employeeId: reviewerId }, whenBusy: "reject", repositories: [...repositories],
    deliverables: [{ name: VERDICT_FILE, required: true }],
    acceptanceCriteria: [`${VERDICT_FILE} answers ${c.criteria.length === 1 ? "the one acceptance criterion" : `each of the ${c.criteria.length} acceptance criteria`}, and says what was looked at for it and what was seen there`],
  };
}

// ---- what goes along ------------------------------------------------------------------------------------------------------------

// A mission's request is bounded (bytes), and so is what of that the thing it was begun about may take.
const ROOM = 56_000;
const ABOUT = 24_000;
// How much of everything else is said: all of it, or less until it fits -- the last of these always does.
const LESS = [
  { goal: 4000, details: 30, detail: 400, named: 100, corrections: 40, files: 200, changes: 20 },
  { goal: 4000, details: 10, detail: 300, named: 30, corrections: 20, files: 50, changes: 20 },
  { goal: 2000, details: 3, detail: 200, named: 10, corrections: 10, files: 20, changes: 10 },
  { goal: 600, details: 0, detail: 0, named: 0, corrections: 5, files: 5, changes: 3 },
] as const;

const some = <T>(all: readonly T[], most: number): { shown: T[]; more: number } => ({ shown: all.slice(0, most), more: Math.max(0, all.length - most) });

function said(c: ToCheck, l: (typeof LESS)[number]): Record<string, unknown> {
  const named = some(Object.entries(c.named), l.named);
  const corrections = some(c.corrections, l.corrections);
  const changes = some(c.proposed, l.changes);
  return {
    result: { by: c.by, of: c.title, handIn: c.revision, asked: cut(c.goal, l.goal) },
    criteria: c.criteria.map((criterion, i) => ({ number: i + 1, criterion, saidToBe: c.says.get(i + 1) ?? null })),
    foundByOrbitWeb: c.found.map((f) => ({ of: f.of, outcome: f.outcome, words: f.words, ...(f.asOf === undefined ? {} : { asOf: f.asOf }), details: f.details.slice(0, l.details).map((d) => cut(d, l.detail)) })),
    ...(named.shown.length === 0 ? {} : { named: { note: "What the result names as showing something, and what Orbit Web found under that name. Whether it shows that is yours to say.", names: named.shown.map(([name, { words, at }]) => ({ name, found: words, ...(at === null ? {} : { at }) })), more: named.more } }),
    ...(corrections.shown.length === 0 ? {} : { sentBackFor: corrections.shown.map((x) => cut(x, 300)) }),
    ...(changes.shown.length === 0 ? {} : { proposes: changes.shown.map((p) => ({ change: p.where, branch: p.branch, commit: p.commit, files: p.files.slice(0, l.files), moreFiles: Math.max(0, p.files.length - l.files) })) }),
    ...(c.repositories.length === 0 ? {} : { repositories: c.repositories }),
  };
}

export function requestOf(c: ToCheck): Readonly<Record<string, unknown>> {
  const fits = c.about !== null && sizeOf(c.about) <= ABOUT;
  const about = fits ? { begunAbout: c.about } : c.about === null ? {} : { begunAbout: "Too much to say here: what it was begun about is said in the result." };
  const all = LESS.map((l) => ({ ...said(c, l), ...about }));
  return all.find((x) => sizeOf(x) <= ROOM) ?? (all.at(-1) as Record<string, unknown>);
}
