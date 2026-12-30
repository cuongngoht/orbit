// A MISSION THE CEO PROPOSES (Executive, pure; ADR 0062). The CEO writes it as a fenced block in its answer --
//
//   ```orbit-mission
//   { "title": "...", "goal": "...", "deliverables": ["report.md"], "acceptanceCriteria": ["..."], "deadline": null, "priority": 5 }
//   ```
//
// -- and the server reads it: only a mission's own fields are taken (a deliverable named as a plain string is required,
// a `context` is added to the goal), checked as the mission itself will be, and the block is taken out of the text shown.
// A proposal AUTHORIZES NOTHING: it is inert until the owner gives it to the CEO (the existing mission creation, held to
// the responsible the owner saw). One the server cannot read as a mission is not kept, and the answer says why.
//
// A staffing plan (staffing.ts) and a profile draft (profile-draft.ts) are taken out of the text shown too, whatever the
// turn: only the turn that asked for one reads it (as written), and any other turn that holds one says it was ignored.
//
// (0.8.2) The answer's INTENT (intent.ts) decides whether a mission is kept at all: only with a plan of departments that
// reads as written (SINGLE_DEPARTMENT_MISSION or MULTI_DEPARTMENT_MISSION) -- a question, a record already accepted or a
// mission already given makes no new mission. The repositories a mission brings are named by the G# labels the turn gave.
//
// (0.9.0) A plan of the owner's day (day-plan.ts) is taken out of the text shown as the others are. And no mission is kept
// from an answer about what waits for the owner on Orbit Today: work found there is handed over from there, where they see
// what goes along with it, and where it is given once however often it is asked for.
import { checkMissionFields, INTENT_LIMITS, isMissionIntent, type ExecutiveIntent, type MissionProposal, type MissionRepositoryRequest } from "@orbit-web/contracts";
import { labelOf, NO_LABELS, type ContextLabels } from "./context.js";
import { dayPlanBlocks } from "./day-plan.js";
import { intentBlocks, planShapeProblem, readIntent, routeOf } from "./intent.js";
import { profileBlocks } from "./profile-draft.js";
import { staffingBlocks } from "./staffing.js";

const FENCE = /```orbit-mission[ \t]*\r?\n([\s\S]*?)\r?\n?```/g;

export interface ReadAnswer {
  text: string;
  proposal: MissionProposal | null;
  // Why a proposal the CEO wrote was not kept.
  note: string | null;
  // What the answer is (its plan's route set when its mission was kept; its problems are found where the company is).
  intent: ExecutiveIntent;
  // The last staffing plan, profile draft and plan of the day the answer held, as written (null: none).
  staffing: string | null;
  profile: string | null;
  dayPlan: string | null;
}

// Every thing of the owner's day the answer speaks of, those it did not list among them: a page can then say what each
// label in its text is.
function withCited(work: ExecutiveIntent["work"], text: string, labels: ContextLabels): ExecutiveIntent["work"] {
  const cited = [...text.matchAll(/\[([^\]\n]{1,80})\]/g)].flatMap((m) => (m[1] as string).match(/\bW\d{1,3}\b/g) ?? []);
  const more = [...new Set(cited)].flatMap((label) => {
    const w = labels.work[label];
    return w === undefined || work.some((x) => x.label === label) ? [] : [{ label, key: w.key }];
  });
  return [...work, ...more].slice(0, INTENT_LIMITS.work);
}

const FROM_TODAY = "This is about work that waits for you on Orbit Today, so the mission the CEO wrote was not kept: hand the work over from there, where you see what goes along with it.";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// The repositories a mission names by the turn's G# labels (an unknown one is a note, and is left out).
function repositoriesOf(v: unknown, labels: ContextLabels, notes: string[]): MissionRepositoryRequest[] {
  const out: MissionRepositoryRequest[] = [];
  for (const x of Array.isArray(v) ? v.slice(0, 10) : []) {
    const label = labelOf(x, "G");
    const r = label === null ? undefined : labels.repositories[label];
    if (r === undefined) notes.push(`${typeof x === "string" ? x.slice(0, 20) : "A repository"} is not a repository the CEO was given: it was left out of the mission.`);
    else if (!out.some((o) => o.source === r.request.source && o.id === r.request.id)) out.push(r.request);
  }
  return out;
}

