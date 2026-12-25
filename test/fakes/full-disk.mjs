// PRELOADED INTO A COMMAND (`node --import`): a disk with next to no room left. A lock is small enough to fit, which is the
// disk a command meets halfway: with none left at all it would have been told at the lock. With `?fits=drafts` the
// temporary file a record is first written to fits as well, and what comes after it does not: the copy of the old record,
// and any line of a journal.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const FITS = { drafts: /\.lock|\.tmp-/, null: /\.lock/ }[new URL(import.meta.url).searchParams.get("fits")];

const full = (call, path) => Object.assign(new Error(`ENOSPC: no space left on device, ${call}`), { errno: -28, code: "ENOSPC", syscall: call, path });

const roomless = (write, call, target) => (...args) => {
  if (!FITS.test(String(args[target]))) throw full(call, String(args[target]));
  return write(...args);
};

for (const [name, call, target] of [["writeFileSync", "write", 0], ["appendFileSync", "write", 0], ["copyFileSync", "copyfile", 1]]) fs[name] = roomless(fs[name], call, target);

syncBuiltinESMExports();
