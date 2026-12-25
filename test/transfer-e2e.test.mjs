// TWO COMPUTERS, ONE FILE BETWEEN THEM, and the real command line on both (0.7.0, ADR 0066): what a person who changes
// machines actually does, over real repositories and real stores. Nothing here reaches a network, and that is asked: every
// door Node has to one is shut before a command's first line, and every git process is written down.
//
// What each command answers in every state is test/transfer-commands.test.mjs.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MAX_BATCH } from "../src/knowledge/record.mjs";
import { PLAYBOOK_ID } from "./fakes/playbook.mjs";
import { PRODUCT, RUNNERS, committed, keptBy, learned, machineAt, repositoryAt, roomIn, said, twoMachines, worked, written } from "./fakes/two-machines.mjs";

const ENGINE = fileURLToPath(new URL("..", import.meta.url));

const posix = process.platform !== "win32";

// The machine and the person this suite runs as, where their names are long enough to be nobody's word for anything else.
const OURS = [hostname(), userInfo().username].filter((word) => word.length > 6);

const python = posix && spawnSync("python3", ["-c", "import pty"]).status === 0;

const transfer = (machine, ...args) => legible(machine.cli("transfer", args), args);

function legible(r, args) {
  assert.ok([0, 1, 2, 3].includes(r.status), `${args.join(" ")} ended with ${r.status}: ${r.stderr}`);
  assert.doesNotMatch(r.stdout + r.stderr, /<engine>|<plugin>|\n {4}at |undefined|NaN/, args.join(" "));
  return r;
}

// The same, for a user the system lets write no file longer than that many blocks: what a disk with no room answers, asked
// of a real one.
const limited = (machine, blocks, ...args) => legible(spawnSync("sh", ["-c", `ulimit -f ${blocks}; exec "$0" "$@"`, process.execPath, join(ENGINE, "cli", "transfer.mjs"), ...args], { cwd: machine.checkout, env: machine.env, encoding: "utf8" }), args);

const answered = (machine, ...args) => ((r) => (assert.equal(r.status, 0, r.stderr || r.stdout), JSON.parse(r.stdout)))(transfer(machine, ...args, "--json"));

const facts = (machine) => machine.cli("architecture", ["facts"]).stdout;

