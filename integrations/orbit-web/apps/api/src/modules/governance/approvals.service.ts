// APPROVALS OF PROTECTED ACTIONS, an account's own. An approval is of ONE action: it is bound to the action's
// fingerprint (the parameters its row declares, hashed -- governance-core approval.ts), asked for once (asking again for
// the same action is the same request), decided once by the account's OWNER on the fingerprint they read -- never by an
// agent, never by the run that asked (the database itself refuses a decision recorded as anybody's but a person's) --
// and SPENT once: consumed, in one transaction, BEFORE the action starts, against a fingerprint taken again from the
// action as it stands just before it runs. It is never a standing permission: presenting it again is refused and
// recorded (a replay), and so is presenting it for another action.
//
// What carries an action out is an EXECUTOR registered for its kind (the push broker for repository.push). An action
// with no executor is never approved into anything: the policy denies it (NO_EXECUTOR).
//
// (0.8.2) Before an approval is spent, its executor may say the action is no longer CURRENT -- decided again under the
// policy in effect for the original requester, its grant revoked, what it would send changed: ACTION_NOT_CURRENT, the
// approval is not spent, and that is never a replay. An action whose effect is Orbit Web's own (a mission created, an
// intent made ready) is worked out again and carried out INSIDE the transaction that spends its approval, so what was
// checked is what commits, and the approval and its effect commit together or not at all. An approval settled without
// its action -- rejected, expired, or spent on an effect that failed -- is an integration event (ApprovalSettled) that
// what waits on it hears; a sweep expires approvals nobody reads. One the owner GRANTED that runs out of time unspent
// (its action was not current when it was presented, and nobody presented it again) was approved: what waits on it hears
// its action failed, never that nobody approved it.
//
// (0.9.0) What only the outside can say -- a branch moved since its change was verified -- an executor is asked before the
// transaction that spends the approval, and no transaction waits for its answer. And an approval whose action will not
// happen any more, because it was called off or something newer took its place, is taken back: it ends as one that ran out
// of time does, and says why.
import { HttpStatus, Inject, Injectable, Logger } from "@nestjs/common";
import { askRefusal, consumeRefusal, decideRefusal, stateAt, type ActionKind } from "@orbit-web/governance-core";
import { checkApprovalDecision, type ApprovalView } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { accountAudience, EventBus } from "../../core/events/event-bus.js";
import { accepted, ApiError, conflict, notFound } from "../../common/errors.js";
import { Db } from "../../infra/db/db.js";
import { ApprovalStore, type ApprovalRecord } from "../../infra/governance/stores.js";
import { enterCompany } from "../../contexts/shared/infrastructure/company-gate.js";
import { appendEvents } from "../../contexts/shared/infrastructure/outbox.js";
import { auditPrincipalOf, labelOf, systemContext, type GovernanceContext } from "../auth/principal.js";
import { redactSecrets } from "../../infra/security/redact.js";
import { AuditService } from "./audit.service.js";

// How long a request waits for the owner, and a granted approval for its action.
export const APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;

export interface ExecutionResult {
  ok: boolean;
  // One line: what happened (scrubbed by the executor).
  outcome: string;
}

export interface Executor {
  // The fingerprint of the action as it stands NOW: what it would do if it ran this moment.
  fingerprintNow(approval: ApprovalRecord): Promise<string>;
  // (0.8.2) Why the action may no longer run as it stands now, or null: decided again under the policy in effect for
  // the ORIGINAL requester (never the person who approved it), its grants, revocations, destination and credential
  // checked again. A reason refuses the approval's consumption as ACTION_NOT_CURRENT. Absent: the fingerprint is all.
  revalidate?(approval: ApprovalRecord): Promise<string | null>;
  // (0.9.0) Why the action no longer fits what is out there -- or null: it fits, or nobody out there could say. Asked with
  // no transaction held, just before the one that spends the approval; a reason refuses it as ACTION_NOT_CURRENT. Only of an
  // executor whose effect is Orbit Web's own: one that works outside is worked out out there anyway.
  outside?(approval: ApprovalRecord): Promise<string | null>;
  // (0.8.2) The action's own effect inside Orbit Web, in the transaction that spends its approval (a savepoint of it):
  // the approval and what it did commit together. It acts as the ORIGINAL requester, rebuilt from its own record (as
  // `revalidate` decides as them) -- never as whoever presented the approval -- and settles what it acts for itself: a
  // failure it can name is a result, not a throw. A throw rolls its savepoint back, is recorded as the action's
  // failure, and is said to what waits on the approval (ApprovalSettled, failed). Exactly one of this and `run`.
  commitInConsume?(approval: ApprovalRecord): Promise<ExecutionResult>;
  // An effect outside Orbit Web (a push): carried out once the approval is spent. `ctx` is whoever presented it -- the
  // owner who granted it, or the run that presented it -- for the record; it is no authority to act as.
  run?(ctx: GovernanceContext, approval: ApprovalRecord): Promise<ExecutionResult>;
}

