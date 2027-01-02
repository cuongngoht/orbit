// A PULL REQUEST IS PROPOSED (Factory context, application; ADR 0067 F8). The engineer's tool says which repository, which
// branch and in what words. Everything else is worked out here, from what Orbit Web keeps and from what the repository holds
// now, and none of it is asked of whoever proposes:
//
//   the change    the order's verified candidate: its tree, on the commit it was verified on
//   the place     a repository and a branch the project's binding names, as their provider has them
//   the commit    made here, of the patch: it must come to the very tree that was verified
//   the files     as git lists them, held against the project's rules
//
// What comes of it is one proposal with everything pinned. It waits for a person's approval of exactly that -- or, where the
// installation, the project, the policy and the change itself all let it, it is let go at once. Nothing is written out there
// by whoever proposes (pull-request-worker.ts does), and no transaction waits for a provider.
import { Inject, Injectable, Optional } from "@nestjs/common";
import { fingerprintOf } from "@orbit-web/governance-core";
import { isWorkforceId, type AccessConnector } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { jsonParam, pgCode, UNIQUE_VIOLATION } from "../../../infra/db/db.js";
import { sha256 } from "../../../infra/governance/stores.js";
import { redactSecrets } from "../../../infra/security/redact.js";
import { contextOf, type GovernanceContext } from "../../../modules/auth/principal.js";
import { writeRefusal } from "../../../modules/employee-access/connector-access.js";
import { EffectiveAccessService, repositoryNamed } from "../../../modules/employee-access/effective-access.service.js";
import type { PullRequestAsk } from "../../../modules/employee-access/factory-pr-gate.port.js";
import { asked } from "../../../modules/employee-access/provider-asks.js";
import { ApprovalService } from "../../../modules/governance/approvals.service.js";
import { SourcesService } from "../../../modules/sources/sources.module.js";
import type { RunToolScope } from "../../execution/application/connector-tools.port.js";
import { MANAGED_REPOSITORIES, type ManagedRepositories } from "../../execution/application/managed-repositories.port.js";
import type { ToolAnswer } from "../../execution/application/tools.service.js";
import { assertPerson, employeeActor, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, DomainError, invalid, missing, refused } from "../../shared/domain.js";
import { AssignmentRepository } from "../../work/infrastructure/repositories.js";
import { asEnvironment, fingerprintParamsFor, operationDigestOf, TARGET_ALLOWED_OPERATIONS, type DispatchIntentRecord, type ExternalProposalRecord } from "../domain/external-effects.js";
import { misnamed, validatePatchFidelity } from "../domain/git-ci.js";
import { judge, type Judged, type ProjectRules } from "../domain/project-rules.js";
import { AZURE_DESCRIPTION, commitMessageOf, descriptionOf, isCommit, pinsOf, repositoryWords, sentence, type PullRequestPins } from "../domain/pull-request.js";
import { notPlain } from "../domain/touched.js";
import { CandidateGit, patchDigestOf, type NotMade } from "../infrastructure/candidate-git.js";
import { EffectsRepository } from "../infrastructure/effects.repository.js";
import { FactoryRepository, type FactoryOrderStanding } from "../infrastructure/factory.repository.js";
import { PullRequestHosts, type HostedRepository } from "../infrastructure/pull-request.hosts.js";
import { NO_FURTHER } from "./delivery-gate.js";
import { EXTERNAL_EFFECT_DRIVER, type ExternalEffectDriver } from "./effect-driver.port.js";
import { FactoryVerifierService } from "./factory-verifier.service.js";
import { PullRequestRecord } from "./pull-request-record.js";
import { PULL_REQUEST_ENVIRONMENT, PullRequestRights, writeOf, type Standing } from "./pull-request-rights.js";
import { WorkspacePatches } from "./workspace-patch.js";

const DAY = 24 * 3_600_000;
// How long the engineer's tool waits for one that was let go at once, and how often it looks.
const SOON_MS = 25_000;
const POLL_MS = 500;

const PROVIDERS: Record<AccessConnector, string> = { github: "GitHub", azure: "Azure DevOps" };
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const short = (sha: string): string => sha.slice(0, 12);
const messageOf = (err: unknown): string => redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 400);

