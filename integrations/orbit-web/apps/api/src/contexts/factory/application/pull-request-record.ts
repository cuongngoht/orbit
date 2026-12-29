// WHAT BECOMES OF A PULL REQUEST, WRITTEN DOWN (Factory context, application; ADR 0067 F8): the one place where one is moved
// from where it stands to where it stands next. Every move is written with what follows from it in the same transaction --
// the work order's timeline and evidence, what waits for a person, the record, the office's pages -- so nobody is told
// another story than what is kept.
//
//   pending → in flight → pending again at its next step → … → opened
//                       ↘ unknown (nobody answered): read back, never sent again by itself
//                       ↘ a person has to say
//
// Whoever moves one holds the account's audit chain, and read the rows after that (`hold`). A row that moved since it was
// read is left alone: the answer is null, and whoever was second does nothing.
//
// Only a person's word asks for the worker (`wake`). What the worker moved itself it goes on with; and where it stopped, the
// keeper finds it by its time. Whoever changed what one stands on has each asked about at once (`lookAgain`): what may not go
// any more ends then, and does not come back once it may again.
import { Inject, Injectable, Logger } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Db } from "../../../infra/db/db.js";
import { AuditService } from "../../../modules/governance/audit.service.js";
import { systemActor, type Actor } from "../../shared/application/commands.js";
import { JobQueue } from "../../shared/infrastructure/jobs.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { DecisionRepository } from "../../work/infrastructure/decisions.js";
import { operationKeyOf, type DispatchIntentRecord, type EffectStep, type ExternalAttemptRecord, type ExternalProposalRecord } from "../domain/external-effects.js";
import { endOf } from "../domain/order-end.js";
import { pinsOf, type PullRequestPins, type SeenPullRequest } from "../domain/pull-request.js";
import { EffectsRepository, type IntentChange } from "../infrastructure/effects.repository.js";
import { FactoryRepository, type FactoryOrderStanding } from "../infrastructure/factory.repository.js";
import { DeliveryStanding } from "./delivery-standing.js";
import { FactoryOrchestratorService } from "./factory-orchestrator.service.js";
import { ProposalApprovals } from "./proposal-approvals.js";

// One job for each time an intent may be taken up, or is only asked about (`asked`); it holds ids only.
export const PULL_REQUEST_JOB = "factory.pull_request";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
// How long whoever took one up has it: longer than anything it asks may take (a push, reading it back, opening it).
export const LEASE_MS = 5 * MINUTE;
// How long one that was let go may still be begun.
export const VALID_MS = DAY;

// Nobody has it any more.
const FREE = { leaseToken: null, leaseExpiresAt: null } as const;
// Who settles what no person did.
const BY = "system:factory-pull-requests";

const iso = (at: number): string => new Date(at).toISOString();
const brief = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 300);

// The decision in Needs me about one whose fate nobody but a person can say.
export const reconcileKey = (intentId: string): string => `factory:reconcile:${intentId}`;

export interface HeldProposal {
  readonly proposal: ExternalProposalRecord;
  readonly intent: DispatchIntentRecord | null;
}

export interface HeldIntent {
  readonly proposal: ExternalProposalRecord;
  readonly intent: DispatchIntentRecord;
}

// What was read of a branch out there.
export interface SeenBranch {
  readonly remoteRef: string;
  readonly remoteSha: string | null;
  readonly remoteTree: string | null;
  readonly baseCommit: string | null;
}

export interface Ended {
  readonly state: "cancelled" | "failed" | "superseded";
  readonly why: string;
  readonly supersededBy?: string | null;
  // The try it ended with, which came to nothing.
  readonly attempt?: ExternalAttemptRecord | null;
  // Who ended it (null: Orbit Web, by what it found).
  readonly by?: string | null;
  // How long its approval is still let stand (proposal-approvals.ts).
  readonly approvalStandsMs?: number;
  // Something else is said of the work in the same transaction, and tells this with it.
  readonly quiet?: boolean;
}

