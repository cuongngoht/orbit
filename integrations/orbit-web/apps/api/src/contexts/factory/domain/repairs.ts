// HOW OFTEN A DELIVERY IS MENDED BY ITSELF (Factory domain, pure; 0.9.1, ADR 0069). Its engineer reads what a check turned
// down, mends that, has it verified and proposes it in a pull request of its own -- but not for ever. What counts are the
// pull requests that were opened in one repository since its owner last sent the work back, and since the last one that
// passed its checks or was merged: each after the first was to mend the one before, whether or not anybody waited to see
// what that one came to.
//
// IT ENDS after so many that were to mend it -- and sooner where the last two failed in the very same way: whoever mends
// something and sees it fail as it did has not found what is wrong. From there on its owner has the word, and what was
// opened stays as it is.
import type { FactoryRepairsView, ProjectRequiredWorkflow } from "@orbit-web/contracts";
import { checksOf, type CheckRun, type FollowedPullRequest } from "./checks.js";
import { DEFAULT_MAX_REPAIRS } from "./workflow.js";

// A pull request of the work's, as far as this goes.
export interface TriedDelivery extends FollowedPullRequest {
  readonly repositoryId: string;
  readonly runs: readonly CheckRun[];
  // Its owner has not sent the work back since the attempt that proposed it.
  readonly sinceTheirWord: boolean;
}

// One that failed: the marks of what went wrong in it (null: nobody can say of every check whether it is the same another
// time), and what it said.
interface Failed {
  readonly marks: string | null;
  readonly words: string | null;
}

interface Came {
  readonly through: boolean;
  readonly failed: Failed | null;
}

// What one came to, whatever became of it since: one that was closed, or whose branch moved, was opened all the same.
function cameOf(p: TriedDelivery, asked: readonly ProjectRequiredWorkflow[]): Came {
  const { required } = checksOf({ deliveryTarget: "PR_VERIFIED", pull: p, required: asked, runs: p.runs });
  const down = required.filter((c) => c.state === "failed");
  const marks = down.map((c) => p.runs.find((r) => r.workflowId === c.workflowId && r.runNumber === c.runNumber && r.attempt === c.attempt)?.failure?.mark ?? null);
  return {
    through: p.state === "merged" || required.every((c) => c.state === "passed"),
    failed: down.length === 0 ? null : { marks: marks.includes(null) ? null : [...new Set(marks)].sort().join(" "), words: down.find((c) => c.failed !== null)?.failed ?? null },
  };
}

// `pulls`: every one of the work's that was opened, the last first. `required`: what its project asks to pass. (Where that is
// nothing, nothing can be said to have failed.)
export function repairsOf(pulls: readonly TriedDelivery[], required: readonly ProjectRequiredWorkflow[], repositoryId: string): FactoryRepairsView | null {
  const asked = required.filter((w) => w.repositoryId === repositoryId);
  if (asked.length === 0) return null;
  const came = pulls.filter((p) => p.repositoryId === repositoryId && p.sinceTheirWord).map((p) => cameOf(p, asked));
  const through = came.findIndex((c) => c.through);
  const open = through === -1 ? came : came.slice(0, through);
  return open.length === 0 ? null : { made: open.length - 1, most: DEFAULT_MAX_REPAIRS, over: overOf(open) };
}

function overOf(open: readonly Came[]): string | null {
  const [last = null, before = null] = open.map((c) => c.failed);
  if (last !== null && last.marks !== null && last.marks === before?.marks) return `what was to mend it failed in the same way as the one before${last.words === null ? "" : ` (${last.words})`}`;
  return open.length > DEFAULT_MAX_REPAIRS ? `${open.length} pull requests were opened for it since its owner last had a word on it, and none of them has passed its checks` : null;
}
