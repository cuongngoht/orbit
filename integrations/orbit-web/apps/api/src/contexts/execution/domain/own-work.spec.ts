// WHAT NOBODY GAVE TAKES ONLY WHAT NOBODY MISSES: its share, never the last room, never an AI that has no more, and never a
// minute more than its budgets have. Each is asked here by itself; how they stand beside everything else that waits for a
// place is admission.spec.ts's.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AccountState, HostState } from "./admission.js";
import { keptFrom, leastMinutes, leftOf, lessKept, neverOwn, ownRoom, ownShare, takeOwn, type OwnCandidate, type OwnRun, type OwnTerms } from "./own-work.js";

const account = (o: Partial<AccountState> = {}): AccountState => ({ cpuMillis: 8000, memoryMiB: 16_384, storageMiB: 10_000, maxConcurrent: 8, reservedCpu: 0, reservedMemory: 0, running: 0, committedStorage: 0, ...o });
const host = (o: Partial<HostState> = {}): HostState => ({ usableCpu: 16_000, usableMemory: 32_768, reservedCpu: 0, reservedMemory: 0, own: { cpuMillis: 0, memoryMiB: 0, running: 0, storageMiB: 0 }, ...o });
const terms = (o: Partial<OwnTerms> = {}): OwnTerms => ({
  kept: { people: 25, reviews: 25, factory: 0 }, held: { cpuMillis: 0, memoryMiB: 0, running: 0, storageMiB: 0 }, answer: { cpuMillis: 500, memoryMiB: 1024 }, connections: new Map(), budgets: new Map(), ...o,
});
const wants = (cpuMillis: number, memoryMiB: number, own: Partial<OwnRun> = {}, o: Partial<OwnCandidate> = {}): OwnCandidate => ({ demand: { cpuMillis, memoryMiB, scratchMiB: 0 }, connectionId: null, own: { minutes: 60, least: 15, critical: false, from: [], ...own }, ...o });
const whyOf = (r: ReturnType<typeof ownRoom>): string => ("waits" in r ? r.waits.code : `${r.minutes} min`);
const wordsOf = (r: ReturnType<typeof ownRoom>): string => ("waits" in r ? r.waits.reason : "");

test("what is left once these percent are kept, and what a critical one leaves alone", () => {
  assert.deepEqual([leftOf(8000, 50), leftOf(8000, 0), leftOf(3, 50), leftOf(1000, 90)], [4000, 8000, 1, 100]);
  const kept = { people: 20, reviews: 30, factory: 10 };
  assert.deepEqual([keptFrom(kept), keptFrom(kept, true)], [60, 20]);
  assert.deepEqual(ownShare(account(), 50), { cpuMillis: 4000, memoryMiB: 8192, running: 4, storageMiB: 5000 });
  assert.equal(ownShare(account({ maxConcurrent: 1 }), 90).running, 1, "what may begin is never told that there is no place for it at all");
});

test("all of it together holds its share and no more: of CPU, of memory and of places", () => {
  const held = { cpuMillis: 2500, memoryMiB: 4096, running: 2, storageMiB: 0 };
  assert.equal(whyOf(ownRoom(wants(1500, 2048), account(), host(), terms({ held }))), "60 min", "exactly its share");
  assert.match(wordsOf(ownRoom(wants(1501, 2048), account(), host(), terms({ held }))), /holds 2\.50 vCPU of the 4 vCPU it may have together: this needs 1\.50 vCPU/);
  assert.match(wordsOf(ownRoom(wants(1000, 4097), account(), host(), terms({ held }))), /4096 of the 8192 MiB of memory it may have together: this needs 4097 MiB/);
  assert.match(wordsOf(ownRoom(wants(100, 128), account(), host(), terms({ held: { ...held, running: 4 } }))), /4 runs .* go on, as many as may at once/);
  assert.match(wordsOf(ownRoom(wants(100, 128), account({ maxConcurrent: 2 }), host(), terms({ held: { ...held, running: 1 } }))), /1 run of .* goes on/);
});

test("one alone may need more than the share, and has it while nothing else of the kind runs", () => {
  const big = wants(6000, 12_288);
  assert.equal(whyOf(ownRoom(big, account(), host(), terms())), "60 min");
  assert.equal(whyOf(ownRoom(big, account(), host(), terms({ held: { cpuMillis: 500, memoryMiB: 512, running: 1, storageMiB: 0 } }))), "own_share");
});

