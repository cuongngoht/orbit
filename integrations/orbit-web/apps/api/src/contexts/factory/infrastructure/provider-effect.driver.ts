// WHAT CARRIES THE FACTORY'S PULL REQUESTS OUT, at GitHub and at Azure Repos (ADR 0067 F8): git makes the branch, the
// provider opens the pull request, each once and each read back before anything is said of it. Merges, deployments and
// external databases have no driver here: they are refused by name, as before.
//
// What stands for what:
//   the repository    the id its provider gave it, pinned when the pull request was proposed and compared every time
//   the branch        the commit it stands at, which nothing but this proposal makes (pull-request.ts)
//   the pull request  its provider's own answer: of that branch, at that commit, onto that base
// A name, an address or a line some tool printed proves none of these.
import { Inject, Injectable } from "@nestjs/common";
import { ProviderError } from "../../../infra/providers/transport.js";
import { SourcesService } from "../../../modules/sources/sources.module.js";
import { DefaultExternalEffectDriver, type DriverExecuteOutcome, type DriverReadbackOutcome, type ExternalEffectDriver, type Preconditions, type Prepared } from "../application/effect-driver.port.js";
import type { DispatchIntentRecord, EffectStep, ExternalOperationKind, ExternalProposalRecord } from "../domain/external-effects.js";
import { commitMessageOf, concluded, descriptionOf, pinsOf, repositoryWords, type Concluded, type PullRequestPins, type SeenOutside } from "../domain/pull-request.js";
import { CandidateGit, type GitRemote, type MadeCandidate } from "./candidate-git.js";
import { PullRequestHosts, type HostedRepository } from "./pull-request.hosts.js";

const MINUTE = 60_000;

// A proposal of a pull request, with what it pins read out of it.
interface Pull {
  readonly proposal: ExternalProposalRecord;
  readonly pins: PullRequestPins;
  readonly headCommit: string;
}

// A step's one write, ready: the commit where it was made, or the repository a pull request is opened in.
class ReadyBranch implements Prepared {
  constructor(
    readonly made: MadeCandidate,
    readonly remote: GitRemote,
  ) {}

  release(): Promise<void> {
    return this.made.release();
  }
}

class ReadyPullRequest implements Prepared {
  constructor(readonly repository: HostedRepository) {}

  release(): Promise<void> {
    return Promise.resolve();
  }
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// What a provider said for good to a question: nothing is there for this sign-in, or it may not see it.
const isSettled = (err: unknown): err is ProviderError => err instanceof ProviderError && (err.problem === "not_found" || err.problem === "forbidden");

// What a provider will answer another time: nothing was done, and nothing is wrong with what was asked.
const PASSES = new Set(["rate_limited", "unauthorized", "stopped", "unavailable"]);

@Injectable()
export class ProviderEffectDriver implements ExternalEffectDriver {
  private readonly none = new DefaultExternalEffectDriver();

  constructor(
    @Inject(PullRequestHosts) private readonly hosts: PullRequestHosts,
    @Inject(CandidateGit) private readonly git: CandidateGit,
    @Inject(SourcesService) private readonly sources: SourcesService,
  ) {}

  serves(operation: ExternalOperationKind): boolean {
    return operation === "pull_request";
  }

  carries(operation: ExternalOperationKind): boolean {
    return this.serves(operation);
  }

  // ---- reading ---------------------------------------------------------------------------------------------------------------

  async checkPreconditions(p: ExternalProposalRecord, step: EffectStep = "branch"): Promise<Preconditions> {
    if (!this.serves(p.operationKind)) return this.none.checkPreconditions();
    const pull = pullOf(p);
    const repository = await this.repository(pull);
    if (typeof repository === "string") return { ok: false, reason: repository };
    if (repository.closed !== null) return { ok: false, reason: `Nothing can be written to ${repository.name}: ${repository.closed}` };
    const { pins } = pull;
    const tips = await this.git.tips(await this.remote(pins), [pins.baseBranch, pins.headBranch]);
    const seen: SeenOutside = { tip: tips.at.get(pins.headBranch) ?? null, pulls: step === "pull_request" ? await repository.pulls(pins.headBranch) : [] };
    const found = this.concluded(pull, seen);
    // What stands out there already is told first: a base that moved since takes nothing of it back.
    if (found.what === "opened") return { ok: true, done: this.opened(pull, found) };
    if (found.what === "other") return { ok: false, reason: found.why, mixed: step === "pull_request" };
    if (step === "branch" && found.what === "branch_only") return { ok: true, done: this.pushed(pull) };
    if (step === "pull_request" && found.what === "nothing") return { ok: false, reason: `the branch ${pins.headBranch} is not in ${repository.name} any more`, mixed: true };
    return baseStands(pins, tips.at.get(pins.baseBranch) ?? null);
  }

