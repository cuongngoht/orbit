// WHAT WAS SAID OF A RESULT WHEN IT WAS HANDED IN, AS ONE FILE SOMEBODY READS (pure): its summary -- and where its work had to show
// what it came to (0.9.1), how each thing that was asked for is said to be met and what is said to show that, where what it claims
// is from, and what it does not know.
import type { CriterionMet, HandoffAnswers } from "@orbit-web/contracts";

const MET: Record<CriterionMet, string> = { yes: "met", partly: "met in part", no: "not met", cannot: "one that cannot be met as things are" };
const part = (title: string, lines: readonly string[]): string => (lines.length === 0 ? "" : `\n## ${title}\n\n${lines.join("\n")}\n`);

export interface SaidOfIt {
  revision: number;
  summary: string;
  answers: HandoffAnswers | null;
  claims: readonly { text: string; from?: readonly string[] }[];
}

// `criteria`: what was asked for, in its order.
export function handInText({ revision, summary, answers, claims }: SaidOfIt, criteria: readonly string[]): string {
  const head = `# Hand-in summary (revision ${revision})\n\n${summary}\n`;
  if (answers === null) return head;
  const met = answers.criteria.map((a) => `${a.n}. ${criteria[a.n - 1] ?? ""}\n   Said to be ${MET[a.met]}: ${a.how}${a.shownBy.length === 0 ? "" : `\n   Shown by, as it says: ${a.shownBy.join(", ")}`}`);
  const from = claims.map((c) => `- ${c.text}${c.from === undefined || c.from.length === 0 ? "" : ` (from ${c.from.join(", ")})`}`);
  return `${head}${part("How it meets what was asked for", met)}${part("What it claims", from)}${part("What it does not know", answers.limits.map((l) => `- ${l}`))}`;
}
