// A DISK WITH NO ROOM LEFT, met halfway: enough for a lock and for nothing else. That is no defect of Orbit's and nothing
// a request got wrong, so a command that meets it ends as BLOCKED, in one line -- and never in a stack trace and the exit
// code that says something failed its check. Real commands on a real checkout; only the disk is made to be full.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
  "note machine a-title a-body": () => "",
};

// These do what they do once, so they meet the full disk first: what it stopped them in is in nobody's way afterwards.
const ONCE = ["track track an-objective --ref=PBI-1", "qa-plan new orders --no-screen --feature=orders", "init . --in-checkout"];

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
  return spawnSync(process.execPath, [...preload, join(ENGINE, "cli", `${name}.mjs`), ...args], { cwd: join(room, "checkout"), encoding: "utf8", input: COMMANDS[line]?.(n) ?? "", env });
}

const goesWell = (room, line, n) => ((r) => assert.equal(r.status, 0, `${line}, with room for it: ${r.stderr}`))(ran(room, line, n));

function isBlocked(room, line, n, disk) {
  const { status, stderr } = ran(room, line, n, ["--import", disk]);
  assert.equal(status, 3, `${line}: ${stderr}`);
  assert.match(stderr, /ENOSPC/, line);
  assert.equal(stderr.trimEnd().split("\n").length, 1, `${line}: ${stderr}`);
}

test("a disk that fills up while a command writes ends it as BLOCKED, in one line, whichever command it is and wherever it was", (t) => {
  const room = mkdtempSync(join(tmpdir(), "orbit-full-"));
  t.after(() => rmSync(room, { recursive: true, force: true }));
  checkoutIn(room);
  for (const line of [...Object.keys(COMMANDS), ...ONCE]) {
    if (!ONCE.includes(line)) goesWell(room, line, 1);
    for (const disk of DISKS) isBlocked(room, line, 2, disk);
    goesWell(room, line, 2);
  }
});

// The commands that end in a way of their own, and why a full disk is no trace there either.
const SPEAKS_FOR_ITSELF = {
  "check-five-lines.mjs": "it writes nothing",
  "follow-hook.mjs": "a hook never fails the session it runs in",
  "learn-hook.mjs": "a hook never fails the session it runs in",
  "report.mjs": "whatever is no refusal is BLOCKED there",
  "resources.mjs": "what it could not keep it says beside what it saw",
  "router-hook.mjs": "a hook never fails the session it runs in",
  "sandbox-worker.mjs": "what became of it is an envelope its supervisor reads",
};

test("a command that ends in a way of its own is one of those that say why", () => {
  const read = (name) => readFileSync(join(ENGINE, "cli", name), "utf8");
  const commands = readdirSync(join(ENGINE, "cli")).filter((name) => read(name).startsWith("#!"));
  assert.ok(commands.length > 40, `${commands.length} commands were looked at`);
  assert.deepEqual(commands.filter((name) => !/\bcommand\(|\boutcomeOf\(/.test(read(name))).sort(), Object.keys(SPEAKS_FOR_ITSELF).sort());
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
