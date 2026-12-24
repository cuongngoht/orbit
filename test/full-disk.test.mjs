// A DISK WITH NO ROOM LEFT, met halfway: enough for a lock and for nothing else. That is no defect of Orbit's and nothing
// a request got wrong, so a command that meets it ends as BLOCKED, in one line -- and never in a stack trace and the exit
// code that says something failed its check. Real commands on a real checkout; only the disk is made to be full.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Blocked, Refused, outcomeOf } from "../src/errors.mjs";
import { sealed } from "./home.mjs";

const ENGINE = fileURLToPath(new URL("..", import.meta.url));
const FAKE = pathToFileURL(join(ENGINE, "test", "fakes", "full-disk.mjs")).href;
const DISKS = [FAKE, `${FAKE}?fits=drafts`];

const fact = (n) => ({ scope: ["src"], evidence: ["src/place.mjs"], source: "repository", because: `seen ${n} time(s)` });
const lines = (...records) => records.map((r) => JSON.stringify(r)).join("\n");

// Each has something to write every time it runs, and most of them where a record of theirs stands already.
const COMMANDS = {
  "knowledge record": (n) => lines({ ...fact(n), subject: "order.place", relation: "causes", object: `stock.reserved.${n}`, context: {}, strength: "observed" }),
  "engineering record": (n) => lines({ ...fact(n), kind: "convention", key: "one-file", statement: `Each operation is a file of its own (${n})`, strength: "observed" }),
  "architecture record": (n) => lines({ ...fact(n), kind: "module", key: "src", statement: `Orders are placed here (${n})`, confidence: "possible" }),
  "intelligence scan": () => "",
  "learn remember case:place-order it-stops-at-step-3": () => "",
  "draft write": (n) => lines({ id: "place-order", name: `Place an order (${n})`, steps: [] }),
  "task create an-objective": () => "",
};

function checkoutIn(room) {
  const dir = join(room, "checkout");
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "place.mjs"), "export const place = 1;\n");
  depending(room, 0);
  for (const words of [["init", "-q"], ["add", "."], ["commit", "-q", "-m", "first"]]) execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...words], { cwd: dir, stdio: "ignore", env: sealed() });
}

const depending = (room, n) => writeFileSync(join(room, "checkout", "package.json"), JSON.stringify({ name: "orders", dependencies: { ledger: `1.0.${n}` } }));

function ran(room, line, n, preload = []) {
  depending(room, n);
  const [name, ...args] = line.split(" ");
  const env = sealed({ HOME: room, USERPROFILE: room, ORBIT_STORE_DIR: join(room, "store") });
  return spawnSync(process.execPath, [...preload, join(ENGINE, "cli", `${name}.mjs`), ...args], { cwd: join(room, "checkout"), encoding: "utf8", input: COMMANDS[line](n), env });
}

test("a disk that fills up while a command writes ends it as BLOCKED, in one line, whichever command it is and wherever it was", (t) => {
  const room = mkdtempSync(join(tmpdir(), "orbit-full-"));
  t.after(() => rmSync(room, { recursive: true, force: true }));
  checkoutIn(room);
  for (const line of Object.keys(COMMANDS)) {
    const well = ran(room, line, 1);
    assert.equal(well.status, 0, `${line}: ${well.stderr}`);
    for (const disk of DISKS) {
      const { status, stderr } = ran(room, line, 2, ["--import", disk]);
      assert.equal(status, 3, `${line}: ${stderr}`);
      assert.match(stderr, /ENOSPC/, line);
      assert.equal(stderr.trimEnd().split("\n").length, 1, `${line}: ${stderr}`);
    }
    const again = ran(room, line, 2);
    assert.equal(again.status, 0, `${line}, once there is room: ${again.stderr}`);
  }
});

test("only a disk with no room is said to be one: whatever else was thrown is what it was", () => {
  const thrown = (code) => Object.assign(new Error(`${code}: as the system says it`), { code, syscall: "write" });
  for (const [code, says] of [["ENOSPC", /^there is no room left on the disk \(ENOSPC\)/], ["EDQUOT", /^this user has no room left on the disk \(EDQUOT\)/]]) {
    const [e, said] = ((x) => [x, outcomeOf(x)])(thrown(code));
    assert.ok(said instanceof Blocked);
    assert.match(said.message, says);
    assert.equal(said.cause, e, "with what the system said kept beside it");
  }
  for (const e of [thrown("ENOENT"), thrown("EACCES"), new TypeError("x is not a function"), new Refused("no"), new Blocked("not now"), Object.assign(new Blocked("full"), { code: "ENOSPC" }), "a word", null, undefined]) assert.equal(outcomeOf(e), e);
});
