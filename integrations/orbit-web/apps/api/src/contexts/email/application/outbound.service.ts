// MAIL AN EMPLOYEE PROPOSES, AND ITS SENDING (0.8.2, P4-3). An employee's attempt proposes a reply to a mail of a folder
// it may read, or a new mail, from a mailbox a person let it reply or send from -- to addresses on the allow-list that
// person set for it, every one of them. Orbit Web writes the mail itself (plain text, a Message-ID of its own) and keeps
// it, and the account's policy decides it (`email.send`, recorded) as that employee: let go, asked of the owner
// (Governance → Approvals), or refused. An employee may also only draft a reply, which nothing sends, and propose it
// later.
//
// What is let go is handed to its provider by a job, never by the attempt: the grant, the allow-list, the mailbox's
// sign-in and the account's policy are asked again just before, as the employee that proposed it -- and again when the
// owner approves it (an approval binds the mail's id, its mailbox, its recipients and a digest of its text). The mail is
// written `sending`, in a transaction of its own, BEFORE the provider is asked, and only the try that wrote it settles
// it. A provider that says it was not sent lets it be handed over again later; one that may have sent it leaves it
// `unknown`, and a try that never came back leaves it `needs_reconciliation` -- neither is handed over again by Orbit
// Web: a person says whether it went. A provider that took it says only that it took it to send: Orbit Web never says a
// mail was delivered.
import { Inject, Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import {
  checkReconcileEmailOutbound,
  EMAIL_LIMITS,
  EMAIL_OUTBOUND_CANCELLABLE,
  EMAIL_OUTBOUND_RECONCILABLE,
  EMAIL_OUTBOUND_STATES,
  isWorkforceId,
  type EmailOutboundOperation,
  type EmailOutboundPage,
  type EmailOutboundState,
  type EmailOutboundView,
} from "@orbit-web/contracts";
import { fingerprintOf } from "@orbit-web/governance-core";
import { randomUUID } from "node:crypto";
import { accepted } from "../../../common/errors.js";
import { Db } from "../../../infra/db/db.js";
import { RunBindingStore, sha256, type ApprovalRecord, type RunBinding } from "../../../infra/governance/stores.js";
import { contextOf, systemContext, type GovernanceContext, type Principal } from "../../../modules/auth/principal.js";
import { ApprovalService, type ExecutionResult, type Executor } from "../../../modules/governance/approvals.service.js";
import { AuditService } from "../../../modules/governance/audit.service.js";
import { PolicyService } from "../../../modules/governance/policy.service.js";
import type { ToolAnswer } from "../../execution/application/tools.service.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { idFilter, nextCursorOf, pageOf, stateFilter } from "../../shared/application/paging.js";
import { conflictWith, missing, stale } from "../../shared/domain.js";
import { EventDispatcher } from "../../shared/infrastructure/consumers.js";
import { backoffMs, JobQueue, type JobOutcome, type JobRecord } from "../../shared/infrastructure/jobs.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { isOutboundMessageId, mimeOf, MimeRefusal, outboundMessageId } from "../domain/mime-builder.js";
import { contentOf, notAllowed, recipientsParam, referencesOf, replyRecipients, replySubjectOf, sendRecipients, subjectProblem, textProblem } from "../domain/outbound.js";
import type { ReadableGrant } from "../infrastructure/mailbox-grants.repository.js";
import { ReadableMailboxes } from "./readable-mailboxes.js";
import { OutboundRepository, outboundViewOf, type NewOutbound, type OutboundChange, type OutboundRecord } from "../infrastructure/outbound.repository.js";
import { EmailBroker, MailRefusal } from "./email-broker.js";
import { EmailProviderError, type EmailProviderProblem, type MailSent } from "./email-provider.port.js";
import { MailboxReader } from "./mailbox-reader.js";

const ACTION = "email.send";
const ENVIRONMENT = "local";
export const SEND_JOB = "email.send";
// The longest one hand-over may take (Gmail's is a send and a read of what it sent).
const DEADLINE_MS = 180_000;
// A mail is handed to its provider at most this many times; one it never took is then not sent.
export const MAX_HANDOVERS = 10;
// How long a mail waits while Orbit Web's own registration with its provider does not work (the installation's to fix).
const REGISTRATION_WAIT_MS = 15 * 60_000;
const DAY_MS = 86_400_000;
// A provider's "retry after", held to between a second and an hour.
const waitOf = (ms: number): number => Math.min(3_600_000, Math.max(1000, ms));
const brief = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 300);

function refuse(message: string): never {
  throw new MailRefusal(message);
}

const answer = (text: string, isError = false): ToolAnswer => ({ text, isError });

// The attempt whose tool call proposes a mail: an employee's own work on an assignment, in this account -- never a chat,
// a research session or a CEO Chat answer.
export interface Proposer {
  ctx: GovernanceContext;
  orbitId: string;
  employeeId: string;
  binding: RunBinding;
  // The grants a mailbox was asked under while proposing (the mail a reply answers, read), told to its tool (ToolAnswer.uses).
  uses: Set<string>;
}

const proposedBy = (b: RunBinding, orbitId: string, employeeId: string): boolean => b.kind === "assignment" && b.resourceKind === "employee" && b.resourceId === employeeId && b.accountId === orbitId;

