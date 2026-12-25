// What moving a project's intelligence COSTS as the project grows (0.7.0, ADR 0066), measured, never assumed. Skipped in
// the suite (the large size writes tens of thousands of files); run it on purpose and read the numbers:
//
//   ORBIT_BENCH=1 node --test --test-reporter=spec test/perf/transfer.bench.mjs
//   ORBIT_BENCH=1 ORBIT_BENCH_SIZES=small,medium node --test --test-reporter=spec test/perf/transfer.bench.mjs
//
// Two computers of one repository on real disks, with real git, and every command run the way a person runs it: a process
// of its own through cli/transfer.mjs. For each it prints the wall time and the most memory that process ever held; for
// an import and a rollback also the longest that one batch held the store's lock (the journal's own clock), because a
// lock is taken for a dead process's after 60 seconds.
//
// What the first machine knows is written straight into its rooms, in the shape its owners write it: how it came to be
// known is not what is measured. What the second machine is asked afterwards is -- a claim recorded beside those the
// import brought, and the question a session asks before it works. And then it all comes once more, with every file and
// every record changed: written over what is there, and taken back in the order that has to look beneath.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { factoryPort } from "../../skills/orbit-help/factory.mjs";
import { createArchitecture } from "../../src/architecture/store.mjs";
import { makeFact } from "../../src/architecture/model.mjs";
import { effectiveOf } from "../../src/automation/settings.mjs";
import { createSourceTree } from "../../src/frontend/composite.mjs";
import { createEngineering } from "../../src/engineering/store.mjs";
import { makeFact as makePractice } from "../../src/engineering/model.mjs";
import { makeClaim } from "../../src/knowledge/model.mjs";
import { opportunityId } from "../../src/knowledge/opportunities.mjs";
import { createKnowledge } from "../../src/knowledge/store.mjs";
import { sha } from "../../src/hash.mjs";
import { createLessons } from "../../src/learn/lessons.mjs";
import { makeLesson } from "../../src/learn/lesson.mjs";
import { realIo } from "../../src/store/io.mjs";
import { STALE_MS } from "../../src/store/lock.mjs";
import { GOOD, PLAYBOOK_ID } from "../fakes/playbook.mjs";
import { committed, twoMachines, written } from "../fakes/two-machines.mjs";

const ON = process.env.ORBIT_BENCH === "1";

const SIZES = {
  small: { files: 200, facts: 100, claims: 500, gaps: 10, playbooks: 5, practices: 20, lessons: 10 },
  medium: { files: 2_000, facts: 1_000, claims: 5_000, gaps: 50, playbooks: 50, practices: 200, lessons: 100 },
  large: { files: 10_000, facts: 10_000, claims: 50_000, gaps: 200, playbooks: 300, practices: 1_000, lessons: 500 },
};

const WANTED = (process.env.ORBIT_BENCH_SIZES ?? Object.keys(SIZES).join(",")).split(",");

// ---- what the first machine knows ---------------------------------------------------------------------------------------

const upTo = (n, make) => Array.from({ length: n }, (_, i) => make(i));

const folder = (i) => `src/area-${i % 40}/part-${i % 500}`;

const fileAt = (i) => `${folder(i)}/file-${i}.mjs`;

const treeOf = ({ files }, plus = "") => ({ "package.json": "{\"name\":\"product\",\"version\":\"1.0.0\"}\n", ...Object.fromEntries(upTo(files, (i) => [fileAt(i), `export const f${i} = () => ${i}${plus};\n`])) });

const citing = (i, files) => ({ scope: [folder(i % files)], evidence: [fileAt(i % files), fileAt((i * 7 + 3) % files)] });

const part = (i) => `component:part-${i}`;

const even = (i, n) => (i % n) - ((i % n) % 2);

const CALLS = (from, to) => ({ kind: "relation", key: `${from} calls ${to}`, relation: "calls", from, to, statement: `${from} calls ${to} through its public door` });

