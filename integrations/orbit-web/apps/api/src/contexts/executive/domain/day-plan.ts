// A PLAN OF THE OWNER'S DAY, AS THE CEO WROTE IT (Executive, pure; 0.9.0, ADR 0067 F6). The CEO writes it as one fenced
// block --
//
//   ```orbit-day-plan
//   { "summary": "...", "from": "13:00", "until": null, "unclear": ["..."],
//     "items": [{ "work": "W1", "why": "...", "minutes": 30, "department": "D1", "evidence": ["M2", "R1"] }] }
//   ```
//
// -- and the server reads it: which things in which order, why, how long each may take, who could do it, and what it stands
// on. That is all it takes: a time of day, a date, a count or a link the CEO writes is not read, since Orbit knows them.
// Every label is mapped through what THIS run was given. A line that names nothing it was given, or gives no reason, is left
// out; so is a department or a piece of evidence that does not exist -- each said in a note. An invented label inside a
// sentence is taken out of it. A plan with no line left is no plan.
//
// What is kept speaks of the owner's things by their keys: how each is called is looked up when the plan is read.
import { CEO_DAY_LIMITS, isLocalTime, type CeoPlanEvidence } from "@orbit-web/contracts";
import { flat, labelOf, type ContextLabels, type LabelPrefix } from "./context.js";

const FENCE = /```orbit-day-plan[ \t]*\r?\n([\s\S]*?)\r?\n?```/g;

export const DAY_PLAN_LIMITS = { summary: 700, why: 300, unclear: 5, unclearLength: 240, evidence: 5, notes: 10 } as const;
// How long a thing takes when the CEO did not say.
const USUAL_MINUTES = 30;

export interface DayPlanLine {
  key: string;
  why: string;
  minutes: number;
  department: { id: string; name: string } | null;
  evidence: Omit<CeoPlanEvidence, "title">[];
}

export interface DayPlanWords {
  v: 1;
  // Texts name the owner's things as [W1]: the n-th key of what was given.
  summary: string;
  unclear: string[];
  // The part of the day it is for (null: from now on, to the end of it).
  from: string | null;
  until: string | null;
  lines: DayPlanLine[];
  notes: string[];
}

export type ReadDayPlan = { ok: true; words: DayPlanWords } | { ok: false; why: string };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// The answer without its plans of the day, and the last one as written (null: none).
export function dayPlanBlocks(answer: string): { text: string; last: string | null } {
  const blocks = [...answer.matchAll(FENCE)];
  if (blocks.length === 0) return { text: answer, last: null };
  return { text: answer.replace(FENCE, "").replace(/\n{3,}/g, "\n\n").trim(), last: (blocks.at(-1) as RegExpMatchArray)[1] ?? "" };
}

// ---- the words ------------------------------------------------------------------------------------------------------------

const BRACKETED = /\[\s*([RMDGW]\s*\d{1,3}(?:\s*[,;]\s*[RMDGW]\s*\d{1,3})*)\s*\]/gi;
const BARE = /(?<![\p{L}\p{N}[])([RMDGW]\d{1,3})(?![\p{L}\p{N}\]])/gu;

// What a label is called in a sentence that is kept (null: nothing this run was given). A thing of the owner's day stays a
// label: its title is looked up when the sentence is read.
function calledBy(label: string, labels: ContextLabels): string | null {
  const [prefix, n] = [label.slice(0, 1).toUpperCase() as LabelPrefix, Number(label.slice(1).trim())];
  const key = `${prefix}${n}`;
  if (prefix === "W") return key in labels.work ? `[${key}]` : null;
  if (prefix === "R") return key in labels.records ? `"${labels.records[key]?.title}"` : null;
  if (prefix === "M") return key in labels.missions ? `"${labels.missions[key]?.title}"` : null;
  return prefix === "D" ? (labels.departments[key]?.name ?? null) : (labels.repositories[key]?.fullName ?? null);
}

// A sentence of the CEO's as it is kept: one line, cut, each label called by what it names, and one that names nothing gone.
// A word that only looks like a label ("G20") stays what it is.
export function worded(v: unknown, n: number, labels: ContextLabels): string | null {
  if (typeof v !== "string") return null;
  const said = flat(v, n)
    .replace(BRACKETED, (_, list: string) => list.split(/[,;]/).flatMap((l) => calledBy(l.trim(), labels) ?? []).join(", "))
    .replace(BARE, (label: string) => calledBy(label, labels) ?? label)
    .replace(/\(\s*\)/g, "")
    .replace(/\s+([.,;:!?)])/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
  return said.length === 0 ? null : said;
}

// A kept sentence as it is read: each of the owner's things called by its title now.
export const readWords = (text: string, titleOf: (n: number) => string | null): string => text.replace(/\[W(\d{1,3})\]/g, (_, n: string) => `"${titleOf(Number(n)) ?? "something that is not shown"}"`);

