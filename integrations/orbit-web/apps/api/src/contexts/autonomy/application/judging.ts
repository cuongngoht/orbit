// WHAT BECOMES OF ONE THING FOUND (0.9.1, ADR 0069): the questions of domain/evaluation.ts, in their order, answered with what
// is there now. By what its responsibility says now, not by what it said when it was found; so whatever changed meanwhile is
// in the answer. Nothing is begun here: what may begin is ready, and begins in its employee's turn (turns.ts).
//
// Everything asked is asked in one transaction with its employee's profile and the responsibility held, and the answer is
// written in it: nothing a person changes, and nothing that would wake what waits, passes between the two. Something that is
// looked at again and is just where it was, for the same reason, is not written down a second time.
import { Inject, Injectable } from "@nestjs/common";
import { isSettledOccurrence } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Db } from "../../../infra/db/db.js";
import type { DomainError } from "../../shared/domain.js";
import { entered } from "../../shared/infrastructure/company-gate.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { alreadyOf, leftOutOf } from "../domain/already.js";
import { anythingToDo, ASKED_STILL, firstLook, isItsBusiness, lastDay, mayBegin, stillSo, tooOften, triedAgainAt, type Fresh, type Gathered, type Permission, type Verdict } from "../domain/evaluation.js";
import type { AtIt } from "../domain/gathering.js";
import { withFailure } from "../domain/failures.js";
import { isByHand, type Gathering, type Occurrence, type Shows } from "../domain/occurrence.js";
import { doesEach } from "../domain/purpose.js";
import { reasonOf } from "../domain/reasons.js";
import { covers, type Responsibility } from "../domain/responsibility.js";
import { TIME } from "../domain/time-findings.js";
import { OccurrencesRepository, type StepNote } from "../infrastructure/occurrences.repository.js";
import { ResponsibilitiesRepository } from "../infrastructure/responsibilities.repository.js";
import { SourceReadsRepository, type SourceRead } from "../infrastructure/source-reads.repository.js";
import { ExistingWork } from "./existing-work.js";
import { Failures } from "./failures.js";
import { OpenFindings } from "./open-findings.js";
import { ResponsibilityViews } from "./responsibility-views.js";
import { Standings, type Stand } from "./standings.js";
import { Watching, type GatheredUp } from "./watching.js";
import type { Watch } from "./work-sources.js";
import { WorkStarts } from "./work-starts.js";

// How long it is in hand here: one transaction.
const IN_HAND_MS = 2 * 60_000;
// How many of its times before are asked what they were given already: as many as may be made up for at once, and more.
const BEFORE = 10;
// How often what went wrong in Orbit Web itself is tried again.
const TRIES = 5;

const iso = (ms: number): string => new Date(ms).toISOString();

// What is in the way of its work (null: nothing), where that is asked.
type InItsWay = () => Promise<DomainError | null>;

// One thing found, held, with everything there is to know of it now.
export interface Case {
  orbitId: string;
  o: Occurrence;
  r: Responsibility;
  s: Stand;
  // How many pieces of work its responsibility has begun, ever.
  started: number;
  now: number;
}

@Injectable()
export class Judging {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(ResponsibilitiesRepository) private readonly responsibilities: ResponsibilitiesRepository,
    @Inject(OccurrencesRepository) private readonly occurrences: OccurrencesRepository,
    @Inject(SourceReadsRepository) private readonly reads: SourceReadsRepository,
    @Inject(ResponsibilityViews) private readonly views: ResponsibilityViews,
    @Inject(Standings) private readonly standings: Standings,
    @Inject(Watching) private readonly watching: Watching,
    @Inject(ExistingWork) private readonly existing: ExistingWork,
    @Inject(Failures) private readonly failures: Failures,
    @Inject(OpenFindings) private readonly findings: OpenFindings,
    @Inject(WorkStarts) private readonly starts: WorkStarts,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async judge(orbitId: string, id: string): Promise<void> {
    const now = this.clock.now().getTime();
    try {
      await this.db.tx(async () => {
        const held = await this.held(orbitId, id, now);
        if (held === null) return;
        if (held.before.state === "WAITING_APPROVAL") return this.stillAsked(held.c, held.before);
        const { c, verdict, gathered } = await this.asked(held.c);
        await this.say(c, held.before, verdict, gathered);
      });
    } catch (err) {
      await this.wentWrong(orbitId, id, null, now);
      throw err;
    }
  }

