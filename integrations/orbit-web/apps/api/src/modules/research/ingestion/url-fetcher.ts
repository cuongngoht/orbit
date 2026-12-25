// THE ONE WAY RESEARCH READS THE WEB: a bounded GET of one URL a person gave, made by the server itself (never a shell,
// never a browser), for a snapshot of a page. Before every connection -- the first and each redirect, at most five --
// the URL is held to the rules again: http or https, no user name or password, and an address the policy allows,
// which by default is the public internet on the web's own ports (80, 443) and nothing else: never this host, loopback,
// link-local (the cloud metadata address among them), the private, shared or reserved ranges. Every address the name
// resolves to must be allowed, and the connection is made to the address that was checked -- the name is not looked up
// a second time, so a DNS answer that changes between the check and the connection (DNS rebinding) reaches nothing. No
// cookie, credential or proxy is used; the answer's type must be one research reads; its size and the time it may take
// are bounded. (0.8.2) Each hop is one request of Orbit Web's own pinned client (infra/egress/pinned-request.ts), which
// holds Orbit Web's requests outside to those rules; what is research's own here is the redirects it follows, the types
// it reads and what it tells a person.
import type { IncomingMessage } from "node:http";
import { ORBIT_WEB_VERSION } from "@orbit-web/contracts";
import { forbiddenAddress } from "../../../infra/egress/addresses.js";
import { EgressError, openRequest, ownAddresses, readBody, targetOf, type AddressPolicy, type EgressProblem, type Target } from "../../../infra/egress/pinned-request.js";
import { readableContentType } from "./detect.js";

export type { AddressPolicy } from "../../../infra/egress/pinned-request.js";

export const URL_ADDRESS_POLICY = Symbol("URL_ADDRESS_POLICY");

const WEB_PORTS = new Set([80, 443]);

// The default: the public internet, on the web's own ports.
export const publicWebPolicy = (): AddressPolicy => {
  const own = ownAddresses();
  return { allows: (address, port) => WEB_PORTS.has(port) && !forbiddenAddress(address, own) };
};

export class FetchError extends Error {}

export interface Fetched {
  finalUrl: string;
  contentType: string | null;
  bytes: Buffer;
  fetchedAt: string;
}

export interface FetchOptions {
  maxBytes: number;
  timeoutMs: number;
  policy: AddressPolicy;
  maxRedirects?: number;
  resolve?: (host: string) => Promise<string[]>;
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

const HEADERS = { "user-agent": `OrbitWeb-Research/${ORBIT_WEB_VERSION}`, accept: "text/html,application/xhtml+xml,application/pdf,text/plain,text/markdown;q=0.9,*/*;q=0.1" };

const sizeOf = (maxBytes: number): string => `${Math.round(maxBytes / 1_048_576)} MB`;

// What a person is told when a hop could not be made, in research's own words. `answering`: the page had begun to
// answer (its head had come).
function told(err: unknown, o: FetchOptions, answering: boolean): FetchError {
  if (!(err instanceof EgressError)) return err instanceof FetchError ? err : new FetchError("The page could not be reached.");
  const { host, port, address, code } = err.detail;
  const words: Record<EgressProblem, () => string> = {
    scheme: () => "Only http and https URLs are read.",
    credentials: () => "A URL with a user name or password in it is never fetched.",
    unresolved: () => `${host} does not resolve.`,
    refused: () => `${host}:${port} is not on the public internet's web ports (it resolves to ${address ?? "an address it may not reach"}): research never fetches it.`,
    timeout: () => (answering ? "The page took too long to send." : "The page took too long to answer."),
    unreachable: () => `The page could not be reached (${code ?? (err.cause instanceof Error ? err.cause.message : "no connection")}).`,
    too_large: () => `The page is larger than research reads (${sizeOf(o.maxBytes)}).`,
    cut_off: () => "The page's answer was cut off.",
  };
  return new FetchError(words[err.problem]());
}

async function hop(url: URL, o: FetchOptions, deadline: number): Promise<{ res: IncomingMessage; to: Target }> {
  try {
    const to = await targetOf(url, { policy: o.policy, protocols: ["http:", "https:"], resolve: o.resolve }, deadline);
    return { res: await openRequest(url, to, { method: "GET", headers: HEADERS, deadline }), to };
  } catch (err) {
    throw told(err, o, false);
  }
}

// What a refusal means to the person who gave the URL, and what they do instead. The server never retries in a
// browser's disguise, with a cookie or with a credential: a page that serves only a person's browser is that person's
// to save and upload.
const BROWSER_ONLY = (status: number) => `The site refused this server's request (HTTP ${status}): it serves the page only to a person's browser, or to a signed-in account. Open it in your browser, save the document, and upload it.`;
const STATUS_MESSAGES: Record<number, (status: number) => string> = {
  401: BROWSER_ONLY,
  403: BROWSER_ONLY,
  429: (status) => `The site is limiting requests (HTTP ${status}): try again later, or save the document in your browser and upload it.`,
};

const statusMessage = (status: number): string => (STATUS_MESSAGES[status] ?? ((s: number) => `The page answered HTTP ${s}.`))(status);

export async function fetchUrl(raw: string, o: FetchOptions): Promise<Fetched> {
  const deadline = Date.now() + o.timeoutMs;
  let url = new URL(raw);
  for (let n = 0; n <= (o.maxRedirects ?? 5); n += 1) {
    const { res, to } = await hop(url, o, deadline);
    const status = res.statusCode ?? 0;
    const location = res.headers.location;
    if (REDIRECTS.has(status) && typeof location === "string") {
      res.destroy();
      url = new URL(location, url);
      continue;
    }
    if (status < 200 || status > 299) {
      res.destroy();
      throw new FetchError(statusMessage(status));
    }
    const contentType = typeof res.headers["content-type"] === "string" ? res.headers["content-type"] : null;
    if (!readableContentType(contentType)) {
      res.destroy();
      throw new FetchError(`The page answered with ${contentType}, which research does not read (it reads web pages, PDF, Word, text and Markdown).`);
    }
    try {
      return { finalUrl: url.toString(), contentType, bytes: await readBody(res, to, o.maxBytes, deadline), fetchedAt: new Date().toISOString() };
    } catch (err) {
      throw told(err, o, true);
    }
  }
  throw new FetchError("The page redirected more than five times.");
}
