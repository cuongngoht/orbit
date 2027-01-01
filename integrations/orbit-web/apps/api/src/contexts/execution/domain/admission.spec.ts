import assert from "node:assert/strict";
import { test } from "node:test";
import type { SchedulingClass } from "@orbit-web/contracts";
import type { OwnRun, OwnTerms } from "./own-work.js";
import { agedPriority, classNow, decideAdmissions, fitted, heldForReviews, neverAdmitted, resolveMaxAuthorized, roomFor, within, type AccountState, type Candidate, type HostState, type ReviewHold, type Verdict } from "./admission.js";

const NOW = Date.parse("2026-11-21T12:00:00Z");
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();
const policy = { now: NOW, agingMinutes: 30, guardMinutes: 60 };

const account = (o: Partial<AccountState> = {}): AccountState => ({ cpuMillis: 4000, memoryMiB: 8192, storageMiB: 100_000, maxConcurrent: 4, reservedCpu: 0, reservedMemory: 0, running: 0, committedStorage: 0, ...o });
const host = (o: Partial<HostState> = {}): HostState => ({ usableCpu: 8000, usableMemory: 16_384, reservedCpu: 0, reservedMemory: 0, ...o });
const codeOf = (v: Verdict | undefined): string | null => (v === undefined || v.kind === "admit" ? null : v.code);
const reasonOf = (v: Verdict | undefined): string => (v === undefined || v.kind === "admit" ? "" : v.reason);
const want = (runId: string, orbitId: string, cpuMillis: number, memoryMiB: number, waitedMinutes = 1, priority = 5, schedulingClass: SchedulingClass = "NEW_WORK"): Candidate => ({ runId, orbitId, priority, waitingSince: ago(waitedMinutes), demand: { cpuMillis, memoryMiB, scratchMiB: 0 }, schedulingClass });
const review = (runId: string, orbitId: string, cpuMillis: number, memoryMiB: number, waitedMinutes = 0): Candidate => want(runId, orbitId, cpuMillis, memoryMiB, waitedMinutes, 5, "REVIEW");
const hold = (orbitId: string, runId: string | null, cpuMillis: number, memoryMiB: number, name = "Mai"): ReviewHold => ({ orbitId, leadAssignmentId: `lead-${runId ?? name}`, runId, name, demand: { cpuMillis, memoryMiB, scratchMiB: 0 } });
const order = (vs: Verdict[]): string[] => vs.map((v) => `${v.runId}:${v.kind}${v.kind === "admit" ? "" : `:${v.code}`}`);

test("an attempt above the account's budget can never start as configured, and says so with the numbers", () => {
  const [v] = decideAdmissions([want("r1", "A", 1000, 8192)], new Map([["A", account({ memoryMiB: 6144 })]]), host(), policy);
  assert.equal(v?.kind, "unschedulable");
  assert.equal(codeOf(v), "above_budget_memory");
  assert.match(reasonOf(v), /8192 MiB.*6144 MiB/);
});

test("an attempt above the host's usable capacity can never start either (whatever the account's budget)", () => {
  const [v] = decideAdmissions([want("r1", "A", 6000, 1024)], new Map([["A", account({ cpuMillis: 16_000 })]]), host({ usableCpu: 4000 }), policy);
  assert.ok(v?.kind === "unschedulable" && v.code === "above_capacity_cpu");
});

test("whether an attempt could EVER start is one rule, asked of a hire too: in the words a waiting attempt is told", () => {
  // As on a laptop: 3044 MiB usable and budgeted, an employee of 2048 MiB on a runtime whose model plane takes 1024 MiB.
  const a = account({ memoryMiB: 3044 });
  const h = host({ usableMemory: 3044 });
  const demand = { cpuMillis: 1500, memoryMiB: 2048 + 1024, scratchMiB: 500 };
  const [v] = decideAdmissions([{ ...want("r1", "A", 0, 0), demand }], new Map([["A", { ...a }]]), { ...h }, policy);
  assert.deepEqual(neverAdmitted(demand, a, h), { code: codeOf(v), reason: reasonOf(v) });
  assert.equal(codeOf(v), "above_budget_memory");
  assert.equal(neverAdmitted({ ...demand, memoryMiB: 3044 }, a, h), null, "exactly the room can start");
  assert.equal(neverAdmitted({ ...demand, memoryMiB: 3044 }, a, host({ usableMemory: 3000 }))?.code, "above_capacity_memory");
});

