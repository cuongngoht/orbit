import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { WORK_STEPS, type AssignmentState, type ResponsibilityDocument, type WorkStep } from "@orbit-web/contracts";
import { document, finding } from "../../../testing/autonomy-rows.js";
import type { Occurrence } from "./occurrence.js";
import { cameFirst, commitmentsOf, goesBefore, goesFirst, inFront, inOrder, isOverdue, isPutOff, MOST_DAYS, otherWorkFirst, placed, standsAs, stepOf, waitsSince, type Commitment, type InHand } from "./precedence.js";
import type { WorkingTime } from "./working-time.js";

// Monday the 4th of January 2027, nine in the morning in Hanoi.
const NOW = Date.parse("2027-01-04T02:00:00.000Z");
const ago = (hours: number): string => new Date(NOW - hours * 3_600_000).toISOString();
const WORKS: WorkingTime = { timezone: "Asia/Ho_Chi_Minh", workingDays: [1, 2, 3, 4, 5], workingHours: { from: "08:00", until: "18:00" }, quietHours: null, daysOff: [] };

const hand = (state: AssignmentState, over: Partial<InHand> = {}): InHand => ({
  assignmentId: `a-${state}`, missionId: "m", title: "Publish the docs", isPart: false, state, waitingOn: null, own: false, checks: false, letGo: false, sentBack: 0, priority: 5, notYet: false, since: ago(1),
  parts: { open: 0, toDecide: 0, since: null }, questions: { open: 0, since: null }, run: null, deskWaits: false, ...over,
});
const live = (purpose: NonNullable<InHand["run"]>["purpose"]): InHand["run"] => ({ purpose, state: "live" });
const only = (w: InHand): Commitment => commitmentsOf([w])[0] as Commitment;
const said = (w: InHand): string => `${only(w).step} ${only(w).goesFirst ? "first" : "holds nothing"}`;

