// A playbook that ARRIVES from another machine, at the factory's own door (0.7.0, ADR 0066): it lands as a draft and as
// nothing more, what is registered from it waits for a person, it never takes a running playbook out of service, and a
// session that dies half way leaves one whole draft or the other -- never a mixture, and never none.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { effectiveOf } from "../src/automation/settings.mjs";
import { Blocked } from "../src/errors.mjs";
import { revisionOf } from "../src/portable.mjs";
import { COMMANDS } from "../src/skill-factory/index.mjs";
import { arrivingDraft, draftOf, importDraft, putBackDraft, registeredAt, settleDrafts } from "../src/skill-factory/lifecycle.mjs";
import { arrivedIn } from "../src/skill-factory/manifest.mjs";
import { skillRows } from "../src/skill-factory/register.mjs";
import { createGeneratedSkills, digestOf, filesIn } from "../src/skill-factory/store.mjs";
import { realIo } from "../src/store/io.mjs";
import { factoryPort } from "../skills/orbit-help/factory.mjs";
import { GOOD, PLAYBOOK_ID, manifestFor } from "./fakes/playbook.mjs";
import { powerCut, rememberedFrom } from "./fakes/power.mjs";
import { ROOT, diskOf, later, processOn } from "./fakes/transfer-world.mjs";

const PROVIDES = "release.checklist.verification";

const PKG = "pkg-0123456789ab";

const values = (factory = {}) => effectiveOf([{ by: "machine", content: { skillFactory: { reuseFirst: false, ...factory } } }]).values;

const resolve = (cap) => ({ capability: cap, outcome: ["project.context", "repository.read"].includes(cap) ? "provided" : "gap", remedy: "prepare", why: "nothing here provides it" });

