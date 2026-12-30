// WHICH REVIEW A RULE TAKES, AND WHEN (pure). A person's rules are asked in the order they were made, and the first that is
// about a review, may start work now and finds nothing in the way of it has its draft prepared. One version is prepared
// once, whichever rules are about it.
//
// How long a review has waited is counted from what is known: the moment its provider names, or else the one Orbit first saw
// it at. Nothing is counted from a guess.
import { PULL_REVIEW_LIVE, type ReviewOutlook, type ReviewTerms } from "@orbit-web/contracts";
import type { ReviewRequest } from "../../today/domain/review-request.js";
import { BASE_MOVED, CONDITIONS, WORK_ENDED, type Review } from "./review.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// One commit is often followed by another: a version is taken once it has been the last for this long.
export const SETTLE_MINUTES = 15;
// How often work on a version is begun that comes to nothing.
export const MAX_TRIES = 3;
const NAMED = 5;

export interface Outlook {
  outlook: ReviewOutlook;
  why: string;
}

const listed = (names: readonly string[]): string => `${names.slice(0, NAMED).join(", ")}${names.length > NAMED ? ` and ${names.length - NAMED} more` : ""}`;

// Why the rule is not about a review (null: it is).
export function notCovered(terms: ReviewTerms, r: Pick<ReviewRequest, "baseRef" | "draft" | "fork">, repositoryId: string | null): string | null {
  if (repositoryId === null) return "it is in no repository the company registered";
  if (!terms.repositoryIds.includes(repositoryId)) return "it is in a repository the rule does not name";
  if (r.fork && !terms.forks) return "it comes from a fork, which the rule leaves out";
  if (r.draft && !terms.drafts) return "its author still calls it a draft, which the rule leaves out";
  if (terms.baseBranches.length > 0 && (r.baseRef === null || !terms.baseBranches.includes(r.baseRef))) return `it goes into ${r.baseRef ?? "a branch that is not known"}, and the rule is about ${listed(terms.baseBranches)}`;
  return null;
}

const hours = (ms: number): string => {
  const [h, m] = [Math.floor(ms / HOUR), Math.floor((ms % HOUR) / MINUTE)];
  return h === 0 ? `${m} min` : m === 0 ? `${h} h` : `${h} h ${m} min`;
};
export const waitedFor = (r: Pick<ReviewRequest, "since">, now: number): number => Math.max(0, now - Date.parse(r.since.at));

// Why it is not prepared yet (null: it has waited long enough, and its version stands).
export function notYet(terms: Pick<ReviewTerms, "waitHours">, r: Pick<ReviewRequest, "since" | "headSha" | "headSince" | "baseRef">, now: number): string | null {
  const waited = waitedFor(r, now);
  if (waited < terms.waitHours * HOUR) return `it has waited ${hours(waited)} of ${terms.waitHours} h`;
  if (r.headSha === null) return "its last commit is not known yet";
  if (r.baseRef === null) return "the branch it goes into is not known yet";
  if (now - Date.parse(r.headSince) < SETTLE_MINUTES * MINUTE) return "its last commit is new to Orbit, and another may follow";
  return null;
}

export const waitedText = (r: Pick<ReviewRequest, "since">, now: number): string => `it has waited ${hours(waitedFor(r, now))}`;

// What stands in the way of a version because of what was made of it already. `draft`: one was written of it, which only has
// to be looked at again.
export type Before = { is: "nothing" } | { is: "draft"; review: Review } | ({ is: "known" } & Outlook);
const known = (outlook: ReviewOutlook, why: string): Before => ({ is: "known", outlook, why });

// `reviews`: all of the pull request. One that was let go says until when: at once, when it was for something that is asked
// about each time anyway; never, when nothing about this version will change it.
export function beforeOf(reviews: readonly Review[], r: Pick<ReviewRequest, "headSha" | "round">, rule: { id: string; revision: number }, now: number): Before {
  const live = reviews.find((v) => PULL_REVIEW_LIVE.includes(v.state));
  if (live !== undefined) return live.headSha === r.headSha ? known("done", "its draft is being prepared") : known("later", "the work on its version before ends first");
  const same = reviews.filter((v) => v.headSha === r.headSha);
  if (same.some((v) => v.state === "ready")) return known("done", "this version has its draft");
  const draft = same.find((v) => v.draftedAt !== null && v.code !== BASE_MOVED);
  if (draft !== undefined) return { is: "draft", review: draft };
  // Asked again, a review is a new one: what came to nothing the time before says nothing of it.
  const tried = same.filter((v) => v.round === r.round && v.draftedAt === null);
  const ended = tried.find((v) => v.state === "stopped" && v.code === WORK_ENDED);
  if (ended !== undefined) return known("never", clause(ended.reason));
  if (tried.filter((v) => v.missionId !== null).length >= MAX_TRIES) return known("never", `work on this version was begun ${MAX_TRIES} times and came to nothing`);
  const given = tried.filter((v) => v.state === "let_go");
  const closed = given.find((v) => v.againAt === null && (v.code !== CONDITIONS || (v.ruleId === rule.id && v.ruleRevision === rule.revision)));
  if (closed !== undefined) return known("never", clause(closed.reason));
  const later = given.find((v) => v.againAt !== null && Date.parse(v.againAt) > now);
  return later === undefined ? { is: "nothing" } : known("later", clause(later.reason));
}

// What a rule does with a review that is asked of the person now. `draft`: one of this version was written already.
export function outlookOf(rule: { id: string; revision: number; terms: ReviewTerms }, r: ReviewRequest, repositoryId: string | null, reviews: readonly Review[], now: number): Outlook & { draft: Review | null } {
  const say = (outlook: ReviewOutlook, why: string, draft: Review | null = null) => ({ outlook, why, draft });
  const no = notCovered(rule.terms, r, repositoryId);
  if (no !== null) return say("never", no);
  const before = beforeOf(reviews, r, rule, now);
  if (before.is === "known") return say(before.outlook, before.why);
  const wait = r.standing === "waits" ? notYet(rule.terms, r, now) : "its source has to be read again first";
  if (wait !== null) return say("later", wait);
  return say("prepare", waitedText(r, now), before.is === "draft" ? before.review : null);
}

// A sentence said after another.
const clause = (sentence: string | null): string => {
  const s = sentence ?? "";
  return `${s.charAt(0).toLowerCase()}${s.slice(1)}`.replace(/\.$/, "");
};