// What a failure said, with anything shaped like a credential masked (it is kept with the approval and said back).
const brief = (err: unknown, max: number): string => redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, max);

// An approval's aggregate in the office journal: the uuid its id is made of (`apr-<uuid>`).
const aggregateOf = (approvalId: string): string => (approvalId.startsWith("apr-") ? approvalId.slice(4) : approvalId);
// The company's -- an employee's, or what Orbit Web asks of its work -- and not one of a person's chat (which is a workspace).
export const isCompanys = (a: ApprovalRecord): boolean => a.workspaceId === null;

export interface ApprovalAsk {
  action: ActionKind;
  environment: string;
  fingerprint: string;
  params: ApprovalRecord["params"];
  summary: string;
  decisionId: string | null;
  workspaceId: string | null;
  agentId: string | null;
  runId: string | null;
  change: ApprovalRecord["change"];
}

const viewOf = (a: ApprovalRecord, now: string): ApprovalView => {
  const { accountId: _account, ...rest } = a;
  return { ...rest, state: stateAt(a, now) };
};

const REFUSALS: Record<string, string> = {
  APPROVAL_CONSUMED: "This approval was already spent on its action: an approval is used once. The action is asked for, and approved, again.",
  APPROVAL_EXPIRED: "This approval ran out of time.",
  APPROVAL_NOT_GRANTED: "This approval was not granted.",
  FINGERPRINT_MISMATCH: "The action is no longer the one that was approved: what it would do changed since it was asked for (a push's commit, branch or remote moved; a mail's recipients or text changed).",
  ACTION_NOT_CURRENT: "The approved action may no longer run as it stands now",
};
// One that was taken back did not run out of time: what it was about ended first, and it says why (`withdraw`).
const takenBack = (a: ApprovalRecord, refusal: string): string | null => (refusal === "APPROVAL_EXPIRED" && a.outcome !== null ? `Nobody is asked for this any more: ${a.outcome}` : null);
const notDecided = (a: ApprovalRecord, refusal: string): string => takenBack(a, refusal) ?? (refusal === "APPROVAL_EXPIRED" ? "This request ran out of time: it is asked for again." : "This approval was already decided.");

