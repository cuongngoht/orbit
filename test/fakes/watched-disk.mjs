// PRELOADED INTO A COMMAND (`node --import`): all it asks of the disk goes on as it would, and what it wrote, what it gave
// a name, what it removed and what it made sure of is written down in that order, a line each, in the file `?log=` names.
// That a flush was asked for shows nowhere else: only a power cut would tell.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const { copyFileSync, existsSync, fsyncSync, openSync, renameSync, rmSync, writeFileSync, writeSync } = fs;

const [log, opened] = [{ fd: null }, new Map()];

// Opened with the first line there is to write down: the suite runs every file below its folder, this one too, and names none.
const noted = (line) => writeSync((log.fd ??= openSync(new URL(import.meta.url).searchParams.get("log"), "a")), `${JSON.stringify(line)}\n`);

// `appendFileSync` is not here: Node's own hands what it has to `writeFileSync`.
Object.assign(fs, {
  openSync: (path, ...rest) => ((fd) => (opened.set(fd, String(path)), fd))(openSync(path, ...rest)),
  fsyncSync: (fd) => (fsyncSync(fd), noted({ does: "flush", path: opened.get(fd) })),
  writeFileSync: (path, ...rest) => (writeFileSync(path, ...rest), noted({ does: "write", path: String(path) })),
  copyFileSync: (from, to, ...rest) => (copyFileSync(from, to, ...rest), noted({ does: "write", path: String(to) })),
  rmSync: (path, ...rest) => ((was) => (rmSync(path, ...rest), was && noted({ does: "gone", path: String(path) })))(existsSync(path)),
  renameSync: (from, path) => ((over) => (renameSync(from, path), noted({ does: "name", from: String(from), path: String(path), over })))(existsSync(path)),
});

syncBuiltinESMExports();
