// WHAT CAME OF AN EMPLOYEE'S OWN WORK, LOOKED AT BEFORE ITS OWNER IS ASKED (0.9.1, ADR 0069). A result that has to show something
// waits for nobody's decision at first: here it is found out what shows it, and then it goes back to whoever did it, or to its
// owner, with everything that was found.
//
//   1  what the attempt itself left behind (execution/domain/shown.ts), once: nothing of that changes any more
//   2  with nothing held: whether what it is about is still so, and what ran on exactly the change it proposes
//   3  where a colleague is named for it, what they say (checking.ts) -- once nothing is left that whoever did it has to mend first
//   4  in one transaction: what it comes to and what follows (domain/verification.ts). It goes back a bounded number of times, in
//      its employee's hours, while there are minutes of theirs for it and the yes it was done under holds; anything else is its
//      owner's, in Needs me, where it says why it is there
//
// Its owner can decide on it all the while, as on any result: then nobody looks any more. Nothing is accepted here.
import { Inject, Injectable } from "@nestjs/common";
import { WORKFORCE_LIMITS, type CheckVerdict } from "@orbit-web/contracts";
import { canonicalJson } from "@orbit-web/governance-core";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Db } from "../../../infra/db/db.js";
import { sha256 } from "../../../infra/governance/stores.js";
import { ProviderError } from "../../../infra/providers/transport.js";
import { evidenceOf, lookUp, namedIn, namesIn, OF_ITS_ATTEMPT, type HandedIn, type SeenAttempt } from "../../execution/domain/shown.js";
import { AttemptSeenReader } from "../../execution/infrastructure/attempt-seen.reader.js";
import { autonomyActor, OfficeGovernance, systemActor, type Actor } from "../../shared/application/commands.js";
import { entered } from "../../shared/infrastructure/company-gate.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { inParallel } from "../../today/application/provider-refusals.js";
import { MissionsService, type HandedInResult } from "../../work/application/missions.service.js";
import { backoff } from "../domain/looks.js";
import { isOneThing } from "../domain/occurrence.js";
import {
  answered, asItWas, comesTo, follows, itsOwnersFirst, kept, ranWell, reviewerOf, shownAs, then, timesBack, toItsOwner, toMend, toWhoeverDidIt, unheard, wrongIn, type Asked, type Finding, type Proposed, type Shown, type Then, type WhatIsKnown,
} from "../domain/verification.js";
import { HandedInReader } from "../infrastructure/handed-in.reader.js";
import { OccurrencesRepository } from "../infrastructure/occurrences.repository.js";
import { OutsideWritesRepository, type Pull } from "../infrastructure/outside-writes.repository.js";
import { ProposedChecks, proposedIn } from "../infrastructure/proposed-checks.js";
import { AutonomyProfilesRepository } from "../infrastructure/profiles.repository.js";
import { ResponsibilitiesRepository } from "../infrastructure/responsibilities.repository.js";
import { VerificationsRepository, type Left, type Verification } from "../infrastructure/verifications.repository.js";
import { Checking, type Look } from "./checking.js";
import { GoingOn } from "./going-on.js";
import { Judging } from "./judging.js";
import { Standings } from "./standings.js";
import { Watching } from "./watching.js";
import { refusalOf } from "./work-starts.js";

// How long one is in hand: its providers are asked meanwhile, of several changes at once.
const IN_HAND_MS = 10 * 60_000;
const AT_ONCE = 4;
// A result nobody decides about while it is paused is looked at again after this (that it goes on says so sooner).
const PAUSED_MS = 15 * 60_000;
// How often what went wrong in Orbit Web itself is tried again before its owner is asked without it.
const TRIES = 5;
const CORRECTIONS = { most: 40, length: 500 };

const iso = (ms: number): string => new Date(ms).toISOString();
// The same wrong things, in one name.
const nameOf = (wrong: readonly string[]): string | null => (wrong.length === 0 ? null : sha256(canonicalJson(wrong)));
const resultOf = (v: Verification): HandedInResult => ({ missionId: v.missionId, assignmentId: v.assignmentId, handoffId: v.handoffId, revision: v.handoffRevision });

