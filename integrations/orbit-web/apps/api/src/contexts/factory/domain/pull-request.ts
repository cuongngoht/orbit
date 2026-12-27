// A PULL REQUEST OF THE FACTORY'S (domain, pure; ADR 0067 F8): what is pinned of one before anybody decides, and what a look
// at its repository means for it afterwards.
//
// THE COMMIT IS MADE BEFORE THE DECISION. Its tree is the one that was verified, its parent the commit it was verified on,
// its time and its message the proposal's own. So the same proposal always makes the same commit, two proposals never do, and
// a branch that stands at that commit is there because of this proposal and of nothing else. No name, address or word of a
// tool is ever taken for proof of that.
import type { AccessConnector } from "@orbit-web/contracts";

export const PULL_REQUEST_LIMITS = {
  title: 200,
  body: 16_000,
  commitMessage: 1000,
  branch: 200,
  // The paths of a change that are said one by one.
  paths: 50,
} as const;

// What Azure DevOps takes as a pull request's description. (GitHub's own limit is far above what Orbit Web takes.)
export const AZURE_DESCRIPTION = 4000;

const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

export interface PullRequestChange {
  readonly files: number;
  readonly insertions: number;
  readonly deletions: number;
  readonly diffstat: string;
}

// Everything one pull request is made of, whole: nothing of it is looked up again later.
export interface PullRequestPins {
  readonly connector: AccessConnector;
  // The repository: by its names (GitHub has no project), and as its provider names it for good, whatever it is called.
  readonly owner: string;
  readonly project: string | null;
  readonly repository: string;
  readonly externalId: string;
  readonly providerRepository: string;
  // The repository's default branch, as its provider said it then (null: it names none).
  readonly defaultBranch: string | null;
  readonly baseBranch: string;
  readonly baseCommit: string;
  readonly headBranch: string;
  readonly candidateTree: string;
  readonly title: string;
  readonly body: string;
  readonly commitMessage: string;
  readonly draft: boolean;
  readonly patch: string;
  readonly patchDigest: string;
  readonly change: PullRequestChange;
  // Every file it touches, as git says it of the two trees; and those of them that are held apart (touched.ts), which
  // whoever decides on it is told by name.
  readonly touched: readonly string[];
  readonly guarded: readonly string[];
  readonly verification: string;
}

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

// The pins as a proposal keeps them, read back. One that does not hold them all is no pull request's.
export function pinsOf(payload: Json): PullRequestPins {
  const text = (key: string): string => {
    const v = payload[key];
    if (typeof v !== "string" || v === "") throw new Error(`the proposal does not hold its ${key}`);
    return v;
  };
  const connector = text("connector");
  if (connector !== "github" && connector !== "azure") throw new Error("the proposal names no provider");
  const change = isRecord(payload.change) ? payload.change : {};
  const count = (key: string): number => (typeof change[key] === "number" ? change[key] : 0);
  const paths = (key: string): string[] => {
    const v = payload[key];
    if (!Array.isArray(v)) throw new Error(`the proposal does not hold its ${key} files`);
    return v.map(String);
  };
  return {
    connector,
    owner: text("owner"),
    project: typeof payload.project === "string" ? payload.project : null,
    repository: text("repository"),
    externalId: text("externalId"),
    providerRepository: text("providerRepository"),
    defaultBranch: typeof payload.defaultBranch === "string" ? payload.defaultBranch : null,
    baseBranch: text("baseBranch"),
    baseCommit: text("baseCommit"),
    headBranch: text("headBranch"),
    candidateTree: text("candidateTree"),
    title: text("title"),
    body: typeof payload.body === "string" ? payload.body : "",
    commitMessage: text("commitMessage"),
    draft: payload.draft === true,
    patch: text("patch"),
    patchDigest: text("patchDigest"),
    change: { files: count("files"), insertions: count("insertions"), deletions: count("deletions"), diffstat: typeof change.diffstat === "string" ? change.diffstat : "" },
    touched: paths("touched"),
    guarded: paths("guarded"),
    verification: typeof payload.verification === "string" ? payload.verification : "",
  };
}

export const isCommit = (v: unknown): v is string => typeof v === "string" && SHA.test(v);

// A reason as a sentence of its own. A repository's name at the head of one (acme/tools) stays as it is written.
export function sentence(why: string): string {
  const said = why.trim();
  const first = said.slice(0, 1);
  return `${/^\S*\//.test(said) ? first : first.toUpperCase()}${said.slice(1)}${/[.!?…]$/.test(said) ? "" : "."}`;
}

