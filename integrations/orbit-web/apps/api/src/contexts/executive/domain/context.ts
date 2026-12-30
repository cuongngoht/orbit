// WHAT THE CEO IS GIVEN TO DECIDE ON (Executive, pure; 0.8.2). Before a turn runs, the backend reads -- for the owner's
// words -- the company's ACCEPTED records (published, never restricted, never a desk), the missions open and lately
// ended, every department (what it is responsible for, its people and their duties, its manager and whether it is free,
// what it may read and write, its work, the reviews it owes, the last 30 days of its results, its objectives, its records)
// and the company's registered repositories, and the capacity there is now. Here those facts become the lines the CEO
// reads, each bounded, one fact per line, each under a LABEL (R1 a record, M1 a mission, D1 a department, G1 a
// repository; and, when the owner allows it, W1 a thing that waits for them on Orbit Today: day-context.ts): the model
// names what it stands on by label, and the server maps a label back to what it names with the map kept on the turn. No
// id, path, credential or desk is ever written into a line.
import type { MissionRepositoryRequest } from "@orbit-web/contracts";

export const CONTEXT_LIMITS = {
  records: 10,
  // The records that match the owner's words, before the latest ones fill the rest -- found by at most `words` of them.
  matched: 6,
  words: 12,
  recordText: 600,
  recordBytes: 8 * 1024,
  missions: 15,
  departments: 12,
  departmentLine: 1500,
  members: 8,
  duties: 140,
  responsibilities: 400,
  access: 10,
  objectives: 5,
  repositories: 20,
  line: 600,
} as const;

export interface RecordFact {
  id: string;
  title: string;
  scope: "company" | "department";
  departmentName: string | null;
  missionTitle: string;
  producer: string;
  acceptedAt: string;
  // What it says: the hand-in's summary, else the text read from its files.
  text: string;
}

export interface MissionFact {
  id: string;
  title: string;
  // open, completed, cancelled or failed.
  state: string;
  // Where its root stands, in words ("waiting for subordinates" ...), for one not ended.
  stage: string | null;
  responsible: string | null;
  // When it ended (an ended one), else when it last moved.
  at: string;
}

export interface DepartmentFact {
  id: string;
  name: string;
  responsibilities: string;
  manager: { name: string; state: string; suspended: boolean } | null;
  members: { name: string; title: string; duties: string; state: string }[];
  // The registered repositories it may read, and how.
  access: { repository: string; mode: "READ_ONLY" | "READ_WRITE"; branches: string[] }[];
  // Its open root missions, its people executing and waiting now, and the parts its leads still owe a decision on.
  work: { open: number; executing: number; waiting: number; reviews: number };
  performance: { completionRate: number | null; firstPassAcceptanceRate: number | null; onTimeRate: number | null; medianTurnaroundMs: number | null; basis: string } | null;
  objectives: { title: string; state: string }[];
  records: number;
}

export interface RepositoryFact {
  id: string;
  source: "github" | "azure";
  externalId: string;
  fullName: string;
  defaultBranch: string | null;
  readers: string[];
  writers: string[];
}

export interface CapacityFact {
  running: number;
  maxConcurrent: number;
  waiting: number;
  cpu: string;
  memory: string;
  // Reviews owed now across the company (a lead's part waiting for its decision).
  reviews: number;
  connections: { name: string; usable: boolean }[];
}

export interface ContextFacts {
  records: RecordFact[];
  missions: MissionFact[];
  departments: DepartmentFact[];
  repositories: RepositoryFact[];
  capacity: CapacityFact;
}

// What each label of one turn names -- kept on the turn, read back when its answer is kept.
export interface ContextLabels {
  records: Record<string, { id: string; title: string; acceptedAt: string }>;
  missions: Record<string, { id: string; title: string; state: string }>;
  departments: Record<string, { id: string; name: string }>;
  repositories: Record<string, { request: MissionRepositoryRequest; fullName: string }>;
  // (0.9.0) Each thing of the owner's day by its key there -- never its title, which is theirs to see only for as long as
  // Orbit Today may show it.
  work: Record<string, { key: string }>;
}

export const NO_LABELS: ContextLabels = { records: {}, missions: {}, departments: {}, repositories: {}, work: {} };

export interface CeoContext {
  sections: { records: string[]; missions: string[]; departments: string[]; repositories: string[]; capacity: string[] };
  labels: ContextLabels;
}

// One line of text: whitespace (newlines among it) made single spaces, then cut.
export const flat = (s: string, n: number): string => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= n ? t : `${t.slice(0, n - 1)}…`;
};

