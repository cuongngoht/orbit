// EMPLOYEE INTELLIGENCE (Orbit Web 0.8.2): what an employee's accepted work taught it, kept as its EXPERIENCE -- its own
// alone: no other employee, and not the CEO, finds it.
//
//   a NOTE        what an employee writes while it works, in its work tree's /work/.orbit/experience/<name>.md: a JSON
//                 header (its kind, title, summary, tags and the evidence it rests on), a line "---", then Markdown. A
//                 note is never seeded into a workspace or published with the work: Orbit Web TAKES it when the employee
//                 hands in, and from nowhere else.
//   EXPERIENCE    one note as taken with one hand-in, and how far it got:
//                   candidate    taken with a hand-in
//                   validated    its format held, and its evidence names what its employee was given
//                   invalid      they did not (each problem named)
//                   accepted     the hand-in it was taken with is the one accepted in a mission a person accepted
//                   discarded    it was not: another hand-in was accepted, or the work was cancelled or failed
//                   published    written into its employee's desk, outside the files its work starts from
//                   active       what its employee finds when it searches its experience
//                   quarantined  something it rests on is no longer its employee's to use, or a person set it aside
//                   retired      a newer note of its name replaced it, a person removed it, or its desk was deleted
//                 What it rests on is RECORDED, never declared: every grant its employee's attempts of that work used (a
//                 connector, a knowledge base, a mailbox, a share). A note says only what it is.
import type { Checked } from "./validate.js";

export const EXPERIENCE_KINDS = ["lesson", "procedure", "technique", "failure_pattern", "tool_improvement"] as const;
export type ExperienceKind = (typeof EXPERIENCE_KINDS)[number];

export const EXPERIENCE_STATES = ["candidate", "validated", "invalid", "accepted", "discarded", "published", "active", "quarantined", "retired"] as const;
export type ExperienceState = (typeof EXPERIENCE_STATES)[number];

export const EXPERIENCE_LIMITS = {
  // A note's file, whole; and how many one hand-in takes (the rest are named as left).
  fileBytes: 32 * 1024,
  notesPerHandIn: 20,
  titleLength: 120,
  summaryLength: 600,
  tags: 10,
  tagLength: 40,
  evidence: 10,
  bodyChars: 24_000,
} as const;

// Where notes are written, and the name of one: <name>.md, at the top of that directory.
export const EXPERIENCE_DIR = "/work/.orbit/experience";
export const EXPERIENCE_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const experienceNameOf = (fileName: string): string | null => {
  const m = /^([a-z0-9][a-z0-9-]{0,62})\.md$/.exec(fileName);
  return m === null ? null : (m[1] as string);
};

// What a note's evidence may name: a file handed to its employee's attempt (by its name under /input), or a hand-in of
// the work it was written in (by its revision).
// (a staged name: the allocator protocol's INPUT_NAME)
const INPUT_REF = /^input:(?:\/input\/)?([A-Za-z0-9][A-Za-z0-9._-]{0,127})$/;
const REVISION_REF = /^revision:([1-9][0-9]{0,5})$/;
export type EvidenceRef = { kind: "input"; name: string } | { kind: "revision"; revision: number };
export const evidenceRefOf = (v: string): EvidenceRef | null => {
  const input = INPUT_REF.exec(v);
  if (input !== null) return { kind: "input", name: input[1] as string };
  const revision = REVISION_REF.exec(v);
  return revision === null ? null : { kind: "revision", revision: Number(revision[1]) };
};
export const evidenceText = (r: EvidenceRef): string => (r.kind === "input" ? `input:${r.name}` : `revision:${r.revision}`);

export interface ExperienceNote {
  kind: ExperienceKind;
  title: string;
  summary: string;
  tags: string[];
  evidence: EvidenceRef[];
  body: string;
  // The whole note as it was read (its line ends LF, a byte-order mark aside): what is kept of it, and published.
  text: string;
}