test("the room an employee's own limits have on a runtime: the least of the budget and the host, less its model plane", () => {
  const plane = { cpuMillis: 500, memoryMiB: 1024 };
  assert.deepEqual(roomFor(plane, account({ cpuMillis: 6250, memoryMiB: 3044 }), host({ usableCpu: 8000, usableMemory: 4000 })), { cpuMillis: 5750, memoryMiB: 2020 });
  assert.deepEqual(roomFor(plane, account(), host({ usableCpu: 3000, usableMemory: 3044 })), { cpuMillis: 2500, memoryMiB: 2020 });
  assert.deepEqual(roomFor(plane, account({ cpuMillis: 400, memoryMiB: 900 }), host()), { cpuMillis: 0, memoryMiB: 0 }, "nothing left is 0, never negative");
});

test("a profile Orbit chose is fitted to the room: lowered, never raised, never below the least an employee may ask", () => {
  const light = { presetId: "lightweight", cpuMillis: 1000, memoryMiB: 2048, deskStorageMiB: 400, scratchStorageMiB: 500, cacheStorageMiB: 100, pidsLimit: 256, timeoutMinutes: 60 };
  assert.deepEqual(fitted(light, { cpuMillis: 5750, memoryMiB: 2020 }), { ...light, memoryMiB: 2020 });
  assert.deepEqual(fitted(light, { cpuMillis: 64_000, memoryMiB: 256 * 1024 }), light, "never raised");
  // What still cannot start then is refused by neverAdmitted, in admission's words -- never fitted below the bounds.
  assert.deepEqual(fitted(light, { cpuMillis: 0, memoryMiB: 100 }), { ...light, cpuMillis: 250, memoryMiB: 512 });
});

test("an attempt has its employee's own resources, and never more than its work allows", () => {
  const own = { presetId: "developer", cpuMillis: 2000, memoryMiB: 4096, deskStorageMiB: 400, scratchStorageMiB: 500, cacheStorageMiB: 100, pidsLimit: 256, timeoutMinutes: 240 };
  assert.equal(within(own, null), own, "work that says nothing of it changes nothing");
  assert.deepEqual(within(own, { cpuMillis: 1000, memoryMiB: 2048, timeoutMinutes: 30 }), { ...own, cpuMillis: 1000, memoryMiB: 2048, timeoutMinutes: 30 });
  assert.deepEqual(within(own, { cpuMillis: 64_000, memoryMiB: 262_144, timeoutMinutes: 480 }), own, "it gives nobody more than they have");
  assert.deepEqual(within(own, { cpuMillis: 64_000, memoryMiB: 1024, timeoutMinutes: 480 }), { ...own, memoryMiB: 1024 }, "each by itself");
  assert.deepEqual(within(own, { timeoutMinutes: 60 }), { ...own, timeoutMinutes: 60 }, "what it says nothing of stays");
});

test("an attempt that fits as configured but not now waits, with the reason -- nothing fails", () => {
  const [v] = decideAdmissions([want("r1", "A", 1000, 4096)], new Map([["A", account({ reservedMemory: 6144, running: 1 })]]), host(), policy);
  assert.ok(v?.kind === "wait" && v.code === "budget_memory");
  const [c] = decideAdmissions([want("r2", "A", 500, 512)], new Map([["A", account({ maxConcurrent: 1, running: 1 })]]), host(), policy);
  assert.ok(c?.kind === "wait" && c.code === "concurrency");
});

test("what is admitted is counted at once: the last capacity goes to exactly one attempt", () => {
  const verdicts = decideAdmissions([want("r1", "A", 2000, 1024), want("r2", "A", 2000, 1024)], new Map([["A", account()]]), host({ usableCpu: 3000 }), policy);
  assert.deepEqual(verdicts.map((v) => v.kind), ["admit", "wait"]);
  assert.ok(verdicts[1]?.kind === "wait" && verdicts[1].code === "host_cpu");
});

