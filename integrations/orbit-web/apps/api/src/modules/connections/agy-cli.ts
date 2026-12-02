// GOOGLE ANTIGRAVITY (`agy`), as Orbit Web asks it -- pure: how its subscription is signed in from a connection's card,
// and what `agy models` means. Read from the binary itself (agy 1.5.14 to 1.5.21), never
// from documentation:
//
//   sign-in  agy has no sign-in command. Signed out, `agy -p` prints a Google sign-in URL and "Or, paste the authorization
//            code here and press Enter:" -- but only when its input is a TERMINAL (from a pipe it refuses: "Run 'agy' to
//            log in"), and it waits 60 seconds from printing the URL, whatever it is told (`--print-timeout` ends the
//            sign-in too). So it runs under a pseudo-terminal made by Orbit's own Python (AGY_SIGN_IN_PTY: an argument
//            list, no shell), which turns the terminal's echo off so the pasted code is never printed back.
//            Unconfigured, agy's print mode runs its default agent and its every tool (a person's settings.json may even
//            say `always-proceed`), and a sign-in must never run that beside the server's data. So the PTY stops agy at
//            the first of "Authentication successful" and its stream's `init` event -- printed before any model is
//            asked, also when it was already signed in -- and exits 0; the sign-in is then held to `agy models`. (What a
//            run of agy may do is held elsewhere, by the agent it is started as: agy-agent.ts.)
//            It runs in an empty directory of the connection's home (AGY_SIGN_IN_DIR), never the server's data.
//   status   `agy models` in the connection's home (HOME): signed out it says "Please sign in to view available models";
//            signed in it lists `<id>\t<label>`, one per line. agy names the signed-in Google account in no answer a
//            program can read, so a connection of it is held to ITS OWN sign-in (agyIdentityOf), never to a Google account.
import type { ModelOption } from "@orbit-web/contracts";
import { endedHow, type RunResult } from "../../infra/process/process.port.js";
import { redactSecrets, tail } from "../../infra/security/redact.js";
import type { LoginFields } from "../../common/login-flow.js";
import type { StatusReading } from "./runtimes.js";

// The prompt agy is started with: never asked -- the PTY stops agy before the model is.
export const AGY_SIGN_IN_PROMPT = "Reply with the single word OK.";

// The directory of a connection's home a sign-in runs in: empty, and nothing else of the server's.
export const AGY_SIGN_IN_DIR = "sign-in";

// THE PSEUDO-TERMINAL agy's sign-in runs under (`python3 -c AGY_SIGN_IN_PTY agy -p … --output-format stream-json`):
// copies its input to the terminal and the terminal to its output, echo off; stops agy at "Authentication successful"
// or its first `"event":"init"` (exit 0); otherwise exits with agy's own code.
export const AGY_SIGN_IN_PTY = [
  "import os, pty, select, signal, sys, termios",
  "pid, fd = pty.fork()",
  "if pid == 0:",
  "    a = termios.tcgetattr(0)",
  "    a[3] &= ~termios.ECHO",
  "    termios.tcsetattr(0, termios.TCSANOW, a)",
  "    os.execvp(sys.argv[1], sys.argv[1:])",
  'seen = b""',
  "done = False",
  "inputs = [fd, 0]",
  "while not done:",
  "    ready = select.select(inputs, [], [])[0]",
  "    if 0 in ready:",
  "        data = os.read(0, 4096)",
  "        if data:",
  "            os.write(fd, data)",
  "        else:",
  "            inputs.remove(0)",
  "    if fd in ready:",
  "        try:",
  "            data = os.read(fd, 4096)",
  "        except OSError:",
  '            data = b""',
  "        if not data:",
  "            break",
  "        os.write(1, data)",
  "        seen = (seen + data)[-65536:]",
  "        done = b\"Authentication successful\" in seen or b'\"event\":\"init\"' in seen",
  "if done:",
  "    os.kill(pid, signal.SIGKILL)",
  "    os.waitpid(pid, 0)",
  "    sys.exit(0)",
  "status = os.waitpid(pid, 0)[1]",
  "sys.exit(os.waitstatus_to_exitcode(status) if os.WIFEXITED(status) else 1)",
  "",
].join("\n");

