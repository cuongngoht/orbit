import type { ActivityEntryView } from "@orbit-web/contracts";
import { describe, expect, test } from "vitest";
import { t } from "../../i18n";
import { activityEntry, activityTrouble } from "../../testing/activityFixtures";
import { askedText, entryName, howText, openText, placeHref, remedyText, spanText } from "./words";

const none: Partial<ActivityEntryView> = { provider: null, parts: null, requests: null, beganAt: null, endedAt: null };

describe("what one line of the log is about", () => {
  test.each<[string, Partial<ActivityEntryView>]>([
    ["Azure DevOps, ann@fabrikam.example", { provider: "azure_devops", name: "ann@fabrikam.example" }],
    ["Briefing of Nov 26, 2026", { ...none, kind: "briefing", name: "2026-11-26", detail: null }],
    ["Plan of Nov 26, 2026", { ...none, kind: "plan", name: "2026-11-26", detail: "person" }],
    ["Reminder: Review waits", { ...none, kind: "reminder", name: null, detail: "review_wait" }],
    ["Reminder", { ...none, kind: "reminder", name: null, detail: "a kind of a later version" }],
    ["Rule: Answer Lan", { ...none, kind: "event", name: "Answer Lan" }],
    ["Review draft: acme/one #12", { ...none, kind: "review", name: "acme/one #12" }],
    ["Branch sent to acme/tools", { ...none, kind: "step", name: "acme/tools", detail: "branch" }],
    ["Pull request opened in acme/tools", { ...none, kind: "step", name: "acme/tools", detail: "pull_request" }],
    ["Staging deployment: eu", { ...none, kind: "step", name: "eu", detail: "staging_deploy" }],
    ["Email from ann@acme.example", { ...none, kind: "mail", name: "ann@acme.example", detail: "reply" }],
    ["Teams message from ann@contoso.example", { ...none, kind: "message", name: "ann@contoso.example" }],
    ["Result to Billing", { ...none, kind: "result", name: "Billing", detail: "webhook" }],
    ["Result with no destination", { ...none, kind: "result", name: null, detail: "external" }],
  ])("%s", (said, over) => expect(entryName(activityEntry(over), t)).toBe(said));

  test("why it was done is said of what has a reason of its own", () => {
    expect([activityEntry({ detail: "webhook" }), activityEntry({ ...none, kind: "plan", detail: "again" }), activityEntry({ ...none, kind: "result", detail: "webhook" }), activityEntry({ detail: "toString" })].map((e) => askedText(e, t))).toEqual(["Read because something was announced there", "Asked for again by Orbit", null, null]);
  });

  test("how it went: what it waited and took, how often it was tried, and what it asked for", () => {
    const at = (s: number): string => new Date(Date.parse("2026-11-26T02:30:00.000Z") + s * 1000).toISOString();
    expect(howText(activityEntry({ askedAt: at(0), beganAt: at(240), endedAt: at(240.4), tries: 3, parts: { done: 4, all: 5 }, requests: { made: 9, again: 2 } }), t)).toEqual(["4 of 5 read", "Waited 4 minutes", "Took less than a second", "Tried 3 times", "9 requests, 2 of them again"]);
    expect(howText(activityEntry({ askedAt: at(0), beganAt: at(0.3), endedAt: null, tries: 1, parts: null, requests: { made: 1, again: 0 } }), t)).toEqual(["1 request"]);
    expect(howText(activityEntry({ ...none, askedAt: at(0), tries: 0 }), t)).toEqual([]);
  });

  test.each([
    [400, "less than a second"],
    [1_000, "1 second"],
    [90_000, "90 seconds"],
    [150_000, "2 minutes"],
    [90 * 60_000, "90 minutes"],
    [30 * 3_600_000, "30 hours"],
    [3 * 86_400_000, "3 days"],
  ])("%d ms are %s", (ms, said) => expect(spanText(ms, t)).toBe(said));
});

describe("where a thing is dealt with", () => {
  test("one of them by its own page, or the page of all of them", () => {
    const at = (page: Parameters<typeof placeHref>[0]["page"], id: string | null = null): string[] => [openText({ page, id }, t), placeHref({ page, id })];
    expect(at("today_item", "item:1")).toEqual(["Open it in Orbit Today", "#/office/today/item%3A1"]);
    expect(at("briefing", "2026-11-26")).toEqual(["Open the briefing", "#/office/today/briefing%3A2026-11-26"]);
    expect(at("plan", "p1")).toEqual(["Open the plan", "#/office/today/plan%3Ap1"]);
    expect(at("plan")).toEqual(["Open Orbit Today", "#/office/today"]);
    expect(at("source", "s1")).toEqual(["Open the event source", "#/office/automation/sources/s1"]);
    expect(at("template", "t1")).toEqual(["Open the mission template", "#/office/automation/templates/t1"]);
    expect(at("grant")).toEqual(["Open Grants", "#/office/automation/grants"]);
    expect(at("needs_me")).toEqual(["Open Needs me", "#/office/inbox"]);
    expect(at("factory")).toEqual(["Open the Software Factory", "#/office/company/integrations"]);
  });

  test("what its person does is said unless there is nothing to do, or it is done right there", () => {
    const of = (remedy: Parameters<typeof remedyText>[0]["remedy"], again: Parameters<typeof remedyText>[0]["again"] = null): string | null => remedyText(activityTrouble({ remedy, again }), t);
    expect([of("wait"), of("again", { kind: "job", jobId: "j" }), of("again"), of("settle"), of("confirm")]).toEqual([null, null, "Ask for it again.", "Look there, and say what became of it.", "Say whether it is still to be watched."]);
  });
});
