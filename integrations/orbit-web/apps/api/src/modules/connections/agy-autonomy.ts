// GOOGLE ANTIGRAVITY'S AUTO MODE, AS ORBIT WEB ASKS FOR IT (ADR 0061, point 4, second amendment of 2026-12-02): an
// Autonomous run of agy in a container of its own starts in agy's own Auto mode where agy says Auto holds for this
// connection there, and with every approval skipped (`--dangerously-skip-permissions`) where it does not; a run no
// container of its own holds starts in agy's own default, never the bypass (agy-agent.ts AgyMode, agyAutonomousMode).
// Observed on agy 1.5.21, on macOS and in a container hardened as Orbit Web's are, never read from documentation alone:
//
//   * Asked for Auto (`--mode auto`) where it does not hold, agy does not fail: it says why on stderr and carries on in its
//     default mode -- "warning: --mode auto is not available for this account; continuing in the default mode." (seen in
//     both places); the binary's other words for it include "… because the terminal sandbox is not available on this host
//     …" and "… (rollout flag off) …". Auto runs commands in agy's terminal sandbox, which needs user namespaces, and
//     Orbit Web's containers have none (`unshare -Ur`: "Operation not permitted"; agy's own `--sandbox` cannot run a
//     single command there): in every one of them the answer is no.
//   * It says so as it starts: a start whose input is closed at once -- no turn -- prints that line and its `init`, exits
//     0 and asks no model. That start, of the run's own command line in `--mode auto`, is the check.
//   * Anything but agy starting without that line (a start that failed, timed out, or printed no `init`) is not Auto.
import type { ProcessPort } from "../../infra/process/process.port.js";
import { redactSecrets } from "../../infra/security/redact.js";
import type { AgyMode } from "./agy-agent.js";

// The modes an Autonomous answer (a research question, a CEO's) may start in, wherever it runs -- so the ones its proof
// of what it is offered is observed in.
export const AGY_ANSWER_MODES: readonly AgyMode[] = ["auto", "bypass", "default"];

export type AgyAuto = "yes" | "no" | "unknown";

export interface AgyAutoVerdict {
  auto: AgyAuto;
  // agy's own words when it said no, or why it could not be asked; null when Auto holds.
  reason: string | null;
}

// agy's line that `--mode auto` did not hold: the mode it carried on in instead, or that the flag did nothing.
const FELL_BACK = /--mode auto\b[^\n]*?(?:continuing in the default mode|has no effect)[^\n]*/i;

// What agy said against Auto, in its own words (masked, bounded) -- or null when it said nothing of the kind.
export function agyFellBack(output: string): string | null {
  const said = FELL_BACK.exec(output);
  return said === null ? null : redactSecrets(said[0].trim()).slice(0, 300);
}

function isInit(line: string): boolean {
  try {
    const event: unknown = JSON.parse(line);
    return typeof event === "object" && event !== null && (event as { event?: unknown }).event === "init";
  } catch {
    return false;
  }
}

// One start's answer: agy started (its `init`) and said nothing against Auto -- yes; it said Auto does not hold -- no,
// in its words; anything else -- unknown, which is not Auto either.
export function readAgyAutoCheck(r: { stdout: string; stderr: string; code: number | null; signal: string | null; spawnError: string | null; timedOut: boolean }): AgyAutoVerdict {
  const said = agyFellBack(r.stderr) ?? agyFellBack(r.stdout);
  if (said !== null) return { auto: "no", reason: said };
  if (r.spawnError !== null) return { auto: "unknown", reason: `Google Antigravity could not be started (${r.spawnError})` };
  if (r.timedOut) return { auto: "unknown", reason: "Google Antigravity did not finish starting in time" };
  if (r.code !== 0 || !r.stdout.split("\n").some(isInit)) return { auto: "unknown", reason: `Google Antigravity did not start as asked (${r.signal !== null ? `stopped by ${r.signal}` : `exit ${String(r.code)}`})` };
  return { auto: "yes", reason: null };
}

const CHECK_OUTPUT_LIMIT = 64 * 1024;
export const AGY_AUTO_CHECK_MS = 30_000;

