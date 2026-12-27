// GIT PATCHES, BRANCHES & TRUSTED CI BINDING RULES (Factory domain, pure; ADR 0065 §15, ADR 0067 F8).
import { isBranchName } from "@orbit-web/contracts";

export interface PatchFidelityResult {
  readonly ok: boolean;
  readonly normalizedPatch: string;
  readonly errors: string[];
}

export const PATCH_BYTES = 512 * 1024;

const MODE = /^(?:new file mode|old mode|new mode|deleted file mode)\s+(\d+)/;
const UNSUPPORTED: Record<string, string> = {
  "120000": "Unsupported symlink mode (120000) in patch.",
  "160000": "Unsupported git submodule/gitlink mode (160000) in patch.",
};

// Whether a patch is one that can be made again from its text: a unified diff of plain files, of a size a person reads.
// Which files it touches is not read here: git says that of the two trees (touched.ts).
export function validatePatchFidelity(rawPatch: string, maxBytes = PATCH_BYTES): PatchFidelityResult {
  if (typeof rawPatch !== "string" || rawPatch.trim().length === 0) return { ok: false, normalizedPatch: "", errors: ["Patch must be non-empty."] };
  const errors = new Set<string>();
  const normalizedPatch = rawPatch.endsWith("\n") ? rawPatch : `${rawPatch}\n`;
  if (new TextEncoder().encode(normalizedPatch).length > maxBytes) errors.add(`Patch exceeds the maximum size of ${Math.round(maxBytes / 1024)} KiB.`);
  if (normalizedPatch.includes("\0")) errors.add("Unsupported character (NUL) in patch: it cannot be kept as text.");
  let files = 0;
  for (const line of normalizedPatch.split("\n")) {
    if (line.startsWith("diff --git ")) files += 1;
    if (line.startsWith("GIT binary patch") || /^Binary files .+ differ$/.test(line)) errors.add("Unsupported binary diff in patch: exact patch reproduction cannot be verified.");
    const mode = MODE.exec(line)?.[1];
    if (mode !== undefined && mode !== "100644" && mode !== "100755") errors.add(UNSUPPORTED[mode] ?? `Unsupported file mode declaration: ${line}`);
  }
  if (files === 0) errors.add("Patch does not contain any valid `diff --git` file headers.");
  return { ok: errors.size === 0, normalizedPatch, errors: [...errors] };
}

// ---- which branches a proposal may name ------------------------------------------------------------------------------------

export interface BranchRules {
  readonly headBranch: string;
  readonly baseBranch: string;
  // As the repository says them.
  readonly defaultBranch: string | null;
  readonly protectedBranches: readonly string[];
  // As the project's binding says them: the branches a change may go onto (none: the default one), and what the name of a
  // branch of its own begins with (null: anything).
  readonly baseBranches: readonly string[];
  readonly branchPrefix: string | null;
}

// Names nobody's work branch has, whatever the repository says of them.
const NEVER = ["main", "master", "production"];

// Why one of the two is no name of a branch (null: both are; HEAD is git's own). It is asked before anybody out there is, and
// again before anything is written: what is sent is told to git as <commit>:<branch>, where any other text could be read as
// something else -- it is cut at its LAST colon, and a star stands for every branch there is.
export function misnamed(b: Pick<BranchRules, "headBranch" | "baseBranch">): string | null {
  const bad = [b.headBranch, b.baseBranch].find((name) => !isBranchName(name) || name.toUpperCase() === "HEAD");
  if (bad === undefined) return null;
  return bad.trim() === "" ? "Both headBranch and baseBranch are required." : `"${bad}" is no name git takes for a branch: choose another one.`;
}

export function validateBranchTarget(b: BranchRules): { ok: true } | { ok: false; code: string; message: string } {
  const no = (code: string, message: string) => ({ ok: false as const, code, message });
  const { headBranch: head, baseBranch: base } = b;
  const bad = misnamed(b);
  if (bad !== null) return no("invalid_branch", bad);
  const allowed = b.baseBranches.length > 0 ? b.baseBranches : b.defaultBranch === null ? [] : [b.defaultBranch];
  if (!allowed.includes(base)) return no("base_outside_binding", `A change of this work goes onto ${allowed.length === 0 ? "the repository's default branch, which it does not name" : allowed.map((x) => `"${x}"`).join(" or ")}, not onto "${base}".`);
  // Two names that differ by case alone are one name on some systems: neither is taken for the other's.
  const same = (x: string): boolean => x.toLowerCase() === head.toLowerCase();
  if (same(base)) return no("direct_push_to_base_forbidden", `Cannot push directly to base branch "${base}"; use a dedicated feature branch.`);
  if ([...NEVER, ...b.protectedBranches, ...(b.defaultBranch === null ? [] : [b.defaultBranch])].some(same)) return no("protected_branch_forbidden", `Cannot push directly to protected branch "${head}".`);
  if (b.branchPrefix !== null && !head.startsWith(b.branchPrefix)) return no("branch_outside_binding", `A branch of this project's work begins with "${b.branchPrefix}": "${head}" does not.`);
  return { ok: true };
}

