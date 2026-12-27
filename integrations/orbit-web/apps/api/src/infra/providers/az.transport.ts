// REQUESTS TO AZURE DEVOPS'S REST API, MADE BY THE AZURE CLI: `az rest --resource <Azure DevOps>` sends one with a token
// it gets for itself from the sign-in its configuration directory holds. Orbit Web is never given that token.
//
// `az rest` prints only the body, and only of an answer it accepts; its status and headers are in what `--debug` writes to
// the error stream. As the real CLI (2.91.0) writes them, one per line:
//
//   INFO: cli.azure.cli.core.util: Response status: 200
//   INFO: cli.azure.cli.core.util: Response headers:
//   INFO: cli.azure.cli.core.util:     'content-type': 'application/json; charset=utf-8'
//   INFO: cli.azure.cli.core.util: Response content:
//   INFO: cli.azure.cli.core.util: {"count":1,...}
//
// The FIRST status line is the answer's: the request (its body one line of JSON, so it cannot hold a line of its own) is
// written before it, and the answer's own text after. No status line: the request got no answer. The debug output also
// holds the request's headers, so it is read here and never logged, kept or shown.
import { Inject, Injectable } from "@nestjs/common";
import { isGuid } from "@orbit-web/contracts";
import type { AppConfig } from "../../config/config.js";
import { CLOCK, type Clock } from "../../core/clock.js";
import { APP_CONFIG, PROCESS_PORT } from "../../core/tokens.js";
import { azureEnv } from "../process/env.js";
import type { ProcessPort, RunResult } from "../process/process.port.js";
import { bodyOf, changes, ProviderError, refusedAnswer, RequestLanes, retryAfter, unanswered, type ProviderAnswer, type ProviderRequest, type ProviderTransport } from "./transport.js";

// The Azure DevOps resource a token is for (Microsoft Learn: "Issue Entra tokens with Azure CLI").
export const AZURE_DEVOPS_RESOURCE = "499b84ac-1321-427f-aa17-267ca6975798";

const TIMEOUT_MS = 60_000;
const MAX_ANSWER = 24 * 1024 * 1024;
// Requests under way at once: each starts the Azure CLI, about a second of a processor and a hundred megabytes.
export const AZURE_LANES = 4;

