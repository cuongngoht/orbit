// WHETHER A MESSAGE AN EMPLOYEE PROPOSED MAY GO, asked of whoever says so -- and asked again each time it comes nearer to
// going: when it is proposed, when a person approves it, and just before it is handed to Microsoft. The employee's grant, as
// it is then, must let them propose to that chat with an account that may send; and the account's policy (`teams.send`,
// recorded) decides it as the employee that proposed it.
//
// The policy may let messages go by themselves. Never those of work that a rule or another system started: nobody asked for
// that work in person, so a person reads each.
import { Inject, Injectable } from "@nestjs/common";
import { fingerprintOf } from "@orbit-web/governance-core";
import { Db } from "../../../infra/db/db.js";
import { RunBindingStore, sha256, type RunBinding } from "../../../infra/governance/stores.js";
import { contextOf, type GovernanceContext } from "../../../modules/auth/principal.js";
import { ApprovalService } from "../../../modules/governance/approvals.service.js";
import { PolicyService, type Decision } from "../../../modules/governance/policy.service.js";
import { AUTOMATED_ORIGIN_KINDS } from "../../work/domain/origin.js";
import { TYPE_WORDS } from "../domain/conversations.js";
import { peopleKey, sendParams, type ChatPerson, type SendSubject } from "../domain/outbound.js";
import type { OutboundRecord } from "../infrastructure/outbound.repository.js";
import { ReadableConversations } from "./readable-conversations.js";

export const SEND = "teams.send";
const ENVIRONMENT = "local";

// What of a message is asked about: as it is kept, or is about to be.
export type Proposed = Pick<OutboundRecord, "id" | "connectionId" | "account" | "employeeId" | "employeeName" | "conversation" | "people" | "textDigest"> & { missionId: string | null };

export const proposedOf = (o: OutboundRecord): Proposed => ({ ...o, missionId: o.mission?.id ?? null });

export const digestOf = (text: string): string => sha256(text);

export const subjectOf = (m: Pick<Proposed, "id" | "connectionId" | "conversation" | "people" | "textDigest">): SendSubject => ({
  id: m.id,
  connectionId: m.connectionId,
  conversationKey: m.conversation.key,
  peopleDigest: sha256(peopleKey(m.people)),
  textDigest: m.textDigest,
});

export const fingerprintFor = (m: Parameters<typeof subjectOf>[0]): string => fingerprintOf(SEND, ENVIRONMENT, sendParams(subjectOf(m)), sha256);

// What was made of it: it may go, a person is asked, or it may not.
export interface LetGo {
  state: "ready" | "awaiting_approval" | "refused";
  reason: string | null;
  approvalId: string | null;
  decisionId: string;
}

const others = (people: readonly ChatPerson[]): string => `${people.length} other ${people.length === 1 ? "person" : "people"}`;

// What a person reads an approval by in a list: who proposes to write where, never what, nor what the chat is called or who
// is in it -- the card reads that from the message itself.
const summaryOf = (m: Proposed): string => `${m.employeeName} proposes a message from ${m.account} to a ${TYPE_WORDS[m.conversation.type]}${m.conversation.type === "oneOnOne" ? "" : ` with ${others(m.people)}`}`.slice(0, 300);

const workOf = (b: RunBinding, orbitId: string, employeeId: string): boolean => b.kind === "assignment" && b.resourceKind === "employee" && b.resourceId === employeeId && b.accountId === orbitId;

@Injectable()
export class OutboundRights {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(ReadableConversations) private readonly readable: ReadableConversations,
    @Inject(PolicyService) private readonly policy: PolicyService,
    @Inject(ApprovalService) private readonly approvals: ApprovalService,
    @Inject(RunBindingStore) private readonly bindings: RunBindingStore,
  ) {}

  // Why it may not go, as the employee's grant and the account stand now (null: they let it).
  async standing(orbitId: string, m: Proposed): Promise<string | null> {
    const g = (await this.readable.of(orbitId, m.employeeId)).find((x) => x.connectionId === m.connectionId && x.conversations.some((c) => c.key === m.conversation.key));
    if (g === undefined) return `${m.employeeName} may not read that chat with ${m.account} any more (it was taken back, or ran out; the account is not signed in; or ${m.employeeName} does not work here any more)`;
    if (!g.propose) return `${m.employeeName} is not let propose messages with ${m.account} any more`;
    return g.canSend ? null : `${m.account} does not let Orbit Web send messages any more`;
  }

  // The attempt whose call this is: an employee's own work on an assignment -- never a chat's, a research session's or CEO
  // Chat's (null: it is none).
  attemptOf(ctx: GovernanceContext, orbitId: string, employeeId: string): RunBinding | null {
    const binding = ctx.principal.kind === "agent" ? ctx.principal.binding : null;
    return binding !== null && workOf(binding, orbitId, employeeId) ? binding : null;
  }

  // The attempt that proposed it, as its run's binding names it (it may have ended long ago): what the policy decides it as.
  // Null: it is not known any more.
  async proposerOf(orbitId: string, o: OutboundRecord): Promise<RunBinding | null> {
    const b = o.runId === null ? null : await this.bindings.get(orbitId, o.runId);
    return b !== null && workOf(b, orbitId, o.employeeId) ? b : null;
  }

  // The account's policy on this message, decided as the employee (recorded). `approved`: the approval of exactly this that
  // was spent on it already. `ask`: a person is asked, whatever the policy lets go.
  async letGo(binding: RunBinding, m: Proposed, o: { approved?: string | null; ask?: boolean } = {}): Promise<LetGo> {
    const approved = o.approved ?? null;
    const d = await this.decided(binding, m);
    if (d.verdict === "deny") return { state: "refused", reason: `The account's policy in effect does not let it be sent (${d.reasonCodes.join(", ") || "deny"}; decision ${d.decisionId}).`, approvalId: approved, decisionId: d.decisionId };
    const free = d.verdict === "allow" && o.ask !== true && !(await this.automated(binding.accountId, m.missionId));
    if (free || approved !== null) return { state: "ready", reason: null, approvalId: approved, decisionId: d.decisionId };
    const asked = await this.approvals.request(contextOf({ kind: "agent", binding }), { action: SEND, environment: ENVIRONMENT, fingerprint: fingerprintFor(m), params: sendParams(subjectOf(m)), summary: summaryOf(m), decisionId: d.decisionId, workspaceId: null, agentId: binding.agentId, runId: binding.runId, change: null });
    return { state: "awaiting_approval", reason: null, approvalId: asked.id, decisionId: d.decisionId };
  }

  // Whether the policy denies it now, asked again as the employee (null: it does not).
  async denied(binding: RunBinding, m: Proposed): Promise<string | null> {
    const d = await this.decided(binding, m);
    return d.verdict === "deny" ? `the account's policy in effect does not let it be sent now (decision ${d.decisionId})` : null;
  }

  private decided(binding: RunBinding, m: Proposed): Promise<Decision> {
    const s = subjectOf(m);
    return this.policy.decide(contextOf({ kind: "agent", binding }), { action: SEND, resource: `teams:${s.connectionId}/${s.conversationKey}`, environment: ENVIRONMENT, scope: "ACCOUNT_EMPLOYEE", params: sendParams(s), grant: "held" });
  }

  private async automated(orbitId: string, missionId: string | null): Promise<boolean> {
    if (missionId === null) return false;
    const r = await this.db.one("SELECT origin_kind FROM workforce.missions WHERE account_id = $1 AND id = $2", [orbitId, missionId]);
    return r !== null && (AUTOMATED_ORIGIN_KINDS as readonly unknown[]).includes(r.origin_kind);
  }
}