@Injectable()
export class Verifying {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(MissionsService) private readonly missions: MissionsService,
    @Inject(VerificationsRepository) private readonly verifications: VerificationsRepository,
    @Inject(OccurrencesRepository) private readonly occurrences: OccurrencesRepository,
    @Inject(ResponsibilitiesRepository) private readonly responsibilities: ResponsibilitiesRepository,
    @Inject(AutonomyProfilesRepository) private readonly profiles: AutonomyProfilesRepository,
    @Inject(HandedInReader) private readonly handed: HandedInReader,
    @Inject(AttemptSeenReader) private readonly seen: AttemptSeenReader,
    @Inject(OutsideWritesRepository) private readonly writes: OutsideWritesRepository,
    @Inject(ProposedChecks) private readonly proposedChecks: ProposedChecks,
    @Inject(Standings) private readonly standings: Standings,
    @Inject(Judging) private readonly judging: Judging,
    @Inject(Watching) private readonly watching: Watching,
    @Inject(GoingOn) private readonly goes: GoingOn,
    @Inject(Checking) private readonly checking: Checking,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // Something was handed in that nobody looked at. (What is written names an employee and its work: the account's commands take
  // those one after the other, and so does this.)
  async begin(orbitId: string, handoffId: string): Promise<void> {
    await this.db.tx(async () => {
      if (!(await entered(this.db, orbitId))) return;
      await this.governance.holdChain(systemActor(orbitId, "autonomy", `hand-in:${handoffId}`));
      await this.verifications.begin(orbitId, handoffId, this.clock.now().toISOString());
      await this.outbox.touched(orbitId, ["autonomy"]);
    });
  }

  async look(orbitId: string, id: string): Promise<void> {
    const now = this.clock.now().getTime();
    const v = await this.db.tx(async () => ((await entered(this.db, orbitId)) ? this.verifications.take(orbitId, id, iso(now), iso(now + IN_HAND_MS)) : null));
    if (v === null) return;
    try {
      await this.looked(orbitId, v, now);
    } catch (err) {
      if (v.tries < TRIES) await this.verifications.leave(orbitId, v, { tries: v.tries + 1, dueAt: iso(now + backoff(v.tries + 1, v.id)) }, iso(now));
      else await this.givenUp(orbitId, v, now);
      throw err;
    }
  }

  // ---- what shows it -------------------------------------------------------------------------------------------------------

  private async looked(orbitId: string, v: Verification, now: number): Promise<void> {
    const h = await this.handed.of(orbitId, v.handoffId);
    const [o, said] = await Promise.all([this.occurrences.get(orbitId, v.occurrenceId), this.responsibilities.revision(orbitId, v.responsibilityId, v.revision)]);
    if (h === null || h.stands === "over" || o === null || said === null) return this.over(orbitId, v, now);
    if (h.stands === "paused") {
      await this.verifications.leave(orbitId, v, { dueAt: iso(now + PAUSED_MS) }, iso(now));
      return;
    }
    const l: Look = { orbitId, v, h, o, document: said.document, now };
    const own = await this.ofItsAttempt(l);
    const most = (await this.standings.of(orbitId, v.employeeId, now))?.settings.limits.retryAttempts ?? 0;
    const pulls = await this.writes.standingFor(orbitId, v.missionId, v.handoffRevision);
    const others = v.state === "with_colleague" ? { findings: await this.meanwhile(l) } : await this.others(l, pulls, most);
    if ("until" in others) {
      await this.verifications.leave(orbitId, v, { evidence: own.found, shown: own.shown, tries: others.tries, waitsSince: others.since === null ? null : iso(others.since), dueAt: iso(others.until) }, iso(now));
      return;
    }
    const found = [...own.found, ...others.findings].map(kept);
    const colleague = await this.colleague(l, { found, shown: own.shown, proposed: pulls.map(proposedIn) }, most);
    if (colleague === null) return;
    const all = colleague === "nobody" ? found : [...found, kept(colleague.finding)];
    await this.settled(l, all, own.shown, colleague === "nobody" ? null : colleague.verdict, pulls.length > 0);
  }

  // What others say of it: everything, or when they are asked again.
  private async others(l: Look, pulls: readonly Pull[], most: number): Promise<ReturnType<typeof answered>> {
    const [about, ran] = await Promise.all([this.about(l), this.ran(l, pulls)]);
    return answered([{ of: "revision", said: about }, { of: "checks", said: ran }], { now: l.now, tries: l.v.tries, most, since: l.v.waitsSince === null ? null : Date.parse(l.v.waitsSince), seed: l.v.id });
  }

  // While a colleague has it, what was found before is what there is -- but that what it is about is not so any more.
  private async meanwhile(l: Look): Promise<Finding[]> {
    const had = l.v.evidence.filter((f) => f.of === "revision" || f.of === "checks");
    const about = await this.about(l);
    return "finding" in about && about.finding?.outcome === "FAILED" ? [...had.filter((f) => f.of !== "revision"), about.finding] : had;
  }