const HEADER_KEYS = ["kind", "title", "summary", "tags", "evidence"] as const;
const TAG = /^[a-z0-9][a-z0-9-]{0,39}$/;
// eslint-disable-next-line no-control-regex -- control characters are what is refused
const LINE_UNSAFE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
// eslint-disable-next-line no-control-regex -- control characters are what is refused (a note keeps its lines and tabs)
const NOTE_UNSAFE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/;
// Text that reads one way and runs another: never in a note, which a later prompt may quote.
const BIDI = /[\u202a-\u202e\u2066-\u2069]/;
const SEPARATOR = /^---[ \t]*$/;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// What an employee wrote -- a value of a note, the name of a file of its folder -- as a problem names it: its JSON, cut
// short, every character outside printable ASCII escaped. No problem kept, logged or shown carries a control or
// direction character of a note's.
export function noteQuoted(v: unknown, max = 80): string {
  const json = JSON.stringify(v) ?? String(v);
  const cut = json.length > max ? `${json.slice(0, max)}...` : json;
  return cut.replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

// The note as it is kept, whole: a control character (a line end and a tab aside) or one that reverses or isolates text
// direction refuses it wherever it stands -- in a value JSON keeps only the last of, between the header's tokens, on the
// line ---, at either end of the text after it. Each is named at the first line holding it.
function unsafeLines(text: string): string[] {
  const lines = text.split("\n");
  const control = lines.findIndex((l) => NOTE_UNSAFE.test(l));
  const bidi = lines.findIndex((l) => BIDI.test(l));
  return [...(control < 0 ? [] : [`line ${control + 1} holds a control character (only line ends and tabs may be)`]), ...(bidi < 0 ? [] : [`line ${bidi + 1} holds a character that reverses or isolates text direction`])];
}

// The keys the header's JSON names at its top, as written -- JSON.parse keeps only the last of a key named twice, and a
// note is kept whole, so a value nothing checked would be kept with it. (Only text JSON.parse took is read here.)
function topKeysOf(json: string): string[] {
  const keys: string[] = [];
  let depth = 0;
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") depth--;
    else if (c === '"') {
      let j = i + 1;
      while (j < json.length && json[j] !== '"') j += json[j] === "\\" ? 2 : 1;
      let k = j + 1;
      while (json[k] === " " || json[k] === "\t" || json[k] === "\n" || json[k] === "\r") k++;
      if (depth === 1 && json[k] === ":") keys.push(JSON.parse(json.slice(i, j + 1)) as string);
      i = j;
    }
  }
  return keys;
}

function lineOf(v: unknown, field: string, max: number, errors: string[]): string {
  if (typeof v !== "string") {
    errors.push(`${field} must be text`);
    return "";
  }
  const t = v.trim();
  if (t.length === 0 || t.length > max) errors.push(`${field} must be 1 to ${max} characters`);
  else if (LINE_UNSAFE.test(t)) errors.push(`${field} must be one line of printable text`);
  else if (BIDI.test(t)) errors.push(`${field} holds a character that reverses or isolates text direction`);
  return t;
}

function listOf<T>(v: unknown, field: string, max: number, each: (s: string) => T | null, errors: string[]): T[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > max) {
    errors.push(`${field} must be a list of at most ${max}`);
    return [];
  }
  const out: T[] = [];
  const seen = new Set<string>();
  for (const x of v) {
    const found = typeof x === "string" ? each(x) : null;
    const key = JSON.stringify(found);
    if (found === null) errors.push(`${field}: ${noteQuoted(x)} is not one`);
    else if (seen.has(key)) errors.push(`${field}: ${noteQuoted(x)} is named twice`);
    else out.push(found);
    seen.add(key);
  }
  return out;
}

function headerOf(text: string, errors: string[]): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (isRecord(parsed)) return parsed;
  } catch {
    // said below
  }
  errors.push("the header must be one JSON object, followed by a line ---");
  return null;
}

// The text UTF-8 bytes spell -- null when they are not UTF-8: a byte no character starts with, a sequence cut short, a
// longer form of a shorter character, half of a surrogate pair, past U+10FFFF. A byte-order mark at the start is not
// text. (No TextDecoder here: the contracts are typed without a DOM or Node library.)
function utf8Text(bytes: Uint8Array): string | null {
  let out = "";
  let i = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  while (i < bytes.length) {
    const b = bytes[i] as number;
    const extra = b < 0x80 ? 0 : b >= 0xc2 && b <= 0xdf ? 1 : b >= 0xe0 && b <= 0xef ? 2 : b >= 0xf0 && b <= 0xf4 ? 3 : -1;
    if (extra < 0 || i + extra >= bytes.length) return null;
    let c = extra === 0 ? b : b & (0x3f >> extra);
    for (let k = 1; k <= extra; k++) {
      const x = bytes[i + k] as number;
      if ((x & 0xc0) !== 0x80) return null;
      c = (c << 6) | (x & 0x3f);
    }
    if ((extra === 2 && c < 0x800) || (extra === 3 && (c < 0x10000 || c > 0x10ffff)) || (c >= 0xd800 && c <= 0xdfff)) return null;
    out += String.fromCodePoint(c);
    i += extra + 1;
  }
  return out;
}

// A note's text split where its header ends -- at its first line --- -- into the header and the text after it (trimmed);
// null when no line --- follows a header.
function partsOf(text: string): { header: string; body: string } | null {
  const lines = text.split("\n");
  const end = lines.findIndex((l) => SEPARATOR.test(l));
  return end < 1 ? null : { header: lines.slice(0, end).join("\n"), body: lines.slice(end + 1).join("\n").trim() };
}

// The text of a note kept as it was read (ExperienceNote.text): what follows its header -- all of it, trimmed, were there
// no header.
export const noteBodyOf = (text: string): string => partsOf(text)?.body ?? text.trim();

