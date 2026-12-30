// WHAT THE CEO DECIDED ITS ANSWER IS (Executive, pure; 0.8.2). The CEO ends every answer with one fenced block --
//
//   ```orbit-intent
//   { "intent": "MULTI_DEPARTMENT_MISSION", "records": ["R2"], "missions": [], "work": [], "rationale": "...",
//     "departments": [{ "department": "D1", "contribution": "...", "deliverable": "..." }, ...], "question": null, "action": null }
//   ```
//
// -- and the server reads it: the kind one of EXECUTIVE_INTENTS, each label mapped through the map kept on the turn (a
// label the turn did not give is left out, and the intent says so), every text bounded. No block, or one that does not
// read: an answer only. A mission plan must read as written -- one department for SINGLE_DEPARTMENT_MISSION, two or more
// for MULTI_DEPARTMENT_MISSION, each named once with its own contribution and deliverable -- else no mission is kept from
// the answer (proposal.ts) and the owner is told why. What the plan MEANS against the company now (a manager in office,
// the repositories its departments may read, a mission like it still open) is plan.ts's.
import { EXECUTIVE_INTENTS, INTENT_LIMITS, OPERATIONAL_ACTION_PAGES, OPERATIONAL_ACTIONS, type ExecutiveIntent, type ExecutiveIntentKind, type MissionTarget, type OperationalActionKind } from "@orbit-web/contracts";
import { flat, labelOf, type ContextLabels } from "./context.js";

const FENCE = /```orbit-intent[ \t]*\r?\n([\s\S]*?)\r?\n?```/g;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// The answer without its intent blocks, and the last one as written (null: none).
export function intentBlocks(answer: string): { text: string; last: string | null } {
  const blocks = [...answer.matchAll(FENCE)];
  if (blocks.length === 0) return { text: answer, last: null };
  return { text: answer.replace(FENCE, "").replace(/\n{3,}/g, "\n\n").trim(), last: (blocks.at(-1) as RegExpMatchArray)[1] ?? "" };
}

const answerOnly = (notes: string[]): ExecutiveIntent => ({ kind: "DIRECT_ANSWER", records: [], missions: [], work: [], departments: [], question: null, action: null, rationale: null, notes, problems: [], route: null, dayPlan: null });

const textOf = (v: unknown, n: number): string | null => (typeof v === "string" && v.trim().length > 0 ? flat(v, n) : null);

const kindOf = (v: unknown): ExecutiveIntentKind | null => {
  const k = typeof v === "string" ? v.trim().toUpperCase().replace(/[\s-]+/g, "_") : "";
  return (EXECUTIVE_INTENTS as readonly string[]).includes(k) ? (k as ExecutiveIntentKind) : null;
};

const listOf = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);

// The labels of one kind the block names, mapped -- and a note for each the turn did not give.
function mapped<T>(v: unknown, prefix: "R" | "M" | "W", map: Record<string, T>, max: number, notes: string[], what: string): { label: string; to: T }[] {
  const out: { label: string; to: T }[] = [];
  for (const x of listOf(v, max)) {
    const label = labelOf(x, prefix);
    const to = label === null ? undefined : map[label];
    if (label === null || to === undefined) notes.push(`${typeof x === "string" ? flat(x, 20) : "A label"} is not ${what} the CEO was given: it was left out.`);
    else if (!out.some((o) => o.label === label)) out.push({ label, to });
  }
  return out;
}

function departmentsOf(v: unknown, labels: ContextLabels, notes: string[]): ExecutiveIntent["departments"] {
  const out: ExecutiveIntent["departments"] = [];
  for (const x of listOf(v, INTENT_LIMITS.departments + 1)) {
    const named = isRecord(x) ? (x.department ?? x.label) : x;
    const label = labelOf(named, "D");
    const d = label === null ? undefined : labels.departments[label];
    if (label === null || d === undefined) {
      notes.push(`${typeof named === "string" ? flat(named, 20) : "A department"} is not a department the CEO was given: it was left out.`);
      continue;
    }
    out.push({ label, id: d.id, name: d.name, contribution: isRecord(x) ? (textOf(x.contribution, INTENT_LIMITS.contributionLength) ?? "") : "", deliverable: isRecord(x) ? (textOf(x.deliverable, INTENT_LIMITS.deliverableLength) ?? "") : "" });
  }
  return out;
}

