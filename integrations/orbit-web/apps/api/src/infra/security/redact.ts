// Masking by SHAPE. Text a process printed (a CLI's sign-in output, Claude Code's stream, a tool's output) passes
// through here before it is stored, logged or sent to the browser, so a credential that ends up in it -- a token a
// command echoed, a key in a file the model read -- is not carried further. The patterns are shapes a credential has,
// never names of a product's accounts.

// Where a credential's shape may begin: after anything that is not a letter or a digit -- or right after an escape of
// JSON text (a stream line, a tool's input), where `\n`, `\t` or `\u0007` puts a letter just before it. (A word boundary
// alone missed every credential at the start of a line of JSON-escaped text.)
const START = String.raw`(?:(?<![A-Za-z0-9])|(?<=\\[nrtbf])|(?<=\\u[0-9A-Fa-f]{4}))`;
const shape = (body: string): RegExp => new RegExp(START + body, "g");

const TOKEN_SHAPES: { re: RegExp; as: string; spoken?: true }[] = [
  // Orbit Web's own Enterprise API keys (orbk_<key id>_<secret>), whole or cut short.
  { re: shape(String.raw`orbk_[0-9a-f]{8}-[0-9a-f-]{27}_[A-Za-z0-9_-]+`), as: "[redacted-orbit-key]" },
  // An event source's signing secret (orbwh_<secret>, 0.8.2), whole or cut short.
  { re: shape(String.raw`orbwh_[A-Za-z0-9_-]{16,}`), as: "[redacted-webhook-secret]" },
  // GitHub tokens: classic and OAuth (gho_, ghp_, ghu_, ghs_, ghr_) and fine-grained personal access tokens.
  { re: shape(String.raw`gh[pousr]_[A-Za-z0-9]{30,255}\b`), as: "[redacted-github-token]" },
  { re: shape(String.raw`github_pat_[A-Za-z0-9_]{22,255}\b`), as: "[redacted-github-token]" },
  // Anthropic API keys and OAuth tokens (sk-ant-api03-…, sk-ant-oat01-…).
  { re: shape(String.raw`sk-ant-[A-Za-z0-9_-]{16,}`), as: "[redacted-anthropic-key]" },
  // A JSON Web Token.
  { re: shape(String.raw`eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*`), as: "[redacted-jwt]" },
  // Cloud access key ids.
  { re: shape(String.raw`(?:AKIA|ASIA)[0-9A-Z]{16}\b`), as: "[redacted-access-key]" },
  // A PEM private key, whole.
  { re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, as: "[redacted-private-key]" },
  // HTTP authorization values. (`spoken`: people write these words without giving anything away.)
  { re: shape(String.raw`(Bearer|token)\s+(?!\[redacted)[A-Za-z0-9._~+/=-]{16,}`), as: "$1 [redacted]", spoken: true },
  { re: shape(String.raw`Basic\s+[A-Za-z0-9+/]{12,}={0,2}`), as: "Basic [redacted]", spoken: true },
  // Credentials inside a URL: https://user:secret@host
  { re: shape(String.raw`(https?:\/\/)[^\s/@:]+:[^\s/@]+@`), as: "$1[redacted]@" },
];

// An environment assignment of a secret-named variable (`GH_TOKEN=…`, `ANTHROPIC_API_KEY: …`), or of headers handed to a
// client (`…_HEADERS=…`, which carry a credential in whatever scheme), the likeliest way a credential reaches a shell's
// output. Its value may be quoted as JSON text quotes it (`\"…\"`), as well as plainly.
const ASSIGNMENT = new RegExp(
  START +
    String.raw`([A-Z][A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIALS?|HEADERS))(\s*[:=]\s*)(?!\[redacted)(\\"(?:(?!\\")[^"\n])*\\"|"[^"\n]*"|'[^'\n]*'|[^\s"',;}]+)`,
  "g",
);

// For code shown as code (a diff): only what is unmistakably a credential, so the file reads as it is.
export function redactShapes(text: string): string {
  return TOKEN_SHAPES.reduce((s, p) => s.replace(p.re, p.as), text);
}

// For everything a process printed.
export function redactSecrets(text: string): string {
  return redactShapes(text).replace(ASSIGNMENT, "$1$2[redacted]");
}

// For what a person wrote in their own words (0.9.1). They may speak of a token without giving one ("the token
// authentication-service is down", "API_KEY: see the vault"): what follows such a word is one where a digit is in it, or --
// of a name that is assigned something -- where it is long.
export function redactWritten(text: string): string {
  const shapes = TOKEN_SHAPES.reduce((s, { re, as, spoken }) => s.replace(re, (m: string, ...rest: unknown[]) => (spoken === true && !/\d/.test(m) ? m : as.replace("$1", typeof rest[0] === "string" ? rest[0] : ""))), text);
  return shapes.replace(ASSIGNMENT, (m: string, name: string, is: string, value: string) => (/\d/.test(value) || value.length >= 16 ? `${name}${is}[redacted]` : m));
}

// Cuts text to a bound (in UTF-16 code units), saying whether it was cut.
export function bounded(text: string, max: number): { text: string; truncated: boolean } {
  return text.length <= max ? { text, truncated: false } : { text: text.slice(0, max), truncated: true };
}

// The last lines of a process's output, redacted and bounded: what an error message may quote.
export function tail(text: string, lines = 8, max = 2_000): string {
  const kept = redactSecrets(text).trimEnd().split("\n").slice(-lines).join("\n");
  return kept.length > max ? kept.slice(kept.length - max) : kept;
}