// One thing said of it wherever it is followed.
interface Told {
  readonly phase: string;
  readonly step: EffectStep;
  // Of the attempt or of the whole, for the record; null: nothing was settled, so nothing is recorded.
  readonly settled: string | null;
  readonly cause?: string | null;
  // The order's timeline: what happened, and what it waits for now (null: nothing of this).
  readonly line: string | null;
  readonly waits?: string | null;
  readonly decision?: string | null;
  readonly url?: string | null;
}

const wayOf = (p: PullRequestPins): string => `${p.headBranch} → ${p.baseBranch}`;

// Work that is over keeps the story it ended with.
const goesOn = (o: FactoryOrderStanding): boolean => endOf(o) === null;

@Injectable()
export class PullRequestRecord {
  private readonly logger = new Logger("FactoryPullRequests");

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(EffectsRepository) private readonly effects: EffectsRepository,
    @Inject(FactoryRepository) private readonly factory: FactoryRepository,
    @Inject(FactoryOrchestratorService) private readonly orchestrator: FactoryOrchestratorService,
    @Inject(DecisionRepository) private readonly decisions: DecisionRepository,
    @Inject(DeliveryStanding) private readonly standing: DeliveryStanding,
    @Inject(ProposalApprovals) private readonly approvals: ProposalApprovals,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  now(): number {
    return this.clock.now().getTime();
  }

  // ---- reading -----------------------------------------------------------------------------------------------------------------

  // One and its intent, held until the transaction ends: the account's chain first, whoever asks.
  async hold(orbitId: string, proposalId: string): Promise<HeldProposal | null> {
    await this.audit.holdChain(orbitId);
    const proposal = await this.effects.proposal(orbitId, proposalId, true);
    return proposal === null ? null : { proposal, intent: await this.effects.intentOfProposal(orbitId, proposalId, true) };
  }

  // The same, asked for by its intent as it was read: null when it is not at that any more.
  async holdAsRead(read: DispatchIntentRecord): Promise<HeldIntent | null> {
    const h = await this.hold(read.orbitId, read.proposalId);
    return h === null || h.intent === null || h.intent.version !== read.version ? null : { proposal: h.proposal, intent: h.intent };
  }

  // ---- moving ------------------------------------------------------------------------------------------------------------------

  // Put before a person: nothing of it is out there, and nothing is until they decide.
  async waits(p: ExternalProposalRecord): Promise<void> {
    const pins = pinsOf(p.payload);
    await this.tell({ proposal: p, intent: null }, { phase: "proposed", step: "branch", settled: null, line: `Pull request proposed on ${p.providerTarget} (${wayOf(pins)})`, waits: "A person of the account decides on its pull request", decision: p.approvalKey });
  }

  // Let go: what lets it is the approval that was spent on it, or the policy's decision. The worker takes it from here.
  async letGo(p: ExternalProposalRecord, key: string): Promise<DispatchIntentRecord> {
    const now = this.now();
    const intent = await this.effects.insertIntent(p.orbitId, { id: randomUUID(), proposalId: p.id, orderId: p.orderId, approvalKey: key, operationKey: operationKeyOf(p), step: "branch", validUntil: iso(now + VALID_MS), dueAt: iso(now) }, iso(now));
    await this.wake(intent);
    await this.tell({ proposal: p, intent }, { phase: "intent_created", step: "branch", settled: null, line: p.automatic ? `Pull request let go by the account's policy and the project's binding (decision ${key})` : `Pull request let go by approval ${key}` });
    return intent;
  }

  // Taken up: the lease is this worker's, and the try is written down before anybody out there is asked.
  async begun(h: HeldIntent): Promise<{ held: HeldIntent; attempt: ExternalAttemptRecord } | null> {
    const now = this.now();
    const until = iso(now + LEASE_MS);
    const intent = await this.effects.writeIntent(h.intent, { state: "in_flight", leaseToken: `lease-${randomUUID()}`, leaseExpiresAt: until, dueAt: until }, iso(now));
    if (intent === null) return null;
    return { held: { proposal: h.proposal, intent }, attempt: await this.effects.insertAttempt(intent, randomUUID(), iso(now)) };
  }