  // Whether it may begin, asked again of one that was ready, and how it stands now: everything but what there is to do,
  // which was answered when it became so -- and holds, unless somebody began on part of it meanwhile.
  async still(was: Case): Promise<{ c: Case; verdict: Verdict }> {
    const { c, nothing } = await this.nothing(was);
    return { c, verdict: nothing ?? (await this.taken(c)) ?? (await this.permitted(c)) };
  }

  // One that is ready, as it stands now, where it may still begin (null: not any more). It is in nobody's hand for that, and
  // nothing is written down: whoever's turn it is finds the same.
  async ready(orbitId: string, id: string): Promise<Case | null> {
    const now = this.clock.now().getTime();
    return this.db.tx(async () => {
      if (!(await entered(this.db, orbitId))) return null;
      const was = await this.occurrences.get(orbitId, id);
      const s = was === null ? null : await this.standings.of(orbitId, was.employeeId, now, true);
      const r = was === null ? null : await this.responsibilities.get(orbitId, was.responsibilityId, true);
      const o = await this.occurrences.get(orbitId, id);
      if (s === null || r === null || o === null || o.state !== "READY") return null;
      const { c, verdict } = await this.still({ orbitId, o, r, s, started: await this.views.started(orbitId, r.id), now });
      return verdict.to === "READY" ? c : null;
    });
  }

  // What its sources say there is to do about now, beyond what was handed over before; and how far each was read, kept.
  async gather(c: Pick<Case, "orbitId" | "r" | "s" | "now">): Promise<Exclude<Gathered, null>> {
    const { orbitId, r, now } = c;
    const { gathered, sources } = await this.thereIs(c, (await this.reads.of(orbitId, [r.id])).get(r.id) ?? []);
    await this.watching.keep(orbitId, r.id, sources, iso(now));
    return gathered;
  }

  // The same, from these places on, and nothing of it kept -- with what became of each thing, and who is at what of it.
  async thereIs(c: Pick<Case, "orbitId" | "r" | "s" | "now">, places: readonly SourceRead[]): Promise<GatheredUp & { atIt: AtIt }> {
    const { orbitId, r } = c;
    let atIt: AtIt = new Map();
    const up = await this.watching.gather(this.watch(c), places, await this.occurrences.gatherings(orbitId, r.id, BEFORE), async (things) => (atIt = await this.existing.about(orbitId, r, things)));
    return { ...up, atIt };
  }

  // What would come of it, had its owner said yes to its responsibility (trying.ts): the questions 1 to 7, and the ninth,
  // with nothing held and nothing written. (`made`: somebody made it up, so nobody is asked whether it is so, or who is at it.)
  async would(was: Case, lacks: InItsWay, made = false): Promise<{ c: Case; verdict: Verdict }> {
    const { o, r, s, started, now } = was;
    const { c, nothing } = made ? { c: was, nothing: firstLook({ o, r, employee: s.state, started, now }) } : await this.nothing(was);
    return { c, verdict: nothing ?? (await this.may(c, { id: o.id }, lacks)) };
  }

  // What was said of it, written down. `before`: where it was -- the same again is no news, and nobody is told.
  async say(c: Case, before: Occurrence, v: Verdict, gathered: Gathering | null = null): Promise<Occurrence> {
    const mission = "missionId" in v ? (v.missionId ?? null) : null;
    const again = v.to !== "READY" && before.state === v.to && before.reason?.code === v.reason.code && before.reason.words === v.reason.words && before.missionId === mission;
    const shows: Shows = { ...shown(v), ...(mission === null ? {} : { missionId: mission }), ...(gathered === null ? {} : { gathered }) };
    const note: StepNote = { by: { kind: "system", id: null }, again, ...(mission === null ? {} : { evidence: { mission } }) };
    const after = await this.occurrences.step(c.orbitId, c.o, v.to, "sweep", shows, iso(c.now), note);
    if (!again) await this.outbox.touched(c.orbitId, ["autonomy"]);
    return after;
  }

  // Something nobody foresaw came of it: it waits, longer each time, and after some tries for a person. (`hand`: who has it;
  // null: nobody has. What was written of this try went with its transaction.)
  async wentWrong(orbitId: string, id: string, hand: string | null, now: number): Promise<void> {
    await this.db.tx(async () => {
      if (!(await entered(this.db, orbitId))) return;
      const o = hand === null ? await this.occurrences.take(orbitId, id, "EVALUATING", randomUUID(), iso(now), iso(now + IN_HAND_MS)) : await this.occurrences.get(orbitId, id, true);
      if (o === null || (hand !== null && o.takenBy !== hand)) return;
      const until = triedAgainAt(o.failures, TRIES, id, now);
      await this.occurrences.step(orbitId, o, "BLOCKED", "sweep", { reason: reasonOf("went_wrong"), failure: "TRANSIENT", dueAt: until === null ? null : iso(until) }, iso(now), { by: { kind: "system", id: null }, again: o.reason?.code === "went_wrong" });
      await this.outbox.touched(orbitId, ["autonomy"]);
    });
  }