  async readback(input: { proposal: ExternalProposalRecord }): Promise<DriverReadbackOutcome> {
    if (!this.serves(input.proposal.operationKind)) return this.none.readback();
    const pull = pullOf(input.proposal);
    const repository = await this.repository(pull);
    if (typeof repository === "string") throw new Error(repository);
    const found = this.concluded(pull, await this.seen(pull, repository));
    switch (found.what) {
      case "opened":
        return { ...this.openedAs(pull, found), outcome: "confirmed" };
      case "branch_only":
        return { ...this.branchAs(pull), outcome: "branch_only" };
      case "nothing":
        return { outcome: "not_found" };
      case "other":
        return { outcome: "ambiguous", matches: 1, reason: found.why };
    }
  }

  // ---- writing ---------------------------------------------------------------------------------------------------------------

  async prepare(p: ExternalProposalRecord, step: EffectStep): Promise<Prepared | { refused: string; moved?: boolean }> {
    const pull = pullOf(p);
    if (step === "pull_request") {
      const repository = await this.repository(pull);
      return typeof repository === "string" ? { refused: repository } : new ReadyPullRequest(repository);
    }
    const { pins, headCommit } = pull;
    const remote = await this.remote(pins);
    const made = await this.git.make(remote, { baseBranch: pins.baseBranch, baseCommit: pins.baseCommit, tree: pins.candidateTree, patch: pins.patch, message: commitMessageOf(pins, of(p)), at: p.createdAt });
    if (!made.ok) {
      if (made.passes) throw new Error(made.why);
      return { refused: made.why, moved: made.moved };
    }
    if (made.commit === headCommit) return new ReadyBranch(made, remote);
    await made.release();
    return { refused: `the commit made of it now is ${made.commit.slice(0, 12)}, and ${headCommit.slice(0, 12)} is what was decided on` };
  }

  async executeEffect(input: { proposal: ExternalProposalRecord; intent: DispatchIntentRecord; prepared?: Prepared | null }): Promise<DriverExecuteOutcome> {
    const { proposal, prepared } = input;
    if (!this.serves(proposal.operationKind)) return this.none.executeEffect(input);
    const pull = pullOf(proposal);
    if (prepared instanceof ReadyBranch) return this.push(pull, prepared);
    if (prepared instanceof ReadyPullRequest) return this.open(pull, prepared.repository);
    return { status: "failed", reason: "nothing was prepared for it, so nothing was sent" };
  }

  // The branch, sent once and only as a new one, and read back.
  private async push(pull: Pull, ready: ReadyBranch): Promise<DriverExecuteOutcome> {
    const { pins, headCommit } = pull;
    const sent = await this.git.push(ready.remote, ready.made, pins.headBranch);
    if (sent.what === "unsent") return { status: "failed", reason: `Nothing was sent to ${repositoryWords(pins)}: ${sent.why}`, retryAfterMs: MINUTE };
    if (sent.what === "refused") return { status: "failed", reason: `${repositoryWords(pins)} did not take the branch ${pins.headBranch}: ${sent.why}` };
    if (sent.what === "unknown") return { status: "unknown", reason: `Whether ${pins.headBranch} was made in ${repositoryWords(pins)} is not known: ${sent.why}` };
    const tip = await this.git.tips(ready.remote, [pins.headBranch]).then(
      (t) => t.at.get(pins.headBranch) ?? null,
      () => null,
    );
    return tip === headCommit ? this.pushed(pull) : { status: "unknown", reason: `the branch ${pins.headBranch} was sent to ${repositoryWords(pins)}, and could not be read back at the commit that was sent` };
  }