  // Its branch is out there, at the commit that was decided on. What is left is the pull request.
  async branched(h: HeldIntent, attempt: ExternalAttemptRecord | null, seen: SeenBranch, by: string | null = null): Promise<HeldIntent | null> {
    const at = iso(this.now());
    await this.settleAttempt(attempt, "confirmed", at, { ...seen, by });
    const next = await this.move(h, "dispatched", { state: "pending", step: "pull_request", branchAt: h.intent.branchAt ?? at, dueAt: at, tries: 0, errorDetail: null, resultSummary: { ...seen } }, at);
    if (next === null) return null;
    const pins = pinsOf(h.proposal.payload);
    await this.tell(next, { phase: "branch_created", step: "branch", settled: "confirmed", line: `Branch ${pins.headBranch} made on ${h.proposal.providerTarget} at ${(seen.remoteSha ?? "").slice(0, 12)}` });
    return next;
  }

  // The try that made it was one nobody answered: a person's look found its branch.
  async branchKnown(attempt: ExternalAttemptRecord, seen: SeenBranch, by: string): Promise<void> {
    await this.settleAttempt(attempt, "confirmed", iso(this.now()), { ...seen, by });
  }

  // What a person's own look showed, written down: nothing is begun by it. (`branch`: its branch is there.)
  async looked(h: HeldIntent, why: string, branch = false): Promise<HeldIntent | null> {
    const at = iso(this.now());
    const next = await this.move(h, h.proposal.state, { state: h.intent.state, dueAt: h.intent.dueAt, errorDetail: why, ...(branch ? { step: "pull_request", branchAt: h.intent.branchAt ?? at } : {}) }, at);
    if (next !== null && h.intent.state === "needs_human_reconciliation") await this.asks(next, why);
    if (next !== null) await this.pages(next.proposal);
    return next;
  }

  // It is open, as its provider has it: of its own branch, at its own commit.
  async opened(h: HeldIntent, attempt: ExternalAttemptRecord | null, pull: SeenPullRequest, by: string | null = null): Promise<HeldIntent | null> {
    const at = iso(this.now());
    const { proposal: p } = h;
    const pins = pinsOf(p.payload);
    const seen: SeenBranch = { remoteRef: pull.url, remoteSha: p.headCommit, remoteTree: pins.candidateTree, baseCommit: pins.baseCommit };
    await this.settleAttempt(attempt, "confirmed", at, { ...seen, by });
    const next = await this.move(h, "completed", { state: "completed", step: "pull_request", branchAt: h.intent.branchAt ?? at, dueAt: null, tries: 0, errorDetail: null, resultSummary: { ...seen, number: pull.number, state: pull.state } }, at);
    if (next === null) return null;
    await this.effects.insertPullRequest(
      p.orbitId,
      { ...pull, id: randomUUID(), orderId: p.orderId, proposalId: p.id, intentId: h.intent.id, repositoryId: p.repositoryId ?? "", provider: pins.connector === "azure" ? "azure_devops" : "github", providerRepository: pins.providerRepository, pinnedCommit: p.headCommit ?? "", baseCommit: pins.baseCommit, tree: pins.candidateTree, seenAt: at, openedAt: at },
      at,
    );
    await this.decisions.close(p.orbitId, reconcileKey(h.intent.id), "resolved", `Pull request ${pull.number} is there: ${pull.url}`, by);
    await this.tell(next, { phase: "completed", step: "pull_request", settled: "opened", line: `Pull request opened: ${pull.url} (${wayOf(pins)}) on ${p.providerTarget}`, url: pull.url });
    await this.shown(next.proposal, pins, pull, at);
    return next;
  }

  // Sent, and nobody said what came of it. It is read back; until then nothing more of it is sent.
  async unknown(h: HeldIntent, attempt: ExternalAttemptRecord | null, why: string): Promise<HeldIntent | null> {
    const at = iso(this.now());
    await this.settleAttempt(attempt, "unknown", at, null, why);
    const next = await this.move(h, "reconciling", { state: "unknown", dueAt: at, tries: 0, errorDetail: why }, at);
    if (next === null) return null;
    await this.tell(next, { phase: "unknown", step: h.intent.step, settled: "unknown", cause: why, line: `Not known yet: ${why}` });
    return next;
  }

