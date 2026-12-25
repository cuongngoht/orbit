// HOW A TRY ENDS, BY THE FACTS ALONE: a webhook's 2xx is its receipt; a redirect is never followed; a receiver that is
// busy, rate-limited or failing on its side is tried again -- after its own Retry-After, held to between a second and an
// hour -- and any other refusal ends it; a try that got no answer may have arrived when it was sent (never sent again by
// Orbit Web itself), is tried again when nothing went out and trying again may help, and ends when it never could go;
// after a delivery's last try, a try that would wait again fails, saying what the last one heard.
import assert from "node:assert/strict";
import { test } from "node:test";
import { lastTry, retryAfterMs, webhookAnswered, webhookUnanswered, type Settlement, type Unanswered } from "./settlement.js";

const NOW = Date.parse("2026-12-04T10:00:00.000Z");
const ORIGIN = "https://hooks.example.com";
// The pause before try n+1 when the receiver names none (5 s, 10 s, 20 s ...: no jitter here).
const backoff = (n: number): number => 5000 * 2 ** (n - 1);
const answered = (status: number, o: { retryAfter?: string | null; attempts?: number; backoffMs?: (n: number) => number } = {}): Settlement =>
  webhookAnswered({ status, retryAfter: o.retryAfter ?? null, origin: ORIGIN, attempts: o.attempts ?? 1, now: NOW, backoffMs: o.backoffMs ?? backoff });
const unanswered = (problem: Unanswered, sent: boolean, attempts = 1): Settlement => webhookUnanswered({ problem, sent, message: `it ${problem}`, attempts, backoffMs: backoff });

test("a webhook's 2xx is the receiver's own receipt, naming its origin, its status and when", () => {
  for (const status of [200, 201, 202, 204, 299]) assert.deepEqual(answered(status), { state: "SENT", receipt: `${ORIGIN} answered ${status} at 2026-12-04T10:00:00.000Z`, httpStatus: status });
});

test("a redirect is never followed: the delivery fails, saying to set the destination to where it points", () => {
  for (const status of [301, 302, 303, 307, 308]) {
    const s = answered(status);
    assert.equal(s.state, "FAILED");
    assert.equal(s.httpStatus, status);
    assert.match((s as { detail: string }).detail, new RegExp(`^https://hooks\\.example\\.com answered ${status}, a redirect: a delivery never follows one\\. Set the destination`));
  }
});

test("a receiver busy, rate-limited or failing on its side is tried again, after its own Retry-After held to between a second and an hour", () => {
  for (const status of [408, 425, 429, 500, 502, 503, 504, 599]) assert.deepEqual(answered(status, { attempts: 2 }), { state: "RETRY_WAIT", detail: `${ORIGIN} answered ${status}: it is tried again later.`, waitMs: 10_000, httpStatus: status });
  const wait = (retryAfter: string): number => (answered(503, { retryAfter }) as { waitMs: number }).waitMs;
  assert.equal(wait("120"), 120_000);
  assert.equal(wait(" 7 "), 7000);
  assert.equal(wait("0"), 1000, "never sooner than a second");
  assert.equal(wait("999999"), 3_600_000, "never later than an hour");
  assert.equal(wait("Fri, 04 Dec 2026 10:00:30 GMT"), 30_000, "an HTTP date, from now");
  assert.equal(wait("Fri, 04 Dec 2026 09:00:00 GMT"), 1000, "a date already past");
  assert.equal(wait("soon"), 5000, "a Retry-After that says nothing: the pause of its own");
  // The pause of its own, held as well.
  assert.equal((answered(503, { backoffMs: () => 36_000_000 }) as { waitMs: number }).waitMs, 3_600_000);
  assert.equal((answered(503, { backoffMs: () => 10 }) as { waitMs: number }).waitMs, 1000);
});

test("any other answer is a refusal: it ends, never tried again", () => {
  for (const status of [400, 401, 403, 404, 405, 409, 410, 413, 422, 451]) assert.deepEqual(answered(status), { state: "FAILED", detail: `${ORIGIN} refused it (${status}).`, httpStatus: status });
  // A status HTTP does not define is a refusal too: said in the detail, kept as no status (a try keeps only an HTTP one).
  for (const status of [100, 199]) assert.deepEqual(answered(status), { state: "FAILED", detail: `${ORIGIN} refused it (${status}).`, httpStatus: status });
  for (const status of [600, 777, 999]) assert.deepEqual(answered(status), { state: "FAILED", detail: `${ORIGIN} refused it (${status}).`, httpStatus: null });
});

test("a Retry-After is seconds or an HTTP date, read from now; anything else says nothing", () => {
  assert.equal(retryAfterMs(null, NOW), null);
  assert.equal(retryAfterMs("", NOW), null);
  assert.equal(retryAfterMs("in a while", NOW), null);
  assert.equal(retryAfterMs("60", NOW), 60_000);
  assert.equal(retryAfterMs("Fri, 04 Dec 2026 10:02:00 GMT", NOW), 120_000);
  assert.equal(retryAfterMs("Sat, 05 Dec 2026 10:00:00 GMT", NOW), 3_600_000);
});

test("a try that was sent and got no answer may have arrived: it waits for a person, whatever stopped it", () => {
  for (const problem of ["timeout", "cut_off", "too_large", "unreachable"] as const) {
    assert.deepEqual(unanswered(problem, true), {
      state: "NEEDS_RECONCILIATION",
      detail: `It was sent and no answer came (it ${problem}): it may have arrived. Orbit Web never sends it again by itself -- ask the receiver, then mark it delivered, or send it again.`,
      httpStatus: null,
    });
  }
});

test("a try that sent nothing is tried again when trying again may help, and ends when it never could go", () => {
  for (const problem of ["unresolved", "unreachable", "timeout"] as const) assert.deepEqual(unanswered(problem, false, 3), { state: "RETRY_WAIT", detail: `It could not be sent (it ${problem}): it is tried again later.`, waitMs: 20_000, httpStatus: null });
  for (const problem of ["scheme", "credentials", "refused", "too_large", "cut_off"] as const) assert.deepEqual(unanswered(problem, false), { state: "FAILED", detail: `It is never sent there: it ${problem}.`, httpStatus: null });
});

test("after the last try a try that would wait again fails, saying what the last one heard; any other end is as it was", () => {
  const busy = answered(503, { attempts: 10 });
  assert.deepEqual(lastTry(busy, 9, 10), busy, "a try is left");
  assert.deepEqual(lastTry(busy, 10, 10), { state: "FAILED", detail: `Not delivered in 10 tries. The last: ${ORIGIN} answered 503.`, httpStatus: 503 });
  assert.deepEqual(lastTry(unanswered("unresolved", false), 12, 10), { state: "FAILED", detail: "Not delivered in 12 tries. The last: It could not be sent (it unresolved).", httpStatus: null });
  const mailWait: Settlement = { state: "RETRY_WAIT", detail: "Its mailbox's provider asked Orbit Web to wait: it is tried again later.", waitMs: 1000, httpStatus: null };
  assert.equal((lastTry(mailWait, 10, 10) as { detail: string }).detail, "Not delivered in 10 tries. The last: Its mailbox's provider asked Orbit Web to wait.");
  for (const end of [answered(204), answered(404), unanswered("timeout", true)]) assert.deepEqual(lastTry(end, 10, 10), end);
});
