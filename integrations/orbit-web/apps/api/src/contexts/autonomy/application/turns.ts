// AN EMPLOYEE'S TURN (0.9.1, ADR 0069): of what is ready to begin, the one thing it begins now -- or why it begins nothing.
// Begun one at a time: whoever begins anything of an employee holds its profile, so what it may begin in an hour, in a day
// and at once is counted with nobody else counting, whichever server they are on.
//
//   1  in one transaction: whether it may begin anything, and of what is ready the first its responsibility may begin --
//      taken in hand, for a while (meanwhile it is nobody else's turn)
//   2  with none open: what the connectors say of the repositories it would bring, and of a check that failed why it did
//      (failures.ts)
//   3  in one transaction: everything asked again that could have changed since -- its employee, its responsibility, its
//      limits, whether what was found is still so and nobody is at it by now; then what its employee's AI says of it, where
//      that is asked (asking.ts: it waits until the AI has answered); and what the policy in effect says -- and then it
//      begins, or waits for its owner's approval, or the reason why not is written down. Its mission and the step that says so
//      are kept together or not at all. Everything an account's employees begin is begun one after the other, and so is what
//      its owner gives them (the account's audit chain is held): who is at what is asked with nobody else beginning anything.
//
// What only waits for its turn is not decided about: it stays ready, and says what it waits for.
//
// WHAT GOES FIRST (domain/precedence.ts). Where its employee is set to it, what it has in hand and can go on with goes before
// anything it found, by the steps of one order: nothing of its own begins, and its AI is asked about nothing, while a review,
// work that was sent back, a question or work somebody gave waits for it. What only waits for a person holds nothing back.
// Of what it found, the first in that order begins, and what it is written down with says why it was the first.
import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Db } from "../../../infra/db/db.js";
import { OfficeGovernance } from "../../shared/application/commands.js";
import { lineOf } from "../../shared/domain.js";
import { entered } from "../../shared/infrastructure/company-gate.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import type { ConnectorRefusals } from "../../work/application/mission-repositories.port.js";
import { ASKED_STILL, asksFirst, triedAgainAt } from "../domain/evaluation.js";
import type { Held } from "../domain/limits.js";
import type { Occurrence, OccurrenceFacts } from "../domain/occurrence.js";
import { cameFirst, goesBefore, inOrder, isOverdue, otherWorkFirst, placed, type Commitment, type Placed } from "../domain/precedence.js";
import { heeded, isAsked } from "../domain/reading.js";
import { reasonOf, REASONS, type Reason } from "../domain/reasons.js";
import { isStale } from "../domain/time-findings.js";
import { pressingOf } from "../domain/work.js";
import type { Naming } from "../infrastructure/existing-work.reader.js";
import { OccurrencesRepository, type StepNote } from "../infrastructure/occurrences.repository.js";
import { ResponsibilitiesRepository } from "../infrastructure/responsibilities.repository.js";
import { Asking } from "./asking.js";
import { ExistingWork } from "./existing-work.js";
import { Failures } from "./failures.js";
import { Judging, type Case } from "./judging.js";
import { ResponsibilityViews } from "./responsibility-views.js";
import { Room } from "./room.js";
import { Standings, type Stand } from "./standings.js";
import { WorkStarts, type Start } from "./work-starts.js";

const COMMAND = "responsibility.begin";
// How long it is in hand here: the connectors are asked meanwhile.
const IN_HAND_MS = 5 * 60_000;
// When it is asked again where nobody can say when there is room (something that moves wakes it sooner).
const LATER_MS = 15 * 60_000;
// How much of what is ready is looked through for the first: as many of those that weigh the most, and of those that waited
// the longest.
const A_LOOK = 100;

const iso = (ms: number): string => new Date(ms).toISOString();
const BY_ITSELF: StepNote = { by: { kind: "system", id: null } };

// The one that is next, in hand; and how many others there were: that came after it, and that were before it and could not
// begin themselves.
interface Next {
  p: Placed;
  after: number;
  passed: number;
}

// What was asked of others about it, with nothing held.
interface Asked {
  against: ConnectorRefusals;
  failed: OccurrenceFacts;
}