test("across accounts the less-served one goes first (dominant-resource fairness)", () => {
  const accounts = new Map([
    ["busy", account({ reservedCpu: 2000, running: 1 })],
    ["quiet", account()],
  ]);
  const verdicts = decideAdmissions([want("b1", "busy", 1000, 512, 30), want("q1", "quiet", 1000, 512, 1)], accounts, host({ usableCpu: 4000, reservedCpu: 2000 }), policy);
  assert.equal(verdicts[0]?.runId, "q1");
  assert.equal(verdicts[0]?.kind, "admit");
  assert.ok(verdicts[1]?.runId === "b1" && verdicts[1].kind === "admit");
});

test("within an account an older attempt's priority grows with its wait (aging)", () => {
  const old = want("old", "A", 1000, 512, 120, 3);
  const fresh = want("fresh", "A", 1000, 512, 0, 5);
  assert.equal(agedPriority(old, policy), 7);
  assert.equal(agedPriority(fresh, policy), 5);
  const verdicts = decideAdmissions([fresh, old], new Map([["A", account({ maxConcurrent: 1 })]]), host(), policy);
  assert.equal(verdicts[0]?.runId, "old");
  assert.equal(verdicts[0]?.kind, "admit");
});

test("a smaller attempt may pass a larger one that does not fit -- until the larger has waited past the guard", () => {
  const big = (waited: number) => want("big", "A", 3000, 1024, waited, 9);
  const small = want("small", "A", 500, 256, 0, 1);
  const before = decideAdmissions([big(10), small], new Map([["A", account()]]), host({ usableCpu: 4000, reservedCpu: 2000 }), policy);
  assert.deepEqual(before.map((v) => `${v.runId}:${v.kind}`), ["big:wait", "small:admit"]);
  const after = decideAdmissions([big(90), small], new Map([["A", account()]]), host({ usableCpu: 4000, reservedCpu: 2000 }), policy);
  assert.deepEqual(after.map((v) => `${v.runId}:${v.kind}`), ["big:wait", "small:wait"]);
  assert.ok(after[1]?.kind === "wait" && after[1].code === "held_for_older");
});

test("a budget lowered below what runs now refuses nothing that runs: new attempts wait", () => {
  const lowered = account({ cpuMillis: 1000, reservedCpu: 3000, running: 3 });
  const [v] = decideAdmissions([want("r1", "A", 500, 256)], new Map([["A", lowered]]), host(), policy);
  assert.ok(v?.kind === "wait" && v.code === "budget_cpu");
});

test("one run of an employee at a time: an attempt and its answer in CEO Chat never both start in one pass", () => {
  const attempt = { ...want("attempt", "A", 1000, 1024, 5), employeeId: "an" };
  const answer = { ...want("answer", "A", 500, 512, 1), employeeId: "an" };
  const other = { ...want("other", "A", 500, 512, 1), employeeId: "minh" };
  const verdicts = decideAdmissions([attempt, answer, other], new Map([["A", account()]]), host(), policy);
  assert.deepEqual(verdicts.map((v) => [v.runId, v.kind]).sort(), [["answer", "wait"], ["attempt", "admit"], ["other", "admit"]]);
  assert.equal(codeOf(verdicts.find((v) => v.runId === "answer")), "employee_running");
});

// ---- REVIEW FIRST (0.8.2) ------------------------------------------------------------------------------------------

test("within an account a review goes before new work -- however long the new work waited, whatever its priority", () => {
  const old = want("old-new-work", "A", 1000, 512, 240, 9);
  const fresh = want("fresh-new-work", "A", 1000, 512, 0, 9);
  const r = review("review", "A", 1000, 512, 0);
  const verdicts = decideAdmissions([old, fresh, r], new Map([["A", account({ maxConcurrent: 1 })]]), host(), policy);
  assert.deepEqual(order(verdicts), ["review:admit", "old-new-work:wait:concurrency", "fresh-new-work:wait:held_for_older"]);
});

test("the classes in order: recovery, a critical incident, review, what unblocks work, integration, work under way, new work, background", () => {
  const classes: SchedulingClass[] = ["BACKGROUND", "NEW_WORK", "EXISTING_WORK_CONTINUATION", "FINALIZATION_PUBLICATION", "REVISION_UNBLOCK", "REVIEW", "CRITICAL_INCIDENT", "SECURITY_RECOVERY"];
  const cs = classes.map((c, i) => ({ ...want(`r-${c}`, "A", 100, 64, 100 - i, 5, c), employeeId: `e${i}` }));
  const verdicts = decideAdmissions(cs, new Map([["A", account({ maxConcurrent: 8 })]]), host(), policy);
  assert.deepEqual(verdicts.map((v) => v.runId), [...classes].reverse().map((c) => `r-${c}`));
});