// The repository as a person reads it, and as a policy's rule names it.
export const repositoryWords = (p: Pick<PullRequestPins, "connector" | "owner" | "project" | "repository">): string => (p.connector === "azure" ? `${p.owner}/${p.project ?? ""}/${p.repository}` : `${p.owner}/${p.repository}`);
export const resourceOf = (p: Pick<PullRequestPins, "connector" | "owner" | "project" | "repository">): string => `${p.connector === "azure" ? "azure-devops" : "github"}:${repositoryWords(p)}`;

export interface OfProposal {
  readonly proposalId: string;
  readonly orderId: string;
}

// The commit's message: the author's words, then whose work it is, as git's own trailers.
export const commitMessageOf = (p: Pick<PullRequestPins, "commitMessage">, of: OfProposal): string => `${p.commitMessage.trim()}\n\nOrbit-Order: ${of.orderId}\nOrbit-Proposal: ${of.proposalId}\n`;

// The pull request's text as it is opened, and as the person who decides reads it: the author's words, then what Orbit Web
// knows of it.
export function descriptionOf(p: Pick<PullRequestPins, "body" | "baseBranch" | "baseCommit" | "candidateTree" | "verification">, of: OfProposal): string {
  const facts = [
    "### Verified by Orbit Web before it was proposed",
    `- **Work order**: \`${of.orderId}\` (proposal \`${of.proposalId}\`)`,
    `- **Made on**: \`${p.baseBranch}\` at \`${p.baseCommit.slice(0, 12)}\``,
    `- **Verified tree**: \`${p.candidateTree}\``,
    ...(p.verification === "" ? [] : [`- **Checks**: ${p.verification}`]),
  ];
  const own = p.body.trim();
  return [...(own === "" ? [] : [own, "", "---"]), ...facts].join("\n");
}

// ---- what is out there -------------------------------------------------------------------------------------------------------

export interface SeenPullRequest {
  readonly number: number;
  readonly url: string;
  readonly state: "open" | "merged" | "closed";
  readonly headBranch: string;
  // Null: its provider does not say yet.
  readonly headCommit: string | null;
  readonly baseBranch: string;
  readonly draft: boolean;
}

// A repository as it was read once: where the branch of the pull request stands (null: it is not there), and every pull
// request of that branch, whatever became of it.
export interface SeenOutside {
  readonly tip: string | null;
  readonly pulls: readonly SeenPullRequest[];
}

export type Concluded =
  | { readonly what: "opened"; readonly pull: SeenPullRequest }
  | { readonly what: "branch_only" }
  | { readonly what: "nothing" }
  | { readonly what: "other"; readonly why: string };

// What a look means for the pull request that was decided on. Only its own branch, at its own commit, onto its own base is
// taken for it; anything else that stands where it should is somebody's, and is a person's to look at.
export function concluded(p: Pick<PullRequestPins, "headBranch" | "baseBranch"> & { readonly headCommit: string }, seen: SeenOutside): Concluded {
  const of = seen.pulls.filter((x) => x.headBranch === p.headBranch);
  const at = (x: SeenPullRequest): string | null => x.headCommit ?? (x.state === "open" ? seen.tip : null);
  const own = of.filter((x) => at(x) === p.headCommit && x.baseBranch === p.baseBranch);
  const open = own.filter((x) => x.state === "open");
  const [found] = open.length > 0 ? open : [...own].sort((a, b) => b.number - a.number);
  if (open.length > 1) return { what: "other", why: `${open.length} open pull requests of ${p.headBranch} stand onto ${p.baseBranch}, and Orbit Web opened at most one of them` };
  if (found !== undefined) return { what: "opened", pull: found };
  const [others] = of.filter((x) => x.state === "open");
  if (others !== undefined) return { what: "other", why: `pull request ${others.number} of ${p.headBranch} is open ${others.baseBranch === p.baseBranch ? "at another commit" : `onto ${others.baseBranch}`}, and it is not the one that was decided on` };
  if (seen.tip === null) return { what: "nothing" };
  return seen.tip === p.headCommit ? { what: "branch_only" } : { what: "other", why: `the branch ${p.headBranch} is there at ${seen.tip.slice(0, 12)}, which is not the commit that was decided on` };
}

// ---- when it is looked at again ----------------------------------------------------------------------------------------------

const MINUTE = 60_000;

// How long a write may still be under way out there after nobody answered: until then, "nothing is there" proves nothing.
export const SETTLED_MS = 4 * MINUTE;
// How often one step is tried at the very most, and how often a provider that cannot be read is asked again.
export const STEP_TRIES = 3;
export const WAITS = 10;

// How long until the next try after `tries` that got no further: minutes, doubling up to a quarter of an hour.
export const waitAfter = (tries: number): number => Math.min(15, 2 ** Math.max(0, tries)) * MINUTE;