  // ---- inside --------------------------------------------------------------------------------------------------------

  private async held(orbitId: string, id: string, now: number): Promise<{ c: Case; before: Occurrence } | null> {
    if (!(await entered(this.db, orbitId))) return null;
    const before = await this.occurrences.get(orbitId, id);
    const s = before === null ? null : await this.standings.of(orbitId, before.employeeId, now, true);
    const r = before === null ? null : await this.responsibilities.get(orbitId, before.responsibilityId, true);
    const o = r === null ? null : await this.occurrences.take(orbitId, id, "EVALUATING", randomUUID(), iso(now), iso(now + IN_HAND_MS));
    if (before === null || s === null || r === null || o === null) return null;
    return { before, c: { orbitId, o: { ...o, revision: r.revision }, r, s, started: await this.views.started(orbitId, r.id), now } };
  }

  // Every question, in turn.
  private async asked(was: Case): Promise<{ c: Case; verdict: Verdict; gathered: Gathering | null }> {
    const { c, nothing } = await this.nothing(was);
    if (nothing !== null) return { c, verdict: nothing, gathered: null };
    const g = await this.toDo(c);
    return { c, verdict: anythingToDo(g) ?? (await this.permitted(c)), gathered: g === null || "failing" in g ? null : g };
  }

  // One its owner is asked about, and has not answered: whether there is anything left to ask. Where it is over -- or done by
  // somebody else, or nobody's to look after -- it is settled, and they are asked no more. Else they are asked still, about just
  // what they were asked about: that it could not begin at this moment is no reason to take the question back.
  private async stillAsked(was: Case, before: Occurrence): Promise<void> {
    const { c, nothing } = isByHand(before) ? { c: was, nothing: null } : await this.nothing(was, true);
    const at = iso(c.now);
    if (nothing !== null && isSettledOccurrence(nothing.to)) {
      await this.say(c, before, nothing);
      return this.findings.askNoMore({ orbitId: c.orbitId, at }, before);
    }
    const shows: Shows = { decision: before.decision ?? undefined, reason: before.reason ?? undefined, approvalId: before.approvalId ?? undefined, missionId: before.missionId ?? undefined, dueAt: iso(c.now + ASKED_STILL) };
    await this.occurrences.step(c.orbitId, { ...was.o, revision: before.revision }, "WAITING_APPROVAL", "sweep", shows, at, { by: { kind: "system", id: null }, again: true });
  }

  // Questions 1 to 7. What is asked from the sixth on is asked of it as it stands now (and whether it is the responsibility's
  // business is asked of that once more). (`asked`: its owner is being asked about it, and may be whether or not it could begin
  // now.)
  private async nothing(c: Case, asked = false): Promise<{ c: Case; nothing: Verdict | null }> {
    const { o, r, s, started, now } = c;
    const first = firstLook({ o, r, employee: s.state, started, now });
    if ((first !== null && !(asked && first.to === "DEFERRED")) || o.what === TIME) return { c, nothing: first };
    if (!this.watching.watches(r.document, o)) return { c, nothing: { to: "SUPERSEDED", reason: reasonOf("changed", "Its responsibility does not watch where it was found any more.") } };
    const said = await this.watching.now(this.watch(c), o);
    const over = stillSo(said, now);
    // (What they put off among their own things, and said yes to all the same, is not put off for its employee.)
    if (over !== null && !(over.to === "DEFERRED" && "so" in said && (asked || (await this.approved(c))))) return { c, nothing: over };
    const is = "is" in said && said.is !== undefined ? await this.asItIs(c, said.is) : c;
    return isItsBusiness(r.document, is.o) ? this.again(is) : { c: is, nothing: { to: "NO_ACTION", reason: reasonOf("not_matching"), decision: "NO_ACTION" } };
  }