// The attempt that asks, and the work order it is at.
interface Work {
  readonly ctx: GovernanceContext;
  readonly orbitId: string;
  readonly employeeId: string;
  readonly scope: RunToolScope;
  readonly order: FactoryOrderStanding;
}

// The candidate as the control plane verified it.
interface Verified {
  readonly candidateTree: string;
  readonly baseCommit: string;
  readonly verification: string;
}

type Named = Pick<PullRequestPins, "connector" | "owner" | "project" | "repository" | "externalId" | "baseBranch" | "headBranch" | "title" | "body" | "commitMessage" | "draft">;

// What is to be proposed, before anybody out there is asked.
type Wanted = Named & Verified & { readonly repositoryId: string };

// The same, worked out: its commit is made.
interface Worked {
  readonly id: string;
  readonly at: string;
  readonly repositoryId: string;
  readonly headCommit: string;
  readonly pins: PullRequestPins;
}

interface Kept {
  readonly proposal: ExternalProposalRecord;
  // Why it waits for a person (null: it was let go).
  readonly asks: string | null;
}

const LAST: readonly (keyof Named | "candidateTree" | "baseCommit")[] = ["headBranch", "baseBranch", "candidateTree", "baseCommit", "title", "body", "commitMessage", "draft"];
const same = (a: PullRequestPins, b: Wanted): boolean => LAST.every((k) => a[k] === b[k]);

const summaryOf = (p: PullRequestPins): string => `Open a ${p.draft ? "draft " : ""}pull request on ${PROVIDERS[p.connector]} ${repositoryWords(p)} (${p.headBranch} → ${p.baseBranch}): "${p.title.length > 140 ? `${p.title.slice(0, 139)}…` : p.title}"`;

@Injectable()
export class PullRequestProposals {
  constructor(
    @Inject(FactoryRepository) private readonly factory: FactoryRepository,
    @Inject(FactoryVerifierService) private readonly verifier: FactoryVerifierService,
    @Inject(EffectsRepository) private readonly effects: EffectsRepository,
    @Inject(PullRequestRights) private readonly rights: PullRequestRights,
    @Inject(PullRequestRecord) private readonly record: PullRequestRecord,
    @Inject(EffectiveAccessService) private readonly access: EffectiveAccessService,
    @Inject(AssignmentRepository) private readonly assignments: AssignmentRepository,
    @Inject(ApprovalService) private readonly approvals: ApprovalService,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(PullRequestHosts) private readonly hosts: PullRequestHosts,
    @Inject(CandidateGit) private readonly git: CandidateGit,
    @Inject(SourcesService) private readonly sources: SourcesService,
    @Inject(WorkspacePatches) private readonly patches: WorkspacePatches,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(EXTERNAL_EFFECT_DRIVER) private readonly driver: ExternalEffectDriver,
    @Optional() @Inject(MANAGED_REPOSITORIES) private readonly managed: ManagedRepositories | null = null,
  ) {}

  // ---- by the engineer's tool --------------------------------------------------------------------------------------------------

  // Null: the attempt is at no work order's, and the connector goes on with it. What is refused is said to the engineer.
  async propose(ctx: GovernanceContext, orbitId: string, employeeId: string, scope: RunToolScope, ask: PullRequestAsk): Promise<ToolAnswer | null> {
    const order = await this.factory.orderForAssignment(orbitId, scope.assignmentId);
    if (order === null) return null;
    try {
      return await this.proposed({ ctx, orbitId, employeeId, scope, order }, ask);
    } catch (err) {
      if (err instanceof DomainError) return { text: err.message, isError: true };
      throw err;
    }
  }