test("what a person marked as critical leaves alone what is kept for people, and nothing else", () => {
  const held = { cpuMillis: 3500, memoryMiB: 4096, running: 3, storageMiB: 0 };
  assert.equal(whyOf(ownRoom(wants(2000, 2048), account(), host(), terms({ held }))), "own_share");
  assert.equal(whyOf(ownRoom(wants(2000, 2048, { critical: true }), account(), host(), terms({ held }))), "60 min");
  assert.equal(whyOf(ownRoom(wants(3000, 2048, { critical: true }), account(), host(), terms({ held }))), "own_share");
});

test("of a server many companies are on, all of their own work together holds its share as well", () => {
  const own = { cpuMillis: 7500, memoryMiB: 4096, running: 5, storageMiB: 0 };
  const r = ownRoom(wants(1000, 1024), account(), host({ own }), terms());
  assert.deepEqual([whyOf(r), "waits" in r && r.waits.ofShare], ["own_share", true]);
  assert.equal(whyOf(ownRoom(wants(500, 1024), account(), host({ own }), terms())), "60 min");
  assert.equal(whyOf(ownRoom(wants(500, 1024), account(), host({ own: { ...own, memoryMiB: 16_000 } }), terms())), "own_share");
});

test("an answer to a person still fits beside it: it never takes the last place, the last CPU or the last memory", () => {
  const free = terms({ kept: { people: 1, reviews: 0, factory: 0 } });
  assert.equal(whyOf(ownRoom(wants(1000, 1024), account({ running: 6, reservedCpu: 6000 }), host(), free)), "60 min");
  assert.equal(whyOf(ownRoom(wants(1000, 1024), account({ running: 7, reservedCpu: 3000 }), host(), free)), "own_last_room", "the last place");
  assert.equal(whyOf(ownRoom(wants(1000, 1024), account({ running: 3, reservedCpu: 6600 }), host(), free)), "own_last_room", "the last CPU");
  assert.equal(whyOf(ownRoom(wants(1000, 1024), account({ running: 3, reservedMemory: 14_400 }), host(), free)), "own_last_room", "the last memory");
  assert.equal(whyOf(ownRoom(wants(1000, 1024), account(), host({ reservedCpu: 14_600 }), free)), "own_last_room", "the last of the server");
  const nothing = terms({ kept: { people: 0, reviews: 0, factory: 0 } });
  assert.equal(whyOf(ownRoom(wants(1000, 1024), account({ running: 7, reservedCpu: 7000, reservedMemory: 15_360 }), host(), nothing)), "60 min", "a company that keeps nothing for people lets it have that too");
});

test("what could never leave room for a person is said at once, in its own words -- and where nothing is kept for people, never", () => {
  const limits = account();
  assert.equal(neverOwn(wants(7500, 2048).demand, limits, host(), terms()), null);
  assert.deepEqual(neverOwn(wants(7600, 2048).demand, limits, host(), terms()), { code: "own_last_cpu", reason: "What employees begin by themselves always leaves room for an answer to you (0.50 vCPU): this needs 7.60 vCPU beside it, and there are 8 vCPU." });
  assert.equal(neverOwn(wants(1000, 16_000).demand, limits, host(), terms())?.code, "own_last_memory");
  assert.equal(neverOwn(wants(1000, 1024).demand, limits, host({ usableCpu: 1200 }), terms())?.code, "own_last_cpu", "as little as the server has");
  assert.equal(neverOwn(wants(1000, 1024).demand, account({ maxConcurrent: 1 }), host(), terms())?.code, "own_last_place");
  assert.equal(neverOwn(wants(8000, 16_384).demand, account({ maxConcurrent: 1 }), host(), terms({ kept: { people: 0, reviews: 50, factory: 0 } })), null);
});

test("none of it starts on an AI connection that is as busy as it may be, or whose provider has no more", () => {
  const on = (running: number, most: number | null, limited: string | null = null) => terms({ connections: new Map([["c1", { running, most, limited }]]) });
  const c = wants(500, 512, {}, { connectionId: "c1" });
  assert.equal(whyOf(ownRoom(c, account(), host(), on(2, 3))), "60 min");
  assert.match(wordsOf(ownRoom(c, account(), host(), on(3, 3))), /has 3 runs already, and what employees begin by themselves joins fewer than 3/);
  assert.match(wordsOf(ownRoom(c, account(), host(), on(1, 1))), /has 1 run already/);
  assert.equal(whyOf(ownRoom(c, account(), host(), on(40, null))), "60 min", "no limit is no limit");
  const r = ownRoom(c, account(), host(), on(0, 3, "Its provider says there is no more for now."));
  assert.deepEqual([whyOf(r), wordsOf(r)], ["connection_limited", "Its provider says there is no more for now."]);
  assert.equal(whyOf(ownRoom(wants(500, 512, {}, { connectionId: "gone" }), account(), host(), on(9, 1))), "60 min", "a connection nobody counted holds nothing up here: whoever starts it says what is wrong with it");
});

