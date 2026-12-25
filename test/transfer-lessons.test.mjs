// What a project's test sessions taught, carried from one machine to another (0.7.0, ADR 0066). WHAT was learned travels;
// on which machines, in how many sessions and how sure that made anybody stays. What arrives is a hint nobody here has
// confirmed -- it opens no session, backs no recommendation and instructs nobody -- until two sessions here see it for
// themselves, or a person here says so.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { findingsOf } from "../src/learn/families/index.mjs";
import { evidenceOf } from "../src/learn/evidence.mjs";
import { tombstoneFor } from "../src/learn/forget.mjs";
import { formatLesson, makeLesson } from "../src/learn/lesson.mjs";
import { createLessons } from "../src/learn/lessons.mjs";
import { promote } from "../src/learn/promote.mjs";
import { indexText, recall as recalled } from "../src/learn/recall.mjs";
import { recommendationsFor } from "../src/learn/recommend.mjs";
import { lessonsTransfer, machinesOf } from "../src/learn/transfer.mjs";
import { lessons, recall, why } from "../src/learn/views/lessons.mjs";
import { accept } from "../src/learn/views/decide.mjs";
import { forget, remember } from "../src/learn/views/write.mjs";
import { hostNames } from "../src/portable.mjs";
import { suggestionsFrom } from "../src/qa/suggest.mjs";
import { namesThisMachine } from "../src/transfer/guard.mjs";
import { providersOf } from "../src/transfer/providers.mjs";
import { EXCLUSIONS } from "../src/transfer/vocab.mjs";
import { fakeIo } from "./fakes/io.mjs";
import { brought, packed, planFor, sent, statesOf } from "./fakes/transfer.mjs";

const HEAD = "abcdef1";

const OLDER = "1234567";

// One computer: its lessons, on a disk of its own, and the build its checkout is at.
function computer({ host = "laptop-a", head = HEAD, kept = [], ofTheProject = () => false, io = fakeIo({ host, now: () => "2026-12-20T10:00:00.000Z" }) } = {}) {
  const learn = createLessons("/store", io);
  const here = { io, learn, head, names: (value) => namesThisMachine({ names: machinesOf(learn).flatMap(hostNames), said: ofTheProject })(value), ctx: { learn, frontend: { commit: () => here.head }, now: () => "2026-12-23T10:00:00.000Z" }, providers: providersOf([lessonsTransfer({ learn, head: () => here.head })]) };
  for (const l of kept) learn.save(l);
  return here;
}

const SAVE = { kind: "saw", family: "failures", topic: "orbit-ui-failures", about: "case:place-order", key: "step 3 click orders/Save" };

const saw = (over = {}) => makeLesson({ ...SAVE, statement: "place-order stops at step 3 click orders/Save, on kiosk-berlin and laptop-a.", applies: ["case place-order", `frontend ${HEAD}`, "machines kiosk-berlin, laptop-a"], notWhen: ["1 later session of this case passed on kiosk-berlin"], state: "validated", because: "2 independent session(s) on 2 machine(s); 0 contradict", sessions: 2, counters: { for: 2, against: 0, hosts: 2, runs: 3, notes: 0 }, evidence: { sessions: ["kiosk-berlin@2026-12-01"], runs: [{ session: "kiosk-berlin@2026-12-01", status: "FAIL" }], notes: [], missing: ["why"] }, scope: { hosts: ["kiosk-berlin", "laptop-a"], control: "orders/Save" }, fe_commit: HEAD, firstSeen: "2026-12-01T09:00:00.000Z", confirmed: "2026-12-02T09:00:00.000Z", ...over }, { now: () => "2026-12-03T00:00:00.000Z", host: "laptop-a" });

const said = (statement = "Seed the ledger first", over = {}) => makeLesson({ kind: "said", family: "notes", topic: "orbit-ui-feedback", about: "case:place-order", key: statement, statement, applies: ["anything touching case:place-order"], notWhen: ["on a fresh database"], state: "validated", because: "a person said so on 2026-12-01 — an instruction, not an inference", fe_commit: HEAD, confirmed: "2026-12-01T09:00:00.000Z", ...over }, { now: () => "2026-12-01T09:00:00.000Z", host: "laptop-a" });

const entriesOf = (doc) => doc.categories.lessons.entries;

const contents = (c) => JSON.stringify([...c.io.files.entries()].sort());