  private async proposed(w: Work, ask: PullRequestAsk): Promise<ToolAnswer> {
    const { orbitId, order } = w;
    if (w.employeeId !== order.employeeId) throw refused("not_the_engineer", "This work order is its own engineer's: nobody else proposes its pull request.");
    if (!(await this.atWork(w))) throw conflictWith("attempt_over", "This attempt is not the one at work on the order any more, and proposes nothing.");
    await this.mayBegin(orbitId, order);
    const rules = await this.rights.rulesOf(orbitId, order);
    const wanted = await this.wanted(w, ask, await this.verified(orbitId, order.id), rules);
    const before = await this.before(orbitId, order, wanted);
    if (before !== null) return { text: before, isError: false };
    const spent = (await this.factory.repairs(orbitId, order.id, wanted.repositoryId))?.over ?? null;
    if (spent !== null) throw conflictWith("factory_repairs_spent", `Nothing was proposed, and no other pull request is for this work by itself: ${spent}. ${NO_FURTHER}`);
    const patch = await this.patchOf(w, ask, wanted.baseBranch);
    // GitHub or Azure DevOps is asked from here on.
    asked();
    const worked = await this.workedOut(order, wanted, rules, patch).catch((err: unknown) => this.movedOn(w, wanted, err));
    const kept = await this.keep(employeeActor(w.ctx, w.scope.runId), order, worked, { runId: w.scope.runId, atWork: () => this.atWork(w) });
    return kept.asks === null ? this.soon(kept.proposal) : { text: this.waitsFor(worked.pins, kept.proposal, kept.asks), isError: false };
  }

  private async atWork(w: Work): Promise<boolean> {
    return (await this.assignments.get(w.orbitId, w.order.rootAssignmentId))?.acting(w.scope.fence) === true;
  }

  // Whether a pull request is what this order may come to at all, and whether anything is begun now.
  private async mayBegin(orbitId: string, order: FactoryOrderStanding): Promise<void> {
    if (!TARGET_ALLOWED_OPERATIONS[order.deliveryTarget].includes("pull_request")) throw refused("delivery_target_forbids_pr", `Software Work Order ${order.id} has delivery target ${order.deliveryTarget}: remote branches and pull requests are forbidden. Submit a verified local handoff instead.`);
    if (order.over !== null || order.state === "ACCEPTED" || order.missionState === "completed") throw conflictWith("order_not_active", "This work order is over: nothing more is proposed for it.");
    const position = await this.factory.position(orbitId);
    if (position === null || position.suspendedAt !== null) throw conflictWith("factory_suspended", "The Software Factory is suspended: nothing is proposed until it goes on.");
    if (this.driver.serves?.("pull_request") !== true) throw new DomainError("unavailable", "driver_not_configured", "Nothing on this installation opens pull requests: no provider driver is configured for them.");
  }

  // Discovery, design and an independent verification stand before any pull request, and the verification is of the change
  // the work stands at.
  private async verified(orbitId: string, orderId: string): Promise<Verified> {
    const [evidence, checkpoints, receipts] = await Promise.all([this.factory.listEvidence(orbitId, orderId), this.factory.listCheckpoints(orbitId, orderId), this.factory.listVerificationReceipts(orbitId, orderId)]);
    if (!evidence.some((e) => e.classification === "OBSERVED")) throw conflictWith("discovery_evidence_missing", "PR refused by Software Factory Gate: complete DISCOVERY first (run Orbit Plugin discovery via orbit_engine_exec or record OBSERVED codebase evidence via factory_record_evidence).");
    if (!checkpoints.some((c) => c.stage === "DESIGN") && !evidence.some((e) => e.sourceKind.toLowerCase().includes("design"))) throw conflictWith("design_stage_missing", "PR refused by Software Factory Gate: complete DESIGN first (record your codebase integration plan mapped to acceptance criteria and call factory_advance_stage with stage='DESIGN').");
    const gate = await this.verifier.checkOrderGate(orbitId, orderId);
    if (!gate.ok) throw conflictWith("verification_gate_unmet", `PR refused by Software Factory Gate: control-plane verification has not passed (${gate.problems.join(" ")}). Commit your verified changes cleanly and call factory_verify_candidate before proposing a pull request.`);
    const candidateTree = checkpoints[0]?.candidateTree ?? null;
    const baseCommit = checkpoints.find((c) => c.candidateTree === candidateTree && c.baseCommit !== null)?.baseCommit ?? null;
    if (!isCommit(candidateTree) || !isCommit(baseCommit)) throw conflictWith("verified_tree_missing", "PR refused by Software Factory Gate: no verified candidate is pinned with the commit it was verified on. Run factory_verify_candidate first.");
    const passed = receipts.filter((r) => r.verdict === "PASS" && r.candidateTree === candidateTree && this.verifier.verifyReceiptSignature(r));
    const last = passed[0];
    const verification = last === undefined ? "PASS (control-plane verified)" : `PASS (${last.passedCount} passed / ${last.failedCount} failed / ${last.skippedCount} skipped across ${last.executedTests.join(", ")}; suite=${last.suiteKey}@${last.suiteVersion}; ${passed.length} signed receipt(s))`;
    return { candidateTree, baseCommit, verification: verification.slice(0, 1500) };
  }

