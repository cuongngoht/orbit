// A fetch for tests: routes "METHOD /path" to handlers and records every call. A handler returns the JSON body (200),
// or `withStatus(code, body)` for anything else -- or a promise of either, to answer later (a read still under way),
// which the request's abort signal rejects as a browser's fetch does.
import { vi } from "vitest";

export class WithStatus {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {}
}

export const withStatus = (status: number, body?: unknown): WithStatus => new WithStatus(status, body);

export type Handler = (body: unknown, url: URL) => unknown;

export interface FakeApi {
  calls: { method: string; path: string; body: unknown; headers: Record<string, string> }[];
  on(method: string, path: string | RegExp, handler: Handler): FakeApi;
}

export function fakeApi(): FakeApi {
  const routes: { method: string; path: string | RegExp; handler: Handler }[] = [];
  const api: FakeApi = {
    calls: [],
    on(method, path, handler) {
      routes.unshift({ method, path, handler });
      return api;
    },
  };
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, "http://localhost");
    const method = (init.method ?? "GET").toUpperCase();
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
    api.calls.push({ method, path: `${url.pathname}${url.search}`, body, headers: (init.headers ?? {}) as Record<string, string> });
    const route = routes.find((r) => r.method === method && (typeof r.path === "string" ? r.path === url.pathname : r.path.test(url.pathname)));
    if (!route) return new Response(JSON.stringify({ error: { code: "not_found", message: `no route ${method} ${url.pathname}` } }), { status: 404 });
    const signal = init.signal ?? null;
    const aborted = (): never => {
      throw new DOMException("The operation was aborted.", "AbortError");
    };
    if (signal?.aborted) aborted();
    // A handler may answer later (a promise): the read is then under way until it settles, and its signal aborts it.
    const out = await Promise.race([
      Promise.resolve(route.handler(body, url)),
      new Promise<never>((_, reject) => signal?.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError")), { once: true })),
    ]);
    const reply = out instanceof WithStatus ? out : new WithStatus(200, out);
    // No body at all (not an empty one) when there is nothing to say: a 204 may carry none.
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status, headers: { "content-type": "application/json" } });
  });
  return api;
}