test("a critical incident waits for no review, and a review waits for it", () => {
  const verdicts = decideAdmissions([review("review", "A", 1000, 512), want("incident", "A", 1000, 512, 0, 0, "CRITICAL_INCIDENT")], new Map([["A", account({ maxConcurrent: 1 })]]), host(), policy, [hold("A", "review", 1000, 512, "Mai")]);
  assert.deepEqual(order(verdicts), ["incident:admit", "review:wait:concurrency"]);
});

test("what nobody waits for is new work like any other once it has waited for a day, and never sooner; no other class changes by waiting", () => {
  const now = Date.parse("2027-01-04T02:00:00.000Z");
  const ago = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
  assert.equal(classNow("BACKGROUND", ago(23.9), now), "BACKGROUND");
  assert.equal(classNow("BACKGROUND", ago(24), now), "NEW_WORK");
  for (const c of ["NEW_WORK", "REVIEW", "CRITICAL_INCIDENT"] as const) assert.equal(classNow(c, ago(1000), now), c);
});

test("a review that does not fit yet holds its capacity: smaller new work may not backfill past it", () => {
  // 4 vCPU budget, 2.5 held by running work: the review needs 2, new work needs 1 -- it would fit, and is held.
  const a = account({ reservedCpu: 2500, running: 1 });
  const r = review("review", "A", 2000, 1024);
  const small = want("small", "A", 1000, 512, 30, 9);
  const verdicts = decideAdmissions([small, r], new Map([["A", a]]), host(), policy, [hold("A", "review", 2000, 1024, "Mai")]);
  assert.deepEqual(order(verdicts), ["review:wait:budget_cpu", "small:wait:reserved_for_reviews"]);
  assert.match(reasonOf(verdicts[1]), /held for 1 review of handed-in work that can start \(Mai\)/);
});

test("a review its lead is about to be woken for -- no run asked for yet -- holds its capacity too", () => {
  const verdicts = decideAdmissions([want("new", "A", 1000, 512)], new Map([["A", account({ maxConcurrent: 2, running: 1 })]]), host(), policy, [hold("A", null, 1000, 512, "Hoa")]);
  assert.deepEqual(order(verdicts), ["new:wait:reserved_for_reviews"]);
  // With a slot for each, both fit: the review's and the new work's.
  const both = decideAdmissions([want("new", "A", 1000, 512)], new Map([["A", account({ maxConcurrent: 3, running: 1 })]]), host(), policy, [hold("A", null, 1000, 512, "Hoa")]);
  assert.deepEqual(order(both), ["new:admit"]);
});

test("a review admitted in the pass holds nothing more: new work takes what is left", () => {
  const verdicts = decideAdmissions([want("new", "A", 1000, 512), review("review", "A", 1000, 512)], new Map([["A", account({ maxConcurrent: 2 })]]), host(), policy, [hold("A", "review", 1000, 512)]);
  assert.deepEqual(order(verdicts), ["review:admit", "new:admit"]);
});

test("only new work and background wait for reviews: a revision, an answer, work under way and recovery never do", () => {
  for (const c of ["SECURITY_RECOVERY", "REVISION_UNBLOCK", "FINALIZATION_PUBLICATION", "EXISTING_WORK_CONTINUATION"] as const) {
    const [v] = decideAdmissions([want("x", "A", 1000, 512, 1, 5, c)], new Map([["A", account({ maxConcurrent: 2, running: 1 })]]), host(), policy, [hold("A", null, 1000, 512)]);
    assert.equal(v?.kind, "admit", c);
  }
  const [bg] = decideAdmissions([want("bg", "A", 1000, 512, 1, 5, "BACKGROUND")], new Map([["A", account({ maxConcurrent: 2, running: 1 })]]), host(), policy, [hold("A", null, 1000, 512)]);
  assert.equal(codeOf(bg), "reserved_for_reviews");
  assert.equal(heldForReviews(want("x", "A", 1, 1), account(), host(), []), null, "no review, nothing held");
});