  // The repository as the company registered it, and the branch the change goes onto: the one that was asked for, or where
  // the project's work starts, or the repository's default one.
  private async wanted(w: Work, ask: PullRequestAsk, verified: Verified, rules: ProjectRules): Promise<Wanted> {
    const map = (await this.access.ofEmployee(w.orbitId, w.employeeId))?.map;
    const held = map === undefined ? null : repositoryNamed(map, ask.connector, { owner: ask.owner, project: ask.project, name: ask.repository });
    if (map === undefined || held === null) throw refused("repository_not_registered", `${repositoryWords(ask)} is not among the company's repositories you may use.`);
    const { entry } = held;
    const baseBranch = ask.baseBranch ?? rules.config.baseBranches[0] ?? entry.defaultBranch;
    if (baseBranch === null) throw invalid("base_branch_unknown", `Name the branch the change goes onto (baseBranch): ${entry.fullName} names no default one.`);
    const { headBranch, title, body, commitMessage, draft, connector } = ask;
    const bad = misnamed({ headBranch, baseBranch });
    if (bad !== null) throw invalid("invalid_branch", bad);
    const wanted: Wanted = { ...verified, connector, owner: entry.owner, project: entry.project, repository: entry.name, externalId: entry.externalId, repositoryId: entry.id, baseBranch, headBranch, title, body, commitMessage, draft };
    const why = writeRefusal(map, writeOf(wanted));
    if (why !== null) throw refused("write_not_allowed", why);
    return wanted;
  }

  // What was proposed for this work and this repository before. The answer, when it is this very thing; nothing, when this one
  // may be proposed.
  private async before(orbitId: string, order: FactoryOrderStanding, wanted: Wanted): Promise<string | null> {
    const proposed = await this.effects.pullRequestProposals(orbitId, order.id, wanted.repositoryId);
    await this.noneYet(orbitId, proposed, wanted.candidateTree);
    for (const p of proposed) {
      const pins = pinsOf(p.payload);
      const again = same(pins, wanted);
      if (p.state === "approval_requested" || p.state === "proposed") return again ? this.waitsFor(pins, p, "it was proposed already") : null;
      if (p.state === "dispatched" || p.state === "reconciling") {
        if (again) return `Orbit Web is at it already: ${summaryOf(pins)}. factory_order_status says how it stands. Do not propose it again.`;
        throw underWay(pins);
      }
      if (again && p.approvalKey !== null && (await this.approvals.view(orbitId, p.approvalKey)).state === "rejected") throw conflictWith("not_approved", "A person of the account did not approve this very pull request. Change what stands against it, or say in your hand-in that it was not approved.");
    }
    return null;
  }

  // A verified candidate has one pull request in a repository, whatever its branch is called and whatever was proposed since.
  private async noneYet(orbitId: string, proposed: readonly ExternalProposalRecord[], tree: string): Promise<void> {
    const opened = proposed.find((p) => p.state === "completed" && pinsOf(p.payload).candidateTree === tree);
    if (opened === undefined) return;
    throw conflictWith("already_proposed", `The verified candidate ${short(tree)} has its pull request already${await this.addressOf(orbitId, opened.orderId, opened.id)}. A further change is verified as a candidate of its own, and gets another.`);
  }

  private async addressOf(orbitId: string, orderId: string, proposalId: string): Promise<string> {
    const pull = (await this.effects.pullRequestsOf(orbitId, orderId)).find((x) => x.proposalId === proposalId);
    return pull === undefined ? "" : `: ${pull.url}`;
  }

  private async patchOf(w: Work, ask: PullRequestAsk, baseBranch: string): Promise<string> {
    const checked = validatePatchFidelity(ask.patch ?? (await this.extracted(w, ask, baseBranch)));
    if (!checked.ok) throw invalid("invalid_patch", checked.errors.join(" "));
    return checked.normalizedPatch;
  }

