// Thin CLI boundary for commands that can refuse a destination before writing.
import { Blocked, Refused, outcomeOf } from "../errors.mjs";
import { engined } from "../engined.mjs";
import { printable } from "../printable.mjs";
import { pluginRoot } from "../version.mjs";

// Handles a synchronous main and an async one alike. Loading a project's own
// extensions is the one async thing this engine does (importing a module is),
// and an entry point that awaits it must still turn a Refused into exit 2 --
// which a bare try/catch around a promise would silently stop doing.
export function command(main) {
  try { return settled(main()); }
  catch (e) { return stopped(e); }
}

const settled = (result) => (result && typeof result.then === "function" ? result.catch(stopped) : result);

function stopped(error) {
  const e = outcomeOf(error);
  if (!(e instanceof Refused) && !(e instanceof Blocked)) throw legible(e);
  console.error(printable(engined(e.message, pluginRoot())));
  process.exitCode = e instanceof Refused ? 2 : 3;
}

// A defect keeps its trace, which is how somebody finds it; the commands it names are read like those of any other line.
const legible = (error) => (error instanceof Error ? Object.assign(error, { message: engined(error.message, pluginRoot()) }) : error);