// The fields a mission has, out of what the model wrote: nothing else is read.
function fieldsOf(v: Record<string, unknown>, repositories: MissionRepositoryRequest[]): Record<string, unknown> {
  const context = typeof v.context === "string" && v.context.trim().length > 0 ? `\n\nContext: ${v.context.trim()}` : "";
  const deliverables = Array.isArray(v.deliverables) ? v.deliverables.map((d) => (typeof d === "string" ? { name: d, required: true } : d)) : undefined;
  return {
    ...(v.title !== undefined ? { title: v.title } : {}),
    goal: typeof v.goal === "string" ? `${v.goal}${context}` : v.goal,
    ...(deliverables !== undefined ? { deliverables } : {}),
    ...(v.acceptanceCriteria !== undefined ? { acceptanceCriteria: v.acceptanceCriteria } : {}),
    ...(v.deadline !== undefined ? { deadline: v.deadline } : {}),
    ...(v.priority !== undefined ? { priority: v.priority } : {}),
    repositories,
  };
}

export function readAnswer(written: string, labels: ContextLabels = NO_LABELS): ReadAnswer {
  const staffed = staffingBlocks(written);
  const drafted = profileBlocks(staffed.text);
  const day = dayPlanBlocks(drafted.text);
  const decided = intentBlocks(day.text);
  const intent = readIntent(decided.last, labels);
  const read = kept(intent, readMission(decided.text, labels, intent.notes));
  return { ...read, intent: { ...read.intent, work: withCited(read.intent.work, read.text, labels) }, staffing: staffed.last, profile: drafted.last, dayPlan: day.last };
}

// A mission is kept only with a plan of departments that reads as written; the plan's route is said with it.
function kept(intent: ExecutiveIntent, m: { text: string; proposal: MissionProposal | null; note: string | null; written: boolean }): Omit<ReadAnswer, "staffing" | "profile" | "dayPlan"> {
  const planned = isMissionIntent(intent.kind);
  if (m.written && intent.work.length > 0) return { text: m.text, proposal: null, note: FROM_TODAY, intent };
  if (!planned) return { text: m.text, proposal: null, note: m.written ? "The CEO wrote a mission without deciding which departments it needs, so it was not kept: ask it again." : null, intent };
  if (!m.written) return { text: m.text, proposal: null, note: "The CEO planned work for departments but wrote no mission: ask it again.", intent };
  const shape = planShapeProblem(intent);
  if (shape !== null || m.proposal === null) return { text: m.text, proposal: null, note: shape ?? m.note, intent };
  return { text: m.text, proposal: m.proposal, note: null, intent: { ...intent, route: routeOf(intent) } };
}

function readMission(answer: string, labels: ContextLabels, notes: string[]): { text: string; proposal: MissionProposal | null; note: string | null; written: boolean } {
  const blocks = [...answer.matchAll(FENCE)];
  const text = answer.replace(FENCE, "").replace(/\n{3,}/g, "\n\n").trim();
  if (blocks.length === 0) return { text: answer.trim(), proposal: null, note: null, written: false };
  const last = (blocks.at(-1) as RegExpMatchArray)[1] ?? "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(last);
  } catch {
    return { text, proposal: null, note: "The CEO proposed work, but it did not read as a mission: ask it again, or give the work yourself.", written: true };
  }
  if (!isRecord(parsed)) return { text, proposal: null, note: "The CEO proposed work, but it did not read as a mission: ask it again, or give the work yourself.", written: true };
  const checked = checkMissionFields(fieldsOf(parsed, repositoriesOf(parsed.repositories, labels, notes)));
  if (!checked.ok) return { text, proposal: null, note: `The CEO proposed work Orbit could not take as a mission (${checked.errors.slice(0, 3).join("; ")}): ask it again, or give the work yourself.`, written: true };
  return { text, proposal: checked.value, note: null, written: true };
}