  private async extracted(w: Work, ask: PullRequestAsk, baseBranch: string): Promise<string> {
    if (ask.repositoryLeaf === null) throw invalid("patch_missing", "Provide either `repositoryLeaf` (preferred: extracts diff directly from /work/repos/<leaf>) or `patch` (non-empty unified diff text, max 512 KiB).");
    const found = await this.patches.extract(w.scope, { repositoryLeaf: ask.repositoryLeaf, baseBranch, orbitTaskId: ask.orbitTaskId });
    if (!found.ok) throw invalid("no_workspace_patch", found.message);
    return found.patch;
  }

  // The branch it goes onto moved since the candidate was verified: that verification counts for nothing now. The engineer's
  // copy is brought up to date, so that they can work what came into the change.
  private async movedOn(w: Work, wanted: Wanted, err: unknown): Promise<never> {
    if (!(err instanceof DomainError) || err.code !== "base_moved") throw err;
    const work = { orbitId: w.orbitId, employeeId: w.employeeId, assignmentId: w.order.rootAssignmentId, runId: w.scope.runId };
    const copy = await this.managed?.refresh(work, wanted.repositoryId, wanted.baseBranch).catch(() => null);
    const what =
      copy === undefined || copy === null
        ? `Your copy of it could not be brought up to date just now: try again in a few minutes. If it stays so, say in your hand-in which commit your change stands on.`
        : `Your copy holds what came since. In /work/repos/${copy.leaf}: \`git fetch managed\`, bring \`upstream/${wanted.baseBranch}\` into your branch, run the checks, commit, call factory_verify_candidate again, then propose the pull request.`;
    throw conflictWith("base_moved", `${err.message} Nothing was proposed. ${what}`);
  }

  // One that was let go at once is waited for a little: most are open in seconds, and the engineer can say so.
  private async soon(p: ExternalProposalRecord): Promise<ToolAnswer> {
    const pins = pinsOf(p.payload);
    const until = performance.now() + SOON_MS;
    let i: DispatchIntentRecord | null;
    for (;;) {
      i = await this.effects.intentOfProposal(p.orbitId, p.id);
      if (i === null || i.dueAt === null || performance.now() >= until) break;
      await sleep(POLL_MS);
    }
    if (i?.state === "completed") return { text: `The pull request is open${await this.addressOf(p.orbitId, p.orderId, p.id)} (${pins.headBranch} → ${pins.baseBranch} on ${repositoryWords(pins)}, of the verified tree ${short(pins.candidateTree)}).`, isError: false };
    if (i !== null && i.dueAt === null) return { text: `The pull request was not opened: ${i.errorDetail ?? i.state}`, isError: true };
    return { text: `The account's policy and the project let it go without a person's approval. Orbit Web is making ${pins.headBranch} on ${repositoryWords(pins)} and opening its pull request. factory_order_status says how it stands. Do not propose it again.`, isError: false };
  }

  private waitsFor(pins: PullRequestPins, p: ExternalProposalRecord, why: string): string {
    const { files, insertions, deletions } = pins.change;
    return `Proposed, and it waits for a person (approval ${p.approvalKey ?? "asked for"}), because ${why}: ${summaryOf(pins)} -- ${files} file(s), +${insertions} -${deletions}, the verified tree ${short(pins.candidateTree)}. Nothing was pushed yet: Orbit Web makes the branch and opens the pull request once a person approves it, in Needs me or in Governance → Approvals. Do not wait for it. Name approval ${p.approvalKey ?? ""} in your hand-in.`;
  }

  // ---- by a person -------------------------------------------------------------------------------------------------------------

