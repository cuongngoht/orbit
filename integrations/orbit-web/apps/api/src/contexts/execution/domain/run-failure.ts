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

const QUOTA_PATTERN =
  /resource_exhausted|\bcode\s*429\b|\b429\b.*(?:quota|rate.?limit|too many requests)|individual quota reached|quota exceeded|rate.?limit(?:ed| exceeded)?/i;
const RESET_WINDOW_PATTERN = /resets?\s+in\s+([0-9]+[dhms](?:\s*[0-9]+[dhms])*)/i;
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
