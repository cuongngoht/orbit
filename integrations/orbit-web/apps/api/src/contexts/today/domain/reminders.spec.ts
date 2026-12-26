import assert from "node:assert/strict";
import { test } from "node:test";
import type { TodayChange, TodayEventType, TodayPreferences } from "@orbit-web/contracts";
import { ofItem, ofOrbitWork, type Entry, type FoundItem } from "./entry.js";
import { orbitKey, type OrbitWork } from "./orbit-work.js";
import { planned, type KeptPlan } from "./plan.js";
import { suggestedPreferences } from "./preferences.js";
import { momentOf, placed } from "./ranking.js";
import { wantedReminders, type ReminderRules } from "./reminders.js";

const HCM = "Asia/Ho_Chi_Minh";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// Wednesday 6 January 2027, 10:00 in Ho Chi Minh City.
const NOW = Date.parse("2027-01-06T03:00:00Z");
const iso = (at: number): string => new Date(at).toISOString();
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const LONG_AGO = iso(NOW - 40 * DAY);
const P: TodayPreferences = suggestedPreferences(HCM);
const rules = (o: Partial<TodayPreferences> = {}, ownSince: string | null = LONG_AGO): ReminderRules => ({ preferences: { ...P, ...o }, ownSince });

const item = (o: Partial<FoundItem> = {}, round: Partial<FoundItem["round"]> = {}): FoundItem => ({
  id: id(1), provider: "azure_devops", kind: "work_item", label: "#1", title: "Item 1", url: "https://dev.azure.com/acme/shop/_workitems/edit/1", place: "acme/shop", itemType: "Bug", providerState: "Doing", draft: false, author: "lan", assignee: "ann",
  dueAt: null, dueFrom: null, unsure: false, checkedAt: iso(NOW), firstSeenAt: LONG_AGO, sources: [id(9)], mission: null, ...o, round: { number: 1, reason: "assigned", startedAt: LONG_AGO, basis: "provider", ended: null, ...round },
});
const review = (at: number, o: Partial<FoundItem> = {}, round: Partial<FoundItem["round"]> = {}): FoundItem => item({ kind: "pull_request", ...o }, { reason: "review_requested", startedAt: iso(at), ...round });
const own = (o: Partial<OrbitWork>): Entry[] =>
  ofOrbitWork([{ key: orbitKey("decision", id(5)), kind: "decision", type: "acceptance", title: "Review revision 1", reason: null, mission: null, assignmentId: null, turn: null, waiting: null, needs: [], since: LONG_AGO, dueAt: null, notice: false, settled: null, ...o }], HCM);
const plan = (o: Partial<KeptPlan>): KeptPlan => ({ round: 1, position: null, slot: null, snoozedUntil: null, waitingOn: null, version: 1, ...o });

function wanted(e: FoundItem | Entry[], r: ReminderRules = rules(), k?: KeptPlan, happened: TodayChange[] = [], now = NOW): [string, string, string][] {
  const entries = Array.isArray(e) ? e : [ofItem(e, HCM)];
  const list = placed(planned(entries, new Map(k === undefined ? [] : entries.map((x) => [x.view.key, k])), now), momentOf(r.preferences, now));
  return wantedReminders(list, new Map([[id(1), happened]]), r, now).map((w) => [w.kind, w.mark, w.dueAt]);
}

test("a time the person chose is told when it comes, also in the night and on a day off", () => {
  const until = "2027-01-09T19:00:00.000Z";
  assert.deepEqual(wanted(item(), rules(), plan({ snoozedUntil: until })), [["snooze", until, until]]);
  const slot = { start: iso(NOW + HOUR), end: iso(NOW + 2 * HOUR) };
  assert.deepEqual(wanted(item(), rules(), plan({ slot })), [["slot", slot.start, slot.start]]);
  assert.deepEqual(wanted(item(), rules(), plan({ slot }), [], NOW + 2 * HOUR), [], "a time set aside that is over");
  // Before the preferences were ever saved, and of somebody else's move.
  assert.deepEqual(wanted(own({ turn: { id: id(7), name: "Mai" } }), rules({}, null), plan({ round: 0, snoozedUntil: until })), [["snooze", until, until]]);
});

