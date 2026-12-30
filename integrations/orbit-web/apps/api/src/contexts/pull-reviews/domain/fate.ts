// WHAT BECOMES OF A REVIEW AS THINGS ARE NOW (pure). It is about one version of one pull request, asked of one person, and
// prepared because a rule of theirs says so: whatever of that is no longer so ends it. Two kinds of it end it differently.
//
//   What makes the draft itself idle -- the pull request moved on, was closed, is not asked of the person any more -- ends a
//   review wherever it stands, one whose draft is ready too.
//   What only says that Orbit may not go on -- the rule was switched off, its grant taken back, the repository closed to
//   whoever works on it -- ends work that goes on. A draft that is ready was made while it was allowed: it stays.
//
// What nobody can tell now (a source that was not read lately, a sign-in to renew) ends nothing, and publishes nothing.
import type { AutomationGrantState, EventSourceState, MissionState, MissionTemplateState, ReviewTerms, TodayRoundEnding, TriggerRuleState } from "@orbit-web/contracts";
import type { ReviewRequest } from "../../today/domain/review-request.js";
import { BASE_MOVED, HEAD_MOVED, WORK_ENDED, type Review, type Why } from "./review.js";
import { notCovered } from "./take.js";

// The rule that has a review prepared, and all that such a rule stands on, as they are now.
export interface RuleNow {
  state: TriggerRuleState;
  source: EventSourceState;
  grant: AutomationGrantState;
  template: MissionTemplateState;
  // Null: it is not about reviews any more.
  terms: ReviewTerms | null;
}

export interface Around {
  // Null: Today keeps nothing of it.
  request: ReviewRequest | null;
  rule: RuleNow;
  // Null: no work was begun. Once it is over, nothing goes on that could be forbidden to go on.
  mission: MissionState | null;
  // Why whoever works on it may not read the repository any more (null: they may, or it was not asked).
  barred: string | null;
}

export type Fate =
  | { is: "stands" }
  // It cannot be told now whether it does.
  | { is: "waits"; why: Why }
  | { is: "ends"; as: "outdated" | "stopped" | "let_go"; why: Why };

const ENDED: Partial<Record<TodayRoundEnding, string>> = {
  closed: "The pull request was closed.",
  request_withdrawn: "The review is not asked of you any more.",
  reviewed: "You reviewed it.",
  moved: "The pull request is somewhere else now.",
};

function idle(r: Review, a: Around): Why | null {
  const q = a.request;
  if (q === null || q.standing === "gone") return { code: "connection_ended", words: "Orbit Today does not follow it any more: its connection ended, or its place is not watched." };
  if (q.standing === "over") return { code: q.ending ?? "closed", words: ENDED[q.ending ?? "closed"] ?? "It does not wait for you any more." };
  if (q.headSha !== null && q.headSha !== r.headSha) return { code: HEAD_MOVED, words: "The pull request has new commits: this is about the version before." };
  return null;
}

function forbidden(r: Review, a: Around): Why | null {
  const { rule, request: q } = a;
  if (q?.standing === "barred") return { code: "access_lost", words: "Your sign-in may not read the pull request any more." };
  if (rule.state !== "enabled") return { code: `rule_${rule.state}`, words: `The rule that asked for it is ${rule.state === "retired" ? "retired" : "switched off"}.` };
  if (rule.source !== "active") return { code: `source_${rule.source}`, words: `The event source of its rule is ${rule.source}.` };
  if (rule.grant !== "active") return { code: `automation_grant_${rule.grant}`, words: `The automation grant of its rule is ${rule.grant}.` };
  if (rule.template !== "active") return { code: "template_retired", words: "The mission template of its rule is retired." };
  if (rule.terms === null || (a.mission === "open" && r.commands && !rule.terms.commands)) return { code: "rule_changed", words: "Its rule changed, and does not let this work go on." };
  const left = q === null ? null : notCovered(rule.terms, { ...q, fork: r.fork }, r.repositoryId);
  if (left !== null) return { code: "not_covered", words: `Its rule is not about it any more: ${left}.` };
  return a.barred === null ? null : { code: "repository_not_readable", words: a.barred };
}

// How a review ends: one no work was begun for is let go; a draft that was written stays, as one of a version before.
export function endingAs(r: Pick<Review, "missionId" | "draftedAt">, code: string): "outdated" | "stopped" | "let_go" {
  if (r.missionId === null) return "let_go";
  return [HEAD_MOVED, BASE_MOVED].includes(code) && r.draftedAt !== null ? "outdated" : "stopped";
}

export function fateOf(r: Review, a: Around): Fate {
  const end = (why: Why): Fate => ({ is: "ends", as: endingAs(r, why.code), why });
  const over = idle(r, a);
  if (over !== null) return end(over);
  if (r.state === "ready") return { is: "stands" };
  const no = forbidden(r, a);
  if (no !== null) return end(no);
  if (r.state === "working" && a.mission !== "open") return end({ code: WORK_ENDED, words: "The work on it ended, and no draft came of it." });
  if (a.request?.standing === "hidden") return { is: "waits", why: { code: "not_verified", words: "Orbit cannot tell now whether the pull request still waits for you: its source has to be read again." } };
  return { is: "stands" };
}
