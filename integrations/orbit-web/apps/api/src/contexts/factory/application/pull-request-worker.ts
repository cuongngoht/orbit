// THE ONE WRITER OF THE FACTORY'S PULL REQUESTS (Factory context, application; ADR 0067 F8): takes up what was let go, one
// step at a time, and finds out what became of each.
//
//   a step    everything it stands on is asked again: whoever has the say (pull-request-rights.ts), then the repository
//             itself. What takes long is made ready. Then the lease is won and the try written down, in one transaction; ONE
//             write goes out; and what came of it is written in another, by whoever still has the lease.
//   a look    one nobody answered is read back, never sent again by itself. While it may still be under way out there,
//             "nothing is there" proves nothing. After that: its pull request is there, and is taken for it; or its branch
//             is, and the pull request alone is still to be opened; or neither, and a person says.
//   between   whoever changes what one stands on has it asked about at once, without anybody out there being asked: what may
//             not go any more ends there and then. It does not wait for its next try, and go on after all because by then it
//             may again.
//
// A server that stops in the middle leaves its lease behind. When that ran out, whoever comes next knows only that the write
// may have been made, and reads.
import { Inject, Injectable, Logger, Optional, type OnApplicationBootstrap, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { isWorkforceId } from "@orbit-web/contracts";
import type { AppConfig } from "../../../config/config.js";
import { APP_CONFIG } from "../../../core/tokens.js";
import { Db } from "../../../infra/db/db.js";
import { ProviderError } from "../../../infra/providers/transport.js";
import { redactSecrets } from "../../../infra/security/redact.js";
import { AccessHooks } from "../../../modules/governance/access-hooks.js";
import { conflictWith, DomainError, missing } from "../../shared/domain.js";
import { EventDispatcher } from "../../shared/infrastructure/consumers.js";
import { JobQueue, type JobRecord } from "../../shared/infrastructure/jobs.js";
import type { DispatchIntentRecord, ExternalAttemptRecord, ExternalProposalRecord } from "../domain/external-effects.js";
import { pinsOf, sentence, SETTLED_MS, STEP_TRIES, WAITS, waitAfter } from "../domain/pull-request.js";
import { CandidateGit } from "../infrastructure/candidate-git.js";
import { EffectsRepository } from "../infrastructure/effects.repository.js";
import {
  EXTERNAL_EFFECT_DRIVER,
  EXTERNAL_EFFECT_FAULT,
  type DriverExecuteOutcome,
  type DriverReadbackOutcome,
  type ExternalCrashPoint,
  type ExternalEffectDriver,
  type ExternalEffectFaultHook,
  type Preconditions,
  type Prepared,
} from "./effect-driver.port.js";
import { PULL_REQUEST_JOB, PullRequestRecord, type Ended, type HeldIntent, type SeenBranch } from "./pull-request-record.js";
import { PullRequestRights, type Standing } from "./pull-request-rights.js";

const MINUTE = 60_000;
const TICK_MS = MINUTE;
const A_ROUND = 200;
// So many moves of one are made in a row by one job, at the very most: a branch, its pull request, and a look at each.
const MOVES = 8;

const iso = (at: number): string => new Date(at).toISOString();
const brief = (err: unknown): string => redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 400);
// How long whoever could not be asked wants to be left alone (0: that was not said).
const asksToWait = (err: unknown): number => (err instanceof ProviderError ? (err.retryAfterMs ?? 0) : 0);

const STOPPED = "Orbit Web stopped while it was being sent, so it may have been made.";

// What becomes of one that may not be written now: whoever has the say said so, or it is a person's to say.
interface Refused {
  readonly then: Extract<Standing, { ok: false }>["then"] | "a_person";
  readonly why: string;
}

type LetGo = Pick<DispatchIntentRecord, "suspendedCount" | "bindingRevision">;

// Why one that went without a person's approval needs one after all (null: it does not): as whoever has the say stands now, or
// as its project had it for a while since it was let go.
function asksAfterAll(i: LetGo, s: Extract<Standing, { ok: true }>): string | null {
  if (s.asks !== null) return `${s.asks} now`;
  return s.lastAsked !== null && s.lastAsked.revision >= i.bindingRevision ? `the project ${s.lastAsked.project} let none go without one for a while since` : null;
}

