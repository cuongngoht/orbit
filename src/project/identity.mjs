// WHO a project is to ANOTHER machine: what of its identity would come out the same there.
//
// src/project/repository.mjs keys a store by a hash, and what is hashed differs. A remote's host and path, or an id a
// person declared (`init --project-id`), are the same words on every machine that has the project. The path of a `.git`
// folder, of a remote that is a folder, or of a named data directory is true on one disk only -- so a key made from one
// is not an identity at all to anybody else, and is never offered as one.
//
//   bound    the key this checkout's store is under, when it is not made from a path
//   remote   the key its `origin` gives now. Not always `bound`: a remote may be renamed after the checkout was bound,
//            and a person may have declared an id of their own
//   lineage  the root commits its history starts from. The same in a clone, in a fork and after a rename -- so it
//            RELATES two repositories and never makes them one project: a template's children share it too
//
// Nothing here writes, and every answer is git's own, about the repository in front of it. Whether git may go and fetch
// what a partial clone lacks is up to the one handed in (`offline`, src/project/repository.mjs).
import { resolve } from "node:path";
import { physical } from "./boundary.mjs";
import { gitValue, repositoryIdentity, repositoryKey } from "./repository.mjs";

const ON_ONE_DISK = /^(git:|remote:local:|directory:)/;

const MAX_ROOTS = 16;

export function projectIdentity(paths, git = gitValue) {
  const unbound = repositoryIdentity(paths.root);
  const remote = ON_ONE_DISK.test(unbound) ? null : repositoryKey(unbound);
  const bound = onThisDisk(paths, unbound, git).includes(paths.storeKey) ? null : paths.storeKey;
  return { bound, remote, lineage: lineageOf(paths.root, git), commit: git(paths.root, ["rev-parse", "HEAD"]), branch: branchOf(paths.root, git) };
}

// Every key a PATH of this machine would give this checkout.
const onThisDisk = (paths, unbound, git) => [unbound, `git:${gitDirOf(paths.root, git)}`, `directory:${physical(paths.dataRoot)}`].filter((i) => ON_ONE_DISK.test(i)).map(repositoryKey);

const gitDirOf = (root, git) => physical(resolve(root, git(root, ["rev-parse", "--git-common-dir"]) || ".git"));

// Null for a shallow clone, whose oldest commit is only where it was cut: comparing that would call two clones of one
// repository strangers. The OLDEST roots are kept, because a history merged in later adds a newer one.
function lineageOf(root, git) {
  if (git(root, ["rev-parse", "--is-shallow-repository"]) !== "false") return null;
  const roots = (git(root, ["rev-list", "--max-parents=0", "HEAD"]) ?? "").split("\n").filter(Boolean);
  return roots.length ? roots.slice(-MAX_ROOTS).sort() : null;
}

// A detached HEAD is on no branch, and git's word for that is not a branch's name.
const branchOf = (root, git) => ((name) => (name === "HEAD" ? null : name))(git(root, ["rev-parse", "--abbrev-ref", "HEAD"]));

// How this checkout stands to a commit somebody else read, for a person to see. It decides nothing: what a record is
// worth here is read off the files it cites, one scope at a time. The commit arrives in a file nobody here wrote, so
// anything but plain hex is unknown before git is asked: a word that began with a dash would be an option to it.
const COMMIT = /^[0-9a-f]{7,64}$/;

const RELATIONS = [
  { name: "unknown", when: (g, commit) => !COMMIT.test(String(commit)) || !g("cat-file", "-e", `${commit}^{commit}`) },
  { name: "same", when: (g, commit) => g("merge-base", "--is-ancestor", commit, "HEAD") && g("merge-base", "--is-ancestor", "HEAD", commit) },
  { name: "ahead", when: (g, commit) => g("merge-base", "--is-ancestor", commit, "HEAD") },
  { name: "behind", when: (g, commit) => g("merge-base", "--is-ancestor", "HEAD", commit) },
  { name: "diverged", when: () => true },
];

export const revisionRelation = (root, commit, git = gitValue) => RELATIONS.find((r) => r.when((...args) => git(root, args) !== null, commit)).name;
