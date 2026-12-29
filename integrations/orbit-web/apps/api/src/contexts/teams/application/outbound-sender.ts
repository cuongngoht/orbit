// SENDING A MESSAGE THAT MAY GO, and finding out what became of it. A job sends it, never the attempt that proposed it.
//
// Just before, everything it stands on is asked again: the employee's grant and the account, the policy as that employee, and
// who is in the chat now. Somebody who came since a person approved it would read what nobody agreed they should: it is put
// before a person again. Then it is written down as being sent, in a transaction of its own, and Microsoft is asked ONCE.
//
// One that waits for its next try is held to all of that whenever any of it changes, too (`lookAgain`). What was taken back
// while it waited ends it there and then: given again before that try, it would otherwise go as if nothing had been.
//
// WHAT MICROSOFT SAYS decides what it is: it is there; or it was certainly not taken, and is tried again later or given up;
// or -- the answer was lost, could not be read, or this server stopped -- nobody knows. Microsoft has no word by which the
// same message is known when it is sent twice, so one nobody knows of is never sent again by itself. The chat is read a
// minute later, and once more after that. When the message is there, that settles it; when it is not, a person says.
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { isWorkforceId, type TeamsOutboundState } from "@orbit-web/contracts";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Db } from "../../../infra/db/db.js";
import { TeamsApi, type TeamsMessage } from "../../../infra/microsoft/teams.api.js";
import { ProviderError, type ProviderProblem } from "../../../infra/providers/transport.js";
import { systemContext } from "../../../modules/auth/principal.js";
import { AccessHooks } from "../../../modules/governance/access-hooks.js";
import { AuditService } from "../../../modules/governance/audit.service.js";
import { DomainError } from "../../shared/domain.js";
import { EventDispatcher } from "../../shared/infrastructure/consumers.js";
import { backoffMs, JobQueue, type JobContext, type JobOutcome, type JobRecord } from "../../shared/infrastructure/jobs.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { troubleOf } from "../../today/application/provider-refusals.js";
import { microsoftUserOf } from "../../today/domain/scopes.js";
import type { TodayConnection } from "../../today/infrastructure/connections.repository.js";
import { placeOf } from "../domain/conversations.js";
import { FIRST_LOOK_MS, foundAmong, lookLater, newcomers, nextLook, othersIn, seenSince, seenUntil, type ChatPerson } from "../domain/outbound.js";
import { TeamsOutboundRepository, type OutboundChange, type OutboundRecord } from "../infrastructure/outbound.repository.js";
import { OutboundRights, proposedOf, type LetGo } from "./outbound-rights.js";
import { TeamsAccounts, type TeamsUse } from "./teams-accounts.js";

export const SEND_JOB = "teams.send";
export const LOOK_JOB = "teams.look";
// One job for each time a message is let go.
export const sendKey = (id: string, version: number): string => `${id}:v${version}`;

const MINUTE = 60_000;
const TICK_MS = MINUTE;
const DEADLINE_MS = 3 * MINUTE;
// So many tries to send one, at most: in each before the last, Microsoft certainly did not take it.
const TRIES = 10;
const A_ROUND = 200;
// The pages of a chat one look goes back through: 50 messages each.
const PAGES = 6;

const iso = (at: number): string => new Date(at).toISOString();
const brief = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 300);
const chatOf = (o: OutboundRecord): string => {
  const place = placeOf(o.conversation.key);
  if (place.kind !== "chat") throw new Error("a message is sent to a chat");
  return place.chatId;
};

const NOT_AGAIN = "Orbit Web does not send it again by itself.";
const NO_ANSWER = `Microsoft Teams did not say whether it took it, so it may be in the chat. Orbit Web looks there in a minute. ${NOT_AGAIN}`;
const STOPPED = `Orbit Web stopped while it was being sent, so it may be in the chat. Orbit Web looks there in a minute. ${NOT_AGAIN}`;
const NOT_THERE_YET = `It was not in the chat when Orbit Web looked. Orbit Web looks once more in a few minutes. ${NOT_AGAIN}`;
const NOT_THERE = `Orbit Web looked in the chat twice, and it was not there. Say whether it went. ${NOT_AGAIN}`;
const NOT_AMONG = `So much was written in the chat that Orbit Web did not look through all of it, and it was not among what it saw. Say whether it went. ${NOT_AGAIN}`;