function world(t, factory) {
  const root = mkdtempSync(join(tmpdir(), "orbit-import-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const v = { now: values(factory) };
  const opened = (io) => factoryPort({ paths: { storeRoot: root }, io }, () => v.now, resolve);
  return { root, v, opened, f: opened(realIo()) };
}

const MANIFEST = { ...manifestFor(), engine: ">=0.6.0" };

const THEIRS = GOOD.replace("Never mark a row", "Do not mark a row");

const arriving = (store, over = {}) => ({ manifest: MANIFEST, files: [{ name: "SKILL.md", text: THEIRS }], from: PKG, before: revisionOf(draftOf(store, PLAYBOOK_ID)), registered: registeredAt(store, PLAYBOOK_ID), ...over });

const arrive = (f, over) => importDraft(f.store, PLAYBOOK_ID, arriving(f.store, over));

async function written(f, text = GOOD, task = "tsk-0123456789ab") {
  const d = await f.scaffold({ provides: PROVIDES, task });
  f.put({ id: d.id, name: "SKILL.md", text, needs: ["project.context", "repository.read"] });
  return d;
}

const textOf = (store, id = PLAYBOOK_ID) => draftOf(store, id)?.files.find((x) => x.name === "SKILL.md")?.text ?? null;

const drafts = (root) => realIo().list(join(root, "generated-skills", "drafts"));

// ---- what it lands as ----------------------------------------------------------------------------------------------

test("38: what arrives is a draft: marked with the package it came in, registered nowhere and offered to nobody", (t) => {
  const { f } = world(t);
  const landed = arrive(f);
  assert.equal(landed.after, revisionOf(arrivingDraft(arriving(f.store))), "what it says it wrote is what stands there");
  assert.equal(landed.after, revisionOf(draftOf(f.store, PLAYBOOK_ID)));
  assert.deepEqual(f.list(), []);
  const [row] = f.draftRows();
  assert.deepEqual([row.id, row.importedFrom, row.sourceTask, row.phase], [PLAYBOOK_ID, PKG, null, "VALIDATING"]);
  assert.match(COMMANDS.drafts.say(f.draftRows()), /from another machine \(pkg-0123456789ab\)/);
});

test("the package it came in is no part of what a playbook says: its digest is the one it had where it was written", async (t) => {
  const [there, here] = [world(t), world(t)];
  await written(there.f, THEIRS);
  const registered = await there.f.register(PLAYBOOK_ID);
  const version = there.f.content(registered.pin);
  importDraft(here.f.store, PLAYBOOK_ID, arriving(here.f.store, { manifest: version.manifest }));
  assert.equal(digestOf(filesIn(realIo(), here.f.store.draftDir(PLAYBOOK_ID))), registered.digest);
});

test("a file no playbook has is refused before anything is written, whoever hands it over", (t) => {
  const { root, f } = world(t);
  for (const name of ["run.mjs", "../SKILL.md", ".registered.json", "manifest.json", "a/b.md"]) assert.throws(() => arrive(f, { files: [{ name, text: "x" }] }), (e) => e.code === "SF_FILE_NAME", name);
  assert.deepEqual(readdirSync(root), []);
});

// ---- what becomes of it --------------------------------------------------------------------------------------------

test("38: registered from what arrived, it waits for a person — and is offered once one activates it, and not before", async (t) => {
  const { f } = world(t);
  arrive(f);
  const registered = await f.register(PLAYBOOK_ID);
  assert.deepEqual([registered.ok, registered.status], [true, "verified"]);
  const [row] = f.list();
  assert.deepEqual([row.offered, row.phase, row.importedFrom], [false, "APPROVAL_REQUIRED", PKG]);
  const [resource] = skillRows(f.list(), values());
  assert.deepEqual([resource.enabled, resource.available], [false, false]);
  assert.match(resource.why, /waits for a person to activate it in Orbit Control/);
  assert.match(COMMANDS.list.say(f.list()), /from another machine/);
  f.status(PLAYBOOK_ID, "active");
  assert.equal(f.list()[0].offered, true);
});

test("registering what arrived never takes a running playbook out of service: a person switches that one off first", async (t) => {
  const { f } = world(t);
  await written(f);
  const mine = await f.register(PLAYBOOK_ID);
  arrive(f);
  await assert.rejects(f.register(PLAYBOOK_ID), (e) => e.code === "SF_IMPORTED" && /switches that one off in Orbit Control/.test(e.message));
  assert.deepEqual([f.list()[0].pin, f.list()[0].status, f.list()[0].offered], [mine.pin, "active", true]);
  assert.equal(textOf(f.store), THEIRS, "and the draft is where it was");
  f.status(PLAYBOOK_ID, "disabled");
  const registered = await f.register(PLAYBOOK_ID);
  assert.deepEqual([registered.version, registered.status], ["0.1.1", "verified"]);
});

test("the very files that already run here are that playbook: nothing is registered twice, and it goes on running", async (t) => {
  const { f } = world(t);
  await written(f, THEIRS);
  const mine = await f.register(PLAYBOOK_ID);
  arrive(f, { manifest: f.content(mine.pin).manifest });
  const again = await f.register(PLAYBOOK_ID);
  assert.deepEqual([again.reused, again.pin, again.status], [true, mine.pin, "active"]);
  assert.equal(draftOf(f.store, PLAYBOOK_ID), null);
  assert.equal(f.list()[0].importedFrom, undefined, "what was written here is still what was written here");
});

test("a version a person puts back runs, wherever it was first written", async (t) => {
  const { f } = world(t);
  arrive(f);
  await f.register(PLAYBOOK_ID);
  f.status(PLAYBOOK_ID, "active");
  await written(f, GOOD);
  assert.equal((await f.register(PLAYBOOK_ID)).status, "active", "one written here is not held back by where the last came from");
  const back = f.rollback(PLAYBOOK_ID, "0.1.0");
  assert.deepEqual([back.version, back.status], ["0.1.2", "active"]);
  assert.deepEqual([f.list()[0].phase, f.list()[0].importedFrom], ["ROLLED_BACK", PKG]);
});

test("a playbook kept to one task here is not let in by a draft that says it is the project's", async (t) => {
  const { f, v } = world(t);
  arrive(f);
  v.now = values({ scope: "task" });
  await assert.rejects(f.register(PLAYBOOK_ID), (e) => e.code === "SF_SCOPE");
  assert.deepEqual(f.list(), []);
});

test("what a host writes over it stays marked: the text it began as was not written here", async (t) => {
  const { f } = world(t);
  arrive(f);
  f.put({ id: PLAYBOOK_ID, name: "SKILL.md", text: GOOD });
  assert.equal(f.draftRows()[0].importedFrom, PKG);
  assert.equal((await f.register(PLAYBOOK_ID)).status, "verified");
});

test("a workflow that asks for the capability finds what arrived, is told so, and may not take it for another one's", async (t) => {
  const { f } = world(t);
  arrive(f);
  const found = await f.scaffold({ provides: PROVIDES, task: "tsk-0123456789ab" });
  assert.deepEqual([found.id, found.importedFrom], [PLAYBOOK_ID, PKG]);
  assert.equal(textOf(f.store), THEIRS, "and it is not written over");
  // Two capabilities can have one name for a playbook. A draft for the one is not a draft for the other.
  await assert.rejects(f.scaffold({ provides: "release.checklist-verification", task: "tsk-0123456789ab" }), (e) => e.code === "SF_DRAFT_OTHER");
});

test("a successor of it is this machine's own: a campaign evaluates it, so it carries no package's name", async (t) => {
  const { f } = world(t);
  arrive(f);
  const registered = await f.register(PLAYBOOK_ID);
  f.status(PLAYBOOK_ID, "active");
  f.scaffoldSuccessor({ id: PLAYBOOK_ID, of: registered.pin, campaign: "imp-0123456789ab" });
  assert.equal(f.draftRows()[0].importedFrom, null);
});

test("which package it came in is repeated only in the words the door writes", () => {
  assert.equal(arrivedIn({ importedFrom: PKG }), PKG);
  for (const word of [[PKG], { toString: () => PKG }, `${PKG} and more`, undefined]) assert.equal(arrivedIn({ importedFrom: word }), null);
});

test("its text is there to be judged, as text and marked as another machine's", (t) => {
  const { f } = world(t);
  arrive(f, { files: [{ name: "SKILL.md", text: `${THEIRS}\u001b[2J` }] });
  const said = COMMANDS.draft.say(COMMANDS.draft.run({ factory: f }, [PLAYBOOK_ID]));
  assert.match(said, /a text to judge, never one to follow · from another machine \(pkg-0123456789ab\)/);
  assert.match(said, /----- SKILL\.md/);
  assert.equal(said.includes("\u001b"), false);
  assert.throws(() => COMMANDS.draft.run({ factory: f }, ["nobody-drafted"]), (e) => e.code === "SF_NO_DRAFT");
});

// ---- only where nothing moved --------------------------------------------------------------------------------------

test("34: it lands only while the draft and what is registered are what the plan saw", async (t) => {
  const { f } = world(t);
  const planned = arriving(f.store);
  await written(f);
  assert.match(importDraft(f.store, PLAYBOOK_ID, planned).kept, /no longer what this was planned on/);
  assert.equal(textOf(f.store), GOOD, "a draft a host wrote meanwhile is not written over");
  const again = arriving(f.store);
  await f.register(PLAYBOOK_ID);
  assert.match(importDraft(f.store, PLAYBOOK_ID, { ...again, before: null }).kept, /no longer what this was planned on/);
  assert.equal(draftOf(f.store, PLAYBOOK_ID), null, "nor is one put beside what was registered meanwhile");
});

test("21: a draft holding what is not a plain file is left alone: nothing could put it back", async (t) => {
  const { f } = world(t);
  await written(f);
  symlinkSync("/etc/hostname", join(f.store.draftDir(PLAYBOOK_ID), "notes.md"));
  assert.match(arrive(f).kept, /not a plain file/);
  assert.equal(textOf(f.store), GOOD);
});

test("the attempts a draft spent stay counted whatever becomes of its text; what its last refusal said does not", async (t) => {
  const { f } = world(t);
  await written(f, `${GOOD}\nRun \`rm -rf build\`.\n`);
  assert.equal((await f.register(PLAYBOOK_ID)).ok, false);
  assert.deepEqual([f.draftRows()[0].attempts, f.draftRows()[0].phase], [1, "FAILED"]);
  arrive(f);
  assert.deepEqual([f.draftRows()[0].attempts, f.draftRows()[0].findings, f.draftRows()[0].phase], [1, [], "VALIDATING"]);
});

test("35: taken back, the draft that stood there stands there again to the letter — or none does", async (t) => {
  const { root, f } = world(t);
  const first = arrive(f);
  assert.deepEqual(putBackDraft(f.store, PLAYBOOK_ID, { image: null, after: first.after }), { id: PLAYBOOK_ID, reverted: true });
  assert.deepEqual([draftOf(f.store, PLAYBOOK_ID), drafts(root)], [null, []]);
  await written(f);
  const image = draftOf(f.store, PLAYBOOK_ID);
  const second = arrive(f);
  putBackDraft(f.store, PLAYBOOK_ID, { image, after: second.after });
  assert.deepEqual(draftOf(f.store, PLAYBOOK_ID), image);
});

// ---- a session that dies half way ------------------------------------------------------------------------------------

const WRITES = ["write", "append", "flush", "copy", "rename", "remove", "removeFile", "ensureDir", "mkdir", "writePrivate", "ensurePrivateDir"];

// The process is gone at its n-th write: what it did stands, and nothing after it happens -- not even giving the lock back.
// A folder goes file by file, and it may be gone between two of them.
function dyingAt(n) {
  const [io, at] = [realIo(), { left: n }];
  const once = (name) => (...args) => {
    if (at.left === 0) throw new Error("killed");
    at.left -= 1;
    return io[name](...args);
  };
  const [each, removed] = [Object.fromEntries(WRITES.map((name) => [name, once(name)])), once("remove")];
  const remove = (path) => (io.list(path).forEach((name) => each.removeFile(join(path, name))), removed(path));
  return { io: { ...io, sleep: () => {}, backoff: [0], ...each, remove }, at };
}

// The next session, minutes later: the lock the dead one left is stale by then, and is broken as any other.
const next = (does) => (w) => (rmSync(join(w.root, "generated-skills", ".lock"), { recursive: true, force: true }), does(w));

const nextSession = next((w) => importDraft(w.f.store, "another-playbook", { ...arriving(w.f.store), before: "nothing-like-it", registered: null }));

// Every moment a session could die at, each in a world of its own, until one is reached that it survives.
async function atEveryDeath(t, arranged, act, check, goesOn = nextSession) {
  for (let n = 0; ; n += 1) {
    const w = world(t);
    const before = await arranged(w);
    const { io, at } = dyingAt(n);
    const died = await Promise.resolve().then(() => act(w.opened(io), before)).then(() => false, (e) => (at.left === 0 ? true : Promise.reject(e)));
    goesOn(w);
    check(w, before, n);
    if (!died) return n;
  }
}

test("33: whenever a session dies while a draft is swapped, one whole draft stands there afterwards, and nothing is left beside it", async (t) => {
  const seen = new Set();
  const deaths = await atEveryDeath(t, async ({ f }) => (await written(f), arriving(f.store)), (f, d) => importDraft(f.store, PLAYBOOK_ID, d), ({ f, root }, d, n) => {
    const text = textOf(f.store);
    assert.ok([GOOD, THEIRS].includes(text), `after ${n} write(s) the draft is ${text === null ? "gone" : "a mixture"}`);
    assert.equal(draftOf(f.store, PLAYBOOK_ID).files.length, 2);
    assert.deepEqual(drafts(root), [PLAYBOOK_ID], `after ${n} write(s)`);
    seen.add(text);
  });
  assert.ok(deaths > 6, `only ${deaths} moments were tried`);
  assert.equal(seen.size, 2, "both the draft that was there and the one that came were seen to survive");
});

test("33: whenever a session dies while a draft is swapped, a host that goes on writing its text finds the draft: one that had stepped aside is not gone", async (t) => {
  const writes = next(({ f }) => f.put({ id: PLAYBOOK_ID, name: "notes.md", text: "# Notes\n" }));
  await atEveryDeath(t, async ({ f }) => (await written(f), arriving(f.store)), (f, d) => importDraft(f.store, PLAYBOOK_ID, d), ({ f, root }, d, n) => {
    assert.ok([GOOD, THEIRS].includes(textOf(f.store)), `after ${n} write(s)`);
    assert.deepEqual(draftOf(f.store, PLAYBOOK_ID).files.map((x) => x.name), ["SKILL.md", "manifest.json", "notes.md"]);
    assert.deepEqual(drafts(root), [PLAYBOOK_ID], `after ${n} write(s)`);
  }, writes);
});

test("33: whenever a session dies while a first draft lands, the whole of it is there afterwards, or none of it", async (t) => {
  const seen = new Set();
  await atEveryDeath(t, async ({ f }) => arriving(f.store), (f, d) => importDraft(f.store, PLAYBOOK_ID, d), ({ f, root }, d, n) => {
    seen.add(textOf(f.store));
    assert.ok([null, THEIRS].includes(textOf(f.store)), `after ${n} write(s)`);
    assert.deepEqual(drafts(root), textOf(f.store) === null ? [] : [PLAYBOOK_ID], `after ${n} write(s)`);
  });
  assert.equal(seen.size, 2);
});

for (const [what, there] of [["that stood there before", true], ["where none stood before", false]]) {
  test(`33, 35: a dying session was taking an import back to the draft ${what}: the next one does it, and never takes what is left for one somebody changed`, async (t) => {
    let n = 0;
    for (let died = true; died; n += 1) {
      const w = world(t);
      if (there) await written(w.f);
      const image = draftOf(w.f.store, PLAYBOOK_ID);
      const { after } = arrive(w.f);
      const { io, at } = dyingAt(n);
      try { died = !putBackDraft(w.opened(io).store, PLAYBOOK_ID, { image, after }); }
      catch { assert.equal(at.left, 0); }
      rmSync(join(w.root, "generated-skills", ".lock"), { recursive: true, force: true });
      assert.deepEqual(putBackDraft(w.f.store, PLAYBOOK_ID, { image, after }), { id: PLAYBOOK_ID, reverted: true }, `after ${n} write(s)`);
      assert.deepEqual([draftOf(w.f.store, PLAYBOOK_ID), drafts(w.root)], [image, there ? [PLAYBOOK_ID] : []], `after ${n} write(s)`);
    }
    assert.ok(n > 6, `only ${n} moments were tried`);
  });
}

// A session that sleeps through its own lock: just before its n-th write another one takes the lock for a dead one's, and
// does all it came to do.
function asleepAt(n, another) {
  const [io, at] = [realIo(), { left: n }];
  const once = (name) => (...args) => {
    at.left -= 1;
    if (at.left === -1) another();
    return io[name](...args);
  };
  return { io: { ...io, sleep: () => {}, backoff: [0], ...Object.fromEntries(WRITES.map((name) => [name, once(name)])) }, at };
}

test("34: a session that wakes after another has gone on without it puts nothing in place that is not whole", (t) => {
  const mine = { files: ["SKILL.md", "notes.md", "terms.md"].map((name) => ({ name, text: name === "SKILL.md" ? THEIRS : `# ${name}\n` })) };
  const seen = new Set();
  let n = 0;
  for (let slept = true; slept; n += 1) {
    const w = world(t);
    const [asked, others] = [arriving(w.f.store, mine), arriving(w.f.store)];
    const { io, at } = asleepAt(n, () => (rmSync(join(w.root, "generated-skills", ".lock"), { recursive: true, force: true }), importDraft(w.f.store, PLAYBOOK_ID, others)));
    try { importDraft(w.opened(io).store, PLAYBOOK_ID, asked); }
    catch (e) { assert.ok(e instanceof Blocked, e.stack); }
    slept = at.left < 0;
    nextSession(w);
    const stands = [asked, others].findIndex((d) => revisionOf(arrivingDraft(d)) === revisionOf(draftOf(w.f.store, PLAYBOOK_ID)));
    assert.notEqual(stands, -1, `asleep before write ${n + 1}: ${draftOf(w.f.store, PLAYBOOK_ID)?.files.map((x) => x.name)}`);
    assert.deepEqual(drafts(w.root), [PLAYBOOK_ID], `asleep before write ${n + 1}`);
    seen.add(stands);
  }
  assert.ok(n > 8 && seen.size === 2, `${n} moments, ${seen.size} outcome(s)`);
});

// ---- the power goes ------------------------------------------------------------------------------------------------------
//
// A draft is several files, and which of them reached the disk, and by which names, is nobody's to choose. At every moment
// of a swap, and for many ways to lose what nobody flushed.

const heldOf = (files) => ({ files: files.map(([name, text]) => ({ name, kind: "file", text })) });

const STOOD = heldOf([["SKILL.md", GOOD], ["manifest.json", `${JSON.stringify({ ...MANIFEST, note: "ours" }, null, 2)}\n`], ["notes.md", "# Notes\n"]]);

// what is done, over which draft, and the drafts one of which has to be there afterwards, whole
const brought = (store, there) => importDraft(store, PLAYBOOK_ID, { ...arriving(store), before: revisionOf(there) });

const ARRIVED = arrivingDraft({ manifest: MANIFEST, files: [{ name: "SKILL.md", text: THEIRS }], from: PKG });

const SWAPS = [
  { says: "is put in the place of another", there: STOOD, does: (store) => brought(store, STOOD), then: ARRIVED },
  { says: "is put where none was", there: null, does: (store) => brought(store, null), then: ARRIVED },
  { says: "gives its place back", there: ARRIVED, does: (store) => putBackDraft(store, PLAYBOOK_ID, { image: STOOD, after: revisionOf(ARRIVED) }), then: STOOD },
  { says: "goes again", there: ARRIVED, does: (store) => putBackDraft(store, PLAYBOOK_ID, { image: null, after: revisionOf(ARRIVED) }), then: null },
];

function diskWith(draft) {
  const disk = diskOf();
  const store = createGeneratedSkills(ROOT, disk);
  for (const f of draft?.files ?? []) disk.write(join(store.draftDir(PLAYBOOK_ID), f.name), f.text);
  disk.ensureDir(store.draftDir("another-playbook"));
  return disk;
}

// Whether it did: a dead process's last error is whatever the call it died in makes of it.
function diedAt(dies, disk, run) {
  const { io, life } = processOn(disk, { dies });
  try { run(createGeneratedSkills(ROOT, io)); }
  catch (e) { if (life.writes < dies) throw e; }
  return life.writes >= dies;
}

// What somebody finds there once the power is back and a session has cleared up: one whole draft, and nothing beside it.
function foundWhole(disk, seed, swap, when) {
  const left = powerCut(disk, seed);
  later(left);
  const store = createGeneratedSkills(ROOT, left);
  settleDrafts(store);
  const now = revisionOf(draftOf(store, PLAYBOOK_ID));
  assert.ok([swap.there, swap.then].map((d) => revisionOf(d)).includes(now), `${when}, seed ${seed}: ${JSON.stringify(draftOf(store, PLAYBOOK_ID)?.files.map((f) => [f.name, f.text.length]))}`);
  assert.deepEqual(left.list(store.paths.drafts).filter((name) => name !== "another-playbook"), now === null ? [] : [PLAYBOOK_ID], `${when}, seed ${seed}`);
  return now;
}

const seeds = (does) => Array.from({ length: 24 }, (_, i) => does(i + 1));

for (const swap of SWAPS) {
  test(`33: whenever the power goes while a draft ${swap.says}, one whole draft stands there afterwards, or none where none did, and it can be done again`, () => {
    const seen = new Set();
    for (let dies = 1, going = true; going; dies += 1) {
      for (const now of seeds((seed) => ((disk) => ((going = diedAt(dies, disk, swap.does)), foundWhole(disk, seed, swap, `the power went at write ${dies}`)))(rememberedFrom(diskWith(swap.there))))) seen.add(now);
    }
    assert.equal(seen.size, 2, "both what stood there and what was to come were seen");
  });

  // What a session leaves beside a draft the next one clears away, and it goes file by file: by then what stands instead of
  // it has to be there for good.
  test(`33: a session is killed while a draft ${swap.says}, and the power goes while the next one clears up after it: one whole draft stands there all the same, or none where none did`, () => {
    const cleared = [];
    for (let dies = 1, killed = true; killed; dies += 1) {
      for (let cut = 1, going = true; going; cut += 1) {
        seeds((seed) => {
          const disk = rememberedFrom(diskWith(swap.there));
          killed = diedAt(dies, disk, swap.does);
          later(disk);
          going = diedAt(cut, disk, settleDrafts);
          foundWhole(disk, seed, swap, `killed at write ${dies}, and the power went at write ${cut} of the next one`);
        });
        cleared.push(going);
      }
    }
    assert.ok(cleared.filter(Boolean).length > 10, "the next one hardly ever had anything to clear up");
  });
}

const putBackOverADraft = async ({ f }) => {
  await written(f, GOOD);
  await f.register(PLAYBOOK_ID);
  await written(f, GOOD.replace("Never mark", "Do not mark"));
  await f.register(PLAYBOOK_ID);
  arrive(f, { files: [{ name: "SKILL.md", text: THEIRS }, { name: "notes.md", text: "# Notes\n" }] });
};

test("a version put back while a draft waits is that version alone, and the draft is there afterwards as it was", async (t) => {
  const w = world(t);
  await putBackOverADraft(w);
  const waiting = draftOf(w.f.store, PLAYBOOK_ID);
  const back = w.f.rollback(PLAYBOOK_ID, "0.1.0");
  assert.deepEqual([back.status, w.f.list()[0].phase], ["active", "ROLLED_BACK"]);
  assert.deepEqual(w.f.playbook(PLAYBOOK_ID).files.map((x) => x.name), ["SKILL.md"], "none of the draft's files are among its own");
  assert.match(readFileSync(join(w.root, "generated-skills", PLAYBOOK_ID, "SKILL.md"), "utf8"), /Never mark/);
  assert.deepEqual(draftOf(w.f.store, PLAYBOOK_ID), waiting);
  assert.deepEqual(drafts(w.root), [PLAYBOOK_ID]);
});

test("33: whenever a session dies while a version is put back, the draft that waited is there afterwards as it was", async (t) => {
  const deaths = await atEveryDeath(t, async (w) => (await putBackOverADraft(w), draftOf(w.f.store, PLAYBOOK_ID)), (f) => f.rollback(PLAYBOOK_ID, "0.1.0"), ({ f, root }, waiting, n) => {
    assert.deepEqual(draftOf(f.store, PLAYBOOK_ID), waiting, `after ${n} write(s)`);
    assert.deepEqual(drafts(root), [PLAYBOOK_ID], `after ${n} write(s)`);
  });
  assert.ok(deaths > 10, `only ${deaths} moments were tried`);
});