  // One that came to nothing, proposed as it was: the same change, worked out anew against what the repository holds now. It
  // is asked about again, whoever let the first one go.
  async again(actor: Actor, proposalId: string): Promise<{ orderId: string }> {
    assertPerson(actor, "proposes a pull request again");
    const orbitId = actor.command.orbitId;
    const p = isWorkforceId(proposalId) ? await this.effects.proposal(orbitId, proposalId) : null;
    const order = p === null ? null : await this.factory.orderById(orbitId, p.orderId);
    if (p === null || order === null || p.operationKind !== "pull_request") throw missing("The pull request");
    if (p.state !== "failed" && p.state !== "cancelled" && p.state !== "superseded") throw conflictWith("not_over", "What becomes of this pull request is still open: it is proposed again only once it came to nothing.");
    await this.mayBegin(orbitId, order);
    const pins = pinsOf(p.payload);
    const verified = await this.verified(orbitId, order.id);
    if (verified.candidateTree !== pins.candidateTree || verified.baseCommit !== pins.baseCommit) throw conflictWith("candidate_moved", "The work has another verified candidate now. Its engineer proposes that one.");
    const wanted: Wanted = { ...pins, ...verified, repositoryId: p.repositoryId ?? "" };
    const live = (await this.effects.pullRequestProposals(orbitId, order.id, wanted.repositoryId)).find((x) => x.state === "approval_requested" || x.state === "dispatched" || x.state === "reconciling");
    if (live !== undefined) throw underWay(pinsOf(live.payload));
    const worked = await this.workedOut(order, wanted, await this.rights.rulesOf(orbitId, order), pins.patch);
    await this.keep(actor, order, worked, { runId: p.runId ?? "", atWork: () => Promise.resolve(true) });
    return { orderId: order.id };
  }

  // ---- what both come to ---------------------------------------------------------------------------------------------------------

  // The change as its repository would take it now: everything out there that is asked before a proposal is made of it.
  private async workedOut(order: FactoryOrderStanding, wanted: Wanted, rules: ProjectRules, patch: string): Promise<Worked> {
    const words = repositoryWords(wanted);
    const { connector, externalId, headBranch, baseBranch } = wanted;
    const { repository, names, remote, tips } = await this.outside(words, async () => {
      const found = await this.hosts.repository(wanted);
      const listed = (await this.sources.branches(connector, externalId)).branches;
      const at = await this.sources.pushRemote(connector, externalId);
      return { repository: found, names: listed, remote: at, tips: await this.git.tips(at, [baseBranch, headBranch]) };
    });
    if (repository.closed !== null) throw conflictWith("repository_closed", `Nothing can be written to ${words}: ${repository.closed}.`);
    const place = { repositoryId: wanted.repositoryId, headBranch, baseBranch, defaultBranch: repository.defaultBranch, protectedBranches: names.filter((b) => b.protected).map((b) => b.name) };
    allowed(judge(rules, { ...place, touched: [] }));
    if (tips.at.has(headBranch) || names.some((b) => b.name.toLowerCase() === headBranch.toLowerCase())) throw conflictWith("branch_exists", `There is a branch ${headBranch} on ${words} already, and Orbit Web never writes over one: choose another name.`);
    const now = tips.at.get(baseBranch) ?? null;
    if (now === null) throw conflictWith("base_missing", `There is no branch ${baseBranch} on ${words}.`);
    if (now !== wanted.baseCommit) throw conflictWith("base_moved", `${baseBranch} on ${words} is at ${short(now)} now, and the change was verified on ${short(wanted.baseCommit)}: what was verified is not what would come of it.`);

    const of = { proposalId: randomUUID(), orderId: order.id };
    const at = this.clock.now().toISOString();
    const made = await this.outside(words, () => this.git.make(remote, { baseBranch, baseCommit: wanted.baseCommit, tree: wanted.candidateTree, patch, message: commitMessageOf(wanted, of), at }));
    if (!made.ok) throw notMade(made, words);
    try {
      const odd = notPlain(made.touched);
      if (odd.length > 0) throw refused("not_plain_files", `A pull request of the Factory's holds plain files alone, and ${odd.slice(0, 5).join("; ")}.`);
      const touched = made.touched.map((f) => f.path);
      const guarded = allowed(judge(rules, { ...place, touched }));
      const pins = this.pinned(wanted, repository, patch, { touched, guarded, change: made.change });
      if (connector === "azure" && descriptionOf(pins, of).length > AZURE_DESCRIPTION) throw invalid("description_too_long", `Azure DevOps takes a description of at most ${AZURE_DESCRIPTION} characters, and this one comes to ${descriptionOf(pins, of).length} with what Orbit Web adds: shorten the body.`);
      return { id: of.proposalId, at, repositoryId: wanted.repositoryId, headCommit: made.commit, pins };
    } finally {
      await made.release();
    }
  }

  private pinned(w: Wanted, repository: HostedRepository, patch: string, of: Pick<PullRequestPins, "touched" | "guarded" | "change">): PullRequestPins {
    const { repositoryId: _, ...named } = w;
    return { ...named, providerRepository: repository.id, defaultBranch: repository.defaultBranch, patch, patchDigest: patchDigestOf(patch), ...of };
  }