test("it is given no more minutes than each of its budgets has left, and waits where that is not worth starting with", () => {
  const budgets = (...left: [string, number, number?][]) => terms({ budgets: new Map(left.map(([id, n, most]) => [id, { most: most ?? 240, left: n, words: `${id} is spent` }])) });
  const c = (minutes: number, least: number, from = ["david", "sales", "all"]) => wants(500, 512, { minutes, least, from });
  assert.equal(whyOf(ownRoom(c(60, 15), account(), host(), budgets(["david", 200], ["sales", 90], ["all", 75]))), "60 min");
  assert.equal(whyOf(ownRoom(c(60, 15), account(), host(), budgets(["david", 200], ["sales", 40.9], ["all", 75]))), "40 min", "whole minutes of the tightest");
  assert.equal(wordsOf(ownRoom(c(60, 15), account(), host(), budgets(["david", 200], ["sales", 14.9], ["all", 2]))), "sales is spent", "the first that is, as they are named");
  assert.equal(whyOf(ownRoom(c(10, 15), account(), host(), budgets(["david", 10]))), "10 min", "one that is short itself needs no more than it takes");
  assert.equal(whyOf(ownRoom(c(60, 15), account(), host(), budgets(["david", 12, 12]))), "12 min", "a whole day of a small budget is always worth starting with");
  assert.equal(whyOf(ownRoom(c(60, 15), account(), host(), budgets(["david", 11.5, 12]))), "own_minutes");
  assert.equal(whyOf(ownRoom(c(60, 15, []), account(), host(), budgets(["david", 0]))), "60 min", "what spends from none is held to none");
});

test("what takes the most it may leaves what is kept alone, and is never offered less than can be used", () => {
  const all = { cpuMillis: 8000, memoryMiB: 16384 };
  const least = { cpuMillis: 750, memoryMiB: 1536 };
  assert.deepEqual(lessKept(all, 50, least), { cpuMillis: 4000, memoryMiB: 8192 });
  assert.deepEqual(lessKept(all, 0, least), all, "nothing is kept: all there is");
  assert.deepEqual(lessKept({ cpuMillis: 1000, memoryMiB: 2048 }, 90, least), { cpuMillis: 750, memoryMiB: 1536 }, "its share would be nothing it could use");
  assert.deepEqual(lessKept({ cpuMillis: 500, memoryMiB: 1024 }, 90, least), { cpuMillis: 500, memoryMiB: 1024 }, "and never more than there is");
});

test("a quarter of what it may take is worth starting with, five minutes at the least, and never more than it may take", () => {
  assert.deepEqual([480, 60, 30, 20, 10, 5, 3].map(leastMinutes), [120, 15, 8, 5, 5, 5, 3]);
});

test("its workspaces are held to its share of the storage too, and nothing that runs is held back for that", () => {
  const held = { cpuMillis: 0, memoryMiB: 0, running: 0, storageMiB: 4600 };
  const c = (scratchMiB: number): OwnCandidate => ({ ...wants(500, 512), demand: { cpuMillis: 500, memoryMiB: 512, scratchMiB } });
  assert.equal(whyOf(ownRoom(c(400), account(), host(), terms({ held }))), "60 min");
  const r = ownRoom(c(401), account(), host(), terms({ held }));
  assert.deepEqual([whyOf(r), "waits" in r && r.waits.ofShare === true], ["own_storage", false]);
  assert.match(wordsOf(r), /hold 4600 of the 5000 MiB they may have together: this needs 401 MiB/);
  assert.equal(whyOf(ownRoom(c(0), account(), host(), terms({ held: { ...held, storageMiB: 9000 } }))), "60 min", "one that has its workspace already takes no more");
  assert.equal(whyOf(ownRoom(c(6000), account(), host(), terms())), "60 min", "and the first may need more than the share");
});

test("what starts is counted at once, of its company, of the server and of each budget it spends from", () => {
  const [h, t] = [host(), terms({ budgets: new Map([["david", { most: 240, left: 100, words: "" }], ["other", { most: 240, left: 100, words: "" }]]) })];
  takeOwn({ ...wants(1500, 2048, { from: ["david", "nobody"] }), demand: { cpuMillis: 1500, memoryMiB: 2048, scratchMiB: 500 } }, h, t, 40);
  const holds = { cpuMillis: 1500, memoryMiB: 2048, running: 1, storageMiB: 500 };
  assert.deepEqual([t.held, h.own], [holds, holds]);
  assert.deepEqual([...t.budgets].map(([id, b]) => [id, b.left]), [["david", 60], ["other", 100]]);
});
