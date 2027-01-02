// WHAT AN EMPLOYEE'S AI ANSWERS WHEN IT READS SOMEBODY'S WORDS (0.9.1, ADR 0069; pure): one block with one JSON object, and nothing
// that is none of that is made into anything. What is in it is kept as it was written -- cleaned of what no page and no database
// takes -- and is read anew whenever the draft is looked at (drafting.ts), among what is there then.
import type { Json } from "./drafting.js";

export const DRAFT_BLOCK = "orbit-responsibility";
// How long its AI may take, in minutes: it has no tool, and somebody waits.
export const DRAFT_MINUTES = 5;
const FENCE = /```orbit-responsibility[ \t]*\r?\n([\s\S]*?)```/g;
const ROOM = { answer: 32_000, deep: 8, each: 200, text: 8_000 } as const;

export type DraftAnswer = { ok: true; said: Json } | { ok: false; why: string };

export function readDraft(answer: string): DraftAnswer {
  const blocks = [...answer.matchAll(FENCE)];
  if (blocks.length !== 1) return { ok: false, why: blocks.length === 0 ? "it answered with no such block" : "it answered with more than one block" };
  const text = blocks[0]?.[1] ?? "";
  if (text.length > ROOM.answer) return { ok: false, why: "its answer is longer than an answer may be" };
  const v = parsed(text);
  return v === null ? { ok: false, why: "its answer is no JSON object" } : { ok: true, said: v };
}

function parsed(text: string): Json | null {
  try {
    const v = cleaned(JSON.parse(text), 0);
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : null;
  } catch {
    return null;
  }
}

// eslint-disable-next-line no-control-regex -- finding control characters is the point
const UNSHOWABLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]/g;
// Half of a character that is written in two.
const HALF = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const textOf = (s: string): string => s.slice(0, ROOM.text).replace(UNSHOWABLE, " ").replace(HALF, "\ufffd");

// (What is deeper, or more, than anything it was asked for is left out.)
function cleaned(v: unknown, deep: number): unknown {
  if (typeof v === "string") return textOf(v);
  if (typeof v !== "object" || v === null) return v;
  if (deep >= ROOM.deep) return null;
  if (Array.isArray(v)) return v.slice(0, ROOM.each).map((x) => cleaned(x, deep + 1));
  return Object.fromEntries(Object.entries(v).slice(0, ROOM.each).map(([k, x]) => [textOf(k), cleaned(x, deep + 1)]));
}