// A note's file, as the employee wrote it: what it says -- or every reason it is refused. Its bytes are read as UTF-8
// (a byte-order mark aside); CRLF line ends are read as LF. What is checked is the text that is kept, whole.
export function readExperienceNote(bytes: Uint8Array): Checked<ExperienceNote> {
  if (bytes.length > EXPERIENCE_LIMITS.fileBytes) return { ok: false, errors: [`the note is larger than ${EXPERIENCE_LIMITS.fileBytes / 1024} KiB`] };
  const text = utf8Text(bytes)?.replace(/\r\n/g, "\n") ?? null;
  if (text === null) return { ok: false, errors: ["the note is not UTF-8 text"] };
  const unsafe = unsafeLines(text);
  if (unsafe.length > 0) return { ok: false, errors: unsafe };
  const parts = partsOf(text);
  if (parts === null) return { ok: false, errors: ["the note must start with its JSON header, then a line ---, then its text"] };
  const errors: string[] = [];
  const headerText = parts.header;
  const h = headerOf(headerText, errors);
  if (h === null) return { ok: false, errors };
  const named = topKeysOf(headerText);
  for (const k of new Set(named.filter((k, i) => named.indexOf(k) !== i))) errors.push(`the header names ${noteQuoted(k)} more than once`);
  for (const k of Object.keys(h)) if (!(HEADER_KEYS as readonly string[]).includes(k)) errors.push(`${noteQuoted(k)} is not a field of a note's header (${HEADER_KEYS.join(", ")})`);
  const kind = EXPERIENCE_KINDS.find((k) => k === h.kind);
  if (kind === undefined) errors.push(`kind must be one of ${EXPERIENCE_KINDS.join(", ")}`);
  const title = lineOf(h.title, "title", EXPERIENCE_LIMITS.titleLength, errors);
  const summary = lineOf(h.summary, "summary", EXPERIENCE_LIMITS.summaryLength, errors);
  const tags = listOf(h.tags, "tags", EXPERIENCE_LIMITS.tags, (s) => (TAG.test(s) ? s : null), errors);
  const evidence = listOf(h.evidence, "evidence", EXPERIENCE_LIMITS.evidence, evidenceRefOf, errors);
  const body = parts.body;
  if (body.length > EXPERIENCE_LIMITS.bodyChars) errors.push(`the text after --- must be at most ${EXPERIENCE_LIMITS.bodyChars} characters`);
  if (errors.length > 0 || kind === undefined) return { ok: false, errors };
  return { ok: true, value: { kind, title, summary, tags, evidence, body, text } };
}

// ---- what the owner reads and decides about an employee's experience (P6-4) -----------------------------------------

export const EXPERIENCE_KIND_TEXT: Record<ExperienceKind, string> = {
  lesson: "Lesson",
  procedure: "Procedure",
  technique: "Technique",
  failure_pattern: "Failure pattern",
  tool_improvement: "Tool improvement",
};

export const EXPERIENCE_STATE_TEXT: Record<ExperienceState, string> = {
  candidate: "Taken",
  validated: "Waiting for mission",
  invalid: "Invalid",
  accepted: "Queued to keep",
  discarded: "Discarded",
  published: "Publishing",
  active: "Active",
  quarantined: "Quarantined",
  retired: "Retired",
};

export interface ExperienceEvidenceEntry {
  ref: string;
  record: Record<string, unknown>;
}

export interface ExperienceSummary {
  id: string;
  employeeId: string;
  missionId: string;
  assignmentId: string;
  runId: string;
  revision: number;
  name: string;
  kind: ExperienceKind | null;
  title: string | null;
  summary: string | null;
  tags: string[];
  dependencies: string[];
  size: number;
  digest: string | null;
  state: ExperienceState;
  reason: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface ExperienceHistoryEntry {
  seq: number;
  state: ExperienceState;
  reason: string;
  actor: string;
  decisionId: string | null;
  at: string;
}

export interface ExperienceCounts {
  total: number;
  active: number;
  accepted: number;
  quarantined: number;
  retired: number;
  invalid: number;
  discarded: number;
  waiting: number;
}

export interface ExperiencePage {
  items: ExperienceSummary[];
  counts: ExperienceCounts;
  nextCursor: string | null;
}

export interface ExperienceDetail {
  experience: ExperienceSummary;
  content: string | null;
  body: string | null;
  evidence: ExperienceEvidenceEntry[];
  // What this note rests on that its employee is not let use right now.
  ungrantedDependencies: string[];
  history: ExperienceHistoryEntry[];
}

export const EXPERIENCE_REASON_MAX = 500;

export interface ExperienceActionRequest {
  reason: string;
}

export function checkExperienceAction(v: unknown): Checked<ExperienceActionRequest> {
  if (!isRecord(v)) return { ok: false, errors: ["body must be an object"] };
  const raw = v.reason;
  if (typeof raw !== "string") return { ok: false, errors: ["reason must be text"] };
  const reason = raw.trim();
  if (reason.length === 0 || reason.length > EXPERIENCE_REASON_MAX) return { ok: false, errors: [`reason must be 1 to ${EXPERIENCE_REASON_MAX} characters`] };
  if (LINE_UNSAFE.test(reason)) return { ok: false, errors: ["reason must be one line of printable text"] };
  if (BIDI.test(reason)) return { ok: false, errors: ["reason holds a character that reverses or isolates text direction"] };
  return { ok: true, value: { reason } };
}

