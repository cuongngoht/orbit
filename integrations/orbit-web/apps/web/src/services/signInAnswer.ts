// WHAT A PROVIDER SENT A PERSON BACK WITH from a sign-in in this browser, as Orbit Web's own page for it kept it
// (public/oauth/…/callback.js): for this tab alone, under the name the part of Orbit Web it is for looks under.
import type { SignInAnswer } from "@orbit-web/contracts";

// An answer to finish, one that cannot be finished (it names no sign-in, or says neither a code nor why there is none), or
// nothing.
export type KeptAnswer = { kind: "answer"; answer: SignInAnswer } | { kind: "unusable" } | null;

const isText = (v: unknown): v is string => typeof v === "string" && v.length > 0;

function answerOf(raw: string): KeptAnswer {
  let kept: unknown;
  try {
    kept = JSON.parse(raw);
  } catch {
    return { kind: "unusable" };
  }
  if (typeof kept !== "object" || kept === null) return { kind: "unusable" };
  const { state, code, error } = kept as Record<string, unknown>;
  if (!isText(state)) return { kind: "unusable" };
  if (isText(code)) return { kind: "answer", answer: { state, code, error: null } };
  if (isText(error)) return { kind: "answer", answer: { state, code: null, error } };
  return { kind: "unusable" };
}

// The answer waiting for this tab under that name, taken out of its storage as it is read -- so it is finished once, however
// often the page that reads it is drawn. A tab whose storage cannot be read has none.
export function takeKeptAnswer(key: string): KeptAnswer {
  try {
    const raw = window.sessionStorage.getItem(key);
    if (raw === null) return null;
    window.sessionStorage.removeItem(key);
    return answerOf(raw);
  } catch {
    return null;
  }
}
