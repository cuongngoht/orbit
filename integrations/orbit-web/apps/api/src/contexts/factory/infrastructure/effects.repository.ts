// THE FACTORY'S EFFECTS OUTSIDE ORBIT WEB, AS THEY ARE KEPT (factory.external_proposals, dispatch_intents, external_attempts,
// pull_requests): what was proposed, what was let go, each try of it, and the pull requests that were read out there.
//
// A proposal's content never changes (the database holds it to that); its state is changed as it was read. An intent names
// the version it was read at, so of two who read one, one alone goes on. An attempt is written down before anybody out there
// is asked.
import { Inject, Injectable } from "@nestjs/common";
import type { ActionKind } from "@orbit-web/governance-core";
import { notDeleting } from "../../../infra/db/company-fence.js";
import { Db, jsonParam, type Param, type Row } from "../../../infra/db/db.js";
import type { AttemptState, DispatchIntentRecord, EffectStep, ExternalAttemptRecord, ExternalOperationKind, ExternalProposalRecord, IntentState, ProposalState } from "../domain/external-effects.js";
import type { SeenPullRequest } from "../domain/pull-request.js";

const str = (v: unknown): string => String(v);
const maybe = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const isoOr = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));
const cut = (s: string | null, max: number): string | null => (s === null || s.length <= max ? s : `${s.slice(0, max - 1)}…`);

export const proposalOf = (r: Row): ExternalProposalRecord => ({
  id: str(r.id),
  orbitId: str(r.account_id),
  orderId: str(r.order_id),
  actionKind: str(r.action_kind) as ActionKind,
  operationKind: str(r.operation_kind) as ExternalOperationKind,
  environment: str(r.environment),
  providerTarget: str(r.provider_target),
  operationDigest: str(r.operation_digest),
  payload: (r.payload as Record<string, unknown> | null) ?? {},
  preconditions: (r.preconditions as Record<string, unknown> | null) ?? {},
  approvalKey: maybe(r.approval_key),
  fingerprint: str(r.fingerprint),
  state: str(r.state) as ProposalState,
  expiresAt: iso(r.expires_at),
  requestedBy: str(r.requested_by),
  employeeId: maybe(r.employee_id),
  runId: maybe(r.run_id),
  bindingId: maybe(r.binding_id),
  bindingRevision: r.binding_revision === null || r.binding_revision === undefined ? null : Number(r.binding_revision),
  repositoryId: maybe(r.repository_id),
  headBranch: maybe(r.head_branch),
  headCommit: maybe(r.head_commit),
  automatic: r.automatic === true,
  decisionKey: maybe(r.decision_key),
  cancelledAt: isoOr(r.cancelled_at),
  endedReason: maybe(r.ended_reason),
  supersededBy: maybe(r.superseded_by),
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
});

export const intentOf = (r: Row): DispatchIntentRecord => ({
  id: str(r.id),
  orbitId: str(r.account_id),
  proposalId: str(r.proposal_id),
  orderId: str(r.order_id),
  approvalKey: str(r.approval_key),
  operationKey: str(r.operation_key),
  state: str(r.state) as IntentState,
  step: str(r.step) as EffectStep,
  branchAt: isoOr(r.branch_at),
  dueAt: isoOr(r.due_at),
  tries: Number(r.tries),
  leaseToken: maybe(r.lease_token),
  leaseExpiresAt: isoOr(r.lease_expires_at),
  validUntil: iso(r.valid_until),
  suspendedCount: Number(r.suspended_count),
  bindingRevision: Number(r.binding_revision),
  resultSummary: (r.result_summary as Record<string, unknown> | null) ?? null,
  errorDetail: maybe(r.error_detail),
  version: Number(r.version),
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
});

export const attemptOf = (r: Row): ExternalAttemptRecord => ({
  id: str(r.id),
  orbitId: str(r.account_id),
  intentId: str(r.intent_id),
  proposalId: str(r.proposal_id),
  orderId: str(r.order_id),
  attemptNo: Number(r.attempt_no),
  step: str(r.step) as EffectStep,
  leaseToken: str(r.lease_token),
  idempotencyToken: str(r.idempotency_token),
  state: str(r.state) as AttemptState,
  remoteRef: maybe(r.remote_ref),
  remoteSha: maybe(r.remote_sha),
  remoteTree: maybe(r.remote_tree),
  providerPayload: (r.provider_payload as Record<string, unknown> | null) ?? null,
  reconciledAt: isoOr(r.reconciled_at),
  reconciledBy: maybe(r.reconciled_by),
  startedAt: iso(r.started_at),
  endedAt: isoOr(r.ended_at),
});

