// ONE REQUEST TO A PROVIDER (GitHub, Azure DevOps, Microsoft Teams) AND WHAT CAME BACK, whatever carried it. Where the
// provider has a CLI of its own, that makes the request (gh.transport.ts, az.transport.ts): it holds the sign-in, and Orbit
// Web is never given the token.
//
// Two questions decide what a caller may do with a failure, so every failure answers both:
//   - WHAT IS WRONG (`problem`): sign in again, no access, gone, wait, try later, or a request that is wrong as it is;
//   - WHETHER IT MAY HAVE HAPPENED (`mayHaveHappened`): a write that got no answer, or a server's error, is not known to
//     have failed. Only a read of the provider settles it: it is never sent again on a guess.
import type { Clock } from "../../core/clock.js";
import { redactSecrets } from "../security/redact.js";

export type ProviderName = "github" | "azure_devops" | "microsoft_teams";

const NAMES: Record<ProviderName, string> = { github: "GitHub", azure_devops: "Azure DevOps", microsoft_teams: "Microsoft Teams" };

export const PROVIDER_PROBLEMS = ["unauthorized", "forbidden", "not_found", "rate_limited", "unavailable", "invalid_answer", "refused", "stopped"] as const;
export type ProviderProblem = (typeof PROVIDER_PROBLEMS)[number];

export type ProviderMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface ProviderRequest {
  method?: ProviderMethod;
  // GitHub: the path after https://api.github.com/. Azure DevOps: the whole https URL.
  target: string;
  body?: unknown;
  // What an unchanged answer is recognised by (GitHub): the answer is then 304, with no body.
  etag?: string | null;
  // What it answers is no JSON but text as it stands (the log of a run).
  text?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
  // Counts it, and is told what it asked for (RequestMeter).
  meter?: RequestMeter;
}

export interface ProviderAnswer {
  status: number;
  // By lower-case name.
  headers: ReadonlyMap<string, string>;
  // The answer's JSON, or its text where that was asked for; null when there was none (204, 304).
  body: unknown;
  // The provider answered, and asks the next request to wait this long.
  retryAfterMs: number | null;
}

export interface ProviderFailure {
  problem: ProviderProblem;
  status?: number | null;
  retryAfterMs?: number | null;
  // Of a request that changes something: whether it may have taken effect.
  mayHaveHappened?: boolean;
  // A stable word for what a person can do about it (sso_required, ...).
  hint?: string | null;
}

export class ProviderError extends Error {
  readonly problem: ProviderProblem;
  readonly status: number | null;
  readonly retryAfterMs: number | null;
  readonly mayHaveHappened: boolean;
  readonly hint: string | null;

  constructor(
    readonly provider: ProviderName,
    message: string,
    f: ProviderFailure,
  ) {
    super(message);
    this.name = "ProviderError";
    this.problem = f.problem;
    this.status = f.status ?? null;
    this.retryAfterMs = f.retryAfterMs ?? null;
    this.mayHaveHappened = f.mayHaveHappened ?? false;
    this.hint = f.hint ?? null;
  }
}

export const providerName = (p: ProviderName): string => NAMES[p];

// How long a provider asks whoever just made a request to wait (null: it does not): with a refusal, or with an answer it
// accepted (Azure DevOps slows a sign-in down so before it refuses it; that answer is used).
function pauseIn(back: ProviderAnswer | ProviderError): number | null {
  const asked = !(back instanceof ProviderError) ? back.retryAfterMs : back.problem === "rate_limited" ? (back.retryAfterMs ?? MINUTE) : null;
  return asked !== null && asked > 0 ? asked : null;
}

const waits = (provider: ProviderName, retryAfterMs: number | null, message = `${NAMES[provider]} asks to wait before the next request`): ProviderError => new ProviderError(provider, message, { problem: "rate_limited", retryAfterMs });

// THE REQUESTS ONE PIECE OF WORK MAKES with a sign-in, counted, and the longest pause that was asked for meanwhile. Whoever
// holds the meter says that on the connection.
export class RequestMeter {
  calls = 0;
  // The pause that was asked for (null: none).
  pauseMs: number | null = null;

  constructor(private readonly provider: ProviderName) {}

  // Before each request that goes out.
  next(): void {
    this.calls += 1;
  }