// What Orbit's Python is given to run one sign-in (`program` and its `args`, RUNTIME_SPECS' login) under the PTY -- in
// ISOLATED mode (`-I`): `-c` would otherwise put the working directory first on its module path, and a file planted
// there (`os.py`) would run as Orbit Web; `-I` also ignores every PYTHON* variable and the user's site directory.
export const underPty = (program: string, args: readonly string[]): string[] => ["-I", "-c", AGY_SIGN_IN_PTY, program, ...args];

// eslint-disable-next-line no-control-regex -- the escape character is what a colour code starts with
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;
const plain = (output: string): string => output.replace(ANSI, "");

// What agy's sign-in printed so far: the Google URL, and whether it waits for the code a person pastes back.
export function readAgyLogin(output: string): LoginFields {
  const text = plain(output);
  const url = [...text.matchAll(/(https:\/\/accounts\.google\.com\/\S+)/g)].at(-1)?.[1] ?? null;
  return { url, needsCode: /paste the authorization code/i.test(text) };
}

// One line agy failed with, for a person: its own "Error: …" line, never the stream's JSON.
export function agyFailure(output: string): string | null {
  const lines = plain(output).split("\n").map((l) => l.trim()).filter((l) => l.length > 0 && !l.startsWith("{"));
  const error = lines.filter((l) => /^error:/i.test(l)).at(0) ?? lines.at(-1) ?? null;
  return error === null ? null : redactSecrets(error).slice(0, 300);
}

// ---- status and models -----------------------------------------------------------------------------------------------

export const AGY_STATUS_ARGS = ["models"];
const MODEL_LINE = /^([A-Za-z0-9][A-Za-z0-9._:-]{0,99})\t(.+)$/;
const LABEL_LIMIT = 80;

// The models `agy models` lists (`<id>\t<label>`); null when it listed none.
export function parseAgyModels(stdout: string): ModelOption[] | null {
  const models = plain(stdout)
    .split("\n")
    .map((line) => MODEL_LINE.exec(line.trim()))
    .filter((m): m is RegExpExecArray => m !== null)
    // Autonomous on Antigravity: its tools proceed in the run's own sandbox (agy-chat.ts). The effort is part of the id.
    // eslint-disable-next-line no-control-regex -- a label's control characters are what is removed
    .map((m) => ({ id: m[1] as string, label: redactSecrets((m[2] as string).replace(/[\u0000-\u001f\u007f]/g, " ").trim()).slice(0, LABEL_LIMIT), description: null, efforts: [], autoMode: true }));
  return models.length > 0 ? models : null;
}

// What a connection of agy is held to: its own sign-in (agy names no Google account a program can read).
export const agyIdentityOf = (connectionId: string): { identity: string; identityKey: string } => ({ identity: "the Google account signed in on this connection", identityKey: `agy:connection:${connectionId}` });

// What `agy models` says about a connection's sign-in.
export function readAgyStatus(r: RunResult, connectionId: string): StatusReading {
  const said = plain(`${r.stdout}\n${r.stderr}`);
  if (/please sign in|authentication required|run 'agy' to log in/i.test(said)) return { auth: "disconnected", reason: null, identity: null, identityKey: null };
  const listed = r.code === 0 ? parseAgyModels(r.stdout) : null;
  if (listed !== null) return { auth: "connected", reason: null, ...agyIdentityOf(connectionId) };
  return { auth: "error", reason: redactSecrets(`agy models ${endedHow(r)}: ${tail(r.stderr || r.stdout, 2)}`).slice(0, 300), identity: null, identityKey: null };
}