// A message Microsoft certainly did not take: given up, or tried again after so long.
type NotSent = { state: "failed" | "refused"; reason: string } | { state: "ready"; reason: string; waitMs: number };
const again = (why: string, waitMs: number): NotSent => ({ state: "ready", reason: `Not sent yet: ${why}. Orbit Web tries again.`, waitMs: Math.min(60 * MINUTE, Math.max(1000, waitMs)) });

const REFUSED: Record<ProviderProblem, (e: ProviderError, account: string, tries: number) => NotSent> = {
  unauthorized: (_e, account) => ({ state: "refused", reason: `Not sent: ${account} is not signed in to Microsoft Teams any more. Its person signs in again, and the employee proposes it again.` }),
  forbidden: (_e, account) => ({ state: "failed", reason: `Not sent: Microsoft Teams does not let ${account} write in that chat. It may have left it, or its person may no longer let Orbit Web send.` }),
  not_found: (_e, account) => ({ state: "failed", reason: `Not sent: ${account} does not have that chat any more.` }),
  refused: (e) => ({ state: "failed", reason: `Not sent: Microsoft Teams refused it (${e.message}).` }),
  rate_limited: (e, _a, tries) => again("Microsoft asks Orbit Web to wait", e.retryAfterMs ?? backoffMs(tries)),
  unavailable: (_e, _a, tries) => again("Microsoft Teams could not be reached", backoffMs(tries)),
  invalid_answer: (_e, _a, tries) => again("Microsoft Teams' answer could not be read", backoffMs(tries)),
  stopped: (_e, _a, tries) => again("the account's sign-in changed while it was being sent", backoffMs(tries)),
};

// What `err` says of a message that was certainly not taken.
function notSent(err: unknown, account: string, tries: number): NotSent {
  if (err instanceof ProviderError) return REFUSED[err.problem](err, account, tries);
  if (!(err instanceof DomainError)) return again("Orbit Web could not send it", backoffMs(tries));
  const wait = (err.details as { retryAfterSeconds?: unknown } | undefined)?.retryAfterSeconds;
  return err.kind === "limited" ? again("Microsoft asks Orbit Web to wait", typeof wait === "number" ? wait * 1000 : backoffMs(tries)) : { state: "refused", reason: `Not sent: ${err.message}` };
}

// A refusal Microsoft is sure of. A lost answer is none, nor is one nobody can read: the message may be there all the same.
const certainlyNot = (err: unknown): boolean => err instanceof ProviderError && !err.mayHaveHappened && err.problem !== "invalid_answer";

type Answered = { sent: TeamsMessage } | { err: unknown; unknown: boolean };

