import assert from "node:assert/strict";
import { test } from "node:test";
import type { RunResult } from "../../infra/process/process.port.js";
import { AGY_SIGN_IN_PTY, agyFailure, agyIdentityOf, parseAgyModels, readAgyLogin, readAgyStatus, underPty } from "./agy-cli.js";
import { RUNTIME_SPECS } from "./runtimes.js";
import { SIGN_IN_READERS, signsInHere } from "./sign-in.js";

const ran = (r: Partial<RunResult>): RunResult => ({ code: 0, signal: null, stdout: "", stderr: "", timedOut: false, spawnError: null, ...r }) as RunResult;

// What agy 1.5.14 printed signed out, under a pseudo-terminal in Orbit Web's image (the URL's challenge shortened).
const AGY_PROMPT = [
  "Authentication required. Please visit the URL to log in:",
  "  https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=1071006060591-x.apps.googleusercontent.com&code_challenge=N_e9&code_challenge_method=S256&prompt=consent&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&state=fxEg",
  "",
  "Waiting for authentication (timeout 60s)...",
  "Or, paste the authorization code here and press Enter:",
  "",
].join("\r\n");

// What it printed for a code Google refused, and the stream's last event.
const AGY_REFUSED = 'Error: authentication failed: token exchange failed: oauth2: "invalid_grant" "Bad Request"\r\nerror: authentication failed or timed out\r\n{"event":"result","result":{"conversation_id":"","status":"ERROR","response":"","error":"authentication failed or timed out"}}\n';

// `agy models` on agy 1.5.20, signed in (shortened).
const AGY_MODELS = "Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-carbon-medium\tGemini 4 Carbon (Medium)\nclaude-opus-5-5-high\tClaude Opus 5.5 (High)\n";

test("agy's sign-in: the Google URL it prints, and that it waits for the code a person pastes back", () => {
  assert.deepEqual(readAgyLogin("Authentication required. Please visit the URL to log in:\r\n"), { url: null, needsCode: false }, "nothing to act on yet");
  const f = readAgyLogin(AGY_PROMPT);
  assert.match(f.url ?? "", /^https:\/\/accounts\.google\.com\/o\/oauth2\/auth\?access_type=offline&.*state=fxEg$/, "the whole URL, without the terminal's carriage return");
  assert.equal(f.needsCode, true);
  assert.equal(SIGN_IN_READERS.agy?.ready(f), true);
  assert.equal(SIGN_IN_READERS.agy?.ready(readAgyLogin(AGY_PROMPT.split("Waiting")[0] as string)), false, "not ready before it asks for the code");
  assert.equal(readAgyLogin(`\u001b[1m${AGY_PROMPT}\u001b[0m`).url, f.url, "a colour code is not part of the URL");
});

test("agy signs in under Orbit's pseudo-terminal, as an argument list, and is stopped before its agent runs anything", () => {
  assert.equal(signsInHere({ runtime: "agy", method: "subscription" }), true);
  assert.equal(signsInHere({ runtime: "agy", method: "api_key" }), false);
  const spec = RUNTIME_SPECS.agy;
  assert.equal(spec.pty, true);
  assert.deepEqual(spec.login, ["-p", "Reply with the single word OK.", "--output-format", "stream-json"], "the unmodified CLI's print mode, which signs in first");
  assert.equal(spec.logout, null, "agy has no sign-out command: Disconnect empties its home");
  const args = underPty("/opt/agy/bin/agy", spec.login as string[]);
  assert.deepEqual([args[0], args[1], args.slice(3)], ["-I", "-c", ["/opt/agy/bin/agy", ...(spec.login as string[])]], "isolated: no working directory on the module path, no PYTHON* variable");
  assert.equal(args[2], AGY_SIGN_IN_PTY);
  // What makes it safe: the echo is off (the code is never printed back), and agy is stopped at the success line or its
  // stream's first event -- before any model is asked, also when it was already signed in.
  assert.match(AGY_SIGN_IN_PTY, /a\[3\] &= ~termios\.ECHO/);
  assert.match(AGY_SIGN_IN_PTY, /b"Authentication successful" in seen or b'"event":"init"' in seen/);
  assert.match(AGY_SIGN_IN_PTY, /os\.kill\(pid, signal\.SIGKILL\)/);
  assert.doesNotMatch(AGY_SIGN_IN_PTY, /"event":'/, "never any event: a failed sign-in's `result` event is not a sign-in");
  assert.equal(RUNTIME_SPECS.claude.pty || RUNTIME_SPECS.codex.pty, false, "the others sign in as themselves");
});

test("why an agy sign-in failed: its own error line, never the stream's JSON", () => {
  assert.equal(agyFailure(AGY_REFUSED), 'Error: authentication failed: token exchange failed: oauth2: "invalid_grant" "Bad Request"');
  assert.equal(agyFailure("Waiting for authentication (timeout 60s)...\r\nError: authentication timed out.\r\nerror: authentication failed or timed out\r\n"), "Error: authentication timed out.");
  assert.equal(agyFailure(""), null);
});

test("`agy models`: signed out, signed in with the account's own models, or an answer Orbit cannot read", () => {
  const out = readAgyStatus(ran({ code: 1, stdout: "Fetching available models...\n", stderr: "Error: Please sign in to view available models. Launch the CLI without arguments to sign in.\n" }), "c-1");
  assert.deepEqual(out, { auth: "disconnected", reason: null, identity: null, identityKey: null });
  const signedIn = readAgyStatus(ran({ stdout: AGY_MODELS }), "c-1");
  assert.deepEqual(signedIn, { auth: "connected", reason: null, ...agyIdentityOf("c-1") });
  assert.equal(agyIdentityOf("c-1").identityKey, "agy:connection:c-1", "held to its own sign-in: agy names no Google account");
  assert.notEqual(agyIdentityOf("c-1").identityKey, agyIdentityOf("c-2").identityKey);
  assert.equal(readAgyStatus(ran({ code: 0, stdout: "Fetching available models...\n" }), "c-1").auth, "error", "no model listed: not called connected");
  assert.equal(readAgyStatus(ran({ code: 2, stderr: "boom" }), "c-1").auth, "error");
  assert.deepEqual(
    parseAgyModels(AGY_MODELS)?.map((m) => [m.id, m.label, m.efforts.length]),
    [
      ["gemini-4-neon-high", "Gemini 4 Neon (High)", 0],
      ["gemini-4-carbon-medium", "Gemini 4 Carbon (Medium)", 0],
      ["claude-opus-5-5-high", "Claude Opus 5.5 (High)", 0],
    ],
  );
  assert.equal(parseAgyModels("Fetching available models...\n"), null);
  assert.equal(parseAgyModels("bad id with spaces\tLabel\n"), null, "only an id of the CLI's shape");
});
