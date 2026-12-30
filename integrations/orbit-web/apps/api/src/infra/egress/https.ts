// HOW ORBIT WEB ASKS A PROVIDER'S API ITSELF (0.8.2; a mailbox's, Microsoft's): one request, one answer, through Orbit
// Web's own way out (pinned-request.ts) -- https only, the public internet only (never this host, a private range or the
// cloud's metadata service, whatever a name resolves to), the address checked once and connected to, no redirect, a
// deadline and a bounded answer. A test binds a scripted port instead.
import { destinationPolicy, pinnedRequest } from "./pinned-request.js";

export interface HttpRequest {
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  url: string;
  headers?: Record<string, string>;
  body?: string;
  // Defaults: 30 seconds, 4 MB.
  timeoutMs?: number;
  maxBytes?: number;
  // Nobody waits for it any more: its connection is closed, whether or not it was answered.
  signal?: AbortSignal;
}

export interface HttpAnswer {
  status: number;
  // Lower-case names, one value each.
  headers: Record<string, string>;
  body: Buffer;
}

export type HttpPort = (r: HttpRequest) => Promise<HttpAnswer>;

const flat = (headers: Record<string, string | string[] | undefined>): Record<string, string> =>
  Object.fromEntries(Object.entries(headers).flatMap(([k, v]) => (v === undefined ? [] : [[k.toLowerCase(), Array.isArray(v) ? v.join(", ") : v] as const])));

export function publicInternet(): HttpPort {
  const policy = destinationPolicy({ installationAllows: null, ownerAllowsPrivate: false });
  return async (r) => {
    const a = await pinnedRequest(r.url, { method: r.method, headers: r.headers, body: r.body, timeoutMs: r.timeoutMs ?? 30_000, maxBytes: r.maxBytes ?? 4 * 1024 * 1024, signal: r.signal, policy });
    return { status: a.status, headers: flat(a.headers), body: a.body };
  };
}

// An answer's JSON object, or null: anything else.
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