// What a new proposal holds. Everything a pull request alone has is optional: it is null of any other effect.
export type NewProposal = Pick<ExternalProposalRecord, "id" | "orderId" | "actionKind" | "operationKind" | "environment" | "providerTarget" | "operationDigest" | "payload" | "preconditions" | "fingerprint" | "state" | "expiresAt" | "requestedBy" | "employeeId"> &
  Partial<Pick<ExternalProposalRecord, "approvalKey" | "runId" | "bindingId" | "bindingRevision" | "repositoryId" | "headBranch" | "headCommit" | "automatic" | "decisionKey">>;

export type ProposalChange = Partial<Pick<ExternalProposalRecord, "state" | "approvalKey" | "cancelledAt" | "endedReason" | "supersededBy">>;

export type NewIntent = Pick<DispatchIntentRecord, "id" | "proposalId" | "orderId" | "approvalKey" | "operationKey" | "step" | "validUntil" | "dueAt">;

export type IntentChange = Partial<Pick<DispatchIntentRecord, "state" | "step" | "branchAt" | "dueAt" | "tries" | "leaseToken" | "leaseExpiresAt" | "validUntil" | "suspendedCount" | "bindingRevision" | "resultSummary" | "errorDetail">>;

export type AttemptChange = Partial<Pick<ExternalAttemptRecord, "state" | "remoteRef" | "remoteSha" | "remoteTree" | "providerPayload" | "reconciledAt" | "reconciledBy" | "endedAt">>;

// A pull request as it was read at its provider, and the proposal it is of.
export interface FactoryPullRequest extends SeenPullRequest {
  readonly id: string;
  readonly orderId: string;
  readonly proposalId: string;
  readonly intentId: string;
  readonly repositoryId: string;
  readonly provider: "github" | "azure_devops";
  readonly providerRepository: string;
  readonly pinnedCommit: string;
  readonly baseCommit: string;
  readonly tree: string;
  readonly seenAt: string;
  readonly openedAt: string;
  readonly version: number;
}

const pullRequestOf = (r: Row): FactoryPullRequest => ({
  id: str(r.id),
  orderId: str(r.order_id),
  proposalId: str(r.proposal_id),
  intentId: str(r.intent_id),
  repositoryId: str(r.repository_id),
  provider: str(r.provider) as FactoryPullRequest["provider"],
  providerRepository: str(r.provider_repository),
  number: Number(r.number),
  url: str(r.url),
  state: str(r.state) as FactoryPullRequest["state"],
  headBranch: str(r.head_branch),
  headCommit: maybe(r.seen_head),
  baseBranch: str(r.base_branch),
  draft: r.draft === true,
  pinnedCommit: str(r.head_commit),
  baseCommit: str(r.base_commit),
  tree: str(r.tree),
  seenAt: iso(r.seen_at),
  openedAt: iso(r.opened_at),
  version: Number(r.version),
});

// The states in which a proposal is still about something: decided, or being decided.
export const OPEN_PROPOSALS: readonly ProposalState[] = ["proposed", "approval_requested", "dispatched", "reconciling"];

