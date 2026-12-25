// What a record keeps when it came from another machine (src/portable.mjs), how its freshness is asked
// (src/freshness.mjs), and the io a preview reads through (src/store/guard.mjs).
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Refused } from "../src/errors.mjs";
import { factState, measure, scopeState } from "../src/freshness.mjs";
import { STATES, breaks, byId, carriedOf, hostNames, isImported, leftAlone, listed, namesOneOf, originOf, revisionOf, rivalOf, stateRow, weighed } from "../src/portable.mjs";
import { damageHeard, readOnlyIo } from "../src/store/guard.mjs";
import { realIo } from "../src/store/io.mjs";
import { memorySource } from "./fakes/source.mjs";

const temp = mkdtempSync(join(tmpdir(), "orbit-portable-"));
after(() => rmSync(temp, { recursive: true, force: true }));

// ---- freshness of an imported record ---------------------------------------------------------------------------------

const source = () => memorySource({ "src/a.mjs": "one\n", "src/b.mjs": "two\n" }, { commit: "c1" });
const hashNow = (s, scope) => s.fingerprints([scope])[scope].hash;

test("an imported record is held to what IT was read from: a neighbour's rescan never makes it fresh", () => {
  const tree = source();
  const there = hashNow(tree, "src/a.mjs");
  const imported = { scope: ["src/a.mjs"], origin: { package: "pkg-0123456789ab", scopes: { "src/a.mjs": there } } };
  const own = { scope: ["src/a.mjs"] };
  const model = { scopes: { "src/a.mjs": { hash: there } } };
  assert.equal(factState(imported, measure([imported], model, tree)), "fresh", "the files are the ones it was read from");
  tree.write("src/a.mjs", "one, changed\n");
  assert.equal(factState(imported, measure([imported], model, tree)), "stale");
  const rescanned = { scopes: { "src/a.mjs": { hash: hashNow(tree, "src/a.mjs") } } };
  assert.equal(factState(own, measure([own], rescanned, tree)), "fresh", "what this machine read again is current");
  assert.equal(factState(imported, measure([imported], rescanned, tree)), "stale", "and what nobody here read again is not");
});

test("an imported record whose scope is dirty, gone or was never measured there is unknown, never false", () => {
  const was = "a".repeat(64);
  const fact = { scope: ["src/a.mjs"], origin: { package: "pkg-0123456789ab", scopes: { "src/a.mjs": was } } };
  const say = (now) => factState(fact, { "src/a.mjs": scopeState(now, was) });
  assert.equal(say({ hash: was, dirty: 0 }), "fresh");
  assert.equal(say({ hash: was, dirty: 2 }), "unknown");
  assert.equal(say(null), "unknown");
  assert.equal(factState({ ...fact, origin: { package: "pkg-0123456789ab", scopes: {} } }, { "src/a.mjs": scopeState({ hash: was, dirty: 0 }, was) }), "unknown");
});

test("a record this machine made is measured exactly as it always was", () => {
  assert.equal(factState({ scope: ["a"] }, { a: { state: "fresh" } }), "fresh");
  assert.equal(factState({ scope: ["a", "b"] }, { a: { state: "fresh" }, b: { state: "stale" } }), "stale");
  assert.equal(factState({ scope: ["a"] }, {}), "unknown");
});

// ---- where a record came from -----------------------------------------------------------------------------------------

test("a second hop says both packages, and still tells the reading it was first made from", () => {
  const read = { commit: "c1", at: "2026-01-01T00:00:00Z", scopes: { "src/a.mjs": "h1" } };
  const first = { id: "x", origin: originOf(read, "pkg-aaaaaaaaaaaa", { source: "repository", confidence: "certain" }) };
  assert.equal(isImported(first), true);
  assert.deepEqual(carriedOf(first, { commit: "c9", at: "2026-09-09T00:00:00Z" }), { ...read, via: "pkg-aaaaaaaaaaaa" }, "not this machine's own commit: nobody here read it again");
  const second = originOf(carriedOf(first), "pkg-bbbbbbbbbbbb", { source: "repository" });
  assert.equal(second.package, "pkg-bbbbbbbbbbbb");
  assert.equal(second.via, "pkg-aaaaaaaaaaaa");
  assert.equal(second.commit, "c1");
  assert.equal(isImported({ id: "x" }), false);
  assert.deepEqual(carriedOf({ id: "x" }, { commit: "c9", at: undefined }), { commit: "c9" }, "and an absent field is dropped, never null");
});