// As a real binding asks: of every record, whether it names a machine a lesson here knows of.
const packedBy = (c) => packed(c.providers, {}, { names: c.names });

const leftBy = (c) => packedBy(c).left.map((x) => [x.id, x.reason]);

const fromAnother = (...kept) => sent(packed(computer({ kept }).providers));

function printed(run) {
  const [was, lines] = [console.log, []];
  console.log = (...a) => lines.push(a.join(" "));
  try { run(); } finally { console.log = was; }
  return lines.join("\n");
}

// ---- leaving -----------------------------------------------------------------------------------------------------------

test("a lesson leaves as what it says and when it applies -- never where, how often, or how sure that made anybody", () => {
  const [entry] = entriesOf(packed(computer({ kept: [saw({ decisions: [{ rec: "rec--x", state: "applied", by: "laptop-a" }] })] }).providers));
  assert.deepEqual(entry.value, { ...SAVE, statement: "place-order stops at step 3 click orders/Save, on another machine.", applies: ["case place-order", `frontend ${HEAD}`], notWhen: [] });
  assert.deepEqual([entry.id, entry.origin], [saw().id, { stood: "certain", commit: HEAD, at: "2026-12-02T09:00:00.000Z" }]);
  assert.doesNotMatch(JSON.stringify(entry), /kiosk|laptop|session|decision|because|evidence/);
});

// The families' own words, over a ledger two machines wrote: whatever one of them comes to say about a machine is found here.
test("nothing any family of lessons learned names a machine when it leaves, and what is about one stays", () => {
  const run = (day, host, over = {}) => ({ at: `2026-11-${day}T09:00:00.000Z`, host, case: "place-order", status: "FAIL", done: 2, of: 5, fe_commit: OLDER, failedStep: { i: 3, do: "click", on: "orders/Save" }, ...over });
  const passed = { status: "PASS", done: 5, failedStep: undefined };
  const RUNS = [
    run("01", "kiosk-berlin", { ...passed, fe_commit: "0000001", ms: 4000 }), run("02", "laptop-hanoi", { ...passed, fe_commit: "0000001", ms: 4000 }),
    run("03", "kiosk-berlin"), run("04", "laptop-hanoi"), run("05", "kiosk-berlin", passed), run("06", "laptop-hanoi"), run("07", "laptop-hanoi", passed),
    run("08", "kiosk-berlin", { case: "refund-order", status: "BLOCKED", failedStep: undefined }), run("09", "laptop-hanoi", { case: "refund-order", status: "BLOCKED", failedStep: undefined }),
    run("08", "kiosk-berlin", { case: "cancel-order", ...passed, fe_commit: "0000001" }), run("09", "laptop-hanoi", { case: "cancel-order", failedStep: { i: 2, do: "click", on: "orders/Cancel" } }), run("10", "kiosk-berlin", { case: "cancel-order", failedStep: { i: 2, do: "click", on: "orders/Cancel" } }),
    ...["10", "11", "12"].flatMap((d) => ["kiosk-berlin", "laptop-hanoi"].map((h) => run(d, h, { case: "list-orders", ...passed, ms: 2000, fe_commit: "0000001" }))),
    ...["13", "14", "15"].flatMap((d) => ["kiosk-berlin", "laptop-hanoi"].map((h) => run(d, h, { case: "list-orders", ...passed, ms: 9000 }))),
  ];
  const c = computer();
  promote(c.learn, findingsOf(evidenceOf({ memory: { runs: () => RUNS, notes: () => [], host: "laptop-a" }, frontend: { commit: () => OLDER } }, {})), { head: OLDER });
  const families = [...new Set(c.learn.all().map((l) => l.family))].sort();
  assert.deepEqual(families, ["drift", "failures", "recovery", "timing"], "every family that reads a run has something to say here");
  assert.ok(c.learn.all().some((l) => /kiosk-berlin/.test(l.statement)), "and says where it saw it, on the machine that saw it");
  const { left, ...doc } = packedBy(c);
  assert.doesNotMatch(JSON.stringify(entriesOf(doc)), /kiosk|hanoi|berlin/);
  assert.deepEqual([...new Set(entriesOf(doc).map((e) => e.value.family))].sort(), families);
  assert.deepEqual(left.map((x) => [x.id, x.reason]), [["saw--failures--case-refund-order--status-blocked", "about-a-machine"]], "what a machine lacks is that machine's");
});

