// REQUESTS TO GITHUB'S REST API, MADE BY GITHUB CLI: `gh api --include` sends one with the sign-in its configuration
// directory holds and prints the answer whole -- the status line, the headers, a blank line, the body -- whether GitHub
// accepted it or not. gh keeps the token: it is asked for by nobody (ADR 0060, ADR 0067).
//
// What tells the outcomes apart, as the real CLI (2.89) behaves:
//   - an answer of any status prints its status line; gh then exits 1 for one of 300 or more (a 304 included);
//   - exit 4 is gh's own word for "nobody is signed in here", and nothing was sent;
//   - no status line and any other exit: the request got no answer.
import { Inject, Injectable } from "@nestjs/common";
import type { AppConfig } from "../../config/config.js";
import { CLOCK, type Clock } from "../../core/clock.js";
import { APP_CONFIG, PROCESS_PORT } from "../../core/tokens.js";
import { ghEnv } from "../process/env.js";
import type { ProcessPort, RunResult } from "../process/process.port.js";
import { bodyOf, changes, ProviderError, refusedAnswer, RequestLanes, retryAfter, unanswered, type ProviderAnswer, type ProviderRequest, type ProviderTransport } from "./transport.js";

// The version of the REST API every request names (GitHub supports each for at least 24 months after the next).
export const GITHUB_API_VERSION = "2022-11-28";

const HOST = "github.com";
const TIMEOUT_MS = 30_000;
const MAX_ANSWER = 24 * 1024 * 1024;
const NOT_SIGNED_IN = 4;
// Requests under way at once.
export const GITHUB_LANES = 6;

// What `gh api --include` printed: null when there is no status line.
export function parseGhAnswer(stdout: string): { status: number; headers: Map<string, string>; text: string } | null {
  const first = /^HTTP\/[\d.]+ (\d{3})(?: [^\r\n]*)?\r?\n/.exec(stdout);
  if (first === null) return null;
  const rest = stdout.slice(first[0].length);
  const end = /\r?\n\r?\n/.exec(rest);
  const head = end === null ? rest : rest.slice(0, end.index);
  const headers = new Map<string, string>();
  for (const line of head.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon > 0) headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
  }
  return { status: Number(first[1]), headers, text: end === null ? "" : rest.slice(end.index + end[0].length) };
}

@Injectable()
export class GhTransport implements ProviderTransport {
  readonly provider = "github" as const;
  private readonly lanes: RequestLanes;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(PROCESS_PORT) private readonly process: ProcessPort,
    @Inject(CLOCK) clock: Clock,
  ) {
    this.lanes = new RequestLanes("github", GITHUB_LANES, clock);
  }

  send(profile: string, request: ProviderRequest): Promise<ProviderAnswer> {
    return this.lanes.run(profile, request, () => this.sent(profile, request));
  }

  private async sent(profile: string, request: ProviderRequest): Promise<ProviderAnswer> {
    request.meter?.next();
    const r = await this.run(profile, request);
    if (request.signal?.aborted === true) throw unanswered("github", request, "stopped", "Orbit Web stopped waiting for it");
    const parsed = parseGhAnswer(r.stdout);
    if (parsed === null) throw this.silent(request, r);
    if (r.truncated) throw new ProviderError("github", "GitHub's answer is larger than Orbit Web reads at once", { problem: "invalid_answer", status: parsed.status, mayHaveHappened: changes(request.method) });
    const { status, headers, text } = parsed;
    const answer: ProviderAnswer = { status, headers, body: status === 304 ? null : bodyOf("github", request, status, headers, text), retryAfterMs: retryAfter(headers.get("retry-after")) };
    if (status >= 400 || (status >= 300 && status !== 304)) throw refusedAnswer("github", request, answer);
    request.meter?.heard(answer);
    return answer;
  }

  private run(profile: string, o: ProviderRequest): Promise<RunResult> {
    const headers = ["Accept: application/vnd.github+json", `X-GitHub-Api-Version: ${GITHUB_API_VERSION}`, ...(o.etag ? [`If-None-Match: ${o.etag}`] : [])];
    const args = ["api", "--include", "--hostname", HOST, "--method", o.method ?? "GET", ...headers.flatMap((h) => ["-H", h]), ...(o.body === undefined ? [] : ["--input", "-"]), o.target];
    return this.process.run(this.config.binaries.gh, args, {
      cwd: this.config.controlHome,
      env: ghEnv(this.config, profile),
      timeoutMs: o.timeoutMs ?? TIMEOUT_MS,
      maxOutputBytes: MAX_ANSWER,
      ...(o.body === undefined ? {} : { input: JSON.stringify(o.body) }),
      ...(o.signal === undefined ? {} : { signal: o.signal }),
    });
  }

  private silent(request: ProviderRequest, r: RunResult): ProviderError {
    if (r.code === NOT_SIGNED_IN) return new ProviderError("github", "Nobody is signed in to GitHub here any more", { problem: "unauthorized" });
    if (r.spawnError !== null) return new ProviderError("github", "GitHub CLI could not be started on this server", { problem: "unavailable" });
    return unanswered("github", request, "unavailable", r.timedOut ? "the request timed out" : "the connection failed");
  }
}