  // What a provider or git could not answer is said as what it is: nothing was proposed, and it may be asked again.
  private async outside<T>(words: string, ask: () => Promise<T>): Promise<T> {
    try {
      return await ask();
    } catch (err) {
      if (err instanceof DomainError) throw err;
      throw new DomainError("unavailable", "provider_not_answering", sentence(`${words} could not be asked: ${messageOf(err)}`) + " Nothing was proposed.");
    }
  }

  // The proposal, and in the same transaction what comes of it: its approval asked for, or its intent. Whether it may be is
  // asked once more here, where it counts.
  private async keep(actor: Actor, order: FactoryOrderStanding, w: Worked, of: { runId: string; atWork: () => Promise<boolean> }): Promise<Kept> {
    return this.governance.command(actor, "factory.pull_request.propose", order.id, async () => {
      const orbitId = actor.command.orbitId;
      await this.governance.holdChain(actor);
      if (actor.owner !== null) await this.governance.authorize(actor, "factory.manage", order.id, { account: orbitId, order: order.id });
      if (!(await of.atWork())) throw conflictWith("attempt_over", "This attempt is not the one at work on the order any more, and proposes nothing.");
      const p = this.asKept(order, w, of.runId);
      const may = await this.rights.standing(orbitId, p, true);
      if (!may.ok) throw this.notAllowed(may);
      const asks = may.asks ?? (actor.owner === null ? null : "it is proposed again");
      const inPlaceOf = await this.madeRoom(orbitId, order, w);
      const kept = await this.inserted(orbitId, { ...p, requestedBy: actor.command.actor, automatic: asks === null, decisionKey: may.decisionId, state: asks === null ? "dispatched" : "proposed" }, w);
      if (inPlaceOf !== null) await this.effects.writeProposal(inPlaceOf, { supersededBy: kept.id }, w.at);
      await this.governance.recorded(actor, "factory.pull_request.propose", "factory_proposal", kept.id, 1, `${kept.providerTarget}: ${w.pins.headBranch} → ${w.pins.baseBranch} at ${short(w.headCommit)}`);
      if (asks === null) {
        await this.record.letGo(kept, may.decisionId ?? "");
        return { proposal: kept, asks };
      }
      const { pins } = w;
      const approval = await this.approvals.request(contextOf({ kind: "agent", binding: may.binding }), {
        action: kept.actionKind,
        environment: kept.environment,
        fingerprint: kept.fingerprint,
        params: { ...this.readBy(kept, pins), missionId: order.missionId, why: asks },
        summary: summaryOf(pins),
        decisionId: may.decisionId,
        workspaceId: null,
        agentId: may.binding.agentId,
        runId: may.binding.runId,
        change: { commits: 1, ...pins.change },
      });
      const waiting = await this.effects.writeProposal(kept, { state: "approval_requested", approvalKey: approval.id }, w.at);
      if (waiting === null) throw conflictWith("changed_meanwhile", "The proposal changed while it was made: propose it again.");
      await this.record.waits(waiting);
      return { proposal: waiting, asks };
    });
  }

  private notAllowed(may: Extract<Standing, { ok: false }>): DomainError {
    if (may.then === "waits") return conflictWith("factory_suspended", sentence(may.why));
    const err = refused("pull_request_not_allowed", `The pull request may not be proposed: ${sentence(may.why)}`);
    return may.decision === undefined ? err : this.governance.refusedOn(may.decision, err);
  }

  private asKept(order: FactoryOrderStanding, w: Worked, runId: string) {
    const p = {
      id: w.id,
      orderId: order.id,
      actionKind: "repository.pull_request" as const,
      operationKind: "pull_request" as const,
      environment: PULL_REQUEST_ENVIRONMENT,
      providerTarget: repositoryWords(w.pins),
      // As it will be read back: what the digest is of.
      payload: JSON.parse(jsonParam(w.pins)) as Record<string, unknown>,
      preconditions: {},
      runId,
      repositoryId: w.repositoryId,
      bindingId: order.projectBindingId,
      employeeId: order.employeeId,
      headBranch: w.pins.headBranch,
      headCommit: w.headCommit,
      expiresAt: new Date(Date.parse(w.at) + DAY).toISOString(),
    };
    const operationDigest = operationDigestOf(p, sha256);
    return { ...p, operationDigest, fingerprint: fingerprintOf(p.actionKind, asEnvironment(p.environment), fingerprintParamsFor({ ...p, operationDigest }), sha256) };
  }