  // Nothing was begun, or nothing could be read: taken up again then (null: not by itself).
  async later(h: HeldIntent, why: string | null, at: number | null, o: { tries?: number; attempt?: ExternalAttemptRecord | null } = {}): Promise<HeldIntent | null> {
    const now = iso(this.now());
    await this.settleAttempt(o.attempt ?? null, "failed", now, null, why);
    const state = h.intent.state === "in_flight" ? "pending" : h.intent.state;
    const next = await this.move(h, h.proposal.state, { state, dueAt: at === null ? null : iso(at), tries: o.tries ?? h.intent.tries, errorDetail: why }, now);
    if (next !== null) await this.pages(next.proposal);
    return next;
  }

  // Whatever was sent is certainly not there: its next step may be begun (again).
  async goesOn(h: HeldIntent, lost: ExternalAttemptRecord | null, by: string | null = null): Promise<HeldIntent | null> {
    const now = this.now();
    if (lost !== null && lost.state !== "confirmed" && lost.reconciledAt === null) await this.effects.writeAttempt(lost, { state: "failed", reconciledAt: iso(now), reconciledBy: by ?? BY, endedAt: lost.endedAt ?? iso(now) });
    const next = await this.move(h, "dispatched", { state: "pending", dueAt: iso(now), tries: 0, errorDetail: null, ...(by === null ? {} : await this.anew(h.proposal, now)) }, iso(now));
    if (next === null) return null;
    if (by !== null) {
      await this.wake(next.intent);
      await this.decisions.close(next.proposal.orbitId, reconcileKey(next.intent.id), "resolved", "Orbit Web goes on with it.", by);
    }
    await this.pages(next.proposal);
    return next;
  }

  // A person who has it go on lets it go anew: it has as long as it had then, and goes by how things stand now.
  private async anew({ orbitId, orderId }: ExternalProposalRecord, now: number): Promise<IntentChange> {
    const project = (await this.factory.orderById(orbitId, orderId))?.projectBindingId ?? null;
    return {
      validUntil: iso(now + VALID_MS),
      suspendedCount: (await this.factory.position(orbitId))?.suspendedCount ?? 0,
      bindingRevision: project === null ? 0 : ((await this.factory.getBinding(orbitId, project))?.revision ?? 0),
    };
  }

  // Somebody changed what the account's pull requests stand on: each that is not settled is asked about now, by a job of its
  // own (one after the other, none holding what another waits for). Nobody out there is asked anything by it.
  async lookAgain(orbitId: string): Promise<void> {
    for (const intentId of await this.effects.underWay(orbitId)) await this.jobs.enqueue(orbitId, PULL_REQUEST_JOB, `${intentId}:asked:${randomUUID()}`, { intentId, asked: true });
  }

  // Nothing Orbit Web can read settles it, what stands out there is not what was decided on, or whether it is still wanted
  // is not Orbit Web's to say.
  async needsAPerson(h: HeldIntent, attempt: ExternalAttemptRecord | null, why: string): Promise<HeldIntent | null> {
    const at = iso(this.now());
    const { proposal: p } = h;
    await this.settleAttempt(attempt, "ambiguous", at, null, why);
    const next = await this.move(h, "reconciling", { state: "needs_human_reconciliation", dueAt: null, errorDetail: why }, at);
    if (next === null) return null;
    await this.asks(next, why);
    await this.tell(next, { phase: "needs_human_reconciliation", step: h.intent.step, settled: "needs_a_person", cause: why, line: `The pull request of ${pinsOf(p.payload).headBranch} on ${p.providerTarget} needs a person`, waits: why, decision: h.intent.id });
    return next;
  }

  // The decision in Needs me, with why as it is known now.
  private async asks({ proposal: p, intent: i }: HeldIntent, why: string): Promise<void> {
    const order = await this.factory.orderById(p.orbitId, p.orderId);
    if (order === null) return;
    await this.decisions.open({
      orbitId: p.orbitId,
      kind: "reconciliation",
      missionId: order.missionId,
      assignmentId: order.rootAssignmentId,
      title: `Say what becomes of a pull request: ${pinsOf(p.payload).headBranch} on ${p.providerTarget}`,
      reason: why,
      waiting: null,
      deadline: null,
      pin: { assignmentVersion: null, handoffDigest: null, deliveryId: null },
      dedupKey: reconcileKey(i.id),
    });
  }

