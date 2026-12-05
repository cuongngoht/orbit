// WHAT AN EMPLOYEE RECALLS, AS IT ASKS AND AS IT IS ANSWERED (Employee intelligence, 0.8.2). It searches the notes it
// keeps by WORDS -- letters, marks and digits only, lowercased, each matched as the start of a word -- so nothing it sends
// is ever a search operator; and it is answered with each note found, best first: what the note is, then its text after
// its header, cut to a size, the whole within an answer's size, and what was left out said. A note is searched by its
// words read by the SAME rule (wordsIn), and both the search and what a note is searched by are handed to PostgreSQL
// as words already read -- never to its own parser, which keeps a path or a file name as one word and lowercases a
// letter its own way.
import { noteBodyOf } from "@orbit-web/contracts";

// answerBytes: the whole answer, fenced; frameBytes of it are kept for its first line, what it says was left out and the
// fence, so the notes are given at most the rest. A note kept is at most 32 KiB, so one always fits.
export const RECALL_LIMITS = { queryChars: 200, words: 12, wordChars: 40, defaultLimit: 3, maxLimit: 5, noteChars: 12_000, answerBytes: 48 * 1024, frameBytes: 1024 } as const;

export interface RecallAsk {
  words: string[];
  limit: number;
}

export interface Recalled {
  name: string;
  kind: string;
  title: string;
  summary: string;
  tags: readonly string[];
  // When it was kept (became active).
  keptAt: string;
  // The note as it was kept: its JSON header, a line ---, then its text.
  content: string;
}

const WORD = /[\p{L}\p{M}\p{N}]+/gu;
const bytesOf = (s: string): number => new TextEncoder().encode(s).length;
// As PostgreSQL keeps a text search vector: a word's position is at most 16,383, and a word holds at most 256.
const MAX_POSITION = 16_383;
const MAX_POSITIONS = 256;

// A text's words, as a query's and a kept note's are both read: runs of letters, marks and digits, composed and
// lowercased, each at most 40 characters (what a longer one holds past them is not read).
export function wordsIn(text: string): string[] {
  return (text.normalize("NFC").toLowerCase().match(WORD) ?? []).map((w) => [...w].slice(0, RECALL_LIMITS.wordChars).join(""));
}

// The words of a query: at most 12, each once.
export function wordsOf(query: string): string[] {
  return [...new Set(wordsIn(query))].slice(0, RECALL_LIMITS.words);
}

// What experience_search was asked, or why it cannot be asked so.
export function recallAskOf(args: Record<string, unknown>): RecallAsk | { problem: string } {
  const q = args.query;
  if (typeof q !== "string" || q.trim() === "" || [...q].length > RECALL_LIMITS.queryChars) return { problem: `query is the words to look for: 1 to ${RECALL_LIMITS.queryChars} characters.` };
  const l = args.limit ?? RECALL_LIMITS.defaultLimit;
  if (typeof l !== "number" || !Number.isInteger(l) || l < 1 || l > RECALL_LIMITS.maxLimit) return { problem: `limit is how many notes at most: a whole number from 1 to ${RECALL_LIMITS.maxLimit}.` };
  const words = wordsOf(q);
  if (words.length === 0) return { problem: "query names no word to look for (a word is letters or digits)." };
  return { words, limit: l };
}

// The search the words make: any of them, each as the start of a word -- a text search query of those words as they
// are, read by no parser (cast with ::tsquery): each is quoted, and holds only letters, marks and digits.
export const tsqueryOf = (words: readonly string[]): string => words.map((w) => `'${w}':*`).join(" | ");

// What a note is searched by, as it is taken: each of its words where it stands -- its title's weighed A, its summary's
// and tags' B, its text's after its header D -- as a text search vector read by no parser (cast with ::tsvector).
export function searchVectorOf(note: { title: string | null; summary: string | null; tags: readonly string[]; content: string | null }): string {
  const at = new Map<string, Set<string>>();
  let position = 0;
  const add = (text: string, weight: "A" | "B" | "D"): void => {
    for (const w of wordsIn(text)) {
      position += 1;
      const held = at.get(w) ?? new Set<string>();
      if (held.size < MAX_POSITIONS) held.add(`${Math.min(position, MAX_POSITION)}${weight}`);
      at.set(w, held);
    }
  };
  add(note.title ?? "", "A");
  add([note.summary ?? "", ...note.tags].join(" "), "B");
  add(note.content === null ? "" : noteBodyOf(note.content), "D");
  return [...at].map(([w, held]) => `'${w}':${[...held].join(",")}`).join(" ");
}

function cut(text: string, chars: number): string {
  const points = [...text];
  return points.length <= chars ? text : `${points.slice(0, chars).join("")}\n(cut: the note's text is longer than ${chars.toLocaleString("en-US")} characters)`;
}

const noteText = (n: Recalled, i: number): string =>
  [`${i}. "${n.title}" -- a ${n.kind.replace(/_/g, " ")} you keep as ${n.name}, kept ${n.keptAt.slice(0, 10)}`, `Summary: ${n.summary}`, ...(n.tags.length > 0 ? [`Tags: ${n.tags.join(", ")}`] : []), cut(noteBodyOf(n.content), RECALL_LIMITS.noteChars)].join("\n");

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);

// The answer: the notes found, best first, as many as an answer holds -- and how many it shows (the first `shown`), so
// what those rest on is told as used. `notRecalled`: notes that matched but are no longer recalled (quarantined as it
// was asked).
export function recallAnswer(found: readonly Recalled[], notRecalled: number): { text: string; shown: number } {
  const parts: string[] = [];
  let bytes = 0;
  for (const n of found) {
    const part = noteText(n, parts.length + 1);
    if (bytes + bytesOf(part) + 2 > RECALL_LIMITS.answerBytes - RECALL_LIMITS.frameBytes) break;
    parts.push(part);
    bytes += bytesOf(part) + 2;
  }
  const unshown = found.length - parts.length;
  const lead = parts.length === 0 ? "None of your kept notes that match could be given back." : `Your kept notes that match, best first (${parts.length}):`;
  const tail = [
    ...(unshown > 0 ? [`${unshown} more matching ${plural(unshown, "note did", "notes did")} not fit in one answer (at most ${RECALL_LIMITS.answerBytes / 1024} KiB): ask for fewer at once, or with other words.`] : []),
    ...(notRecalled > 0 ? [`${notRecalled} matching ${plural(notRecalled, "note is", "notes are")} no longer recalled (${plural(notRecalled, "its file in your desk was not what you kept, or it rests on", "their files in your desk were not what you kept, or they rest on")} what you are no longer let use): left out.`] : []),
  ];
  return { text: [lead, ...parts, ...tail].join("\n\n"), shown: parts.length };
}