  // The pull request, opened once, and taken for what was decided on only when its branch still stands at that commit.
  private async open(pull: Pull, repository: HostedRepository): Promise<DriverExecuteOutcome> {
    const { pins, proposal } = pull;
    let pulls;
    try {
      pulls = [await repository.open({ title: pins.title, description: descriptionOf(pins, of(proposal)), headBranch: pins.headBranch, baseBranch: pins.baseBranch, draft: pins.draft })];
    } catch (err) {
      const unknown = !(err instanceof ProviderError) || err.mayHaveHappened;
      if (unknown) return { status: "unknown", reason: `Whether the pull request of ${pins.headBranch} was opened is not known: ${messageOf(err)}` };
      if (PASSES.has(err.problem)) return { status: "failed", reason: err.message, retryAfterMs: Math.max(MINUTE, err.retryAfterMs ?? 0) };
      return this.refused(pull, repository, err);
    }
    const tip = await this.tip(pins).catch(() => null);
    const found = this.concluded(pull, { tip, pulls });
    if (found.what === "opened") return this.opened(pull, found);
    if (tip === null) return { status: "unknown", reason: `Pull request ${pulls[0]?.number} of ${pins.headBranch} was opened, and its branch could not be read back` };
    return { status: "mixed", reason: found.what === "other" ? found.why : `pull request ${pulls[0]?.number} was opened, and ${pins.headBranch} is not at the commit that was decided on` };
  }

  // Refused for good. One that is there already is why, sometimes: then it is found.
  private async refused(pull: Pull, repository: HostedRepository, err: ProviderError): Promise<DriverExecuteOutcome> {
    try {
      const found = this.concluded(pull, await this.seen(pull, repository));
      if (found.what === "opened") return this.opened(pull, found);
      return found.what === "other" ? { status: "mixed", reason: found.why } : { status: "failed", reason: err.message };
    } catch {
      return { status: "unknown", reason: err.message };
    }
  }

  // ---- what they share -------------------------------------------------------------------------------------------------------

  // The repository that was decided on, or why it is not to be had; throws when it could not be asked.
  private async repository(pull: Pull): Promise<HostedRepository | string> {
    const { pins } = pull;
    try {
      const found = await this.hosts.repository(pins);
      return found.id === pins.providerRepository ? found : `${repositoryWords(pins)} is another repository now than the one that was decided on`;
    } catch (err) {
      if (isSettled(err)) return err.message;
      throw err;
    }
  }

  private remote(pins: PullRequestPins): Promise<GitRemote> {
    return this.sources.pushRemote(pins.connector, pins.externalId);
  }

  private async tip(pins: PullRequestPins): Promise<string | null> {
    return (await this.git.tips(await this.remote(pins), [pins.headBranch])).at.get(pins.headBranch) ?? null;
  }

  private async seen({ pins }: Pull, repository: HostedRepository): Promise<SeenOutside> {
    const pulls = await repository.pulls(pins.headBranch);
    return { tip: await this.tip(pins), pulls };
  }

  private concluded({ pins, headCommit }: Pull, seen: SeenOutside): Concluded {
    return concluded({ headBranch: pins.headBranch, baseBranch: pins.baseBranch, headCommit }, seen);
  }

  private branchAs({ pins, headCommit }: Pull): { remoteRef: string; remoteSha: string; remoteTree: string; baseCommit: string } {
    return { remoteRef: `refs/heads/${pins.headBranch}`, remoteSha: headCommit, remoteTree: pins.candidateTree, baseCommit: pins.baseCommit };
  }

  private pushed(pull: Pull): DriverExecuteOutcome {
    return { ...this.branchAs(pull), status: "branch_pushed" };
  }

  private openedAs(pull: Pull, found: Extract<Concluded, { what: "opened" }>): Omit<Extract<DriverReadbackOutcome, { outcome: "confirmed" }>, "outcome"> {
    return { ...this.branchAs(pull), remoteRef: found.pull.url, pull: found.pull, providerPayload: { ...found.pull } };
  }

  private opened(pull: Pull, found: Extract<Concluded, { what: "opened" }>): DriverExecuteOutcome {
    return { ...this.openedAs(pull, found), status: "confirmed" };
  }
}

const of = (p: ExternalProposalRecord): { proposalId: string; orderId: string } => ({ proposalId: p.id, orderId: p.orderId });

function pullOf(proposal: ExternalProposalRecord): Pull {
  if (proposal.headCommit === null) throw new Error(`the proposal ${proposal.id} pins no commit`);
  return { proposal, pins: pinsOf(proposal.payload), headCommit: proposal.headCommit };
}

// Whether the branch it goes onto is where the change was verified.
function baseStands(pins: PullRequestPins, now: string | null): Preconditions {
  if (now === pins.baseCommit) return { ok: true };
  const where = `the branch ${pins.baseBranch} is ${now === null ? "not there any more" : `at ${now.slice(0, 12)} now`}`;
  return { ok: false, moved: true, reason: `${where}, and the change was verified on ${pins.baseCommit.slice(0, 12)}` };
}
