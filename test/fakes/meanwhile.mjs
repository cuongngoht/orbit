// PRELOADED INTO A COMMAND (`node --import`): another session's command, run from its beginning to its end right after this
// one has looked, for the first time, whether something is there. `?at=<that path>&runs=<the command's words, as JSON>`.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const asked = new URL(import.meta.url).searchParams;

const met = { yet: false };

function meanwhile() {
  met.yet = true;
  execFileSync(process.execPath, JSON.parse(asked.get("runs")), { stdio: ["ignore", "ignore", "inherit"] });
}

const looks = fs.statSync;

fs.statSync = (path, ...rest) => {
  try { return looks(path, ...rest); }
  finally { if (!met.yet && String(path) === asked.get("at")) meanwhile(); }
};

syncBuiltinESMExports();
