// TRANSFERRED COMPANY RECORD HELPERS & MISSION GOAL BUILDER (Factory context, pure domain; ADR 0065 §6):
// Deterministic, bounded selection, deduplication, and goal composition for accepted Company Records explicitly
// linked into a Software Work Order. Pure functions only -- zero I/O, zero database or filesystem coupling.
import { WORKFORCE_LIMITS } from "@orbit-web/contracts";

export interface TransferredRecordSummary {
  readonly id: string;
  readonly handoffId?: string;
  readonly scope?: string;
  readonly title: string;
  readonly summary: string;
  readonly excerpt: string | null;
  readonly fileNames: readonly string[];
}

export interface DeduplicableRecordRow {
  readonly id: string;
  readonly handoffId: string;
  readonly scope: string;
}

export const MAX_TRANSFERRED_RECORDS = 10;
const MAX_SUMMARY_CHARS = 280;
const MAX_EXCERPT_CHARS = 220;
const MAX_SLUG_CHARS = 36;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Deduplicates, validates as UUIDs, and bounds transferred record ids to one shared limit
// so brief formatting and /input staging always agree on order and unitKey indices.
export function normalizeTransferredRecordIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const id = String(item).trim();
    if (!UUID_PATTERN.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= MAX_TRANSFERRED_RECORDS) break;
  }
  return out;
}

// Collapses duplicate records that point to the same accepted handoff (e.g. a department record + company record
// emitted for the exact same accepted hand-in), preferring scope="company" while preserving deterministic order.
export function selectUniqueTransferredRecords<T extends DeduplicableRecordRow>(
  orderedIds: readonly string[],
  rows: readonly T[],
): T[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const chosenByHandoff = new Map<string, { index: number; row: T }>();
  for (const id of orderedIds) {
    const row = byId.get(id);
    if (row === undefined) continue;
    const existing = chosenByHandoff.get(row.handoffId);
    if (existing === undefined) {
      chosenByHandoff.set(row.handoffId, { index: chosenByHandoff.size, row });
    } else if (existing.row.scope !== "company" && row.scope === "company") {
      chosenByHandoff.set(row.handoffId, { index: existing.index, row });
    }
  }
  return [...chosenByHandoff.values()]
    .sort((a, b) => a.index - b.index)
    .map((x) => x.row)
    .slice(0, MAX_TRANSFERRED_RECORDS);
}

const collapse = (text: string, limit: number): string => {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= limit ? clean : `${clean.slice(0, limit - 1)}…`;
};

// Produces a deterministic, filesystem-safe unitKey for staging `/input/record-<unitKey>-<file>`
// (never contains path separators, dots at start, or unbounded unicode).
export function recordUnitKeyOf(index: number, title: string): string {
  const ascii = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG_CHARS)
    .replace(/-+$/g, "");
  return ascii.length > 0 ? `r${index + 1}-${ascii}` : `r${index + 1}`;
}

// Formats a concise, bounded brief section pointing the Software Factory Engineer to the accepted Company Records
// whose full deliverable files are staged read-only in `/input/`.
export function formatTransferredRecordsBrief(
  records: readonly TransferredRecordSummary[],
  includeSummaries = true,
): string[] {
  if (records.length === 0) return [];
  const lines: string[] = [
    "",
    "Referenced Accepted Company Records (full specification & deliverable files are staged read-only in /input/ — read them thoroughly during DISCOVERY before designing):",
  ];
  for (const [idx, rec] of records.slice(0, MAX_TRANSFERRED_RECORDS).entries()) {
    const key = recordUnitKeyOf(idx, rec.title);
    const stagedList =
      rec.fileNames.length > 0
        ? rec.fileNames.map((f) => `/input/record-${key}-${f}`).join(", ")
        : `/input/record-${key}-summary.md`;
    lines.push(`- Record [${key}] "${collapse(rec.title, 140)}" (id ${rec.id}; staged: ${stagedList})`);
    if (!includeSummaries) continue;
    if (rec.summary.trim().length > 0) {
      lines.push(`  Summary: ${collapse(rec.summary, MAX_SUMMARY_CHARS)}`);
    } else if (rec.excerpt && rec.excerpt.trim().length > 0) {
      lines.push(`  Excerpt: ${collapse(rec.excerpt, MAX_EXCERPT_CHARS)}`);
    }
  }
  return lines;
}

export interface FactoryMissionGoalInput {
  readonly headerLines: readonly string[];
  readonly objective: string;
  readonly detailLines: readonly string[];
  readonly referencedRecords: readonly TransferredRecordSummary[];
  readonly lifecycleGuidance: readonly string[];
}

// Composes a Software Factory mission goal that ALWAYS satisfies WORKFORCE_LIMITS.goalLength (1..8000 chars)
// while preserving header, lifecycle guidance, and /input/ record file pointers (compacting inline summaries first,
// since full summaries and deliverable files are already staged read-only in `/input/`).
export function composeFactoryMissionGoal(
  input: FactoryMissionGoalInput,
  maxLength: number = WORKFORCE_LIMITS.goalLength,
): string {
  const assemble = (objective: string, detailLines: readonly string[], recordLines: readonly string[]): string =>
    [...input.headerLines, "", `Objective: ${objective}`, ...detailLines, ...recordLines, ...input.lifecycleGuidance].join("\n");

  const fullRecords = formatTransferredRecordsBrief(input.referencedRecords, true);
  const full = assemble(input.objective, input.detailLines, fullRecords);
  if (full.length <= maxLength) return full;

  const compactRecords = formatTransferredRecordsBrief(input.referencedRecords, false);
  const compact = assemble(input.objective, input.detailLines, compactRecords);
  if (compact.length <= maxLength) return compact;

  const minimalRecords =
    input.referencedRecords.length > 0
      ? ["", `Referenced Accepted Company Records (${input.referencedRecords.length}): full specs staged read-only in /input/record-*.`]
      : [];
  const minimal = assemble(input.objective, input.detailLines, minimalRecords);
  if (minimal.length <= maxLength) return minimal;

  const overhead = assemble("", [], minimalRecords).length;
  const available = Math.max(0, maxLength - overhead);
  const detailText = input.detailLines.join("\n");
  const objectiveBudget = Math.min(input.objective.length, Math.max(200, Math.floor(available * 0.55)));
  const boundedObjective = collapse(input.objective, Math.max(1, objectiveBudget));
  const remaining = Math.max(0, maxLength - assemble(boundedObjective, [], minimalRecords).length);
  const boundedDetails =
    remaining > 20 && detailText.length > 0
      ? [detailText.length <= remaining - 1 ? detailText : `${detailText.slice(0, Math.max(1, remaining - 2))}…`]
      : [];
  const finalGoal = assemble(boundedObjective, boundedDetails, minimalRecords);
  return finalGoal.length <= maxLength ? finalGoal : `${finalGoal.slice(0, maxLength - 1)}…`;
}
