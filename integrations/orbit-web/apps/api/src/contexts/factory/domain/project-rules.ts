// WHAT A PROJECT LETS A PULL REQUEST BE (Factory domain, pure; ADR 0067 F8): where its change may go, what its branch is
// called, and which files it may touch -- as the project's binding says it NOW, each time it is asked, whatever it said when
// the change was proposed. (Work that is to come to a pull request always names a project: it is given to the Factory so.)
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

export function judge({ name, archived, config }: ProjectRules, c: JudgedChange): Judged {
  const guarded = guardedOf(c.touched, config.protectedPaths);
  const no = (code: string, message: string): Judged => ({ refusal: { code, message }, guarded });
  if (archived) return no("project_archived", `The project ${name} this work is of was archived.`);
  if (!config.allowedRepositoryIds.includes(c.repositoryId)) return no("repository_outside_binding", `The project ${name} does not name this repository among those its work may go to.`);
  const branches = validateBranchTarget({ headBranch: c.headBranch, baseBranch: c.baseBranch, defaultBranch: c.defaultBranch, protectedBranches: c.protectedBranches, baseBranches: config.baseBranches, branchPrefix: config.branchPrefix });
  if (!branches.ok) return no(branches.code, branches.message);
  if (guarded.length > 0 && !config.allowSensitiveChanges) return no("protected_paths", `The project ${name} does not let a change touch ${pathWords(guarded)}.`);
  return { refusal: null, guarded };
}