function actionOf(v: unknown, notes: string[]): ExecutiveIntent["action"] {
  if (!isRecord(v)) {
    notes.push("The CEO proposed an operational change without saying which: ask it again.");
    return null;
  }
  const kind = typeof v.kind === "string" ? v.kind.trim().toLowerCase() : "";
  if (!(OPERATIONAL_ACTIONS as readonly string[]).includes(kind)) {
    notes.push(`"${flat(String(v.kind ?? ""), 30)}" is not a change a person makes in Orbit (${OPERATIONAL_ACTIONS.join(", ")}).`);
    return null;
  }
  const page = OPERATIONAL_ACTION_PAGES[kind as OperationalActionKind];
  return { kind: kind as OperationalActionKind, summary: textOf(v.summary, INTENT_LIMITS.summaryLength) ?? "", page: page.page, href: page.href };
}

// The intent an answer's last block says (no block: an answer only). Labels map through the turn's own map.
export function readIntent(raw: string | null, labels: ContextLabels): ExecutiveIntent {
  if (raw === null) return answerOnly([]);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return answerOnly(["The CEO's decision did not read: its answer is shown as it is."]);
  }
  if (!isRecord(parsed)) return answerOnly(["The CEO's decision did not read: its answer is shown as it is."]);
  const kind = kindOf(parsed.intent ?? parsed.kind);
  if (kind === null) return answerOnly([`"${flat(String(parsed.intent ?? ""), 40)}" is not a decision the CEO can make: its answer is shown as it is.`]);
  const notes: string[] = [];
  const records = mapped(parsed.records, "R", labels.records, INTENT_LIMITS.records, notes, "a record").map((r) => ({ label: r.label, id: r.to.id, title: r.to.title, acceptedAt: r.to.acceptedAt, href: `#/ceo/desk/records/${r.to.id}` }));
  const missions = mapped(parsed.missions, "M", labels.missions, INTENT_LIMITS.missions, notes, "a mission").map((m) => ({ label: m.label, id: m.to.id, title: m.to.title, state: m.to.state, href: `#/office/mission/${m.to.id}` }));
  const work = mapped(parsed.work, "W", labels.work, INTENT_LIMITS.work, notes, "a part of your day").map((w) => ({ label: w.label, key: w.to.key }));
  const departments = kind === "SINGLE_DEPARTMENT_MISSION" || kind === "MULTI_DEPARTMENT_MISSION" ? departmentsOf(parsed.departments, labels, notes) : [];
  const question = kind === "CLARIFICATION_REQUIRED" ? textOf(parsed.question, INTENT_LIMITS.questionLength) : null;
  const action = kind === "OPERATIONAL_ACTION_PROPOSAL" ? actionOf(parsed.action, notes) : null;
  if (kind === "FOLLOW_UP_EXISTING_MISSION" && missions.length === 0) notes.push("The CEO followed up a mission it did not name.");
  if (kind === "RETRIEVE_EXISTING_RECORD" && records.length === 0) notes.push("The CEO pointed to a record it did not name.");
  return { kind, records, missions, work, departments, question, action, rationale: textOf(parsed.rationale, INTENT_LIMITS.rationaleLength), notes: notes.slice(0, INTENT_LIMITS.notes), problems: [], route: null, dayPlan: null };
}

const norm = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

// Why a mission plan does not read as written (null: it does).
export function planShapeProblem(intent: ExecutiveIntent): string | null {
  const d = intent.departments;
  if (intent.kind === "SINGLE_DEPARTMENT_MISSION" && d.length !== 1) return `The CEO planned work for one department but named ${d.length}: ask it again.`;
  if (intent.kind === "MULTI_DEPARTMENT_MISSION" && (d.length < 2 || d.length > INTENT_LIMITS.departments)) return `The CEO planned work for several departments but named ${d.length} (2-${INTENT_LIMITS.departments} can share one mission): ask it again.`;
  if (new Set(d.map((x) => x.id)).size !== d.length) return "The CEO named a department twice in its plan: ask it again.";
  const missing = d.find((x) => x.contribution.length === 0 || x.deliverable.length === 0);
  if (missing !== undefined) return `The CEO's plan does not say what ${missing.name} contributes and delivers: ask it again.`;
  if (new Set(d.map((x) => norm(x.contribution))).size !== d.length || new Set(d.map((x) => norm(x.deliverable))).size !== d.length) return "The CEO's plan gives two departments the same contribution or deliverable: each department it chooses must bring its own. Ask it again.";
  return null;
}

// Where giving a plan's mission sends it: one department -- to that department (its manager); several -- to the CEO.
export function routeOf(intent: ExecutiveIntent): MissionTarget | null {
  const first = intent.departments[0];
  if (intent.kind === "SINGLE_DEPARTMENT_MISSION" && first !== undefined) return { kind: "department", departmentId: first.id };
  if (intent.kind === "MULTI_DEPARTMENT_MISSION") return { kind: "ceo" };
  return null;
}
