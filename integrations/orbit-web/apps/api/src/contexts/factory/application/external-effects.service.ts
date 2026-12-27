// THE FACTORY'S ONE-STEP EFFECTS OUTSIDE ORBIT WEB (Factory context, application; ADR 0065 §§15, 16.1; ADR 0067 F8): a merge,
// a deployment, a rollback, a write to an external database. Each is one thing done out there, always after a person's
// approval of exactly that, and carried out when a person says so. (A pull request is two writes, made by a worker of its
// own: pull-request-worker.ts.)
//
//   1 a proposal   whole, never changed, bound by its digest to the approval asked for it in the same transaction
//   2 the approval is spent only while everything it stands on still holds: the work, the Factory, the engineer, the policy,
//     the CI of what is merged, and what is out there -- which is asked before the transaction that spends it
//   3 an intent    written with the approval's spending: nobody outside is asked in that transaction
//   4 an attempt   written down under a lease before the provider is asked; an answer that comes after another took the lease
//     changes nothing
//   5 not known    is read back, never sent again; what reading cannot settle is a person's
//   6 called off   what was not begun is not begun, and what may be out there goes on being read
import { Inject, Injectable, Optional, type OnModuleInit } from "@nestjs/common";
import { isWorkforceId, type FactoryProposalInput } from "@orbit-web/contracts";
import { fingerprintOf, type ActionKind } from "@orbit-web/governance-core";
import { randomUUID } from "node:crypto";
import { Db, jsonParam, pgCode, UNIQUE_VIOLATION } from "../../../infra/db/db.js";
import { sha256, type ApprovalRecord } from "../../../infra/governance/stores.js";
import { redactSecrets } from "../../../infra/security/redact.js";
import { contextOf, systemContext } from "../../../modules/auth/principal.js";
import { EffectiveAccessService } from "../../../modules/employee-access/effective-access.service.js";
import { ApprovalService, type ExecutionResult, type Executor } from "../../../modules/governance/approvals.service.js";
import { PolicyService } from "../../../modules/governance/policy.service.js";
import { OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, invalid, missing, refused } from "../../shared/domain.js";
import { EventDispatcher } from "../../shared/infrastructure/consumers.js";
import { Outbox, type CommandContext } from "../../shared/infrastructure/outbox.js";
import { DecisionRepository } from "../../work/infrastructure/decisions.js";
import { EmployeeRepository } from "../../workforce/infrastructure/repositories.js";
import {
  asEnvironment,
  fingerprintParamsFor,
  firstStepOf,
  operationDigestOf,
  operationKeyOf,
  OPERATION_TO_ACTION,
  TARGET_ALLOWED_OPERATIONS,
  type DispatchIntentRecord,
  type ExternalAttemptRecord,
  type ExternalProposalRecord,
  type IntentState,
  type ProposalState,
} from "../domain/external-effects.js";
import { evaluateTrustedCi, type CiGateEvaluation, type CiReceiptRecord, type RequiredWorkflowSpec } from "../domain/git-ci.js";
import { EffectsRepository, type AttemptChange, type IntentChange } from "../infrastructure/effects.repository.js";
import { FactoryRepository } from "../infrastructure/factory.repository.js";
import { DefaultExternalEffectDriver, EXTERNAL_EFFECT_DRIVER, EXTERNAL_EFFECT_FAULT, type DriverExecuteOutcome, type ExternalCrashPoint, type ExternalEffectDriver, type ExternalEffectFaultHook } from "./effect-driver.port.js";
import { FactoryOrchestratorService } from "./factory-orchestrator.service.js";
import { ProposalApprovals } from "./proposal-approvals.js";

export interface RecordCiReceiptInput {
  repositoryRef: string;
  headSha: string;
  trustedProvider: string;
  workflowKey: string;
  workflowRevision: string;
  runKey: string;
  attemptNo: number;
  conclusion: CiReceiptRecord["conclusion"];
  trusted: boolean;
  rejectionReason?: string | null;
}

export interface Carried {
  readonly intent: DispatchIntentRecord;
  readonly attempt: ExternalAttemptRecord;
}

const ACTIONS: readonly ActionKind[] = ["repository.merge", "deployment.staging", "deployment.rollback", "database.external.write", "deployment.production", "database.production.migrate"];
const DEFAULT_PROPOSAL_TTL_SECONDS = 24 * 60 * 60;
const LEASE_TTL_MS = 120_000;
const MERGE_METHODS = ["squash", "merge", "rebase"];
const FREE = { leaseToken: null, leaseExpiresAt: null } as const;

// What an approval that ended without being spent does to the proposal that waited on it.
const ENDS = new Map<string, { state: ProposalState; why: string }>([
  ["rejected", { state: "cancelled", why: "A person of the account did not approve it." }],
  ["expired", { state: "cancelled", why: "Nobody approved it in time." }],
  ["failed", { state: "failed", why: "It was approved, and could not be let go as it stood then." }],
]);

const brief = (err: unknown): string => redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 500);
const reconcileKey = (intentId: string): string => `factory:reconcile:${intentId}`;

