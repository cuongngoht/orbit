// CLI FAILURE DIAGNOSTIC CLASSIFIER (Execution context, pure domain):
// Turns raw AI CLI exit + stream-error + redacted stderr observations into concise, deduplicated,
// actionable failure messages (classifying provider quota/rate limits and auth failures instead of
// leaking truncated raw JSON blobs). Pure functions only -- zero I/O.

export type CliFailureKind = "provider_quota" | "provider_auth" | "cli_error";

export interface CliFailureObservation {
  readonly isError: boolean;
  readonly subtype: string | null;
  readonly text: string | null;
  readonly signal: string | null;
  readonly exitCode: number | null;
  readonly stderrTail: string;
}

export interface ClassifiedCliFailure {
  readonly kind: CliFailureKind;
  readonly detail: string;
}

interface FailureRule {
  readonly kind: CliFailureKind;
  readonly matches: (combined: string) => boolean;
  readonly format: (combined: string) => string;
}

export const QUOTA_PATTERN =
  /resource_exhausted|\bcode\s*429\b|\b429\b.*(?:quota|rate.?limit|too many requests)|\bquota reached\b|quota exceeded|rate.?limit(?:ed| exceeded)?|\busage limit\b|\bhit your (?:\w+ )?limit\b/i;
export const RESET_WINDOW_PATTERN = /resets?\s+in\s+([0-9]+[dhms](?:\s*[0-9]+[dhms])*)/i;
const AUTH_PATTERN =
  /\bunauthenticated\b|\bstatus["']?\s*[:=]\s*["']?401\b|\binvalid api key\b|\bnot signed in\b|\bsign in again\b|\btoken expired\b/i;

const FAILURE_RULES: readonly FailureRule[] = [
  {
    kind: "provider_quota",
    matches: (combined) => QUOTA_PATTERN.test(combined),
    format: (combined) => {
      const resetMatch = RESET_WINDOW_PATTERN.exec(combined);
      const resetHint = resetMatch !== null ? ` (resets in ${resetMatch[1]})` : "";
      return `AI model quota reached${resetHint}. Switch this employee's model or AI connection in their profile, click Repin so the next attempt uses the updated profile, then retry.`;
    },
  },
  {
    kind: "provider_auth",
    matches: (combined) => AUTH_PATTERN.test(combined),
    format: () => "AI connection authentication failed. Reconnect the AI connection in Settings → AI Connections, then retry.",
  },
];

export function classifyCliFailure(obs: CliFailureObservation): ClassifiedCliFailure {
  const text = (obs.text ?? "").trim();
  const tail = obs.stderrTail.trim();
  const combined = `${text}\n${tail}`;
  for (const rule of FAILURE_RULES) {
    if (rule.matches(combined)) {
      return { kind: rule.kind, detail: rule.format(combined) };
    }
  }
  const why = obs.isError
    ? `the AI CLI reported an error (${obs.subtype ?? "error"})${text.length > 0 ? `: ${text.slice(0, 300)}` : ""}`
    : obs.signal !== null
      ? `the AI CLI was stopped by ${obs.signal}`
      : `the AI CLI exited with code ${String(obs.exitCode)}`;
  const cleanTail = tail.slice(0, 300);
  const redundantTail = cleanTail.length > 0 && text.length > 0 && cleanTail.toLowerCase().includes(text.slice(0, 80).toLowerCase());
  const detail = `${why}${cleanTail.length > 0 && !redundantTail ? ` (${cleanTail})` : ""}.`;
  return { kind: "cli_error", detail };
}

// What an AI CLI says it waits for outside while it goes on trying -- its provider not reached, a limit --, until the
// next thing it does (null). As OBSERVED behind a way out that refused every host: codex-cli 0.169.0 says it in an
// `error` line and waits for the network without an end of its own; Claude Code 2.1.328 says each of its ten tries, and
// then gives up by itself. The words of an `error` line are the CLI's: whoever shows them takes secrets out first, so
// they are kept whole here.
export function waitsFor(before: string | null, line: Readonly<Record<string, unknown>>): string | null {
  if (line.type === "error" && typeof line.message === "string") return line.message.replace(/\s+/g, " ").trim() || null;
  if (line.type !== "system") return null;
  if (line.subtype !== "api_retry") return before;
  return `${String(line.attempt)} of ${String(line.max_retries)} tries failed${typeof line.error_status === "number" ? ` (HTTP ${line.error_status})` : ""}`;
}

const WAIT_LENGTH = 300;

// Said of a run whose own time limit stopped it while it waited: a limit alone would hide what it was that never came.
export function stillWaited(waiting: string | null): string | null {
  if (waiting === null) return null;
  const said = waiting.length <= WAIT_LENGTH ? waiting : `${waiting.slice(0, WAIT_LENGTH).replace(/\s+\S*$/, "")}\u2026`;
  return `It was still waiting for its AI provider when its time was over: ${said}${/[.!?\u2026]$/.test(said) ? "" : "."}`;
}
