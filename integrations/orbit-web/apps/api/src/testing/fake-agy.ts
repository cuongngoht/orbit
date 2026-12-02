// A FAKE agy's answer to a start with no turn -- what Orbit Web's Auto check is (modules/connections/agy-autonomy.ts) --
// as agy 1.5.21 answers it (observed on macOS and in a hardened container): its input closed with nothing written, it
// prints its `init` and, started in `--mode auto` where Auto does not hold, its line saying so on stderr; then it exits
// 0, having asked no model. A spec's fake agy calls agyNoTurn first, when its input closes, and drives a turn otherwise.
import type { Call, FakeChild } from "./fake-process.js";

// agy's own words where Auto cannot run: every container Orbit Web makes (no user namespaces).
export const AGY_NO_AUTO = "warning: --mode auto is not available because the terminal sandbox is not available on this host; continuing in the default mode.\n";

const flagOf = (args: readonly string[], name: string): string | null => (args.includes(name) ? (args[args.indexOf(name) + 1] ?? null) : null);

// Whether a start of agy was the Auto check: its mode, and no turn ever written.
export const isAgyCheck = (c: { call: Call; child: FakeChild }): boolean => flagOf(c.call.args, "--mode") === "auto" && c.child.written.length === 0;

// Answers a start with no turn as agy does -- `autoHolds`: whether agy says nothing against Auto there. True when the
// start was one (and has been answered); false when a turn was written (the spec drives it).
export function agyNoTurn(c: FakeChild, call: Call, autoHolds: boolean): boolean {
  if (c.written.join("") !== "") return false;
  c.line({ event: "init", conversation_id: "no-turn", init: { cwd: call.cwd, agent: flagOf(call.args, "--agent") ?? "", tools: [], permission_mode: "request-review" } });
  if (flagOf(call.args, "--mode") === "auto" && !autoHolds) c.stderr(AGY_NO_AUTO);
  c.exit(0);
  return true;
}
