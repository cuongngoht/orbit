import assert from "node:assert/strict";
import { test } from "node:test";
import { checkReviewTerms, checkTriggerRuleDocument, type ReviewTerms } from "./automation.js";
import { checkReviewDraft, checkSavePullReviewText, checkSaveReviewRule, PULL_REVIEW_LIMITS, reviewText, type HeldDraft, type RanCommand } from "./pull-reviews.js";
import type { Checked } from "./validate.js";

const A = "3f2a1c04-0000-4000-8000-000000000001";
const B = "3f2a1c04-0000-4000-8000-000000000002";
const run = { cpuMillis: 1000, memoryMiB: 2048, timeoutMinutes: 30 };
const terms = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ repositoryIds: [A], waitHours: 4, baseBranches: [], drafts: false, forks: false, commands: false, run, ...over });
const errorsOf = <T>(c: Checked<T>): string[] => (c.ok ? [] : c.errors);
const valueOf = <T>(c: Checked<T>): T => {
  assert.ok(c.ok, errorsOf(c).join("; "));
  return c.value;
};

test("which reviews a rule is about is said whole, and in one form", () => {
  const t = valueOf<ReviewTerms>(checkReviewTerms(terms({ repositoryIds: [B, A, B], baseBranches: ["release/2", "main", "main"], forks: true })));
  assert.deepEqual(t, { repositoryIds: [A, B], waitHours: 4, baseBranches: ["main", "release/2"], drafts: false, forks: true, commands: false, run });
  // What is not said is the careful answer.
  const { baseBranches: _b, drafts: _d, forks: _f, commands: _c, ...least } = terms();
  assert.deepEqual(valueOf(checkReviewTerms(least)), { repositoryIds: [A], waitHours: 4, baseBranches: [], drafts: false, forks: false, commands: false, run });
  for (const [change, says] of [
    [{ repositoryIds: [] }, /repositoryIds/],
    [{ repositoryIds: ["acme/tools"] }, /repositoryIds/],
    [{ waitHours: 0 }, /waitHours must be 1-336/],
    [{ waitHours: 1.5 }, /waitHours/],
    [{ baseBranches: ["--upload-pack=x"] }, /baseBranches/],
    [{ commands: "yes" }, /commands must be true or false/],
    [{ run: { ...run, timeoutMinutes: 481 } }, /timeoutMinutes must be 5-480/],
    [{ run: { ...run, cpuMillis: 10 } }, /cpuMillis/],
    [{ run: undefined }, /memoryMiB/],
    [{ post: true }, /post is not a field/],
  ] as const) assert.match(errorsOf(checkReviewTerms(terms(change))).join("; "), says);
});

test("a rule about reviews takes that one event, and only such a rule takes it", () => {
  const document = (over: Record<string, unknown>): Record<string, unknown> => ({ sourceId: A, eventTypes: ["ReviewWaiting"], conditions: { all: [] }, templateId: A, templateRevision: 1, input: {}, grantId: A, cooldownSeconds: 0, review: terms(), ...over });
  assert.equal(valueOf(checkTriggerRuleDocument(document({}))).review?.waitHours, 4);
  assert.equal(valueOf(checkTriggerRuleDocument(document({ eventTypes: ["MissionCompleted"], review: undefined }))).review, null);
  assert.match(errorsOf(checkTriggerRuleDocument(document({ review: null }))).join(), /must say which reviews/);
  assert.match(errorsOf(checkTriggerRuleDocument(document({ eventTypes: ["MissionCompleted", "ReviewWaiting"] }))).join(), /and nothing else/);
  assert.match(errorsOf(checkTriggerRuleDocument(document({ eventTypes: ["pull_request"] }))).join(), /and nothing else/);
  assert.match(errorsOf(checkTriggerRuleDocument(document({ review: terms({ waitHours: 0 }) }))).join(), /document\.review\.waitHours/);
});

const finding = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ severity: "major", area: "behaviour", file: "src/sum.ts", side: "new", line: 3, title: "It subtracts", evidence: "a - b", effect: "Every sum is wrong", fix: "a + b", test: "sum(2, 3) is 5", ...over });

