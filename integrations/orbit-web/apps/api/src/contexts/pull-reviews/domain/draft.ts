// A DRAFT HELD TO THE CHANGE (pure). It is taken whole or not at all: every finding names a file and a line the change shows,
// and keeps that line as the change has it. What does not is said, so whoever wrote it can put it right. What matters most of
// it stands first.
import { checkReviewDraft, REVIEW_DRAFT_FILE, REVIEW_SEVERITIES, type HeldDraft, type ReviewFinding } from "@orbit-web/contracts";
import type { ShownChange } from "./change.js";

// How much of a line is kept beside a finding, and how many wrong things are named at once.
const CODE = 400;
const NAMED = 5;

// eslint-disable-next-line no-control-regex -- control characters are what is taken out
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/g;

export type Held = { ok: true; draft: HeldDraft } | { ok: false; problems: string[] };

const named = (problems: readonly string[]): string[] => [...problems.slice(0, NAMED), ...(problems.length > NAMED ? [`and ${problems.length - NAMED} more`] : [])];

function wrongOf(f: ReviewFinding, i: number, change: ShownChange): string | null {
  const at = `findings[${i}]`;
  if (!change.has(f.file)) return `${at}: ${JSON.stringify(f.file.slice(0, 200))} is no file of this change`;
  if (change.line(f.file, f.side, f.line) !== null) return null;
  const shown = change.ranges(f.file, f.side);
  const which = f.side === "new" ? "as the change leaves it" : "as it was";
  return `${at}: line ${f.line} of ${f.file} (${which}) is not shown by the change: ${shown === "" ? "it shows none there" : `it shows ${shown.length > 200 ? `${shown.slice(0, 200)}…` : shown}`}`;
}

export function heldTo(change: ShownChange, text: string): Held {
  let written: unknown;
  try {
    written = JSON.parse(text);
  } catch {
    return { ok: false, problems: [`${REVIEW_DRAFT_FILE} is not JSON`] };
  }
  const checked = checkReviewDraft(written);
  if (!checked.ok) return { ok: false, problems: named(checked.errors) };
  const wrong = checked.value.findings.flatMap((f, i) => wrongOf(f, i, change) ?? []);
  if (wrong.length > 0) return { ok: false, problems: named(wrong) };
  const codeOf = (f: ReviewFinding): string => (change.line(f.file, f.side, f.line) as string).replace(CONTROL, "").slice(0, CODE).replace(/[\ud800-\udbff]$/, "");
  const weight = (f: ReviewFinding): number => REVIEW_SEVERITIES.indexOf(f.severity);
  return { ok: true, draft: { ...checked.value, findings: checked.value.findings.map((f) => ({ ...f, code: codeOf(f) })).sort((a, b) => weight(a) - weight(b)) } };
}