test("a time that came while the server was away is told late, up to a month", () => {
  const until = iso(NOW - 20 * DAY);
  assert.equal(wanted(item(), rules(), plan({ snoozedUntil: until })).length, 1);
  assert.deepEqual(wanted(item(), rules(), plan({ snoozedUntil: iso(NOW - 31 * DAY) })), []);
});

test("nothing is told of what is over; with reminders turned off, only a time the person chose", () => {
  const until = iso(NOW + HOUR);
  assert.deepEqual(wanted(item({ dueAt: "2027-01-08T17:00:00Z" }, { ended: { at: iso(NOW), how: "closed" } }), rules(), plan({ snoozedUntil: until })), []);
  assert.deepEqual(wanted(item({ dueAt: "2027-01-08T17:00:00Z" }), rules({ remindersOn: false }, null), plan({ snoozedUntil: until })), [["snooze", until, until]]);
  assert.deepEqual(wanted(item({ dueAt: "2027-01-08T17:00:00Z" }), rules({}, null)), [], "never saved: Orbit reminds of nothing by itself");
});

test("a day it is due is near a day before it begins, and past when it ends; both in the person's hours", () => {
  // Due on Saturday the 9th, as Azure Boards says a day (its midnight in Ho Chi Minh City).
  assert.deepEqual(wanted(item({ dueAt: "2027-01-08T17:00:00Z" })), [
    ["due_soon", "2027-01-09", "2027-01-08T00:30:00.000Z"], // Friday 07:30
    ["overdue", "2027-01-09", "2027-01-11T00:30:00.000Z"], // Monday 07:30
  ]);
  // Past it, only that is left to tell.
  assert.deepEqual(wanted(item({ dueAt: "2027-01-04T17:00:00Z" })), [["overdue", "2027-01-05", "2027-01-06T00:30:00.000Z"]]);
  // A moment is reached and past at once.
  assert.deepEqual(wanted(own({ type: "blocked", dueAt: "2027-01-07T03:00:00.000Z" }), rules({ dueSoonHours: 4 })), [
    ["due_soon", "2027-01-07T03:00:00.000Z", "2027-01-07T00:30:00.000Z"],
    ["overdue", "2027-01-07T03:00:00.000Z", "2027-01-07T03:00:00.000Z"],
  ]);
});

test("a due date is told of whatever was planned with the thing, and one that moved is another", () => {
  const off = plan({ snoozedUntil: iso(NOW + 10 * DAY) });
  assert.deepEqual(wanted(item({ dueAt: "2027-01-07T17:00:00Z" }), rules(), off).map((w) => w[0]), ["snooze", "due_soon", "overdue"]);
  assert.deepEqual(wanted(item({ dueAt: "2027-01-14T17:00:00Z" })).map((w) => w[1]), ["2027-01-15", "2027-01-15"]);
});

test("what was so before Orbit saw the thing, or before reminders were on, is no news", () => {
  const due = { dueAt: "2027-01-04T17:00:00Z" };
  assert.deepEqual(wanted(item({ ...due, firstSeenAt: iso(NOW - HOUR) })), [], "overdue already when it was found");
  assert.deepEqual(wanted(item(due), rules({}, iso(NOW - HOUR))), []);
  assert.deepEqual(wanted(review(NOW - 6 * HOUR, { firstSeenAt: iso(NOW - HOUR) })), []);
});

test("one of Orbit's own is not told a week late", () => {
  assert.deepEqual(wanted(item({ dueAt: "2026-12-29T17:00:00Z" })), [["overdue", "2026-12-30", "2026-12-31T00:30:00.000Z"]]);
  assert.deepEqual(wanted(item({ dueAt: "2026-12-28T17:00:00Z" })), []);
});

