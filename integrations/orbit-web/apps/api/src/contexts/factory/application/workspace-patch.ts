// THE CHANGE OF AN ATTEMPT'S WORK TREE, AS A PATCH (Factory context, application; ADR 0065 §15): read with git in the
// attempt's own sandbox, from a clone whose work is committed -- or from the store where the Orbit engine keeps the commit of
// one of its tasks. It is what the employee says it did: what the patch makes is worked out again from it, and compared
// (candidate-git.ts).
//
// Its form is asked for in full, option by option: how a diff looks is something a clone's own configuration may change.
import { Inject, Injectable, Optional } from "@nestjs/common";
import { redactSecrets } from "../../../infra/security/redact.js";
import type { WorkspacePatchAsk, WorkspacePatchResult } from "../../../modules/employee-access/factory-pr-gate.port.js";
import type { RunToolScope } from "../../execution/application/connector-tools.port.js";
import { SANDBOX_PROVIDER, type SandboxProvider } from "../../execution/application/sandbox.port.js";
import { PATCH_BYTES } from "../domain/git-ci.js";
import { FACTORY_ORBIT_STORE_DIR } from "./engine-tools.service.js";

const LEAF_NAME = /^[A-Za-z0-9._-]{1,120}$/;
const ORBIT_TASK_ID = /^tsk-[a-f0-9]{12}$/;
const SAFE_BRANCH = /^(?![-/])(?!.*(?:\.\.|\/\/|@\{))[A-Za-z0-9._/+-]{1,200}(?<!\/|\.lock)$/;

const DIFF = "diff --no-ext-diff --no-textconv --no-color --no-renames --full-index --src-prefix=a/ --dst-prefix=b/";

const no = (message: string): WorkspacePatchResult => ({ ok: false, message });

// The commit an Orbit engine task delivered, against what it was made on.
const ofTask = (taskId: string): string =>
  [
    `OWNER=$(find ${FACTORY_ORBIT_STORE_DIR} -type f -path "*/workspaces/${taskId}/owner.json" 2>/dev/null | head -n 1)`,
    `if [ -z "$OWNER" ]; then echo "Orbit Engine task ${taskId} not found in ${FACTORY_ORBIT_STORE_DIR}." >&2; exit 2; fi`,
    `DELIVERY="$(dirname "$OWNER")/delivery"`,
    `BASE=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).baseRevision||"")' "$OWNER")`,
    `CAND=$(git --git-dir="$DELIVERY" rev-parse --verify "refs/heads/orbit/${taskId}^{commit}")`,
    `git --git-dir="$DELIVERY" ${DIFF} "$BASE..$CAND"`,
  ].join("\n");

// A clone's committed work, against where it left the branch it goes onto.
const ofClone = (leaf: string, base: string): string => {
  const dir = `/work/repos/${leaf}`;
  return [
    `if [ ! -d "${dir}/.git" ]; then echo "Repository ${dir} not found." >&2; exit 2; fi`,
    `DIRTY=$(git -C "${dir}" status --porcelain)`,
    `if [ -n "$DIRTY" ]; then echo "Repository ${dir} has uncommitted changes; commit them cleanly first." >&2; exit 3; fi`,
    `BASE_REF=""`,
    `for cand in "refs/remotes/upstream/${base}" "refs/remotes/managed/${base}" "refs/heads/${base}" "refs/remotes/origin/${base}"; do`,
    `  if git -C "${dir}" rev-parse --verify --quiet "$cand^{commit}" >/dev/null 2>&1; then BASE_REF="$cand"; break; fi`,
    `done`,
    `if [ -z "$BASE_REF" ]; then echo "Base branch ${base} not found in ${dir}." >&2; exit 4; fi`,
    `BASE=$(git -C "${dir}" merge-base "$BASE_REF" HEAD)`,
    `git -C "${dir}" ${DIFF} "$BASE..HEAD"`,
  ].join("\n");
};

@Injectable()
export class WorkspacePatches {
  constructor(@Optional() @Inject(SANDBOX_PROVIDER) private readonly sandbox: SandboxProvider | null = null) {}

  async extract(scope: RunToolScope, ask: WorkspacePatchAsk): Promise<WorkspacePatchResult> {
    if (this.sandbox === null || scope.handle === null || !scope.sandboxShell) return no("Workspace patch extraction requires an attested workstation sandbox with shell access.");
    const leaf = ask.repositoryLeaf.trim();
    const base = ask.baseBranch?.trim() || "main";
    const taskId = ask.orbitTaskId?.trim() || null;
    if (!LEAF_NAME.test(leaf)) return no("repositoryLeaf must name the cloned repository directory under /work/repos/.");
    if (!SAFE_BRANCH.test(base)) return no("baseBranch must be a valid git branch name.");
    if (taskId !== null && !ORBIT_TASK_ID.test(taskId)) return no("orbitTaskId must be a valid Orbit Engine task id (tsk-<12 hex>).");

    const script = taskId === null ? ofClone(leaf, base) : ofTask(taskId);
    const r = await this.sandbox.exec(scope.handle, { argv: ["bash", "-euo", "pipefail", "-c", script], cwd: ".", timeoutMs: 30_000, maxOutputBytes: PATCH_BYTES + 16 * 1024 });
    if (r.code !== 0) return no(`Could not extract patch from workspace: ${redactSecrets((r.stderr || r.stdout).trim()).slice(0, 400)}`);
    if (r.truncated || Buffer.byteLength(r.stdout, "utf8") > PATCH_BYTES) return no(`Workspace patch exceeds the maximum size of ${Math.round(PATCH_BYTES / 1024)} KiB.`);
    if (r.stdout.trim().length === 0) return no(`No diff found in /work/repos/${leaf} relative to ${base}.`);
    return { ok: true, patch: r.stdout };
  }
}