@Injectable()
export class ExternalEffectsService implements OnModuleInit {
  private readonly driver: ExternalEffectDriver;

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(FactoryRepository) private readonly factory: FactoryRepository,
    @Inject(EffectsRepository) private readonly effects: EffectsRepository,
    @Inject(ProposalApprovals) private readonly withdrawals: ProposalApprovals,
    @Inject(FactoryOrchestratorService) private readonly orchestrator: FactoryOrchestratorService,
    @Inject(ApprovalService) private readonly approvals: ApprovalService,
    @Inject(PolicyService) private readonly policy: PolicyService,
    @Inject(EmployeeRepository) private readonly employees: EmployeeRepository,
    @Inject(EffectiveAccessService) private readonly access: EffectiveAccessService,
    @Inject(DecisionRepository) private readonly decisions: DecisionRepository,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(EventDispatcher) private readonly dispatcher: EventDispatcher,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Optional() @Inject(EXTERNAL_EFFECT_DRIVER) driver: ExternalEffectDriver | null = null,
    @Optional() @Inject(EXTERNAL_EFFECT_FAULT) private readonly fault: ExternalEffectFaultHook | null = null,
  ) {
    this.driver = driver ?? new DefaultExternalEffectDriver();
  }

  onModuleInit(): void {
    for (const action of ACTIONS) this.approvals.registerExecutor(action, this.executorOf(action));
    this.dispatcher.register({
      id: "factory.external-effects",
      types: ["ApprovalSettled"],
      handle: async (e) => {
        if ((ACTIONS as readonly unknown[]).includes(e.payload.action)) await this.settled(e.accountId, String(e.payload.approvalId), String(e.payload.state));
      },
    });
  }

  private executorOf(action: ActionKind): Executor {
    return {
      fingerprintNow: async (a) => {
        const p = await this.getProposal(a.accountId, String(a.params.proposalId ?? ""));
        if (p === null) throw new Error("External proposal no longer exists.");
        return fingerprintOf(action, asEnvironment(p.environment), fingerprintParamsFor(p), sha256);
      },
      revalidate: (a) => this.revalidated(a),
      outside: (a) => this.fits(a),
      commitInConsume: (a) => this.letGo(a),
    };
  }

  // ---- 1: the proposal, and the approval asked for it ------------------------------------------------------------------------

  async propose(actor: Actor, orderId: string, input: FactoryProposalInput): Promise<{ proposal: ExternalProposalRecord; approvalId: string; fingerprint: string }> {
    const orbitId = actor.command.orbitId;
    const order = await this.factory.getOrder(orbitId, orderId);
    if (order === null) throw missing("Software Work Order");
    if (order.missionState === "cancelled" || order.missionState === "completed" || order.state === "CANCELLED") throw conflictWith("order_not_active", `Order ${order.id} is ${order.missionState}/${order.state} and cannot propose external effects.`);
    if (await this.isSuspended(orbitId)) throw conflictWith("factory_suspended", "Software Factory is suspended and cannot propose external effects.");
    if (!TARGET_ALLOWED_OPERATIONS[order.deliveryTarget].includes(input.operationKind)) throw refused("delivery_target_forbids_operation", `Delivery target "${order.deliveryTarget}" forbids external operation "${input.operationKind}".`);
    if (order.deliveryTarget === "STAGING_VERIFIED" && input.environment.toLowerCase() === "production") throw refused("delivery_target_forbids_production", 'Delivery target "STAGING_VERIFIED" cannot target production.');
    const outside = await this.outsideProject(orbitId, order.projectBindingId, input);
    if (outside !== null) throw refused("outside_project_binding", `It may not be proposed: ${outside}.`);

    const payload = input.operationKind === "git_merge" ? await this.mergeOf(orbitId, order.id, input) : { ...input.payload };
    const now = Date.now();
    const at = new Date(now).toISOString();
    const ttl = Math.max(60, Math.min(input.ttlSeconds ?? DEFAULT_PROPOSAL_TTL_SECONDS, 7 * 24 * 60 * 60));
    const content = {
      id: randomUUID(),
      orderId: order.id,
      actionKind: OPERATION_TO_ACTION[input.operationKind],
      operationKind: input.operationKind,
      environment: input.environment,
      providerTarget: input.providerTarget,
      payload: JSON.parse(jsonParam(payload)) as Record<string, unknown>,
      preconditions: JSON.parse(jsonParam(input.preconditions ?? {})) as Record<string, unknown>,
    };
    const operationDigest = operationDigestOf(content, sha256);
    const bound = fingerprintParamsFor({ ...content, operationDigest });
    const denied = await this.deniedBy(orbitId, { ...content, operationDigest });
    if (denied !== null) {
      const production = content.actionKind === "deployment.production" || content.actionKind === "database.production.migrate";
      throw refused(production ? "production_policy_denied" : "policy_denied", `Account policy currently denies ${content.actionKind} (${denied}); update Governance policy to authorize it.`);
    }
    const fingerprint = fingerprintOf(content.actionKind, asEnvironment(content.environment), bound, sha256);

    const proposal = await this.governance.command(actor, "factory.external_effect.propose", content.id, async () => {
      await this.mayManage(actor, order.id);
      const kept = await this.inserted(orbitId, { ...content, operationDigest, fingerprint, state: "proposed", expiresAt: new Date(now + ttl * 1000).toISOString(), requestedBy: actor.command.actor, employeeId: order.employeeId }, at);
      await this.told(actor.command, kept, null, "proposed", order.missionId);
      const approval = await this.approvals.request(actor.owner !== null ? contextOf(actor.owner) : systemContext("factory-external-effects", orbitId), {
        action: content.actionKind,
        environment: content.environment,
        fingerprint,
        params: { proposalId: kept.id, orderId: order.id, operationKind: content.operationKind, providerTarget: content.providerTarget, operationDigest, ...bound },
        summary: input.summary ?? `Software Factory ${content.operationKind} on ${content.providerTarget} (${content.environment}) [order ${order.id.slice(0, 8)}]`,
        decisionId: null,
        workspaceId: null,
        agentId: order.employeeId,
        runId: null,
        change: null,
      });
      return (await this.effects.writeProposal(kept, { state: "approval_requested", approvalKey: approval.id }, at)) as ExternalProposalRecord;
    });
    return { proposal, approvalId: proposal.approvalKey as string, fingerprint };
  }

  private async inserted(orbitId: string, p: Parameters<EffectsRepository["insertProposal"]>[1], at: string): Promise<ExternalProposalRecord> {
    try {
      return await this.effects.insertProposal(orbitId, p, at);
    } catch (err) {
      if (pgCode(err) === UNIQUE_VIOLATION) throw conflictWith("duplicate_external_proposal", "An identical normalized external proposal already exists for this order.");
      throw err;
    }
  }

  // A merge names its pull request, the one commit it is of, and the CI that must be green on that commit.
  private async mergeOf(orbitId: string, orderId: string, input: FactoryProposalInput): Promise<Record<string, unknown>> {
    const { payload } = input;
    const expectedHeadSha = String(payload.expectedHeadSha ?? "").trim();
    if (!Number.isInteger(Number(payload.prNumber ?? 0)) || Number(payload.prNumber ?? 0) <= 0 || expectedHeadSha === "" || String(payload.baseBranch ?? "").trim() === "") throw invalid("invalid_merge_proposal", "Merge proposal requires prNumber, expectedHeadSha, and baseBranch.");
    const method = String(payload.mergeMethod ?? "squash");
    if (!MERGE_METHODS.includes(method)) throw invalid("invalid_merge_method", `Unsupported merge method "${method}".`);
    const requiredWorkflows = input.requiredWorkflows ?? workflowsOf(payload);
    const ci = await this.evaluateOrderCi(orbitId, orderId, expectedHeadSha, requiredWorkflows);
    if (!ci.ok) throw conflictWith("trusted_ci_required", `Cannot propose merge: ${ci.problems.join(" ")}`);
    return { ...payload, requiredWorkflows };
  }

  // ---- 2: whether it may still be ----------------------------------------------------------------------------------------------

  private async revalidated(a: ApprovalRecord): Promise<string | null> {
    const p = await this.getProposal(a.accountId, String(a.params.proposalId ?? ""));
    if (p === null) return "external proposal does not exist";
    await this.crash("before_consume", { proposalId: p.id, approvalId: a.id });
    if (p.state !== "approval_requested") return `external proposal is ${p.state}`;
    if (Date.parse(p.expiresAt) <= Date.now()) return "external proposal has expired";
    if (await this.isSuspended(p.orbitId)) return "Software Factory is suspended";
    return this.notCurrent(p);
  }

  // Why it may not be done now, as everybody inside Orbit Web who has a say stands (null: it may).
  private async notCurrent(p: ExternalProposalRecord): Promise<string | null> {
    if (p.employeeId !== null) {
      const employee = await this.employees.get(p.orbitId, p.employeeId);
      if (employee === null || employee.data.employment !== "active") return "Software Factory Engineer is no longer active";
      const held = await this.access.ofEmployee(p.orbitId, p.employeeId);
      if (held === null || !held.holder.active) return "employee access profile is no longer active";
      const repositoryId = typeof p.payload.repositoryId === "string" ? p.payload.repositoryId : null;
      const repository = repositoryId === null ? undefined : held.map.repositories.find((r) => r.entry.id === repositoryId);
      if (repository !== undefined && repository.access.mode !== "READ_WRITE") return `employee no longer holds READ_WRITE access to repository ${repositoryId}`;
    }
    const order = await this.factory.orderById(p.orbitId, p.orderId);
    if (order === null) return "Software Work Order no longer exists";
    if (order.over !== null) return order.over;
    const outside = await this.outsideProject(p.orbitId, order.projectBindingId, p);
    if (outside !== null) return outside;
    const denied = await this.deniedBy(p.orbitId, p);
    if (denied !== null) return `live account policy denies ${p.actionKind} (${denied})`;
    if (p.operationKind !== "git_merge") return null;
    const ci = await this.evaluateOrderCi(p.orbitId, p.orderId, String(p.payload.expectedHeadSha ?? ""), workflowsOf(p.payload));
    return ci.ok ? null : `trusted CI is no longer green: ${ci.problems.join(" ")}`;
  }

  // Why the project its work is of does not let it be done there, as its binding stands now (null: it does, or the work names
  // none). A merge changes a branch, and nothing that runs.
  private async outsideProject(orbitId: string, bindingId: string | null, p: { readonly operationKind: string; readonly environment: string }): Promise<string | null> {
    const project = bindingId === null ? null : await this.factory.getBinding(orbitId, bindingId);
    if (project === null) return null;
    if (project.archived) return `the project ${project.name} its work is of was archived`;
    const named = project.config.environments;
    if (p.operationKind === "git_merge" || named.length === 0 || named.some((e) => e.toLowerCase() === p.environment.toLowerCase())) return null;
    return `the project ${project.name} does not name ${p.environment} among the environments its work may change`;
  }

  // Why the account's policy denies it (null: it does not).
  private async deniedBy(orbitId: string, p: Parameters<typeof fingerprintParamsFor>[0]): Promise<string | null> {
    const d = await this.policy.decide(systemContext("factory-external-effects", orbitId), { action: p.actionKind, resource: p.providerTarget, environment: asEnvironment(p.environment), scope: "ACCOUNT_EMPLOYEE", params: fingerprintParamsFor(p) });
    return d.verdict === "deny" ? d.reasonCodes.join(", ") || "deny" : null;
  }

  // Whether what is out there still fits it: asked before the transaction that spends its approval.
  private async fits(a: ApprovalRecord): Promise<string | null> {
    const p = await this.getProposal(a.accountId, String(a.params.proposalId ?? ""));
    if (p === null || p.state !== "approval_requested") return null;
    const found = await this.driver.checkPreconditions(p);
    return found.ok ? null : (found.reason ?? "external preconditions no longer hold");
  }

  // ---- 3: the approval spent, and an intent in its place -----------------------------------------------------------------------

  private async letGo(a: ApprovalRecord): Promise<ExecutionResult> {
    const p = await this.effects.proposal(a.accountId, String(a.params.proposalId ?? ""), true);
    if (p === null) return { ok: false, outcome: "External proposal not found." };
    const at = new Date().toISOString();
    if (p.state !== "approval_requested" || (await this.effects.writeProposal(p, { state: "dispatched" }, at)) === null) return { ok: false, outcome: "A durable dispatch intent already exists for this external proposal." };
    const intent = await this.effects.insertIntent(p.orbitId, { id: randomUUID(), proposalId: p.id, orderId: p.orderId, approvalKey: a.id, operationKey: operationKeyOf(p), step: firstStepOf(p.operationKind), validUntil: p.expiresAt, dueAt: null }, at);
    await this.told({ orbitId: p.orbitId, actor: `approval:${a.id}`, correlationId: `intent:${intent.id}` }, p, intent, "intent_created", null);
    return { ok: true, outcome: `pending:dispatch_intent:${intent.id}` };
  }

  // ---- 4: carried out, under a lease --------------------------------------------------------------------------------------------

  async dispatchIntent(actor: Actor, intentId: string, o: { expectedLeaseToken?: string } = {}): Promise<Carried> {
    const orbitId = actor.command.orbitId;
    const read = await this.getIntent(orbitId, intentId);
    const p = read === null ? null : await this.getProposal(orbitId, read.proposalId);
    if (read === null || p === null) throw missing("Dispatch intent");
    await this.crash("after_consume_before_dispatch", { intentId: read.id, proposalId: p.id });
    if (this.driver.serves?.(p.operationKind) === true) throw conflictWith("carried_out_by_itself", "Orbit Web carries this out by itself: nobody dispatches it.");
    if (read.state !== "pending") throw conflictWith("intent_not_pending", `Dispatch intent ${read.id} is "${read.state}" and cannot be dispatched again.`);
    if (Date.parse(read.validUntil) <= Date.now()) {
      await this.over(p, read, "failed", "Dispatch intent validity window expired before execution.");
      throw conflictWith("intent_expired", "Dispatch intent validity window expired before execution.");
    }
    if (p.state === "cancelled" || p.state === "superseded") {
      await this.effects.writeIntent(read, { state: "cancelled", errorDetail: "Proposal cancelled before dispatch." }, new Date().toISOString());
      throw conflictWith("proposal_cancelled", `Proposal ${p.id} was ${p.state} before dispatch.`);
    }
    if (await this.isSuspended(orbitId)) throw conflictWith("factory_suspended", "Software Factory is suspended; pending dispatch cannot start.");
    const why = await this.notCurrent(p);
    if (why !== null) throw conflictWith("not_current", `It may not be done as it stands now: ${why}.`);
    const found = await this.driver.checkPreconditions(p);
    if (!found.ok) {
      const drifted = found.reason ?? "Preconditions drifted before dispatch.";
      await this.over(p, read, "failed", drifted);
      throw conflictWith("preconditions_drifted", drifted);
    }

    const { intent, attempt } = await this.leased(read, o.expectedLeaseToken ?? `lease-${randomUUID()}`);
    const leaseToken = intent.leaseToken as string;
    const ids = { intentId: intent.id, attemptId: attempt.id, leaseToken };
    const lost = (why2: string): DriverExecuteOutcome => ({ status: "unknown", reason: why2 });
    try {
      await this.crash("after_attempt_before_send", ids);
    } catch (err) {
      await this.commitAttemptOutcome(actor, p, intent.id, attempt.id, leaseToken, lost(`Interrupted before provider call: ${brief(err)}`));
      throw err;
    }
    let outcome: DriverExecuteOutcome;
    try {
      outcome = await this.driver.executeEffect({ proposal: p, intent, attemptNo: attempt.attemptNo, idempotencyToken: attempt.idempotencyToken });
    } catch (err) {
      outcome = lost(`Ambiguous provider exception (requires readback): ${brief(err)}`);
    }
    try {
      await this.crash("after_provider_before_persist", { ...ids, outcome });
    } catch (err) {
      await this.commitAttemptOutcome(actor, p, intent.id, attempt.id, leaseToken, lost(`Interrupted after provider response before persistence: ${brief(err)}`));
      throw err;
    }
    const kept = await this.commitAttemptOutcome(actor, p, intent.id, attempt.id, leaseToken, outcome);
    await this.crash("after_result_before_wake", { intentId: intent.id, attemptId: attempt.id, state: kept.intent.state });
    if (kept.intent.state === "completed") await this.wakeOrder(actor, p.orderId, intent.id);
    return kept;
  }

  // The lease and the attempt are one transaction, before the provider is asked. Of two who read one intent, one gets it.
  private leased(read: DispatchIntentRecord, leaseToken: string): Promise<Carried> {
    const now = Date.now();
    const at = new Date(now).toISOString();
    return this.db.tx(async () => {
      const intent = await this.effects.writeIntent(read, { state: "in_flight", leaseToken, leaseExpiresAt: new Date(now + LEASE_TTL_MS).toISOString() }, at);
      if (intent === null) throw conflictWith("intent_already_claimed", "Dispatch intent was already claimed by another worker.");
      return { intent, attempt: await this.effects.insertAttempt(intent, randomUUID(), at) };
    });
  }

  // What came of an attempt, written down by whoever still has its lease.
  async commitAttemptOutcome(actor: Actor, proposal: ExternalProposalRecord, intentId: string, attemptId: string, leaseToken: string, outcome: DriverExecuteOutcome): Promise<Carried> {
    const orbitId = actor.command.orbitId;
    return this.db.tx(async () => {
      const p = await this.effects.proposal(orbitId, proposal.id, true);
      const intent = await this.effects.intent(orbitId, intentId, true);
      const attempt = (await this.effects.attempts(orbitId, intentId)).find((x) => x.id === attemptId);
      if (p === null || intent === null || attempt === undefined) throw missing("Dispatch intent");
      if (intent.leaseToken !== leaseToken) throw conflictWith("stale_lease_token", "Attempt lease token is stale and refused to prevent duplicate state mutation.");
      const settled = settledBy(outcome);
      const kept = await this.moved({ proposal: p, intent, attempt }, settled);
      if (settled.intent.state === "needs_human_reconciliation") await this.askPerson(p, intentId, settled.why);
      await this.told({ ...actor.command, correlationId: `intent:${intentId}` }, p, kept.intent, kept.intent.state, null, kept.attempt);
      return kept;
    });
  }

  private async moved(h: Carried & { proposal: ExternalProposalRecord }, s: Settled): Promise<Carried> {
    const at = new Date().toISOString();
    const attempt = await this.effects.writeAttempt(h.attempt, { ...s.attempt, ...(s.attempt.state === "in_flight" ? {} : { endedAt: h.attempt.endedAt ?? at }) });
    const intent = await this.effects.writeIntent(h.intent, s.intent, at);
    if (intent === null) throw conflictWith("stale_lease_token", "What becomes of it changed meanwhile.");
    if (s.proposal !== null && s.proposal !== h.proposal.state) await this.effects.writeProposal(h.proposal, { state: s.proposal }, at);
    return { intent, attempt };
  }

  // ---- 5: read back ------------------------------------------------------------------------------------------------------------

  async reconcileUnknown(actor: Actor, intentId: string): Promise<{ intent: DispatchIntentRecord; attempt: ExternalAttemptRecord | null; action: "confirmed" | "needs_human_reconciliation" | "unchanged" }> {
    const orbitId = actor.command.orbitId;
    const intent = await this.getIntent(orbitId, intentId);
    const proposal = intent === null ? null : await this.getProposal(orbitId, intent.proposalId);
    if (intent === null || proposal === null) throw missing("Dispatch intent");
    const latest = await this.effects.latestAttempt(orbitId, intent.id);
    if (intent.state === "completed") return { intent, attempt: latest, action: "unchanged" };
    if (!["unknown", "in_flight", "needs_human_reconciliation"].includes(intent.state)) throw conflictWith("intent_not_reconcilable", `Dispatch intent ${intent.id} is "${intent.state}" and does not need reconciliation.`);
    // Whoever carries it out right now is not read over its shoulder: a merge its provider keeps in a queue is.
    if (intent.state === "in_flight" && intent.resultSummary?.queued !== true && Date.parse(intent.leaseExpiresAt ?? "") > Date.now()) throw conflictWith("intent_in_flight", "It is being carried out right now: look again in a few minutes.");

    // (Reading is let go on whatever was called off or suspended since: what happened out there is never hidden.)
    const seen = await this.driver.readback({ proposal, intent, latestAttempt: latest });
    if (seen.outcome === "confirmed") {
      const kept = await this.found({ proposal, intent, attempt: latest }, seen, actor.command.actor);
      await this.wakeOrder(actor, proposal.orderId, intent.id);
      return { ...kept, action: "confirmed" };
    }
    const why =
      seen.outcome === "ambiguous"
        ? `Multiple matching remote artifacts (${seen.matches}): ${seen.reason}`
        : "Trusted provider readback found no conclusive proof of the remote operation; manual owner verification is required (automatic blind retry is forbidden).";
    return { ...(await this.unsettled({ proposal, intent, attempt: latest }, why)), action: "needs_human_reconciliation" };
  }

  private found(read: { proposal: ExternalProposalRecord; intent: DispatchIntentRecord; attempt: ExternalAttemptRecord | null }, seen: Extract<Awaited<ReturnType<ExternalEffectDriver["readback"]>>, { outcome: "confirmed" }>, by: string): Promise<{ intent: DispatchIntentRecord; attempt: ExternalAttemptRecord | null }> {
    const at = new Date().toISOString();
    const facts = { remoteRef: seen.remoteRef, remoteSha: seen.remoteSha ?? null, remoteTree: seen.remoteTree ?? null };
    return this.db.tx(async () => {
      const { intent, attempt } = await this.reread(read, { state: "completed", resultSummary: { reconciled: true, ...facts, providerPayload: seen.providerPayload ?? {} }, errorDetail: null }, { state: "confirmed", ...facts, providerPayload: seen.providerPayload ?? {}, reconciledAt: at, reconciledBy: by }, "completed", at);
      await this.decisions.close(read.intent.orbitId, reconcileKey(read.intent.id), "resolved", `Reconciled remote effect: ${seen.remoteRef}`, by);
      await this.outbox.touched(read.intent.orbitId, ["missions", "inbox"]);
      return { intent, attempt };
    });
  }

  private unsettled(read: { proposal: ExternalProposalRecord; intent: DispatchIntentRecord; attempt: ExternalAttemptRecord | null }, why: string): Promise<{ intent: DispatchIntentRecord; attempt: ExternalAttemptRecord | null }> {
    const at = new Date().toISOString();
    return this.db.tx(async () => {
      const kept = await this.reread(read, { state: "needs_human_reconciliation", errorDetail: why }, { state: "ambiguous", providerPayload: { ...(read.attempt?.providerPayload ?? {}), reconciliationNote: why } }, "reconciling", at);
      await this.askPerson(read.proposal, read.intent.id, why);
      return kept;
    });
  }

  private async reread(read: { proposal: ExternalProposalRecord; intent: DispatchIntentRecord; attempt: ExternalAttemptRecord | null }, change: IntentChange, a: AttemptChange, state: ProposalState, at: string): Promise<{ intent: DispatchIntentRecord; attempt: ExternalAttemptRecord | null }> {
    const p = await this.effects.proposal(read.proposal.orbitId, read.proposal.id, true);
    const intent = await this.effects.writeIntent(read.intent, { ...FREE, ...change }, at);
    if (p === null || intent === null) throw conflictWith("changed_meanwhile", "What becomes of it changed meanwhile: read it again.");
    const attempt = read.attempt === null ? null : await this.effects.writeAttempt(read.attempt, { ...a, endedAt: read.attempt.endedAt ?? at });
    if (p.state !== state) await this.effects.writeProposal(p, { state }, at);
    return { intent, attempt };
  }

  private async askPerson(p: ExternalProposalRecord, intentId: string, why: string): Promise<void> {
    const order = await this.factory.orderById(p.orbitId, p.orderId);
    if (order === null) return;
    await this.decisions.open({
      orbitId: p.orbitId,
      kind: "reconciliation",
      missionId: order.missionId,
      assignmentId: order.rootAssignmentId,
      title: `Reconcile ${p.operationKind} on ${p.providerTarget}`,
      reason: why,
      waiting: null,
      deadline: null,
      pin: { assignmentVersion: null, handoffDigest: null, deliveryId: null },
      dedupKey: reconcileKey(intentId),
    });
    await this.outbox.touched(p.orbitId, ["missions", "inbox"], order.missionId);
  }

  // ---- 6: called off -------------------------------------------------------------------------------------------------------------

  async cancelProposal(actor: Actor, proposalId: string, reason: string): Promise<{ proposal: ExternalProposalRecord; intent: DispatchIntentRecord | null }> {
    const orbitId = actor.command.orbitId;
    if ((await this.getProposal(orbitId, proposalId)) === null) throw missing("External proposal");
    return this.governance.command(actor, "factory.external_effect.cancel", proposalId, async () => {
      await this.mayManage(actor, proposalId);
      const p = (await this.effects.proposal(orbitId, proposalId, true)) as ExternalProposalRecord;
      const read = await this.effects.intentOfProposal(orbitId, p.id, true);
      if (p.state === "completed" || p.state === "failed" || p.state === "cancelled") return { proposal: p, intent: read };
      const at = new Date().toISOString();
      // What may be out there already goes on being read: it is never hidden.
      const begun = read !== null && read.state !== "pending";
      const intent = read === null || begun ? read : await this.effects.writeIntent(read, { state: "cancelled", errorDetail: reason }, at);
      const proposal = (await this.effects.writeProposal(p, { state: begun ? "reconciling" : "cancelled", cancelledAt: at, endedReason: reason }, at)) ?? p;
      if (read === null) await this.withdrawals.withdrawLater(proposal);
      return { proposal, intent };
    });
  }

  // An approval that ended without being spent ends its proposal.
  private async settled(orbitId: string, approvalId: string, state: string): Promise<void> {
    const end = ENDS.get(state);
    const p = end === undefined ? null : await this.effects.proposalByApproval(orbitId, approvalId);
    if (end === undefined || p === null || p.state !== "approval_requested") return;
    await this.effects.writeProposal(p, { state: end.state, endedReason: end.why }, new Date().toISOString());
    await this.outbox.touched(orbitId, ["missions", "inbox"]);
  }

  private async over(p: ExternalProposalRecord, read: DispatchIntentRecord, state: Extract<IntentState, "failed" | "cancelled">, why: string): Promise<void> {
    const at = new Date().toISOString();
    await this.db.tx(async () => {
      if ((await this.effects.writeIntent(read, { state, errorDetail: why }, at)) !== null) await this.effects.writeProposal(p, { state, endedReason: why }, at);
    });
  }

  // ---- CI receipts -----------------------------------------------------------------------------------------------------------------

  async recordCiReceipt(actor: Actor, orderId: string, input: RecordCiReceiptInput): Promise<CiReceiptRecord & { id: string; observedAt: string }> {
    const orbitId = actor.command.orbitId;
    const order = await this.factory.orderById(orbitId, orderId);
    if (order === null) throw missing("Software Work Order");
    if (!input.headSha.trim() || !input.workflowKey.trim() || !input.runKey.trim()) throw invalid("invalid_ci_receipt", "headSha, workflowKey, and runKey are required.");
    const id = randomUUID();
    const at = new Date().toISOString();
    await this.governance.command(actor, "factory.ci.record", id, async () => {
      await this.mayManage(actor, order.id);
      await this.db.query(
        `INSERT INTO factory.ci_receipts (id, account_id, order_id, repository_ref, head_sha, trusted_provider, workflow_key, workflow_revision, run_key, attempt_no, conclusion, trusted, rejection_reason, observed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         ON CONFLICT (account_id, order_id, head_sha, workflow_key, run_key, attempt_no)
           DO UPDATE SET conclusion = excluded.conclusion, trusted = excluded.trusted, rejection_reason = excluded.rejection_reason, observed_at = excluded.observed_at`,
        [id, orbitId, order.id, input.repositoryRef, input.headSha, input.trustedProvider, input.workflowKey, input.workflowRevision, input.runKey, input.attemptNo, input.conclusion, input.trusted, input.rejectionReason ?? null, at],
      );
    });
    const { repositoryRef: _ref, rejectionReason: _why, ...receipt } = input;
    return { id, ...receipt, observedAt: at };
  }

  async listCiReceipts(orbitId: string, orderId: string): Promise<(CiReceiptRecord & { id: string; repositoryRef: string; observedAt: string })[]> {
    const rows = await this.db.query("SELECT * FROM factory.ci_receipts WHERE account_id = $1 AND order_id = $2 ORDER BY observed_at DESC, attempt_no DESC", [orbitId, orderId]);
    return rows.map((r) => ({
      id: String(r.id),
      repositoryRef: String(r.repository_ref),
      headSha: String(r.head_sha),
      trustedProvider: String(r.trusted_provider),
      workflowKey: String(r.workflow_key),
      workflowRevision: String(r.workflow_revision),
      runKey: String(r.run_key),
      attemptNo: Number(r.attempt_no),
      conclusion: String(r.conclusion) as CiReceiptRecord["conclusion"],
      trusted: Boolean(r.trusted),
      observedAt: String(r.observed_at),
    }));
  }

  async evaluateOrderCi(orbitId: string, orderId: string, expectedHeadSha: string, requiredWorkflows: readonly RequiredWorkflowSpec[]): Promise<CiGateEvaluation> {
    return evaluateTrustedCi({ expectedHeadSha, requiredWorkflows, receipts: await this.listCiReceipts(orbitId, orderId) });
  }

  // ---- reading ---------------------------------------------------------------------------------------------------------------------

  async getProposal(orbitId: string, proposalId: string): Promise<ExternalProposalRecord | null> {
    return isWorkforceId(proposalId) ? this.effects.proposal(orbitId, proposalId) : null;
  }

  async getIntent(orbitId: string, intentId: string): Promise<DispatchIntentRecord | null> {
    return isWorkforceId(intentId) ? this.effects.intent(orbitId, intentId) : null;
  }

  async getIntentByProposal(orbitId: string, proposalId: string): Promise<DispatchIntentRecord | null> {
    return isWorkforceId(proposalId) ? this.effects.intentOfProposal(orbitId, proposalId) : null;
  }

  latestAttempt(orbitId: string, intentId: string): Promise<ExternalAttemptRecord | null> {
    return this.effects.latestAttempt(orbitId, intentId);
  }

  // ---- what they share ---------------------------------------------------------------------------------------------------------------

  // The account's audit chain is held from here, before any row of the command.
  private async mayManage(actor: Actor, resource: string): Promise<void> {
    if (actor.owner !== null) await this.governance.authorize(actor, "factory.manage", resource, { account: actor.command.orbitId });
    else await this.governance.holdChain(actor);
  }

  private async isSuspended(orbitId: string): Promise<boolean> {
    const position = await this.factory.position(orbitId);
    return position === null || position.suspendedAt !== null;
  }

  private async told(ctx: CommandContext, p: ExternalProposalRecord, i: DispatchIntentRecord | null, phase: string, missionId: string | null, a: ExternalAttemptRecord | null = null): Promise<void> {
    await this.outbox.append(ctx, [
      {
        type: "FactoryExternalEffectSettled",
        aggregateType: "factory_effect",
        aggregateId: i?.id ?? p.id,
        aggregateVersion: i?.version ?? 1,
        ...(missionId === null ? {} : { missionId }),
        payload: { phase, proposalId: p.id, orderId: p.orderId, intentId: i?.id ?? null, actionKind: p.actionKind, operationKind: p.operationKind, providerTarget: p.providerTarget, state: i?.state ?? p.state, attemptState: a?.state ?? null, remoteRef: a?.remoteRef ?? null, remoteSha: a?.remoteSha ?? null },
      },
    ]);
  }

  private async wakeOrder(actor: Actor, orderId: string, intentId: string): Promise<void> {
    const latest = await this.factory.latestCheckpoint(actor.command.orbitId, orderId);
    if (latest === null || latest.waitingReason === null || latest.externalOpRef !== intentId) return;
    await this.orchestrator.wakeFromWaiting(actor, orderId, { expectedWaitingReason: latest.waitingReason, nextStage: latest.stage, completedStep: `external_effect_completed:${intentId.slice(0, 8)}` });
  }

  private async crash(point: ExternalCrashPoint, ctx: Record<string, unknown>): Promise<void> {
    if (this.fault !== null) await this.fault(point, ctx);
  }
}