describe("what an employee has in hand", () => {
  test("what it can go on with now goes first, by what it is", () => {
    const team = { open: 2, toDecide: 1, since: ago(3) };
    assert.deepEqual(
      [
        hand("REVIEWING", { parts: team }), hand("WAITING_FOR_SUBORDINATES", { parts: team }), hand("QUEUED", { sentBack: 1 }), hand("RUNNING", { sentBack: 1, run: live("revision") }),
        hand("ANSWERING", { questions: { open: 1, since: ago(2) } }), hand("WAITING_FOR_SUBORDINATES", { parts: { open: 2, toDecide: 0, since: null }, questions: { open: 1, since: ago(2) } }), hand("ASSIGNED", { run: { purpose: "answer", state: "waits" } }), hand("RECOVERING", { run: { purpose: "recovery", state: "waits" } }),
        hand("RUNNING", { run: live("work") }), hand("WAITING_FOR_SUBORDINATES"), hand("REVIEWING", { run: live("integration") }), hand("QUEUED"),
      ].map(said),
      ["review first", "review first", "revision first", "revision first", "unblock first", "unblock first", "unblock first", "unblock first", "under_way first", "under_way first", "under_way first", "given first"],
    );
  });

  test("what only waits -- for a person, its lead, its team, or to end -- holds nothing back, and says what it waits for", () => {
    const waiting: [InHand, RegExp][] = [
      [hand("AWAITING_ACCEPTANCE"), /your decision/],
      [hand("AWAITING_ACCEPTANCE", { isPart: true, letGo: true }), /who gave it/],
      [hand("BLOCKED", { waitingOn: "information" }), /asked something/],
      [hand("BLOCKED", { waitingOn: "lead" }), /asked its lead/],
      [hand("BLOCKED"), /look at it/],
      [hand("PAUSED"), /resumes/],
      [hand("CANCELLING"), /being stopped/],
      [hand("WAITING_FOR_SUBORDINATES", { parts: { open: 2, toDecide: 0, since: null } }), /waits for its team/],
      [hand("RECOVERING", { run: { purpose: "recovery", state: "unknown" } }), /still being found out/],
      [hand("QUEUED", { notYet: true }), /other parts/],
    ];
    for (const [w, words] of waiting) {
      assert.equal(only(w).goesFirst, false, w.state);
      assert.match(only(w).words, words);
    }
  });

  test("an attempt that cannot start before a person changed something holds nothing back, and neither does one behind a desk that waits for them", () => {
    assert.match(only(hand("ASSIGNED", { run: { purpose: "work", state: "cannot_start" } })).words, /change something first/);
    assert.equal(said(hand("REVIEWING", { parts: { open: 1, toDecide: 1, since: ago(1) }, run: { purpose: "review", state: "cannot_start" } })), "review holds nothing");
    assert.equal(said(hand("ASSIGNED", { deskWaits: true, run: { purpose: "work", state: "waits" } })), "under_way holds nothing");
    assert.equal(said(hand("RUNNING", { deskWaits: true, run: live("work") })), "under_way first", "what runs already needs no desk any more");
    assert.equal(said(hand("RUNNING", { own: true, sentBack: 1, deskWaits: true, run: { purpose: "revision", state: "waits" } })), "revision first", "its own work never goes on from its desk");
  });

  test("one piece of given work holds an employee at a time: the rest of its queue waits for that, not for its employee", () => {
    const queued = hand("QUEUED", { title: "The next" });
    const [first, next] = commitmentsOf([queued, hand("AWAITING_ACCEPTANCE", { title: "Handed in" })]);
    assert.deepEqual([first?.goesFirst, next?.goesFirst], [false, false]);
    assert.match(commitmentsOf([queued, hand("AWAITING_ACCEPTANCE", { title: "Handed in" })]).find((c) => c.step === "given")?.words ?? "", /when "Handed in" is over/);
    // One that gave its employee free holds nobody, and neither does what its employee began by itself.
    assert.equal(commitmentsOf([queued, hand("AWAITING_ACCEPTANCE", { letGo: true })]).find((c) => c.step === "given")?.goesFirst, true);
    assert.equal(commitmentsOf([queued, hand("RUNNING", { own: true, run: live("work") })]).find((c) => c.step === "given")?.goesFirst, true);
  });

  test("what it began by itself is no reason to wait, until somebody sent it back or waits for it", () => {
    assert.deepEqual(
      [hand("RUNNING", { own: true, run: live("work") }), hand("RUNNING", { own: true, sentBack: 1, run: live("revision") }), hand("WAITING_FOR_SUBORDINATES", { own: true, parts: { open: 1, toDecide: 1, since: ago(1) } })].map(said),
      ["under_way holds nothing", "revision first", "review first"],
    );
  });

  test("the first of it comes first: by its step, its priority, how long it waits -- and the same things always in the same order", () => {
    const them = [
      hand("RUNNING", { assignmentId: "4", run: live("work") }), hand("REVIEWING", { assignmentId: "2", parts: { open: 1, toDecide: 1, since: ago(2) } }), hand("REVIEWING", { assignmentId: "1", parts: { open: 1, toDecide: 1, since: ago(9) } }),
      hand("REVIEWING", { assignmentId: "3", priority: 9, parts: { open: 1, toDecide: 1, since: ago(1) } }), hand("PAUSED", { assignmentId: "5" }), hand("ANSWERING", { assignmentId: "6", questions: { open: 1, since: ago(1) } }),
    ];
    const order = (of: readonly InHand[]) => commitmentsOf(of).map((c) => c.of.assignmentId);
    assert.deepEqual(order(them), ["3", "1", "2", "6", "4", "5"]);
    assert.deepEqual(order([...them].reverse()), order(them));
    assert.deepEqual(order([hand("PAUSED", { assignmentId: "b" }), hand("PAUSED", { assignmentId: "a" })]), ["a", "b"]);
  });

  test("what is over is in nobody's hand", () => {
    for (const s of ["COMPLETED", "CANCELLED", "FAILED_FINAL"] as const) assert.deepEqual(commitmentsOf([hand(s)]), []);
  });
});

