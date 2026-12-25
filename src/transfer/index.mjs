// THE COMMANDS of a transfer, once: what each runs, what a terminal is told of its answer, and whether it can write.
// cli/transfer.mjs prints them, and anything else that offers a transfer calls these very functions -- there is no second
// way to move a project's intelligence.
//
//   COMMANDS[name] = { run(world, args), say(result), writes, code?(result) }
//
// `world` is what a composition root binds, once per command (skills/orbit-transfer/bind.mjs transferWorld):
//
//   here              the checkout it was asked in: { name, key, identity, relationTo(commit) } -- null outside one
//   reads()           -> { providers, t, notes, names, meanwhile }: every owner and the room, on a disk nothing can write
//                     to; `notes` is what an owner could not read as it was asked, `names(value)` whether a value names a
//                     machine known here, a folder of this one or its user (src/transfer/guard.mjs namesThisMachine), and
//                     `meanwhile()` what other sessions brought in or took back since the first look at any of it was
//                     about to be taken (src/transfer/apply.mjs watched)
//   writes()          -> the same, writing
//   undoes()          -> the same, and sure of each record it writes before that has its name (src/store/atomic.mjs)
//   files, at(path)   the disk a person's own file is on, and where a word of theirs points
//   stores            the folders the store lies in here, the inner one first: what no message says
//   ships(capability) whether every machine with Orbit on it has that
//   door, actor(planId, preview)   who asks, and -- once a person has to -- what this could establish about them
//   now(), engine
import { takenBackBy } from "./apply.mjs";
import { accountOf, historyOf } from "./account.mjs";
import { atHome, exporting, listing } from "./export.mjs";
import { importing, inspecting, verifying } from "./import.mjs";
import { blockedBy, insideStore } from "./machine.mjs";
import { requestOf } from "./request.mjs";
import { sayAccount, sayExport, sayHistory, sayImport, sayList, sayLook, sayVerify } from "./views.mjs";

const portsOf = async (world, how) => (atHome(world), { ...(await world[how]()), files: world.files });

const history = async (world) => historyOf((await portsOf(world, "reads")).t);

const status = async (world, { word }) => accountOf(await portsOf(world, "reads"), word);

async function rolledBack(world, { word }) {
  const ports = await portsOf(world, "undoes");
  return accountOf(ports, takenBackBy(ports.t, ports.providers, word, world.door).id);
}

const asked = (name, does) => async (world, args) => {
  try { return await does(world, requestOf(name, args)); }
  catch (e) { throw insideStore(blockedBy(e), world.stores); }
};

const SAID = {
  list: { does: listing, say: sayList, writes: false },
  export: { does: exporting, say: sayExport, writes: true },
  inspect: { does: inspecting, say: sayLook, writes: false },
  verify: { does: verifying, say: sayVerify, writes: false, code: (x) => (x.state === "BROKEN" ? 1 : 0) },
  import: { does: importing, say: sayImport, writes: true },
  history: { does: history, say: sayHistory, writes: false },
  status: { does: status, say: sayAccount, writes: false },
  rollback: { does: rolledBack, say: sayAccount, writes: true },
};

export const COMMANDS = Object.freeze(Object.fromEntries(Object.entries(SAID).map(([name, { does, ...row }]) => [name, { run: asked(name, does), ...row }])));

export const COMMAND_NAMES = Object.keys(COMMANDS);