  // What its attempt left behind, and what is there of everything it names: for its criteria, and as what it rests on. (Found once.)
  private async ofItsAttempt({ orbitId, v, h, document }: Look): Promise<{ found: readonly Finding[]; shown: Shown }> {
    const kinds = OF_ITS_ATTEMPT.filter((k) => h.shows.includes(k));
    const its: HandedIn = { answers: h.answers ?? { criteria: [], limits: [] }, claims: h.claims, deliverables: h.deliverables };
    const names = namesIn(its);
    const had = v.evidence.filter((f) => kinds.some((k) => k === f.of));
    if (had.length === kinds.length && (names.length === 0 || Object.keys(v.shown).length > 0)) return { found: had, shown: v.shown };
    if (h.runId === null) return { found: kinds.map((k) => unheard(k, "Nobody knows which attempt handed it in.")), shown: {} };
    const files = this.handed.filesOf(orbitId, h.files);
    const s: SeenAttempt = { files, ...(await this.seen.of(orbitId, h.runId, { web: document.actions.includes("tool.web"), ...namedIn(its) })) };
    return { found: kinds.map((k) => kept(evidenceOf(k, its, s, { shows: h.shows, criteria: h.criteria }))), shown: shownAs(names.map((n) => lookUp(n, s))) };
  }

  // Whether what it is about is still so, by what its responsibility watched when the work began.
  private async about({ orbitId, v, h, o, document, now }: Look): Promise<Asked> {
    const asked = h.shows.includes("revision");
    const r = isOneThing(o) ? await this.responsibilities.get(orbitId, v.responsibilityId) : null;
    const s = r === null ? null : await this.standings.of(orbitId, v.employeeId, now);
    if (r === null || s === null) return { finding: null };
    const said = await this.watching.now(this.judging.watch({ orbitId, r: { ...r, document }, s, now }), o);
    const itsOwn = "so" in said && !said.so && (await this.writes.changed(orbitId, v.missionId, o.subject));
    return asItWas(said, o.title, { asked, itsOwn });
  }

  // What ran on what it proposes.
  private async ran({ orbitId, v, h, now }: Look, pulls: readonly Pull[]): Promise<Asked> {
    const asked = h.shows.includes("checks");
    try {
      return ranWell(await inParallel(pulls, AT_ONCE, (p) => this.proposedChecks.of(p)), { asked, ...(await this.writes.approvalsOf(orbitId, v.missionId)), now });
    } catch (err) {
      if (!(err instanceof ProviderError)) throw err;
      return asked ? { retry: err.message } : { finding: null };
    }
  }

  // What a colleague says of it, where somebody is named for that and it is for them by now ("nobody": it is not; null: they have
  // it, and it is looked at again).
  private async colleague(l: Look, before: { found: readonly Finding[]; shown: Shown; proposed: readonly Proposed[] }, most: number): Promise<{ finding: Finding; verdict: CheckVerdict | null } | "nobody" | null> {
    const r = await this.responsibilities.get(l.orbitId, l.v.responsibilityId);
    const reviewerId = reviewerOf(r === null || r.problems.length > 0 ? null : r.document, l.document);
    if (reviewerId === null || toMend(before.found).length > 0 || itsOwnersFirst(before.found, l.h.answers) !== null) return "nobody";
    return this.checking.said(l, reviewerId, before, most);
  }

  // ---- what follows --------------------------------------------------------------------------------------------------------

  private async settled(l: Look, all: readonly Finding[], shown: Shown, verdict: CheckVerdict | null, proposes: boolean): Promise<void> {
    const of = { all, shown, verdict, proposes };
    try {
      await this.written(l, of, null);
    } catch (err) {
      const refused = refusalOf(err);
      if (refused === null) throw err;
      // (The office did not let it go back: then it is its owner's.)
      await this.written(l, of, then("owner", "no_grant", `It could not go back to whoever did it: ${refused.why}`));
    }
  }

