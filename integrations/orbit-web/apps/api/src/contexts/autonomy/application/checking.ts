// A COLLEAGUE CHECKS A RESULT (0.9.1, ADR 0069): where whoever set a responsibility up named somebody for that. It is a piece of
// work of its own, made by the one command every mission is made by: of a colleague who had no part in what they check, held to
// the yes that was begun under -- as far as that lets anybody read -- and taken from its employee's minutes, in its hours. What they
// say is one file, and it is read from there: nobody believes a summary.
//
// While they are at it the result waits for them, for a day at most. Where a check does not come to an end by itself another is
// begun, a few times; and where nobody can check it, its owner is told so, with what else was found.
import { Inject, Injectable } from "@nestjs/common";
import { readVerdict, type CheckVerdict, type MissionRepositoryRequest, type ResponsibilityDocument } from "@orbit-web/contracts";
import { Db } from "../../../infra/db/db.js";
import { AccessStore } from "../../../modules/employee-access/access.store.js";
import { EffectiveAccessService } from "../../../modules/employee-access/effective-access.service.js";
import { readsAt } from "../../../modules/employee-access/mission-repositories.js";
import { autonomyActor, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith } from "../../shared/domain.js";
import { entered } from "../../shared/infrastructure/company-gate.js";
import { MissionsService } from "../../work/application/missions.service.js";
import { checkOf, requestOf, type ToCheck } from "../domain/checking.js";
import { backoff } from "../domain/looks.js";
import type { Occurrence } from "../domain/occurrence.js";
import { colleagueSays, isOverdue, unheard, type Finding, type Proposed, type Shown } from "../domain/verification.js";
import { depthOf, priorityOf } from "../domain/work.js";
import { HandedInReader, type HandedInWork } from "../infrastructure/handed-in.reader.js";
import { AutonomyProfilesRepository, type EmployeeOfProfile } from "../infrastructure/profiles.repository.js";
import { VerificationsRepository, type Left, type Verification } from "../infrastructure/verifications.repository.js";
import { GoingOn } from "./going-on.js";
import { Reviewers } from "./reviewers.js";
import { Standings } from "./standings.js";
import { refusalOf } from "./work-starts.js";

// How long nobody looks at a check that goes on, where nothing that happens to it says so.
const LATER_MS = 15 * 60_000;

// One result that is looked at, in hand.
export interface Look {
  orbitId: string;
  v: Verification;
  h: HandedInWork;
  // What its work was begun about, and what its responsibility said then.
  o: Occurrence;
  document: ResponsibilityDocument;
  now: number;
}
// What was found before a colleague is asked, and what goes with it.
export interface Before {
  found: readonly Finding[];
  shown: Shown;
  proposed: readonly Proposed[];
}
export interface Said {
  finding: Finding;
  verdict: CheckVerdict | null;
}

const iso = (ms: number): string => new Date(ms).toISOString();
const nobody = (words: string): Said => ({ finding: unheard("colleague", words), verdict: null });
const NOBODY_ASKED = "No colleague was asked to check it.";

