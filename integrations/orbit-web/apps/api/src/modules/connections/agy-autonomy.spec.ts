import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExitInfo, ProcessPort } from "../../infra/process/process.port.js";
import { agyRunArgs } from "./agy-agent.js";
import { AgyAutoModes, agyAutonomousMode, agyFellBack, checkAgyAuto, readAgyAutoCheck, type AgyAutoVerdict } from "./agy-autonomy.js";

// What agy 1.5.21 printed, started with `--mode auto` and its input closed (an API key's account; on macOS and in a
// hardened container alike), and the binary's other words for the same: each a no, in agy's own words.
const SEEN = "warning: --mode auto is not available for this account; continuing in the default mode.\n";
const BINARY = [
  "warning: --mode auto is not available because the terminal sandbox is not available on this host; continuing in the default mode.",
  "Print mode: --mode auto is unavailable (terminal sandbox unavailable), continuing in the default mode",
  "--mode auto is unavailable (rollout flag off), continuing in the default mode",
  "--mode auto is not supported headless, continuing in the default mode",
];
const INIT = '{"event":"init","conversation_id":"c-1","init":{"cwd":"/w","agent":"orbit-chat-x","tools":[],"permission_mode":"always-proceed"}}\n';
const ok = { code: 0, signal: null, spawnError: null, timedOut: false };

test("agy's own line against Auto is a no, in its words -- each wording it has; a line about another mode is not", () => {
  assert.deepEqual(readAgyAutoCheck({ ...ok, stdout: INIT, stderr: SEEN }), { auto: "no", reason: "--mode auto is not available for this account; continuing in the default mode." });
  for (const line of BINARY) assert.equal(readAgyAutoCheck({ ...ok, stdout: INIT, stderr: `${line}\n` }).auto, "no", line);
  assert.equal(agyFellBack("warning: --mode plan has no effect while slash command expansion is disabled.\n"), null, "Plan's own warning says nothing of Auto");
  assert.equal(agyFellBack("warning: --mode auto has no effect while something else holds.\n"), "--mode auto has no effect while something else holds.");
  assert.equal(agyFellBack(""), null);
});

test("Auto holds only where agy started and said nothing against it: a failed, cut-off or silent start is not Auto", () => {
  assert.deepEqual(readAgyAutoCheck({ ...ok, stdout: INIT, stderr: "" }), { auto: "yes", reason: null });
  assert.equal(readAgyAutoCheck({ ...ok, stdout: "", stderr: "" }).auto, "unknown", "no init: it did not start as asked");
  assert.equal(readAgyAutoCheck({ ...ok, code: 1, stdout: INIT, stderr: "Error: Agent Not Found" }).auto, "unknown");
  assert.equal(readAgyAutoCheck({ ...ok, timedOut: true, code: null, signal: "SIGKILL", stdout: "", stderr: "" }).auto, "unknown");
  assert.match(readAgyAutoCheck({ ...ok, code: null, spawnError: "ENOENT", stdout: "", stderr: "" }).reason ?? "", /could not be started \(ENOENT\)/);
  assert.equal(readAgyAutoCheck({ ...ok, stdout: `${INIT}${SEEN}`, stderr: "" }).auto, "no", "said on stdout, it still counts");
});

// A port whose one spawn answers as `said` says: its output, its end -- and what it was asked.
function portOf(said: { stdout?: string; stderr?: string; exit?: ExitInfo; never?: boolean }) {
  const asked: { file: string; args: readonly string[]; cwd: string; env: Record<string, string>; closed: boolean; killed: string | null }[] = [];
  const port = {
    spawn: (file: string, args: readonly string[], o: { cwd: string; env: Record<string, string> }) => {
      const call = { file, args, cwd: o.cwd, env: o.env, closed: false, killed: null as string | null };
      asked.push(call);
      let end: (e: ExitInfo) => void = () => undefined;
      const exited = new Promise<ExitInfo>((r) => (end = r));
      if (said.never !== true) setImmediate(() => end(said.exit ?? { code: 0, signal: null, spawnError: null }));
      return {
        pid: 1,
        onStdout: (l: (c: string) => void) => (said.stdout !== undefined ? l(said.stdout) : undefined),
        onStderr: (l: (c: string) => void) => (said.stderr !== undefined ? l(said.stderr) : undefined),
        onExit: () => undefined,
        write: () => undefined,
        closeInput: () => (call.closed = true),
        kill: (s: string) => {
          call.killed = s;
          end({ code: null, signal: s, spawnError: null });
        },
        exited,
      };
    },
  } as unknown as ProcessPort;
  return { port, asked };
}

const autoArgs = agyRunArgs({ model: "gemini-4-neon-high", agent: "orbit-chat-a", settings: { toolPermission: "always-proceed", allow: [], deny: [] }, conversationId: null, mode: "auto" });

