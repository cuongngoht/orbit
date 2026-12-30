// ONE WAY OUT FOR ORBIT WEB'S OWN REQUESTS (0.8.2, taken out of research's URL fetcher): a request the server itself
// makes to a system outside it -- research reading a page a person gave, a mailbox provider's API, a delivery to a
// destination the owner set -- is made here (never a shell, a browser or a proxy) and held to the same rules each time:
//
//   - a scheme the caller allows (https only unless it says otherwise), and no user name or password in the URL;
//   - every address the name resolves to allowed by the caller's policy, and the connection made to the address that
//     was checked: the name is never looked up a second time, so a DNS answer that changes (rebinding) reaches nothing;
//   - an absolute deadline, from the name's lookup to the answer's last byte (a resolver that never answers, or a server
//     that answers a byte at a time, is cut off when the time is up), and an answer read up to a bound; no redirect is
//     followed (a caller that only reads may follow one, held to the rules again);
//   - no cookie, no credential of Orbit Web's own, no proxy, no compression.
//
// A failure says whether the request may have reached the other side (`sent`): one that was never sent may be tried
// again; one that may have been is never sent again blindly -- whoever made it reconciles it. (The MCP client keeps its
// own copy of these rules for its event streams: modules/mcp-servers/mcp-client.ts.)
import { lookup } from "node:dns/promises";
import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction, type Socket } from "node:net";
import { networkInterfaces } from "node:os";
import { ORBIT_WEB_VERSION } from "@orbit-web/contracts";
import { forbiddenAddress } from "./addresses.js";

export interface AddressPolicy {
  allows(address: string, port: number): boolean;
}

export type EgressProblem = "scheme" | "credentials" | "unresolved" | "refused" | "timeout" | "unreachable" | "too_large" | "cut_off";

export interface EgressDetail {
  host: string;
  port: number;
  address: string | null;
  // The system's own word for a connection that failed (ECONNREFUSED, CERT_HAS_EXPIRED, …); null: none.
  code: string | null;
}

export class EgressError extends Error {
  constructor(
    readonly problem: EgressProblem,
    message: string,
    // The request may have reached the other side.
    readonly sent: boolean,
    readonly detail: EgressDetail,
    cause?: unknown,
  ) {
    super(message, cause === undefined ? undefined : { cause });
  }
}

// Where one request may connect: the address that was checked, and its port.
export interface Target {
  host: string;
  address: string;
  family: 4 | 6;
  port: number;
}

export interface Reach {
  policy: AddressPolicy;
  // Default: https only.
  protocols?: readonly ("http:" | "https:")[];
  resolve?: (host: string) => Promise<string[]>;
}

export const ownAddresses = (): Set<string> => new Set(Object.values(networkInterfaces()).flatMap((list) => (list ?? []).map((i) => (i.address.startsWith("::ffff:") ? i.address.slice(7) : i.address))));

// A destination the owner set (a webhook, an API): the public internet on any port -- and an internal IPv4 range only
// when the installation named it AND the owner said this destination is internal. Never this host, loopback or the
// cloud metadata service, whatever either says.
export function destinationPolicy(o: { installationAllows: BlockList | null; ownerAllowsPrivate: boolean }): AddressPolicy {
  const own = ownAddresses();
  const allowed = o.ownerAllowsPrivate ? o.installationAllows : null;
  return { allows: (address, port) => port > 0 && port < 65536 && !forbiddenAddress(address, own, allowed) };
}

const resolveAll = async (host: string): Promise<string[]> => (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);

const where = (url: URL): { host: string; port: number } => ({ host: url.hostname.replace(/^\[|\]$/g, ""), port: url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port) });

// `work`, or the request's own deadline: whichever comes first (a resolver that never answers is never waited on).
function within<T>(work: Promise<T>, deadline: number, late: () => EgressError): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(late()), Math.max(1, deadline - Date.now()));
  });
  return Promise.race([work, expired]).finally(() => clearTimeout(timer));
}

// The one checked address this request connects to, resolved by the request's deadline.
export async function targetOf(url: URL, reach: Reach, deadline: number): Promise<Target> {
  const { host, port } = where(url);
  const at = { host, port, address: null, code: null };
  if (!(reach.protocols ?? ["https:"]).includes(url.protocol as "http:" | "https:")) throw new EgressError("scheme", `${url.protocol} is not a scheme this request may use`, false, at);
  if (url.username !== "" || url.password !== "") throw new EgressError("credentials", "a URL with a user name or password in it is never requested", false, at);
  let addresses: string[];
  try {
    addresses = isIP(host) !== 0 ? [host] : await within((reach.resolve ?? resolveAll)(host), deadline, () => new EgressError("timeout", `${host} did not resolve in time`, false, at));
  } catch (err) {
    if (err instanceof EgressError) throw err;
    addresses = [];
  }
  if (addresses.length === 0) throw new EgressError("unresolved", `${host} does not resolve`, false, at);
  const refused = addresses.find((a) => !reach.policy.allows(a, port));
  if (refused !== undefined) throw new EgressError("refused", `${host}:${port} resolves to ${refused}, which this request may not reach`, false, { ...at, address: refused });
  const address = addresses[0] as string;
  return { host, address, family: isIP(address) === 6 ? 6 : 4, port };
}

