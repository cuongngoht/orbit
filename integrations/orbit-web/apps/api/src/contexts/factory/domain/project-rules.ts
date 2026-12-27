// WHAT A PROJECT LETS A PULL REQUEST BE (Factory domain, pure; ADR 0067 F8): where its change may go, what its branch is
// called, and which files it may touch -- as the project's binding says it NOW, each time it is asked, whatever it said when
// the change was proposed. Work that names no project is held to the repository's own default branch, and a change of its
// that touches a file deciding how changes are built, checked or reviewed always waits for a person.
import type { ProjectBindingConfig } from "@orbit-web/contracts";
import { validateBranchTarget } from "./git-ci.js";
import { guardedOf, pathWords } from "./touched.js";

export interface ProjectRules {
  readonly name: string;
  readonly archived: boolean;
  readonly config: Pick<ProjectBindingConfig, "allowedRepositoryIds" | "baseBranches" | "branchPrefix" | "protectedPaths" | "allowSensitiveChanges" | "automaticPullRequests">;
}

export interface JudgedChange {
  readonly repositoryId: string;
  readonly headBranch: string;
  readonly baseBranch: string;
  // As the repository says them.
  readonly defaultBranch: string | null;
  readonly protectedBranches: readonly string[];
  // Every file it touches (none is known yet: an empty list).
  readonly touched: readonly string[];
}

export interface Judged {
  // Why it may not be (null: it may, as far as the project goes).
  readonly refusal: { readonly code: string; readonly message: string } | null;
  // Those of its files whoever decides on it is told by name.
  readonly guarded: string[];
}

export function judge(rules: ProjectRules | null, c: JudgedChange): Judged {
  const guarded = guardedOf(c.touched, rules?.config.protectedPaths ?? []);
  const no = (code: string, message: string): Judged => ({ refusal: { code, message }, guarded });
  if (rules !== null && rules.archived) return no("project_archived", `The project ${rules.name} this work is of was archived.`);
  if (rules !== null && !rules.config.allowedRepositoryIds.includes(c.repositoryId)) return no("repository_outside_binding", `The project ${rules.name} does not name this repository among those its work may go to.`);
  const branches = validateBranchTarget({ headBranch: c.headBranch, baseBranch: c.baseBranch, defaultBranch: c.defaultBranch, protectedBranches: c.protectedBranches, baseBranches: rules?.config.baseBranches ?? [], branchPrefix: rules?.config.branchPrefix ?? null });
  if (!branches.ok) return no(branches.code, branches.message);
  if (rules !== null && guarded.length > 0 && !rules.config.allowSensitiveChanges) return no("protected_paths", `The project ${rules.name} does not let a change touch ${pathWords(guarded)}.`);
  return { refusal: null, guarded };
}