export type { ExternalProposalRecord } from "../domain/external-effects.js";
export { DefaultExternalEffectDriver, EXTERNAL_EFFECT_DRIVER, EXTERNAL_EFFECT_FAULT, type DriverExecuteOutcome, type DriverReadbackOutcome, type ExternalCrashPoint, type ExternalEffectDriver } from "./effect-driver.port.js";

const workflowsOf = (payload: Record<string, unknown>): RequiredWorkflowSpec[] => (Array.isArray(payload.requiredWorkflows) ? (payload.requiredWorkflows as RequiredWorkflowSpec[]) : []);

// What an answer means for the attempt, the intent and the proposal.
interface Settled {
  readonly attempt: AttemptChange;
  readonly intent: IntentChange;
  readonly proposal: ProposalState | null;
  readonly why: string;
}

function settledBy(o: DriverExecuteOutcome): Settled {
  if (o.status === "confirmed") {
    const facts = { remoteRef: o.remoteRef, remoteSha: o.remoteSha ?? null, remoteTree: o.remoteTree ?? null };
    // Its provider keeps it in a queue: it is not done until it is read back.
    if (o.queued === true) return { attempt: { state: "in_flight", ...facts, providerPayload: { ...(o.providerPayload ?? {}), queued: true } }, intent: { state: "in_flight", resultSummary: { queued: true, remoteRef: facts.remoteRef, remoteSha: facts.remoteSha } }, proposal: null, why: "" };
    return { attempt: { state: "confirmed", ...facts, providerPayload: o.providerPayload ?? {} }, intent: { ...FREE, state: "completed", resultSummary: { ...facts, baseCommit: o.baseCommit ?? null, providerPayload: o.providerPayload ?? {} }, errorDetail: null }, proposal: "completed", why: "" };
  }
  const why = o.status === "branch_pushed" ? `Only a part of it stands out there: ${o.remoteRef}` : o.reason;
  const providerPayload = { reason: why, ...(o.providerPayload ?? {}) };
  if (o.status === "failed") return { attempt: { state: "failed", providerPayload }, intent: { ...FREE, state: "failed", errorDetail: why }, proposal: "failed", why };
  if (o.status === "unknown") return { attempt: { state: "unknown", providerPayload }, intent: { ...FREE, state: "unknown", errorDetail: why }, proposal: "reconciling", why };
  return { attempt: { state: "ambiguous", providerPayload }, intent: { ...FREE, state: "needs_human_reconciliation", errorDetail: why }, proposal: "reconciling", why };
}