test("a revision ignores what an owner re-stamps, and nothing else", () => {
  const record = { id: "x", statement: "says", status: "fresh", at: "1" };
  assert.equal(revisionOf(record, ["status", "at"]), revisionOf({ ...record, status: "stale", at: "2" }, ["status", "at"]));
  assert.notEqual(revisionOf(record, ["status", "at"]), revisionOf({ ...record, statement: "says otherwise" }, ["status", "at"]));
  assert.equal(revisionOf(null), null);
});

test("two records that disagree are settled by which was read from the tree as it is now, and otherwise not at all", () => {
  const state = (here, there) => rivalOf(here, there).state;
  assert.equal(state("fresh", "stale"), "LOCAL_NEWER");
  assert.equal(state("fresh", "unknown"), "LOCAL_NEWER");
  assert.equal(state("stale", "fresh"), "INCOMING_NEWER");
  for (const same of ["fresh", "stale", "unknown"]) assert.equal(state(same, same), "CONFLICT", same);
  assert.equal(state("unknown", "stale"), "CONFLICT");
});

test("the states a transfer may say are the eleven, once each, and every one explains itself", () => {
  assert.deepEqual(STATES.map((s) => s.name), ["NEW", "IDENTICAL", "LOCAL_NEWER", "INCOMING_NEWER", "CONFLICT", "STALE", "MISSING_EVIDENCE", "MISSING_DEPENDENCY", "INCOMPATIBLE", "POLICY_BLOCKED", "INVALID"]);
  assert.ok(STATES.every((s) => s.doc && !(s.settled && s.writes)));
  assert.deepEqual(STATES.filter((s) => !s.differs).map((s) => s.name), ["IDENTICAL"], "of every other a reader is told, whatever is done about it");
  assert.equal(stateRow("APPROVED"), null);
});

const weigh = (over = {}) => weighed({ missing: [], held: true, same: false, imported: false, decided: false, here: "stale", there: "fresh", ...over }).state;

test("a person's decision stands before freshness is even asked, and missing evidence comes before everything", () => {
  assert.equal(weigh(), "INCOMING_NEWER");
  assert.equal(weigh({ decided: true }), "LOCAL_NEWER");
  assert.equal(weigh({ decided: true, same: true }), "IDENTICAL", "and one that says the same decides nothing");
  assert.equal(weigh({ decided: true, missing: ["src/a.mjs"] }), "MISSING_EVIDENCE");
  assert.equal(weigh({ same: true, imported: true }), "INCOMING_NEWER", "a newer reading of the same import is worth having");
  assert.equal(weigh({ same: true }), "IDENTICAL", "of what a session here saw, it is not");
});

test("what a record breaks is said by the names of its fields, and never by what was in them", () => {
  const [says] = breaks("a fact", ['it: scope "../../etc/passwd" must be a repo-relative path', "it: statement is required"], { scope: {}, statement: {}, evidence: {} });
  assert.match(says, /— scope, statement$/);
  assert.doesNotMatch(says, /passwd/);
  assert.deepEqual(breaks("a fact", [], {}), []);
  assert.equal(listed(["a", "b", "c", "d", "e"]), "a, b, c and 2 more");
});

test("records are listed by code unit, so two machines in two locales list them alike", () => {
  assert.deepEqual([{ id: "é" }, { id: "Z" }, { id: "a" }, { id: "đ" }, { id: "Z" }].sort(byId).map((x) => x.id), ["Z", "Z", "a", "é", "đ"]);
});

// ---- taking one back ---------------------------------------------------------------------------------------------------