@Injectable()
export class OutboundSender implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger("TeamsMessages");
  private timer: NodeJS.Timeout | null = null;
  private ticking: Promise<void> | null = null;

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(TeamsOutboundRepository) private readonly outbound: TeamsOutboundRepository,
    @Inject(OutboundRights) private readonly rights: OutboundRights,
    @Inject(TeamsAccounts) private readonly accounts: TeamsAccounts,
    @Inject(TeamsApi) private readonly api: TeamsApi,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(AccessHooks) private readonly hooks: AccessHooks,
    @Inject(EventDispatcher) private readonly dispatcher: EventDispatcher,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // (A change of what somebody may read or propose looks again inside its own transaction: conversation-grants.service.ts.
  // Employment, a move to another department and the policies are told of here.)
  onModuleInit(): void {
    this.jobs.register({ kind: SEND_JOB, deadlineMs: DEADLINE_MS, handle: (job, ctx) => this.send(job, ctx) });
    this.jobs.register({ kind: LOOK_JOB, deadlineMs: DEADLINE_MS, maxAttempts: 3, handle: (job, ctx) => this.look(job, ctx) });
    this.dispatcher.register({ id: "teams.let-go", types: ["EmployeeEmploymentChanged", "EmployeeDepartmentChanged"], handle: (e) => this.lookAgain(e.accountId, e.aggregateId) });
    this.hooks.on((orbitId, change) => this.lookAgain(orbitId, change.employeeId ?? null));
  }

  onApplicationBootstrap(): void {
    if (process.env.ORBIT_WEB_DISABLE_TIMERS === "1") return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
    void this.tick();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer !== null) clearInterval(this.timer);
    await this.ticking;
  }

  private now(): number {
    return this.clock.now().getTime();
  }

  // Asks for a look at each message that is to be looked for now. One round at a time; asked for during one, it is that one's
  // answer.
  tick(): Promise<void> {
    this.ticking ??= this.round()
      .catch((err: unknown) => this.logger.error(`the messages nobody knows the fate of could not be looked for: ${brief(err)}`))
      .finally(() => {
        this.ticking = null;
      });
    return this.ticking;
  }

  private async round(): Promise<void> {
    const now = iso(this.now());
    for (const { orbitId, id } of await this.outbound.toLook(now, A_ROUND)) await this.jobs.enqueue(orbitId, LOOK_JOB, `${id}:${now.slice(0, 16)}`, { outboundId: id });
  }

  // ---- sending ------------------------------------------------------------------------------------------------------------------

  private async send({ accountId, payload }: JobRecord, { signal }: JobContext): Promise<JobOutcome> {
    const o = isWorkforceId(payload.outboundId) ? await this.outbound.get(accountId, payload.outboundId) : null;
    // Written down as being sent, and found so by another try: whoever wrote it did not live to say what came of it.
    if (o?.state === "sending") return this.db.tx(() => this.unsettled(o, STOPPED));
    if (o === null || o.state !== "ready") return undefined;
    // One that may not go any more is not even asked about.
    const why = await this.rights.standing(accountId, proposedOf(o));
    if (why !== null) return this.db.tx(() => this.goesNoMore(o, why));
    let people: ChatPerson[];
    try {
      people = await this.others(o, signal);
    } catch (err) {
      return this.db.tx(() => this.notTaken(o, "ready", err));
    }
    const handed = await this.db.tx(() => this.handOver(o, people));
    if (handed === null) return undefined;
    const answered = await this.said(handed, signal);
    return this.db.tx(() => this.settle(handed, answered));
  }

  // Who else is in the chat now.
  private async others(o: OutboundRecord, signal: AbortSignal): Promise<ChatPerson[]> {
    const c = await this.accounts.working(o.orbitId, o.connectionId);
    return othersIn(await this.accounts.use(c, ({ handle, ask }) => this.api.chatMembers(handle, chatOf(o), ask), { signal }), microsoftUserOf(c.identityKey).objectId);
  }

  // The message as it is kept, held until the transaction ends, while it is still what a try of this read of it (null: it is
  // not). Whoever changes one holds the account's audit chain first.
  private async held(o: OutboundRecord, state: TeamsOutboundState): Promise<OutboundRecord | null> {
    await this.audit.holdChain(o.orbitId);
    const now = await this.outbound.get(o.orbitId, o.id, true);
    return now !== null && now.state === state && now.version === o.version ? now : null;
  }

  private async goesNoMore(read: OutboundRecord, why: string): Promise<undefined> {
    const o = await this.held(read, "ready");
    return o === null ? undefined : this.ended(o, { state: "refused", reason: `Not sent: ${why}.` });
  }

  // What lets a message go changed, for one employee or for anybody: each that was let go and waits for its next try is held
  // to it now. One that may not go any more ends here, and does not come back when it may again.
  async lookAgain(orbitId: string, employeeId: string | null): Promise<void> {
    for (const read of await this.outbound.waiting(orbitId, employeeId)) {
      await this.db.tx(async () => {
        const o = await this.held(read, "ready");
        if (o !== null) await this.stillGoes(o, o.people);
      });
    }
  }

  // Everything it stands on asked again. Null: it does not go as things stand, and what becomes of it is written.
  private async stillGoes(o: OutboundRecord, people: ChatPerson[]): Promise<LetGo | null> {
    const refused = async (reason: string | null, more: OutboundChange = {}): Promise<null> => {
      await this.ended(o, { ...more, state: "refused", reason });
      return null;
    };
    const why = await this.rights.standing(o.orbitId, proposedOf(o));
    if (why !== null) return refused(`Not sent: ${why}.`);
    const binding = await this.rights.proposerOf(o.orbitId, o);
    if (binding === null) return refused("Not sent: the attempt that proposed it is not known any more.");
    const came = newcomers(o.people, people).length;
    const go = await this.rights.letGo(binding, proposedOf({ ...o, people }), { approved: came === 0 ? o.approvalId : null });
    if (go.state === "refused") return refused(go.reason, { decisionId: go.decisionId });
    if (go.state === "ready") return go;
    const reason = came === 0 ? "The account's policy now asks a person to approve it before it is sent." : `${came} more ${came === 1 ? "person" : "people"} came into the chat since it was agreed to: it is put before you again.`;
    await this.outbound.write(o, { ...go, people, reason }, iso(this.now()));
    await this.outbox.touched(o.orbitId, ["teams"]);
    return null;
  }

  // Held to everything it stands on, and then written down as being sent. Null: it is not sent now.
  private async handOver(read: OutboundRecord, people: ChatPerson[]): Promise<OutboundRecord | null> {
    const o = await this.held(read, "ready");
    const go = o === null ? null : await this.stillGoes(o, people);
    if (o === null || go === null) return null;
    const change = { state: "sending", reason: null, people, decisionId: go.decisionId, attempts: o.attempts + 1, handedAt: iso(this.now()) } as const;
    if (o.text === null || !(await this.outbound.write(o, change, change.handedAt))) return null;
    await this.outbox.touched(o.orbitId, ["teams"]);
    return { ...o, ...change, version: o.version + 1 };
  }

  // Microsoft is asked, once.
  private async said(o: OutboundRecord, signal: AbortSignal): Promise<Answered> {
    let asked = false;
    try {
      const c = await this.accounts.working(o.orbitId, o.connectionId);
      const sent = await this.accounts.use(
        c,
        ({ handle, ask }) => {
          asked = true;
          return this.api.say(handle, chatOf(o), o.text as string, ask);
        },
        { signal },
      );
      return { sent };
    } catch (err) {
      return { err, unknown: asked && !certainlyNot(err) };
    }
  }

  private async settle(handed: OutboundRecord, a: Answered): Promise<JobOutcome> {
    if ("err" in a) {
      if (!a.unknown) return this.notTaken(handed, "sending", a.err);
      if (!(a.err instanceof ProviderError)) this.logger.warn(`whether message ${handed.id} of account ${handed.orbitId} was sent is not known: ${brief(a.err)}`);
      return this.unsettled(handed, NO_ANSWER);
    }
    const o = await this.held(handed, "sending");
    return o === null ? undefined : this.ended(o, { state: "sent", reason: null, remoteId: a.sent.id, sentAt: a.sent.at });
  }

  // Certainly not in the chat: tried again later, or given up. What lets it go no longer is known now, not at the next try.
  private async notTaken(read: OutboundRecord, state: "ready" | "sending", err: unknown): Promise<JobOutcome> {
    const o = await this.held(read, state);
    if (o === null) return undefined;
    // Not handed over at all: that was a try too.
    const attempts = state === "ready" ? o.attempts + 1 : o.attempts;
    const s = await this.next(o, err, attempts);
    if (s.state !== "ready") return this.ended(o, { ...s, attempts });
    if (!(err instanceof ProviderError || err instanceof DomainError)) this.logger.warn(`message ${o.id} of account ${o.orbitId} could not be sent: ${brief(err)}`);
    await this.outbound.write(o, { state: "ready", reason: s.reason, attempts }, iso(this.now()));
    await this.outbox.touched(o.orbitId, ["teams"]);
    return { deferUntil: iso(Date.now() + s.waitMs) };
  }

  private async next(o: OutboundRecord, err: unknown, tries: number): Promise<NotSent> {
    const s = notSent(err, o.account, tries);
    if (s.state !== "ready") return s;
    const why = await this.rights.standing(o.orbitId, proposedOf(o));
    if (why !== null) return { state: "refused", reason: `Not sent: ${why}.` };
    return tries >= TRIES ? { state: "failed", reason: `Not sent: Microsoft Teams did not take it in ${TRIES} tries.` } : s;
  }

  // Nobody knows: it is looked for, a minute after it was handed over.
  private async unsettled(read: OutboundRecord, reason: string): Promise<undefined> {
    const o = await this.held(read, "sending");
    return o === null ? undefined : this.ended(o, { state: "unknown", reason, lookedAt: null, lookAt: iso(Date.parse(o.handedAt as string) + FIRST_LOOK_MS) });
  }

  // What became of it, written and recorded.
  private async ended(o: OutboundRecord, change: OutboundChange & { state: TeamsOutboundState }): Promise<undefined> {
    if (!(await this.outbound.write(o, change, iso(this.now())))) return undefined;
    await this.audit.record(systemContext("orbit-web", o.orbitId), {
      type: "teams.outbound.settled",
      outcome: change.state,
      data: { outboundId: o.id, connectionId: o.connectionId, conversation: o.conversation.key, employeeId: o.employeeId, state: change.state, attempts: change.attempts ?? o.attempts, cause: (change.reason ?? change.state).slice(0, 300) },
    });
    await this.outbox.touched(o.orbitId, ["teams"]);
    return undefined;
  }

  // ---- looking for it -----------------------------------------------------------------------------------------------------------

  private async look({ accountId, payload }: JobRecord, { signal }: JobContext): Promise<void> {
    const o = isWorkforceId(payload.outboundId) ? await this.outbound.get(accountId, payload.outboundId) : null;
    if (o === null || o.state !== "unknown" || o.lookAt === null || Date.parse(o.lookAt) > this.now()) return;
    let c: TodayConnection;
    let there: { seen: TeamsMessage[]; whole: boolean };
    try {
      c = await this.accounts.account(accountId, o.connectionId);
      there = await this.accounts.use(c, (use) => this.around(o, use), { signal });
    } catch (err) {
      if (!(err instanceof ProviderError || err instanceof DomainError)) throw err;
      return this.db.tx(() => this.notLooked(o, err));
    }
    return this.db.tx(() => this.looked(o, there, microsoftUserOf(c.identityKey).objectId));
  }

  // What was written there around when it was handed over, the last first. `whole`: all of it was read.
  private async around(o: OutboundRecord, { handle, ask }: TeamsUse): Promise<{ seen: TeamsMessage[]; whole: boolean }> {
    const [from, until] = [Date.parse(seenSince(o.handedAt as string)), seenUntil(o.handedAt as string)];
    const seen: TeamsMessage[] = [];
    // (A look that is made much later leaves out what was written after that.)
    let before = Date.parse(until) < this.now() ? until : null;
    for (let page = 1; page <= PAGES; page += 1) {
      const read = await this.api.chatMessages(handle, chatOf(o), ask, before);
      seen.push(...read.values);
      const oldest = read.values.at(-1);
      if (read.next === null || oldest === undefined || Date.parse(oldest.at) < from) return { seen, whole: true };
      before = oldest.at;
    }
    return { seen, whole: false };
  }

  private async looked(read: OutboundRecord, { seen, whole }: { seen: readonly TeamsMessage[]; whole: boolean }, own: string): Promise<void> {
    const o = await this.held(read, "unknown");
    if (o === null || o.text === null) return;
    const handedAt = o.handedAt as string;
    const found = foundAmong(seen, { own, handedAt, text: o.text, taken: await this.outbound.remoteIds(o.orbitId, o.conversation.key, seenSince(handedAt)) });
    if (found !== null) {
      await this.ended(o, { state: "sent", reason: "Microsoft Teams did not say so, and Orbit Web found it in the chat.", remoteId: found.id, sentAt: found.at, lookAt: null });
      return;
    }
    const now = this.now();
    const next = nextLook(now, o.lookedAt !== null);
    const last = whole ? NOT_THERE : NOT_AMONG;
    await this.wait(o, { lookedAt: iso(now), lookAt: next === null ? null : iso(next), reason: next === null ? last : NOT_THERE_YET });
  }

  private async notLooked(read: OutboundRecord, err: ProviderError | DomainError): Promise<void> {
    const o = await this.held(read, "unknown");
    if (o === null) return;
    // The account is not one of theirs any more: nobody can look again.
    const gone = err instanceof DomainError && err.kind === "not_found";
    const next = gone ? null : lookLater(this.now(), o.handedAt as string, err instanceof ProviderError ? err.retryAfterMs : null);
    const why = gone ? "Its Teams account was removed." : err instanceof ProviderError ? troubleOf(err).message : err.message;
    const reason = next === null ? `It may be in the chat, and Orbit Web cannot look. ${why} Say whether it went. ${NOT_AGAIN}` : `It may be in the chat, and Orbit Web could not look yet. ${why} Orbit Web looks again later. ${NOT_AGAIN}`;
    await this.wait(o, { lookAt: next === null ? null : iso(next), reason });
  }

  private async wait(o: OutboundRecord, change: OutboundChange): Promise<void> {
    await this.outbound.write(o, change, iso(this.now()));
    await this.outbox.touched(o.orbitId, ["teams"]);
  }
}