@Injectable()
export class ApprovalService {
  private readonly logger = new Logger("Approvals");
  private readonly executors = new Map<string, Executor>();

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(ApprovalStore) private readonly store: ApprovalStore,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(EventBus) private readonly bus: EventBus,
  ) {}

  registerExecutor(action: ActionKind, executor: Executor): void {
    if ((executor.run === undefined) === (executor.commitInConsume === undefined)) throw new Error(`the executor of ${action} must carry it out in exactly one way: inside the consumption, or after it`);
    this.executors.set(action, executor);
  }

  async list(accountId: string, o: { workspaceId?: string; action?: string; limit?: number } = {}): Promise<ApprovalView[]> {
    const now = new Date().toISOString();
    const out: ApprovalView[] = [];
    for (const a of await this.store.list(accountId, o)) out.push(viewOf(await this.expireIfDue(a, now), now));
    return out;
  }

  // (0.8.2) The owner's list: a page of one state's approvals as they stand now (or every one's), newest first, with the
  // cursor of the next page and a count of each state -- so one waiting is never pushed out of sight by newer ones.
  async page(accountId: string, q: { state: ApprovalView["state"] | null; before: { at: string; id: string } | null; limit: number }): Promise<{ approvals: ApprovalView[]; nextCursor: string | null; counts: Record<ApprovalView["state"], number> }> {
    const now = new Date().toISOString();
    const rows = await this.store.page(accountId, { now, ...q });
    const shown = rows.slice(0, q.limit);
    const approvals: ApprovalView[] = [];
    for (const r of shown) approvals.push(viewOf(await this.expireIfDue(r.record, now), now));
    return { approvals, nextCursor: rows.length > q.limit ? (shown.at(-1)?.cursor ?? null) : null, counts: await this.store.counts(accountId, now) };
  }

  async view(accountId: string, id: string): Promise<ApprovalView> {
    const now = new Date().toISOString();
    return viewOf(await this.expireIfDue(await this.existing(accountId, id), now), now);
  }

  // (0.9.0) Those that ended since then -- decided, or out of time -- the last first. Reading them settles nothing.
  async settledSince(accountId: string, since: string, limit: number): Promise<ApprovalView[]> {
    const now = new Date().toISOString();
    return (await this.store.settledSince(accountId, now, since, limit)).map((a) => viewOf(a, now));
  }

  async pendingCount(accountId: string): Promise<number> {
    return this.store.pendingCount(accountId, new Date().toISOString());
  }

  // A request for the owner's approval of one action of the context's account; the open one when that very action was
  // already asked for.
  async request(ctx: GovernanceContext, ask: ApprovalAsk): Promise<ApprovalRecord> {
    const accountId = this.accountOf(ctx);
    const now = new Date().toISOString();
    return this.db.tx(async () => {
      const same = await this.store.byFingerprint(accountId, ask.fingerprint);
      if (askRefusal(same, ask.fingerprint, now) === "ALREADY_ASKED") return same.find((a) => ["pending", "granted"].includes(stateAt(a, now))) as ApprovalRecord;
      const record: ApprovalRecord = {
        id: `apr-${randomUUID()}`,
        accountId,
        action: ask.action,
        environment: ask.environment,
        fingerprint: ask.fingerprint,
        params: ask.params,
        summary: ask.summary,
        state: "pending",
        requestedAt: now,
        requestedBy: labelOf(ctx.principal),
        requestedByType: auditPrincipalOf(ctx.principal).principalType,
        agentId: ask.agentId,
        workspaceId: ask.workspaceId,
        runId: ask.runId,
        decisionId: ask.decisionId,
        expiresAt: new Date(Date.parse(now) + APPROVAL_TTL_MS).toISOString(),
        decidedBy: null,
        decidedAt: null,
        consumedAt: null,
        outcome: null,
        result: null,
        change: ask.change,
      };
      await this.store.insert(record);
      await this.audit.record(ctx, { type: "approval.requested", outcome: "pending", accountId, decisionId: ask.decisionId, workspaceId: ask.workspaceId, agentId: ask.agentId, runId: ask.runId, data: { approvalId: record.id, action: ask.action, fingerprint: ask.fingerprint, expiresAt: record.expiresAt } });
      this.changed(accountId, record.id, "pending");
      return record;
    });
  }

  // The owner's decision on the fingerprint they read. A granted action with an executor is carried out at once -- its
  // approval spent first.
  async grant(ctx: GovernanceContext, id: string, body: unknown): Promise<ApprovalView> {
    const req = accepted(checkApprovalDecision(body));
    const accountId = this.accountOf(ctx);
    await this.decide(ctx, accountId, id, req.fingerprint, "granted");
    const approval = await this.existing(accountId, id);
    if (this.executors.has(approval.action)) await this.execute(ctx, id);
    return this.view(accountId, id);
  }

  async reject(ctx: GovernanceContext, id: string, body: unknown): Promise<ApprovalView> {
    const req = accepted(checkApprovalDecision(body));
    const accountId = this.accountOf(ctx);
    await this.decide(ctx, accountId, id, req.fingerprint, "rejected");
    return this.view(accountId, id);
  }

  private async decide(ctx: GovernanceContext, accountId: string, id: string, fingerprint: string, to: "granted" | "rejected"): Promise<void> {
    const now = new Date().toISOString();
    const decider = auditPrincipalOf(ctx.principal).principalType;
    const a = await this.expireIfDue(await this.existing(accountId, id), now);
    if (decider !== "human" || ctx.principal.kind !== "owner") {
      await this.audit.record(ctx, { type: "authz.denied", outcome: "refused", accountId, workspaceId: a.workspaceId, data: { action: "governance.approval.decide", route: `decide ${id}`, cause: "not_a_person" } });
      throw new ApiError(HttpStatus.FORBIDDEN, "decider_not_a_person", "Only the account's owner decides an approval: never an agent, never the run that asked.");
    }
    await this.db.tx(async () => {
      if (isCompanys(a)) await enterCompany(this.db, accountId);
      if (a.fingerprint !== fingerprint) throw conflict("fingerprint_mismatch", "This is not the action you read: read the approval again.");
      const refusal = decideRefusal(a, now, decider);
      if (refusal !== null) throw conflict(refusal.toLowerCase(), notDecided(a, refusal));
      if (!(await this.store.transition(accountId, id, "pending", to, { decidedBy: labelOf(ctx.principal), decidedByType: "human", decidedAt: now }))) throw conflict("approval_decided", "This approval was already decided.");
      await this.audit.record(ctx, { type: to === "granted" ? "approval.granted" : "approval.rejected", outcome: to, accountId, decisionId: a.decisionId, workspaceId: a.workspaceId, agentId: a.agentId, runId: a.runId, data: { approvalId: id, fingerprint: a.fingerprint } });
      if (to === "rejected") await this.settled(a, "rejected", labelOf(ctx.principal));
      else await this.said(a, "ApprovalGranted", labelOf(ctx.principal), {});
      this.changed(accountId, id, to);
    });
  }

  // What waits on an approval hears it ended without its action (in the transaction of the move).
  private settled(a: ApprovalRecord, state: "rejected" | "expired" | "failed", actor: string): Promise<void> {
    return this.said(a, "ApprovalSettled", actor, { state });
  }

  private async said(a: ApprovalRecord, type: "ApprovalGranted" | "ApprovalSettled", actor: string, more: Record<string, string>): Promise<void> {
    await appendEvents(this.db, { orbitId: a.accountId, actor, correlationId: `approval:${a.id}` }, [{ type, aggregateType: "approval", aggregateId: aggregateOf(a.id), aggregateVersion: 1, payload: { approvalId: a.id, action: a.action, ...more } }]);
  }

  // Spends the approval -- once, on the fingerprint of the action as it stands now -- then carries the action out.
  // Whoever presents it a second time, or for another action, is refused and recorded.
  async execute(ctx: GovernanceContext, id: string): Promise<ApprovalView> {
    const accountId = this.accountOf(ctx);
    const approval = await this.existing(accountId, id);
    const executor = this.executors.get(approval.action);
    if (executor === undefined) throw new ApiError(HttpStatus.CONFLICT, "no_executor", `Nothing in Orbit Web carries out ${approval.action}.`);
    // An effect outside Orbit Web is worked out before its approval is spent (that may ask the outside: a remote's head);
    // one of Orbit Web's own is worked out inside the transaction that spends it and commits the effect.
    const before = executor.commitInConsume === undefined ? await this.current(executor, approval) : null;
    const unfit = approval.state === "granted" ? ((await executor.outside?.(approval).catch((err: unknown) => this.unasked(approval, err))) ?? null) : null;
    const spent = await this.consume(ctx, accountId, id, before, unfit, executor);
    const result = spent.result ?? (await this.runOutside(ctx, executor, spent.approval));
    this.changed(accountId, id, result.ok ? "completed" : "failed");
    if (!result.ok) this.logger.warn(`approval ${id}: ${result.outcome}`);
    return this.view(accountId, id);
  }

  // What could not be asked is no reason against the action: whatever carries it out asks again before it does anything.
  private unasked(a: ApprovalRecord, err: unknown): null {
    this.logger.warn(`approval ${a.id}: what is outside could not be asked: ${brief(err, 200)}`);
    return null;
  }

  // The action as it stands now: its fingerprint, and why it may no longer run (an error working either out is a reason
  // -- the action is not current -- never a different action, which is what a mismatch says).
  // Inside the spending transaction each is a savepoint of its own: a statement that fails is a reason, and leaves the
  // transaction usable.
  private async current(executor: Executor, approval: ApprovalRecord): Promise<{ fingerprint: string | null; why: string | null }> {
    const guarded = <T>(work: () => Promise<T>): Promise<T> => (this.db.inTransaction() ? this.db.tx(work) : work());
    let fingerprint: string;
    try {
      fingerprint = await guarded(() => executor.fingerprintNow(approval));
    } catch (err) {
      return { fingerprint: null, why: brief(err, 200) || "its action could not be worked out" };
    }
    const revalidate = executor.revalidate?.bind(executor);
    if (revalidate === undefined) return { fingerprint, why: null };
    try {
      return { fingerprint, why: await guarded(() => revalidate(approval)) };
    } catch (err) {
      return { fingerprint, why: brief(err, 200) || "it could not be checked again" };
    }
  }

  private about(a: ApprovalRecord) {
    return { accountId: a.accountId, decisionId: a.decisionId, workspaceId: a.workspaceId, agentId: a.agentId, runId: a.runId };
  }

  private async executing(ctx: GovernanceContext, a: ApprovalRecord): Promise<void> {
    await this.audit.record(ctx, { type: "protected.executing", outcome: "executing", ...this.about(a), data: { approvalId: a.id, action: a.action, fingerprint: a.fingerprint } });
  }

  private async executed(ctx: GovernanceContext, a: ApprovalRecord, result: ExecutionResult): Promise<void> {
    await this.store.setOutcome(a.accountId, a.id, result.outcome, result.ok ? "ok" : "failed");
    await this.audit.record(ctx, { type: result.ok ? "protected.completed" : "protected.failed", outcome: result.ok ? "completed" : "failed", ...this.about(a), data: { approvalId: a.id, action: a.action, fingerprint: a.fingerprint, ...(result.ok ? {} : { cause: result.outcome }) } });
  }

  // An action whose effect is outside Orbit Web, carried out once its approval is spent.
  private async runOutside(ctx: GovernanceContext, executor: Executor, consumed: ApprovalRecord): Promise<ExecutionResult> {
    // Bound: an executor is an object whose methods use their own `this` (the connector writer's sign-in).
    const run = (executor.run as NonNullable<Executor["run"]>).bind(executor);
    await this.executing(ctx, consumed);
    let result: ExecutionResult;
    try {
      result = await run(ctx, consumed);
    } catch (err) {
      result = { ok: false, outcome: brief(err, 300) || "failed" };
    }
    await this.executed(ctx, consumed, result);
    return result;
  }

  // Spends the approval -- once, on the action as it stands now (`before`, or worked out here, inside the transaction) --
  // and, for an action whose effect is Orbit Web's own, carries it out in the same transaction. `unfit`: what is out there
  // says why it may not run.
  private async consume(ctx: GovernanceContext, accountId: string, id: string, before: { fingerprint: string | null; why: string | null } | null, unfit: string | null, executor: Executor): Promise<{ approval: ApprovalRecord; result: ExecutionResult | null }> {
    const at = new Date().toISOString();
    const outcome = await this.db.tx(async (): Promise<{ approval: ApprovalRecord; result: ExecutionResult | null } | { refused: string; why: string | null; over: string | null }> => {
      const a = await this.existing(accountId, id);
      if (isCompanys(a)) await enterCompany(this.db, accountId);
      const about = this.about(a);
      const now = before ?? (await this.current(executor, a));
      const notNow = now.why ?? unfit;
      const refusal = consumeRefusal(a, now.fingerprint, at, notNow === null);
      if (refusal !== null) {
        await this.audit.record(ctx, { type: "approval.consume.refused", outcome: "refused", ...about, data: { approvalId: id, fingerprint: a.fingerprint, cause: refusal } });
        return { refused: refusal, why: notNow, over: takenBack(a, refusal) };
      }
      if (!(await this.store.transition(accountId, id, "granted", "consumed", { consumedAt: at }))) {
        await this.audit.record(ctx, { type: "approval.consume.refused", outcome: "refused", ...about, data: { approvalId: id, fingerprint: a.fingerprint, cause: "APPROVAL_CONSUMED" } });
        return { refused: "APPROVAL_CONSUMED", why: null, over: null };
      }
      await this.audit.record(ctx, { type: "approval.consumed", outcome: "consumed", ...about, data: { approvalId: id, fingerprint: a.fingerprint } });
      const consumed: ApprovalRecord = { ...a, state: "consumed", consumedAt: at };
      const inside = executor.commitInConsume?.bind(executor);
      if (inside === undefined) return { approval: consumed, result: null };
      await this.executing(ctx, consumed);
      let threw = false;
      const result = await this.db.tx(() => inside(consumed)).catch((err: unknown): ExecutionResult => {
        threw = true;
        return { ok: false, outcome: brief(err, 300) || "failed" };
      });
      await this.executed(ctx, consumed, result);
      // What the effect would have settled went with its savepoint: what waits on the approval hears it ended without it.
      if (threw) await this.settled(consumed, "failed", labelOf(ctx.principal));
      return { approval: consumed, result };
    });
    if ("refused" in outcome) {
      const why = outcome.refused === "ACTION_NOT_CURRENT" && outcome.why !== null ? `: ${outcome.why.replace(/\.$/, "")}.` : "";
      throw new ApiError(HttpStatus.CONFLICT, outcome.refused.toLowerCase(), outcome.over ?? `${REFUSALS[outcome.refused] ?? "This approval cannot be spent."}${why}`);
    }
    return outcome;
  }

  // A pending or granted approval past its time is EXPIRED, and recorded -- and heard -- so once.
  private async expireIfDue(a: ApprovalRecord, now: string): Promise<ApprovalRecord> {
    if (stateAt(a, now) !== "expired" || a.state === "expired") return a;
    await this.expire(a);
    return { ...a, state: "expired" };
  }

  // Moves one approval past its time to EXPIRED: false when somebody else already moved it. What waits on it hears it
  // expired -- or, when the owner had granted it, that its action failed (it was approved, and never carried out).
  private async expire(a: ApprovalRecord, outcome?: string): Promise<boolean> {
    const moved = await this.db.tx(async () => {
      if (!(await this.store.transition(a.accountId, a.id, a.state, "expired", outcome === undefined ? {} : { outcome }))) return false;
      await this.audit.record(systemContext("orbit-web", a.accountId), { type: "approval.expired", outcome: "expired", workspaceId: a.workspaceId, agentId: a.agentId, data: { approvalId: a.id } });
      await this.settled(a, a.state === "granted" ? "failed" : "expired", "system:orbit-web");
      return true;
    });
    if (moved) this.changed(a.accountId, a.id, "expired");
    return moved;
  }

  // (0.9.0) Takes back a request nobody decided yet, or one that was granted and never spent: what it was about will not
  // happen any more. False: it had ended already. A decision takes an approval's row before its account's chain, and so does
  // this: it is a transaction of its own, or the first thing of its caller's.
  async withdraw(accountId: string, id: string, why: string): Promise<boolean> {
    const a = await this.store.get(accountId, id);
    return a !== null && (a.state === "pending" || a.state === "granted") && this.expire(a, brief(why, 300));
  }

  // (0.9.1) Everything its company asked of the account's owner, taken back: nobody decides on it any more. Returns how many
  // it took back of at most `limit`.
  async withdrawCompanys(accountId: string, why: string, limit = 100): Promise<number> {
    let moved = 0;
    for (const a of await this.store.openCompanys(accountId, limit)) if (await this.expire(a, brief(why, 300))) moved += 1;
    return moved;
  }

  // (0.8.2) THE EXPIRY SWEEP: approvals past their time are expired now -- not only when somebody next reads one -- so
  // what waits on one hears it ended. Returns how many it expired; the maintenance loop runs it.
  async expireDue(now = new Date().toISOString(), limit = 100): Promise<number> {
    let moved = 0;
    for (const a of await this.store.due(now, limit)) if (await this.expire(a)) moved += 1;
    return moved;
  }

  private accountOf(ctx: GovernanceContext): string {
    if (ctx.accountId === null) throw new ApiError(HttpStatus.FORBIDDEN, "no_account", "An approval is an account's: this request is no account's.");
    return ctx.accountId;
  }

  private async existing(accountId: string, id: string): Promise<ApprovalRecord> {
    const a = await this.store.get(accountId, id);
    if (a === null) throw notFound("The approval");
    return a;
  }

  private changed(accountId: string, approvalId: string, state: string): void {
    this.bus.publishApp("approval.changed", { approvalId, state }, accountAudience(accountId));
  }
}