test("an account's reviews hold back its own new work, never another account's (across accounts, fairness decides)", () => {
  const accounts = new Map([
    ["A", account({ maxConcurrent: 2, running: 1, reservedCpu: 1000 })],
    ["B", account({ maxConcurrent: 2 })],
  ]);
  const verdicts = decideAdmissions([want("a-new", "A", 1000, 512), want("b-new", "B", 1000, 512)], accounts, host({ reservedCpu: 1000 }), policy, [hold("A", null, 1000, 512)]);
  assert.deepEqual(order(verdicts).sort(), ["a-new:wait:reserved_for_reviews", "b-new:admit"]);
  // The host room an account's reviews need is held from that account's own new work.
  const tight = decideAdmissions([want("a-new", "A", 1000, 512)], new Map([["A", account({ cpuMillis: 8000 })]]), host({ usableCpu: 2500 }), policy, [hold("A", null, 2000, 512)]);
  assert.equal(codeOf(tight[0]), "reserved_for_reviews");
});

test("the starvation guard holds the host for older new work only against work of its class and after -- never against a review", () => {
  // B's big new work waited past the guard and the host is what is short: the host is held for it, from new work.
  const accounts = new Map([
    // A already runs something: B, the less served, goes first.
    ["A", account({ cpuMillis: 8000, reservedCpu: 1000, running: 1 })],
    ["B", account({ cpuMillis: 8000 })],
  ]);
  const big = want("b-big", "B", 6000, 1024, 120, 5);
  const aNew = want("a-new", "A", 500, 256, 0, 5);
  const aReview = { ...review("a-review", "A", 500, 256), employeeId: "lead" };
  const verdicts = decideAdmissions([big, aNew, aReview], accounts, host({ usableCpu: 8000, reservedCpu: 4000 }), policy);
  const of = new Map(verdicts.map((v) => [v.runId, v]));
  assert.equal(codeOf(of.get("b-big")), "host_cpu");
  assert.equal(of.get("a-review")?.kind, "admit", "a review passes a guard held for new work");
  assert.equal(codeOf(of.get("a-new")), "held_for_older", "new work does not");
});

test("CEO Chat's answer is work under way: it goes before new work, and no review holds it back", () => {
  const answer = { ...want("answer", "A", 500, 512, 0, 5, "EXISTING_WORK_CONTINUATION"), employeeId: "ceo" };
  const verdicts = decideAdmissions([want("new", "A", 500, 512, 60), answer], new Map([["A", account({ maxConcurrent: 2, running: 1 })]]), host(), policy, [hold("A", null, 500, 512)]);
  assert.deepEqual(order(verdicts), ["answer:admit", "new:wait:concurrency"]);
});

// ---- MAX_AUTHORIZED RESOURCE ALLOCATION (ADR 0065 §8, Scenario D) --------------------------------------------------

test("MAX_AUTHORIZED exact required synthetic test: 6000m/12288MiB budget, 8000m/16384MiB host, 500m/1024MiB model plane, 5000m/10240MiB ceiling -> 5500m/11264MiB total", () => {
  const resolved = resolveMaxAuthorized({
    modelPlane: { cpuMillis: 500, memoryMiB: 1024 },
    effectiveAccountBudget: { cpuMillis: 6000, memoryMiB: 12288 },
    usableHost: { usableCpu: 8000, usableMemory: 16384 },
    employeeCeiling: { cpuMillis: 5000, memoryMiB: 10240 },
  });
  assert.equal(resolved.ok, true);
  if (!resolved.ok) return;
  assert.deepEqual(resolved.tool, { cpuMillis: 5000, memoryMiB: 10240 });
  assert.deepEqual(resolved.total, { cpuMillis: 5500, memoryMiB: 11264 });

  // Pending actionable review needing 1000 mCPU holds the new Factory run (5500 + 1000 > 6000); never shrinks opportunistically.
  const factoryRun = want("sf-1", "A", resolved.total.cpuMillis, resolved.total.memoryMiB, 1, 5, "NEW_WORK");
  const held = decideAdmissions(
    [factoryRun],
    new Map([["A", account({ cpuMillis: 6000, memoryMiB: 12288, maxConcurrent: 2 })]]),
    host({ usableCpu: 8000, usableMemory: 16384 }),
    policy,
    [hold("A", null, 1000, 1024, "Lead")],
  );
  assert.deepEqual(order(held), ["sf-1:wait:reserved_for_reviews"]);

  // Human-only review or expired/cleared hold (zero actionable employee review holds) admits Factory at full 5500m/11264MiB.
  const admitted = decideAdmissions(
    [factoryRun],
    new Map([["A", account({ cpuMillis: 6000, memoryMiB: 12288, maxConcurrent: 2 })]]),
    host({ usableCpu: 8000, usableMemory: 16384 }),
    policy,
    [],
  );
  assert.deepEqual(order(admitted), ["sf-1:admit"]);
});