// Whether one that was let go may still be written, as whoever has the say stands now. One let go without a person needs that
// to stand as well, from then on without a break: an approval nobody gave is not made up for it. And what was let go before
// the Factory was suspended does not go on by itself once the Factory does.
export function refusalOf({ proposal: p, intent: i }: { proposal: Pick<ExternalProposalRecord, "automatic">; intent: LetGo }, s: Standing): Refused | null {
  if (!s.ok) return s;
  const asks = p.automatic ? asksAfterAll(i, s) : null;
  if (asks !== null) return { then: "failed", why: `it was let go without a person's approval, and ${asks}` };
  return s.suspendedCount === i.suspendedCount ? null : { then: "a_person", why: "the Software Factory was suspended after this was let go, so Orbit Web does not go on with it by itself: say whether it is still to be opened" };
}

const branchOf = (o: { remoteRef: string; remoteSha?: string | null; remoteTree?: string | null; baseCommit?: string | null }): SeenBranch => ({ remoteRef: o.remoteRef, remoteSha: o.remoteSha ?? null, remoteTree: o.remoteTree ?? null, baseCommit: o.baseCommit ?? null });

@Injectable()
export class PullRequestWorker implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger("FactoryPullRequests");
  private timer: NodeJS.Timeout | null = null;
  private ticking: Promise<void> | null = null;
  private hasAsked = false;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(Db) private readonly db: Db,
    @Inject(EffectsRepository) private readonly effects: EffectsRepository,
    @Inject(PullRequestRecord) private readonly record: PullRequestRecord,
    @Inject(PullRequestRights) private readonly rights: PullRequestRights,
    @Inject(CandidateGit) private readonly git: CandidateGit,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(EventDispatcher) private readonly dispatcher: EventDispatcher,
    @Inject(AccessHooks) private readonly hooks: AccessHooks,
    @Inject(EXTERNAL_EFFECT_DRIVER) private readonly driver: ExternalEffectDriver,
    @Optional() @Inject(EXTERNAL_EFFECT_FAULT) private readonly fault: ExternalEffectFaultHook | null = null,
  ) {}

  // (The Factory's suspension and the rules of a project look again inside their own transactions. What else one stands on is
  // told of here: whether the engineer is at work, whether its work goes on, their access and the policies.)
  onModuleInit(): void {
    const handle = ({ accountId, payload }: JobRecord): Promise<undefined> => (payload.asked === true ? this.askedAbout(accountId, payload.intentId) : this.carriedOn(accountId, payload.intentId));
    this.jobs.register({ kind: PULL_REQUEST_JOB, deadlineMs: this.config.limits.cloneTimeoutMs + 5 * MINUTE, handle });
    this.dispatcher.register({ id: "factory.pull-requests.let-go", types: ["EmployeeEmploymentChanged", "AssignmentCancelled", "AssignmentFailed"], handle: (e) => this.record.lookAgain(e.accountId) });
    this.hooks.on((orbitId) => this.record.lookAgain(orbitId));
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

  // Whether pull requests are carried out here at all.
  get serves(): boolean {
    return this.driver.serves?.("pull_request") === true;
  }

  // ---- the keeper --------------------------------------------------------------------------------------------------------------

  // Has each that is due taken up, and ends those nobody can let go any more. One round at a time; asked for during one, it is
  // that one's answer.
  tick(): Promise<void> {
    this.ticking ??= this.round()
      .catch((err: unknown) => this.logger.error(`the pull requests that are due could not be looked for: ${brief(err)}`))
      .finally(() => {
        this.ticking = null;
      });
    return this.ticking;
  }

  // (What the installation itself lets go is told a server when it starts: its first round asks about everything.)
  private async round(): Promise<void> {
    if (!this.hasAsked) for (const orbitId of await this.effects.accountsUnderWay()) await this.record.lookAgain(orbitId);
    this.hasAsked = true;
    const now = iso(this.record.now());
    for (const { orbitId, id } of await this.effects.due(now, A_ROUND)) await this.jobs.enqueue(orbitId, PULL_REQUEST_JOB, `${id}:${now.slice(0, 16)}`, { intentId: id });
    for (const p of await this.effects.adrift(now, A_ROUND)) {
      await this.db.tx(() => this.letAdrift(p)).catch((err: unknown) => this.logger.warn(`proposal ${p.id} of account ${p.orbitId} could not be ended: ${brief(err)}`));
    }
    await this.git.sweep();
  }

  // Nobody can let it go any more: its time is over, its work was called off, or the work has another candidate since.
  private async letAdrift(read: ExternalProposalRecord): Promise<void> {
    const h = await this.record.hold(read.orbitId, read.id);
    if (h === null || h.proposal.state !== "approval_requested") return;
    if (Date.parse(h.proposal.expiresAt) <= this.record.now()) return void (await this.record.ended(h, { state: "cancelled", why: "Nobody approved it in time." }));
    const s = await this.rights.standing(read.orbitId, h.proposal);
    if (!s.ok && (s.then === "cancelled" || s.then === "superseded")) await this.record.ended(h, { state: s.then, why: sentence(s.why) });
  }

  // ---- one intent --------------------------------------------------------------------------------------------------------------

  private async readOf(orbitId: string, intentId: unknown): Promise<HeldIntent | null> {
    const intent = isWorkforceId(intentId) ? await this.effects.intent(orbitId, intentId) : null;
    const proposal = intent === null ? null : await this.effects.proposal(orbitId, intent.proposalId);
    return intent === null || proposal === null || proposal.operationKind !== "pull_request" ? null : { proposal, intent };
  }

  private async carriedOn(orbitId: string, intentId: unknown): Promise<undefined> {
    if (!this.serves) return undefined;
    for (let moves = 0; moves < MOVES; moves += 1) {
      const read = await this.readOf(orbitId, intentId);
      if (read === null || read.intent.dueAt === null || Date.parse(read.intent.dueAt) > this.record.now()) return undefined;
      const { state } = read.intent;
      const goesOn = state === "in_flight" ? await this.leftBehind(read.intent) : state === "unknown" ? await this.look(read) : await this.step(read);
      if (!goesOn) return undefined;
    }
    return undefined;
  }

  // What it stands on was changed. One that waits for its next step and may not go any more ends here. Of one somebody out
  // there may have, nothing more is written, and what came of it is still read.
  private async askedAbout(orbitId: string, intentId: unknown): Promise<undefined> {
    for (let moves = 0; moves < MOVES; moves += 1) {
      const read = await this.readOf(orbitId, intentId);
      if (read === null || !["pending", "in_flight", "unknown"].includes(read.intent.state) || read.proposal.cancelledAt !== null) return undefined;
      const refused = refusalOf(read, await this.rights.standing(orbitId, read.proposal));
      if (refused === null || (await this.db.tx(() => this.goesNoFurther(read, refused)))) return undefined;
    }
    throw new Error("it kept moving while it was asked about");
  }

  // False: it moved since it was read, and is asked about again.
  private async goesNoFurther(read: HeldIntent, refused: Refused): Promise<boolean> {
    const h = await this.record.holdAsRead(read.intent);
    if (h === null) return false;
    if (h.intent.state === "pending") await this.mayNot(h, refused);
    else if (refused.then === "failed") await this.record.calledOff(h, sentence(refused.why));
    return true;
  }

  // Whoever had it did not live to say what came of it.
  private leftBehind(read: DispatchIntentRecord): Promise<boolean> {
    return this.db.tx(async () => {
      const h = await this.record.holdAsRead(read);
      if (h === null || h.intent.state !== "in_flight") return false;
      const a = await this.effects.latestAttempt(read.orbitId, read.id);
      return (await this.record.unknown(h, a?.state === "in_flight" ? a : null, STOPPED)) !== null;
    });
  }

  // ---- a step ------------------------------------------------------------------------------------------------------------------

  // The answers say whether there is more to do for it now.
  private async step(read: HeldIntent): Promise<boolean> {
    const { proposal: p, intent: i } = read;
    const refused = refusalOf(read, await this.rights.standing(p.orbitId, p));
    if (refused !== null) return this.settled(read, (h) => this.mayNot(h, refused));
    // (Asked after that: while the Factory is suspended nobody can begin it, and then it is a person's to say.)
    if (Date.parse(i.validUntil) <= this.record.now()) return this.settled(read, (h) => this.givenUp(h, "It was not begun in time.", null));
    let found: Preconditions;
    let prepared: Prepared | { refused: string; moved?: boolean } | null;
    try {
      found = await this.driver.checkPreconditions(p, i.step);
      if (!found.ok) return await this.fitsNoMore(read, found);
      const done = found.done;
      if (done !== undefined) return await this.settled(read, (h) => this.there(h, null, done));
      prepared = (await this.driver.prepare?.(p, i.step)) ?? null;
    } catch (err) {
      return this.settled(read, (h) => this.notNow(h, null, `${p.providerTarget} could not be asked: ${brief(err)}`, asksToWait(err)));
    }
    if (prepared !== null && "refused" in prepared) return this.fitsNoMore(read, { ok: false, reason: prepared.refused, ...(prepared.moved === true ? { moved: true } : {}) });
    try {
      return await this.sent(read, prepared);
    } finally {
      await prepared?.release();
    }
  }

  private async sent(read: HeldIntent, prepared: Prepared | null): Promise<boolean> {
    const ids = { intentId: read.intent.id, proposalId: read.proposal.id, step: read.intent.step };
    await this.crash("after_consume_before_dispatch", ids);
    const begun = await this.db.tx(() => this.begin(read));
    if (begun === null) return false;
    await this.crash("after_attempt_before_send", ids);
    const outcome = await this.write(begun.held, begun.attempt, prepared);
    await this.crash("after_provider_before_persist", { ...ids, outcome });
    const goesOn = await this.db.tx(async () => {
      const h = await this.record.holdAsRead(begun.held.intent);
      if (h !== null) return this.settle(h, begun.attempt, outcome);
      // Somebody else has it since: what this one saw is found again by reading.
      this.logger.warn(`the answer to a try of ${read.intent.id} came after its lease ran out (${outcome.status}): it is left alone`);
      return false;
    });
    await this.crash("after_result_before_wake", ids);
    return goesOn;
  }

  // Everything it stands on asked again, and then the lease won and the try written down. Null: it is not begun now.
  private async begin(read: HeldIntent): Promise<{ held: HeldIntent; attempt: ExternalAttemptRecord } | null> {
    const h = await this.record.holdAsRead(read.intent);
    if (h === null || h.intent.state !== "pending" || h.proposal.cancelledAt !== null) return null;
    const refused = refusalOf(h, await this.rights.standing(h.proposal.orbitId, h.proposal, true));
    if (refused === null) return this.record.begun(h);
    await this.mayNot(h, refused);
    return null;
  }

  // The one write.
  private async write(h: HeldIntent, a: ExternalAttemptRecord, prepared: Prepared | null): Promise<DriverExecuteOutcome> {
    try {
      return await this.driver.executeEffect({ proposal: h.proposal, intent: h.intent, attemptNo: a.attemptNo, idempotencyToken: a.idempotencyToken, prepared });
    } catch (err) {
      return { status: "unknown", reason: brief(err) };
    }
  }

  private async settle(h: HeldIntent, a: ExternalAttemptRecord, o: DriverExecuteOutcome): Promise<boolean> {
    if (o.status === "confirmed" || o.status === "branch_pushed") return this.there(h, a, o);
    if (o.status === "unknown") return (await this.record.unknown(h, a, sentence(o.reason))) !== null;
    if (o.status === "mixed") return (await this.record.needsAPerson(h, a, sentence(o.reason))) === null;
    if (o.retryAfterMs !== undefined) return this.notNow(h, a, o.reason, o.retryAfterMs);
    return this.givenUp(h, sentence(o.reason), a);
  }

  // ---- what a step came to -----------------------------------------------------------------------------------------------------

  // It stands out there: its branch, or itself.
  private async there(h: HeldIntent, a: ExternalAttemptRecord | null, seen: DriverExecuteOutcome | DriverReadbackOutcome, by: string | null = null): Promise<boolean> {
    if ("pull" in seen && seen.pull !== undefined) {
      await this.record.opened(h, a, seen.pull, by);
      return false;
    }
    if (!("remoteRef" in seen)) return false;
    const next = await this.record.branched(h, a, branchOf(seen), by);
    if (next === null || next.proposal.cancelledAt === null) return next !== null;
    await this.record.ended(next, { state: "cancelled", why: next.proposal.endedReason ?? "It was called off." });
    return false;
  }

  // What is out there does not fit it any more.
  private fitsNoMore(read: HeldIntent, found: Extract<Preconditions, { ok: false }>): Promise<boolean> {
    const why = sentence(found.reason ?? "what is out there does not fit it any more");
    if (found.mixed === true) return this.settled(read, async (h) => (await this.record.needsAPerson(h, null, why)) === null);
    return this.settled(read, (h) => (found.moved === true ? this.over(h, { state: "superseded", why }) : this.givenUp(h, why, null)));
  }

  private async mayNot(h: HeldIntent, s: Refused): Promise<false> {
    if (s.then === "a_person") await this.record.needsAPerson(h, null, sentence(s.why));
    else if (s.then === "waits") await this.record.later(h, sentence(`${s.why}. Once it goes on, a person says whether this is still to be opened`), null);
    else await this.record.ended(h, { state: s.then, why: sentence(s.why) });
    return false;
  }

  // Not taken, or nobody there to ask: another time, and not for ever.
  private async notNow(h: HeldIntent, a: ExternalAttemptRecord | null, why: string, waitMs: number): Promise<boolean> {
    const tries = h.intent.tries + 1;
    if (h.proposal.cancelledAt !== null) return this.over(h, { state: "cancelled", why: h.proposal.endedReason ?? "It was called off.", attempt: a });
    if (tries >= WAITS) return this.givenUp(h, sentence(`Orbit Web tried ${tries} times: ${why}`), a);
    await this.record.later(h, sentence(why), this.record.now() + Math.max(waitMs, waitAfter(tries - 1)), { tries, attempt: a });
    return false;
  }

  // It is not made. While its branch is out there, that is a person's to know: half of it stands.
  private async givenUp(h: HeldIntent, why: string, a: ExternalAttemptRecord | null): Promise<boolean> {
    if (h.proposal.cancelledAt !== null) return this.over(h, { state: "cancelled", why: h.proposal.endedReason ?? "It was called off.", attempt: a });
    if (h.intent.branchAt === null) return this.over(h, { state: "failed", why, attempt: a });
    const { headBranch } = pinsOf(h.proposal.payload);
    await this.record.needsAPerson(h, a, `Its branch ${headBranch} is on ${h.proposal.providerTarget}, and no pull request of it was opened: ${why}`);
    return false;
  }

  private async over(h: HeldIntent, end: Ended): Promise<false> {
    await this.record.ended(h, end);
    return false;
  }

  // In a transaction of its own, of the intent as it was read (moved since: nothing is done).
  private settled(read: HeldIntent, how: (h: HeldIntent) => Promise<boolean>): Promise<boolean> {
    return this.db.tx(async () => {
      const h = await this.record.holdAsRead(read.intent);
      return h === null ? false : how(h);
    });
  }

  // ---- a look ------------------------------------------------------------------------------------------------------------------

  private async look(read: HeldIntent): Promise<boolean> {
    const { proposal, intent } = read;
    const a = await this.effects.latestAttempt(intent.orbitId, intent.id);
    let seen: DriverReadbackOutcome;
    try {
      seen = await this.driver.readback({ proposal, intent, latestAttempt: a });
    } catch (err) {
      return this.settled(read, (h) => this.notRead(h, brief(err), asksToWait(err)));
    }
    return this.settled(read, (h) => this.concluded(h, a, seen));
  }

  private async notRead(h: HeldIntent, why: string, waitMs: number): Promise<boolean> {
    const tries = h.intent.tries + 1;
    const said = `Whether it was made is not known, and ${h.proposal.providerTarget} could not be read: ${why}`;
    if (tries >= WAITS) await this.record.needsAPerson(h, null, sentence(said));
    else await this.record.later(h, sentence(said), this.record.now() + Math.max(waitMs, waitAfter(tries - 1)), { tries });
    return false;
  }

  private async concluded(h: HeldIntent, a: ExternalAttemptRecord | null, seen: DriverReadbackOutcome): Promise<boolean> {
    const { proposal: p, intent: i } = h;
    if (seen.outcome === "confirmed" || (seen.outcome === "branch_only" && i.step === "branch")) return this.there(h, a, seen);
    if (seen.outcome === "ambiguous") {
      await this.record.needsAPerson(h, a, sentence(seen.reason));
      return false;
    }
    const { headBranch } = pinsOf(p.payload);
    // It may still be under way out there: what is not there yet proves nothing.
    const until = Date.parse(a?.startedAt ?? i.updatedAt) + SETTLED_MS;
    if (this.record.now() < until) {
      await this.record.later(h, `${i.errorDetail ?? "Nobody answered."}`, until);
      return false;
    }
    if (p.cancelledAt !== null) return this.over(h, { state: "cancelled", why: p.endedReason ?? "It was called off.", attempt: a });
    if (seen.outcome === "branch_only" && (await this.lost(i)) < STEP_TRIES) return (await this.record.goesOn(h, a)) !== null;
    const why =
      seen.outcome === "branch_only"
        ? `The branch ${headBranch} is on ${p.providerTarget}, and no pull request of it, after ${STEP_TRIES} tries nobody answered.`
        : `Nothing of it is on ${p.providerTarget}: ${i.step === "branch" ? `no branch ${headBranch}` : `its branch ${headBranch} is gone`}. It was sent, and nobody said what came of it. Orbit Web does not send it again by itself.`;
    await this.record.needsAPerson(h, a, why);
    return false;
  }

  // How often this step was sent and nobody answered.
  private async lost(i: DispatchIntentRecord): Promise<number> {
    return (await this.effects.attempts(i.orbitId, i.id)).filter((x) => x.step === i.step && (x.state === "unknown" || x.state === "ambiguous" || (x.state === "failed" && x.reconciledAt !== null))).length;
  }

  // ---- a person's look -----------------------------------------------------------------------------------------------------------

  // Reads what is out there now, for whoever asked, and writes down what it saw. Nothing is ever begun by it: what is still to
  // be written goes on when Orbit Web takes it up by itself, or when a person says so.
  async lookNow(orbitId: string, intentId: string, by: string): Promise<{ said: string }> {
    let intent = await this.effects.intent(orbitId, intentId);
    if (intent === null) throw missing("The pull request");
    if (intent.state === "in_flight" && Date.parse(intent.leaseExpiresAt ?? "") <= this.record.now()) {
      await this.leftBehind(intent);
      intent = (await this.effects.intent(orbitId, intentId)) ?? intent;
    }
    if (intent.state !== "unknown" && intent.state !== "needs_human_reconciliation") throw conflictWith("nothing_to_look_for", intent.state === "in_flight" ? "Orbit Web is at it right now: look again in a minute." : "What became of it is known.", { state: intent.state });
    const proposal = await this.effects.proposal(orbitId, intent.proposalId);
    if (proposal === null || !this.serves) throw missing("The pull request");
    const latestAttempt = await this.effects.latestAttempt(orbitId, intent.id);
    let seen: DriverReadbackOutcome;
    try {
      seen = await this.driver.readback({ proposal, intent, latestAttempt });
    } catch (err) {
      throw new DomainError("unavailable", "not_read", sentence(`${proposal.providerTarget} could not be read now: ${brief(err)}`));
    }
    const read = { proposal, intent };
    const said = this.sawOf(read, seen);
    await this.settled(read, async (h) => {
      if (seen.outcome === "confirmed") return this.there(h, latestAttempt, seen, by);
      if (seen.outcome === "branch_only" && latestAttempt !== null && h.intent.step === "branch") await this.record.branchKnown(latestAttempt, branchOf(seen), by);
      return (await this.record.looked(h, said, seen.outcome === "branch_only")) === null;
    });
    return { said };
  }

  private sawOf({ proposal: p, intent: i }: HeldIntent, seen: DriverReadbackOutcome): string {
    const { headBranch } = pinsOf(p.payload);
    if (seen.outcome === "confirmed") return `The pull request is there: ${seen.remoteRef}`;
    if (seen.outcome === "ambiguous") return sentence(seen.reason);
    if (seen.outcome === "branch_only") return `The branch ${headBranch} is on ${p.providerTarget} at the commit that was decided on, and no pull request of it.`;
    return `Nothing of it is on ${p.providerTarget}: neither the branch ${headBranch} nor a pull request.${i.state === "unknown" ? " It may still be under way." : ""}`;
  }

  private async crash(point: ExternalCrashPoint, ctx: Record<string, unknown>): Promise<void> {
    if (this.fault !== null) await this.fault(point, ctx);
  }
}
