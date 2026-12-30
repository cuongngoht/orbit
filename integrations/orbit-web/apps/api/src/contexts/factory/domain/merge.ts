// WHAT MAY BE MERGED (Factory domain, pure; ADR 0065 §15, ADR 0067 F8): the pull request that was opened for the work, at the
// very commit that was verified, onto the branch it was verified for, once every check its project requires passed on it.
// Whoever proposes a merge names what they mean by it; whether that may be is read of what Orbit Web keeps itself -- a list
// of checks the caller sends along is no list at all.
import type { FactoryDeliveryReviewView } from "@orbit-web/contracts";
import { checksInWords } from "./delivery-way.js";

const METHODS = ["squash", "merge", "rebase"];
const COMMIT = /^[0-9a-f]{40}$/;

export interface MergeInput {
  readonly prNumber: number;
  readonly expectedHeadSha: string;
  readonly baseBranch: string;
  readonly mergeMethod: string;
}

// What a proposal names, or what is wrong with it.
export function mergeOf(payload: Record<string, unknown>): MergeInput | { readonly wrong: string } {
  const { prNumber, expectedHeadSha, baseBranch, mergeMethod = "squash" } = payload;
  if (typeof prNumber !== "number" || !Number.isSafeInteger(prNumber) || prNumber < 1) return { wrong: "A merge names its pull request by its number (prNumber)." };
  if (typeof expectedHeadSha !== "string" || !COMMIT.test(expectedHeadSha)) return { wrong: "A merge names the commit it is of, all 40 characters of it (expectedHeadSha)." };
  if (typeof baseBranch !== "string" || baseBranch.trim() === "") return { wrong: "A merge names the branch it goes onto (baseBranch)." };
  if (typeof mergeMethod !== "string" || !METHODS.includes(mergeMethod)) return { wrong: `A merge is one of: ${METHODS.join(", ")} (mergeMethod).` };
  return { prNumber, expectedHeadSha, baseBranch: baseBranch.trim(), mergeMethod };
}

// Why it may not be, as the delivery stands (null: it may).
export function notToBeMerged(d: Pick<FactoryDeliveryReviewView, "pullRequest" | "checks">, providerTarget: string, merge: MergeInput): { readonly code: string; readonly why: string } | null {
  const { pullRequest: pr, checks } = d;
  if (pr.status !== "opened" || pr.state !== "open") return { code: "no_open_pull_request", why: "no pull request that was verified is open for this work" };
  if (pr.target !== providerTarget || pr.number !== merge.prNumber) return { code: "not_its_pull_request", why: `the pull request of this work is number ${pr.number} on ${pr.target}, not number ${merge.prNumber} on ${providerTarget}` };
  if (pr.headCommit !== merge.expectedHeadSha) return { code: "not_its_commit", why: `it was verified at ${(pr.headCommit ?? "").slice(0, 12)}, not at ${merge.expectedHeadSha.slice(0, 12)}` };
  if (pr.baseBranch !== merge.baseBranch) return { code: "not_its_base", why: `it was verified for ${pr.baseBranch}, not for ${merge.baseBranch}` };
  return checks.status === "passed" ? null : { code: "checks_not_passed", why: `its required checks did not pass: ${checksInWords(checks)}` };
}
