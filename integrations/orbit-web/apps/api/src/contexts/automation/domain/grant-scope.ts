// WHAT AN AUTOMATION GRANT LETS AUTOMATION START (pure): whether its scope covers a source, a template and the department
// the work would be started in, and which of its limits what it has started has reached. A rule is held to it when the
// owner writes the rule, a simulation shows it, and a dispatch is held to it again when an event comes -- the same words
// each time.
import type { AutomationGrantLimits, AutomationGrantScope } from "@orbit-web/contracts";

export type GrantGap = "source" | "template" | "department";

// What the scope leaves out of `ask` (empty: it covers it). Work for no department -- the CEO's, an employee in none -- is
// never covered: automation starts work in departments only.
export function grantGaps(scope: AutomationGrantScope, ask: { sourceId: string; templateId: string; departmentId: string | null }): GrantGap[] {
  const gaps: GrantGap[] = [];
  if (!scope.sourceIds.includes(ask.sourceId)) gaps.push("source");
  if (!scope.templateIds.includes(ask.templateId)) gaps.push("template");
  if (ask.departmentId === null || !scope.departmentIds.includes(ask.departmentId)) gaps.push("department");
  return gaps;
}

const GAP_WORDS: Record<GrantGap, string> = { source: "its event source", template: "its mission template", department: "the department its mission would be started in" };

export const gapWords = (gaps: readonly GrantGap[]): string => gaps.map((g) => GAP_WORDS[g]).join(", ");

export interface GrantUsageNow {
  lastHour: number;
  lastDay: number;
  open: number;
}

export type GrantLimit = keyof AutomationGrantLimits;

// The first limit what the grant has started has reached (null: none -- one more may start).
export function limitReached(limits: AutomationGrantLimits, usage: GrantUsageNow): GrantLimit | null {
  if (limits.missionsPerHour !== null && usage.lastHour >= limits.missionsPerHour) return "missionsPerHour";
  if (limits.missionsPerDay !== null && usage.lastDay >= limits.missionsPerDay) return "missionsPerDay";
  if (limits.openMissions !== null && usage.open >= limits.openMissions) return "openMissions";
  return null;
}

// The limit in words: "the grant's 5 missions an hour have started", "the grant's 1 mission is open at once".
export function limitWords(limit: GrantLimit, limits: AutomationGrantLimits): string {
  const n = limits[limit] ?? 0;
  const missions = n === 1 ? `${n} mission` : `${n} missions`;
  if (limit === "missionsPerHour") return `the grant's ${missions} an hour ${n === 1 ? "has" : "have"} started`;
  if (limit === "missionsPerDay") return `the grant's ${missions} a day ${n === 1 ? "has" : "have"} started`;
  return `the grant's ${missions} ${n === 1 ? "is" : "are"} open at once`;
}