  // (`instead`: where it goes whatever else would follow.)
  private async written(l: Look, { all, shown, verdict, proposes }: { all: readonly Finding[]; shown: Shown; verdict: CheckVerdict | null; proposes: boolean }, instead: Then | null): Promise<void> {
    const { orbitId, v, h, o, document, now } = l;
    const at = iso(now);
    const failing = nameOf(wrongIn(all));
    const known = await this.before(orbitId, v);
    await this.db.tx(async () => {
      if (!(await entered(this.db, orbitId))) return;
      const held = await this.profiles.employee(orbitId, v.employeeId);
      const actor = this.actorOf(l, held?.departmentId ?? null);
      await this.governance.holdChain(actor);
      const s = await this.standings.of(orbitId, v.employeeId, now, true);
      if (!(await this.verifications.held(orbitId, v))) return;
      const most = s?.settings.limits.revisionCycles ?? 0;
      const first = instead ?? follows(all, { ...known, answers: h.answers, failing, most, redone: h.redone >= WORKFORCE_LIMITS.reworkLimit });
      const goes = first.to === "owner" ? null : await this.goes.of(orbitId, s, o, v.missionId, document.limits.minutesPerAttempt, now);
      if (goes !== null && "until" in goes) {
        // (It is its employee's to mend, and they do that in their hours.)
        await this.verifications.leave(orbitId, v, { state: "looking", evidence: all.filter((f) => f.of !== "colleague"), shown, tries: 0, waitsSince: null, dueAt: goes.until }, at);
        return;
      }
      const t = goes !== null && "no" in goes ? goes.no : first;
      const minutes = goes !== null && "minutes" in goes ? goes.minutes : null;
      const waited = t.to === "employee"
        ? await this.missions.sendBack(actor, resultOf(v), toWhoeverDidIt(all, { revision: v.handoffRevision, attempt: h.attempt, nth: known.sentBack + 1, most, minutes, proposed: proposes }))
        : await this.missions.forItsOwner(actor, resultOf(v), toItsOwner(all, t, { checked: all.some((f) => f.of === "colleague") }));
      await this.stopped(actor, v, "What it checks was settled meanwhile.");
      const outcome = comesTo(all);
      const left: Left = waited
        ? { state: "settled", outcome, evidence: all, shown, failing, verdict, then: t, corrections: toMend(all).slice(0, CORRECTIONS.most).map((c) => c.slice(0, CORRECTIONS.length)) }
        : { state: "let_go", evidence: all, shown };
      await this.verifications.leave(orbitId, v, left, at);
      await this.outbox.touched(orbitId, ["autonomy", "missions"], v.missionId);
      if (waited) await this.governance.recorded(actor, "result.verified", "verification", v.id, v.version + 1, `hand-in ${v.handoffRevision} of mission ${v.missionId}: ${outcome}, ${t.code}`);
    });
  }

  // How often in a row it went back by itself before this hand-in, and what was wrong with the last one that did.
  private async before(orbitId: string, v: Verification): Promise<Pick<WhatIsKnown, "sentBack" | "failedAs">> {
    const looks = await this.verifications.ofMission(orbitId, v.missionId);
    const sentBack = timesBack(looks, v.handoffRevision);
    return { sentBack, failedAs: sentBack === 0 ? null : (looks.find((x) => x.handoffRevision === v.handoffRevision - 1)?.failing ?? null) };
  }

  // Somebody decided on it, or took it over: nobody looks any more, and whoever checks it stops.
  private async over(orbitId: string, v: Verification, now: number): Promise<void> {
    await this.db.tx(async () => {
      if (!(await entered(this.db, orbitId))) return;
      const actor = autonomyActor(orbitId, { id: v.reviewerId ?? v.employeeId, departmentId: null }, `verification:${v.id}`, v.id);
      await this.governance.holdChain(actor);
      if (!(await this.verifications.held(orbitId, v))) return;
      await this.stopped(actor, v, "What it checks does not wait for anybody any more.");
      await this.verifications.leave(orbitId, v, { state: "let_go" }, iso(now));
      await this.outbox.touched(orbitId, ["autonomy"], v.missionId);
    });
  }

  private async stopped(actor: Actor, v: Verification, why: string): Promise<void> {
    if (v.checkMissionId !== null) await this.missions.stopFor(actor, v.checkMissionId, why);
  }

  // Orbit Web itself could not look at it, time and again: its owner is asked about it without that.
  private async givenUp(orbitId: string, v: Verification, now: number): Promise<void> {
    const words = `Orbit Web could not look at what shows it: that went wrong ${TRIES + 1} times.`;
    await this.db.tx(async () => {
      if (!(await entered(this.db, orbitId))) return;
      const actor = autonomyActor(orbitId, { id: v.employeeId, departmentId: null }, `verification:${v.id}`, v.id);
      await this.governance.holdChain(actor);
      if (!(await this.verifications.held(orbitId, v))) return;
      const waited = await this.missions.forItsOwner(actor, resultOf(v), words);
      await this.stopped(actor, v, "What it checks went to its owner.");
      await this.verifications.leave(orbitId, v, waited ? { state: "settled", outcome: "BLOCKED", then: then("owner", "not_to_be_had", words) } : { state: "let_go" }, iso(now));
      await this.outbox.touched(orbitId, ["autonomy", "missions"], v.missionId);
    });
  }

  private actorOf({ orbitId, v, o }: Look, departmentId: string | null): Actor {
    return autonomyActor(orbitId, { id: v.employeeId, departmentId }, o.correlationId, v.id);
  }
}