const day = (iso: string): string => iso.slice(0, 10);
const pct = (v: number | null): string | null => (v === null ? null : `${Math.round(v * 100)}%`);
const hours = (ms: number | null): string | null => (ms === null ? null : ms < 48 * 3_600_000 ? `${(ms / 3_600_000).toFixed(1)} h` : `${(ms / 86_400_000).toFixed(1)} days`);

function recordLine(label: string, r: RecordFact): string {
  const where = r.scope === "company" ? "company record" : `${r.departmentName ?? "a department"}'s record`;
  const text = flat(r.text, CONTEXT_LIMITS.recordText);
  return `${label}: "${flat(r.title, 160)}" -- ${where}, accepted ${day(r.acceptedAt)} (true as of then), from mission "${flat(r.missionTitle, 120)}", produced by ${flat(r.producer, 80)}.${text.length > 0 ? ` It says: ${text}` : ""}`;
}

function missionLine(label: string, m: MissionFact): string {
  const ended = m.state !== "open";
  const how = ended ? `${m.state} ${day(m.at)}` : `open${m.stage !== null ? `, ${m.stage}` : ""}${m.responsible !== null ? `, with ${flat(m.responsible, 80)}` : ""}; last moved ${day(m.at)}`;
  return flat(`${label}: "${m.title}" -- ${how}`, CONTEXT_LIMITS.line);
}

function performanceText(p: DepartmentFact["performance"]): string {
  if (p === null) return "no results measured";
  const parts = [pct(p.completionRate) !== null ? `${pct(p.completionRate)} completed` : null, pct(p.firstPassAcceptanceRate) !== null ? `${pct(p.firstPassAcceptanceRate)} accepted first time` : null, pct(p.onTimeRate) !== null ? `${pct(p.onTimeRate)} on time` : null, hours(p.medianTurnaroundMs) !== null ? `median ${hours(p.medianTurnaroundMs)}` : null].filter((x) => x !== null);
  return `${parts.length > 0 ? parts.join(", ") : "nothing finished"} (${flat(p.basis, 160)})`;
}

function departmentLine(label: string, d: DepartmentFact): string {
  const manager = d.manager === null ? "no manager in office (it takes no work)" : `manager ${d.manager.name} (${d.manager.suspended ? "appointment suspended: it takes no work" : d.manager.state})`;
  const members = d.members.slice(0, CONTEXT_LIMITS.members).map((m) => `${m.name} (${[m.title, m.duties.length > 0 ? flat(m.duties, CONTEXT_LIMITS.duties) : null, m.state].filter((x) => x !== null && x !== "").join("; ")})`);
  const more = d.members.length > CONTEXT_LIMITS.members ? ` and ${d.members.length - CONTEXT_LIMITS.members} more` : "";
  const access = d.access.slice(0, CONTEXT_LIMITS.access).map((a) => `${a.repository} (${a.mode === "READ_WRITE" ? "read-write" : "read-only"}${a.branches.length > 0 ? `, branches ${a.branches.join(" ")}` : ""})`);
  const objectives = d.objectives.slice(0, CONTEXT_LIMITS.objectives).map((o) => `${flat(o.title, 100)} (${o.state})`);
  return flat(
    [
      `${label}: ${d.name}`,
      `responsible for: ${d.responsibilities.trim().length > 0 ? flat(d.responsibilities, CONTEXT_LIMITS.responsibilities) : "(nothing written)"}`,
      manager,
      `people: ${members.length > 0 ? `${members.join(", ")}${more}` : "none"}`,
      `may read: ${access.length > 0 ? access.join(", ") : "no registered repository"}`,
      `work now: ${d.work.open} open mission(s); ${d.work.executing} of its people executing, ${d.work.waiting} waiting; ${d.work.reviews} review(s) it owes`,
      `last 30 days: ${performanceText(d.performance)}`,
      `objectives: ${objectives.length > 0 ? objectives.join(", ") : "none active"}`,
      `accepted records: ${d.records}`,
    ].join("; "),
    CONTEXT_LIMITS.departmentLine,
  );
}

function repositoryLine(label: string, r: RepositoryFact): string {
  return flat(`${label}: ${r.source} ${r.fullName}${r.defaultBranch !== null ? ` (default branch ${r.defaultBranch})` : ""} -- readable by ${r.readers.length > 0 ? r.readers.join(", ") : "no department"}; writable by ${r.writers.length > 0 ? r.writers.join(", ") : "no department"}`, CONTEXT_LIMITS.line);
}

