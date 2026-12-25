// PURE GIT PATCH FIDELITY, BRANCH PROTECTION & TRUSTED CI BINDING RULES (Factory domain; ADR 0065 §15):
// Zero Node/framework imports (enforced by boundaries.spec.ts).

export interface PatchFidelityResult {
  readonly ok: boolean;
  readonly normalizedPatch: string;
  readonly touchedPaths: string[];
  readonly protectedPathsTouched: string[];
  readonly sensitivePipelinePathsTouched: string[];
  readonly errors: string[];
}

const SENSITIVE_PIPELINE_PATTERNS = [
  /^\.github\/workflows\//i,
  /^azure-pipelines\.ya?ml$/i,
  /^\.azure-pipelines\//i,
  /^Jenkinsfile$/i,
  /^docker\//i,
  /^Dockerfile$/i,
  /^infra\//i,
  /^terraform\//i,
];

function matchesPathPrefix(filePath: string, pattern: string): boolean {
  const clean = pattern.replace(/\/+$/, "");
  return filePath === clean || filePath.startsWith(`${clean}/`);
}

// Validates that a unified diff patch faithfully reproduces a candidate tree without unsupported binary, symlink,
// submodule, or path-traversal artifacts, while flagging protected & sensitive pipeline/infra paths.
export function validatePatchFidelity(
  rawPatch: string,
  protectedPaths: readonly string[] = [],
  opts: { allowSensitiveChanges?: boolean; maxBytes?: number } = {},
): PatchFidelityResult {
  const errors: string[] = [];
  const maxBytes = opts.maxBytes ?? 512 * 1024;
  if (typeof rawPatch !== "string" || rawPatch.trim().length === 0) {
    return { ok: false, normalizedPatch: "", touchedPaths: [], protectedPathsTouched: [], sensitivePipelinePathsTouched: [], errors: ["Patch must be non-empty."] };
  }
  const normalizedPatch = rawPatch.endsWith("\n") ? rawPatch : `${rawPatch}\n`;
  if (normalizedPatch.length > maxBytes) {
    errors.push(`Patch exceeds maximum size of ${maxBytes} characters.`);
  }

  const lines = normalizedPatch.split("\n");
  const touched = new Set<string>();
  const protectedHit = new Set<string>();
  const sensitiveHit = new Set<string>();

  for (const line of lines) {
    if (line.startsWith("GIT binary patch") || /^Binary files .+ differ$/.test(line)) {
      errors.push("Unsupported binary diff in patch: exact patch reproduction cannot be verified.");
    }
    if (/^(new file mode|old mode|new mode|deleted file mode)\s+120000\b/.test(line)) {
      errors.push("Unsupported symlink mode (120000) in patch.");
    }
    if (/^(new file mode|old mode|new mode|deleted file mode)\s+160000\b/.test(line)) {
      errors.push("Unsupported git submodule/gitlink mode (160000) in patch.");
    }
    if (/^(new file mode|old mode|new mode)\s+(?!100644\b|100755\b)/.test(line)) {
      errors.push(`Unsupported file mode declaration: ${line}`);
    }
    const diffMatch = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
    if (diffMatch) {
      for (const p of [diffMatch[1] as string, diffMatch[2] as string]) {
        if (p.includes("..") || p.startsWith("/") || p.includes("\0")) {
          errors.push(`Unsafe path in patch: "${p}".`);
          continue;
        }
        touched.add(p);
        if (protectedPaths.some((pp) => matchesPathPrefix(p, pp))) protectedHit.add(p);
        if (SENSITIVE_PIPELINE_PATTERNS.some((rx) => rx.test(p))) sensitiveHit.add(p);
      }
    }
  }

  if (touched.size === 0) {
    errors.push("Patch does not contain any valid `diff --git` file headers.");
  }
  if (protectedHit.size > 0 && opts.allowSensitiveChanges !== true) {
    errors.push(`Patch touches protected path(s) requiring explicit sensitive review: ${[...protectedHit].join(", ")}.`);
  }
  if (sensitiveHit.size > 0 && opts.allowSensitiveChanges !== true) {
    errors.push(`Patch modifies sensitive workflow/build/deployment file(s): ${[...sensitiveHit].join(", ")}.`);
  }

  return {
    ok: errors.length === 0,
    normalizedPatch,
    touchedPaths: [...touched].sort(),
    protectedPathsTouched: [...protectedHit].sort(),
    sensitivePipelinePathsTouched: [...sensitiveHit].sort(),
    errors,
  };
}

export function validateBranchTarget(input: {
  headBranch: string;
  baseBranch: string;
  defaultBranch?: string | null;
  allowedBranches?: readonly string[];
  protectedBranches?: readonly string[];
  force?: boolean;
}): { ok: true } | { ok: false; code: string; message: string } {
  if (input.force === true) {
    return { ok: false, code: "force_push_forbidden", message: "Force-push is strictly forbidden in Software Factory." };
  }
  const head = input.headBranch.trim();
  const base = input.baseBranch.trim();
  if (!head || !base) return { ok: false, code: "invalid_branch", message: "Both headBranch and baseBranch are required." };
  if (head === base) {
    return { ok: false, code: "direct_push_to_base_forbidden", message: `Cannot push directly to base branch "${base}"; use a dedicated feature branch.` };
  }
  const protectedSet = new Set(["main", "master", "production", ...(input.protectedBranches ?? []), ...(input.defaultBranch ? [input.defaultBranch] : [])]);
  if (protectedSet.has(head)) {
    return { ok: false, code: "protected_branch_forbidden", message: `Cannot push directly to protected branch "${head}".` };
  }
  if (input.allowedBranches && input.allowedBranches.length > 0) {
    const ok = input.allowedBranches.some((pat) => {
      if (pat.endsWith("/*")) return head.startsWith(pat.slice(0, -1));
      if (pat.endsWith("/**")) return head.startsWith(pat.slice(0, -2));
      return head === pat;
    });
    if (!ok) {
      return { ok: false, code: "branch_outside_binding", message: `Branch "${head}" is outside allowed project binding branch patterns (${input.allowedBranches.join(", ")}).` };
    }
  }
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
