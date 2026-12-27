// Reviews prepared for a person as the owner's pages read them (0.9.0, F7): what a rule about them can name, the rule and what
// it would do now, and the draft of one -- of version `a…` of acme/app's pull request #34, which waits on Orbit Today too.
import type { HeldDraft, HeldFinding, PullReviewView, ReviewRuleChoices, ReviewRulePreview, ReviewRuleView, ReviewRuleWaiting, ReviewTerms, TriggerRuleView } from "@orbit-web/contracts";
import { AUTO_GRANT, automationGrant, ruleDocument, triggerRule } from "./automationFixtures";
import { DEPT_ACCOUNTING, DEPT_LEGAL, EMP_ANA, EMP_LAN, EMP_MAI, REPO_APP, REPO_DOCS } from "./officeFixtures";
import { ITEM_ISSUE, ITEM_REVIEW, TODAY_NOW } from "./todayFixtures";

export const RULE_REVIEWS = "7a000000-0000-4000-8000-000000000003";
export const SOURCE_REVIEWS = "5e000000-0000-4000-8000-000000000004";
export const REVIEW = "9e000000-0000-4000-8000-000000000001";
export const REVIEW_BEFORE = "9e000000-0000-4000-8000-000000000002";
export const REVIEW_MISSION = "a1000000-0000-4000-8000-0000000000f7";
export const HEAD = "a".repeat(40);

export const reviewTerms = (over: Partial<ReviewTerms> = {}): ReviewTerms => ({
  repositoryIds: [REPO_APP],
  waitHours: 4,
  baseBranches: [],
  drafts: false,
  forks: false,
  commands: false,
  run: { cpuMillis: 1000, memoryMiB: 2048, timeoutMinutes: 30 },
  ...over,
});

export const reviewRule = (over: Partial<TriggerRuleView> = {}, terms: Partial<ReviewTerms> = {}): TriggerRuleView =>
  triggerRule({
    id: RULE_REVIEWS,
    name: "Reviews that wait for me",
    description: "",
    state: "disabled",
    lastStartedAt: null,
    document: ruleDocument({ sourceId: SOURCE_REVIEWS, eventTypes: ["ReviewWaiting"], conditions: { all: [] }, input: { repository: { from: "repository" }, label: { from: "label" } }, review: reviewTerms(terms) }),
    ...over,
  });

const LIMITS = { missionsPerHour: 2, missionsPerDay: 8, openMissions: 3 };

export const reviewRuleView = (over: Partial<ReviewRuleView> = {}): ReviewRuleView => ({
  rule: reviewRule(),
  departmentId: DEPT_ACCOUNTING,
  employeeId: null,
  limits: LIMITS,
  grant: { state: "active", expiresAt: "2027-02-18T09:00:00.000Z" },
  ...over,
});

export const reviewGrant = () => automationGrant({ id: AUTO_GRANT, name: "Reviews that wait for me", scope: { ...automationGrant().scope, sourceIds: [SOURCE_REVIEWS], limits: LIMITS } });

// Mai leads the first department and may read both repositories; the second may read one, and nobody runs it now.
export const reviewChoices = (over: Partial<ReviewRuleChoices> = {}): ReviewRuleChoices => ({
  repositories: [
    { id: REPO_APP, fullName: "acme/app", watched: true },
    { id: REPO_DOCS, fullName: "acme/docs", watched: false },
  ],
  departments: [
    {
      id: DEPT_ACCOUNTING,
      name: "Engineering",
      manager: "Mai",
      closed: null,
      people: [
        { id: EMP_MAI, name: "Mai", title: "Engineering lead" },
        { id: EMP_LAN, name: "Lan", title: "" },
      ],
      reads: [REPO_APP, REPO_DOCS],
    },
    { id: DEPT_LEGAL, name: "Legal", manager: null, closed: { code: "no_manager", message: "Legal has no manager." }, people: [{ id: EMP_ANA, name: "Ana", title: "Counsel" }], reads: [] },
  ],
  asOf: TODAY_NOW,
  ...over,
});

export const reviewWaiting = (over: Partial<ReviewRuleWaiting> = {}): ReviewRuleWaiting => ({
  key: ITEM_REVIEW,
  label: "#34",
  title: "Rework the cache",
  place: "acme/app",
  since: { at: "2026-11-20T04:30:00.000Z", basis: "provider" },
  outlook: "prepare",
  why: "it has waited 5 h",
  ...over,
});

export const reviewPreview = (over: Partial<ReviewRulePreview> = {}): ReviewRulePreview => ({
  problems: [],
  waiting: [reviewWaiting(), reviewWaiting({ key: ITEM_ISSUE, label: "#35", title: "Name the keys", since: { at: "2026-11-20T08:30:00.000Z", basis: "observed" }, outlook: "later", why: "it has waited 1 h of 4 h" })],
  more: 0,
  asOf: TODAY_NOW,
  ...over,
});

// ---- the draft of one ------------------------------------------------------------------------------------------------------

export const heldFinding = (over: Partial<HeldFinding> = {}): HeldFinding => ({
  severity: "major",
  area: "behaviour",
  file: "src/cache.ts",
  side: "new",
  line: 12,
  title: "An entry never expires",
  evidence: "The comparison went from < to <=.",
  effect: "A stale price is shown.",
  fix: "Compare with < again.",
  test: "Read an entry at its very last moment.",
  code: "  if (entry.until <= now) return entry;",
  ...over,
});

export const heldDraft = (over: Partial<HeldDraft> = {}): HeldDraft => ({
  summary: "The cache is reworked. One entry too many is kept.",
  findings: [heldFinding()],
  read: ["The migration was only read."],
  unverified: ["Whether the old clients still read the new keys."],
  ...over,
});

export const pullReview = (over: Partial<PullReviewView> = {}): PullReviewView => ({
  id: REVIEW,
  key: ITEM_REVIEW,
  provider: "github",
  repository: "acme/app",
  label: "#34",
  baseRef: "main",
  mergeBase: "b".repeat(40),
  headSha: HEAD,
  state: "ready",
  reason: null,
  rule: { id: RULE_REVIEWS, name: "Reviews that wait for me" },
  mission: { id: REVIEW_MISSION, title: "Review of #34 of acme/app (aaaaaaaa)", state: "open" },
  change: { files: 3, additions: 40, deletions: 12, commits: 2 },
  commands: false,
  ran: [],
  draft: heldDraft(),
  draftedAt: "2026-11-20T09:00:00.000Z",
  own: null,
  createdAt: "2026-11-20T08:30:00.000Z",
  updatedAt: "2026-11-20T09:00:00.000Z",
  version: 6,
  ...over,
});

// One under way: nothing was handed in.
export const pullReviewLive = (state: "preparing" | "asked" | "working", over: Partial<PullReviewView> = {}): PullReviewView =>
  pullReview({ state, draft: null, draftedAt: null, ...(state === "working" ? {} : { mission: null }), ...(state === "preparing" ? { mergeBase: null, change: null } : {}), ...over });
