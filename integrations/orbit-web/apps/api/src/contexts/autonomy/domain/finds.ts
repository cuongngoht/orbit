// WHAT CAN BE FOUND AT ALL, AND WHAT IS SAID OF IT (pure): which kinds of things each source tells of, and of each kind which
// of the fields a condition may ask about. It tells a responsibility that has found nothing yet from one that never will: one
// that looks for bugs on GitHub, where everything is an issue; one that asks for a label, of what Orbit Today knows, which
// knows no labels.
import {
  aboutWhat, FINDING_FIELDS, heardFrom, STANDING_ABOUT, STANDING_FROM, WEBHOOK_FIELD_PREFIX, WORK_TYPES,
  type ConditionGroup, type ConditionNode, type FindingField, type FindingOrigin, type RepositorySource, type ResponsibilityDocument, type ResponsibilityTrigger, type WorkType,
} from "@orbit-web/contracts";

// A source as it finds: of Orbit Today, at whose repositories it is kept to.
export interface Finder {
  origin: FindingOrigin;
  at: readonly RepositorySource[];
}

type Said = readonly FindingField[];
// (How long it has stood so, how often, and when it is due come from the condition it is held against.)
const ALWAYS: Said = ["title", "type", "hours", "times", "dueInDays"];
const WORK: Said = ["state", "open", "assignees", "author"];
const PULL: Said = [...WORK, "repository", "base", "draft", "fork"];
const RAN: Said = ["check", "conclusion", "repository", "branch"];
const OF_ORBIT: Said = ["state", "priority", "employee", "department"];

type Finds = Partial<Record<WorkType, Said>>;
const each = (types: readonly WorkType[], said: Said): Finds => Object.fromEntries(types.map((t) => [t, said]));
const WORK_ITEMS = ["bug", "issue", "task", "user_story"] as const;

const AT_PROVIDER: Record<RepositorySource, Finds> = {
  github: { issue: [...WORK, "labels", "repository"], pull_request: [...PULL, "labels", "branch"], check: [...RAN, "fork"] },
  azure: { ...each(WORK_ITEMS, [...WORK, "labels", "project", "priority", "severity"]), pull_request: [...PULL, "labels", "branch", "project"], check: [...RAN, "project"] },
};
const ON_TODAY: Record<RepositorySource, Finds> = {
  github: { issue: [...WORK, "repository"], pull_request: PULL },
  azure: { ...each(WORK_ITEMS, [...WORK, "project"]), pull_request: [...PULL, "project"] },
};
const ELSEWHERE: Record<Exclude<FindingOrigin, "github" | "azure_devops" | "today">, Finds> = {
  email: { mail: ["sender"] },
  microsoft_teams: { message: ["sender", "conversation"] },
  generic_webhook: { webhook: [] },
  orbit: each(["mission", "result", "question", "approval", "requirement", "objective", "problem", "check"], OF_ORBIT),
};

function findsOf({ origin, at }: Finder): Finds[] {
  if (origin === "today") return at.map((p) => ON_TODAY[p]);
  return [origin === "github" ? AT_PROVIDER.github : origin === "azure_devops" ? AT_PROVIDER.azure : ELSEWHERE[origin]];
}

// Which kinds of things a trigger waits for, of those a source can tell it (a time, and a person: whatever there is).
function waitedFor(t: ResponsibilityTrigger, from: FindingOrigin): readonly WorkType[] {
  if (t.kind === "event") return t.events.filter((e) => heardFrom(e).includes(from)).flatMap((e) => aboutWhat(e));
  if (t.kind === "condition") return STANDING_FROM[t.condition.kind].includes(from) ? STANDING_ABOUT[t.condition.kind] : [];
  return WORK_TYPES;
}

// Each kind it could find there, and what is said of it. (null: one of Orbit Web's own counts, which is of no kind.)
function couldFind(t: ResponsibilityTrigger, by: readonly Finder[]): [WorkType | null, Said][] {
  if (t.kind === "condition" && t.condition.kind === "threshold") return by.some((f) => f.origin === "orbit") ? [[null, []]] : [];
  return by.flatMap((f) => {
    const waited = waitedFor(t, f.origin);
    return findsOf(f).flatMap((finds) => Object.entries(finds) as [WorkType, Said][]).filter(([type]) => waited.includes(type));
  });
}

// ---- what never comes of it ----------------------------------------------------------------------------------------------------

// The first field a group asks for that nothing ever says, so that it never holds (null: it may hold).
function neverSaid(n: ConditionNode, says: (field: string) => boolean): string | null {
  if ("field" in n) return (n.op === "exists" && n.value === false) || says(n.field) ? null : n.field;
  const fields = ("all" in n ? n.all : n.any).map((x) => neverSaid(x, says));
  const never = fields.filter((f): f is string => f !== null);
  return ("all" in n ? never.length > 0 : never.length > 0 && never.length === fields.length) ? (never[0] as string) : null;
}

export type Never = { of: "types"; types: WorkType[] } | { of: "field"; field: string };

// Why nothing its sources tell of could ever be its business (null: something could; or it looks for nothing).
export function neverFinds(d: Pick<ResponsibilityDocument, "trigger" | "workTypes" | "conditions">, by: readonly Finder[]): Never | null {
  const all = couldFind(d.trigger, by);
  const own = all.filter(([t]) => d.workTypes.length === 0 || (t !== null && d.workTypes.includes(t)));
  // (None of its sources can tell of its trigger at all: that is said as what it is.)
  if (all.length === 0) return null;
  if (own.length === 0) return { of: "types", types: d.workTypes };
  const said = new Set<string>([...ALWAYS, ...own.flatMap(([, fields]) => fields)]);
  const sent = by.some((f) => f.origin === "generic_webhook");
  const field = neverSaid(d.conditions as ConditionGroup, (f) => said.has(f) || (sent && f.startsWith(WEBHOOK_FIELD_PREFIX)) || !(f in FINDING_FIELDS || f.startsWith(WEBHOOK_FIELD_PREFIX)));
  return field === null ? null : { of: "field", field };
}