const PART = (i) => ({ kind: "node", key: part(i), nodeKind: "component", name: `part-${i}`, statement: `Part ${i} keeps what its callers asked for — phần ${i}` });

// Every other fact is a part, and between two of them the call one makes to the other.
const factOf = (i) => (i % 2 ? CALLS(part(i - 1), part(even(i * 3 + 5, i + 1))) : PART(i));

const CLAIM = (i, files) => ({ subject: `part-${i % 5000}`, relation: "calls", object: `operation-${i}`, because: `its public door asks for operation ${i} before it answers`, source: "repository", strength: "observed", ...citing(i, files) });

const NEED = (i) => ({ subject: `part-${i}`, consequence: `outcome-${i}.seen`, observation: `view.of-${i}`, context: {}, conditional: false, because: [], by: "claim", tier: "observed" });

const gapOf = (i, at) => ({ id: opportunityId(`area${i}.view.read`), capability: `area${i}.view.read`, state: "candidate", remedy: null, needs: [NEED(i)], first: at, last: at, resolvedBy: null, decided: null, offered: null, asked: {}, history: [] });

const PRACTICE = (i) => ({ kind: "convention", key: `practice-${i}`, statement: `Every operation of part ${i} is a file of its own`, unknowns: [], source: "repository", strength: "observed" });

const LESSON = (i) => ({ kind: "saw", family: "failures", topic: "orbit-ui-failures", about: `case:case-${i}`, key: `step ${i % 9} click part/Save`, statement: `case-${i} stops at step ${i % 9} click part/Save in 2 of 2 sessions.`, applies: [`case case-${i}`], notWhen: [], sessions: 2, state: "confirmed" });

// As its owner would have written it: read once, by one session, against the tree as it is.
const SEEN = (at) => ({ support: { examples: 1, sessions: 1, against: 0, seen: ["s:0123456789ab"], contested: [] }, confidence: "possible", lastSeenBy: { host: "laptop-a", at } });

const hashedOf = (tree, folders) => Object.fromEntries(Object.entries(tree.fingerprints(folders)).map(([scope, { hash }]) => [scope, { hash }]));

function taught(machine, size, more = "") {
  const [io, root, at] = [realIo(), roomOf(machine), new Date().toISOString()];
  const scopes = hashedOf(createSourceTree([machine.checkout]), [...new Set(upTo(size.files, folder))]);
  const [now, commit] = [() => at, machine.git("rev-parse", "--short", "HEAD")];
  const [arch, know, eng, learn] = [createArchitecture(root, io), createKnowledge(root, io), createEngineering(root, io), createLessons(root, io)];
  const kept = (save, make, print) => (record) => save(make({ ...record, ...(record.because ? { because: `${record.because}${more}` } : { statement: `${record.statement}${more}` }) }, { now, commit, fingerprint: print(scopes[record.scope[0]].hash), status: "fresh" }));
  upTo(size.facts, (i) => ({ ...factOf(i), ...citing(i, size.files), source: "repository", confidence: "possible" })).forEach(kept(arch.save, makeFact, (hash) => hash));
  upTo(size.claims, (i) => ({ ...CLAIM(i, size.files), ...SEEN(at) })).forEach(kept(know.save, makeClaim, sha));
  upTo(size.practices, (i) => ({ ...PRACTICE(i), ...citing(i, size.files), ...SEEN(at) })).forEach(kept(eng.save, makePractice, sha));
  // What each room was read against, beside its records: without it none of them could say, and a package would go light.
  for (const room of [arch, know, eng]) room.setModel({ ...room.emptyModel(at), commit, scopes });
  upTo(size.gaps, (i) => gapOf(i, at)).forEach(know.saveOpportunity);
  upTo(size.lessons, LESSON).forEach((lesson) => learn.save(makeLesson({ ...lesson, fe_commit: commit }, { now, host: "laptop-a" })));
}