export function proposerOf(ctx: GovernanceContext, orbitId: string, employeeId: string): Proposer {
  const binding = ctx.principal.kind === "agent" ? ctx.principal.binding : null;
  if (binding === null || !proposedBy(binding, orbitId, employeeId)) return refuse("Only an employee's own work on an assignment proposes a mail.");
  return { ctx, orbitId, employeeId, binding, uses: new Set() };
}

// A new mail, as an employee asks for one.
export interface SendAsk {
  mailbox: string;
  to: readonly string[];
  cc: readonly string[];
  subject: string;
  text: string;
}

// What an employee proposes, as Orbit Web writes it.
interface Proposed {
  operation: EmailOutboundOperation;
  to: string[];
  cc: string[];
  subject: string;
  text: string;
  originalMessageId: string | null;
  inReplyTo: string | null;
  references: string[];
  threadId: string | null;
}

// What an approval of a mail is bound to, and the account's policy decides it on.
interface SendSubject {
  id: string;
  connectionId: string;
  mailbox: string;
  operation: EmailOutboundOperation;
  to: readonly string[];
  cc: readonly string[];
  contentDigest: string;
  inReplyTo: string | null;
}

const sendParams = (o: SendSubject): Record<string, string | null> => ({ outboundId: o.id, connection: o.connectionId, mailbox: o.mailbox, operation: o.operation, recipients: recipientsParam(o.to, o.cc), contentDigest: o.contentDigest, inReplyTo: o.inReplyTo });
const resourceOf = (o: SendSubject): string => `email:${o.connectionId}/outbound/${o.id}`;

// What the owner reads an approval by: who proposes what, from where, to whom -- never the mail's subject or text (the
// approval card reads those from the mail itself).
function summaryOf(employeeName: string, o: SendSubject): string {
  const whom = [...o.to, ...o.cc];
  const named = `${whom.slice(0, 3).join(", ")}${whom.length > 3 ? ` and ${whom.length - 3} more` : ""}`;
  const s = `${employeeName} proposes ${o.operation === "reply" ? "a reply" : "a mail"} from ${o.mailbox} to ${named}`;
  return s.length <= 300 ? s : `${s.slice(0, 299)}…`;
}

// The mail as Orbit Web writes it (MimeRefusal: it cannot be written).
const mimeFor = (from: string, o: { id: string; to: readonly string[]; cc: readonly string[]; subject: string; internetMessageId: string; inReplyTo: string | null; references: readonly string[] }, text: string, date: Date): string =>
  mimeOf({ from, to: o.to, cc: o.cc, subject: o.subject, text, messageId: o.internetMessageId, inReplyTo: o.inReplyTo, references: o.references, date, outboundId: o.id });

// The grant a call names, by its connection's id or its address -- among those the employee may use now.
function grantNamed(readable: readonly ReadableGrant[], mailbox: string): ReadableGrant {
  if (readable.length === 0) refuse("You were not let use any of the account's mailboxes: a person lets you on your Access page (Office → your page → Access).");
  const byAddress = readable.filter((x) => x.mailbox.toLowerCase() === mailbox.toLowerCase());
  return readable.find((x) => x.connectionId === mailbox) ?? (byAddress.length === 1 ? byAddress[0] : undefined) ?? refuse("You may not use that mailbox: email_mailboxes names those you may.");
}

// Whether the grant lets this mail go from its mailbox: a reply, or a new mail -- by a sign-in that may send.
function sendableFrom(g: ReadableGrant, operation: EmailOutboundOperation): void {
  if (operation === "reply" ? !g.reply : !g.send) refuse(`You were not let ${operation === "reply" ? "reply" : "send new mail"} from ${g.mailbox}: a person lets you on your Access page (Office → your page → Access).`);
  if (!g.canSend) refuse(`${g.mailbox}'s sign-in does not let Orbit Web send from it: a person of the account signs in to it again, allowing sending (Settings → Connectors).`);
}

// What the account's policy made of a mail: let go, asked of the owner, or refused.
interface LetGo {
  state: "ready" | "awaiting_approval" | "refused";
  reason: string | null;
  approvalId: string | null;
  decisionId: string;
}

// How a hand-over the provider did not take ends.
type Settlement = { state: "unknown" | "failed"; reason: string } | { state: "ready"; reason: string; deferMs: number };

const UNKNOWN = "Its provider may have taken it to send, and whether it did is not known: Orbit Web never hands it over again by itself -- a person says whether it was sent (the mailbox's sent mail shows it).";

// A hand-over nobody settled -- its try outran its deadline, or Orbit Web stopped -- found by the next try.
const RECLAIMED = "Orbit Web handed it to its provider and stopped before it heard the answer (its try ran out of time, or Orbit Web stopped): it may have been sent. Orbit Web never hands it over again by itself -- a person says whether it was sent (the mailbox's sent mail shows it).";

// The mail no longer stood when its mailbox's turn came, just before its provider was asked: nothing was handed over.
class StoodDown extends Error {
  constructor(readonly why: string) {
    super(why);
  }
}

