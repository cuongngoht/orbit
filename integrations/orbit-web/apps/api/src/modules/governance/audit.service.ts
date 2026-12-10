// THE AUDIT RECORD, as the rest of Orbit Web writes and reads it. Writing is authoritative and comes FIRST: a record is
// sealed onto its ACCOUNT's hash chain and committed (infra/governance/stores.ts AuditStore.append), and only then is
// anything told -- the app stream's `governance.changed`, sent to that account alone, is a notification that something
// may be read again, never the evidence itself. A privileged action whose record cannot be written does not happen:
// callers write the record inside the same transaction as the change, or before the action, and let a failure stop them.
//
// Each account has a chain of its own; what concerns no account (a stranger refused at the gate, a check of the
// deployment) is on the deployment's chain, which the installation's terminal reads (cli/governance.ts).
//
// What a record may carry is the allow-list its type declares (governance-core AUDIT_EVENTS); a string is also masked
// by token shape before it is sealed, so a credential pasted somewhere never reaches the record -- and a NUL character,
// which the database cannot store, is replaced before the hash is taken over it, so what is hashed is what is kept.
import { Inject, Injectable, Logger, type OnApplicationBootstrap } from "@nestjs/common";
import { verifyAgainstCheckpoint, verifyChain, verifyFromCheckpoint, type AuditEvent, type AuditEventType, type ChainCheck } from "@orbit-web/governance-core";
import type { ChainVerification } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { accountAudience, EventBus } from "../../core/events/event-bus.js";
import { AuditStore, sha256 } from "../../infra/governance/stores.js";
import { redactSecrets } from "../../infra/security/redact.js";
import { auditPrincipalOf, systemContext, type GovernanceContext } from "../auth/principal.js";

export interface AuditInput {
  type: AuditEventType;
  outcome?: string;
  data?: Record<string, unknown>;
  reasonCodes?: readonly string[];
  evidenceRefs?: readonly string[];
  agentId?: string | null;
  workspaceId?: string | null;
  runId?: string | null;
  decisionId?: string | null;
  policyRevision?: string | null;
  causationId?: string | null;
  eventId?: string;
  occurredAt?: string;
  // The chain the record goes on, when it is not the context's own account (null: the deployment's).
  accountId?: string | null;
}

const NUL = "\u0000";

const clean = (v: string): string => redactSecrets(v.includes(NUL) ? v.split(NUL).join("�") : v);

const masked = (data: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(data).map(([k, v]) => [k, typeof v === "string" ? clean(v) : v]));

const verificationOf = (check: ChainCheck): ChainVerification => {
  const checkedAt = new Date().toISOString();
  return check.ok
    ? { ok: true, count: check.count, head: check.head, brokenAt: null, eventId: null, problem: null, checkedAt }
    : { ok: false, count: check.count, head: null, brokenAt: check.brokenAt, eventId: check.eventId, problem: check.problem, checkedAt };
};

const chainName = (accountId: string | null): string => (accountId === null ? "the deployment's chain" : `account ${accountId}'s chain`);

@Injectable()
export class AuditService implements OnApplicationBootstrap {
  private readonly logger = new Logger("GovernanceAudit");
  // The last check of each chain (key: account id, or "" for the deployment's).
  private readonly lastVerification = new Map<string, ChainVerification>();

  constructor(
    @Inject(AuditStore) private readonly store: AuditStore,
    @Inject(EventBus) private readonly bus: EventBus,
  ) {}

  // At every start each chain is checked, and its head said in the log: a copy of the head kept anywhere else is what
  // shows later that nothing before it was rewritten. (0.8.2) A start checks what was recorded since the chain's
  // CHECKPOINT -- whose own record must still have the hash it had -- and the whole of every chain is checked once a day
  // (Maintenance) and whenever the owner asks (verifyAndRecord). A chain a check found broken is checked whole every time
  // until a whole check holds again: what trusts the checkpoint never hides a break found before it.
  async onApplicationBootstrap(): Promise<void> {
    for (const accountId of await this.store.chains()) await this.checkSince(accountId);
  }

  // A chain checked from its checkpoint (whole when it has none or a break is on record), the checkpoint moved to its
  // head when it holds; a chain that does not hold is recorded as such on itself.
  async checkSince(accountId: string | null): Promise<ChainVerification> {
    const cp = await this.store.checkpoint(accountId);
    if (cp === null || cp.brokenAt !== null) return this.checkWhole(accountId);
    const held = cp.seq === 0 ? null : await this.store.at(accountId, cp.seq);
    const rest = await this.store.since(accountId, cp.seq);
    const v = verificationOf(verifyFromCheckpoint(held ?? undefined, rest, sha256, cp));
    if (v.ok) this.logger.log(`audit record, ${chainName(accountId)}: ${v.count} record(s), ${rest.length} since the last check, the chain holds, head ${v.head ?? "none"}`);
    return this.settle(accountId, v, false);
  }

  // A chain checked from its first record and against its checkpoint (the daily check), the checkpoint moved to its head
  // when it holds.
  async checkWhole(accountId: string | null): Promise<ChainVerification> {
    const v = await this.whole(accountId);
    if (v.ok) this.logger.log(`audit record, ${chainName(accountId)}: ${v.count} record(s) checked whole, the chain holds, head ${v.head ?? "none"}`);
    return this.settle(accountId, v, true);
  }

  // Every chain checked from its first record (the daily check of Maintenance): how many there are.
  async checkEveryChainWhole(): Promise<number> {
    const chains = await this.store.chains();
    for (const accountId of chains) await this.checkWhole(accountId);
    return chains.length;
  }

