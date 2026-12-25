// HOW A TRY ENDS (0.8.2): what Orbit Web makes of a receiver's answer -- or of a try that got none -- by the facts alone.
//
//   SENT                  a webhook answered 2xx: the receiver's own receipt;
//   RETRY_WAIT            nothing was taken, and it may be tried again: a webhook busy, rate-limited or failing on its
//                         side (408, 425, 429, 5xx -- after its Retry-After, held to between a second and an hour), or
//                         one that could not be reached before anything was sent;
//   FAILED                nothing was taken and trying again would not change that: a refusal (another 4xx), a
//                         redirect (a delivery never follows one: the destination is set to where it points), an
//                         address a delivery may never reach;
//   NEEDS_RECONCILIATION  it was sent and no answer came (a cut connection, a timeout after the request went out): it
//                         may have arrived. It is never sent again by Orbit Web itself -- a person asks the receiver.
//
// Each try is counted, and one that would wait again after the delivery's last try fails instead, saying so.

// What a try that got no answer says of itself (the egress client's words).
export type Unanswered = "scheme" | "credentials" | "unresolved" | "refused" | "timeout" | "unreachable" | "too_large" | "cut_off";

export type Settlement =
  | { state: "SENT"; receipt: string; httpStatus: number }
  | { state: "FAILED"; detail: string; httpStatus: number | null }
  | { state: "RETRY_WAIT"; detail: string; waitMs: number; httpStatus: number | null }
  | { state: "NEEDS_RECONCILIATION"; detail: string; httpStatus: number | null };

const SECOND = 1000;
const HOUR = 3_600_000;
const held = (ms: number): number => Math.min(HOUR, Math.max(SECOND, Math.round(ms)));

// A Retry-After header -- seconds, or an HTTP date -- as a wait from `now` (null: none, or one that says nothing).
export function retryAfterMs(header: string | null, now: number): number | null {
  if (header === null) return null;
  const v = header.trim();
  if (/^\d{1,9}$/.test(v)) return held(Number(v) * SECOND);
  const at = Date.parse(v);
  return Number.isFinite(at) ? held(at - now) : null;
}

const retried = (status: number): boolean => status === 408 || status === 425 || status === 429 || (status >= 500 && status <= 599);
// A status a receiver may answer that HTTP does not define (600-999) is said in the detail and kept as no status.
const httpStatusOf = (status: number): number | null => (status >= 100 && status <= 599 ? status : null);

// A webhook's answer, by its status. `backoffMs`: the pause before try n+1 when the receiver names none.
export function webhookAnswered(o: { status: number; retryAfter: string | null; origin: string; attempts: number; now: number; backoffMs: (n: number) => number }): Settlement {
  const { status, origin } = o;
  if (status >= 200 && status <= 299) return { state: "SENT", receipt: `${origin} answered ${status} at ${new Date(o.now).toISOString()}`, httpStatus: status };
  if (status >= 300 && status <= 399) return { state: "FAILED", detail: `${origin} answered ${status}, a redirect: a delivery never follows one. Set the destination to the address it points to, then send it again.`, httpStatus: status };
  if (retried(status)) return { state: "RETRY_WAIT", detail: `${origin} answered ${status}: it is tried again later.`, waitMs: retryAfterMs(o.retryAfter, o.now) ?? held(o.backoffMs(o.attempts)), httpStatus: status };
  return { state: "FAILED", detail: `${origin} refused it (${status}).`, httpStatus: httpStatusOf(status) };
}

// A try that got no answer. `sent`: the request may have reached the receiver.
export function webhookUnanswered(o: { problem: Unanswered; sent: boolean; message: string; attempts: number; backoffMs: (n: number) => number }): Settlement {
  if (o.sent) return { state: "NEEDS_RECONCILIATION", detail: `It was sent and no answer came (${o.message}): it may have arrived. Orbit Web never sends it again by itself -- ask the receiver, then mark it delivered, or send it again.`, httpStatus: null };
  if (o.problem === "unresolved" || o.problem === "unreachable" || o.problem === "timeout") return { state: "RETRY_WAIT", detail: `It could not be sent (${o.message}): it is tried again later.`, waitMs: held(o.backoffMs(o.attempts)), httpStatus: null };
  return { state: "FAILED", detail: `It is never sent there: ${o.message}.`, httpStatus: null };
}

// After the delivery's last try, a try that would wait again fails instead.
export function lastTry(s: Settlement, attempts: number, limit: number): Settlement {
  if (s.state !== "RETRY_WAIT" || attempts < limit) return s;
  return { state: "FAILED", detail: `Not delivered in ${attempts} tries. The last: ${s.detail.replace(/ it is tried again later\.$/, "").replace(/:$/, ".")}`, httpStatus: s.httpStatus };
}