test("MAX_AUTHORIZED normalizes total vs tool ceilings, never clamps impossible ceilings, and waits on saturation without shrinking", () => {
  // Work-order total cap of 3500 mCPU with 500 mCPU model plane -> 3000 mCPU tool target -> 3500 mCPU total.
  const capped = resolveMaxAuthorized({
    modelPlane: { cpuMillis: 500, memoryMiB: 1024 },
    effectiveAccountBudget: { cpuMillis: 6000, memoryMiB: 12288 },
    usableHost: { usableCpu: 8000, usableMemory: 16384 },
    employeeCeiling: { cpuMillis: 5000, memoryMiB: 10240 },
    workOrderCeiling: { cpuMillis: 3500, memoryMiB: 6144, scope: "total" },
  });
  assert.equal(capped.ok, true);
  if (capped.ok) {
    assert.deepEqual(capped.tool, { cpuMillis: 3000, memoryMiB: 5120 });
    assert.deepEqual(capped.total, { cpuMillis: 3500, memoryMiB: 6144 });
  }

  // Ceiling below viable minimum (200 mCPU < 250 mCPU min): NEVER clamped upward; rejected as below_minimum_cpu.
  const impossible = resolveMaxAuthorized({
    modelPlane: { cpuMillis: 500, memoryMiB: 1024 },
    effectiveAccountBudget: { cpuMillis: 6000, memoryMiB: 12288 },
    usableHost: { usableCpu: 8000, usableMemory: 16384 },
    employeeCeiling: { cpuMillis: 200, memoryMiB: 10240 },
  });
  assert.equal(impossible.ok, false);
  if (!impossible.ok) {
    assert.equal(impossible.code, "below_minimum_cpu");
    const [v] = decideAdmissions(
      [{ ...want("sf-bad", "A", 700, 11264), impossible: { code: impossible.code, reason: impossible.reason } }],
      new Map([["A", account({ cpuMillis: 6000, memoryMiB: 12288 })]]),
      host({ usableCpu: 8000, usableMemory: 16384 }),
      policy,
    );
    assert.equal(v?.kind, "unschedulable");
    assert.equal(codeOf(v), "below_minimum_cpu");
  }

  // Temporary saturation: 2000 mCPU already in use -> 5500 mCPU Factory run waits with budget_cpu rather than shrinking.
  const saturated = decideAdmissions(
    [want("sf-wait", "A", 5500, 11264)],
    new Map([["A", account({ cpuMillis: 6000, memoryMiB: 12288, reservedCpu: 2000, running: 1 })]]),
    host({ usableCpu: 8000, usableMemory: 16384, reservedCpu: 2000 }),
    policy,
  );
  assert.deepEqual(order(saturated), ["sf-wait:wait:budget_cpu"]);

  // Two-tenant fairness (DRF): quiet tenant B gets admitted ahead of busy tenant A on shared host.
  const accounts = new Map([
    ["A", account({ cpuMillis: 6000, memoryMiB: 12288, reservedCpu: 2000, running: 1 })],
    ["B", account({ cpuMillis: 6000, memoryMiB: 12288, reservedCpu: 0, running: 0 })],
  ]);
  const drf = decideAdmissions(
    [want("a-sf", "A", 3500, 4096, 10), want("b-sf", "B", 3500, 4096, 1)],
    accounts,
    host({ usableCpu: 6000, usableMemory: 16384, reservedCpu: 2000 }),
    policy,
  );
  assert.deepEqual(order(drf), ["b-sf:admit", "a-sf:wait:host_cpu"]);
});