// A provider's answer that says the mail was NOT sent, by what it says.
const NOT_TAKEN: Record<EmailProviderProblem, (e: EmailProviderError, attempts: number) => Settlement> = {
  auth: (e) => ({ state: "failed", reason: `Not sent: its mailbox's sign-in no longer works (${e.message}). A person of the account signs in to it again, and the employee proposes it again.` }),
  registration: (e) => ({ state: "ready", reason: `Not sent yet: Orbit Web's registration with its provider does not work now (${e.message}); it is handed over again later.`, deferMs: REGISTRATION_WAIT_MS }),
  refused: (e) => ({ state: "failed", reason: `Not sent: its provider refused it (${e.message}).` }),
  throttled: (e, n) => ({ state: "ready", reason: "Not sent yet: its provider asked Orbit Web to wait; it is handed over again then.", deferMs: waitOf(e.retryAfterMs ?? backoffMs(n)) }),
  unavailable: (e, n) => ({ state: "ready", reason: `Not sent yet: its provider could not be reached, or failed before taking it (${e.message}); it is handed over again later.`, deferMs: backoffMs(n) }),
  // Before the mail was handed over (its sign-in's renewal went unanswered, say): it was not sent.
  unknown: (e, n) => ({ state: "ready", reason: `Not sent yet: ${e.message}; it is handed over again later.`, deferMs: backoffMs(n) }),
};

// How a hand-over that failed ends: `pending` -- the mail was handed to the provider, and no answer said it was not
// sent -- is never handed over again.
export function settlementOf(err: unknown, pending: boolean, attempts: number): Settlement {
  if (pending) return { state: "unknown", reason: UNKNOWN };
  if (!(err instanceof EmailProviderError)) return { state: "ready", reason: "Not sent yet: Orbit Web could not hand it over; it is handed over again later.", deferMs: backoffMs(attempts) };
  return NOT_TAKEN[err.problem](err, attempts);
}

// What an approval that ended without being spent does to the mail that waited on it.
const APPROVAL_ENDS = new Map<string, OutboundChange>([
  ["rejected", { state: "rejected", reason: "The account's owner did not approve it." }],
  ["expired", { state: "expired", reason: "Nobody approved it in time." }],
  ["failed", { state: "refused", reason: "It was approved, but could not be let go as it stood then." }],
]);

type HandedOver = { o: OutboundRecord; mime: string };
type Answered = { sent: MailSent } | { err: unknown; pending: boolean };

