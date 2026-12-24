// What the two memories that reconcile by session owe a record another machine made (src/memory/carried.mjs, 0.7.0), and
// the journal both keep: said once, so it is held once. The memories' own suites ask the same of real rooms
// (test/transfer-knowledge.test.mjs, test/transfer-engineering.test.mjs, test/transfer-transaction.test.mjs).
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ingest as practised } from "../src/engineering/ingest.mjs";
import { createEngineering } from "../src/engineering/store.mjs";
import { sha } from "../src/hash.mjs";
import { ingest } from "../src/knowledge/ingest.mjs";
import { accounted, cameFrom, carriedIn, disputed, established, isObservation, movedFrom, readingOf, standing, takenBack, WITHDRAWN, withdrawal } from "../src/memory/carried.mjs";
import { pendingResult } from "../src/memory/journal.mjs";
import { NO_SUPPORT } from "../src/memory/support.mjs";
import { MOVED, revisionOf } from "../src/portable.mjs";
import { realIo } from "../src/store/io.mjs";
import { appendLine } from "../src/store/lines.mjs";
import { fakeIo } from "./fakes/io.mjs";
import { knowledgeWorld } from "./fakes/knowledge.mjs";
import { memorySource } from "./fakes/source.mjs";

const PACKAGE = "pkg-0123456789ab";

const SEEN = { examples: 1, sessions: 2, against: 1, seen: ["laptop|2026-12-20", "laptop|2026-12-21"], contested: ["other|2026-12-20"] };

const local = (over = {}) => ({ id: "r1", statement: "said here", source: "repository", strength: "observed", support: SEEN, status: "fresh", at: "2026-12-20T00:00:00.000Z", ...over });

const imported = (over = {}) => ({ ...local(), source: "imported", support: NO_SUPPORT, origin: { package: PACKAGE, source: "repository", strength: "adopted", stood: "certain", commit: "abc1234", at: "2026-11-02T00:00:00.000Z", scopes: {} }, ...over });

// ---- here --------------------------------------------------------------------------------------------------------------

test("only what sessions here built up is established: nothing is, for a record that is still a package's", () => {
  assert.deepEqual([established(null), established(undefined), established(imported())], [null, null, null]);
  assert.equal(established(local()).statement, "said here");
});

test("what sessions here said against a record outlives where it came from, and nothing else of them does", () => {
  assert.deepEqual(disputed(null), NO_SUPPORT);
  assert.deepEqual(disputed(local()), { ...NO_SUPPORT, against: 1, contested: ["other|2026-12-20"] });
});

test("a package's record is kept with no session behind it, however often it is carried here, and with none of a session's words", () => {
  const once = carriedIn({ ...imported(), evidence: ["a", "b"], seenBy: { host: "laptop" }, contradicts: "r2" }, null);
  assert.deepEqual([once.support, once.confidence, once.seenBy, once.contradicts], [{ ...NO_SUPPORT, examples: 2 }, "possible", undefined, undefined]);
  assert.deepEqual(carriedIn({ ...imported(), evidence: ["a", "b"] }, once).support, once.support);
  assert.equal(carriedIn(imported(), local()).support.against, 1, "a session here that disagreed is not answered by it");
});

// ---- there -------------------------------------------------------------------------------------------------------------

test("a record leaves dated by what IT was read against, and by nothing where nobody can tell what that was", () => {
  const kept = { "src/a": { hash: "h1" }, "src/b": { hash: "h2" } };
  const read = (over) => readingOf(local(over), ["src/a", "src/b"], kept).scopes;
  const mine = sha("h1\nh2");
  assert.deepEqual(read({ fingerprint: mine }), { "src/a": "h1", "src/b": "h2" }, "read clean, and the room still holds what it was read against");
  assert.deepEqual(read({ fingerprint: mine, status: "unknown" }), {}, "read over edits no commit holds");
  assert.deepEqual(read({ fingerprint: sha("other") }), {}, "a neighbour's reading has moved the room's baseline since");
  assert.deepEqual(read({ fingerprint: undefined, status: "stale" }), { "src/a": "h1", "src/b": "h2" }, "confirmed file by file, it is held to what the room holds it to");
  assert.deepEqual(readingOf(local({ fingerprint: undefined, status: "stale" }), ["src/a", "src/c"], kept).scopes, { "src/a": "h1" }, "a scope the room never read is said by leaving it out");
  assert.deepEqual(readingOf(local(), [], {}).stood, "contested", "one word for how it stood there");
});

test("a reader is told where an imported record came from, and of a local one nothing", () => {
  assert.deepEqual(cameFrom(local()), []);
  const [here, there] = cameFrom(imported());
  assert.match(here, /^IMPORTED +2026-12-20 in pkg-0123456789ab$/);
  assert.match(there, /^ORIGIN +repository · adopted · certain there — recorded at abc1234 on 2026-11-02$/);
  assert.match(cameFrom(imported({ origin: { package: PACKAGE, via: "pkg-ba9876543210", source: "repository", strength: "observed" } })).join("\n"), /, which had it from pkg-ba9876543210\n.*observed there — recorded at no commit recorded on an unknown date/);
});

// ---- written, and back ---------------------------------------------------------------------------------------------------

function memoryWith(records, lines = [], damaged = []) {
  const byId = new Map(records.map((r) => [r.id, r]));
  return { reading: () => ({ latest: (id) => lines.findLast((l) => l.factId === id) }), find: (id) => byId.get(id) ?? null, has: (id) => byId.has(id) || damaged.includes(id), revision: revisionOf };
}

const asked = (memory, id, expected) => movedFrom(memory, id, memory.find(id), new Map([[id, expected]]));