export interface CiReceiptRecord {
  readonly headSha: string;
  readonly trustedProvider: string;
  readonly workflowKey: string;
  readonly workflowRevision: string;
  readonly runKey: string;
  readonly attemptNo: number;
  readonly conclusion: "success" | "failure" | "cancelled" | "timed_out" | "pending" | "skipped";
  readonly trusted: boolean;
}

export interface RequiredWorkflowSpec {
  readonly workflowKey: string;
  readonly expectedProvider: string;
  readonly expectedWorkflowRevision?: string | null;
}

export interface CiGateEvaluation {
  readonly ok: boolean;
  readonly satisfiedWorkflows: string[];
  readonly missingWorkflows: string[];
  readonly problems: string[];
}

// Evaluates trusted CI receipts strictly against the EXACT remote head SHA, trusted provider, and expected workflow
// definition. Rejects stale green checks from prior commits, untrusted status names, unrelated green checks, and pending runs.
export function evaluateTrustedCi(input: {
  expectedHeadSha: string;
  requiredWorkflows: readonly RequiredWorkflowSpec[];
  receipts: readonly CiReceiptRecord[];
}): CiGateEvaluation {
  const problems: string[] = [];
  const satisfied: string[] = [];
  const missing: string[] = [];

  if (input.requiredWorkflows.length === 0) {
    return { ok: false, satisfiedWorkflows: [], missingWorkflows: [], problems: ["At least one required trusted CI workflow must be specified."] };
  }

  for (const req of input.requiredWorkflows) {
    const matching = input.receipts.filter(
      (r) =>
        r.workflowKey === req.workflowKey &&
        r.headSha === input.expectedHeadSha &&
        r.trustedProvider === req.expectedProvider &&
        r.trusted === true &&
        (req.expectedWorkflowRevision === undefined || req.expectedWorkflowRevision === null || r.workflowRevision === req.expectedWorkflowRevision),
    );
    if (matching.length === 0) {
      missing.push(req.workflowKey);
      const staleOnOtherSha = input.receipts.some((r) => r.workflowKey === req.workflowKey && r.headSha !== input.expectedHeadSha && r.conclusion === "success");
      const untrusted = input.receipts.some((r) => r.workflowKey === req.workflowKey && r.headSha === input.expectedHeadSha && (!r.trusted || r.trustedProvider !== req.expectedProvider));
      if (untrusted) {
        problems.push(`Workflow "${req.workflowKey}" on ${input.expectedHeadSha.slice(0, 12)} was reported by an untrusted provider and rejected.`);
      } else if (staleOnOtherSha) {
        problems.push(`Workflow "${req.workflowKey}" has only a stale green check on a different commit SHA (requires ${input.expectedHeadSha.slice(0, 12)}).`);
      } else {
        problems.push(`Missing trusted CI success for required workflow "${req.workflowKey}" on head ${input.expectedHeadSha.slice(0, 12)}.`);
      }
      continue;
    }
    // Evaluate latest attempt (highest attemptNo) so a failing rerun invalidates an earlier green attempt!
    const latest = [...matching].sort((a, b) => b.attemptNo - a.attemptNo)[0]!;
    if (latest.conclusion !== "success") {
      missing.push(req.workflowKey);
      problems.push(`Latest attempt (#${latest.attemptNo}) of "${req.workflowKey}" on ${input.expectedHeadSha.slice(0, 12)} has conclusion "${latest.conclusion}", not "success".`);
      continue;
    }
    satisfied.push(req.workflowKey);
  }

  return { ok: missing.length === 0 && problems.length === 0, satisfiedWorkflows: satisfied, missingWorkflows: missing, problems };
}
