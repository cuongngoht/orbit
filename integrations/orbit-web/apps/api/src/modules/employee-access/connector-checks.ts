// WHAT RAN, AS AN EMPLOYEE READS IT (pure, 0.9.1, ADR 0069): each check of a commit or each run of a pipeline with how it ended,
// and of each that failed which step did, what it said, and the end of what it wrote.
import type { ReadPart } from "../../contexts/automation/domain/run-failure.js";
import type { AzureBuild } from "../../infra/providers/azure-checks.api.js";

export interface ChecksTold {
  name: string;
  stands: string;
  url: string | null;
  // What of it failed (none: nothing did, or nobody can say).
  failed: readonly ReadPart[];
}

// How many lines of each log go along.
const LINES = 80;

const partText = (p: ReadPart): string[] => [
  `  ${p.job}${p.step === null ? "" : ` › ${p.step}`}`,
  ...p.says.map((s) => `    ! ${s}`),
  ...(p.end.length === 0 ? [] : [`    the end of its log${p.end.length > LINES ? ` (the last ${LINES} lines)` : ""}:`, ...p.end.slice(-LINES).map((l) => `      ${l}`)]),
];

export function checksText(checks: readonly ChecksTold[]): string {
  if (checks.length === 0) return "Nothing ran on it.";
  return checks.map((c) => [`${c.name}: ${c.stands}${c.url === null ? "" : ` (${c.url})`}`, ...c.failed.flatMap(partText)].join("\n")).join("\n");
}

export const buildText = (b: AzureBuild, failed: readonly ReadPart[]): string =>
  [`${b.pipelineName ?? `Pipeline ${b.pipelineId}`}: ${b.result ?? b.status} (run ${b.id}, ${b.ref ?? "no branch"} at ${b.commit ?? "no commit yet"}, started by ${b.reason})`, ...failed.flatMap(partText)].join("\n");