@Injectable()
export class OutboundService implements OnModuleInit, Executor {
  private readonly logger = new Logger("EmailOutbound");

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(OutboundRepository) private readonly outbound: OutboundRepository,
    @Inject(ReadableMailboxes) private readonly grants: ReadableMailboxes,
    @Inject(PolicyService) private readonly policy: PolicyService,
    @Inject(ApprovalService) private readonly approvals: ApprovalService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(EventDispatcher) private readonly dispatcher: EventDispatcher,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(MailboxReader) private readonly reader: MailboxReader,
    @Inject(RunBindingStore) private readonly bindings: RunBindingStore,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(EmailBroker) private readonly broker: EmailBroker,
  ) {}

  onModuleInit(): void {
    this.jobs.register({ kind: SEND_JOB, deadlineMs: DEADLINE_MS, handle: (job) => this.sendJob(job) });
    this.approvals.registerExecutor(ACTION, this);
    // A mail waiting for an approval that was rejected, expired, or whose letting go failed: it ends so.
    this.dispatcher.register({
      id: "email.outbound",
      types: ["ApprovalSettled"],
      handle: async (e) => {
        if (e.payload.action !== ACTION) return;
        await this.approvalEnded(e.accountId, String(e.payload.approvalId), String(e.payload.state));
      },
    });
  }

  // ---- proposing -----------------------------------------------------------------------------------------------------

  // A reply to a mail of a folder the employee may read (read as email_read reads it): drafted, or proposed.
  async reply(p: Proposer, args: Record<string, unknown>, text: string, replyAll: boolean, draft: boolean): Promise<ToolAnswer> {
    const problem = textProblem(text);
    if (problem !== null) refuse(`Orbit Web does not write that reply: ${problem}.`);
    // Refused before the mail it answers is read, when the employee may not reply from that mailbox at all.
    if (typeof args.mailbox === "string") sendableFrom(grantNamed(await this.grants.readable(p.orbitId, p.employeeId), args.mailbox), "reply");
    const { g, message, headers } = await this.broker.original({ ctx: p.ctx, orbitId: p.orbitId, employeeId: p.employeeId, args, uses: p.uses });
    sendableFrom(g, "reply");
    const parent = [message.internetMessageId, headers["message-id"] ?? null].find(isOutboundMessageId) ?? refuse("That message names no Message-ID a reply could answer, so Orbit Web does not write a reply to it.");
    const parties = { from: message.from?.address ?? null, replyTo: message.replyTo.map((a) => a.address), to: message.to.map((a) => a.address), cc: message.cc.map((a) => a.address) };
    const r = replyRecipients(parties, g.mailbox, replyAll, g.recipients);
    if (typeof r === "string") refuse(`Orbit Web does not write that reply: ${r}.`);
    const threadId = message.threadId !== null && message.threadId.length >= 1 && message.threadId.length <= 512 ? message.threadId : null;
    const references = referencesOf({ messageId: parent, inReplyTo: headers["in-reply-to"], references: headers.references });
    return this.keep(p, g, { operation: "reply", to: r.to, cc: r.cc, subject: replySubjectOf(message.subject), text, originalMessageId: message.id, inReplyTo: parent, references, threadId }, draft, r.left);
  }

  // A new mail from a mailbox the employee may send from.
  async send(p: Proposer, a: SendAsk): Promise<ToolAnswer> {
    const g = grantNamed(await this.grants.readable(p.orbitId, p.employeeId), a.mailbox);
    sendableFrom(g, "send");
    const problem = subjectProblem(a.subject) ?? textProblem(a.text);
    if (problem !== null) refuse(`Orbit Web does not write that mail: ${problem}.`);
    const r = sendRecipients(a.to, a.cc, g.recipients);
    if (typeof r === "string") refuse(`Orbit Web does not write that mail: ${r}.`);
    return this.keep(p, g, { operation: "send", to: r.to, cc: r.cc, subject: a.subject, text: a.text, originalMessageId: null, inReplyTo: null, references: [], threadId: null }, false, []);
  }

  // A draft the employee made, proposed now: its own, still a draft, and its grant still letting it go as it stands.
  async proposeDraft(p: Proposer, draftId: string): Promise<ToolAnswer> {
    if (!isWorkforceId(draftId)) refuse("draft must be the id email_draft_reply named.");
    const kept = await this.db.tx(async () => {
      // The account's chain first, as every writer of a mail holds it before the mail's row.
      await this.audit.holdChain(p.orbitId);
      const o = await this.outbound.get(p.orbitId, draftId, true);
      if (o === null || o.employeeId !== p.employeeId) return refuse("You have no such draft: email_draft_reply names the drafts it makes.");
      if (o.state !== "draft") return refuse(`That draft was already proposed, or it ended: it is ${o.state} now.`);
      if (o.body === null || Date.parse(o.createdAt) + EMAIL_LIMITS.outboundTextDays * DAY_MS <= Date.now()) return refuse(`That draft is older than a draft waits (${EMAIL_LIMITS.outboundTextDays} days): draft the reply again.`);
      const g = (await this.grants.readable(p.orbitId, p.employeeId)).find((x) => x.connectionId === o.connectionId) ?? refuse(`You may no longer use ${o.mailbox}: email_mailboxes names those you may.`);
      sendableFrom(g, o.operation);
      const off = notAllowed(g.recipients, o.to, o.cc);
      if (off.length > 0) refuse(`${off.join(", ")} ${off.length === 1 ? "is" : "are"} no longer on your allow-list for ${o.mailbox}: draft the reply again.`);
      const at = new Date().toISOString();
      const lg = await this.letGo(p.ctx, p.binding, o, o.employeeName, null);
      const change: OutboundChange = { ...lg, grantId: g.id, runId: p.binding.runId, assignmentId: p.binding.assignmentId ?? null, missionId: p.binding.missionId ?? null, causalDepth: await this.depthOf(p.orbitId, p.binding.missionId ?? null) };
      if (!(await this.outbound.write(p.orbitId, o, change, at))) return refuse("That draft changed meanwhile: propose it again.");
      if (lg.state === "ready") await this.jobs.enqueue(p.orbitId, SEND_JOB, `${o.id}:v${o.version + 1}`, { outboundId: o.id });
      await this.outbox.touched(p.orbitId, ["email"]);
      return { ...o, ...change };
    });
    return answerOf(kept, kept.mailbox, []);
  }

  // Writes the mail (refused when it cannot be), keeps it, and -- unless it is a draft -- has the account's policy
  // decide it, as the employee: one transaction.
  private async keep(p: Proposer, g: ReadableGrant, m: Proposed, draft: boolean, left: readonly string[]): Promise<ToolAnswer> {
    const id = randomUUID();
    const internetMessageId = outboundMessageId(id, g.mailbox) ?? refuse(`${g.mailbox} is not an address Orbit Web writes a mail from.`);
    try {
      mimeFor(g.mailbox, { ...m, id, internetMessageId }, m.text, new Date());
    } catch (err) {
      if (err instanceof MimeRefusal) refuse(`Orbit Web does not write that mail: ${err.message}.`);
      throw err;
    }
    const at = new Date().toISOString();
    const kept = await this.db.tx(async () => {
      const row: NewOutbound = {
        id,
        connectionId: g.connectionId,
        employeeId: p.employeeId,
        grantId: g.id,
        runId: p.binding.runId,
        assignmentId: p.binding.assignmentId ?? null,
        missionId: p.binding.missionId ?? null,
        ...m,
        body: m.text,
        contentDigest: sha256(contentOf(m)),
        internetMessageId,
        causalDepth: await this.depthOf(p.orbitId, p.binding.missionId ?? null),
        state: "draft",
        reason: null,
        approvalId: null,
        decisionId: null,
      };
      const settled: NewOutbound = draft ? row : { ...row, ...(await this.letGo(p.ctx, p.binding, { ...row, mailbox: g.mailbox }, await this.nameOf(p.orbitId, p.employeeId), null)) };
      await this.outbound.insert(p.orbitId, settled, at);
      if (settled.state === "ready") await this.jobs.enqueue(p.orbitId, SEND_JOB, `${id}:v1`, { outboundId: id });
      await this.outbox.touched(p.orbitId, ["email"]);
      return settled;
    });
    return answerOf(kept, g.mailbox, left);
  }

  // The account's policy on letting a mail go, decided as the employee that proposed it (recorded): let go, asked of the
  // owner -- unless an approval of it was already spent (`approved`) -- or refused.
  private async letGo(ctx: GovernanceContext, binding: RunBinding, o: SendSubject, employeeName: string, approved: string | null): Promise<LetGo> {
    const params = sendParams(o);
    const d = await this.policy.decide(ctx, { action: ACTION, resource: resourceOf(o), environment: ENVIRONMENT, scope: "ACCOUNT_EMPLOYEE", params, grant: "held" });
    if (d.verdict === "deny") return { state: "refused", reason: `The account's policy in effect does not let it be sent (${d.reasonCodes.join(", ") || "deny"}; decision ${d.decisionId}).`, approvalId: approved, decisionId: d.decisionId };
    if (d.verdict === "allow" || approved !== null) return { state: "ready", reason: null, approvalId: approved, decisionId: d.decisionId };
    const fingerprint = d.fingerprint ?? fingerprintOf(ACTION, ENVIRONMENT, params, sha256);
    const approval = await this.approvals.request(ctx, { action: ACTION, environment: ENVIRONMENT, fingerprint, params, summary: summaryOf(employeeName, o), decisionId: d.decisionId, workspaceId: null, agentId: binding.agentId, runId: binding.runId, change: null });
    return { state: "awaiting_approval", reason: null, approvalId: approval.id, decisionId: d.decisionId };
  }

  // ---- the owner's approval (the executor of email.send) -------------------------------------------------------------

  // The mail as it stands now, as its approval binds it: its text read again, its digest made again.
  async fingerprintNow(approval: ApprovalRecord): Promise<string> {
    const o = await this.outbound.byApproval(approval.accountId, approval.id);
    if (o === null) throw new Error("no mail waits on this approval");
    if (o.state !== "awaiting_approval" || o.body === null) throw new Error(`the mail it was asked for is no longer waiting for it (it is ${o.state})`);
    return fingerprintOf(ACTION, ENVIRONMENT, sendParams({ ...o, contentDigest: sha256(contentOf({ to: o.to, cc: o.cc, subject: o.subject, text: o.body })) }), sha256);
  }

  // Whether the approved mail may still go, as it stands now: still waiting for it, the employee's grant still letting
  // it go -- reply or send, a sign-in that may send, every recipient on the allow-list -- and the account's policy, asked
  // again AS the employee that proposed it, not denying it. Null: it may.
  async revalidate(approval: ApprovalRecord): Promise<string | null> {
    const orbitId = approval.accountId;
    await this.audit.holdChain(orbitId);
    const o = await this.outbound.byApproval(orbitId, approval.id, true);
    if (o === null || o.state !== "awaiting_approval") return "the mail it was asked for is no longer waiting for it";
    const why = await this.standing(orbitId, o);
    if (why !== null) return why;
    const binding = await this.proposerBinding(orbitId, o);
    if (typeof binding === "string") return binding;
    const requester: Principal = { kind: "agent", binding };
    const d = await this.policy.decide(contextOf(requester), { action: ACTION, resource: resourceOf(o), environment: ENVIRONMENT, scope: "ACCOUNT_EMPLOYEE", params: sendParams(o), grant: "held" }, requester);
    return d.verdict === "deny" ? `the account's policy in effect does not let it be sent now (decision ${d.decisionId})` : null;
  }

  // In the transaction that spends the approval: the mail is let go, and its hand-over is a job.
  async commitInConsume(approval: ApprovalRecord): Promise<ExecutionResult> {
    const orbitId = approval.accountId;
    await this.audit.holdChain(orbitId);
    const o = await this.outbound.byApproval(orbitId, approval.id, true);
    if (o === null || o.state !== "awaiting_approval") return { ok: false, outcome: "the mail it was asked for is no longer waiting for it" };
    if (!(await this.outbound.write(orbitId, o, { state: "ready", reason: null }, new Date().toISOString()))) return { ok: false, outcome: "the mail changed meanwhile" };
    await this.jobs.enqueue(orbitId, SEND_JOB, `${o.id}:v${o.version + 1}`, { outboundId: o.id });
    await this.outbox.touched(orbitId, ["email"]);
    return { ok: true, outcome: "let go: Orbit Web hands it to its mailbox's provider next (which says only that it took it)" };
  }

  private async approvalEnded(orbitId: string, approvalId: string, state: string): Promise<void> {
    const end = APPROVAL_ENDS.get(state);
    if (end === undefined) return;
    const o = await this.outbound.byApproval(orbitId, approvalId, true);
    if (o === null || o.state !== "awaiting_approval") return;
    await this.outbound.write(orbitId, o, end, new Date().toISOString());
    await this.outbox.touched(orbitId, ["email"]);
  }

  // ---- the hand-over (a job) -----------------------------------------------------------------------------------------

  private async sendJob(job: JobRecord): Promise<JobOutcome> {
    const orbitId = job.accountId;
    const id = job.payload.outboundId;
    if (!isWorkforceId(id)) return undefined;
    const handed = await this.db.tx(() => this.handOver(orbitId, id));
    if (handed === null) return undefined;
    const answered = await this.handedTo(orbitId, handed);
    return this.db.tx(() => this.settle(orbitId, handed.o, answered));
  }

  // The mail, still let go, checked again -- the grant, the allow-list, the sign-in, the account's policy as its
  // employee -- and written `sending` before its provider is asked. Null: nothing is handed over.
  private async handOver(orbitId: string, id: string): Promise<HandedOver | null> {
    await this.audit.holdChain(orbitId);
    const o = await this.outbound.get(orbitId, id, true);
    if (o === null) return null;
    const at = new Date().toISOString();
    // A hand-over nobody settled (its try outran its deadline, or its worker stopped): it may have been sent, and a person
    // says whether it was -- its own state, so that what nobody settled is never read as what a provider left unknown.
    if (o.state === "sending") return this.ended(orbitId, o, { state: "needs_reconciliation", sendingSince: null, reason: RECLAIMED }, at);
    if (o.state !== "ready") return null;
    if (o.body === null) return this.ended(orbitId, o, { state: "failed", reason: "Not sent: its text is no longer kept." }, at);
    if (o.attempts >= MAX_HANDOVERS) return this.ended(orbitId, o, { state: "failed", reason: `Not sent: its provider did not take it in ${MAX_HANDOVERS} hand-overs.` }, at);
    const why = await this.standing(orbitId, o);
    if (why !== null) return this.ended(orbitId, o, { state: "refused", reason: `Not sent: ${why}.` }, at);
    const binding = await this.proposerBinding(orbitId, o);
    if (typeof binding === "string") return this.ended(orbitId, o, { state: "refused", reason: `Not sent: ${binding}.` }, at);
    const lg = await this.letGo(contextOf({ kind: "agent", binding }), binding, o, o.employeeName, o.approvalId);
    if (lg.state === "refused") return this.ended(orbitId, o, { state: "refused", reason: lg.reason, decisionId: lg.decisionId }, at);
    if (lg.state === "awaiting_approval") {
      await this.outbound.write(orbitId, o, { state: "awaiting_approval", approvalId: lg.approvalId, decisionId: lg.decisionId, reason: "The account's policy now asks its owner to approve it before it is sent." }, at);
      await this.outbox.touched(orbitId, ["email"]);
      return null;
    }
    let mime: string;
    try {
      mime = mimeFor(o.mailbox, o, o.body, new Date(at));
    } catch (err) {
      if (!(err instanceof MimeRefusal)) throw err;
      return this.ended(orbitId, o, { state: "failed", reason: `Not sent: ${err.message}.` }, at);
    }
    if (!(await this.outbound.write(orbitId, o, { state: "sending", attempts: o.attempts + 1, sendingSince: at, reason: null }, at))) return null;
    await this.outbox.touched(orbitId, ["email"]);
    return { o: { ...o, state: "sending", attempts: o.attempts + 1, sendingSince: at, version: o.version + 1 }, mime };
  }

  // The hand-over itself, outside any transaction: through the mailbox's one way in (its sign-in, its turns). A mail
  // waits for its mailbox's turn (the provider's own limit, shared by every reader of the mailbox), and its grant may be
  // taken back while it waits: so it is checked again once its turn has come, just before its provider is asked, and the
  // adapter asks within that turn. `pending` from the moment the mail is handed over until a provider's answer says it
  // was not sent.
  private async handedTo(orbitId: string, h: HandedOver): Promise<Answered> {
    const handing = { pending: false };
    try {
      const sent = await this.reader.read(orbitId, h.o.connectionId, (provider, call) =>
        call.turn(async () => {
          const why = await this.standing(orbitId, h.o);
          if (why !== null) throw new StoodDown(why);
          handing.pending = true;
          try {
            return await provider.send({ ...call, turn: (request) => request() }, { mime: h.mime, threadId: h.o.threadId });
          } catch (err) {
            if (err instanceof EmailProviderError && err.problem !== "unknown") handing.pending = false;
            throw err;
          }
        }),
      );
      return { sent };
    } catch (err) {
      return { err, pending: handing.pending };
    }
  }

  // What the provider answered, settled -- only while the mail is still as this try left it (`sending`, this try's
  // hand-over): one settled meanwhile (this try outran its deadline, and the next found it unsettled) stays as it is.
  private async settle(orbitId: string, handed: OutboundRecord, a: Answered): Promise<JobOutcome> {
    await this.audit.holdChain(orbitId);
    const o = await this.outbound.get(orbitId, handed.id, true);
    if (o === null || o.state !== "sending" || o.attempts !== handed.attempts) return undefined;
    const at = new Date().toISOString();
    if ("sent" in a) {
      // The provider's thread it went into, kept (a new mail Gmail took starts one, and a reply to it is in it).
      await this.ended(orbitId, o, { state: "accepted_by_provider", sendingSince: null, acceptedAt: at, providerMessageId: a.sent.messageId, threadId: o.threadId ?? a.sent.threadId, reason: null }, at);
      // The Message-ID it went out with, when its provider gave it another (what a reply to it names).
      const named = a.sent.internetMessageId;
      if (isOutboundMessageId(named) && named !== o.internetMessageId) await this.outbound.renamed(orbitId, o.id, named);
      return undefined;
    }
    if (a.err instanceof StoodDown) {
      await this.ended(orbitId, o, { state: "refused", sendingSince: null, reason: `Not sent: ${a.err.why}.` }, at);
      return undefined;
    }
    const s = settlementOf(a.err, a.pending, o.attempts);
    if (s.state !== "ready") {
      await this.ended(orbitId, o, { state: s.state, sendingSince: null, reason: s.reason }, at);
      return undefined;
    }
    // Not taken: one that no longer stands (its mailbox disconnected or its sign-in lost meanwhile, its grant taken back)
    // ends now, not at a next hand-over.
    const why = await this.standing(orbitId, o);
    if (why !== null) {
      await this.ended(orbitId, o, { state: "refused", sendingSince: null, reason: `Not sent: ${why}.` }, at);
      return undefined;
    }
    if (!(a.err instanceof EmailProviderError)) this.logger.warn(`a mail of account ${orbitId} could not be handed over (${o.id}): ${brief(a.err)}`);
    await this.outbound.write(orbitId, o, { state: "ready", sendingSince: null, reason: s.reason }, at);
    await this.outbox.touched(orbitId, ["email"]);
    return { deferUntil: new Date(Date.now() + s.deferMs).toISOString() };
  }

  // A mail settled -- sent, not sent, refused, or left for a person to settle -- and recorded so.
  private async ended(orbitId: string, o: OutboundRecord, change: OutboundChange & { state: EmailOutboundState }, at: string): Promise<null> {
    if (!(await this.outbound.write(orbitId, o, change, at))) return null;
    await this.audit.record(systemContext("orbit-web", orbitId), {
      type: "email.outbound.settled",
      outcome: change.state,
      data: { outboundId: o.id, connectionId: o.connectionId, employeeId: o.employeeId, state: change.state, attempts: change.attempts ?? o.attempts, cause: (change.reason ?? change.state).slice(0, 300) },
    });
    await this.outbox.touched(orbitId, ["email"]);
    return null;
  }

  // ---- what a mail stands on ------------------------------------------------------------------------------------------

  // Why the mail may no longer go from its mailbox, as the employee's grant stands now (null: it may).
  private async standing(orbitId: string, o: OutboundRecord): Promise<string | null> {
    const g = (await this.grants.readable(orbitId, o.employeeId)).find((x) => x.connectionId === o.connectionId);
    if (g === undefined) return `${o.employeeName} may no longer use ${o.mailbox} (its grant was taken back or ran out, the mailbox's sign-in stopped working, or ${o.employeeName} no longer works here)`;
    if (!g.canSend) return `${o.mailbox}'s sign-in no longer lets Orbit Web send from it`;
    if (o.operation === "reply" ? !g.reply : !g.send) return `${o.employeeName} is no longer let ${o.operation === "reply" ? "reply" : "send new mail"} from ${o.mailbox}`;
    const off = notAllowed(g.recipients, o.to, o.cc);
    if (off.length > 0) return `${off.join(", ")} ${off.length === 1 ? "is" : "are"} no longer on ${o.employeeName}'s allow-list for ${o.mailbox}`;
    return null;
  }

  // The attempt that proposed the mail, as its run's binding names it (it may have ended): what the account's policy
  // decides the mail as.
  private async proposerBinding(orbitId: string, o: OutboundRecord): Promise<RunBinding | string> {
    const b = o.runId === null ? null : await this.bindings.get(orbitId, o.runId);
    return b !== null && proposedBy(b, orbitId, o.employeeId) ? b : "the attempt that proposed it is not known any more";
  }

  private async depthOf(orbitId: string, missionId: string | null): Promise<number> {
    if (missionId === null) return 0;
    const r = await this.db.one("SELECT causal_depth FROM workforce.missions WHERE account_id = $1 AND id = $2", [orbitId, missionId]);
    return r === null ? 0 : Number(r.causal_depth);
  }

  private async nameOf(orbitId: string, employeeId: string): Promise<string> {
    const r = await this.db.one("SELECT name FROM workforce.employees WHERE account_id = $1 AND id = $2", [orbitId, employeeId]);
    return r === null ? "An employee" : String(r.name);
  }

  // ---- the owner's -----------------------------------------------------------------------------------------------------

  async page(orbitId: string, q: { state?: unknown; connectionId?: unknown; cursor?: unknown; limit?: unknown }): Promise<EmailOutboundPage> {
    const state = stateFilter(q.state, EMAIL_OUTBOUND_STATES);
    const connectionId = idFilter(q.connectionId);
    const { limit, cursor } = pageOf(q);
    if (connectionId === false) return { items: [], nextCursor: null };
    const rows = await this.outbound.page(orbitId, { state, connectionId, cursor, limit });
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    return { items: items.map(outboundViewOf), nextCursor: nextCursorOf(rows.length > limit, last === undefined ? undefined : { at: last.createdAt, id: last.id }) };
  }

  async get(orbitId: string, id: string): Promise<EmailOutboundView> {
    const o = isWorkforceId(id) ? await this.outbound.get(orbitId, id) : null;
    if (o === null) throw missing("Mail");
    return outboundViewOf(o);
  }

  // A person cancels a mail not yet handed to its provider (an approval it waits for is then of no use: one spent later
  // finds nothing waiting).
  async cancel(actor: Actor, id: string, expectedVersion: number): Promise<EmailOutboundView> {
    assertPerson(actor, "cancels a mail an employee proposed");
    const orbitId = actor.command.orbitId;
    await this.governance.command(actor, "email.outbound.cancel", id, async () => {
      // The account's audit chain first, then the office's version: every transaction takes them in that order.
      await this.governance.holdChain(actor);
      const o = await this.owned(actor, id, expectedVersion);
      if (!EMAIL_OUTBOUND_CANCELLABLE.includes(o.state)) throw conflictWith("outbound_not_cancellable", `This mail is ${o.state}: only one not yet handed to its provider is cancelled.`);
      await this.outbound.write(orbitId, o, { state: "cancelled", reason: "A person of the account cancelled it." }, new Date().toISOString());
      await this.outbox.touched(orbitId, ["email"]);
      await this.governance.recorded(actor, "email.outbound.cancel", "email_outbound", id, o.version + 1, o.state);
    });
    return this.get(orbitId, id);
  }

  // A person's word on a mail whose sending is not known: it was sent, it was not, or it was not and Orbit Web sends it
  // again -- checked again first, as any hand-over is.
  async reconcile(actor: Actor, id: string, expectedVersion: number, body: unknown): Promise<EmailOutboundView> {
    assertPerson(actor, "says whether a mail was sent");
    const req = accepted(checkReconcileEmailOutbound(body));
    const orbitId = actor.command.orbitId;
    await this.governance.command(actor, "email.outbound.reconcile", id, async () => {
      // The account's audit chain first, then the office's version: every transaction takes them in that order.
      await this.governance.holdChain(actor);
      const o = await this.owned(actor, id, expectedVersion);
      if (!EMAIL_OUTBOUND_RECONCILABLE.includes(o.state)) throw conflictWith("outbound_not_reconcilable", `This mail is ${o.state}: a person says whether a mail was sent only while that is not known.`);
      const at = new Date().toISOString();
      const change: OutboundChange =
        req.outcome === "sent"
          ? { state: "accepted_by_provider", acceptedAt: at, reason: "A person of the account said it was sent." }
          : req.outcome === "not_sent"
            ? { state: "failed", reason: "A person of the account said it was not sent." }
            : { state: "ready", reason: "A person of the account said it was not sent, and to send it again." };
      await this.outbound.write(orbitId, o, change, at);
      if (change.state === "ready") await this.jobs.enqueue(orbitId, SEND_JOB, `${o.id}:v${o.version + 1}`, { outboundId: o.id });
      await this.outbox.touched(orbitId, ["email"]);
      await this.governance.recorded(actor, "email.outbound.reconcile", "email_outbound", id, o.version + 1, req.outcome);
    });
    return this.get(orbitId, id);
  }

  // The mail a person's command is about, decided (recorded) and locked, as they read it.
  private async owned(actor: Actor, id: string, expectedVersion: number): Promise<OutboundRecord> {
    await this.governance.authorize(actor, "connection.manage", `email:outbound/${id}`, { connection: "email" });
    const o = isWorkforceId(id) ? await this.outbound.get(actor.command.orbitId, id, true) : null;
    if (o === null) throw missing("Mail");
    if (o.version !== expectedVersion) throw stale("This mail changed since you read it: load the latest.", { version: o.version });
    return o;
  }
}