test("storage guard holds back only attempts needing new scratch, never zero-scratch attempts that can finish and free storage", () => {
  // Older attempt waited past guardMinutes and is short of storage (needs 1024 MiB scratch, only 512 MiB left).
  const blockedOnStorage = { ...want("old-scratch", "A", 1000, 512, 120, 5, "NEW_WORK"), demand: { cpuMillis: 1000, memoryMiB: 512, scratchMiB: 1024 } };
  // Newer attempt of the same class needing 0 new scratch (e.g. re-run whose workspace is already committed) passes the storage guard.
  const zeroScratch = { ...want("zero-scratch", "A", 1000, 512, 0, 5, "NEW_WORK"), demand: { cpuMillis: 1000, memoryMiB: 512, scratchMiB: 0 } };
  // Newer attempt of the same class needing 256 MiB new scratch IS held back by the storage guard.
  const smallScratch = { ...want("small-scratch", "A", 1000, 512, 0, 5, "NEW_WORK"), demand: { cpuMillis: 1000, memoryMiB: 512, scratchMiB: 256 } };
  const verdicts = decideAdmissions(
    [blockedOnStorage, zeroScratch, smallScratch],
    new Map([["A", account({ storageMiB: 2048, committedStorage: 1536, maxConcurrent: 3 })]]),
    host(),
    policy,
  );
  const byId = new Map(verdicts.map((v) => [v.runId, v]));
  assert.equal(codeOf(byId.get("old-scratch")), "budget_storage");
  assert.equal(byId.get("zero-scratch")?.kind, "admit", "zero-scratch attempt is not blocked by a storage guard");
  const small = byId.get("small-scratch");
  assert.equal(codeOf(small), "held_for_older", "new-scratch attempt waits for older storage-blocked attempt");
  if (small?.kind === "wait") assert.match(small.reason, /Storage freed now/);
});

// ---- what nobody gave (0.9.1): each rule by itself is own-work.spec.ts's ------------------------------------------------

const own = (c: Candidate, o: Partial<OwnRun> = {}, connectionId: string | null = null): Candidate => ({ ...c, schedulingClass: "BACKGROUND", connectionId, own: { minutes: 60, least: 15, critical: false, from: [], ...o } });
const terms = (o: Partial<OwnTerms> = {}): OwnTerms => ({
  kept: { people: 25, reviews: 25, factory: 0 }, held: { cpuMillis: 0, memoryMiB: 0, running: 0, storageMiB: 0 }, answer: { cpuMillis: 500, memoryMiB: 1024 }, connections: new Map(), budgets: new Map(), ...o,
});
const withOwn = (candidates: Candidate[], a: AccountState, t: OwnTerms, h: HostState = host()): Verdict[] => decideAdmissions(candidates, new Map([["A", a]]), h, policy, [], new Map([["A", t]]));

test("own work starts after everything somebody gave, in its share, and what is given is held to none of that", () => {
  const mine = [1, 2, 3].map((n) => own(want(`own-${n}`, "A", 1000, 1024, 10 - n)));
  const given = [1, 2, 3].map((n) => want(`given-${n}`, "A", 1000, 1024, 1));
  assert.deepEqual(order(withOwn([...mine, ...given.slice(0, 1)], account(), terms())), ["given-1:admit", "own-1:admit", "own-2:admit", "own-3:wait:own_share"]);
  assert.deepEqual(order(withOwn(given, account({ reservedCpu: 1000, reservedMemory: 1024, running: 1 }), terms({ held: { cpuMillis: 1000, memoryMiB: 1024, running: 1, storageMiB: 0 } }))), ["given-1:admit", "given-2:admit", "given-3:admit"]);
});

test("the last place is a person's: own work waits for it, and an answer to them takes it in the same pass", () => {
  const answer: Candidate = { ...want("answer", "A", 500, 1024, 0, 5, "EXISTING_WORK_CONTINUATION"), employeeId: "ceo" };
  const a = account({ reservedCpu: 3000, reservedMemory: 3072, running: 3 });
  assert.deepEqual(order(withOwn([own(want("own", "A", 500, 1024, 500))], a, terms())), ["own:wait:own_last_room"]);
  assert.deepEqual(order(withOwn([own(want("own", "A", 500, 1024, 500)), answer], a, terms())), ["answer:admit", "own:wait:concurrency"]);
});

