// WHAT A PROVIDER'S REFUSAL MEANS to whoever asked: about one scope (said beside it, the others go on), about the sign-in
// itself (thrown: the connection's own trouble), and as the answer a person's request gets.
import type { TodayTrouble } from "@orbit-web/contracts";
import { ProviderError, type ProviderProblem } from "../../../infra/providers/transport.js";
import { conflictWith, DomainError, limited, refused, unprocessable } from "../../shared/domain.js";

// What of a failure is the whole sign-in's: nothing else asked with it would fare better.
const OF_THE_SIGN_IN: readonly ProviderProblem[] = ["unauthorized", "rate_limited", "stopped"];

export const ofTheSignIn = (err: unknown): err is ProviderError => err instanceof ProviderError && OF_THE_SIGN_IN.includes(err.problem);

const CODES: Record<ProviderProblem, string> = {
  unauthorized: "sign_in_ended",
  forbidden: "access_refused",
  not_found: "not_found",
  rate_limited: "rate_limited",
  unavailable: "provider_unavailable",
  invalid_answer: "provider_answer",
  refused: "provider_refused",
  stopped: "stopped",
};

// What a page shows beside something else is a whole sentence.
const sentence = (s: string): string => (/[.!?\u2026]$/.test(s) ? s : `${s}.`);

export const troubleOf = (err: ProviderError): TodayTrouble => ({ code: err.hint ?? CODES[err.problem], message: sentence(err.message) });

// One scope's own refusal. Anything that is not only about it is thrown on.
export function refusalOf(err: unknown): TodayTrouble {
  if (!(err instanceof ProviderError) || ofTheSignIn(err)) throw err;
  return troubleOf(err);
}

// Whether a refusal says this identity cannot read the scope (and not that the provider could not say).
export const isAccessLost = (why: TodayTrouble): boolean => ["not_found", "access_refused", "sso_required", "organization_tenant", "scope_moved", "not_a_name"].includes(why.code);

// One scope's refusal as the answer to whoever asked about that one alone.
export const asScopeError = (why: TodayTrouble): DomainError => (isAccessLost(why) ? refused("provider_forbidden", why.message, { reason: why.code }) : new DomainError("unavailable", "provider_unavailable", why.message));

const seconds = (ms: number | null): number | null => (ms === null ? null : Math.max(1, Math.ceil(ms / 1000)));

// A provider's failure as the person who asked is answered.
export function asRequestError(err: unknown): unknown {
  if (!(err instanceof ProviderError)) return err;
  const { problem, message } = err;
  if (problem === "unauthorized") return conflictWith("connection_reauth_required", `${message}: sign in again.`);
  if (problem === "rate_limited") return limited("provider_throttled", `${message}: try again later.`, seconds(err.retryAfterMs));
  if (problem === "forbidden" || problem === "not_found") return refused("provider_forbidden", sentence(message), { reason: troubleOf(err).code });
  if (problem === "refused") return unprocessable("provider_refused", sentence(message));
  // A person's request is stopped by one thing only: the sign-in it used is no longer the account's (ConnectionAccess).
  if (problem === "stopped") return conflictWith("connection_changed", "This connection ended, or was signed in to again, while it was being read. Nothing was changed: reload and try again.");
  return new DomainError("unavailable", "provider_unavailable", sentence(message));
}

// Works through a list with at most `width` under way at once; the first thrown failure ends it, once those under way
// have ended.
export async function inParallel<T, R>(list: readonly T[], width: number, work: (value: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array<R>(list.length);
  let next = 0;
  let failed: { err: unknown } | null = null;
  const lane = async (): Promise<void> => {
    while (failed === null && next < list.length) {
      const at = next++;
      try {
        out[at] = await work(list[at] as T);
      } catch (err) {
        failed ??= { err };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, list.length) }, lane));
  if (failed !== null) throw (failed as { err: unknown }).err;
  return out;
}