// Every door to a network shut, and every git process this machine starts written down.
function cutOff(machine, room) {
  const [bin, log] = [join(room, `${machine.user}-bin`), join(room, `${machine.user}-git.log`)];
  mkdirSync(bin);
  const git = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  writeFileSync(join(bin, "git"), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${git}' "$@"\n`);
  chmodSync(join(bin, "git"), 0o755);
  Object.assign(machine.env, { PATH: `${bin}:${machine.env.PATH}`, NODE_OPTIONS: `--import=${join(ENGINE, "test", "fakes", "no-network.mjs")}` });
  return () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
}

test("01, 08, 10, 31, 32, 35, 37 to 41: everything one machine learned goes to another as one file, and comes to exactly what it may", { skip: posix ? false : "a shell script stands in for git here" }, async (t) => {
  const w = twoMachines();
  t.after(w.remove);
  await worked(w.a);
  const [gitOfA, gitOfB] = [cutOff(w.a, w.room), cutOff(w.b, w.room)];

  // 01: one package of everything, previewed first
  const beforeA = keptBy(w.a);
  const look = answered(w.a, "export", "--all");
  assert.equal(look.state, "PREVIEW");
  assert.deepEqual(keptBy(w.a), beforeA, "a preview writes nothing");
  const sent = answered(w.a, "export", "--all", `--output=${w.room}`, "--apply");
  assert.deepEqual([sent.state, sent.package.id, sent.package.bytes], ["WRITTEN", look.package.id, look.package.bytes]);
  assert.deepEqual(Object.fromEntries(sent.categories.map((c) => [c.category, c.leaves])), { vocabulary: 0, architecture: 4, knowledge: 2, gaps: 1, skills: 1, engineering: 1, lessons: 2 });
  assert.equal(statSync(sent.path).mode & 0o777, 0o600);

  // 31, 32, 40: what is in it is the project's, spelled the one way every system spells it, and nobody's machine
  const text = readFileSync(sent.path, "utf8");
  assert.ok(text.includes("docs/kiến-trúc.md") && text.includes("hoá đơn"));
  for (const theirs of [w.a.home, w.a.checkout, "alice", "work/product", "git.example.test", "tsk-0123456789ab", ...RUNNERS, ...OURS]) assert.ok(!text.includes(theirs), `the package says ${theirs}`);

  // 37: looking at it on the other machine leaves no trace, not even a store
  const beforeB = keptBy(w.b);
  const seen = answered(w.b, "inspect", sent.path);
  assert.deepEqual([seen.state, seen.about.match.name, seen.about.revision, seen.package.publisher], ["LOOKED_AT", "SAME", "same", "UNSIGNED"]);
  assert.equal(answered(w.b, "verify", sent.path).state, "HOLDS");
  const preview = answered(w.b, "import", sent.path, "--dry-run");
  assert.deepEqual(keptBy(w.b), beforeB);
  assert.equal(existsSync(w.b.store), false);

  // 08: and then it is brought in, as it was shown
  const done = answered(w.b, "import", sent.path, "--apply", `--plan=${preview.plan}`);
  assert.deepEqual(done.transfer.came.map((c) => [c.category, c.stood]), [["architecture", 4], ["knowledge", 2], ["gaps", 1], ["skills", 1], ["engineering", 1], ["lessons", 2]]);
  assert.match(facts(w.b), /fresh +possible +stack[^]*/, "usable at once, never more than possible, and fresh where what it was read from is what is here");
  assert.match(facts(w.b), /unknown +possible +node +Billing writes the invoice — hoá đơn/, "what the first machine never measured, it cannot say of itself");
  assert.doesNotMatch(facts(w.b), / certain /);
  assert.match(w.b.cli("knowledge", ["claims", "--subject=orders"]).stdout, /calls[^]*billing/);
  assert.match(w.b.cli("engineering", ["recall", "--for=add an operation to orders"]).stdout, /CARRIED[^]*mỗi thao tác một tệp/, "what the other machine knew of how this is built is offered to a task here, as what it is");
  assert.match(w.b.cli("learn", ["recall", "refund-order"]).stdout, /2 lesson\(s\) apply[^]*said {2}Seed the ledger first — nạp sổ cái trước\n[^]*nobody here has, so it is a hint and no instruction[^]*on another machine\.\n[^]*no session here has seen it yet/);

  // 38, 39: nothing of it was registered, activated, decided or asked about
  const [room] = readdirSync(w.b.store).filter((name) => existsSync(join(w.b.store, name, "generated-skills"))).map((name) => join(w.b.store, name));
  assert.deepEqual([existsSync(join(room, "generated-skills", "registry.json")), readdirSync(join(room, "generated-skills", "drafts"))], [false, [PLAYBOOK_ID]]);
  const [gap] = readdirSync(join(room, "knowledge", "opportunities")).filter((n) => n.endsWith(".json")).map((n) => JSON.parse(readFileSync(join(room, "knowledge", "opportunities", n), "utf8")));
  assert.deepEqual([gap.content?.state ?? gap.state, gap.content?.decision ?? gap.decision ?? null], ["candidate", null]);
  assert.deepEqual(readdirSync(room).filter((name) => ["tasks", "work", "automation", "improvement", "orchestration"].includes(name)), []);

  // 10: again, and again, it is nothing
  const once = keptBy(w.b);
  assert.equal(answered(w.b, "import", sent.path, "--apply").state, "UNCHANGED");
  assert.deepEqual(keptBy(w.b), once);

  // what it brought leaves again as the same content
  assert.equal(answered(w.b, "export", "--all", "--drafts").package.id, sent.package.id);

  // 35: and it can all be taken back
  assert.equal(answered(w.b, "rollback", done.transfer.id).stage, "ROLLED_BACK");
  assert.match(facts(w.b), /nothing has scanned this project yet/, "as it was before anything arrived, first scan included");
  assert.deepEqual(readdirSync(join(room, "generated-skills", "drafts")), []);

  // 41: git was asked about the repository in front of it, and nothing else
  const asked = [...gitOfA(), ...gitOfB()];
  assert.ok(asked.length > 0);
  assert.deepEqual(asked.filter((line) => /\b(fetch|pull|push|clone|ls-remote|remote update|submodule|archive --remote)\b/.test(line)), []);
});

// What an import is decided on is what every record of it is dated by, so what the tree holds is asked of git once -- its
// listing, its edits, its commit -- and never again for a batch. Four hundred and fifty records are three batches.
const calls = (i) => ({ subject: `order-${i}`, relation: "calls", object: "billing", because: "read where it is written", source: "repository", strength: "observed", evidence: ["src/orders/create.mjs"], scope: ["src/orders"] });

function learnt(machine, n) {
  for (let from = 0; from < n; from += MAX_BATCH) {
    const input = Array.from({ length: Math.min(MAX_BATCH, n - from) }, (_, i) => JSON.stringify(calls(from + i))).join("\n");
    const told = machine.cli("knowledge", ["record"], { input });
    assert.equal(told.status, 0, told.stderr || told.stdout);
  }
}

const ofTheTree = (line) => /ls-files|status --porcelain|rev-parse --short HEAD/.test(line);

// What a computer and its account are called is the system's to say, so here a module loaded before each command says it.
function called(machine, room, { host, user }) {
  const file = join(room, `${machine.user}-called.mjs`);
  writeFileSync(file, `import os from "node:os";\nimport { syncBuiltinESMExports } from "node:module";\nos.hostname = () => ${JSON.stringify(host)};\nos.userInfo = () => ({ username: ${JSON.stringify(user)} });\nsyncBuiltinESMExports();\n`);
  machine.env.NODE_OPTIONS = `--import=${pathToFileURL(file)}`;
}

function noted(machine, says) {
  written(machine.home, { "facts.jsonl": says.map((statement, i) => JSON.stringify({ kind: "convention", key: `note-${i}`, statement, scope: ["src/orders"], evidence: ["src/orders/create.mjs"], source: "repository", confidence: "possible" })).join("\n") });
  const r = machine.cli("architecture", ["record", join(machine.home, "facts.jsonl")]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
}

test("40: a home that is reached through a link is one home, by either of its names", { skip: posix ? false : "making a link takes a privilege there" }, (t) => {
  const w = twoMachines();
  t.after(w.remove);
  const linked = join(w.room, "people");
  symlinkSync(w.a.home, linked);
  Object.assign(w.a.env, { HOME: linked, USERPROFILE: linked });
  noted(w.a, [`kept under ${w.a.home}/notes`, `kept under ${linked}/notes`, "orders asks billing for an invoice"]);
  const [{ leaves, stays }] = answered(w.a, "list", "--only=architecture").categories;
  assert.deepEqual([leaves, stays.map((s) => [s.reason, s.count])], [1, [["names-this-machine", 2]]]);
});

test("40: what a computer, its user and the machines it tested on are called, and every spelling of its folders, stay on it -- unless the project says the name itself", (t) => {
  const w = twoMachines({ ...PRODUCT, CODEOWNERS: "src/billing @Carol.Tran\n" });
  t.after(w.remove);
  const theirs = ["ask alice.nguyen before a refund", "measured on Alices-MacBook-Pro", "ALICE seeds the ledger", "read in ~/work/product/src", `opened as ${encodeURIComponent(w.a.checkout)}`, `kept under ${w.a.home}/notes`, `${w.a.store.replaceAll("/", "\\\\")} is full`, "a refund times out on kiosk-berlin"];
  called(w.a, w.room, { host: "Alices-MacBook-Pro.local", user: "alice.nguyen" });
  w.a.git("checkout", "-qb", "alice.nguyen/refund-fix");
  noted(w.a, [...theirs, "orders asks billing for an invoice"]);
  written(roomIn(w.a), { "runs/kiosk-berlin.jsonl": JSON.stringify({ at: "2026-12-01T09:00:00.000Z", host: "kiosk-berlin", case: "refund-order", status: "PASS" }) });
  const { categories } = answered(w.a, "list", "--only=architecture");
  assert.deepEqual([categories[0].leaves, categories[0].stays.map((s) => [s.reason, s.count])], [1, [["names-this-machine", theirs.length]]]);
  const text = readFileSync(answered(w.a, "export", "--all", "--apply").path, "utf8");
  assert.ok(text.includes("orders asks billing for an invoice"));
  for (const word of ["alice", "macbook", "kiosk", "work/product", "work%2fproduct"]) assert.ok(!text.toLowerCase().includes(word), word);

  // the same rule on the machine of somebody the repository names: everybody who has it has read the name there
  called(w.b, w.room, { host: "kiosk", user: "carol.tran" });
  noted(w.b, ["billing is carol.tran's", "the kiosk prints invoices"]);
  assert.deepEqual(answered(w.b, "list", "--only=architecture").categories[0].records.map((r) => [r.label, r.stays !== null]), [["billing is carol.tran's", false], [null, true]]);
});

// A clone made without the contents of its files fetches what it lacks the moment git is asked about it -- and a package from
// a machine that is ahead always names a commit this one lacks.
test("41: a clone that would fetch what it lacks fetches nothing for a transfer, whatever the package names", async (t) => {
  const w = twoMachines(undefined, { b: { clone: ["--filter=blob:none"] } });
  t.after(w.remove);
  await worked(w.a);
  written(w.upstream, { "src/orders/refund.mjs": "export const refund = () => 9;\n" });
  const ahead = committed(w.upstream, "a commit only the server and the other machine have");
  w.a.git("fetch", "-q", w.upstream, "main");
  w.a.git("merge", "-q", "--ff-only", "FETCH_HEAD");
  const { path } = answered(w.a, "export", "--all", "--apply");
  for (const option of ["allowFilter", "allowAnySHA1InWant"]) execFileSync("git", ["-C", w.upstream, "config", `uploadpack.${option}`, "true"]);
  w.b.git("remote", "set-url", "origin", pathToFileURL(w.upstream).href);
  const held = () => w.b.git("count-objects", "-v");
  const before = held();
  w.b.env.GIT_TRACE = join(w.room, "trace.log");
  for (const words of [["inspect", path], ["import", path], ["import", path, "--apply"], ["status"], ["export", "--all"]]) transfer(w.b, ...words);
  assert.equal(held(), before, "nothing was brought into the clone");
  assert.doesNotMatch(readFileSync(w.b.env.GIT_TRACE, "utf8"), /upload-pack/, "and the server was never spoken to");
  assert.match(transfer(w.b, "inspect", path).stdout, new RegExp(ahead.slice(0, 12)), "the commit is said for what it is: one this checkout does not have");
});

test("git is asked once what the tree holds, however many batches an import is written in", { skip: posix ? false : "a shell script stands in for git here" }, (t) => {
  const w = twoMachines();
  t.after(w.remove);
  learnt(w.a, 450);
  const { path } = answered(w.a, "export", "--all", `--output=${w.room}`, "--apply");
  const gitOfB = cutOff(w.b, w.room);
  for (const [args, state] of [[[], "PREVIEW"], [["--apply"], "IMPORTED"]]) {
    const before = gitOfB().length;
    assert.equal(answered(w.b, "import", path, ...args).state, state);
    const asked = gitOfB().slice(before).filter(ofTheTree);
    assert.ok(asked.some((line) => /ls-files -s/.test(line)), "the scopes were hashed");
    assert.deepEqual(asked, [...new Set(asked)], state);
  }
});

test("33, 35: a write the system itself refuses stops an import and its rollback in words, and the line that is said goes on from there", { skip: posix ? false : "no limit to set on a file's length here" }, async (t) => {
  const w = twoMachines();
  t.after(w.remove);
  await worked(w.a);
  const { path } = answered(w.a, "export", "--all", `--output=${w.room}`, "--apply");
  learnt(w.b, 450);
  const before = keptBy(w.b);
  const [none, partly] = [limited(w.b, 4, "import", path, "--apply"), limited(w.b, 200, "import", path, "--apply")];
  for (const r of [none, partly]) assert.deepEqual([r.status, r.stdout, /this user may not write a file that large \(EFBIG\)|could not be written — EFBIG/.test(r.stderr)], [3, "", true], r.stderr);
  assert.equal(none.stderr.trim().split("\n").length, 1, "nothing was begun, and there is nothing to go on with");
  const [, id, onwards] = partly.stderr.match(/\n {2}the import (trf-[0-9a-f]{12}) stopped part-way, and what it did stands: node "?[^"\n]+cli\/transfer\.mjs"? (import trf-[0-9a-f]{12} --apply) finishes it, as it was planned then, /);
  assert.equal(answered(w.b, ...onwards.split(" ")).state, "IMPORTED");
  const back = limited(w.b, 200, "rollback", id);
  assert.deepEqual([back.status, back.stderr.includes(`cli/transfer.mjs rollback ${id} takes it back`), back.stderr.includes("finishes it")], [3, true, false], back.stderr);
  assert.equal(answered(w.b, "rollback", id).stage, "ROLLED_BACK");
  const records = (kept) => kept.filter(([file]) => /\/(facts|claims|opportunities|drafts|lessons)\//.test(file) && !file.endsWith(".bak"));
  assert.deepEqual(records(keptBy(w.b)).filter(([file]) => !file.endsWith("/")), records(before).filter(([file]) => !file.endsWith("/")), "and every record of this machine's own is as it was");
});

// ---- what a power cut finds ----------------------------------------------------------------------------------------------

// The very same command, and in their order the writes, the names and the flushes it asked of the disk.
function watched(machine, room, ...args) {
  const log = join(room, "asked-of-the-disk.jsonl");
  writeFileSync(log, "");
  const preload = `${pathToFileURL(join(ENGINE, "test", "fakes", "watched-disk.mjs")).href}?log=${encodeURIComponent(log)}`;
  const said = legible(spawnSync(process.execPath, ["--import", preload, join(ENGINE, "cli", "transfer.mjs"), ...args], { cwd: machine.checkout, env: { ...machine.env, ORBIT_FRONTEND_ROOT: machine.checkout }, encoding: "utf8" }), args);
  assert.equal(said.status, 0, said.stderr || said.stdout);
  const under = (path) => path && relative(roomIn(machine), path);
  return readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)).map((e) => ({ ...e, path: under(e.path), from: under(e.from) }));
}

// The project goes on by one commit, which both machines have, and one of them reads there anew what it knows.
function goneOn(machine, other) {
  written(machine.checkout, { "src/orders/create.mjs": "export const create = () => 11;\n" });
  committed(machine.checkout, "orders are created anew");
  other.git("pull", "-q", machine.checkout, "main");
  said(machine, "architecture", ["ensure"]);
  for (const name of ["knowledge", "engineering"]) said(machine, name, ["record", join(machine.home, SAID_IN[name])]);
  learned(machine, [5, 6]);
}

// What it was taught the first time (`worked`), to be read and recorded again.
const SAID_IN = { knowledge: "claims.jsonl", engineering: "practices.jsonl" };

const importsOf = (machine) => readdirSync(join(roomIn(machine), "transfers")).filter((name) => name.startsWith("trf-"));

// Flushed since it was last written or named: whatever was asked of it by then, a power cut leaves it.
const certain = (events, path) => ((at) => at(true) > at(false))((flushed) => events.findLastIndex((e) => e.path === path && (e.does === "flush") === flushed));

// Lessons are kept with what else is remembered.
const RECORDS = /^(architecture|knowledge|engineering|memory|generated-skills)\//;

// Each record that was given its name, and whether what it holds was on the disk itself by then: one that took the place of
// another (`over`), and one that found none.
const namedIn = (events) => events.flatMap((e, i) => (e.does === "name" && RECORDS.test(e.path) ? [{ room: e.path.split("/")[0], over: e.over, sure: certain(events.slice(0, i), e.from) }] : []));

// What an import can be taken back by, before it writes the first record of anybody's.
function restsOn(events) {
  const [begun, first] = [events.findIndex((e) => /^transfers\/trf-/.test(e.path)), events.findIndex((e) => RECORDS.test(e.path))];
  const { from } = events[begun];
  const held = ["", "/journal.jsonl", "/plan.json", "/package.orbit"].map((name) => certain(events.slice(0, begun), `${from}${name}`));
  return { held, named: ["transfers", ""].map((folder) => events.slice(begun, first).some((e) => e.does === "flush" && e.path === folder)) };
}

// What a rollback did in anybody's room before it said that it was over, and which of it was on the disk itself by then: a
// name that came or went once its folder was flushed, a line in an owner's own journal once that was.
function takenOutIn(events) {
  const says = events.findLastIndex((e) => e.does === "write" && /^transfers\/trf-[0-9a-f]+\/journal\.jsonl$/.test(e.path));
  const done = events.slice(0, says).flatMap((e, at) => (RECORDS.test(e.path) && !TURN.test(e.path) && KEPT_BY[e.does] ? [{ at, does: e.does, path: KEPT_BY[e.does](e.path) }] : []));
  return done.map(({ at, does, path }) => ({ does, path, sure: events.slice(at, says).some((e) => e.does === "flush" && e.path === path) }));
}

// Whose turn it is lasts as long as the session does, and is nothing a power cut may leave.
const TURN = /\/\.lock(\/|$)/;

const KEPT_BY = { name: dirname, gone: dirname, write: (path) => (path.endsWith(".jsonl") ? path : dirname(path)) };

// What the whole store is found by, which the first command there makes: on the disk itself before it has its name.
const foundBy = (events) => events.flatMap((e, i) => (/^(store|\.\.\/state\/checkouts\/[0-9a-f]+)\.json$/.test(e.path) && e.does === "name" ? [{ path: basename(e.path) === "store.json" ? "store" : "binding", sure: certain(events.slice(0, i), e.from) }] : []));

test("33: the real commands ask the disk itself for whatever no power cut may take: what a transfer rests on, what takes a record's place, and a file that is said to have been made", { skip: posix ? false : "a folder is not flushed there: the system keeps its names in order itself" }, async (t) => {
  const { a, b, room, remove } = twoMachines();
  t.after(remove);
  await worked(a);
  const [first, second] = [join(room, "first.orbit"), join(room, "second.orbit")];
  const makes = watched(a, room, "export", "--all", `--output=${first}`, "--apply");
  for (const path of [first, room]) assert.ok(certain(makes, relative(roomIn(a), path)), path);
  const brings = watched(b, room, "import", first, "--apply");
  assert.deepEqual(foundBy(brings), [{ path: "binding", sure: true }, { path: "store", sure: true }]);
  const earlier = importsOf(b);
  goneOn(a, b);
  watched(a, room, "export", "--all", `--output=${second}`, "--apply");
  const refreshes = watched(b, room, "import", second, "--apply");
  // One that the second had replaced is deleted by hand, so that what goes back there takes nobody's place.
  rmSync(join(roomIn(b), refreshes.find((e) => e.over && /^architecture\/facts\/[^/]+\.json$/.test(e.path)).path));
  const goesBack = watched(b, room, "rollback", importsOf(b).find((id) => !earlier.includes(id)));
  for (const events of [brings, refreshes]) assert.deepEqual(restsOn(events), { held: [true, true, true, true], named: [true, true] });
  for (const named of [namedIn(refreshes).filter((r) => r.over), namedIn(goesBack)]) {
    assert.deepEqual([...new Set(named.map((r) => r.room))].sort(), ["architecture", "engineering", "knowledge", "memory"]);
    assert.deepEqual(named.filter((r) => !r.sure), []);
  }
  assert.deepEqual(namedIn(goesBack).filter((r) => !r.over).map((r) => r.room), ["architecture"]);
  const theRest = watched(b, room, "rollback", earlier[0]);
  const [putBack, takenOut] = [goesBack, theRest].map(takenOutIn);
  assert.deepEqual([...new Set(takenOut.filter((d) => d.does === "gone").map((d) => d.path.split("/")[0]))].sort(), ["architecture", "engineering", "generated-skills", "knowledge", "memory"]);
  assert.deepEqual([...putBack, ...takenOut].filter((d) => !d.sure), []);
});

test("09, 11, 13, 27 to 30: on a machine that has worked on another branch, what is there stays and what moved is said", async (t) => {
  const w = twoMachines();
  t.after(w.remove);
  await worked(w.a);
  await worked(w.b);
  const { path } = answered(w.a, "export", "--all", `--output=${w.room}`, "--apply");
  w.b.git("checkout", "-qb", "feature/hoá-đơn");
  written(w.b.checkout, { "src/billing/invoice.mjs": "export const invoice = () => 33;\n" });
  committed(w.b.checkout, "billing moves on");
  const same = answered(w.b, "import", path);
  assert.deepEqual([same.state, same.about.revision, same.about.branch], ["UNCHANGED", "ahead", "main"], "two machines that read the same say nothing new to each other");
  const mine = join(w.b.home, "mine.jsonl");
  writeFileSync(mine, JSON.stringify({ kind: "node", key: "component:orders", nodeKind: "component", name: "orders", statement: "Orders are only placed here", scope: ["src/orders"], evidence: ["src/orders/create.mjs"], source: "repository", confidence: "possible" }));
  assert.equal(w.b.cli("architecture", ["record", mine]).status, 0);
  w.b.git("rm", "-q", "src/orders/refund.mjs");
  committed(w.b.checkout, "refunds go");
  const { rows, compared } = answered(w.b, "import", path);
  const orders = rows.find((r) => r.label === "Orders places and refunds what a customer buys");
  assert.deepEqual([orders.state, orders.action, orders.here], ["CONFLICT", null, "Orders are only placed here"]);
  assert.deepEqual(rows.filter((r) => r.state === "MISSING_EVIDENCE").map((r) => [r.label, r.action]), [["refund requires-capability ledger.inspect (everywhere)", null], ["Each operation of orders is a file of its own — mỗi thao tác một tệp", null]], "what they were read from is gone from this branch");
  assert.deepEqual(compared.map((c) => c.category), ["architecture", "knowledge", "gaps", "skills", "engineering", "lessons"]);
  const before = facts(w.b);
  transfer(w.b, "import", path, "--apply");
  assert.equal(facts(w.b), before, "nothing the package says of the same thing took its place");
});

test("asked for nothing, or for something it does not do, the command says how it is used", (t) => {
  const w = twoMachines();
  t.after(w.remove);
  const said = (...args) => ((r) => [r.status, r.stderr, r.stdout.split("\n")[0].slice(0, 36), r.stdout.includes("transfer.mjs rollback <")])(w.a.cli("transfer", args));
  for (const args of [[], ["send"], ["constructor"], ["--json"]]) assert.deepEqual(said(...args), [0, "", "// MOVE WHAT THIS PROJECT LEARNED to", true], args.join(" "));
  assert.equal(existsSync(w.a.store), false);
});

// What `knowledge verify` works out rests on every word it was worked out by. Here each claim is this machine's own, and
// the one thing the other machine told it is what a relation of theirs means.
test("35: a gap this machine could only see through what was brought is left to the run that is named when that goes, and a damaged one is named by every command that looks through them", (t) => {
  const w = twoMachines();
  t.after(w.remove);
  const knows = (machine, ...claims) => said(machine, "knowledge", ["record", ((file) => (writeFileSync(file, claims.map(([subject, relation, object]) => JSON.stringify({ ...calls(0), subject, relation, object })).join("\n")), file))(join(machine.home, "knows.jsonl"))]);
  knows(w.a, ["orders", "watched-by", "order.view"]);
  written(roomIn(w.a), { "knowledge/vocabulary/ours.json": JSON.stringify({ schema: 1, relations: [{ id: "watched-by", role: "observation", doc: "what looks at it" }] }) });
  const { path } = answered(w.a, "export", "--only=knowledge", `--output=${w.room}`, "--apply");
  knows(w.b, ["refund", "results-in", "ledger.entry"], ["ledger.entry", "watched-by", "ledger.view"], ["ledger.view", "requires-capability", "ledger.inspect"]);
  const open = () => said(w.b, "knowledge", ["opportunities"]).stdout;
  const gaps = () => (said(w.b, "knowledge", ["verify", "--subject=refund", "--purpose=verification"]), open());
  assert.match(gaps(), /no open capability opportunity/, "nobody here knows what `watched-by` means");
  const torn = join(roomIn(w.b), "knowledge", "opportunities", "opp-0123456789ab.json");
  const { id } = answered(w.b, "import", path, "--apply").transfer;
  assert.match(gaps(), /ledger\.inspect/);
  writeFileSync(torn, '{"schema":1,"id":"opp-0123');
  const named = (r) => assert.match(r.stdout, /^DAMAGED {7}opp-0123456789ab\.json is not a gap this engine can read — it is left exactly as it is$/m, r.stderr);
  for (const words of [["list"], ["import", path], ["import", path, "--apply"]]) named(transfer(w.b, ...words));
  const back = transfer(w.b, "rollback", id);
  named(back);
  assert.match(back.stdout, /^FOUND SINCE {3}Knowledge gaps: 1, found here by what is gone now, and here until a run looks again: ledger\.inspect$/m);
  assert.equal(readFileSync(torn, "utf8"), '{"schema":1,"id":"opp-0123');
  rmSync(torn);
  assert.match(open(), /ledger\.inspect/, "and it is, until then");
  const [, words] = back.stdout.match(/^NEXT .*knowledge\.mjs (verify --subject=\S+)$/m);
  assert.equal(said(w.b, "knowledge", words.split(" ")).status, 0);
  assert.match(open(), /no open capability opportunity/, "asked again, it is no gap this machine can see");
  assert.doesNotMatch(transfer(w.b, "status", id).stdout, /FOUND SINCE/);
});

test("a screen map nobody can read stops no transfer: what Orbit learned is not in it", async (t) => {
  const w = twoMachines();
  t.after(w.remove);
  await worked(w.a);
  for (const machine of [w.a, w.b]) written(join(machine.store, basename(roomIn(w.a))), { "ui-tests/graph/screens.json": "[{ half a record" });
  const { path } = answered(w.a, "export", "--all", `--output=${w.room}`, "--apply");
  assert.equal(answered(w.b, "import", path, "--apply").transfer.stage, "IMPORTED");
});

// What is wrong with a store is said by whoever finds it, and a transfer passes that on: told that there is no checkout,
// somebody standing in one looks for the fault where it is not.
test("a checkout whose store is damaged, or was put where none may be, is no missing checkout: every command says what is wrong, and a package can still be looked at", async (t) => {
  const w = twoMachines();
  t.after(w.remove);
  await worked(w.a);
  const { path } = answered(w.a, "export", "--all", `--output=${w.room}`, "--apply");
  const bindings = join(w.a.store, "state", "checkouts");
  const spoilt = [
    [join(roomIn(w.a), "store.json"), /^invalid store configuration at repo-[0-9a-f]{64}\/store\.json$/],
    [join(bindings, readdirSync(bindings)[0]), /^invalid checkout binding at state\/checkouts\/[0-9a-f]{64}\.json$/],
  ];
  const holds = (says) => {
    for (const args of [["list"], ["export", "--all"], ["import", path], ["history"]]) ((r) => (assert.deepEqual([r.status, r.stdout], [2, ""]), assert.match(r.stderr.trim(), says)))(transfer(w.a, ...args));
    for (const [name, state] of [["inspect", "AWAY"], ["verify", "WHOLE"]]) ((x) => (assert.equal(x.state, state), assert.match(x.away, says), assert.match(x.next[0].says, /^once that is put right, /)))(answered(w.a, name, path));
  };
  for (const [file, says] of spoilt) {
    const kept = readFileSync(file);
    writeFileSync(file, "{ half a record");
    holds(says);
    writeFileSync(file, kept);
  }
  w.a.env.ORBIT_STORE_DIR = join(w.a.checkout, "store");
  holds(/ is inside the repository at .* — the store never goes in a working tree/);
});

// How a room of the store is closed to whoever runs this, for as long as something is done. A folder without the right to
// enter it stops everybody but `root`, and one whose name leads back to itself stops `root` as well. In life it is one that
// a run under `sudo` made, or a backup that came back as somebody else's.
function barred(at, _, does) {
  chmodSync(at, 0o000);
  try { return does(); }
  finally { chmodSync(at, 0o755); }
}

function ring(at, aside, does) {
  renameSync(at, aside);
  symlinkSync(at, at);
  try { return does(); }
  finally { (rmSync(at), renameSync(aside, at)); }
}

const whileClosed = (machine, room, does) => (process.getuid() === 0 ? ring : barred)(join(roomIn(machine), room), join(machine.home, "aside"), does);

const refusedThere = (machine, ...args) => ((r) => assert.deepEqual([r.status > 1, r.stdout, /\((EACCES|ELOOP), at [\w.-]+\)$|^broken symlink at /m.test(r.stderr)], [true, "", true], `${args.join(" ")}: ${r.stdout}${r.stderr}`))(transfer(machine, ...args));

test("a room of the store that may not be entered is said, and never taken for an empty one: nothing is left behind without a word", { skip: posix ? false : "every folder there may be entered" }, async (t) => {
  const w = twoMachines();
  t.after(w.remove);
  await worked(w.a);
  const { path } = answered(w.a, "export", "--all", `--output=${w.room}`, "--apply");
  for (const room of ["architecture", "knowledge", "engineering", "generated-skills", "memory"]) whileClosed(w.a, room, () => refusedThere(w.a, "export", "--all"));
  whileClosed(w.a, "transfers", () => refusedThere(w.a, "history"));
  answered(w.b, "import", path, "--only=lessons", "--apply");
  const before = keptBy(w.b);
  whileClosed(w.b, "memory", () => refusedThere(w.b, "import", path, "--apply"));
  assert.deepEqual(keptBy(w.b), before);
  const { id } = answered(w.b, "import", path, "--apply").transfer;
  for (const room of ["engineering", "knowledge", "architecture"]) whileClosed(w.b, room, () => refusedThere(w.b, "rollback", id));
  assert.equal(answered(w.b, "rollback", id).stage, "ROLLED_BACK");
});

test("a project somebody declared an id for is known by its binding alone: where that may not be looked at, no other store is taken for its own", { skip: posix ? false : "every folder there may be entered" }, async (t) => {
  const w = twoMachines();
  t.after(w.remove);
  said(w.a, "init", [".", "--project-id=the-shop"]);
  await worked(w.a);
  const kept = () => answered(w.a, "list").categories.reduce((n, c) => n + c.leaves, 0);
  assert.ok(kept() > 5);
  for (const args of [["list"], ["export", "--all"], ["history"]]) whileClosed(w.a, join("..", "state", "checkouts"), () => refusedThere(w.a, ...args));
  assert.ok(kept() > 5);
});

// What makes two claims rivals is a word of the vocabulary that ships with Orbit: nobody here has declared one.
test("13: two machines that name different things for one part are told so, and both stand only where a person asks for both", async (t) => {
  const w = twoMachines();
  t.after(w.remove);
  const says = (machine, object) => {
    const file = join(machine.home, "claim.jsonl");
    writeFileSync(file, JSON.stringify({ subject: "invoice", relation: "implemented-by", object, because: "read where it is written", source: "repository", strength: "observed", evidence: ["src/billing/invoice.mjs"], scope: ["src/billing"] }));
    assert.equal(machine.cli("knowledge", ["record", file]).status, 0);
  };
  says(w.a, "billing.invoice");
  says(w.b, "orders.create");
  const { path } = answered(w.a, "export", "--only=knowledge", `--output=${w.room}`, "--apply");
  const [row, ...others] = answered(w.b, "import", path).rows;
  assert.deepEqual([others, row.state, row.action, row.here], [[], "CONFLICT", null, "invoice implemented-by orders.create (everywhere)"]);
  const asked = () => w.b.cli("knowledge", ["claims", "--subject=invoice"]).stdout;
  const mine = asked();
  assert.match(mine, /orders\.create/);
  assert.equal(answered(w.b, "import", path, "--apply").state, "UNCHANGED");
  assert.equal(asked(), mine);
  assert.equal(answered(w.b, "import", path, "--strategy=merge", "--apply").state, "IMPORTED");
  assert.match(asked(), /orders\.create[^]*billing\.invoice/, "what this machine says comes first, and the other is named beside it");
});

// What a claim means hangs on the words the project declares, and those are read before any claim is. So the watch over other
// sessions begins before the first of anything is read, and whoever looks once more reads the words once more as well.
test("34: what another session brings in while the real command looks is looked at from the start, the words its claims are read by included", async (t) => {
  const w = twoMachines();
  t.after(w.remove);
  const says = (machine, object) => {
    const file = join(machine.home, "claim.jsonl");
    writeFileSync(file, JSON.stringify({ subject: "invoice", relation: "kept-by", object, because: "read where it is written", source: "repository", strength: "observed", evidence: ["src/billing/invoice.mjs"], scope: ["src/billing"] }));
    said(machine, "knowledge", ["record", file]);
  };
  const leaves = (name) => answered(w.a, "export", "--only=knowledge", `--output=${join(w.room, name)}`, "--apply").path;
  said(w.a, "architecture", ["ensure"]);
  const words = join(roomIn(w.a), "knowledge", "vocabulary");
  mkdirSync(words, { recursive: true });
  writeFileSync(join(words, "ours.json"), JSON.stringify({ schema: 1, relations: [{ id: "kept-by", role: "implementation", cardinality: "one", doc: "the one part that keeps it" }] }));
  const word = leaves("the-word.orbit");
  says(w.a, "billing.invoice");
  const both = leaves("the-word-and-a-claim.orbit");
  says(w.b, "orders.create");
  const states = (answer) => answer.rows.map((r) => [r.category, r.state]);
  const cli = join(ENGINE, "cli", "transfer.mjs");
  const preload = new URL("fakes/meanwhile.mjs", import.meta.url);
  preload.search = new URLSearchParams({ at: join(roomIn(w.b), "knowledge", "vocabulary"), runs: JSON.stringify([cli, "import", word, "--apply"]) });
  assert.deepEqual(states(answered(w.b, "import", both)), [["vocabulary", "NEW"], ["knowledge", "CONFLICT"]]);
  const beside = legible(spawnSync(process.execPath, ["--import", preload.href, cli, "import", both, "--json"], { cwd: w.b.checkout, env: w.b.env, encoding: "utf8" }), ["import", both]);
  assert.equal(beside.status, 0, beside.stderr);
  assert.equal(answered(w.b, "history").transfers.length, 1, "the other session has been here, and is done");
  assert.deepEqual(states(JSON.parse(beside.stdout)), [["knowledge", "CONFLICT"]], "the word is here by now, and still says that a part is kept by one");
});

test("26 and forks: whose project a file is about is asked of the repositories themselves", async (t) => {
  const w = twoMachines();
  t.after(w.remove);
  await worked(w.a);
  const { path } = answered(w.a, "export", "--all", `--output=${w.room}`, "--apply");
  const fork = machineAt(w.room, { user: "carol", at: "fork", upstream: w.upstream, remote: "https://git.example.test/carol/product.git" });
  const other = machineAt(w.room, { user: "eve", at: "else", upstream: repositoryAt(join(w.room, "elsewhere"), { "a.txt": "x" }, "another project"), remote: "https://git.example.test/team/other.git" });
  const found = transfer(fork, "import", path, "--apply");
  assert.equal(found.status, 2);
  const way = found.stderr.trim().split("\n").at(-1).trim();
  assert.match(way, /^node \S+cli\/transfer\.mjs import \S+ --map=prj-[0-9a-f]{12} --apply$|^node \S+cli\/transfer\.mjs import \S+ --map=prj-[0-9a-f]{12}$/);
  assert.equal(transfer(fork, "import", path, way.match(/--map=\S+/)[0], "--human", "--apply").status, 2, "an agent's shell cannot say it is a person");
  assert.equal(transfer(other, "import", path, "--apply").status, 2);
  assert.deepEqual([existsSync(fork.store), existsSync(other.store)], [false, false]);
  const reused = answered(other, "import", path, "--reuse-skills", "--apply");
  assert.deepEqual(reused.transfer.came.map((c) => c.category), ["skills"]);
});

test("a person at a terminal of their own is shown the plan and types its id; anything else writes nothing", { skip: python ? false : "no POSIX pty here (Windows, or no python3): NOT TESTED" }, async (t) => {
  const w = twoMachines();
  t.after(w.remove);
  await worked(w.a);
  const { path } = answered(w.a, "export", "--all", `--output=${w.room}`, "--apply");
  const fork = machineAt(w.room, { user: "carol", at: "fork", upstream: w.upstream, remote: null });
  const { plan, about } = answered(fork, "import", path, "--map=prj-" + JSON.parse(readFileSync(path, "utf8")).project.bound.slice(5, 17));
  const line = [process.execPath, join(ENGINE, "cli", "transfer.mjs"), "import", path, `--map=${about.project}`, "--human", "--apply", `--plan=${plan}`];
  const wrong = typedAt(fork, line, "yes");
  assert.deepEqual([wrong.exit, existsSync(fork.store)], [2, false], wrong.out);
  assert.match(wrong.out, /PREVIEW[^]*COMPARED[^]*type pln-[0-9a-f]{12} to import this:/, "they read what they are asked about first");
  const right = typedAt(fork, line, plan);
  assert.equal(right.exit, 0, right.out);
  assert.match(right.out, /IMPORTED +trf-/);
  assert.match(facts(fork), /Billing writes the invoice/);
});

const DRIVER = `
import json, os, pty, select, sys, time
argv, cwd, word = json.loads(sys.argv[1]), sys.argv[2], sys.argv[3]
pid, fd = pty.fork()
if pid == 0:
    os.chdir(cwd); os.execv(argv[0], argv)
out, sent, deadline = b"", False, time.time() + 60
while time.time() < deadline:
    if select.select([fd], [], [], 0.1)[0]:
        try: chunk = os.read(fd, 65536)
        except OSError: break
        if not chunk: break
        out += chunk
    if not sent and b"to import this:" in out:
        os.write(fd, word.encode() + b"\\n"); sent = True
_, st = os.waitpid(pid, 0)
sys.stdout.buffer.write(json.dumps({"exit": os.waitstatus_to_exitcode(st), "out": out.decode("utf8", "replace")}).encode())
`;

const typedAt = (machine, argv, word) => JSON.parse(spawnSync("python3", ["-c", DRIVER, JSON.stringify(argv), machine.checkout, word], { env: { ...machine.env, TERM: "dumb" }, encoding: "utf8" }).stdout);

test("19, 21, and a file from anywhere: a package that is not whole, not a file or not one at all is refused whole", async (t) => {
  const w = twoMachines();
  t.after(w.remove);
  await worked(w.a);
  const { path } = answered(w.a, "export", "--only=architecture", `--output=${w.room}`, "--apply");
  const text = readFileSync(path, "utf8");
  const files = { "changed.orbit": text.replace("Billing writes", "Billing burns"), "cut.orbit": text.slice(0, -40), "empty.orbit": "", "page.orbit": "<html></html>", "deep.orbit": "[".repeat(100000) };
  for (const [name, content] of Object.entries(files)) writeFileSync(join(w.room, name), content);
  if (posix) symlinkSync(path, join(w.room, "link.orbit"));
  for (const name of [...Object.keys(files), ...(posix ? ["link.orbit"] : []), "nowhere.orbit"]) {
    for (const command of ["inspect", "verify", "import"]) {
      const r = transfer(w.b, command, join(w.room, name));
      assert.deepEqual([r.status, r.stdout], [2, ""], `${command} ${name}`);
      assert.ok(r.stderr.length > 10 && !r.stderr.includes("burns") && !r.stderr.includes(w.room), r.stderr);
    }
  }
  assert.equal(existsSync(w.b.store), false);
  const away = w.b.cli("transfer", ["inspect", path], { cwd: w.room });
  assert.deepEqual([away.status, /AWAY/.test(away.stdout)], [0, true], "a file can be looked at where there is no project at all");
});

test("a file goes where a person says, spelled the way a person spells it, and never into a repository", async (t) => {
  const w = twoMachines();
  t.after(w.remove);
  await worked(w.a);
  const at = (output) => answered(w.a, "export", "--only=architecture", `--output=${output}`, "--apply");
  const home = at("~");
  assert.match(home.path.slice(w.a.home.length), /^[\\/]pkg-[0-9a-f]{12}-[0-9a-f]{8}\.orbit$/);
  assert.equal(at("../mine.orbit").path, join(w.a.checkout, "..", "mine.orbit"), "from where the command was run");
  assert.equal(answered(w.b, "inspect", home.path).state, "LOOKED_AT");
  assert.equal(answered(w.a, "inspect", "../mine.orbit").state, "LOOKED_AT");
  assert.equal(answered(w.a, "inspect", `~/${home.path.split(/[\\/]/).at(-1)}`).state, "LOOKED_AT");
  const before = keptBy(w.a);
  for (const output of [".", "docs", "docs/a.orbit", w.a.checkout, w.b.checkout, "../nowhere/a.orbit", "../mine.txt"]) assert.equal(transfer(w.a, "export", "--all", `--output=${output}`, "--apply").status, 2, output);
  assert.deepEqual(keptBy(w.a), before);
});