test("a review that waits as long as the person said, from the time its wait is known", () => {
  assert.deepEqual(wanted(review(NOW - HOUR)), [["review_wait", iso(NOW - HOUR), iso(NOW + 3 * HOUR)]]);
  assert.deepEqual(wanted(review(NOW - HOUR), rules({ reviewWaitHours: 10 })), [["review_wait", iso(NOW - HOUR), "2027-01-07T00:30:00.000Z"]], "at 19:00 it is quiet: the next morning");
  assert.deepEqual(wanted(review(NOW - HOUR, {}, { basis: "found" })), [], "nobody knows since when");
  assert.deepEqual(wanted(own({ since: iso(NOW - HOUR) })), [["review_wait", iso(NOW - HOUR), iso(NOW + 3 * HOUR)]], "a result the owner reviews");
  assert.deepEqual(wanted(own({ since: iso(NOW - HOUR), turn: { id: id(7), name: "Mai" } })), [], "a lead's review is the lead's");
  assert.deepEqual(wanted(item({}, { startedAt: iso(NOW - HOUR) })), [], "an issue is no review");
});

test("a review the person planned something with, or a team works on, is not forgotten", () => {
  const r = review(NOW - HOUR);
  for (const k of [plan({ snoozedUntil: iso(NOW - 1) }), plan({ slot: { start: iso(NOW - 2 * MINUTE), end: iso(NOW - MINUTE) } }), plan({ waitingOn: { who: "Cara", since: iso(NOW - MINUTE) } })]) assert.ok(!wanted(r, rules(), k).some(([kind]) => kind === "review_wait"));
  assert.equal(wanted(r, rules(), plan({ position: 1 })).length, 1, "pinned is not planned");
  assert.deepEqual(wanted({ ...r, mission: { id: id(3), title: "M", state: "open", purpose: "delegation" } }), []);
});

test("what changed and matters: a due date given or moved, theirs again, and what they wait for", () => {
  const e = (seq: number, type: TodayEventType, detail: TodayChange["detail"] = {}, o: Partial<TodayChange> = {}): TodayChange => ({ seq, round: 1, type, detail, at: iso(NOW - HOUR), ...o });
  const told = (h: TodayChange[], k?: KeptPlan, i = item()): string[] => wanted(i, rules(), k, h).map(([kind, mark]) => `${kind} ${mark}`);
  assert.deepEqual(told([e(1, "due", { from: null, to: "2027-02-01T17:00:00Z" })]), ["changed 1"]);
  assert.deepEqual(told([e(1, "due", { from: "2027-02-01T17:00:00Z", to: null })]), [], "a due date taken away presses nobody");
  assert.deepEqual(told([e(1, "title"), e(2, "state"), e(3, "head"), e(4, "found")]), []);
  assert.deepEqual(told([e(1, "round_started", {}, { round: 2 })], undefined, item({}, { number: 2 })), ["changed 1"]);
  const waits = plan({ waitingOn: { who: "Cara", since: iso(NOW - 2 * HOUR) } });
  assert.deepEqual(told([e(1, "title"), e(2, "head"), e(3, "state")], waits), ["changed 2"], "one reading is told once, by the first that matters");
  assert.deepEqual(told([e(2, "head"), e(5, "state", {}, { at: iso(NOW - 30 * MINUTE) })], waits), ["changed 2", "changed 5"]);
  assert.deepEqual(told([e(2, "head", {}, { at: iso(NOW - 3 * HOUR) })], waits), [], "before they began to wait");
});

test("a reminder is the same one however often it is worked out", () => {
  const i = review(NOW - HOUR, { dueAt: "2027-01-08T17:00:00Z" });
  assert.deepEqual(wanted(i), wanted(i));
  // Its moment moves with the preferences; what it marks does not.
  assert.deepEqual(wanted(i).map((w) => w[1]), wanted(i, rules({ reviewWaitHours: 8, dueSoonHours: 2 })).map((w) => w[1]));
});
