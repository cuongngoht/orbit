// HOW THE EMAIL CONTEXT REACHES A MAILBOX PROVIDER (0.8.2): one request, one answer, through Orbit Web's own way out
// (infra/egress/pinned-request.ts) -- https only, the public internet only (never this host, a private range or the
// cloud's metadata service, whatever a name resolves to), the address checked once and connected to, no redirect, a
// deadline and a bounded answer. A test binds a scripted port instead.
import { destinationPolicy, pinnedRequest } from "../../../infra/egress/pinned-request.js";

export interface HttpRequest {
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  url: string;
  headers?: Record<string, string>;
  body?: string;
  // Defaults: 30 seconds, 4 MB.
  timeoutMs?: number;
  maxBytes?: number;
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
    const a = await pinnedRequest(r.url, { method: r.method, headers: r.headers, body: r.body, timeoutMs: r.timeoutMs ?? 30_000, maxBytes: r.maxBytes ?? 4 * 1024 * 1024, policy });
    return { status: a.status, headers: flat(a.headers), body: a.body };
  };
}
