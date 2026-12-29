// WHAT A CONVERSATION WITH THE CEO SAYS OF THE WORK IT LED TO (pure): the accepted records it cites, the missions it speaks
// of, what somebody asked for, and the criteria the CEO wrote down. Only what was said there: what nobody said is left for
// its owner to say. (0.9.0; until then an objective and a criterion were made up where there was none.)
import type { ExecutiveMessage, ExecutiveMissionLink } from "@orbit-web/contracts";

export interface ConversationTransferDraft {
  readonly missionIds: string[];
  readonly recordIds: string[];
  readonly recordTitles: string[];
  // (null: it cites records, and they say more of the work than any one message.)
  readonly objective: string | null;
  // One to a line.
  readonly criteria: string;
}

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

function askedFor(conversationTitle: string | null, messages: readonly ExecutiveMessage[]): string {
  const latestCeo = [...messages].reverse().find((m) => m.role === "ceo" && m.text.trim().length > 0);
  if (latestCeo?.proposal?.title) {
    return latestCeo.proposal.title.slice(0, MAX_OBJECTIVE_CHARS);
  }
  const latestOwner = [...messages].reverse().find((m) => m.role === "owner" && m.text.trim().length > 0);
  if (latestOwner) {
    return latestOwner.text.replace(/\s+/g, " ").trim().slice(0, MAX_OBJECTIVE_CHARS);
  }
  return (conversationTitle ?? "").trim().slice(0, MAX_OBJECTIVE_CHARS);
}

export function transferDraftOf(view: {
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
    objective: recordIds.length > 0 ? null : askedFor(view.conversation?.title ?? null, view.messages),
    criteria: criteria.join("\n"),
  };
}