  // Called off while somebody out there may have it, by its owner or by what they changed: nothing more of it is written, and
  // it is still read.
  async calledOff(h: HeldIntent, why: string): Promise<HeldIntent | null> {
    const at = iso(this.now());
    const proposal = await this.effects.writeProposal(h.proposal, { state: "reconciling", cancelledAt: at, endedReason: why }, at);
    if (proposal === null) return null;
    await this.pages(proposal);
    return { ...h, proposal };
  }

  // It comes to nothing, or to no more than it did.
  async ended(h: HeldProposal, end: Ended): Promise<HeldProposal | null> {
    const at = iso(this.now());
    const { proposal: p, intent: i } = h;
    const pins = pinsOf(p.payload);
    const why = `${end.why}${i !== null && i.branchAt !== null ? ` Its branch ${pins.headBranch} stays on ${p.providerTarget}, at ${(p.headCommit ?? "").slice(0, 12)}: nothing of Orbit Web's removes it.` : ""}`;
    await this.settleAttempt(end.attempt ?? null, "failed", at, null, why);
    const intent = i === null ? null : await this.effects.writeIntent(i, { ...FREE, state: end.state === "failed" ? "failed" : "cancelled", dueAt: null, errorDetail: why }, at);
    if (i !== null && intent === null) return null;
    const proposal = await this.effects.writeProposal(p, { state: end.state, endedReason: why, supersededBy: end.supersededBy ?? null, ...(end.state === "cancelled" ? { cancelledAt: p.cancelledAt ?? at } : {}) }, at);
    if (proposal === null) return null;
    if (i === null) await this.approvals.withdrawLater(proposal, end.approvalStandsMs ?? 0);
    if (end.quiet === true) return { proposal, intent };
    if (i !== null) await this.decisions.close(p.orbitId, reconcileKey(i.id), end.by === undefined || end.by === null ? "withdrawn" : "resolved", why, end.by ?? null);
    const said = end.state === "failed" ? "was not opened" : end.state === "superseded" ? "does not count any more" : "was called off";
    await this.tell({ proposal, intent }, { phase: end.state, step: i?.step ?? "branch", settled: end.state, cause: why, line: `The pull request of ${pins.headBranch} on ${p.providerTarget} ${said}: ${why}`, waits: end.state === "failed" ? why : null });
    return { proposal, intent };
  }

  // ---- what every move shares --------------------------------------------------------------------------------------------------

  // Asks the worker to take it up now.
  private async wake(i: DispatchIntentRecord): Promise<void> {
    await this.jobs.enqueue(i.orbitId, PULL_REQUEST_JOB, `${i.id}:v${i.version}`, { intentId: i.id });
  }

  private async settleAttempt(a: ExternalAttemptRecord | null, state: ExternalAttemptRecord["state"], at: string, seen: (SeenBranch & { by: string | null }) | null, why: string | null = null): Promise<void> {
    if (a === null) return;
    const kept = a.providerPayload ?? {};
    await this.effects.writeAttempt(a, {
      state,
      endedAt: a.endedAt ?? at,
      ...(seen === null ? {} : { remoteRef: seen.remoteRef, remoteSha: seen.remoteSha, remoteTree: seen.remoteTree }),
      // Settled by reading, after it was written down as something else.
      ...(a.state === "in_flight" ? {} : { reconciledAt: at, reconciledBy: seen?.by ?? BY }),
      ...(why === null ? {} : { providerPayload: { ...kept, reason: why } }),
    });
  }

  // The intent, and its proposal's state with it: whoever had it has it no more.
  private async move(h: HeldIntent, state: ExternalProposalRecord["state"], change: IntentChange, at: string): Promise<HeldIntent | null> {
    const intent = await this.effects.writeIntent(h.intent, { ...FREE, ...change }, at);
    if (intent === null) return null;
    const proposal = state === h.proposal.state ? h.proposal : await this.effects.writeProposal(h.proposal, { state }, at);
    return proposal === null ? null : { proposal, intent };
  }