  // After each: the answer that was accepted, or the refusal.
  heard(back: ProviderAnswer | ProviderError): void {
    const asked = pauseIn(back);
    if (asked !== null) this.pauseMs = Math.max(this.pauseMs ?? 0, asked);
  }

  pause(): ProviderError {
    return waits(this.provider, this.pauseMs);
  }
}

// THE WAY OUT TO ONE PROVIDER, one for everybody who asks it for something.
//
// HOW MANY REQUESTS ARE UNDER WAY AT ONCE, whoever's they are: each is a process of the provider's CLI on this server, and
// the providers ask for few at a time. One that nobody waits for any more gives its place up unsent.
//
// WHO WAS ASKED TO WAIT. It is a sign-in that a provider asks to wait, and not the one thing that was asked for with it. So
// until that is over nothing goes out with that sign-in, whoever asks and whatever for: it is refused here, in the words the
// provider refused the last one with. (Kept in this process alone: another server, or one that starts again, is told so by
// the first request it makes.)
export class RequestLanes {
  private readonly waiting: (() => void)[] = [];
  // Until when each sign-in that was asked to waits, and in which words.
  private readonly resting = new Map<string, { readonly until: number; readonly why: string }>();

  constructor(
    private readonly provider: ProviderName,
    private free: number,
    private readonly clock: Clock,
  ) {}

  async run(profile: string, request: ProviderRequest, send: () => Promise<ProviderAnswer>): Promise<ProviderAnswer> {
    if (!(await this.enter(request.signal))) throw new ProviderError(this.provider, `Orbit Web stopped before it asked ${NAMES[this.provider]}`, { problem: "stopped" });
    try {
      this.assertMayAsk(profile, request);
      const answer = await send();
      this.heard(profile, answer);
      return answer;
    } catch (err) {
      if (err instanceof ProviderError) this.heard(profile, err);
      throw err;
    } finally {
      this.leave();
    }
  }

  // (One that waited for its place while another was told to wait goes unsent as well.)
  private assertMayAsk(profile: string, request: ProviderRequest): void {
    const rest = this.resting.get(profile);
    if (rest === undefined) return;
    const left = rest.until - this.clock.now().getTime();
    if (left <= 0) {
      this.resting.delete(profile);
      return;
    }
    const refused = waits(this.provider, left, rest.why);
    request.meter?.heard(refused);
    throw refused;
  }

  // The longest wait it was asked for counts.
  private heard(profile: string, back: ProviderAnswer | ProviderError): void {
    const asked = pauseIn(back);
    if (asked === null) return;
    const until = this.clock.now().getTime() + asked;
    if (until <= (this.resting.get(profile)?.until ?? 0)) return;
    this.resting.set(profile, { until, why: (back instanceof ProviderError ? back : waits(this.provider, asked)).message });
  }

  // True once there is a place; false when the request was given up on first.
  private enter(signal: AbortSignal | undefined): Promise<boolean> {
    if (signal?.aborted === true) return Promise.resolve(false);
    if (this.free > 0) {
      this.free -= 1;
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const go = (): void => {
        signal?.removeEventListener("abort", stop);
        resolve(true);
      };
      const stop = (): void => {
        this.waiting.splice(this.waiting.indexOf(go), 1);
        resolve(false);
      };
      this.waiting.push(go);
      signal?.addEventListener("abort", stop, { once: true });
    });
  }

  // The place passes to the one that waited longest.
  private leave(): void {
    const next = this.waiting.shift();
    if (next === undefined) this.free += 1;
    else next();
  }
}