  // Questions 6 and 7: of a check that failed the sixth is asked of what went wrong in it as well, which fails others. (What its
  // owner said yes to waits for nobody else's yes.)
  private async again(c: Case): Promise<{ c: Case; nothing: Verdict | null }> {
    const { orbitId, o, r, now } = c;
    const failed = this.failures.askedOf(o);
    const at = await this.existing.about(orbitId, r, failed === null ? [o] : [o, failed], o.id);
    const works = at.get(o.subject) ?? [];
    const begun = works.filter((w) => w.stands !== "about_to");
    const which = begun.length < works.length && (await this.approved(c)) ? begun : works;
    const already = alreadyOf(o, which, now);
    if (already !== null && already.to !== "DEFERRED") return { c, nothing: already };
    const same = failed === null ? { c, nothing: null } : await this.failures.again(c, failed.subject, at.get(failed.subject) ?? [], () => this.approved(c));
    return { c: same.c, nothing: same.nothing ?? already ?? tooOften(o, await this.occurrences.lately(orbitId, o, lastDay(now)), now) };
  }

  // Whether somebody began on part of what it was given to do since that was read: then it is read again, at once. (What its
  // owner said yes to is what they said yes to.)
  private async taken(c: Case): Promise<Verdict | null> {
    const { orbitId, o, r, now } = c;
    if (o.what !== TIME || o.gathered === null || !doesEach(r.document.kind) || (await this.approved(c))) return null;
    const at = await this.existing.about(orbitId, r, o.gathered.items, o.id);
    return o.gathered.items.some((i) => leftOutOf(i.round, at.get(i.subject) ?? []) !== null) ? { to: "DEFERRED", reason: reasonOf("taken"), until: now } : null;
  }

  // (What its owner said yes to is what it was then, whatever is written there since -- but for another commit: that is
  // another thing to work on, and they are asked about it again.)
  private async asItIs(c: Case, is: Fresh): Promise<Case> {
    return is.facts.commit === c.o.facts.commit && (await this.approved(c)) ? c : { ...c, o: { ...c.o, title: is.title, url: is.url, facts: withFailure(c.o, is) } };
  }
  async approved({ orbitId, o }: Pick<Case, "orbitId" | "o">): Promise<boolean> {
    const s = o.approvalId === null ? null : await this.starts.of(orbitId, o);
    return s !== null && this.starts.approved(s);
  }

  // Question 8: what there is to do about, where its time came and there is somewhere to look.
  private async toDo(c: Case): Promise<Gathered> {
    const { o, r } = c;
    if (o.what !== TIME || r.document.sources.length === 0) return null;
    // (What its owner said yes to is what it was given then, whatever came since.)
    return o.gathered !== null && (await this.approved(c)) ? o.gathered : this.gather(c);
  }

  // Question 9.
  private async permitted(c: Case): Promise<Verdict> {
    const { orbitId, o, r, s, started, now } = c;
    const kept = await this.responsibilities.authorization(orbitId, r.id);
    return this.may(c, kept !== null && covers(kept, r.digest, now) ? { id: kept.id } : null, () => this.starts.barred(orbitId, r, s.e, o, started));
  }
  // (For whoever only observes, or has nobody's yes, nothing else is looked up.)
  private async may({ o, s, now }: Case, yes: Permission["yes"], inItsWay: InItsWay): Promise<Verdict> {
    const barred = s.mode === null || s.mode === "observe" || yes === null ? null : await inItsWay();
    return mayBegin({ mode: s.mode, yes, barred: barred === null ? null : inTheWay(barred), failures: o.failures, seed: o.id }, now);
  }

  watch({ orbitId, r, s, now }: Pick<Case, "orbitId" | "r" | "s" | "now">): Watch {
    return { orbitId, r, e: s.e, works: s.settings, readsToday: s.settings.readsToday, now };
  }
}

// What a verdict brings with it, beside the mission it is by.
function shown(v: Verdict): Shows {
  if (v.to === "NO_ACTION" || v.to === "LINKED") return { decision: v.decision, reason: v.reason };
  if (v.to === "READY") return { decision: "CREATE_NEW_WORK", authorizationId: v.authorizationId };
  if (v.to === "DEFERRED") return { decision: "DEFER", reason: v.reason, dueAt: iso(v.until) };
  if (v.to === "BLOCKED") return { reason: v.reason, failure: v.failure, dueAt: v.until === null ? null : iso(v.until) };
  return { reason: v.reason };
}

// What is in the way of its work, and whether that comes right by itself: a desk that is being made ready does.
function inTheWay(err: DomainError): NonNullable<Permission["barred"]> {
  const { problems } = (err.details ?? {}) as { problems?: readonly { code: string }[] };
  return { code: err.code, words: err.message, passes: problems !== undefined && problems.length > 0 && problems.every((p) => p.code === "no_workspace") };
}