// The connection goes to the checked address, whatever the name resolves to now.
const pinned =
  (address: string, family: 4 | 6): LookupFunction =>
  (_host, options, callback) => {
    if ((options as { all?: boolean }).all === true) (callback as (err: null, a: { address: string; family: number }[]) => void)(null, [{ address, family }]);
    else (callback as (err: null, a: string, f: number) => void)(null, address, family);
  };

export interface Outgoing {
  method: string;
  headers: Record<string, string>;
  body?: Buffer;
  deadline: number;
  signal?: AbortSignal;
}

// The answer's head, by the deadline. `sent` turns true once the connection (with TLS, its handshake) is made: from
// then on, the request may have been read by the other side.
export function openRequest(url: URL, to: Target, o: Outgoing): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    let sent = false;
    let timer: NodeJS.Timeout | null = null;
    const fail = (problem: EgressProblem, message: string, code: string | null, cause?: unknown) => new EgressError(problem, message, sent, { host: to.host, port: to.port, address: to.address, code }, cause);
    const request = url.protocol === "https:" ? httpsRequest : httpRequest;
    const req = request(
      {
        protocol: url.protocol,
        hostname: to.host,
        port: to.port,
        path: `${url.pathname}${url.search}`,
        method: o.method,
        agent: false,
        lookup: pinned(to.address, to.family),
        signal: o.signal,
        headers: { ...o.headers, "accept-encoding": "identity", ...(o.body !== undefined ? { "content-length": String(o.body.length) } : {}) },
      },
      (res) => {
        if (timer !== null) clearTimeout(timer);
        resolve(res);
      },
    );
    req.on("socket", (socket: Socket) => socket.once(url.protocol === "https:" ? "secureConnect" : "connect", () => (sent = true)));
    timer = setTimeout(() => req.destroy(fail("timeout", `${to.host} did not answer in time`, null)), Math.max(1, o.deadline - Date.now()));
    req.on("error", (err) => {
      if (timer !== null) clearTimeout(timer);
      reject(err instanceof EgressError ? err : fail("unreachable", `${to.host} could not be reached`, (err as { code?: string }).code ?? null, err));
    });
    req.end(o.body);
  });
}

// The answer's body, up to `maxBytes`, by the same deadline.
export function readBody(res: IncomingMessage, to: Target, maxBytes: number, deadline: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const fail = (problem: EgressProblem, message: string) => new EgressError(problem, message, true, { host: to.host, port: to.port, address: to.address, code: null });
    const declared = Number(res.headers["content-length"] ?? Number.NaN);
    if (Number.isFinite(declared) && declared > maxBytes) {
      res.destroy();
      return reject(fail("too_large", `${to.host}'s answer is larger than ${maxBytes} bytes`));
    }
    const chunks: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => res.destroy(fail("timeout", `${to.host} did not finish its answer in time`)), Math.max(1, deadline - Date.now()));
    res.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) res.destroy(fail("too_large", `${to.host}'s answer is larger than ${maxBytes} bytes`));
      else chunks.push(chunk);
    });
    res.on("end", () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks));
    });
    res.on("error", (err) => {
      clearTimeout(timer);
      reject(err instanceof EgressError ? err : fail("cut_off", `${to.host}'s answer was cut off`));
    });
  });
}

export interface PinnedRequest extends Reach {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  headers?: Record<string, string>;
  body?: Buffer | string;
  timeoutMs: number;
  maxBytes: number;
  // Closes the connection when whoever asked gives up: the request then fails like one that was cut off.
  signal?: AbortSignal;
}

export interface PinnedResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

// One request, one answer: a redirect is an answer like any other (its status and location), never followed.
export async function pinnedRequest(raw: string | URL, r: PinnedRequest): Promise<PinnedResponse> {
  const deadline = Date.now() + r.timeoutMs;
  const url = new URL(raw);
  const to = await targetOf(url, r, deadline);
  const body = r.body === undefined ? undefined : Buffer.isBuffer(r.body) ? r.body : Buffer.from(r.body, "utf8");
  const res = await openRequest(url, to, { method: r.method, headers: { "user-agent": `OrbitWeb/${ORBIT_WEB_VERSION}`, ...r.headers }, body, deadline, signal: r.signal });
  return { status: res.statusCode ?? 0, headers: res.headers, body: await readBody(res, to, r.maxBytes, deadline) };
}