// What the employee is told of a mail it proposed or drafted: whom it goes to and what became of it -- never its subject
// or text, and never that it was delivered.
function answerOf(o: { id: string; operation: EmailOutboundOperation; to: readonly string[]; cc: readonly string[]; state: EmailOutboundState; reason: string | null; approvalId: string | null }, mailbox: string, left: readonly string[]): ToolAnswer {
  const what = `${o.operation === "reply" ? "a reply" : "a mail"} from ${mailbox} to ${o.to.join(", ")}${o.cc.length > 0 ? `, Cc ${o.cc.join(", ")}` : ""}`;
  const out = left.length > 0 ? ` Left out, as they are not on your allow-list for this mailbox: ${left.join(", ")}.` : "";
  if (o.state === "draft") return answer(`Drafted ${what} (draft ${o.id}): it is not sent, and nothing sends it by itself. To have it sent, call email_propose_reply with draft "${o.id}" within ${EMAIL_LIMITS.outboundTextDays} days.${out}`);
  if (o.state === "awaiting_approval") return answer(`Asked the account's owner to approve ${what} (approval ${o.approvalId ?? ""}, mail ${o.id}). Nothing is sent until it is approved; then Orbit Web hands it to the mailbox's provider, which says only that it took it -- never that anyone received it. Say so in your hand-in.${out}`);
  if (o.state === "ready") return answer(`Let go: Orbit Web hands ${what} to the mailbox's provider next (mail ${o.id}). Its provider says only that it took it -- never that anyone received it. Say so in your hand-in.${out}`);
  return answer(`${o.reason ?? "The account's policy does not let it be sent."} Nothing was sent.`, true);
}