// Every file says something else, the second machine has that commit too, and the first one has read all of it again.
function movedOn([a, b], size) {
  written(a.checkout, treeOf(size, " + 1"));
  committed(a.checkout, "every file once more");
  b.git("pull", "-q", a.checkout, "main");
  taught(a, size, ", once more");
}

const roomOf = (machine) => join(machine.store, readdirSync(machine.store).find((name) => name.startsWith("repo-")));

const PROVIDED = (capability) => ({ capability, outcome: "provided", met: true, status: "selected", provider: { kind: "builtin", id: "orbit", key: "orbit:x", ownership: "plugin" }, why: "Orbit provides it" });

const LOOSE = effectiveOf([{ by: "machine", content: { skillFactory: { reuseFirst: false } } }]).values;

async function equipped(machine, n) {
  const f = factoryPort({ paths: { storeRoot: roomOf(machine) }, io: realIo() }, () => LOOSE, PROVIDED);
  for (const i of upTo(n, Number)) await registered(f, i);
}

async function registered(f, i) {
  const { id } = await f.scaffold({ provides: `area${i}.checklist.verification`, task: `tsk-${String(i).padStart(12, "0")}` });
  f.put({ id, name: "SKILL.md", text: GOOD.replaceAll(PLAYBOOK_ID, id), needs: ["project.context", "repository.read"] });
  const r = await f.register(id);
  assert.ok(r.ok, JSON.stringify(r.findings));
}

// ---- one command, as a person runs it -------------------------------------------------------------------------------------

const PEAK = "process.on('exit', () => { require('node:fs').writeFileSync(process.env.BENCH_PEAK, String(process.resourceUsage().maxRSS)); });\n";

const mib = (n) => `${(n / 1024 / 1024).toFixed(1)} MiB`;