// What carries requests to one provider with one sign-in: `profile` is the directory that sign-in is kept in, named with
// every request -- two people's requests never share a setting of this process.
export interface ProviderTransport {
  readonly provider: ProviderName;
  send(profile: string, request: ProviderRequest): Promise<ProviderAnswer>;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const MINUTE = 60_000;

// One line of what a provider said, short and with nothing secret-shaped in it.
export function said(text: unknown): string | null {
  if (typeof text !== "string") return null;
  const line = redactSecrets(text.replace(/\s+/g, " ").trim());
  return line === "" ? null : line.length > 240 ? `${line.slice(0, 239)}…` : line;
}

// The provider's own sentence in an error's JSON ({"message": "..."} at both), and what GitHub says of each thing that is
// wrong with a request ("Validation Failed" alone says nothing a person can act on).
export function messageOf(body: unknown): string | null {
  if (!isRecord(body) || typeof body.message !== "string") return null;
  const each = Array.isArray(body.errors) ? body.errors.flatMap((e) => (isRecord(e) && typeof e.message === "string" ? [e.message] : [])) : [];
  return said([body.message, ...each.slice(0, 3)].join(": "));
}

// Retry-After: seconds, or an HTTP date.
export function retryAfter(value: string | undefined, now = Date.now()): number | null {
  if (value === undefined) return null;
  if (/^\d{1,7}$/.test(value.trim())) return Number(value.trim()) * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

export const changes = (method: ProviderMethod | undefined): boolean => (method ?? "GET") !== "GET";

// A request that got no HTTP status: the CLI could not start, was stopped, or lost the connection.
export function unanswered(provider: ProviderName, request: ProviderRequest, problem: "unavailable" | "stopped", why: string): ProviderError {
  const wrote = changes(request.method);
  const text = `${NAMES[provider]} gave no answer: ${why}${wrote ? ". Whether the change was made is not known" : ""}`;
  return new ProviderError(provider, text, { problem, mayHaveHappened: wrote });
}

// An answer whose status says no.
export function refusedAnswer(provider: ProviderName, request: ProviderRequest, answer: ProviderAnswer): ProviderError {
  const err = refusalIn(provider, request, answer);
  request.meter?.heard(err);
  return err;
}

function refusalIn(provider: ProviderName, request: ProviderRequest, answer: ProviderAnswer): ProviderError {
  const { status, headers, retryAfterMs } = answer;
  const message = messageOf(answer.body);
  const tell = (text: string): string => `${NAMES[provider]} ${text}${message === null ? "" : `: ${message}`}`;
  if (status === 401) return new ProviderError(provider, tell("no longer accepts this sign-in"), { problem: "unauthorized", status });
  const limited = limitOf(answer, message);
  if (limited !== null) return new ProviderError(provider, tell("asks to wait before the next request"), { problem: "rate_limited", status, retryAfterMs: limited });
  if (status === 403) {
    const sso = headers.has("x-github-sso");
    return new ProviderError(provider, sso ? `${NAMES[provider]} needs this sign-in authorized for the organization's single sign-on` : tell("does not let this sign-in do that"), { problem: "forbidden", status, hint: sso ? "sso_required" : null });
  }
  if (status === 404 || status === 410 || status === 451) return new ProviderError(provider, tell("has nothing there that this sign-in can see"), { problem: "not_found", status });
  // A server's error, and a request that timed out there: the change may have been made before it.
  if (status >= 500 || status === 408) return new ProviderError(provider, tell(`answered with an error of its own (HTTP ${status})`), { problem: "unavailable", status, retryAfterMs, mayHaveHappened: changes(request.method) });
  return new ProviderError(provider, tell(`refused the request (HTTP ${status})`), { problem: "refused", status });
}

// How long a refusal asks to wait, or null when it is no limit. GitHub answers a limit with 403 or 429: its primary one
// names when it resets, its secondary one a Retry-After or only its words (then: at least a minute).
function limitOf(answer: ProviderAnswer, message: string | null): number | null {
  const { status, headers, retryAfterMs } = answer;
  if (status !== 403 && status !== 429) return null;
  if (retryAfterMs !== null) return retryAfterMs;
  const reset = Number(headers.get("x-ratelimit-reset") ?? "");
  if (headers.get("x-ratelimit-remaining") === "0" && Number.isFinite(reset) && reset > 0) return Math.max(1000, reset * 1000 - Date.now());
  if (status === 429 || /rate limit|abuse detection/i.test(message ?? "")) return MINUTE;
  return null;
}

// The JSON of a body (or its text, where that was asked for), or why it is none. A provider that answers a request with a
// page is asking for a sign-in.
export function bodyOf(provider: ProviderName, request: ProviderRequest, status: number, headers: ReadonlyMap<string, string>, text: string): unknown {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    const page = /text\/html/i.test(headers.get("content-type") ?? "") || /^<(!doctype|html)/i.test(trimmed);
    if (page && status < 400) throw new ProviderError(provider, `${NAMES[provider]} answered with its sign-in page: this sign-in is no longer accepted`, { problem: "unauthorized", status });
    if (status >= 400) return null;
    if (request.text === true) return trimmed;
    throw new ProviderError(provider, `${NAMES[provider]}'s answer could not be read`, { problem: "invalid_answer", status, mayHaveHappened: changes(request.method) });
  }
}