describe("what goes before what it found", () => {
  const all = commitmentsOf([
    hand("REVIEWING", { assignmentId: "1", parts: { open: 1, toDecide: 1, since: ago(1) } }), hand("REVIEWING", { assignmentId: "2", parts: { open: 1, toDecide: 1, since: ago(1) } }),
    hand("RUNNING", { assignmentId: "3", sentBack: 1, run: live("revision") }), hand("ANSWERING", { assignmentId: "4" }), hand("RUNNING", { assignmentId: "5", run: live("work") }), hand("QUEUED", { assignmentId: "6", state: "QUEUED" }), hand("PAUSED", { assignmentId: "7" }),
  ]);
  const before = (s: WorkStep): string[] => goesBefore(all, s).map((c) => c.step);

  test("everything of an earlier step that can go on, and nothing else", () => {
    assert.deepEqual(before("found"), ["review", "review", "revision", "unblock", "under_way"]);
    assert.deepEqual(before("under_way"), ["review", "review", "revision", "unblock"]);
    assert.deepEqual(before("critical"), []);
    const given = commitmentsOf([hand("QUEUED")]);
    assert.deepEqual([goesBefore(given, "scheduled").length, goesBefore(given, "given").length], [1, 0], "what waited as long as that is asked for like work somebody gave");
  });

  test("where its work need not go first, what its team handed in still does: nobody switches that off", () => {
    const team = { open: 2, toDecide: 1, since: ago(3) };
    const all = commitmentsOf([hand("RUNNING", { run: live("work") }), hand("WAITING_FOR_SUBORDINATES", { parts: team }), hand("QUEUED", { sentBack: 1 })]);
    assert.deepEqual(inFront(all, true), all);
    assert.deepEqual(goesBefore(inFront(all, false), "scheduled").map((c) => c.step), ["review"]);
    assert.deepEqual(all.map((c) => `${c.step} ${goesFirst(c, false)}`).sort(), ["review true", "revision false", "under_way false"]);
    // (One whose attempt cannot start holds nothing back either way.)
    const stuck = only(hand("REVIEWING", { parts: team, run: { purpose: "review", state: "cannot_start" } }));
    assert.equal(goesFirst(stuck, false), false);
  });

  test("the reason says how much of what, and never what it is called", () => {
    const words = otherWorkFirst(goesBefore(all, "found")).words;
    assert.equal(words, "2 reviews of what its team handed in, 1 piece of work that was sent back, 1 thing somebody waits for and 1 piece of work it is at go first.");
    assert.equal(otherWorkFirst(commitmentsOf([hand("QUEUED")])).words, "1 piece of work it was given goes first.");
  });

  test("whoever checks a colleague's result does that before anything it finds, though nobody gave it that", () => {
    const check = hand("RUNNING", { own: true, checks: true, run: live("work") });
    assert.deepEqual([said(check), only(check).words, goesFirst(only(check), false)], ["review first", "It checks what a colleague handed in.", true]);
    const team = hand("REVIEWING", { parts: { open: 1, toDecide: 1, since: ago(2) } });
    assert.equal(otherWorkFirst(goesBefore(commitmentsOf([check, team]), "found")).words, "1 review of what its team handed in and 1 check of a colleague's result go first.");
  });
});

describe("where something found stands", () => {
  test("as what it is found: critical where a person said so, maintenance by its kind, by the clock, or found", () => {
    assert.deepEqual(
      [stepOf(document({ critical: true, kind: "maintenance" }), { what: "time" }), stepOf(document({ kind: "maintenance" }), { what: "time" }), stepOf(document(), { what: "time" }), stepOf(document(), { what: "github.issue_assigned" }), stepOf(document(), { what: "condition" })],
      ["critical", "maintenance", "scheduled", "found", "found"],
    );
  });

  test("every working day it waits moves it on by a step, until only what somebody waits for goes before it", () => {
    assert.deepEqual([0, 1, 2, 3, 4, 9].map((n) => standsAs("maintenance", n)), ["maintenance", "found", "scheduled", "given", "under_way", "under_way"]);
    assert.deepEqual([0, 1, 2, 3].map((n) => standsAs("scheduled", n)), ["scheduled", "given", "under_way", "under_way"]);
    assert.equal(standsAs("critical", 9), "critical");
    for (const s of WORK_STEPS.slice(6)) assert.equal(standsAs(s, MOST_DAYS), "under_way", s);
    assert.deepEqual([isOverdue("found"), isOverdue("scheduled"), isOverdue("given"), isOverdue("under_way"), isOverdue("critical")], [false, false, true, true, false]);
  });

  test("the days are its employee's working days, and a weekend is none", () => {
    // Found on Friday at nine: on Monday at nine one working day went by, a minute before none did.
    const o = of(1, { foundAt: "2027-01-01T02:00:00.000Z" });
    assert.deepEqual([place(o)?.workingDaysWaited, placed(o, readable(document()), WORKS, NOW - 60_000)?.workingDaysWaited], [1, 0]);
    assert.equal(place(o)?.standsAs, "scheduled");
  });

  test("what its owner put off waits since that is over, and not before", () => {
    const week = { at: ago(24 * 14), until: ago(1) };
    assert.equal(place(of(1, { foundAt: ago(24 * 14), putOff: week }))?.workingDaysWaited, 0);
    assert.equal(waitsSince({ foundAt: ago(2), putOff: { at: ago(9), until: ago(5) } }, NOW), Date.parse(ago(2)));
    assert.equal(waitsSince({ foundAt: ago(9), putOff: { at: ago(8), until: null } }, NOW), Date.parse(ago(9)));
    assert.deepEqual([isPutOff({ putOff: null }, NOW), isPutOff({ putOff: { at: ago(1), until: null } }, NOW), isPutOff({ putOff: { at: ago(9), until: ago(0) } }, NOW), isPutOff({ putOff: { at: ago(9), until: ago(-1) } }, NOW)], [false, true, false, true]);
  });

  test("of no responsibility that is there any more, it stands nowhere", () => assert.equal(placed(of(1), undefined, WORKS, NOW), null));
  test("where nobody can read what its responsibility says, that says nothing of its place", () => {
    const p = placed(of(1), { document: { priority: "high" } as unknown as ResponsibilityDocument, problems: ["priority must be a whole number from 0 to 9"] }, WORKS, NOW);
    assert.deepEqual([p?.step, p?.points], ["found", 0]);
  });
});