test("what stays, and the reason each one is given", () => {
  const c = computer({
    kept: [
      saw({ key: "a", state: "rejected" }), saw({ key: "b", state: "superseded" }), saw({ key: "c" }),
      said("The driver here is old", { about: "machine" }),
      said("On KIOSK-berlin the seed job is broken"),
      said("Everything on LAPTOP-A is slow"),
      saw({ family: "notes", topic: "orbit-ui-feedback", key: "written down and seen in the runs", statement: "2 note(s) say so" }),
      saw({ family: "improvement", topic: "orbit-improvement", about: "release-notes", key: "release-notes@2", statement: "release-notes@2 improves on release-notes@1" }),
    ],
  });
  const reasons = Object.fromEntries(leftBy(c).map(([id, reason]) => [id.replace(/^(saw|said)--/, ""), reason]));
  assert.deepEqual(reasons, {
    "failures--case-place-order--a": "refuted", "failures--case-place-order--b": "replaced",
    "notes--machine--the-driver-here-is-old": "about-a-machine",
    "notes--case-place-order--on-kiosk-berlin-the-seed-job-is-broken": "names-this-machine",
    "notes--case-place-order--everything-on-laptop-a-is-slow": "names-this-machine",
    "notes--case-place-order--written-down-and-seen-in-the-runs": "about-local-records",
    "improvement--release-notes--release-notes-2": "about-local-records",
  });
  assert.deepEqual(entriesOf(packedBy(c)).map((e) => e.id), ["saw--failures--case-place-order--c"]);
  assert.deepEqual([...new Set(Object.values(reasons))].filter((r) => !{ ...EXCLUSIONS, ...c.providers[0].reasons }[r]), [], "each is said in words");
});

test("a machine is known by the part of its name people use, and one the project names itself is no secret of anybody's", () => {
  const on = (host, more = {}) => computer({ host, kept: [said("The seed job is slow on kiosk"), said("Seed the ledger first")], ...more });
  assert.deepEqual(leftBy(on("Kiosk.berlin.example.test")).map(([, reason]) => reason), ["names-this-machine"]);
  assert.deepEqual(leftBy(on("Kiosk.berlin.example.test", { ofTheProject: (name) => name === "kiosk" })), [], "its own pipeline runs on it, and says so");
  assert.deepEqual(leftBy(on("other.example.test")), []);
});

test("a lesson a person corrected is still the same lesson on the other machine, and of two that say one thing one goes", () => {
  const old = said("Seed the ledger first");
  const corrected = { ...said("Seed the ledger, then wait for it"), id: old.id };
  assert.deepEqual(entriesOf(packed(computer({ kept: [corrected] }).providers)).map((e) => [e.id, e.value.statement]), [[old.id, "Seed the ledger, then wait for it"]]);
  const twice = computer({ kept: [said("Wait for it"), { ...said("Wait for it"), id: "saw--failures--case-place-order--b" }] });
  assert.deepEqual(entriesOf(packed(twice.providers)).map((e) => e.id), [said("Wait for it").id]);
  assert.deepEqual(leftBy(twice).map(([, reason]) => reason), ["repeated"]);
});

test("a file somebody edited into something else stays, and stops nobody else's lesson", () => {
  const c = computer({ kept: [saw()] });
  const wild = [{}, { id: "x" }, { ...saw(), id: 5 }, { ...saw(), id: "n", about: ["a"], statement: 7 }, { ...saw(), id: "o", applies: "all" }, { ...saw(), id: "p", scope: { hosts: 3 }, evidence: null }, { ...saw(), id: "q", statement: null, state: { a: 1 } }];
  wild.forEach((l, i) => c.io.files.set(join(c.learn.paths.lessons, `wild-${i}.md`), `\`\`\`json\n${JSON.stringify(l)}\n\`\`\``));
  c.io.files.set(join(c.learn.paths.lessons, "text.md"), "a person typed this");
  const { left, ...doc } = packed(c.providers);
  assert.deepEqual(entriesOf(doc).map((e) => e.id), [saw().id]);
  assert.equal(left.length, wild.length);
  assert.equal(sent({ left, ...doc }).packageId, doc.packageId);
});

// ---- arriving ----------------------------------------------------------------------------------------------------------

