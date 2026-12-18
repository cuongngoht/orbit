// TRANSFERRED COMPANY RECORD HELPERS (Factory context, pure domain; ADR 0065 §6):
// Deterministic, bounded formatting for accepted Company Records explicitly linked into a Software Work Order.
// Pure functions only -- zero I/O, zero database or filesystem coupling.

export interface TransferredRecordSummary {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly excerpt: string | null;
  readonly fileNames: readonly string[];
}

export const MAX_TRANSFERRED_RECORDS = 10;
const MAX_SUMMARY_CHARS = 900;
const MAX_EXCERPT_CHARS = 600;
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
export function formatTransferredRecordsBrief(records: readonly TransferredRecordSummary[]): string[] {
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
    lines.push(`- Record [${key}] "${collapse(rec.title, 160)}" (id ${rec.id}; staged: ${stagedList})`);
    if (rec.summary.trim().length > 0) {
      lines.push(`  Summary: ${collapse(rec.summary, MAX_SUMMARY_CHARS)}`);
    } else if (rec.excerpt && rec.excerpt.trim().length > 0) {
      lines.push(`  Excerpt: ${collapse(rec.excerpt, MAX_EXCERPT_CHARS)}`);
    }
  }
  return lines;
}