  // A chain already read whole (the auditor's findings, a daily report), checked as the checks that write the checkpoint
  // would check it -- from the checkpoint, or `whole` -- without moving it: a read writes nothing.
  async checkLoaded(accountId: string | null, events: readonly AuditEvent[], whole = false): Promise<ChainCheck> {
    const cp = await this.store.checkpoint(accountId);
    if (cp === null) return verifyChain(events, sha256);
    if (whole || cp.brokenAt !== null) return verifyAgainstCheckpoint(events, sha256, cp);
    return verifyFromCheckpoint(cp.seq === 0 ? undefined : events[cp.seq - 1], events.slice(cp.seq), sha256, cp);
  }

  private async whole(accountId: string | null): Promise<ChainVerification> {
    return verificationOf(verifyAgainstCheckpoint(await this.store.all(accountId), sha256, await this.store.checkpoint(accountId)));
  }

  // What a check found, kept: the latest check, and the checkpoint moved (it held) or the break put on it (it did not).
  private async keep(accountId: string | null, v: ChainVerification, whole: boolean): Promise<void> {
    this.lastVerification.set(accountId ?? "", v);
    if (v.ok) await this.store.moveCheckpoint(accountId, v.count, v.head, whole);
    else await this.store.markBroken(accountId, v.brokenAt ?? 1);
  }

  private async settle(accountId: string | null, v: ChainVerification, whole: boolean): Promise<ChainVerification> {
    await this.keep(accountId, v, whole);
    if (v.ok) return v;
    this.logger.error(`audit record, ${chainName(accountId)}: the chain does NOT hold at record ${v.brokenAt} (${v.problem})`);
    await this.record(systemContext("orbit-web", accountId), { type: "audit.integrity.failed", outcome: "failed", data: { brokenAt: v.brokenAt, cause: v.problem }, evidenceRefs: v.eventId ? [v.eventId] : [] });
    return v;
  }

  // Holds the account's chain from here to the end of the caller's transaction (call it inside one). Records of one chain
  // are written one after another, so whoever writes one holds the chain until it commits -- and a command whose decision
  // is recorded holds it from its start, before it locks its rows. A transaction that would lock rows first and record
  // after holds the chain FIRST instead: two transactions at once then wait for one another, never each for a lock the
  // other holds (PostgreSQL would abort one of them for a deadlock).
  async holdChain(accountId: string): Promise<void> {
    await this.store.holdChain(accountId);
  }

  // Of these accounts' chains, the ones nobody else holds now, held to the end of the caller's transaction: answers the
  // accounts held. For a transaction that locks rows of MANY accounts and records on their chains -- the admission pass:
  // it takes each account's chain before any row of that account, and never waits for one, so it can never hold a row a
  // command needs while it waits for that command's chain. An account whose chain a command holds now is left for later,
  // wholly (none of its rows is locked or written), as rows another transaction holds are.
  holdFreeChains(accountIds: readonly string[]): Promise<string[]> {
    return this.store.holdFreeChains(accountIds);
  }

  // Writes one record onto its account's chain (inside the caller's transaction when there is one) and returns it as
  // sealed.
  async record(ctx: GovernanceContext, input: AuditInput): Promise<AuditEvent> {
    const accountId = input.accountId !== undefined ? input.accountId : ctx.accountId;
    const who = auditPrincipalOf(ctx.principal);
    const binding = ctx.principal.kind === "agent" ? ctx.principal.binding : null;
    if (accountId !== null && (await this.store.head(accountId)) === null) await this.store.openChain(accountId);
    const event = await this.store.append({
      eventId: input.eventId ?? `evt-${randomUUID()}`,
      eventType: input.type,
      // Exactly the string that is kept: what the database gives back is what the hash was taken over.
      occurredAt: new Date(input.occurredAt ?? Date.now()).toISOString(),
      accountId,
      principalId: clean(who.principalId),
      principalType: who.principalType,
      agentId: input.agentId !== undefined ? input.agentId : who.agentId,
      workspaceId: input.workspaceId !== undefined ? input.workspaceId : (binding?.resourceId ?? null),
      runId: input.runId !== undefined ? input.runId : (binding?.runId ?? null),
      correlationId: ctx.correlationId,
      causationId: input.causationId ?? null,
      policyRevision: input.policyRevision !== undefined ? input.policyRevision : (binding?.policyRevision ?? null),
      decisionId: input.decisionId ?? null,
      outcome: clean(input.outcome ?? "recorded"),
      reasonCodes: [...(input.reasonCodes ?? [])],
      evidenceRefs: [...(input.evidenceRefs ?? [])],
      data: masked(input.data ?? {}) as AuditEvent["data"],
    });
    if (accountId !== null) this.bus.publishApp("governance.changed", { area: "audit", id: event.eventId }, accountAudience(accountId));
    return event;
  }

  // A chain (an account's, or the deployment's: null), checked again from its first record and against its checkpoint.
  // What it found is kept on the checkpoint; that it did not hold is only said (the caller records it).
  async verify(accountId: string | null): Promise<ChainVerification> {
    const v = await this.whole(accountId);
    await this.keep(accountId, v, true);
    return v;
  }

  latestVerification(accountId: string | null): ChainVerification | null {
    return this.lastVerification.get(accountId ?? "") ?? null;
  }

  // The owner asked for the check: its result is itself a record, on the same chain.
  async verifyAndRecord(ctx: GovernanceContext, accountId: string): Promise<ChainVerification> {
    const v = await this.verify(accountId);
    if (v.ok) await this.record(ctx, { type: "audit.verified", outcome: "holds", accountId, data: { count: v.count, head: v.head } });
    else await this.record(ctx, { type: "audit.integrity.failed", outcome: "failed", accountId, data: { brokenAt: v.brokenAt, cause: v.problem }, evidenceRefs: v.eventId ? [v.eventId] : [] });
    return v;
  }
}
