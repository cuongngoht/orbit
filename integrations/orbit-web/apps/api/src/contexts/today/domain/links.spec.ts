import assert from "node:assert/strict";
import { test } from "node:test";
import type { MissionState, RequirementState, TodayChange, TodayEventType, TodayTalk } from "@orbit-web/contracts";
import { asksAgain, foldedChanges, goesOn, linkView, namesOf, type Made } from "./links.js";

const e = (seq: number, type: TodayEventType, detail: TodayChange["detail"] = {}): TodayChange => ({ seq, round: 1, type, detail, at: "2026-12-28T01:00:00.000Z" });
const mission = (state: MissionState): Made & { knownMessageAt: null } => ({ mission: { state }, requirement: null, followed: false, knownMessageAt: null });
const requirement = (state: RequirementState): Made => ({ mission: null, requirement: { state }, followed: false });

test("each kind of change is told once, from what it was to what it is, and one that was taken back is none", () => {
  const folded = foldedChanges([e(1, "title", { from: "A", to: "B" }), e(2, "due", { from: null, to: "2027-01-01T00:00:00Z" }), e(3, "title", { from: "B", to: "C" }), e(4, "due", { from: "2027-01-01T00:00:00Z", to: null }), e(5, "round_ended", { reason: "closed" })]);
  assert.deepEqual(folded.map((c) => [c.seq, c.type, c.detail]), [[3, "title", { from: "A", to: "C" }], [5, "round_ended", { reason: "closed" }]]);
  assert.deepEqual(foldedChanges([]), []);
});

test("work goes on while its mission is open, or before there is one while its requirement stands", () => {
  assert.deepEqual((["open", "completed", "cancelled", "failed"] as const).map((s) => goesOn(mission(s))), [true, false, false, false]);
  assert.deepEqual((["draft", "accepted", "superseded", "rejected"] as const).map((s) => goesOn(requirement(s))), [true, true, false, false]);
  assert.equal(goesOn({ ...mission("open"), followed: true }), false, "another took its place");
  assert.equal(goesOn({ mission: { state: "completed" }, requirement: { state: "accepted" }, followed: false }), false, "what a requirement became counts, once it became something");
});

test("the person looks at it again when what the work is about changed, and not when it only moved", () => {
  for (const type of ["title", "due", "base", "head", "round_ended"] as const) assert.equal(asksAgain(mission("open"), [e(1, type)], null), true, type);
  for (const type of ["state", "assignee", "draft", "round_started"] as const) assert.equal(asksAgain(mission("open"), [e(1, type)], null), false, type);
  assert.equal(asksAgain(mission("completed"), [e(1, "title")], null), false, "nothing goes on any more");
});

test("somebody wrote since what was chosen of a conversation was given: it asks until the person caught up", () => {
  const [nine, ten, eleven] = ["2026-12-28T09:00:00.000Z", "2026-12-28T10:00:00.000Z", "2026-12-28T11:00:00.000Z"] as const;
  const waiting = (messages: number, lastAt: string | null): TodayTalk => ({ type: "group", account: null, messages, lastAt, excerpt: null, mention: false });
  const asks = (knownMessageAt: string | null, talk: TodayTalk): boolean => asksAgain({ ...mission("open"), knownMessageAt }, [e(1, "round_ended"), e(2, "message")], talk);
  assert.equal(asks(ten, waiting(3, ten)), false, "nothing was written since");
  assert.equal(asks(ten, waiting(4, eleven)), true, "somebody wrote since, also when what waited before still does");
  assert.equal(asks(ten, waiting(0, null)), false, "the person caught up with it");
  assert.equal(asks(ten, waiting(1, nine)), false, "what was written last was taken back");
  assert.equal(asks(null, waiting(1, nine)), true, "nothing waited when it was made of it");
  assert.equal(asksAgain({ ...mission("completed"), knownMessageAt: null }, [], waiting(1, nine)), false, "nothing goes on any more");
});

test("a link is shown with what became of its item since its person last looked, a date as the day it is", () => {
  const link = { ...mission("open"), id: "l", knownSeq: 2 };
  const view = linkView(link, [e(1, "title", { from: "A", to: "B" }), e(2, "title", { from: "B", to: "C" }), e(3, "due", { from: null, to: "2026-12-28T17:00:00.000Z" })], { provider: "azure_devops", talk: null }, "Asia/Ho_Chi_Minh");
  assert.deepEqual([view.changes.map((c) => [c.type, c.detail]), view.asks], [[["due", { from: null, to: "2026-12-29" }]], true]);
  assert.deepEqual(Object.keys(view).filter((k) => k.startsWith("known")), [], "what was known stays here");
});

test("an item is named by its page, and at GitHub by its number behind the repository's name", () => {
  assert.deepEqual(namesOf({ provider: "github", url: "https://github.com/acme/app/issues/7", place: "acme/app", label: "#7" }), ["https://github.com/acme/app/issues/7", "acme/app#7"]);
  assert.deepEqual(namesOf({ provider: "azure_devops", url: "https://dev.azure.com/acme/Orders/_workitems/edit/7", place: "acme/Orders", label: "#7" }), ["https://dev.azure.com/acme/Orders/_workitems/edit/7"]);
  assert.deepEqual(namesOf({ provider: "github", url: "", place: "", label: "#7" }), [], "nothing names nothing");
});