// ---- the plan ---------------------------------------------------------------------------------------------------------------

const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

// A multiple of five minutes, within what a time set aside may be.
function minutesOf(v: unknown): number | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return null;
  return Math.min(CEO_DAY_LIMITS.minutesMax, Math.max(CEO_DAY_LIMITS.minutesMin, Math.round(v / 5) * 5));
}

class Notes {
  private readonly said = new Set<string>();
  add(note: string): null {
    this.said.add(note);
    return null;
  }
  get all(): string[] {
    return [...this.said].slice(0, DAY_PLAN_LIMITS.notes);
  }
}

const named = (v: unknown): string => (typeof v === "string" && v.trim().length > 0 ? `"${flat(v, 30)}"` : "Something without a name");

function evidenceOf(v: unknown, own: string, labels: ContextLabels, notes: Notes): DayPlanLine["evidence"] {
  const out: DayPlanLine["evidence"] = [];
  for (const x of listOf(v).slice(0, DAY_PLAN_LIMITS.evidence)) {
    const [w, r, m] = [labels.work[labelOf(x, "W") ?? ""], labels.records[labelOf(x, "R") ?? ""], labels.missions[labelOf(x, "M") ?? ""]];
    const e = w !== undefined ? { kind: "work" as const, id: w.key } : r !== undefined ? { kind: "record" as const, id: r.id } : m !== undefined ? { kind: "mission" as const, id: m.id } : null;
    if (e === null) notes.add(`${named(x)}, which the plan stands on, is nothing the CEO was given: it was left out.`);
    else if (e.id !== own && !out.some((o) => o.id === e.id)) out.push(e);
  }
  return out;
}

function departmentOf(v: unknown, labels: ContextLabels, notes: Notes): DayPlanLine["department"] {
  if (v === null || v === undefined) return null;
  const d = labels.departments[labelOf(v, "D") ?? ""];
  return d === undefined ? notes.add(`${named(v)} is no department of the company the CEO was given: that suggestion was left out.`) : { id: d.id, name: d.name };
}

function lineOf(v: unknown, seen: Set<string>, labels: ContextLabels, notes: Notes): DayPlanLine | null {
  if (!isRecord(v)) return notes.add("A part of the plan did not read: it was left out.");
  const key = labels.work[labelOf(v.work, "W") ?? ""]?.key;
  if (key === undefined) return notes.add(`${named(v.work)} is nothing that waits for you: it was left out of the plan.`);
  if (seen.has(key)) return notes.add("The plan named something twice: it is there once.");
  const why = worded(v.why, DAY_PLAN_LIMITS.why, labels);
  if (why === null) return notes.add("The plan named something without saying why: it was left out.");
  seen.add(key);
  const minutes = minutesOf(v.minutes);
  if (minutes === null) notes.add(`The CEO did not say how long everything takes: Orbit put ${USUAL_MINUTES} minutes where it did not.`);
  return { key, why, minutes: minutes ?? USUAL_MINUTES, department: departmentOf(v.department, labels, notes), evidence: evidenceOf(v.evidence, key, labels, notes) };
}

function windowOf(v: Record<string, unknown>, notes: Notes): Pick<DayPlanWords, "from" | "until"> {
  const [from, until] = [v.from, v.until].map((t) => (isLocalTime(t) ? t : null)) as [string | null, string | null];
  if (from !== null && until !== null && from >= until) {
    notes.add("The part of the day the plan is for did not read: it is laid out over the rest of the day.");
    return { from: null, until: null };
  }
  return { from, until };
}

// What the CEO's block says. `raw`: as it was written, without its fence.
export function readDayPlan(raw: string, labels: ContextLabels): ReadDayPlan {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return { ok: false, why: "it did not read as a plan" };
  }
  if (!isRecord(v)) return { ok: false, why: "it did not read as a plan" };
  const summary = worded(v.summary, DAY_PLAN_LIMITS.summary, labels);
  if (summary === null) return { ok: false, why: "it had no summary" };
  const [notes, seen] = [new Notes(), new Set<string>()];
  const lines = listOf(v.items).flatMap((x) => lineOf(x, seen, labels, notes) ?? []);
  if (lines.length === 0) return { ok: false, why: "it named nothing that waits for you" };
  if (lines.length > CEO_DAY_LIMITS.lines) notes.add(`A plan holds at most ${CEO_DAY_LIMITS.lines} things: the ${lines.length - CEO_DAY_LIMITS.lines} after them were left out.`);
  const unclear = listOf(v.unclear).slice(0, DAY_PLAN_LIMITS.unclear).flatMap((x) => worded(x, DAY_PLAN_LIMITS.unclearLength, labels) ?? []);
  return { ok: true, words: { v: 1, summary, unclear, ...windowOf(v, notes), lines: lines.slice(0, CEO_DAY_LIMITS.lines), notes: notes.all } };
}