test("what could never start beside an answer to a person is said so, and an account that keeps nothing for people lets it", () => {
  const all = own(want("own", "A", 4000, 2048));
  const [v] = withOwn([all], account(), terms());
  assert.deepEqual([v?.kind, codeOf(v)], ["unschedulable", "own_last_cpu"]);
  assert.deepEqual(order(withOwn([all], account(), terms({ kept: { people: 0, reviews: 0, factory: 0 } }))), ["own:admit"]);
  assert.deepEqual(order(withOwn([{ ...all, own: null, schedulingClass: "NEW_WORK" }], account(), terms())), ["own:admit"], "nothing of this is asked of what somebody gave");
});

test("no two of it ever spend the same minutes: what one may take is taken from what the next is given", () => {
  const t = terms({ budgets: new Map([["david", { most: 240, left: 100, words: "David worked as long by itself as it may today." }]]) });
  const verdicts = withOwn([1, 2, 3].map((n) => own({ ...want(`own-${n}`, "A", 500, 512, 10 - n), employeeId: `e${n}` }, { from: ["david"] })), account({ maxConcurrent: 10 }), t);
  assert.deepEqual(verdicts.map((v) => (v.kind === "admit" ? v.minutes : v.code)), [60, 40, "own_minutes"]);
  assert.equal(t.budgets.get("david")?.left, 0);
  assert.match(reasonOf(verdicts[2]), /David worked as long/);
});

test("its AI connection is counted with everything that starts on it, whoever gave it", () => {
  const connections = () => new Map([["c1", { running: 1, most: 3, limited: null }]]);
  const given = { ...want("given", "A", 500, 512), connectionId: "c1" };
  const mine = [1, 2].map((n) => own(want(`own-${n}`, "A", 500, 512, 10 - n), {}, "c1"));
  assert.deepEqual(order(withOwn([...mine, given], account(), terms({ connections: connections() }))), ["given:admit", "own-1:admit", "own-2:wait:connection_busy"]);
  const limited = new Map([["c1", { running: 0, most: null, limited: "Its provider has no more for now." }]]);
  assert.deepEqual(order(withOwn([...mine.slice(0, 1), given], account(), terms({ connections: limited }))), ["given:admit", "own-1:wait:connection_limited"], "what somebody gave asks its provider itself");
});

test("one that waited long for room is next of its kind, and holds back nothing that somebody gave", () => {
  const held = { cpuMillis: 1000, memoryMiB: 1024, running: 1, storageMiB: 0 };
  const a = () => account({ reservedCpu: 1000, reservedMemory: 1024, running: 1 });
  const big = (waited: number) => own(want("big", "A", 1500, 1024, waited, 9));
  const small = own(want("small", "A", 500, 512, 0, 1));
  const given = want("given", "A", 500, 512, 0, 1);
  assert.deepEqual(order(withOwn([big(10), small, given], a(), terms({ held: { ...held } }))), ["given:admit", "big:wait:own_share", "small:admit"]);
  assert.deepEqual(order(withOwn([big(90), small, given], a(), terms({ held: { ...held } }))), ["given:admit", "big:wait:own_share", "small:wait:held_for_older"]);
  // It waited for more than a day, for room in the account itself: it stands with new work by now, and still holds none back.
  const day = own(want("day", "A", 3000, 1024, 25 * 60, 9));
  const full = account({ reservedCpu: 2000, reservedMemory: 1024, running: 1 });
  const verdicts = withOwn([{ ...day, schedulingClass: classNow("BACKGROUND", day.waitingSince, NOW) }, small, given], full, terms());
  assert.deepEqual(order(verdicts), ["day:wait:budget_cpu", "given:admit", "small:wait:held_for_older"]);
});

test("reviews that can start are left room by own work as by everything new, before its own share is asked about", () => {
  const verdicts = decideAdmissions([own(want("own", "A", 1000, 1024))], new Map([["A", account()]]), host(), policy, [hold("A", null, 3500, 4096)], new Map([["A", terms()]]));
  assert.deepEqual(order(verdicts), ["own:wait:reserved_for_reviews"]);
});
