import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { commitMessageOf, concluded, descriptionOf, isCommit, pinsOf, repositoryWords, resourceOf, sentence, waitAfter, type SeenPullRequest } from "./pull-request.js";

const MINE = "1".repeat(40);
const THEIRS = "2".repeat(40);
const PAYLOAD = {
  connector: "github",
  owner: "octo",
  project: null,
  repository: "one",
  externalId: "octo/one",
  providerRepository: "7",
  defaultBranch: "main",
  baseBranch: "main",
  baseCommit: "3".repeat(40),
  headBranch: "feat/a",
  candidateTree: "4".repeat(40),
  title: "Change a",
  body: "Why.",
  commitMessage: "Change a",
  draft: true,
  patch: "diff",
  patchDigest: "5".repeat(64),
  change: { files: 1, insertions: 2, deletions: 3, diffstat: "a | 5" },
  touched: ["a"],
  guarded: [],
  verification: "tests passed",
};
const OF = { proposalId: "p1", orderId: "o1" };

describe("what is pinned of a pull request", () => {
  test("it is read back whole, or not at all", () => {
    const p = pinsOf(PAYLOAD);
    assert.deepEqual({ ...p, project: null }, PAYLOAD);
    for (const key of ["connector", "owner", "repository", "externalId", "providerRepository", "baseBranch", "baseCommit", "headBranch", "candidateTree", "title", "commitMessage", "patch", "patchDigest"]) assert.throws(() => pinsOf({ ...PAYLOAD, [key]: "" }), new RegExp(`does not hold its ${key}`));
    assert.throws(() => pinsOf({ ...PAYLOAD, connector: "gitlab" }), /names no provider/);
    assert.throws(() => pinsOf({ ...PAYLOAD, touched: undefined }), /does not hold its touched files/);
    assert.equal(pinsOf({ ...PAYLOAD, draft: "yes" }).draft, false, "only a flag is one");
  });

  test("it is named the way a policy's rule names it", () => {
    const azure = { connector: "azure" as const, owner: "Fabrikam", project: "Fiber", repository: "Web" };
    assert.deepEqual([repositoryWords(azure), resourceOf(azure)], ["Fabrikam/Fiber/Web", "azure-devops:Fabrikam/Fiber/Web"]);
    const github = { connector: "github" as const, owner: "octo", project: null, repository: "one" };
    assert.deepEqual([repositoryWords(github), resourceOf(github)], ["octo/one", "github:octo/one"]);
  });

  test("its commit and its text say whose work it is, after the author's own words", () => {
    const p = pinsOf(PAYLOAD);
    assert.equal(commitMessageOf({ commitMessage: " Change a \n" }, OF), "Change a\n\nOrbit-Order: o1\nOrbit-Proposal: p1\n");
    const text = descriptionOf(p, OF);
    assert.match(text, /^Why\.\n\n---\n### Verified by Orbit Web/);
    for (const said of ["`o1`", "`p1`", "`main` at `333333333333`", `\`${p.candidateTree}\``, "tests passed"]) assert.ok(text.includes(said), said);
    assert.match(descriptionOf({ ...p, body: "  ", verification: "" }, OF), /^### Verified by Orbit Web(?!.*Checks)/s);
  });

  test("a commit is told by its whole id, and a reason is a sentence", () => {
    assert.deepEqual([isCommit(MINE), isCommit("a".repeat(64)), isCommit("abc"), isCommit("G".repeat(40)), isCommit(null)], [true, true, false, false, false]);
    assert.deepEqual([sentence(" it moved "), sentence("Done."), sentence("why?")], ["It moved.", "Done.", "Why?"]);
    assert.equal(sentence("acme/tools could not be read"), "acme/tools could not be read.", "a name is written as it is");
    assert.deepEqual([0, 1, 2, 3, 4, 9].map((n) => waitAfter(n) / 60_000), [1, 2, 4, 8, 15, 15]);
  });
});

describe("what a look at the repository means for a pull request", () => {
  const p = { headBranch: "feat/a", baseBranch: "main", headCommit: MINE };
  const pull = (o: Partial<SeenPullRequest> = {}): SeenPullRequest => ({ number: 7, url: "https://github.com/octo/one/pull/7", state: "open", headBranch: "feat/a", headCommit: MINE, baseBranch: "main", draft: false, ...o });
  const what = (tip: string | null, ...pulls: SeenPullRequest[]): string => {
    const c = concluded(p, { tip, pulls });
    return c.what === "opened" ? `opened ${c.pull.number}` : c.what === "other" ? `other: ${c.why}` : c.what;
  };

  test("only its own branch at its own commit onto its own base is it", () => {
    assert.equal(what(null), "nothing");
    assert.equal(what(MINE), "branch_only");
    assert.equal(what(MINE, pull()), "opened 7");
    assert.match(what(THEIRS), /^other: the branch feat\/a is there at 222222222222/);
    assert.match(what(THEIRS, pull({ headCommit: THEIRS })), /^other: pull request 7 of feat\/a is open at another commit/);
    assert.match(what(MINE, pull({ baseBranch: "release" })), /^other: pull request 7 of feat\/a is open onto release/);
    assert.equal(what(MINE, pull({ headBranch: "feat/ab" })), "branch_only", "another branch's is nobody's here");
  });

  test("one that was merged or closed since is still it, and the open one goes before it", () => {
    assert.equal(what(null, pull({ state: "merged" })), "opened 7");
    assert.equal(what(MINE, pull({ state: "closed" }), pull({ number: 9 })), "opened 9");
    assert.equal(what(MINE, pull({ state: "closed", number: 3 }), pull({ state: "closed", number: 5 })), "opened 5");
    assert.match(what(MINE, pull(), pull({ number: 8 })), /^other: 2 open pull requests/);
    assert.equal(what(MINE, pull({ state: "closed", headCommit: THEIRS })), "branch_only", "an old one of the same name is not it");
  });

  test("a provider that does not say the commit yet is believed for an open one by its branch, and for no other", () => {
    assert.equal(what(MINE, pull({ headCommit: null })), "opened 7");
    assert.match(what(THEIRS, pull({ headCommit: null })), /^other/);
    assert.equal(what(MINE, pull({ headCommit: null, state: "closed" })), "branch_only");
  });
});