const of = (n: number, over: Partial<Occurrence> = {}): Occurrence => ({ ...finding(n), id: `o${n}`, responsibilityId: "r", state: "READY", priority: null, putOff: null, approvalId: null, foundAt: ago(1), updatedAt: ago(1), ...over }) as Occurrence;
const readable = (d: ResponsibilityDocument) => ({ document: d, problems: [] });
const place = (o: Occurrence, d: Partial<ResponsibilityDocument> = {}) => placed(o, readable(document({ priority: 5, ...d })), WORKS, NOW);

describe("what orders what stands as the same", () => {
  const points = (o: Partial<Occurrence>, d: Partial<ResponsibilityDocument> = {}): number => (place(of(1, o), d)?.points ?? 0) - 50;

  test("its priority: a person's word on it before its responsibility's", () => {
    assert.deepEqual([place(of(1), { priority: 3 })?.points, place(of(1, { priority: 9 }), { priority: 3 })?.points, place(of(1, { priority: 0 }), { priority: 3 })?.points], [30, 90, 0]);
    assert.deepEqual(place(of(1, { priority: 9 }))?.why, ["priority 9, as you said (90)"]);
  });

  test("when it is due, as it stands today", () => {
    const due = (days: number, lookedAt = ago(1)): number => points({ facts: { dueInDays: days }, updatedAt: lookedAt });
    assert.deepEqual([due(8), due(7), due(3), due(1), due(0), due(-4)], [0, 5, 10, 10, 15, 15]);
    assert.equal(due(3, ago(24 * 3)), 15, "three days were left three days ago");
    assert.deepEqual(place(of(1, { facts: { dueInDays: -1 } }))?.why[1], "1 day late (15)");
  });

  test("how urgent its source calls it -- and never Orbit Web's own work, whose numbers mean something else", () => {
    assert.deepEqual([points({ facts: { priority: 1 } }), points({ facts: { priority: 2 } }), points({ facts: { priority: 3 } }), points({ facts: { severity: "1 - Critical" } }), points({ facts: { severity: "2 - High", priority: 4 } })], [10, 5, 0, 10, 5]);
    assert.equal(points({ subject: "orbit:mission:1", facts: { priority: 1 } }), 0);
    assert.equal(points({ facts: { severity: "12 monkeys" } }), 0);
  });

  test("somebody waits for it, its owner approved it, and how long it has been so", () => {
    assert.equal(points({ what: "github.review_requested" }), 10);
    assert.equal(points({ what: "condition" }, { trigger: { kind: "condition", condition: { kind: "review_waiting", hours: 24 }, everyMinutes: 60 } }), 10);
    assert.deepEqual([points({ approvalId: "p" }), points({ approvalId: "p", state: "WAITING_APPROVAL" })], [10, 0]);
    assert.deepEqual([points({ facts: { hours: 20 } }), points({ facts: { hours: 20 }, updatedAt: ago(5) }), points({ facts: { hours: 24 * 30 } })], [0, 1, 5]);
  });

  test("first its step, then its points, then what was found first -- and the same things always in the same order", () => {
    const them = [
      place(of(1, { facts: { dueInDays: 0 } })), place(of(2, { foundAt: ago(5) })), place(of(3, { foundAt: ago(4) })), place(of(5)), place(of(4)),
      place(of(6), { kind: "maintenance", priority: 9 }), place(of(7), { critical: true, priority: 0 }), place(of(8, { what: "time" }), { priority: 0 }),
    ].flatMap((p) => p ?? []);
    const ids = (of: typeof them) => inOrder(of).map((p) => p.o.id);
    assert.deepEqual(ids(them), ["o7", "o8", "o1", "o2", "o3", "o4", "o5", "o6"]);
    assert.deepEqual(ids([...them].reverse()), ids(them));
  });

  test("what came first says why", () => {
    const p = place(of(1, { facts: { dueInDays: 0 } }));
    assert.ok(p);
    assert.equal(cameFirst(p, 0, 0), "Nothing else its employee has to do goes before it.");
    assert.equal(cameFirst(p, 2, 1), "It goes before 2 other things its employee found: priority 5 (50), due today (15). 1 thing that would come first waits for something else.");
    const old = place(of(1, { foundAt: "2026-12-31T02:00:00.000Z" }));
    assert.ok(old);
    assert.equal(cameFirst(old, 0, 2), "Nothing else its employee has to do goes before it. It had waited for 2 working days. 2 things that would come first wait for something else.");
  });
});