  // What waits for the owner is said as it stands now, and the office's pages read it again. (Always the last thing of a
  // transaction: the account's version is what others wait for.)
  private async pages(p: ExternalProposalRecord, mission: string | null = null): Promise<void> {
    await this.standing.retell(p.orbitId, p.orderId);
    await this.outbox.touched(p.orbitId, ["missions", "inbox"], mission ?? (await this.factory.orderById(p.orbitId, p.orderId))?.missionId ?? null);
  }

  // Said where it is followed: the order's timeline, the events, the record, the pages.
  private async tell(h: HeldProposal, told: Told): Promise<void> {
    const { proposal: p, intent: i } = h;
    const actor = systemActor(p.orbitId, "factory-pull-requests", `pull-request:${p.id}`);
    const order = await this.factory.orderById(p.orbitId, p.orderId);
    await this.outbox.append(actor.command, [
      {
        type: "FactoryExternalEffectSettled",
        aggregateType: "factory_effect",
        aggregateId: i?.id ?? p.id,
        aggregateVersion: i?.version ?? 1,
        missionId: order?.missionId ?? null,
        payload: { phase: told.phase, step: told.step, proposalId: p.id, orderId: p.orderId, intentId: i?.id ?? null, actionKind: p.actionKind, operationKind: p.operationKind, providerTarget: p.providerTarget, state: i?.state ?? p.state, url: told.url ?? null },
      },
    ]);
    if (told.settled !== null) {
      await this.audit.record(actor.governance, {
        type: "factory.effect.settled",
        outcome: told.settled,
        data: { proposalId: p.id, intentId: i?.id ?? null, orderId: p.orderId, operation: p.operationKind, step: told.step, state: told.settled, approvalId: i?.approvalKey ?? p.approvalKey, cause: (told.cause ?? told.settled).slice(0, 300) },
      });
    }
    if (told.line !== null && order !== null && goesOn(order)) {
      const stage = order.stage === "CANDIDATE" || order.stage === "PR_AND_CI" ? "PR_AND_CI" : order.stage;
      const line = told.line;
      await this.said(`the timeline of order ${order.id}`, () =>
        this.orchestrator.recordCheckpoint(actor, order.id, { stage, completedStep: line, waitingReason: told.waits ?? null, pendingDecisionKey: told.decision ?? null, externalOpRef: told.url ?? null, orderState: (told.waits ?? null) === null ? "EXECUTING" : "BLOCKED" }),
      );
    }
    await this.pages(p, order?.missionId ?? null);
  }

  private async shown(p: ExternalProposalRecord, pins: PullRequestPins, pull: SeenPullRequest, at: string): Promise<void> {
    const order = await this.factory.orderById(p.orbitId, p.orderId);
    if (order === null || !goesOn(order)) return;
    const actor: Actor = systemActor(p.orbitId, "factory-pull-requests", `pull-request:${p.id}`);
    await this.said(`the evidence of order ${p.orderId}`, () =>
      this.orchestrator.recordEvidence(actor, p.orderId, {
        criterionKey: null,
        classification: "OBSERVED",
        sourceKind: "factory.pull_request",
        environment: "remote",
        revision: p.headCommit,
        observedAt: at,
        freshnessSeconds: 86_400,
        redactedRef: pull.url.length <= 256 ? pull.url : `${p.providerTarget} pull request ${pull.number}`.slice(0, 256),
        summary: `Pull request ${pull.number} on ${p.providerTarget} (${wayOf(pins)}) is ${pull.state} at ${(p.headCommit ?? "").slice(0, 12)}, the commit of the verified tree ${pins.candidateTree.slice(0, 12)}: ${pins.title}`.slice(0, 2000),
        conflictWithId: null,
      }),
    );
  }

  // A line of the order's own story that cannot be written takes nothing back of what happened: it is logged.
  private async said(what: string, write: () => Promise<unknown>): Promise<void> {
    try {
      await this.db.tx(write);
    } catch (err) {
      this.logger.warn(`${what} could not be written: ${brief(err)}`);
    }
  }
}
