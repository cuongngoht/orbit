// WHAT A PROVIDER SENT A PERSON BACK WITH from a sign-in in their browser (a mailbox's, Microsoft's), as Orbit Web's
// callback page handed it on: the sign-in's state and its code, or the provider's own word for why there is none. Its
// description of an error is never passed on.
import type { Checked } from "./validate.js";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export const SIGN_IN_ANSWER_LIMITS = { state: 200, code: 4096, error: 100 } as const;

export type SignInAnswer = { state: string; code: string; error: null } | { state: string; code: null; error: string };

// A provider's own word for a sign-in that did not finish (`access_denied`, `consent_required`, …).
const PROVIDER_ERROR = /^[a-z][a-z0-9_]{0,99}$/;
// What a provider's code and Orbit Web's state are made of: URL-safe characters only.
const OPAQUE = /^[A-Za-z0-9._~*!$'()+,;=:@/?%-]+$/;

export function checkSignInAnswer(body: unknown): Checked<SignInAnswer> {
  if (!isRecord(body)) return { ok: false, errors: ["the body must be a JSON object"] };
  const errors = Object.keys(body).filter((k) => !["state", "code", "error"].includes(k)).map((k) => `${k} is not a field of this request`);
  const { state, code = null, error = null } = body;
  if (typeof state !== "string" || state.length === 0 || state.length > SIGN_IN_ANSWER_LIMITS.state || !OPAQUE.test(state)) errors.push("state must be the sign-in's state, as the provider sent it back");
  if ((code === null) === (error === null)) errors.push("give the provider's code, or the error it answered instead -- one of the two");
  if (code !== null && (typeof code !== "string" || code.length === 0 || code.length > SIGN_IN_ANSWER_LIMITS.code || !OPAQUE.test(code))) errors.push("code must be the code the provider sent back");
  if (error !== null && (typeof error !== "string" || !PROVIDER_ERROR.test(error))) errors.push("error must be the provider's own word for why the sign-in did not finish");
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: code !== null ? { state: state as string, code: code as string, error: null } : { state: state as string, code: null, error: error as string } };
}