  private async inserted(orbitId: string, p: Omit<Parameters<EffectsRepository["insertProposal"]>[1], "bindingRevision">, w: Worked): Promise<ExternalProposalRecord> {
    const bindingRevision = p.bindingId === null || p.bindingId === undefined ? null : ((await this.factory.getBinding(orbitId, p.bindingId))?.revision ?? null);
    try {
      return await this.effects.insertProposal(orbitId, { ...p, bindingRevision }, w.at);
    } catch (err) {
      if (pgCode(err) === UNIQUE_VIOLATION) throw conflictWith("branch_taken", `Another pull request on ${repositoryWords(w.pins)} is proposed already that would make the branch ${w.pins.headBranch}, or is of this very candidate: choose another name, or see factory_order_status.`);
      throw err;
    }
  }

  // One pull request of a work is before a person at a time, for each repository: the newer takes the place of the one that
  // still waits. One that is being opened is not taken back so. (What was asked before it was worked out is asked again: two
  // may have been worked out side by side.)
  private async madeRoom(orbitId: string, order: FactoryOrderStanding, w: Worked): Promise<ExternalProposalRecord | null> {
    const proposed = await this.effects.pullRequestProposals(orbitId, order.id, w.repositoryId);
    await this.noneYet(orbitId, proposed, w.pins.candidateTree);
    let last: ExternalProposalRecord | null = null;
    for (const read of proposed) {
      if (read.state === "dispatched" || read.state === "reconciling") throw underWay(pinsOf(read.payload));
      if (read.state !== "approval_requested" && read.state !== "proposed") continue;
      const h = await this.record.hold(orbitId, read.id);
      if (h === null || (h.proposal.state !== "approval_requested" && h.proposal.state !== "proposed")) continue;
      last = (await this.record.ended(h, { state: "superseded", why: "Another pull request of this work was proposed in its place.", quiet: true }))?.proposal ?? null;
    }
    return last;
  }

  // What a person reads before they decide.
  private readBy(p: ExternalProposalRecord, pins: PullRequestPins): Record<string, string | number | boolean | null> {
    return {
      proposalId: p.id,
      orderId: p.orderId,
      connector: pins.connector,
      repository: p.providerTarget,
      baseBranch: pins.baseBranch,
      headBranch: pins.headBranch,
      baseCommit: pins.baseCommit,
      headCommit: p.headCommit,
      candidateTree: pins.candidateTree,
      operationDigest: p.operationDigest,
      title: pins.title,
      body: descriptionOf(pins, { proposalId: p.id, orderId: p.orderId }),
      commitMessage: pins.commitMessage,
      draft: pins.draft,
      ...(pins.guarded.length === 0 ? {} : { guardedPaths: pins.guarded.length > 50 ? `${pins.guarded.slice(0, 50).join("\n")}\n… and ${pins.guarded.length - 50} more` : pins.guarded.join("\n") }),
      verifiedCandidateTree: pins.candidateTree,
      verificationSummary: pins.verification,
      patch: pins.patch,
    };
  }
}

const underWay = (p: PullRequestPins): DomainError => conflictWith("pull_request_under_way", `A pull request of this work is under way on ${repositoryWords(p)} (${p.headBranch} → ${p.baseBranch}), and another can only follow once what becomes of it is known. factory_order_status says how it stands.`);

function allowed(j: Judged): string[] {
  if (j.refusal !== null) throw refused(j.refusal.code, j.refusal.message);
  return j.guarded;
}

// Why the commit could not be made, as the engineer can act on it.
function notMade(m: NotMade, words: string): DomainError {
  const why = sentence(`${words}: ${m.why}`);
  if (m.passes) return new DomainError("unavailable", m.code, `${why} Nothing was proposed.`);
  if (m.moved) return conflictWith(m.code, why);
  if (m.code === "changes_nothing") return invalid(m.code, why);
  return conflictWith(m.code, `${why} What is proposed is exactly what was verified: change nothing after factory_verify_candidate, commit cleanly, and verify again before proposing.`);
}