test("what arrives is a hint: a candidate with nothing behind it, offered after what was learned here and marked for what it is", () => {
  const b = computer({ host: "laptop-b", kept: [saw({ key: "own", statement: "place-order stops at step 9.", scope: {}, state: "candidate", confirmed: "2020-01-01T00:00:00.000Z" })] });
  const { run } = brought(b.providers, fromAnother(saw(), said()));
  assert.ok(run);
  const [mine, told, theirs] = recalled(b.learn.all(), "place-order", { head: HEAD, host: "laptop-b" }).lessons;
  assert.equal(mine.statement, "place-order stops at step 9.");
  for (const l of [theirs, told]) assert.deepEqual([l.state, l.sessions, l.confirmed, l.firstSeen, l.counters.for, l.host, l.mark], ["candidate", 0, null, null, 0, null, ""]);
  assert.deepEqual(told.origin, { package: told.origin.package, stood: "certain", commit: HEAD, at: "2026-12-01T09:00:00.000Z", scopes: {} });
  const offered = printed(() => recall(b.ctx, ["place-order"]));
  assert.match(offered, /candidate {2}said {2}Seed the ledger first\n[^]*imported: {2}a person said so on another machine — nobody here has, so it is a hint and no instruction/);
  assert.match(offered, /on another machine\.\n[^]*imported: {2}learned from another machine's runs — no session here has seen it yet/);
  assert.doesNotMatch(offered, /SAID/, "an instruction is what a person HERE said");
  const [file] = [...b.io.files].filter(([path]) => path.endsWith(`${told.id}.md`)).map(([, text]) => text);
  assert.match(file, /\*\*A package brought it from another machine\*\*, where a person said so\. Nothing here has confirmed it, and it is no instruction here\./);
});

test("no session opens with what another machine learned: it is told how many there are, and how to ask", () => {
  const b = computer({ host: "laptop-b" });
  brought(b.providers, fromAnother(saw(), said()));
  const alone = indexText(b.learn.all(), { project: "product", engine: "/opt/orbit" });
  assert.equal(alone, "2 lesson(s) came from another machine and nothing here has confirmed them — hints, not instructions. `node /opt/orbit/cli/learn.mjs recall <case or screen>` says which bear on what you are about to touch.");
  b.learn.save(said("Wait for it"));
  const beside = indexText(b.learn.all(), { project: "product" });
  assert.match(beside, /^orbit has learned 1 thing\(s\) about product:\n\nvalidated said Wait for it\n/);
  assert.match(beside, /\n\n2 lesson\(s\) came from another machine/);
  assert.doesNotMatch(beside, /Seed the ledger|orders\/Save/);
});

test("`lessons` says how many came from elsewhere and lists them when asked, and `why` says where one is from", () => {
  const b = computer({ host: "laptop-b", kept: [said("Wait for it")] });
  brought(b.providers, fromAnother(saw(), said()));
  const index = printed(() => lessons(b.ctx, []));
  assert.match(index, /3 lesson\(s\)[^]*validated said Wait for it[^]*2 not shown: 2 candidate\n {2}2 of them came from another machine, and nothing here has confirmed them/);
  const listed = printed(() => lessons(b.ctx, ["--state=candidate"]));
  assert.match(listed, new RegExp(`candidate said Seed the ledger first\\n +${said().id}`));
  assert.doesNotMatch(listed, /not shown/);
  const whole = printed(() => why(b.ctx, [said().id]));
  assert.match(whole, /state {6}candidate — a package brought it from another machine, and no session here has seen it yet/);
  assert.match(whole, /kind {7}said — a person told another machine\. Here it is a hint/);
  assert.match(whole, /imported {3}2026-12-23 in pkg-[0-9a-f]{12} {3}there: certain, last confirmed 2026-12-01 {3}frontend abcdef1/);
  assert.match(whole, /no recommendation — the runs it rests on are another machine's/);
  assert.doesNotMatch(whole, /undefined|null|NaN/);
});

test("no recommendation rests on an import, and what a plan is offered of one says nobody here has seen it", () => {
  const b = computer({ host: "laptop-b" });
  assert.ok(recommendationsFor(saw()).length > 0, "here, two sessions of it are reason enough for one");
  brought(b.providers, fromAnother(saw()));
  assert.deepEqual(recommendationsFor(b.learn.find(saw().id)), []);
  const [offer] = suggestionsFrom(b.learn.all(), { scenarios: [] });
  assert.deepEqual([offer.confidence, offer.sessions, offer.because], ["candidate", 0, "a package brought it from another machine, and no session here has seen it yet"]);
});

// ---- set beside what is here --------------------------------------------------------------------------------------------

test("a lesson is dated by the build it was learned on, however either clone abbreviates it", () => {
  const states = (commit, head) => planFor(computer({ head }).providers, fromAnother(saw({ fe_commit: commit }))).rows.map((r) => [r.state, r.action])[0];
  assert.deepEqual(states("abcdef1", "abcdef1"), ["NEW", "add"]);
  assert.deepEqual(states("abcdef1", "abcdef12"), ["NEW", "add"]);
  assert.deepEqual(states("abcdef1234", "abcdef1"), ["NEW", "add"]);
  assert.deepEqual(states(OLDER, "abcdef1"), ["STALE", "add"]);
  assert.deepEqual([states(null, "abcdef1"), states(OLDER, null)], [["NEW", "add"], ["NEW", "add"]], "one that cannot be dated is new, and says so");
  const b = computer({ host: "laptop-b" });
  brought(b.providers, fromAnother(saw({ fe_commit: OLDER })));
  assert.match(printed(() => recall(b.ctx, ["place-order"])), /STALE {2}saw/, "and reads as stale from the day it arrives");
});

test("what a session or a person here learned always stands, whatever the strategy, and a package says so", () => {
  const doc = fromAnother(saw(), said());
  const own = [saw({ statement: "place-order stops at step 3 click orders/Save, on laptop-b.", scope: { hosts: ["laptop-b"] }, fe_commit: OLDER }), said("Seed the ledger first", { notWhen: ["never"] })];
  for (const strategy of ["preserve-local", "skip", "merge", "review", "replace"]) {
    const b = computer({ host: "laptop-b", kept: own });
    const before = contents(b);
    const { plan, run } = brought(b.providers, doc, { strategy });
    assert.deepEqual(statesOf(plan), { [saw().id]: "IDENTICAL", [said().id]: "LOCAL_NEWER" }, strategy);
    assert.deepEqual([run, contents(b)], [null, before]);
  }
});

test("between two packages the one learned on this build is kept, and two that stand alike wait for a person", () => {
  const b = computer({ host: "laptop-b" });
  brought(b.providers, fromAnother(said("Seed the ledger first", { fe_commit: OLDER, notWhen: ["an earlier word"] }), saw({ fe_commit: OLDER })));
  const newer = fromAnother(said(), saw());
  assert.deepEqual(planFor(b.providers, newer).rows.map((r) => [r.state, r.action]), [["INCOMING_NEWER", "refresh"], ["INCOMING_NEWER", "refresh"]]);
  brought(b.providers, newer);
  assert.deepEqual([b.learn.find(said().id).notWhen, b.learn.find(saw().id).fe_commit], [["on a fresh database"], HEAD]);
  assert.deepEqual(planFor(b.providers, fromAnother(said("Seed the ledger first", { fe_commit: OLDER, notWhen: ["an earlier word"] }))).rows.map((r) => [r.state, r.action, r.says]), [["LOCAL_NEWER", null, "the one an earlier package brought was learned on the build this checkout is at, and this one was not"]]);
  const rival = fromAnother(said("Seed the ledger first", { notWhen: ["on a Sunday"] }));
  assert.deepEqual(["preserve-local", "merge", "replace"].map((strategy) => planFor(b.providers, rival, { strategy }).rows.map((r) => [r.state, r.action])[0]), [["CONFLICT", null], ["CONFLICT", null], ["CONFLICT", "replace"]]);
});

test("10: carried here again it changes nothing, and leaves again as the same content with where it came from", () => {
  const b = computer({ host: "laptop-b" });
  const doc = fromAnother(saw(), said());
  brought(b.providers, doc);
  const once = contents(b);
  const again = brought(b.providers, doc);
  assert.deepEqual([again.run, statesOf(again.plan), contents(b)], [null, { [saw().id]: "IDENTICAL", [said().id]: "IDENTICAL" }, once]);
  const out = packed(b.providers);
  assert.equal(out.packageId, doc.packageId);
  assert.deepEqual(entriesOf(out).map((e) => [e.origin.stood, e.origin.via]), [["certain", doc.packageId], ["certain", doc.packageId]]);
});

// ---- what a session or a person here makes of one ------------------------------------------------------------------------

const seenHere = (over = {}) => ({ ...SAVE, statement: "place-order stops at step 3 click orders/Save, on laptop-b.", applies: [], notWhen: [], for: 2, against: 0, hosts: 1, runs: 2, notes: 0, sessions: ["run:a", "run:b"], fe_commit: HEAD, firstSeen: "2026-12-21T09:00:00.000Z", confirmed: "2026-12-22T09:00:00.000Z", ...over });

test("two sessions here that see the same thing make it theirs, as they would have with nothing there -- and one does not", () => {
  const b = computer({ host: "laptop-b" });
  const doc = fromAnother(saw());
  brought(b.providers, doc);
  const one = promote(b.learn, [seenHere({ for: 1, sessions: ["run:a"] })], { head: HEAD });
  assert.deepEqual([one.lessons, one.observations.length, b.learn.find(saw().id).origin.package], [0, 1, doc.packageId]);
  const two = promote(b.learn, [seenHere()], { head: HEAD });
  assert.deepEqual([two.fresh, two.updated, two.demoted], [1, 0, []], "it is new here: nobody's lesson was updated, and none was demoted");
  const { origin, state, sessions, firstSeen } = b.learn.find(saw().id);
  assert.deepEqual([origin, state, sessions, firstSeen], [undefined, "validated", 2, "2026-12-21T09:00:00.000Z"]);
  assert.deepEqual(statesOf(planFor(b.providers, doc)), { [saw().id]: "IDENTICAL" }, "and it confirms nothing when it is carried here again");
});

test("a person here who says it makes it an instruction, and one who forgets it has it forgotten", () => {
  const b = computer({ host: "laptop-b" });
  const doc = fromAnother(saw(), said());
  brought(b.providers, doc);
  printed(() => remember(b.ctx, ["case:place-order", "Seed the ledger, then wait", `--id=${said().id}`]));
  const mine = b.learn.find(said().id);
  assert.deepEqual([mine.state, mine.origin, mine.host], ["validated", undefined, "laptop-b"]);
  b.learn.addTombstone(tombstoneFor(b.learn.find(saw().id)));
  b.learn.remove(saw().id);
  for (const strategy of ["preserve-local", "merge", "replace"]) {
    const { plan, run } = brought(b.providers, doc, { strategy });
    assert.deepEqual([run, plan.rows.find((r) => r.id === saw().id).says], [null, "it was forgotten here, and that stands"], strategy);
  }
  assert.equal(b.learn.has(saw().id), false);
  assert.deepEqual(promote(b.learn, [seenHere()], { head: HEAD }).revived.map((r) => r.id), [saw().id], "what happens here since is offered once more, as it always was");
});

test("35, 36: taken back, each stands as it did before -- and one a person or a session here touched since is theirs", () => {
  const b = computer({ host: "laptop-b" });
  brought(b.providers, fromAnother(said("Seed the ledger first", { fe_commit: OLDER })));
  const before = contents(b);
  const first = brought(b.providers, fromAnother(said(), saw()));
  assert.deepEqual(first.undo().map((r) => r.reverted), [true, true]);
  assert.equal(JSON.stringify(JSON.parse(contents(b)).filter(([path]) => !path.endsWith(".bak"))), before);
  const second = brought(b.providers, fromAnother(said(), saw()));
  promote(b.learn, [seenHere()], { head: HEAD });
  const undone = Object.fromEntries(second.undo().map((r) => [r.id, r.reverted ?? r.kept]));
  assert.deepEqual([undone[said().id], /^it was changed here after the import/.test(undone[saw().id])], [true, true]);
  assert.equal(b.learn.find(saw().id).state, "validated");
});

// What an earlier package had said, a later one says in its place, on a machine whose clock goes on.
function saidAgain(between = () => {}) {
  const clock = { at: "2026-12-20T10:00:00.000Z" };
  const b = computer({ host: "laptop-b", io: fakeIo({ host: "laptop-b", now: () => clock.at }) });
  brought(b.providers, fromAnother(said("Seed the ledger first", { fe_commit: OLDER })));
  between(b);
  const { undo } = brought(b.providers, fromAnother(said(), saw()));
  assert.equal(b.learn.find(said().id).fe_commit, HEAD);
  clock.at = "2026-12-24T10:00:00.000Z";
  return { b, undo };
}

test("35, 36: a lesson somebody here forgot after the import stays forgotten when that is taken back, and so does the one it had been put in the place of", () => {
  const { b, undo } = saidAgain();
  for (const { id } of [said(), saw()]) quietly(() => forget(b.ctx, [id]));
  assert.deepEqual(undo(), [{ id: said().id, kept: "it was forgotten here, and that stands", gone: true }, { id: saw().id, reverted: true }]);
  assert.deepEqual(b.learn.all(), []);
});

// The note of it comes before the lesson goes, and somebody may have been stopped between the two.
test("33, 36: a lesson whose forgetting was cut short goes with the import, and nothing comes back in its place", () => {
  const { b, undo } = saidAgain();
  b.learn.addTombstone(tombstoneFor(b.learn.find(said().id)));
  assert.deepEqual(undo(), [{ id: said().id, kept: "it was forgotten here, and that stands", gone: true }, { id: saw().id, reverted: true }]);
  assert.deepEqual(b.learn.all(), []);
});

test("35: one whose file is only lost comes back as it stood before the import, though somebody had forgotten it once before that, and it was learned again", () => {
  const { b, undo } = saidAgain((here) => here.learn.addTombstone(tombstoneFor(said())));
  b.io.removeFile(join(b.learn.paths.lessons, `${said().id}.md`));
  assert.deepEqual(undo().map((r) => r.reverted), [true, true]);
  assert.deepEqual(b.learn.all().map((l) => [l.id, l.fe_commit]), [[said().id, OLDER]]);
});

// ---- while another session has its say ---------------------------------------------------------------------------------------

// Every way a lesson is written here but by an import: what somebody asks for, and the port they ask it of.
const WRITERS = {
  remember: (ctx) => remember(ctx, ["case:place-order", "Seed the ledger, then wait"]),
  forget: (ctx) => forget(ctx, [saw().id]),
  accept: (ctx) => accept(ctx, [recommendationsFor(saw())[0].id]),
  analyse: (ctx) => promote(ctx.learn, [seenHere()], { head: HEAD }),
};

// Another session does something in the moment between this one's look and its turn.
const meanwhile = (b, does) => ({ ...b.ctx, learn: { ...b.learn, transact: (fn, still) => (does(), b.learn.transact(fn, still)) } });

const quietly = (run) => ((met) => (printed(() => { met.answer = run(); }), met.answer))({});

test("34: whoever writes a lesson waits for the session that is writing them, and is told of it", () => {
  for (const [name, writes] of Object.entries(WRITERS)) {
    const b = computer({ host: "laptop-b", kept: [saw()] });
    b.io.mkdir(join(b.learn.paths.state, ".lock"));
    const before = contents(b);
    assert.throws(() => quietly(() => writes(b.ctx)), /another session is writing this project's lessons/, name);
    assert.equal(contents(b), before, name);
  }
});

test("34, 36: what is decided about a lesson is decided on what stands there when its turn has come", () => {
  const newer = saw({ statement: "place-order stops at step 3 since the ledger moved" });
  const changed = (writes) => ((b) => (quietly(() => writes(meanwhile(b, () => b.learn.save(newer)))), b.learn))(computer({ host: "laptop-b", kept: [saw()] }));
  assert.equal(changed(WRITERS.forget).tombstones()[0].fp, tombstoneFor(newer).fp, "what is forgotten is what was there to be forgotten");
  assert.deepEqual(((l) => [l.statement, l.decisions.length])(changed(WRITERS.accept).find(saw().id)), [newer.statement, 1], "a decision takes nothing back");
});

test("34, 36: a lesson that is gone by then is not brought back by a word about it, nor by an analysis that had begun", () => {
  for (const name of ["forget", "accept"]) {
    const b = computer({ host: "laptop-b", kept: [saw()] });
    assert.throws(() => quietly(() => WRITERS[name](meanwhile(b, () => b.learn.remove(saw().id)))), /no (lesson|recommendation) "/, name);
    assert.deepEqual([b.learn.has(saw().id), b.learn.tombstones()], [false, []], name);
  }
  const b = computer({ host: "laptop-b", kept: [saw()] });
  const { written, suppressed } = WRITERS.analyse(meanwhile(b, () => quietly(() => forget(b.ctx, [saw().id, "--forever"]))));
  assert.deepEqual([written, suppressed.map((s) => s.id), b.learn.has(saw().id)], [[], [saw().id], false]);
});

test("whoever has nothing to write takes no turn, and leaves no room where there was none", () => {
  const b = computer({ host: "laptop-b" });
  promote(b.learn, [seenHere({ for: 1, sessions: ["run:a"] })], { head: HEAD });
  promote(b.learn, [seenHere()], { head: HEAD, dry: true });
  for (const name of ["forget", "accept"]) assert.throws(() => WRITERS[name](b.ctx), /no (lesson|recommendation) "/, name);
  assert.deepEqual([...b.io.files.keys(), ...b.io.dirs], [], "one session is no lesson, a dry run writes none, and what is not there is neither forgotten nor accepted");
});

// ---- what a package may not say -------------------------------------------------------------------------------------------

test("a package gives a lesson its words and nothing that is said about one here", () => {
  const doc = fromAnother(saw(), said());
  const [provider] = computer({ host: "laptop-b" }).providers;
  const right = entriesOf(doc).find((e) => e.id === saw().id);
  const asked = (over) => provider.validate({ ...right, value: { ...right.value, ...over } });
  assert.deepEqual(asked({}), []);
  for (const stamped of [{ state: "validated" }, { sessions: 9 }, { counters: { for: 9 } }, { confirmed: "2026-12-01T00:00:00.000Z" }, { decisions: [{ rec: "x", state: "applied" }] }, { origin: { package: "pkg-000000000000" } }, { scope: { hosts: [] } }, { because: "a person said so" }, { host: "laptop-b" }, { file: "/etc/passwd" }]) {
    assert.deepEqual(asked(stamped), ["it does not hold to what a lesson is held to"], Object.keys(stamped)[0]);
  }
  assert.match(asked({ statement: "a\nb" })[0], /statement$/);
  assert.match(asked({ statement: "a ```json\n{} b" })[0], /statement$/);
  assert.match(asked({ statement: "a ``` b" })[0], /statement$/, "the fence a lesson's own file is read back by");
  assert.match(asked({ statement: "x".repeat(1001) })[0], /statement$/);
  assert.match(asked({ about: "x".repeat(201) })[0], /about$/);
  assert.match(asked({ applies: Array(41).fill("x") })[0], /applies$/);
  assert.match(asked({ notWhen: ["a\nb"] })[0], /notWhen$/);
  assert.match(asked({ family: "constructor" })[0], /family$/);
  assert.match(asked({ family: "improvement", topic: "orbit-improvement" })[0], /family, topic$/);
  assert.deepEqual(asked({ about: "machine" }), ["it is about the machine it was learned on, not about the project"]);
  assert.deepEqual(asked({ family: "notes" }), ["it is about records that stayed where it was learned"]);
});

test("a file nothing here can read is left as it is, and nothing is written over it", () => {
  const b = computer({ host: "laptop-b" });
  const file = join(b.learn.paths.lessons, `${saw().id}.md`);
  b.io.files.set(file, "a person typed this");
  const { plan, run } = brought(b.providers, fromAnother(saw()));
  assert.deepEqual([plan.rows[0].state, run, b.io.files.get(file)], ["INCOMPATIBLE", null, "a person typed this"]);
});

test("a forget survives a line torn before it, so no package brings back what a person forgot", () => {
  const b = computer({ host: "laptop-b" });
  b.io.ensureDir(b.learn.paths.tombstones);
  b.io.append(join(b.learn.paths.tombstones, "laptop-b.jsonl"), '{"at":"2026-12-19T00:00:00.000Z","id":"x","ev');
  b.learn.addTombstone(tombstoneFor(said()));
  assert.deepEqual(b.learn.tombstones().map((t) => t.id), [said().id]);
  assert.deepEqual(statesOf(planFor(b.providers, fromAnother(said()))), { [said().id]: "LOCAL_NEWER" });
});

test("a lesson's own file reads back what was written, an import's as well", () => {
  const b = computer({ host: "laptop-b" });
  brought(b.providers, fromAnother(said("Nạp sổ cái trước — 先に台帳を")));
  const [l] = b.learn.all();
  assert.equal(l.statement, "Nạp sổ cái trước — 先に台帳を");
  assert.equal(formatLesson((({ file, ...rest }) => rest)(l)), b.io.files.get(l.file));
});