test("a record is still what a plan saw, or it is somebody's: and a file nothing here can read is nobody's to write over", () => {
  const memory = memoryWith([local()], [], ["torn"]);
  assert.deepEqual([asked(memory, "r1", revisionOf(local())), asked(memory, "r1", "another"), asked(memory, "r1", null)], [false, true, true]);
  assert.deepEqual([asked(memory, "none", null), asked(memory, "none", "one"), asked(memory, "torn", null)], [false, true, true]);
});

test("an import knows its own records by the lines it left, and one a session has touched since is not its own", () => {
  const lines = [{ operation: "trf-1", factId: "r1", result: imported() }, { operation: "trf-1", factId: "r2", result: imported({ id: "r2" }) }, { operation: "other", factId: "r3", result: local({ id: "r3" }) }];
  const memory = memoryWith([imported(), local({ id: "r2" }), local({ id: "r3" })], lines);
  const steps = ["r1", "r2", "r3", "r4"].map((id) => ({ id }));
  const wrote = { operation: "trf-1", made: ({ id }) => imported({ id }) };
  assert.deepEqual(standing(memory, steps, wrote).map((s) => s.stands), [true, false, false, false]);
  const written = [null, null, local({ id: "r3" }), null];
  assert.deepEqual(accounted(memory, steps, written, wrote), [{ id: "r1", after: revisionOf(imported()) }, { id: "r2", kept: MOVED }, { id: "r3", after: revisionOf(local({ id: "r3" })) }, { id: "r4", kept: MOVED }], "one it wrote before it was cut short is written, whoever asks");
});

test("where the lines it left are gone, as the end of a journal is after a power cut, it knows them by what they say", () => {
  const memory = memoryWith([imported(), local({ id: "r2" }), imported({ id: "r3", statement: "said otherwise" })], [{ operation: "other", factId: "r3", result: imported({ id: "r3" }) }]);
  const wrote = { operation: "trf-1", made: ({ id }) => imported({ id }) };
  assert.deepEqual(standing(memory, ["r1", "r2", "r3", "r4"].map((id) => ({ id })), wrote).map((s) => [s.id, s.stands]), [["r1", true], ["r2", false], ["r3", false], ["r4", false]]);
});

test("a line that takes an import back puts back what stood before it, or nothing, and is no one's observation", () => {
  const back = withdrawal("factId", { id: "r1", image: local() }, { at: "2026-12-23T00:00:00.000Z", sequence: 7, operation: "trf-1" });
  assert.deepEqual([back.outcome, back.factId, back.result.statement, back.operation, back.candidate], [WITHDRAWN, "r1", "said here", "trf-1", undefined]);
  assert.equal(takenBack(new Map([["r1", imported()]]), back, "factId").get("r1").source, "repository");
  assert.equal(takenBack(new Map([["r1", imported()]]), withdrawal("factId", { id: "r1" }, { sequence: 8 }), "factId").size, 0);
  assert.deepEqual([back, { outcome: "imported", candidate: imported() }, { outcome: "new", candidate: local() }].map(isObservation), [false, false, true]);
});

// ---- the journal both keep -------------------------------------------------------------------------------------------------

test("a write that was lost after its line is finished whatever it changed: a sentence and an origin count, how fresh it measures does not", () => {
  const line = { result: local() };
  assert.equal(pendingResult(line, local()), null);
  assert.equal(pendingResult(line, local({ status: "stale" })), null, "`restamp` writes that word without a line");
  for (const was of [null, local({ statement: "said earlier" }), local({ source: "imported" }), local({ unknowns: ["one"] }), local({ support: NO_SUPPORT })]) assert.equal(pendingResult(line, was), line.result, JSON.stringify(was));
  assert.deepEqual([pendingResult(null, local()), pendingResult({ outcome: "contradict", result: null }, local())], [null, null]);
});

const HALF = '{"v":3,"at":"2026-12-20T00:00:00.000Z","outcome":"ne';

test("a process killed in the middle of a line costs that line and no other, in either memory", () => {
  const io = fakeIo({ host: "laptop" });
  const source = memorySource({ "src/a.mjs": "a" });
  const eng = createEngineering("/store", io);
  const world = knowledgeWorld({ io, source, relations: [{ id: "causes", role: "consequence" }] });
  const shards = [join(eng.paths.observations, "laptop.jsonl"), join(world.know.paths.journal, "laptop.jsonl")];
  for (const shard of shards) io.write(shard, HALF);
  practised({ eng, io, source, now: io.now }, [{ kind: "convention", key: "one", statement: "s", scope: ["src/a.mjs"], evidence: ["src/a.mjs"], source: "repository", strength: "observed" }]);
  ingest(world, [{ subject: "a.b", relation: "causes", object: "c.d", context: {}, evidence: ["src/a.mjs"], source: "repository", strength: "observed" }]);
  assert.deepEqual([eng.observations().length, world.know.journalLines().length], [1, 1], "glued to the half before it, neither could be read again");
  for (const shard of shards) assert.match(io.read(shard), /^\{"v":3[^\n]*"ne\n\{"v":3.*\}\n$/);
});

test("a line is added without reading what is there, and says how much longer the file is", () => {
  const dir = mkdtempSync(join(tmpdir(), "orbit-lines-"));
  const file = join(dir, "log.jsonl");
  const io = { ...realIo(), read: () => assert.fail("a journal is not read to add a line to it") };
  assert.equal(appendLine(io, file, { say: "đơn" }), Buffer.byteLength('{"say":"đơn"}\n'));
  io.append(file, '{"half');
  assert.equal(appendLine(io, file, { n: 2 }), 9, "and the end of the half line before it");
  assert.equal(readFileSync(file, "utf8"), '{"say":"đơn"}\n{"half\n{"n":2}\n');
  rmSync(dir, { recursive: true });
});
