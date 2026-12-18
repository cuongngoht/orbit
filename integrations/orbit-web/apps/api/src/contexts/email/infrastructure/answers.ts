// WHAT A MAILBOX PROVIDER ANSWERED (0.8.2), read the same way by every adapter: a JSON object (or nothing usable), and
// when to ask again.

// A JSON object, or null: anything else.
export function parsed(body: Buffer): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(body.toString("utf8"));
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// An HTTP date as a server writes one (IMF-fixdate: `Thu, 03 Dec 2026 10:00:30 GMT`) -- never whatever else
// Date.parse would guess at.
const HTTP_DATE = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/;

// A Retry-After header -- seconds, or an HTTP date -- as milliseconds from now, held to one hour (null: none given, or
// neither).
export function retryAfterMs(v: string | undefined, now = Date.now()): number | null {
  const said = v?.trim() ?? "";
  const seconds = /^\d{1,6}$/.test(said) ? Number(said) : HTTP_DATE.test(said) ? (Date.parse(said) - now) / 1000 : Number.NaN;
  return Number.isFinite(seconds) ? Math.min(Math.max(0, Math.round(seconds * 1000)), 3_600_000) : null;
}