test("a draft is held to its shape, and an answer without a finding is one", () => {
  assert.deepEqual(valueOf(checkReviewDraft({ summary: "Nothing to change.", findings: [] })), { summary: "Nothing to change.", findings: [], read: [], unverified: [] });
  const d = valueOf(checkReviewDraft({ summary: "One.", findings: [{ ...finding(), extra: 1 }], read: ["src/sum.ts"], unverified: ["the tests: no command may run here"] }));
  assert.deepEqual(d.findings, [finding()]);
  for (const [draft, says] of [
    [[], /JSON object/],
    [{ findings: [] }, /summary/],
    [{ summary: "x" }, /findings must be a list/],
    [{ summary: "x", findings: [finding({ severity: "critical" })] }, /findings\[0\]\.severity must be one of blocker, major, minor, note/],
    [{ summary: "x", findings: [finding(), finding({ line: "3" })] }, /findings\[1\]\.line/],
    [{ summary: "x", findings: [finding({ test: " " })] }, /findings\[0\]\.test/],
    [{ summary: "x", findings: ["a"] }, /findings\[0\]\.file/],
    [{ summary: "x", findings: Array.from({ length: PULL_REVIEW_LIMITS.findings + 1 }, () => finding()) }, /at most 50/],
    [{ summary: "x", findings: [], read: "all" }, /read must be a list/],
  ] as const) assert.match(errorsOf(checkReviewDraft(draft)).join("; "), says);
});

test("the draft as one text names the line, what ran and what was only read", () => {
  const draft: HeldDraft = { summary: "One thing.", findings: [{ ...(finding() as unknown as HeldDraft["findings"][number]), code: "  return a - b; // `x`" }], read: ["src/sum.ts"], unverified: ["the deployment"] };
  const ran: RanCommand[] = [
    { at: "2026-11-20T09:00:00.000Z", command: "npm test\n--silent", exitCode: 1, timedOut: false, seconds: 4 },
    { at: "2026-11-20T09:01:00.000Z", command: "npm run slow", exitCode: null, timedOut: true, seconds: 600 },
  ];
  assert.equal(
    reviewText(draft, ran),
    [
      "One thing.",
      "### major: It subtracts",
      "`src/sum.ts:3` · behaviour",
      "`` return a - b; // `x` ``",
      "a - b",
      "**Effect:** Every sum is wrong",
      "**Suggested fix:** a + b",
      "**Test that would hold it:** sum(2, 3) is 5",
      "**Commands that ran**\n- `npm test --silent`: ended with 1\n- `npm run slow`: stopped after its time",
      "**Only read, not run**\n- src/sum.ts",
      "**Not verified**\n- the deployment",
    ].join("\n\n"),
  );
  assert.equal(reviewText({ summary: "Fine.", findings: [], read: [], unverified: [] }, []), "Fine.\n\nNo finding.");
});

test("a rule about reviews is written as one thing", () => {
  const body = { name: "  Reviews   that wait ", departmentId: A, employeeId: null, review: terms(), limits: { missionsPerDay: 5, openMissions: 2 } };
  assert.deepEqual(valueOf(checkSaveReviewRule(body)), { name: "Reviews that wait", departmentId: A, employeeId: null, review: valueOf(checkReviewTerms(terms())), limits: { missionsPerHour: null, missionsPerDay: 5, openMissions: 2 } });
  assert.equal(valueOf(checkSaveReviewRule({ ...body, expiresInDays: null })).expiresInDays, null);
  assert.match(errorsOf(checkSaveReviewRule({ ...body, limits: { openMissions: 0 }, expiresInDays: 0, name: "", post: true })).join("; "), /post is not a field.*name must.*limits\.openMissions must be.*expiresInDays must/);
});

test("the person's own text is theirs, or none", () => {
  assert.deepEqual(valueOf(checkSavePullReviewText({ text: null })), { text: null });
  assert.deepEqual(valueOf(checkSavePullReviewText({ text: "Two lines\nof it" })), { text: "Two lines\nof it" });
  assert.match(errorsOf(checkSavePullReviewText({ text: "" })).join(), /or null/);
  assert.match(errorsOf(checkSavePullReviewText({ text: "x".repeat(PULL_REVIEW_LIMITS.own + 1) })).join(), /1-60000/);
});