const LINE = "INFO: cli.azure.cli.core.util: ";
const STATUS = /^INFO: cli\.azure\.cli\.core\.util: Response status: (\d{3})\r?$/;
const HEADER = /^INFO: cli\.azure\.cli\.core\.util: {5}('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"): ('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")\r?$/;

// What the CLI says when the profile holds no sign-in it can use: nobody signed in, or Microsoft wants the person back.
const NEEDS_SIGN_IN = /\baz login\b|\bAADSTS\d{4,}\b|interaction_required|invalid_grant/i;

// A string as Python prints it: single quotes, or double ones when it holds a single quote.
const python = (quoted: string): string => quoted.slice(1, -1).replace(/\\(.)/g, "$1");

// The answer in what `az rest --debug` wrote: null when it says no status.
export function parseAzAnswer(stderr: string): { status: number; headers: Map<string, string>; text: string } | null {
  const lines = stderr.split("\n");
  const at = lines.findIndex((l) => STATUS.test(l));
  if (at === -1) return null;
  const headers = new Map<string, string>();
  let i = at + 1;
  for (; i < lines.length && !(lines[i] as string).startsWith(`${LINE}Response content:`); i += 1) {
    const m = HEADER.exec(lines[i] as string);
    if (m !== null) headers.set(python(m[1] as string).toLowerCase(), python(m[2] as string));
  }
  const content = lines[i + 1] ?? "";
  return { status: Number((STATUS.exec(lines[at] as string) as RegExpExecArray)[1]), headers, text: content.startsWith(LINE) ? content.slice(LINE.length) : "" };
}

// `az account show --output json`: the tenant and the user name of the profile's sign-in.
export function parseAzAccount(stdout: string): { tenant: string; user: string } | null {
  try {
    const v = JSON.parse(stdout) as { tenantId?: unknown; user?: { name?: unknown } | null } | null;
    const tenant = v?.tenantId;
    const user = v?.user?.name;
    return typeof tenant === "string" && isGuid(tenant) && typeof user === "string" && user !== "" ? { tenant: tenant.toLowerCase(), user } : null;
  } catch {
    return null;
  }
}

// The lines the CLI itself calls errors (never the debug lines, which quote the request).
export const azErrors = (stderr: string): string =>
  stderr
    .split("\n")
    .filter((l) => l.startsWith("ERROR: "))
    .join("\n");

export const azNeedsSignIn = (stderr: string): boolean => NEEDS_SIGN_IN.test(azErrors(stderr));

@Injectable()
export class AzTransport implements ProviderTransport {
  readonly provider = "azure_devops" as const;
  private readonly lanes: RequestLanes;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(PROCESS_PORT) private readonly process: ProcessPort,
    @Inject(CLOCK) clock: Clock,
  ) {
    this.lanes = new RequestLanes("azure_devops", AZURE_LANES, clock);
  }

  send(profile: string, request: ProviderRequest): Promise<ProviderAnswer> {
    return this.lanes.run(profile, request, () => this.sent(profile, request));
  }

  private async sent(profile: string, request: ProviderRequest): Promise<ProviderAnswer> {
    request.meter?.next();
    const r = await this.run(profile, request);
    if (request.signal?.aborted === true) throw unanswered("azure_devops", request, "stopped", "Orbit Web stopped waiting for it");
    const parsed = parseAzAnswer(r.stderr);
    if (parsed === null) throw this.silent(request, r);
    if (r.truncated) throw new ProviderError("azure_devops", "Azure DevOps's answer is larger than Orbit Web reads at once", { problem: "invalid_answer", status: parsed.status, mayHaveHappened: changes(request.method) });
    const { status, headers } = parsed;
    // An answer the CLI accepted is on its standard output; one it did not is only in the debug output.
    const text = status >= 200 && status < 300 ? r.stdout : parsed.text;
    const answer: ProviderAnswer = { status, headers, body: bodyOf("azure_devops", request, status, headers, text), retryAfterMs: retryAfter(headers.get("retry-after")) };
    if (status >= 300) throw refusedAnswer("azure_devops", request, answer);
    request.meter?.heard(answer);
    return answer;
  }

  // Whose sign-in the profile holds, as the CLI keeps it (nothing is asked of Microsoft): the tenant it is for, and the
  // name the person signed in with.
  async account(profile: string, signal?: AbortSignal): Promise<{ tenant: string; user: string }> {
    const r = await this.process.run(this.config.binaries.az, ["account", "show", "--output", "json"], { cwd: this.config.controlHome, env: azureEnv(this.config, profile), timeoutMs: TIMEOUT_MS, ...(signal === undefined ? {} : { signal }) });
    const request: ProviderRequest = { target: "az account show" };
    if (signal?.aborted === true) throw unanswered("azure_devops", request, "stopped", "Orbit Web stopped waiting for it");
    const account = r.code === 0 ? parseAzAccount(r.stdout) : null;
    if (account !== null) return account;
    throw r.code === 0 ? new ProviderError("azure_devops", "What the Azure CLI says of its sign-in could not be read", { problem: "invalid_answer" }) : this.silent(request, r);
  }

  private run(profile: string, o: ProviderRequest): Promise<RunResult> {
    const body = o.body === undefined ? [] : ["--body", "@-", "--headers", "Content-Type=application/json"];
    const args = ["rest", "--debug", "--method", (o.method ?? "GET").toLowerCase(), "--url", o.target, "--resource", AZURE_DEVOPS_RESOURCE, ...body, "--output", "json"];
    return this.process.run(this.config.binaries.az, args, {
      cwd: this.config.controlHome,
      env: azureEnv(this.config, profile),
      timeoutMs: o.timeoutMs ?? TIMEOUT_MS,
      maxOutputBytes: MAX_ANSWER,
      ...(o.body === undefined ? {} : { input: JSON.stringify(o.body) }),
      ...(o.signal === undefined ? {} : { signal: o.signal }),
    });
  }

  private silent(request: ProviderRequest, r: RunResult): ProviderError {
    if (r.spawnError !== null) return new ProviderError("azure_devops", "The Azure CLI is not installed on this server", { problem: "unavailable", hint: "cli_missing" });
    // The CLI gets its token before it sends anything: this request was not sent.
    if (azNeedsSignIn(r.stderr)) return new ProviderError("azure_devops", "Microsoft no longer accepts this sign-in", { problem: "unauthorized" });
    return unanswered("azure_devops", request, "unavailable", r.timedOut ? "the request timed out" : "the connection failed");
  }
}