function capacityLines(c: CapacityFact): string[] {
  const usable = c.connections.filter((x) => x.usable).map((x) => x.name);
  const not = c.connections.filter((x) => !x.usable).map((x) => x.name);
  return [
    flat(`Capacity now: ${c.running} of ${c.maxConcurrent} runs at once, ${c.waiting} waiting to start; CPU held ${c.cpu}; memory held ${c.memory}; ${c.reviews} review(s) owed (reviews start before new work)`, CONTEXT_LIMITS.line),
    flat(`AI connections: ${usable.length > 0 ? `${usable.join(", ")} usable` : "none usable"}${not.length > 0 ? `; ${not.join(", ")} not usable now` : ""}`, CONTEXT_LIMITS.line),
  ];
}

// The records within their bounds: the matches first, the latest after, and nothing past the byte budget.
function boundedRecords(records: readonly RecordFact[]): { lines: string[]; labels: ContextLabels["records"] } {
  const lines: string[] = [];
  const labels: ContextLabels["records"] = {};
  let bytes = 0;
  for (const r of records.slice(0, CONTEXT_LIMITS.records)) {
    const label = `R${lines.length + 1}`;
    const line = recordLine(label, r);
    if (bytes + line.length > CONTEXT_LIMITS.recordBytes) break;
    bytes += line.length;
    lines.push(line);
    labels[label] = { id: r.id, title: r.title, acceptedAt: r.acceptedAt };
  }
  return { lines, labels };
}

export function contextOf(f: ContextFacts): CeoContext {
  const records = boundedRecords(f.records);
  const missions = f.missions.slice(0, CONTEXT_LIMITS.missions);
  const departments = f.departments.slice(0, CONTEXT_LIMITS.departments);
  const repositories = f.repositories.slice(0, CONTEXT_LIMITS.repositories);
  const labels: ContextLabels = {
    records: records.labels,
    missions: Object.fromEntries(missions.map((m, i) => [`M${i + 1}`, { id: m.id, title: m.title, state: m.state }])),
    departments: Object.fromEntries(departments.map((d, i) => [`D${i + 1}`, { id: d.id, name: d.name }])),
    repositories: Object.fromEntries(repositories.map((r, i) => [`G${i + 1}`, { request: { source: r.source, id: r.externalId, branch: null }, fullName: r.fullName }])),
    work: {},
  };
  return {
    sections: {
      records: records.lines,
      missions: missions.map((m, i) => missionLine(`M${i + 1}`, m)),
      departments: departments.map((d, i) => departmentLine(`D${i + 1}`, d)),
      repositories: repositories.map((r, i) => repositoryLine(`G${i + 1}`, r)),
      capacity: capacityLines(f.capacity),
    },
    labels,
  };
}

// Words nobody finds a record by (English function words): the owner's other words find the records that answer it.
const STOP_WORDS = new Set(
  "the and for with what that this from have are was were you your our can will how why who about into has had not but all any its they them their there then than when where which would could should please also some been being does did just more most much very want need make give tell show let get got out use may might must each such only own same other over under again these those here both few nor too now".split(" "),
);

// The owner's words a record search uses: letters and digits only (nothing a query language reads as an operator), at
// least three long, each once, at most CONTEXT_LIMITS.words of them (or `limit`).
export function searchWords(asked: readonly string[], limit: number = CONTEXT_LIMITS.words): string[] {
  const out: string[] = [];
  for (const m of asked.join(" ").toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)) {
    const w = m[0];
    if (w.length < 3 || w.length > 40 || STOP_WORDS.has(w) || out.includes(w)) continue;
    out.push(w);
    if (out.length === limit) break;
  }
  return out;
}

// Those words as one text-search query: any of them, a word of four letters or more as a prefix too ("report" finds
// "reports"). Null: no word to search by.
export const tsQueryOf = (words: readonly string[]): string | null => (words.length === 0 ? null : words.map((w) => (w.length >= 4 ? `${w}:*` : w)).join(" | "));

export type LabelPrefix = "R" | "M" | "D" | "G" | "W";

// A label as the model may write it ("r1", "[R1]", " R1 "): the label, or null.
export function labelOf(v: unknown, prefix: LabelPrefix): string | null {
  if (typeof v !== "string") return null;
  const m = /^\s*\[?\s*([RMDGW])\s*(\d{1,3})\s*\]?\s*$/i.exec(v);
  return m !== null && (m[1] ?? "").toUpperCase() === prefix ? `${prefix}${Number(m[2])}` : null;
}

// A turn's label map as it was kept (anything else reads as none).
export function labelsOf(v: unknown): ContextLabels {
  const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
  if (!isRecord(v)) return NO_LABELS;
  const part = <T>(k: keyof ContextLabels): Record<string, T> => (isRecord(v[k]) ? (v[k] as Record<string, T>) : {});
  return { records: part("records"), missions: part("missions"), departments: part("departments"), repositories: part("repositories"), work: part("work") };
}