@Injectable()
export class Checking {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(MissionsService) private readonly missions: MissionsService,
    @Inject(AutonomyProfilesRepository) private readonly profiles: AutonomyProfilesRepository,
    @Inject(VerificationsRepository) private readonly verifications: VerificationsRepository,
    @Inject(HandedInReader) private readonly handed: HandedInReader,
    @Inject(Standings) private readonly standings: Standings,
    @Inject(GoingOn) private readonly goes: GoingOn,
    @Inject(Reviewers) private readonly reviewers: Reviewers,
    @Inject(EffectiveAccessService) private readonly access: EffectiveAccessService,
    @Inject(AccessStore) private readonly catalog: AccessStore,
  ) {}

  // What the colleague says of it (null: nobody can say yet, and it is looked at again). `most`: how often a check that did not
  // come to an end is begun anew.
  async said(l: Look, reviewerId: string, before: Before, most: number): Promise<Said | null> {
    const { orbitId, v, h, now } = l;
    const c = v.checkMissionId === null ? null : await this.handed.check(orbitId, v.checkMissionId);
    if (c === null) return this.begin(l, reviewerId, before, most);
    const name = (await this.profiles.employee(orbitId, v.reviewerId ?? reviewerId))?.name ?? "The colleague who was asked";
    if (c.stands === "done") {
      const read = c.verdict === null ? null : readVerdict(c.verdict, h.criteria.length);
      return read?.ok === true ? { finding: colleagueSays(read.value, h.criteria, name), verdict: read.value } : nobody(`What ${name} found of it cannot be read.`);
    }
    if (c.stands === "called_off") return nobody(`${name}'s check of it was called off.`);
    if (c.stands === "stuck") return this.another(l, before, `${name}'s check of it did not come to an end: ${c.why}`, most);
    const since = Date.parse(v.waitsSince ?? v.askedAt);
    if (isOverdue(since, now)) return nobody(`${name} did not come to an end with it within a day.`);
    await this.verifications.leave(orbitId, v, { ...kept(before), state: "with_colleague", dueAt: iso(now + LATER_MS) }, iso(now));
    return null;
  }

  // ---- inside --------------------------------------------------------------------------------------------------------------

  private async begin(l: Look, reviewerId: string, before: Before, most: number): Promise<Said | null> {
    const { orbitId, v, h } = l;
    const e = await this.profiles.employee(orbitId, reviewerId);
    if (e === null || e.employment === "archived" || e.employment === "deleted") return nobody(`${NOBODY_ASKED} Whoever was named for that does not work here any more.`);
    if (h.workers.includes(e.id)) return nobody(`${NOBODY_ASKED} ${e.name} had a part in it, and nobody checks their own work.`);
    const unread = await this.reviewers.unread(orbitId, e, l.document);
    if (unread.length > 0) return nobody(`${NOBODY_ASKED} ${e.name} may not read what it rests on: ${unread.join(", ")}.`);
    const actor = this.actorOf(l, e);
    const repositories = await this.repositories(l, e.id, before.proposed);
    const key = `${v.id}:${(await this.handed.checksBegun(orbitId, v.missionId, v.id)) + 1}`;
    try {
      const against = await this.missions.connectorRefusals({ orbitId, actor: actor.command.actor, operation: "missions.create", key }, repositories);
      return await this.made(l, e, before, { actor, key, repositories, against, input: requestOf(await this.toCheck(l, before)) });
    } catch (err) {
      const refused = refusalOf(err);
      if (refused === null) throw err;
      const passes = refused.failure === "TRANSIENT" || refused.failure === "RESOURCE";
      if (!passes || v.tries >= most) return nobody(`${e.name} could not be asked to check it: ${refused.why}`);
      return this.later(l, before);
    }
  }

  // Their work on it, and that they have it, are kept together or not at all.
  private made(
    l: Look, e: EmployeeOfProfile, before: Before,
    { actor, key, repositories, against, input }: { actor: Actor; key: string; repositories: MissionRepositoryRequest[]; against: Awaited<ReturnType<MissionsService["connectorRefusals"]>>; input: Readonly<Record<string, unknown>> },
  ): Promise<Said | null> {
    const { orbitId, v, h, o, document, now } = l;
    const at = iso(now);
    return this.db.tx(async () => {
      if (!(await entered(this.db, orbitId))) return null;
      await this.governance.holdChain(actor);
      const s = await this.standings.of(orbitId, v.employeeId, now, true);
      if (!(await this.verifications.held(orbitId, v))) return null;
      const goes = await this.goes.of(orbitId, s, o, v.missionId, document.limits.minutesPerAttempt, now);
      if ("no" in goes) return nobody(`${NOBODY_ASKED} ${goes.no.words}`);
      if ("until" in goes) {
        await this.verifications.leave(orbitId, v, { ...kept(before), dueAt: goes.until, waitsSince: null, tries: 0 }, at);
        return null;
      }
      const answer = await this.missions.create(
        actor, { ...checkOf(e.id, { by: s?.e.name ?? "", title: h.title, criteria: h.criteria }, repositories), priority: priorityOf(document, o) }, key,
        { kind: "check", missionId: v.missionId, askedAs: key, causalDepth: depthOf(o) },
        { template: null, input, runCeiling: { timeoutMinutes: document.limits.minutesPerAttempt }, pressing: document.critical ? "critical" : "asked" }, null, against,
      );
      const { missionId } = answer.body as { missionId?: unknown };
      if (typeof missionId !== "string") throw conflictWith("not_made", "The office did not make the check's mission.");
      await this.verifications.leave(orbitId, v, { ...kept(before), state: "with_colleague", reviewerId: e.id, checkMissionId: missionId, dueAt: iso(now + LATER_MS), waitsSince: at, tries: 0 }, at);
      return null;
    });
  }

  // One that did not come to an end is stopped, and another begun in a while -- or, after so many, none any more.
  private async another(l: Look, before: Before, why: string, most: number): Promise<Said | null> {
    const { orbitId, v, now } = l;
    if ((await this.handed.checksBegun(orbitId, v.missionId, v.id)) > most) return nobody(why);
    const stuck = v.checkMissionId as string;
    await this.db.tx(async () => {
      if (!(await entered(this.db, orbitId))) return;
      // (Orbit Web ends what it began: nobody's policy is asked.)
      const actor = this.actorOf(l, { id: v.reviewerId as string, departmentId: null });
      await this.governance.holdChain(actor);
      if (!(await this.verifications.held(orbitId, v))) return;
      await this.missions.stopFor(actor, stuck, why);
      await this.verifications.leave(orbitId, v, { ...kept(before), state: "looking", checkMissionId: null, waitsSince: null, ...inAWhile(v, now) }, iso(now));
    });
    return null;
  }

  private async later({ orbitId, v, now }: Look, before: Before): Promise<null> {
    await this.verifications.leave(orbitId, v, { ...kept(before), ...inAWhile(v, now) }, iso(now));
    return null;
  }

  // What it brings along is what the work brought: where a change of it is proposed, as that stands there -- as far as whoever
  // checks may read that.
  private async repositories({ orbitId, v }: Look, reviewerId: string, proposed: readonly Proposed[]): Promise<MissionRepositoryRequest[]> {
    const brought = await this.catalog.missionRepositories(orbitId, v.missionId);
    if (brought.length === 0) return [];
    const map = (await this.access.ofEmployee(orbitId, reviewerId))?.map ?? null;
    return brought.map(({ entry, branch }) => {
      const its = proposed.findLast((p) => p.repositoryId === entry.id)?.branch ?? null;
      return { source: entry.source, id: entry.externalId, branch: its !== null && map !== null && readsAt(map, entry.id, its) ? its : branch };
    });
  }

  private async toCheck({ orbitId, v, h, o }: Look, { found, shown, proposed }: Before): Promise<ToCheck> {
    const by = (await this.profiles.employee(orbitId, v.employeeId))?.name ?? "A colleague";
    const earlier = (await this.verifications.ofMission(orbitId, v.missionId)).filter((x) => x.handoffRevision < v.handoffRevision);
    return {
      by, title: h.title, revision: v.handoffRevision, goal: h.goal, criteria: h.criteria, says: new Map((h.answers?.criteria ?? []).map((a) => [a.n, a.met])), found, named: shown,
      corrections: earlier.flatMap((x) => x.corrections), proposed, repositories: await this.handed.pinned(orbitId, v.assignmentId), about: isOfTheOffice(o) ? null : await this.handed.request(orbitId, v.missionId),
    };
  }

  private actorOf({ orbitId, v, o }: Look, e: Pick<EmployeeOfProfile, "id" | "departmentId">): Actor {
    return autonomyActor(orbitId, e, o.correlationId, v.id);
  }
}

// Whether it was begun about something of the office's own. Of that whoever checks it is given the results that are theirs to know
// of (found-results.ts), and not what it was told beside them.
const isOfTheOffice = (o: Occurrence): boolean => (o.gathered?.items ?? [o]).some((i) => i.source === "orbit");
const kept = ({ found, shown }: Before): Left => ({ evidence: found, shown });
const inAWhile = (v: Verification, now: number): Pick<Left, "tries" | "dueAt"> => ({ tries: v.tries + 1, dueAt: iso(now + backoff(v.tries + 1, v.id)) });