// The check: the run's own command line in `--mode auto` (agyRunArgs, no conversation resumed), started where the run
// runs, in its home and with its environment -- its input closed at once, so no turn is ever asked.
export async function checkAgyAuto(port: ProcessPort, o: { agy: string; args: readonly string[]; cwd: string; env: Record<string, string>; timeoutMs?: number }): Promise<AgyAutoVerdict> {
  const at = o.args.indexOf("--mode");
  if (at < 0 || o.args[at + 1] !== "auto" || o.args.includes("--conversation")) throw new Error("the Auto check is a start of a new conversation in agy's Auto mode");
  let stdout = "";
  let stderr = "";
  let timedOut = false;
  const child = port.spawn(o.agy, o.args, { cwd: o.cwd, env: o.env });
  child.onStdout((chunk) => {
    if (stdout.length < CHECK_OUTPUT_LIMIT) stdout += chunk;
  });
  child.onStderr((chunk) => {
    if (stderr.length < CHECK_OUTPUT_LIMIT) stderr += chunk;
  });
  child.closeInput();
  const limit = setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
  }, o.timeoutMs ?? AGY_AUTO_CHECK_MS);
  const exit = await child.exited;
  clearTimeout(limit);
  return readAgyAutoCheck({ stdout, stderr, code: exit.code, signal: exit.signal, spawnError: exit.spawnError, timedOut });
}

// How long an answer is kept: agy's yes or no for an hour, anything else for five minutes.
const KEEP_MS: Readonly<Record<AgyAuto, number>> = { yes: 60 * 60_000, no: 60 * 60_000, unknown: 5 * 60_000 };

interface Kept {
  at: number;
  verdict: Promise<AgyAutoVerdict>;
  settled: AgyAutoVerdict | null;
}

// THE ANSWERS, per connection -- each asked in a run sandbox, the one place a check runs (every one of them a container
// made from the same image and hardening): asked when none is kept -- the callers that ask at once share one check --
// and kept for KEEP_MS.
export class AgyAutoModes {
  private readonly kept = new Map<string, Kept>();

  constructor(private readonly now: () => number = Date.now) {}

  // The mode an Autonomous run in a container of its own starts in: Auto where agy said it holds; every approval skipped
  // anywhere else, with agy's words for why not.
  async modeFor(o: { connectionId: string; check: () => Promise<AgyAutoVerdict> }): Promise<{ mode: "auto" | "bypass"; reason: string | null }> {
    const verdict = await this.verdict(o.connectionId, o.check);
    return verdict.auto === "yes" ? { mode: "auto", reason: null } : { mode: "bypass", reason: verdict.reason };
  }

  // A run started in Auto whose own output showed agy did not hold it: the next run asks again.
  forget(connectionId: string): void {
    this.kept.delete(connectionId);
  }

  private verdict(key: string, check: () => Promise<AgyAutoVerdict>): Promise<AgyAutoVerdict> {
    const held = this.kept.get(key);
    if (held !== undefined && (held.settled === null || this.now() - held.at < KEEP_MS[held.settled.auto])) return held.verdict;
    const verdict: Promise<AgyAutoVerdict> = check()
      .catch((err: unknown): AgyAutoVerdict => ({ auto: "unknown", reason: `the check failed: ${err instanceof Error ? err.message : String(err)}` }))
      .then((v) => {
        const now = this.kept.get(key);
        if (now !== undefined && now.verdict === verdict) now.settled = v;
        return v;
      });
    this.kept.set(key, { at: this.now(), verdict, settled: null });
    return verdict;
  }
}

// THE RULE, in one place: the mode an Autonomous run of agy starts in, by what holds it. In a container of its own (a
// run sandbox): agy's Auto mode where agy says it holds for the connection there, every approval skipped where it does
// not -- or where nothing here can ask agy (`modes` null). Anywhere else (Orbit Web's own place): agy's own default,
// asked nothing -- the bypass never runs where no container of the run's own holds what it does.
export async function agyAutonomousMode(o: { contained: boolean; modes: AgyAutoModes | null; connectionId: string; check: () => Promise<AgyAutoVerdict> }): Promise<"auto" | "bypass" | "default"> {
  if (!o.contained) return "default";
  if (o.modes === null) return "bypass";
  return (await o.modes.modeFor({ connectionId: o.connectionId, check: o.check })).mode;
}