@Injectable()
export class EffectsRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  private async one<T>(sql: string, params: readonly Param[], of: (r: Row) => T): Promise<T | null> {
    const row = await this.db.one(sql, [...params]);
    return row === null ? null : of(row);
  }

  // ---- proposals ---------------------------------------------------------------------------------------------------------------

  // (Its caller tells a duplicate from the constraint it broke: the same thing twice, or a branch two would make.)
  async insertProposal(orbitId: string, p: NewProposal, at: string): Promise<ExternalProposalRecord> {
    const row = await this.db.one(
      `INSERT INTO factory.external_proposals (id, account_id, order_id, action_kind, operation_kind, environment, provider_target, operation_digest, payload, preconditions, approval_key, fingerprint, state, expires_at, requested_by, employee_id,
                                               run_id, binding_id, binding_revision, repository_id, head_branch, head_commit, automatic, decision_key, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $25)
       RETURNING *`,
      [
        ...[p.id, orbitId, p.orderId, p.actionKind, p.operationKind, p.environment, p.providerTarget, p.operationDigest, jsonParam(p.payload), jsonParam(p.preconditions), p.approvalKey ?? null, p.fingerprint, p.state, p.expiresAt, p.requestedBy, p.employeeId],
        ...[p.runId ?? null, p.bindingId ?? null, p.bindingRevision ?? null, p.repositoryId ?? null, p.headBranch ?? null, p.headCommit ?? null, p.automatic === true, p.decisionKey ?? null, at],
      ],
    );
    return proposalOf(row as Row);
  }

  // One of the account's (`lock`: held until the transaction ends).
  proposal(orbitId: string, id: string, lock = false): Promise<ExternalProposalRecord | null> {
    return this.one(`SELECT * FROM factory.external_proposals WHERE account_id = $1 AND id = $2${lock ? " FOR UPDATE" : ""}`, [orbitId, id], proposalOf);
  }

  // The one an approval was asked for.
  proposalByApproval(orbitId: string, approvalKey: string): Promise<ExternalProposalRecord | null> {
    return this.one("SELECT * FROM factory.external_proposals WHERE account_id = $1 AND approval_key = $2", [orbitId, approvalKey], proposalOf);
  }

  async proposalsOf(orbitId: string, orderId: string): Promise<ExternalProposalRecord[]> {
    return (await this.db.query("SELECT * FROM factory.external_proposals WHERE account_id = $1 AND order_id = $2 ORDER BY seq DESC", [orbitId, orderId])).map(proposalOf);
  }

  // An order's proposals of pull requests to one repository, the last first.
  async pullRequestProposals(orbitId: string, orderId: string, repositoryId: string): Promise<ExternalProposalRecord[]> {
    return (await this.db.query("SELECT * FROM factory.external_proposals WHERE account_id = $1 AND order_id = $2 AND repository_id = $3 AND operation_kind = 'pull_request' ORDER BY seq DESC", [orbitId, orderId, repositoryId])).map(proposalOf);
  }

  // The pull requests that wait for a person and that nobody can let go any more: their time ran out, their work is over
  // without anybody's having accepted it, it has another candidate since, or their own does not count as verified any more.
  async adrift(now: string, limit: number): Promise<ExternalProposalRecord[]> {
    const rows = await this.db.query(
      `SELECT p.* FROM factory.external_proposals p
         JOIN factory.orders o ON o.account_id = p.account_id AND o.id = p.order_id
         JOIN workforce.missions m ON m.account_id = o.account_id AND m.id = o.mission_id
         JOIN workforce.assignments a ON a.account_id = o.account_id AND a.id = o.root_assignment_id
         LEFT JOIN LATERAL (SELECT c.candidate_tree FROM factory.checkpoints c WHERE c.account_id = o.account_id AND c.order_id = o.id ORDER BY c.created_at DESC, c.id DESC LIMIT 1) c ON true
        WHERE p.state = 'approval_requested' AND p.operation_kind = 'pull_request' AND ${notDeleting("p.account_id")}
          AND (p.expires_at <= $1 OR o.state = 'CANCELLED' OR m.state IN ('cancelled', 'failed') OR a.state IN ('CANCELLING', 'CANCELLED', 'FAILED_FINAL') OR c.candidate_tree IS DISTINCT FROM p.payload->>'candidateTree'
               OR NOT EXISTS (SELECT 1 FROM factory.verification_receipts v WHERE v.account_id = p.account_id AND v.order_id = p.order_id AND v.candidate_tree = p.payload->>'candidateTree' AND v.verdict = 'PASS'))
        ORDER BY p.seq LIMIT $2`,
      [now, limit],
    );
    return rows.map(proposalOf);
  }

  // A change of one as it was read. Null: its state is another by now, and nothing is written.
  writeProposal(read: ExternalProposalRecord, change: ProposalChange, at: string): Promise<ExternalProposalRecord | null> {
    const p = { ...read, ...change };
    return this.one(
      `UPDATE factory.external_proposals SET state = $4, approval_key = $5, cancelled_at = $6, ended_reason = $7, superseded_by = $8, updated_at = $9
        WHERE account_id = $1 AND id = $2 AND state = $3 RETURNING *`,
      [read.orbitId, read.id, read.state, p.state, p.approvalKey, p.cancelledAt, cut(p.endedReason, 1000), p.supersededBy, at],
      proposalOf,
    );
  }

  // ---- intents -----------------------------------------------------------------------------------------------------------------

  // (With how often the Factory was suspended by now, and its project's rules as they are: what is let go is let go as things
  // stand.)
  async insertIntent(orbitId: string, i: NewIntent, at: string): Promise<DispatchIntentRecord> {
    const row = await this.db.one(
      `INSERT INTO factory.dispatch_intents (id, account_id, proposal_id, order_id, approval_key, operation_key, state, step, valid_until, due_at, created_at, updated_at, suspended_count, binding_revision)
       VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7, $8, $9, $10, $10,
               coalesce((SELECT p.suspended_count FROM factory.positions p WHERE p.account_id = $2 AND p.position_kind = 'SOFTWARE_FACTORY_ENGINEER'), 0),
               coalesce((SELECT b.revision FROM factory.orders o JOIN factory.project_bindings b ON b.account_id = o.account_id AND b.id = o.project_binding_id WHERE o.account_id = $2 AND o.id = $4), 0))
       RETURNING *`,
      [i.id, orbitId, i.proposalId, i.orderId, i.approvalKey, i.operationKey, i.step, i.validUntil, i.dueAt, at],
    );
    return intentOf(row as Row);
  }

  intent(orbitId: string, id: string, lock = false): Promise<DispatchIntentRecord | null> {
    return this.one(`SELECT * FROM factory.dispatch_intents WHERE account_id = $1 AND id = $2${lock ? " FOR UPDATE" : ""}`, [orbitId, id], intentOf);
  }

  intentOfProposal(orbitId: string, proposalId: string, lock = false): Promise<DispatchIntentRecord | null> {
    return this.one(`SELECT * FROM factory.dispatch_intents WHERE account_id = $1 AND proposal_id = $2${lock ? " FOR UPDATE" : ""}`, [orbitId, proposalId], intentOf);
  }

  // Those Orbit Web takes up now, whoever's they are, the one that has waited longest first. (Those of an account that was
  // suspended wait until it goes on: nothing is written for it, and nothing read.)
  async due(now: string, limit: number): Promise<{ orbitId: string; id: string }[]> {
    const rows = await this.db.query(
      `SELECT i.account_id, i.id FROM factory.dispatch_intents i JOIN app.accounts a ON a.id = i.account_id AND a.status = 'active'
        WHERE i.due_at <= $1 AND ${notDeleting("i.account_id")} ORDER BY i.due_at, i.id LIMIT $2`,
      [now, limit],
    );
    return rows.map((r) => ({ orbitId: str(r.account_id), id: str(r.id) }));
  }

  // An account's pull requests that were let go and are not settled: they wait for their next step, or somebody out there may
  // have them.
  async underWay(orbitId: string): Promise<string[]> {
    const rows = await this.db.query("SELECT id FROM factory.dispatch_intents WHERE account_id = $1 AND state IN ('pending', 'in_flight', 'unknown') AND step IN ('branch', 'pull_request') ORDER BY id", [orbitId]);
    return rows.map((r) => str(r.id));
  }

  // Whose accounts have any (but for those that were suspended).
  async accountsUnderWay(): Promise<string[]> {
    const rows = await this.db.query(`SELECT DISTINCT i.account_id FROM factory.dispatch_intents i JOIN app.accounts a ON a.id = i.account_id AND a.status = 'active' WHERE i.state IN ('pending', 'in_flight', 'unknown') AND i.step IN ('branch', 'pull_request') AND ${notDeleting("i.account_id")}`);
    return rows.map((r) => str(r.account_id));
  }

  // A change of one as it was read. Null: somebody changed it since, and nothing is written.
  writeIntent(read: DispatchIntentRecord, change: IntentChange, at: string): Promise<DispatchIntentRecord | null> {
    const i = { ...read, ...change };
    return this.one(
      `UPDATE factory.dispatch_intents SET state = $4, step = $5, branch_at = $6, due_at = $7, tries = $8, lease_token = $9, lease_expires_at = $10, result_summary = $11::jsonb, error_detail = $12, updated_at = $13, valid_until = $14, suspended_count = $15, binding_revision = $16, version = version + 1
        WHERE account_id = $1 AND id = $2 AND version = $3 RETURNING *`,
      [read.orbitId, read.id, read.version, i.state, i.step, i.branchAt, i.dueAt, i.tries, i.leaseToken, i.leaseExpiresAt, i.resultSummary === null ? null : jsonParam(i.resultSummary), cut(i.errorDetail, 1000), at, i.validUntil, i.suspendedCount, i.bindingRevision],
      intentOf,
    );
  }

  // ---- attempts ----------------------------------------------------------------------------------------------------------------

  // The next try of an intent, written down as under way by whoever holds its lease.
  async insertAttempt(i: DispatchIntentRecord, id: string, at: string): Promise<ExternalAttemptRecord> {
    const row = await this.db.one(
      `INSERT INTO factory.external_attempts (id, account_id, intent_id, proposal_id, order_id, attempt_no, step, lease_token, idempotency_token, state, started_at)
       VALUES ($1, $2, $3, $4, $5, (SELECT COALESCE(MAX(a.attempt_no), 0) + 1 FROM factory.external_attempts a WHERE a.account_id = $2 AND a.intent_id = $3), $6, $7, $8, 'in_flight', $9)
       RETURNING *`,
      [id, i.orbitId, i.id, i.proposalId, i.orderId, i.step, i.leaseToken, i.operationKey, at],
    );
    return attemptOf(row as Row);
  }

  async attempts(orbitId: string, intentId: string): Promise<ExternalAttemptRecord[]> {
    return (await this.db.query("SELECT * FROM factory.external_attempts WHERE account_id = $1 AND intent_id = $2 ORDER BY attempt_no", [orbitId, intentId])).map(attemptOf);
  }

  latestAttempt(orbitId: string, intentId: string): Promise<ExternalAttemptRecord | null> {
    return this.one("SELECT * FROM factory.external_attempts WHERE account_id = $1 AND intent_id = $2 ORDER BY attempt_no DESC LIMIT 1", [orbitId, intentId], attemptOf);
  }

  async writeAttempt(read: ExternalAttemptRecord, change: AttemptChange): Promise<ExternalAttemptRecord> {
    const a = { ...read, ...change };
    const row = await this.db.one(
      `UPDATE factory.external_attempts SET state = $3, remote_ref = $4, remote_sha = $5, remote_tree = $6, provider_payload = $7::jsonb, reconciled_at = $8, reconciled_by = $9, ended_at = $10
        WHERE account_id = $1 AND id = $2 RETURNING *`,
      [read.orbitId, read.id, a.state, a.remoteRef, a.remoteSha, a.remoteTree, a.providerPayload === null ? null : jsonParam(a.providerPayload), a.reconciledAt, a.reconciledBy, a.endedAt],
    );
    return attemptOf(row as Row);
  }

  // ---- pull requests -------------------------------------------------------------------------------------------------------------

  // (It is read at once: what is said of it from now on is what was seen of it.)
  async insertPullRequest(orbitId: string, p: Omit<FactoryPullRequest, "version">, at: string): Promise<void> {
    await this.db.run(
      `INSERT INTO factory.pull_requests (id, account_id, order_id, proposal_id, intent_id, repository_id, provider, provider_repository, number, url, head_branch, base_branch, head_commit, base_commit, tree, draft, state, seen_head, seen_at, opened_at, check_due_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $20, $21, $21)`,
      [p.id, orbitId, p.orderId, p.proposalId, p.intentId, p.repositoryId, p.provider, p.providerRepository, p.number, p.url, p.headBranch, p.baseBranch, p.pinnedCommit, p.baseCommit, p.tree, p.draft, p.state, p.headCommit, p.seenAt, p.openedAt, at],
    );
  }

  async pullRequestsOf(orbitId: string, orderId: string): Promise<FactoryPullRequest[]> {
    return (await this.db.query("SELECT * FROM factory.pull_requests WHERE account_id = $1 AND order_id = $2 ORDER BY created_at DESC, id DESC", [orbitId, orderId])).map(pullRequestOf);
  }
}
