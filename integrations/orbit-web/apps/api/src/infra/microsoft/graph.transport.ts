// REQUESTS TO MICROSOFT GRAPH, for one person with their own access token (0.9.0, ADR 0067 F9). GitHub and Azure DevOps have
// a program that makes a request and keeps the sign-in; for Teams there is none, so Orbit Web asks itself: through its own
// way out (infra/egress/https.ts), of graph.microsoft.com and nobody else, with a token it is given for the one request
// (GRAPH_TOKENS) and that is in no answer, no error and no log.
//
// A TOKEN REFUSED BEFORE ITS TIME says that something about the sign-in changed: a password, an administrator who ended it.
// Another is asked for, once: Microsoft then says whether the sign-in still stands, and the request is made again with it.
import { Inject, Injectable } from "@nestjs/common";
import { CLOCK, type Clock } from "../../core/clock.js";
import { PUBLIC_HTTPS } from "../../core/tokens.js";
import type { HttpAnswer, HttpPort } from "../egress/https.js";
import { EgressError } from "../egress/pinned-request.js";
import { bodyOf, ProviderError, refusedAnswer, RequestLanes, retryAfter, unanswered, type ProviderAnswer, type ProviderRequest, type ProviderTransport } from "../providers/transport.js";

const TEAMS = "microsoft_teams" as const;
export const GRAPH = "https://graph.microsoft.com/v1.0/";

const TIMEOUT_MS = 30_000;
const MAX_ANSWER = 16 * 1024 * 1024;
// Requests under way at once, for everybody.
export const GRAPH_LANES = 8;

// Where the access token of a sign-in comes from, by the handle its owner names it by. `fresh`: asked of Microsoft now,
// whatever is held.
export interface GraphTokens {
  accessToken(handle: string, o: { fresh: boolean }): Promise<string>;
}
export const GRAPH_TOKENS = Symbol("GraphTokens");

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
// Graph puts what it has to say inside `error`, where every other provider here says it at the top.
const plainly = (body: unknown): unknown => (isRecord(body) && isRecord(body.error) ? { message: body.error.message ?? body.error.code } : body);

@Injectable()
export class GraphTransport implements ProviderTransport {
  readonly provider = TEAMS;
  private readonly lanes: RequestLanes;

  constructor(
    @Inject(PUBLIC_HTTPS) private readonly http: HttpPort,
    @Inject(GRAPH_TOKENS) private readonly tokens: GraphTokens,
    @Inject(CLOCK) clock: Clock,
  ) {
    this.lanes = new RequestLanes(TEAMS, GRAPH_LANES, clock);
  }

  // `target`: the path after https://graph.microsoft.com/v1.0/.
  send(handle: string, request: ProviderRequest): Promise<ProviderAnswer> {
    return this.lanes.run(handle, request, async () => {
      try {
        return await this.sent(request, await this.tokens.accessToken(handle, { fresh: false }));
      } catch (err) {
        if (!(err instanceof ProviderError) || err.status !== 401) throw err;
        return await this.sent(request, await this.tokens.accessToken(handle, { fresh: true }));
      }
    });
  }

  private async sent(request: ProviderRequest, token: string): Promise<ProviderAnswer> {
    request.meter?.next();
    const back = await this.asked(request, token);
    const headers = new Map(Object.entries(back.headers));
    const { status } = back;
    const answer: ProviderAnswer = { status, headers, body: plainly(bodyOf(TEAMS, request, status, headers, back.body.toString("utf8"))), retryAfterMs: retryAfter(headers.get("retry-after")) };
    if (status >= 300) throw refusedAnswer(TEAMS, request, answer);
    request.meter?.heard(answer);
    return answer;
  }

  private async asked(request: ProviderRequest, token: string): Promise<HttpAnswer> {
    const body = request.body === undefined ? undefined : JSON.stringify(request.body);
    // Words Microsoft adds to a list later are then named, and not all called "unknown".
    const headers = { authorization: `Bearer ${token}`, accept: "application/json", prefer: "include-unknown-enum-members", ...(body === undefined ? {} : { "content-type": "application/json" }) };
    try {
      const back = await this.http({ method: request.method ?? "GET", url: `${GRAPH}${request.target}`, headers, body, timeoutMs: request.timeoutMs ?? TIMEOUT_MS, maxBytes: MAX_ANSWER, signal: request.signal });
      if (request.signal?.aborted !== true) return back;
    } catch (err) {
      if (request.signal?.aborted !== true) throw this.silent(request, err);
    }
    throw unanswered(TEAMS, request, "stopped", "Orbit Web stopped waiting for it");
  }

  // No answer came. A change that was never sent was not made: that is known.
  private silent(request: ProviderRequest, err: unknown): unknown {
    if (!(err instanceof EgressError)) return err;
    if (err.problem === "too_large") return new ProviderError(TEAMS, "Microsoft Teams' answer is larger than Orbit Web reads at once", { problem: "invalid_answer" });
    const why = err.problem === "timeout" ? "the request timed out" : "the connection failed";
    return err.sent ? unanswered(TEAMS, request, "unavailable", why) : new ProviderError(TEAMS, `Microsoft Teams gave no answer: ${why}`, { problem: "unavailable" });
  }
}