const seconds = (ms) => (ms < 10_000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

function runner(room) {
  const [preload, peak] = [join(room, "peak.cjs"), join(room, "peak.txt")];
  writeFileSync(preload, PEAK);
  return (machine, name, args, opts = {}) => {
    const env = { ...machine.env, BENCH_PEAK: peak, NODE_OPTIONS: `--require=${preload}` };
    const began = performance.now();
    const r = spawnSync(process.execPath, [join(import.meta.dirname, "..", "..", "cli", `${name}.mjs`), ...args], { cwd: machine.checkout, env, encoding: "utf8", maxBuffer: 1024 * 1024 * 1024, ...opts });
    const took = performance.now() - began;
    if (r.status !== 0) throw new Error(`${name} ${args.join(" ")} exited ${r.status}\n${r.stdout?.slice(0, 2000)}\n${r.stderr?.slice(0, 4000)}`);
    return { took, peak: Number(readFileSync(peak, "utf8")) * 1024, out: r.stdout, answer: () => JSON.parse(r.stdout) };
  };
}

const row = (what, r, more = "") => console.log(`  ${what.padEnd(34)} ${seconds(r.took).padStart(9)}  peak ${mib(r.peak).padStart(9)}${more ? `  ${more}` : ""}`);

// The journal says when each line was written, and one batch is what stands between two: its writer held the lock no longer.
function longestTurn(machine, id, from) {
  const lines = readFileSync(join(roomOf(machine), "transfers", id, "journal.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  const at = lines.slice(lines.findIndex((l) => l.kind === from)).map((l) => Date.parse(l.at));
  return Math.max(0, ...at.slice(1).map((t, i) => t - at[i]));
}

const inTurns = (ms) => `longest turn ${seconds(ms)} (a lock is a dead one's after ${STALE_MS / 1000} s)`;

const acted = (answer) => answer.compared.reduce((n, c) => n + c.acts, 0);

for (const [name, size] of Object.entries(SIZES)) {
  test(`a ${name} project, moved from one computer to another`, { skip: ON && WANTED.includes(name) ? false : "ORBIT_BENCH=1 to run", timeout: 3_600_000 }, async (t) => {
    const world = twoMachines(treeOf(size));
    t.after(world.remove);
    const run = runner(world.room);
    const { a, b } = world;
    for (const machine of [a, b]) run(machine, "help", []);
    mkdirSync(join(a.home, "out"));
    taught(a, size);
    await equipped(a, size.playbooks);
    const file = join(a.home, "out", "product.orbit");
    console.log(`${name}: ${size.files} files · ${size.facts} facts · ${size.claims} claims · ${size.gaps} gaps · ${size.playbooks} playbooks · ${size.practices} practices · ${size.lessons} lessons`);
    row("list", run(a, "transfer", ["list", "--json"]));
    row("export --all (preview)", run(a, "transfer", ["export", "--all", "--json"]));
    row("export --all --apply", run(a, "transfer", ["export", "--all", `--output=${file}`, "--apply", "--json"]), `file ${mib(statSync(file).size)}`);
    row("inspect", run(b, "transfer", ["inspect", file, "--json"]));
    row("verify", run(b, "transfer", ["verify", file, "--json"]));
    const look = run(b, "transfer", ["import", file, "--json"]);
    assert.ok(look.answer().compared.every((c) => !c.states.STALE), "read at this very commit, none of it is stale here");
    const records = size.facts + size.claims + size.gaps + size.playbooks + size.practices + size.lessons;
    assert.equal(acted(look.answer()), records, "everything the first machine knows is on its way");
    row("import (preview)", look, `${records} to write`);
    const done = run(b, "transfer", ["import", file, "--apply", "--json"]);
    const { id } = done.answer().transfer;
    row("import --apply", done, inTurns(longestTurn(b, id, "opened")));
    const again = run(b, "transfer", ["import", file, "--apply", "--json"]);
    assert.equal(again.answer().state, "UNCHANGED");
    row("the same import again", again, "UNCHANGED");
    row("status", run(b, "transfer", ["status", id, "--json"]));
    const asked = join(b.home, "claim.jsonl");
    writeFileSync(asked, `${JSON.stringify({ ...CLAIM(3, size.files), because: "seen here as well" })}\n`);
    row("knowledge record, one claim", run(b, "knowledge", ["record", asked]));
    row("knowledge claims --subject", run(b, "knowledge", ["claims", "--subject=part-3"]));
    row("architecture facts", run(b, "architecture", ["facts"]));
    const [first, asks] = [run(b, "architecture", ["ensure"]), run(b, "architecture", ["ensure"])];
    assert.match(first.out, /^ARCHITECTURE BOOTSTRAP$/m, "no import passes for this machine's own first scan");
    assert.match(asks.out, /^ARCHITECTURE CURRENT$/m, "nothing the import brought makes this machine read the tree a second time");
    row("architecture ensure, first", first, "BOOTSTRAP");
    row("architecture ensure, again", asks, "CURRENT");
    const taken = (what, one) => row(what, run(b, "transfer", ["rollback", one, "--json"]), inTurns(longestTurn(b, one, "rollback-started")));
    taken("rollback", id);
    const here = () => run(b, "transfer", ["list", "--json"]).answer().categories;
    const alone = here();
    const [newer, bringing] = [join(a.home, "out", "newer.orbit"), (from) => run(b, "transfer", ["import", from, "--apply", "--json"])];
    const earlier = bringing(file).answer().transfer.id;
    movedOn([a, b], size);
    run(a, "transfer", ["export", "--all", `--output=${newer}`, "--apply", "--json"]);
    const over = bringing(newer);
    const later = over.answer().transfer.id;
    const rewritten = Object.values(over.answer().transfer.came).reduce((n, c) => n + Object.values(c.wrote).reduce((m, x) => m + x, 0), 0);
    assert.equal(rewritten, size.facts + size.claims + size.practices - 1, "all that changed is written over, but for the claim that is the second machine's own by now");
    row("import --apply, all of it changed", over, `${rewritten} written over, ${inTurns(longestTurn(b, later, "opened"))}`);
    taken("rollback of the earlier, first", earlier);
    taken("rollback of the later, then", later);
    assert.deepEqual(here(), alone, "and nothing of either is here any more");
  });
}