test("36: a record is taken back only while it is what the import left, and one already back is not taken back twice", () => {
  const [left, before, touched] = [{ id: "x", says: "theirs" }, { id: "x", says: "ours" }, { id: "x", says: "theirs, and read again" }];
  const step = { id: "x", after: revisionOf(left), image: before };
  assert.equal(leftAlone(left, step), null, "the owner is to put the image back");
  assert.equal(leftAlone(touched, { ...step, remains: [revisionOf(touched)] }), null, "and what another import that is gone had left beneath it is no more anybody's");
  assert.deepEqual(leftAlone(before, step), { id: "x", reverted: true }, "a rollback cut short had reached it");
  assert.match(leftAlone(touched, step).kept, /changed here after the import/);
  assert.equal(leftAlone(null, step), null, "where nothing stands nothing is written over, and what stood there before is nowhere but in the step");
  assert.deepEqual(leftAlone(null, { ...step, image: null }), { id: "x", reverted: true }, "one that was not here before is not removed twice");
  for (const image of [before, null]) assert.match(leftAlone(null, { ...step, image }, [], () => true).kept, /could not be read, so it was left exactly as it was/, "what nobody can read is not nothing");
  assert.equal(leftAlone(left, step, [], () => assert.fail("it was read")), null, "and is asked about only where nothing was read");
  assert.equal(leftAlone({ ...left, status: "stale" }, step, ["status"]), null, "what its owner re-stamps is not a change");
});

// ---- the io of a preview -----------------------------------------------------------------------------------------------

test("37: a preview's io reads, and refuses every other thing the real one can do — whatever is added to it later", () => {
  const file = join(temp, "kept.txt");
  writeFileSync(file, "as it was");
  const noted = [];
  const io = readOnlyIo(realIo(), (f) => noted.push(f));
  assert.equal(io.read(file), "as it was");
  assert.equal(io.kind(file), "file");
  const reads = new Set(["exists", "read", "mtime", "size", "list", "bytes", "kind", "readFrom", "now", "nowMs", "sleep", "note"]);
  const others = Object.entries(realIo()).filter(([name, does]) => typeof does === "function" && !reads.has(name)).map(([name]) => name);
  assert.ok(others.length >= 10, "and the port does have writers");
  for (const name of others) assert.throws(() => io[name](join(temp, "new"), "x"), Refused, name);
  io.note({ kind: "seen" });
  assert.deepEqual(noted, [{ kind: "seen" }]);
  assert.deepEqual(readdirSync(temp), ["kept.txt"]);
  assert.equal(io.read(file), "as it was");
});

test("what nobody can read is heard once, however often somebody came by it, and said while it stands so; a lock's own news is none of it", () => {
  const [{ says, note }, torn] = [damageHeard(), new Set(["unreadable-gap", "unreadable-fact", "unreadable-claim"])];
  for (const kind of ["unreadable-gap", "lock-broken", "unreadable-gap", "unreadable-fact", "unreadable-claim", "lock-stuck"]) note({ kind, say: `of ${kind}`, stands: () => torn.has(kind) });
  assert.deepEqual(says(), ["of unreadable-gap", "of unreadable-fact", "of unreadable-claim"]);
  torn.delete("unreadable-fact");
  note({ kind: "unreadable-draft", say: "of one nobody says how to ask about again" });
  assert.deepEqual(says(), ["of unreadable-gap", "of unreadable-claim", "of one nobody says how to ask about again"], "one that was put right since, or is gone, is none any more");
});

// ---- the names of a machine and of whoever uses it -------------------------------------------------------------------

test("a name is found as a word of its own, in any case, and never one every machine has or one of two letters", () => {
  const says = namesOneOf(["cuong.ngo", "Nguyễn", "kiosk-7", "root", "localhost", "localhost.localdomain", "vm", "10.0.0.1", "", null, undefined]);
  for (const text of ["ask cuong.ngo", "CORP\\CUONG.NGO", "nguyễn/refund", "kiosk-7's disk", "kiosk-7-old"]) assert.equal(says(text), true, text);
  for (const text of ["cuong ngo", "Nguyễna", "kiosk-77", "the root module on localhost", "a vm", "at 10.0.0.1", "localhost.localdomain", ""]) assert.equal(says(text), false, text);
  assert.equal(namesOneOf([])("anything"), false);
  assert.deepEqual([hostNames("kiosk.local"), hostNames("kiosk"), hostNames(null)], [["kiosk.local", "kiosk"], ["kiosk", "kiosk"], [null, ""]]);
});