@Injectable()
export class Turns {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Standings) private readonly standings: Standings,
    @Inject(ResponsibilitiesRepository) private readonly responsibilities: ResponsibilitiesRepository,
    @Inject(OccurrencesRepository) private readonly occurrences: OccurrencesRepository,
    @Inject(Room) private readonly room: Room,
    @Inject(ResponsibilityViews) private readonly views: ResponsibilityViews,
    @Inject(Judging) private readonly judging: Judging,
    @Inject(Asking) private readonly asking: Asking,
    @Inject(ExistingWork) private readonly existing: ExistingWork,
    @Inject(Failures) private readonly failures: Failures,
    @Inject(WorkStarts) private readonly starts: WorkStarts,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async turn(orbitId: string, employeeId: string): Promise<void> {
    const now = this.clock.now().getTime();
    const next = await this.first(orbitId, employeeId, now);
    if (next === null) return;
    const { o } = next.p;
    try {
      const s = await this.starts.of(orbitId, o);
      if (s === null) return;
      // (What its owner said yes to is what was known of it then.)
      const [against, failed] = await Promise.all([this.starts.refusals(this.starts.scopeOf(s), s.repositories), this.starts.approved(s).then((yes) => (yes ? {} : this.failures.read(o)))]);
      await this.begin({ ...s, pressing: pressingOf(s.document, o, isOverdue(next.p.standsAs)) }, next, { against, failed }, now);
    } catch (err) {
      await this.judging.wentWrong(orbitId, o.id, o.takenBy, now);
      throw err;
    }
  }

  // ---- which one ------------------------------------------------------------------------------------------------------

  private first(orbitId: string, employeeId: string, now: number): Promise<Next | null> {
    return this.db.tx(async () => {
      const s = (await entered(this.db, orbitId)) ? await this.standings.of(orbitId, employeeId, now, true) : null;
      if (s === null) return null;
      const ready = await this.occurrences.foremost(orbitId, employeeId, ["READY"], iso(now), A_LOOK);
      // (What waits longer than a turn is looked at again when it may go on: it may not be so any more then.)
      if (s.state.state !== "on") return this.later(s, orbitId, ready, now);
      if (await this.occurrences.inTurn(orbitId, employeeId, iso(now))) return null;
      const held = await this.room.ofEmployee(orbitId, s, now);
      if (held !== null) return this.waits(orbitId, { employeeId }, held, now);
      return this.among(orbitId, s, ready, await this.room.inHand(orbitId, s), now);
    });
  }

  private async later(s: Stand, orbitId: string, ready: readonly Occurrence[], now: number): Promise<null> {
    const { until, words } = s.state;
    for (const o of ready) await this.occurrences.step(orbitId, o, "DEFERRED", "sweep", { decision: "DEFER", reason: reasonOf("not_now", words), dueAt: until ?? iso(now) }, iso(now), BY_ITSELF);
    if (ready.length > 0) await this.outbox.touched(orbitId, ["autonomy"]);
    return null;
  }

  private async waits(orbitId: string, of: { employeeId: string; responsibilityId?: string; unread?: boolean }, held: Held, now: number): Promise<null> {
    if ((await this.occurrences.wait(orbitId, of, iso(now), iso(held.until ?? now + LATER_MS), held.reason)) > 0) await this.outbox.touched(orbitId, ["autonomy"]);
    return null;
  }

  // The first of these that nothing in hand goes before, and whose responsibility may begin one, in hand from now on. (What
  // goes before one goes before everything after it. What its employee's AI has not read yet waits while that is asked about
  // something else; what it has, and what nobody asks it about, does not.)
  private async among(orbitId: string, s: Stand, ready: readonly Occurrence[], hand: readonly Commitment[], now: number): Promise<Next | null> {
    const passed = new Set<string>();
    const unread = new Set<string>();
    const isRead = await this.asking.answered(orbitId, ready);
    const its = new Map((await this.responsibilities.ofEmployee(orbitId, s.e.id)).map((r) => [r.id, r]));
    const order = inOrder(ready.flatMap((o) => placed(o, its.get(o.responsibilityId), s.settings, now) ?? []));
    for (const [n, p] of order.entries()) {
      const { o } = p;
      const before = goesBefore(hand, p.standsAs);
      if (before.length > 0) return this.waits(orbitId, { employeeId: s.e.id }, { reason: otherWorkFirst(before), until: null }, now);
      const of = { employeeId: s.e.id, responsibilityId: o.responsibilityId };
      const r = passed.has(o.responsibilityId) || (unread.has(o.responsibilityId) && !isRead(o)) ? undefined : its.get(o.responsibilityId);
      if (r === undefined) continue;
      // (What its responsibility says cannot be read any more: whoever looks at it again says so.)
      if (r.problems.length > 0) {
        await this.occurrences.step(orbitId, o, "DEFERRED", "sweep", { decision: "DEFER", reason: reasonOf("changed"), dueAt: iso(now) }, iso(now), BY_ITSELF);
        continue;
      }
      const held = await this.room.ofResponsibility(orbitId, s, r, o, now);
      const busy = held === null && isAsked(r.document, o) && !isRead(o) ? await this.asking.held(orbitId, s.e.id, now) : null;
      if (held !== null) {
        passed.add(r.id);
        await this.waits(orbitId, of, held, now);
      } else if (busy !== null) {
        unread.add(r.id);
        await this.waits(orbitId, { ...of, unread: true }, busy, now);
      } else if (isStale(o, now)) {
        await this.occurrences.step(orbitId, o, "DEFERRED", "sweep", { decision: "DEFER", reason: reasonOf("too_old"), dueAt: iso(now) }, iso(now), BY_ITSELF);
      } else {
        const taken = await this.occurrences.take(orbitId, o.id, "DISPATCHING", randomUUID(), iso(now), iso(now + IN_HAND_MS));
        if (taken !== null) return { p: { ...p, o: taken }, after: order.length - n - 1, passed: n };
      }
    }
    return null;
  }

  // ---- it begins -------------------------------------------------------------------------------------------------------

  private async begin(s: Start, next: Next, { against, failed }: Asked, now: number): Promise<void> {
    const actor = this.starts.actorOf(s);
    await this.governance.command(actor, COMMAND, s.o.id, async () => {
      await this.governance.holdChain(actor);
      const c = await this.held(s, failed, now);
      if (c === null) return;
      const after = await this.goesOn(c, s, next, against);
      await this.outbox.touched(s.orbitId, ["autonomy"]);
      if (after.beganAt !== null || after.state === "WAITING_APPROVAL") await this.governance.recorded(actor, COMMAND, "occurrence", after.id, after.version, after.beganAt !== null ? `mission ${after.missionId} begun` : "waits for an approval to begin");
    });
  }

  // It, its employee and its responsibility, held (null: it is not in this hand any more).
  private async held({ orbitId, o: taken }: Start, failed: OccurrenceFacts, now: number): Promise<Case | null> {
    const stand = await this.standings.of(orbitId, taken.employeeId, now, true);
    const r = await this.responsibilities.get(orbitId, taken.responsibilityId, true);
    const o = await this.occurrences.get(orbitId, taken.id, true);
    if (stand === null || r === null || o === null || o.state !== "DISPATCHING" || o.takenBy !== taken.takenBy) return null;
    return { orbitId, o: { ...o, facts: { ...o.facts, ...failed } }, r, s: stand, started: await this.views.started(orbitId, r.id), now };
  }

  // It begins, as it stands now -- or why it does not after all is written down.
  private async goesOn(taken: Case, s: Start, next: Next, against: ConnectorRefusals): Promise<Occurrence> {
    const { orbitId, now } = taken;
    if (s.digest !== taken.r.digest) return this.occurrences.step(orbitId, taken.o, "DEFERRED", "sweep", { decision: "DEFER", reason: reasonOf("changed", "What its responsibility says changed meanwhile."), dueAt: iso(now) }, iso(now), BY_ITSELF);
    const { c, verdict } = await this.judging.still(taken);
    if (verdict.to !== "READY") return this.judging.say(c, taken.o, verdict);
    const before = goesBefore(await this.room.inHand(orbitId, c.s), next.p.standsAs);
    const first: Held | null = before.length === 0 ? null : { reason: otherWorkFirst(before), until: null };
    const held = (await this.room.ofEmployee(orbitId, c.s, now)) ?? first ?? (await this.room.ofResponsibility(orbitId, c.s, c.r, c.o, now));
    // (Something was before it after all: it waits for its turn again, like everything that is ready.)
    if (held !== null) return this.occurrences.step(orbitId, c.o, "READY", "sweep", { decision: "CREATE_NEW_WORK", reason: held.reason, dueAt: iso(held.until ?? now + LATER_MS) }, iso(now), { ...BY_ITSELF, again: true });
    // (What its owner approved is theirs to have begun, whatever its AI would say of it.)
    const approved = await this.starts.approved({ ...s, o: c.o });
    const told = approved ? { reading: s.reading } : await this.asking.about(c);
    if ("waits" in told) return told.waits;
    const o = { ...c.o, readingId: told.reading?.id ?? null };
    const said = told.reading?.said ?? null;
    const word = approved || said === null ? null : heeded(said);
    if (word !== null && "no" in word) return this.judging.say({ ...c, o }, taken.o, { to: "NO_ACTION", reason: word.no, decision: "NO_ACTION" });
    // (A mission that names it may be about it, or not: nobody but a person says.)
    const named = approved ? null : await this.existing.naming(orbitId, c.r, o);
    return this.decided({ ...c, o }, { ...s, o, reading: told.reading }, next, against, { approved, asks: word?.asks ?? null, named });
  }

  // What the policy says of it, and whoever has to be asked first (`asks`: what its AI said makes it a question; `named`: so
  // does a mission that names it) -- or its mission.
  private async decided(c: Case, s: Start, next: Next, against: ConnectorRefusals, its: { approved: boolean; asks: Reason | null; named: Naming | null }): Promise<Occurrence> {
    const { orbitId, o, r, now } = c;
    const { p, after, passed } = next;
    const at = iso(now);
    const d = await this.starts.decide(s);
    const note: StepNote = { ...BY_ITSELF, evidence: { decision: d.decisionId, step: p.step, standsAs: p.standsAs, points: p.points, after, passed } };
    if (d.verdict === "deny") return this.occurrences.step(orbitId, o, "BLOCKED", "sweep", { reason: reasonOf("policy_denies", `The account's policy does not let it begin (${d.reasonCodes.join(", ")}).`), failure: "AUTHORIZATION" }, at, note);
    const asks = its.approved ? null : its.named !== null ? reasonOf("seems_at_work") : d.verdict === "require_approval" ? reasonOf("policy_asks") : (its.asks ?? asksFirst(r.document, c.s.settings));
    const authorizationId = o.authorizationId as string;
    if (asks !== null) {
      const beside = its.named === null ? "" : ` The mission "${lineOf(its.named.title, 120)}" names it, and may be about it already.`;
      const approval = await this.starts.ask(s, d, `${s.e.name} would begin one piece of work for its responsibility "${s.document.name}"${o.reference === "" ? "" : `: ${o.reference}`}.${beside}`);
      const about = its.named === null ? { decision: "CREATE_NEW_WORK" as const } : { decision: "ESCALATE_CONFLICT" as const, missionId: its.named.id };
      return this.occurrences.step(orbitId, o, "WAITING_APPROVAL", "sweep", { ...about, reason: asks, authorizationId, approvalId: approval.id, dueAt: iso(now + ASKED_STILL) }, at, note);
    }
    const made = await this.starts.tried(s, against);
    if ("missionId" in made) return this.occurrences.step(orbitId, o, "LINKED", "sweep", { decision: "CREATE_NEW_WORK", reason: reasonOf("started", `${REASONS.started} ${cameFirst(p, after, passed)}`), authorizationId, missionId: made.missionId, began: true }, at, note);
    // (What may come right by itself is tried again; anything else waits for a person.)
    const until = made.failure === "TRANSIENT" || made.failure === "RESOURCE" ? triedAgainAt(o.failures, c.s.settings.limits.retryAttempts, o.id, now) : null;
    return this.occurrences.step(orbitId, o, "BLOCKED", "sweep", { reason: reasonOf("start_failed", `${REASONS.start_failed} ${made.why}`), failure: made.failure, dueAt: until === null ? null : iso(until) }, at, note);
  }
}
