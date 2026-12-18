// PURE TRANSFER DRAFT EXTRACTION FROM CEO CONVERSATION (Executive, pure UI domain):
// Derives pre-filled Software Factory transfer provenance (cited accepted records, source missions, concise objective,
// and AC-1..AC-N acceptance criteria) from a CEO conversation without side effects or network calls.
import type { ExecutiveMessage, ExecutiveMissionLink } from "@orbit-web/contracts";

export interface ConversationTransferDraft {
  readonly missionIds: string[];
  readonly recordIds: string[];
  readonly recordTitles: string[];
  readonly initialObjective: string;
  readonly initialCriteria: string;
}

const DEFAULT_CRITERIA = "Independently verified against pinned acceptance criteria";
const MAX_ITEMS = 40;
const MAX_OBJECTIVE_CHARS = 500;
const MAX_CRITERIA_LINES = 12;

const cleanLine = (line: string): string =>
  line
    .replace(/^\s*(?:#+\s*|[-*•]+\s*|\d+[.)]\s*)+/, "")
    .replace(/\*\*/g, "")
    .replace(/`/g, "")
    .replace(/\s+/g, " ")
    .trim();

function extractAcLines(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const trimmed = raw.trim();
    const tableMatch = /^\|\s*(?:`|\*\*)?(AC-\d+)(?:`|\*\*)?\s*\|\s*([^|]+)\|/i.exec(trimmed);
    const cleaned = cleanLine(raw);
    const lineMatch = /^(AC-\d+)(?:\s*\([^)]{1,80}\))?\s*[:–—-]\s*(.+)$/i.exec(cleaned);
    const desc = (tableMatch !== null ? cleanLine(tableMatch[2] ?? "") : lineMatch !== null ? (lineMatch[2] ?? "").trim() : "").trim();
    if (desc.length < 6) continue;
    const key = desc.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(desc.slice(0, 300));
    if (out.length >= MAX_CRITERIA_LINES) break;
  }
  return out;
}

function summarizeObjective(conversationTitle: string | null, recordTitles: readonly string[], messages: readonly ExecutiveMessage[]): string {
  const latestCeo = [...messages].reverse().find((m) => m.role === "ceo" && m.text.trim().length > 0);
  if (recordTitles.length > 0) {
    const first = recordTitles[0]!;
    const suffix = recordTitles.length > 1 ? ` (+${recordTitles.length - 1} cited record(s))` : "";
    return `Implement verified feature from accepted record "${first}"${suffix} and open a Pull Request for review.`.slice(0, MAX_OBJECTIVE_CHARS);
  }
  if (latestCeo?.proposal?.title) {
    return latestCeo.proposal.title.slice(0, MAX_OBJECTIVE_CHARS);
  }
  const latestOwner = [...messages].reverse().find((m) => m.role === "owner" && m.text.trim().length > 0);
  if (latestOwner) {
    return latestOwner.text.replace(/\s+/g, " ").trim().slice(0, MAX_OBJECTIVE_CHARS);
  }
  return (conversationTitle ?? "").trim().slice(0, MAX_OBJECTIVE_CHARS);
}

export function extractTransferDraftFromConversation(view: {
  conversation?: { title?: string | null } | null;
  links: readonly ExecutiveMissionLink[];
  messages: readonly ExecutiveMessage[];
}): ConversationTransferDraft {
  const missions = new Set<string>(view.links.map((l) => l.missionId));
  const recordOrder: string[] = [];
  const recordTitlesById = new Map<string, string>();
  for (const m of view.messages) {
    for (const ref of m.intent?.missions ?? []) missions.add(ref.id);
    for (const rec of m.intent?.records ?? []) {
      if (!recordTitlesById.has(rec.id)) {
        recordOrder.push(rec.id);
        recordTitlesById.set(rec.id, rec.title);
      }
    }
  }
  const recordIds = recordOrder.slice(0, MAX_ITEMS);
  const recordTitles = recordIds.map((id) => recordTitlesById.get(id) ?? id);

  // Extract explicit AC-1..AC-N lines from the newest CEO message first, falling back to proposal criteria.
  const ceoMessages = [...view.messages].reverse().filter((m) => m.role === "ceo");
  let criteria: string[] = [];
  for (const msg of ceoMessages) {
    const found = extractAcLines(msg.text);
    if (found.length > 0) {
      criteria = found;
      break;
    }
    if (msg.proposal && msg.proposal.acceptanceCriteria.length > 0) {
      criteria = msg.proposal.acceptanceCriteria.slice(0, MAX_CRITERIA_LINES);
      break;
    }
  }

  return {
    missionIds: [...missions].slice(0, MAX_ITEMS),
    recordIds,
    recordTitles,
    initialObjective: summarizeObjective(view.conversation?.title ?? null, recordTitles, view.messages),
    initialCriteria: criteria.length > 0 ? criteria.join("\n") : DEFAULT_CRITERIA,
  };
}