test("the check is one start of the run's own command line in Auto mode, its input closed at once -- so no turn is ever asked", async () => {
  const { port, asked } = portOf({ stdout: INIT, stderr: SEEN });
  const v = await checkAgyAuto(port, { agy: "agy", args: autoArgs, cwd: "/w", env: { HOME: "/h" } });
  assert.deepEqual(v.auto, "no");
  assert.deepEqual([asked.length, asked[0]?.file, asked[0]?.args, asked[0]?.cwd, asked[0]?.env, asked[0]?.closed], [1, "agy", autoArgs, "/w", { HOME: "/h" }, true]);
  await assert.rejects(checkAgyAuto(port, { agy: "agy", args: agyRunArgs({ model: "m", agent: "a", settings: { toolPermission: "always-proceed", allow: [], deny: [] }, conversationId: null, mode: "bypass" }), cwd: "/w", env: {} }), /Auto mode/, "only a start in Auto mode is a check");
  await assert.rejects(checkAgyAuto(port, { agy: "agy", args: agyRunArgs({ model: "m", agent: "a", settings: { toolPermission: "always-proceed", allow: [], deny: [] }, conversationId: "c-1", mode: "auto" }), cwd: "/w", env: {} }), /new conversation/, "never a conversation resumed");
});

test("a check that does not end in time is stopped, and is not Auto", async () => {
  const { port, asked } = portOf({ never: true });
  const v = await checkAgyAuto(port, { agy: "agy", args: autoArgs, cwd: "/w", env: {}, timeoutMs: 10 });
  assert.deepEqual([v.auto, asked[0]?.killed], ["unknown", "SIGKILL"]);
});

test("the answers are kept per connection: asked once -- callers at once share it -- Auto only on agy's yes", async () => {
  let now = 0;
  const modes = new AgyAutoModes(() => now);
  let asked = 0;
  const answer = (v: AgyAutoVerdict) => () => {
    asked += 1;
    return new Promise<AgyAutoVerdict>((r) => setImmediate(() => r(v)));
  };
  const no = answer({ auto: "no", reason: "--mode auto is not available for this account; continuing in the default mode." });
  const both = await Promise.all([modes.modeFor({ connectionId: "c1", check: no }), modes.modeFor({ connectionId: "c1", check: no })]);
  assert.deepEqual(both, [{ mode: "bypass", reason: "--mode auto is not available for this account; continuing in the default mode." }, { mode: "bypass", reason: "--mode auto is not available for this account; continuing in the default mode." }]);
  assert.equal(asked, 1, "two runs at once: one check");
  const yes = answer({ auto: "yes", reason: null });
  assert.deepEqual(await modes.modeFor({ connectionId: "c2", check: yes }), { mode: "auto", reason: null }, "another connection is asked on its own");
  assert.equal(asked, 2);
  now = 59 * 60_000;
  assert.equal((await modes.modeFor({ connectionId: "c1", check: yes })).mode, "bypass", "kept for an hour");
  now = 61 * 60_000;
  assert.equal((await modes.modeFor({ connectionId: "c1", check: yes })).mode, "auto", "then asked again");
  assert.equal(asked, 3);
});

test("a check that could not tell is kept five minutes; one that failed is not Auto; forget makes the next run ask again", async () => {
  let now = 0;
  const modes = new AgyAutoModes(() => now);
  let asked = 0;
  const unknown = () => {
    asked += 1;
    return Promise.resolve<AgyAutoVerdict>({ auto: "unknown", reason: "Google Antigravity did not finish starting in time" });
  };
  assert.deepEqual(await modes.modeFor({ connectionId: "c1", check: unknown }), { mode: "bypass", reason: "Google Antigravity did not finish starting in time" });
  now = 4 * 60_000;
  await modes.modeFor({ connectionId: "c1", check: unknown });
  assert.equal(asked, 1);
  now = 6 * 60_000;
  await modes.modeFor({ connectionId: "c1", check: unknown });
  assert.equal(asked, 2);
  const failed = await modes.modeFor({ connectionId: "c9", check: () => Promise.reject(new Error("the sandbox went away")) });
  assert.deepEqual(failed, { mode: "bypass", reason: "the check failed: the sandbox went away" });
  const yes = () => {
    asked += 1;
    return Promise.resolve<AgyAutoVerdict>({ auto: "yes", reason: null });
  };
  await modes.modeFor({ connectionId: "c3", check: yes });
  modes.forget("c3");
  await modes.modeFor({ connectionId: "c3", check: yes });
  assert.equal(asked, 4, "a run whose own output showed agy did not hold Auto: asked again");
});

test("the rule: the bypass only where a container of the run's own holds it -- anywhere else agy's own default, nothing asked", async () => {
  let asked = 0;
  const check = (v: AgyAutoVerdict) => () => {
    asked += 1;
    return Promise.resolve(v);
  };
  const no: AgyAutoVerdict = { auto: "no", reason: "--mode auto is not available because the terminal sandbox is not available on this host; continuing in the default mode." };
  assert.equal(await agyAutonomousMode({ contained: false, modes: new AgyAutoModes(), connectionId: "c1", check: check(no) }), "default", "Orbit Web's own place: never the bypass");
  assert.equal(asked, 0, "and agy is asked nothing there");
  assert.equal(await agyAutonomousMode({ contained: true, modes: new AgyAutoModes(), connectionId: "c1", check: check(no) }), "bypass", "a run sandbox where agy says Auto cannot run");
  assert.equal(await agyAutonomousMode({ contained: true, modes: new AgyAutoModes(), connectionId: "c1", check: check({ auto: "yes", reason: null }) }), "auto");
  assert.equal(await agyAutonomousMode({ contained: true, modes: null, connectionId: "c1", check: check({ auto: "yes", reason: null }) }), "bypass", "nothing here can ask agy: not shown to hold");
  assert.equal(asked, 2);
});
