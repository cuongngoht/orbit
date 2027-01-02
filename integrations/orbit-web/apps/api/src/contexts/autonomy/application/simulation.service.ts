// WHAT A RESPONSIBILITY WOULD DO, BEFORE ANYBODY SWITCHES IT ON (0.9.1, ADR 0069): one that is not kept yet, or one that is, as
// it is or as it would be changed. Everything is asked of the code that does it for good (trying.ts), in one transaction that
// the database itself lets write nothing: no finding is kept, no mission made, nobody asked for an approval, no yes spent, no
// AI asked, and how far its sources were read stays where it was. Nobody outside is asked anything either.
//
// What is taken for granted is said with the answer, and so is what holds its employee up at this moment: whoever reads it
// knows what of it would be otherwise today. What is only reckoned is kept apart from what was found.
import { Inject, Injectable } from "@nestjs/common";
import {
  checkSimulateResponsibility, RESPONSIBILITY_ACTION_TEXT, responsibilityInWords,
  type ResponsibilityDocument, type ResponsibilityNames, type ResponsibilitySimulation, type SimulatedComparison, type SimulatedCounts, type SimulatedEffect, type SimulatedEstimate, type SimulateResponsibilityRequest,
} from "@orbit-web/contracts";
import { accepted } from "../../../common/errors.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Db } from "../../../infra/db/db.js";
import { AccessStore } from "../../../modules/employee-access/access.store.js";
import { invalid, unprocessable } from "../../shared/domain.js";
import { EmployeeEligibility } from "../../workforce/application/eligibility.js";
import { EmployeeRepository } from "../../workforce/infrastructure/repositories.js";
import { nameOf } from "../domain/listens.js";
import { goesBefore, otherWorkFirst } from "../domain/precedence.js";
import { changedParts, covers, type Responsibility } from "../domain/responsibility.js";
import { countsOf, differencesOf, keyOf, reckoned, shownOf } from "../domain/simulation.js";
import { nextDues } from "../domain/times.js";
import { dayEnds, worksFrom } from "../domain/working-time.js";
import { OwnUseReader } from "../infrastructure/own-use.reader.js";
import type { EmployeeOfProfile } from "../infrastructure/profiles.repository.js";
import { ResponsibilitiesRepository } from "../infrastructure/responsibilities.repository.js";
import { SourceReadsRepository } from "../infrastructure/source-reads.repository.js";
import { EmployeePolicy } from "./employee-policy.js";
import { ResponsibilityViews } from "./responsibility-views.js";
import { Room } from "./room.js";
import { Standings, type Stand } from "./standings.js";
import { Trying, type Tried, type World } from "./trying.js";
import { namesOf, WhatIsHere } from "./what-is-here.js";
import { WorkStarts } from "./work-starts.js";

const DAY_MS = 86_400_000;
// How far ahead the times of what comes by the hour are counted.
const AHEAD_DAYS = 7;
// (As many of its times as there are in that while, one every five minutes at most.)
const TIMES = 2_016;
// How many that would come to something else are listed.
const LISTED = 50;
const AT_WORK = { state: "on", words: "It is taken to be at work.", until: null } as const;

interface Said {
  code: string;
  words: string;
}

@Injectable()
export class ResponsibilitySimulations {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(ResponsibilityViews) private readonly views: ResponsibilityViews,
    @Inject(ResponsibilitiesRepository) private readonly responsibilities: ResponsibilitiesRepository,
    @Inject(Standings) private readonly standings: Standings,
    @Inject(Trying) private readonly trying: Trying,
    @Inject(WorkStarts) private readonly starts: WorkStarts,
    @Inject(EmployeePolicy) private readonly policy: EmployeePolicy,
    @Inject(SourceReadsRepository) private readonly reads: SourceReadsRepository,
    @Inject(WhatIsHere) private readonly here: WhatIsHere,
    @Inject(Room) private readonly room: Room,
    @Inject(AccessStore) private readonly access: AccessStore,
    @Inject(EmployeeEligibility) private readonly eligibility: EmployeeEligibility,
    @Inject(EmployeeRepository) private readonly employees: EmployeeRepository,
    @Inject(OwnUseReader) private readonly own: OwnUseReader,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // One that is not kept yet.
  async ofNew(orbitId: string, employeeId: string, body: unknown): Promise<ResponsibilitySimulation> {
    const asked = accepted(checkSimulateResponsibility(body));
    const { document } = asked;
    if (document === null) throw invalid("document_required", "Send the document to try out: there is none kept yet.");
    return this.read(async () => this.of(orbitId, await this.views.employee(orbitId, employeeId), null, document, asked));
  }

  // One that is kept: as it is, or as it would be with this document, side by side.
  async ofKept(orbitId: string, id: string, body: unknown): Promise<ResponsibilitySimulation> {
    const asked = accepted(checkSimulateResponsibility(body));
    return this.read(async () => {
      const kept = await this.views.known(orbitId, id);
      return this.of(orbitId, await this.views.employee(orbitId, kept.employeeId), kept, asked.document ?? kept.document, asked);
    });
  }

  // (In a transaction of its own and never in somebody else's, where something could be written.)
  private read<T>(work: () => Promise<T>): Promise<T> {
    if (this.db.inTransaction()) throw new Error("A simulation reads in a transaction that can write nothing: it cannot be part of another.");
    return this.db.snapshot(work);
  }

  private async of(orbitId: string, e: EmployeeOfProfile, kept: Responsibility | null, d: ResponsibilityDocument, asked: SimulateResponsibilityRequest): Promise<ResponsibilitySimulation> {
    const never = this.starts.never({ problems: d === kept?.document ? kept.problems : [] }, e);
    if (never !== null) throw never;
    const now = this.clock.now().getTime();
    const really = (await this.standings.of(orbitId, e.id, now)) as Stand;
    const set = (await this.standings.asIf(orbitId, e.id, now, asked.as)) as Stand;
    const [here, begins, started] = [await this.here.of(orbitId, e), await this.policy.begins(orbitId, e), kept === null ? 0 : await this.views.started(orbitId, kept.id)];
    const watches = kept !== null && (kept.state === "enabled" || kept.state === "paused") && really.mode !== null;
    const w: World = {
      orbitId, e, s: { ...set, state: AT_WORK }, now, days: asked.days, kept, started, begins,
      places: watches ? ((await this.reads.of(orbitId, [kept.id])).get(kept.id) ?? []) : [], examples: await this.examples(orbitId, asked.examples),
    };
    const ran = await this.trying.run(w, d);
    const names: ResponsibilityNames = { employee: e.name, timezone: here.employee.timezone, of: namesOf(here) };
    const preview = await this.views.previewOf(orbitId, e, d, kept, asked.as);
    const access = await this.views.accessOf(orbitId, e, d, set.settings.mode);
    const things = shownOf(ran.things);
    return {
      employeeId: e.id, employeeName: e.name, responsibilityId: kept?.id ?? null, digest: preview.digest, asOf: new Date(now).toISOString(),
      ...totalsOf(ran),
      as: { mode: set.settings.mode, backgroundAllowed: set.settings.backgroundAllowed },
      assumed: [...(await this.assumed(orbitId, kept, preview.digest, now)), ...assumedOf(e, really, set)],
      now: await this.holds(w, set, d, ran),
      sources: ran.sources.map((s) => ({ ...s, name: sourceNamed(s.source, d, names) })),
      things, more: ran.things.length - things.length, examples: ran.examples,
      says: responsibilityInWords(d, names), preview, access, effects: effectsOf(access.actions, d, names),
      estimate: await this.estimate(w, d, ran), notes: notesOf(d, ran),
      compared: await this.compared(w, d, ran, names),
    };
  }

  // What a person made up, each with the repository they say it is in.
  private async examples(orbitId: string, of: SimulateResponsibilityRequest["examples"]): Promise<World["examples"]> {
    if (of.length === 0) return [];
    const catalog = new Map((await this.access.catalog(orbitId)).map((r) => [r.id, { id: r.id, fullName: r.fullName, project: r.source === "azure" ? r.project : null }]));
    const gone = of.flatMap((x) => (x.repositoryId === null || catalog.has(x.repositoryId) ? [] : [x.repositoryId]));
    if (gone.length > 0) throw unprocessable("repository_not_registered", "A repository of an example is not the company's, or is not any more: choose again.", { repositories: gone });
    return of.map((x) => ({ ...x, repository: x.repositoryId === null ? null : (catalog.get(x.repositoryId) ?? null) }));
  }

  // ---- what is taken for granted, and what holds it up ------------------------------------------------------------------------

  private async assumed(orbitId: string, kept: Responsibility | null, digest: string, now: number): Promise<Said[]> {
    if (kept === null) return [{ code: "not_kept", words: "It is not kept yet: this is what it would do once you kept it and switched it on." }];
    if (kept.state === "retired") return [{ code: "retired", words: "It is retired, and begins nothing any more: this is what it would do." }];
    if (kept.state !== "enabled" && kept.state !== "paused") return [{ code: "switched_off", words: "It is switched off: this is what it would do once you switched it on." }];
    const paused = kept.state === "paused" ? [{ code: "paused", words: "It is paused: this is what it would do once it went on." }] : [];
    if (digest !== kept.digest) return [...paused, { code: "no_grant", words: "You have not said yes to this: it would do so once you had." }];
    return covers(await this.responsibilities.authorization(orbitId, kept.id), kept.digest, now) ? paused : [...paused, { code: "no_grant", words: "Nobody's yes to what it says holds any more: this is what it would do once you said yes again." }];
  }

  // What holds its employee up at this moment, whatever was found: how they stand, what their limits and the company's leave, and
  // what they have in hand that goes first.
  private async holds(w: World, set: Stand, d: ResponsibilityDocument, ran: Tried): Promise<ResponsibilitySimulation["now"]> {
    const { orbitId, s, now, kept } = w;
    const as = (code: string, words: string, until: number | null): ResponsibilitySimulation["now"][number] => ({ code, words, until: until === null ? null : new Date(until).toISOString() });
    const { state, words, until } = set.state;
    const limited = await this.room.ofEmployee(orbitId, s, now);
    const own = kept === null ? null : await this.room.ofResponsibility(orbitId, s, { ...kept, document: d }, { approvalId: null }, now);
    const first = ran.standsAs === null ? [] : goesBefore(await this.room.inHand(orbitId, s), ran.standsAs);
    const before = first.length === 0 ? null : otherWorkFirst(first);
    return [
      ...(state === "on" ? [] : [{ code: state, words, until }]),
      ...[limited, own].flatMap((h) => (h === null ? [] : [as(h.reason.code, h.reason.words, h.until)])),
      ...(before === null ? [] : [as(before.code, before.words, null)]),
    ];
  }

  // ---- what is reckoned ----------------------------------------------------------------------------------------------------------

  private async estimate({ orbitId, e, s, now, kept }: World, d: ResponsibilityDocument, ran: Tried): Promise<SimulatedEstimate> {
    const el = await this.eligibility.of(orbitId, e.id, false);
    const its = el === null ? null : await this.employees.resources(orbitId, e.id, el.resourceRevision);
    const { limits, trigger } = d;
    const aDay = Math.min(limits.startsPerDay, s.settings.limits.dailyRuns);
    const first = worksFrom(s.settings, now);
    const [days, came, until] =
      ran.basis === "told" ? [ran.days ?? 0, ran.came, now]
        : ran.basis === "so" ? [1, ran.came, first === null ? now : dayEnds(s.settings.timezone, first)]
          : [AHEAD_DAYS, trigger.kind === "time" ? nextDues(trigger.rule, trigger.timezone, s.settings, now, TIMES).map((x) => x.at).filter((at) => at <= now + AHEAD_DAYS * DAY_MS) : [], now + AHEAD_DAYS * DAY_MS];
    return {
      days, ...reckoned(came, until, s.settings, aDay),
      most: { piecesADay: aDay, resultsAtOnce: limits.openResults, minutesAnAttempt: Math.min(limits.minutesPerAttempt, its?.timeoutMinutes ?? limits.minutesPerAttempt), minutesADay: s.settings.limits.dailyMinutes },
      attempt: its === null ? null : { cpuMillis: its.cpuMillis, memoryMiB: its.memoryMiB },
      readings: ran.things.filter((t) => t.asksAi).length, measured: kept === null ? null : await this.own.attempts(orbitId, kept.id),
    };
  }

  // ---- side by side ---------------------------------------------------------------------------------------------------------------

  private async compared(w: World, d: ResponsibilityDocument, ran: Tried, names: ResponsibilityNames): Promise<SimulatedComparison | null> {
    const { kept } = w;
    const parts = kept === null || kept.problems.length > 0 ? [] : changedParts(kept.document, d);
    if (kept === null || parts.length === 0) return null;
    const was = await this.trying.run(w, kept.document);
    const [before, after] = [kept.document, d].map((x) => new Map(responsibilityInWords(x, names).map((p) => [p.part, p.words])));
    const differs = differencesOf([...was.things, ...was.examples], [...ran.things, ...ran.examples], new Set([...was.unasked, ...ran.unasked].map(keyOf)));
    return { ...totalsOf(was), changes: parts.map((part) => ({ part, before: before?.get(part) ?? "", after: after?.get(part) ?? "" })), differs: differs.slice(0, LISTED), more: Math.max(0, differs.length - LISTED) };
  }
}

const totalsOf = ({ basis, days, things, unasked, sources, piece }: Tried): SimulatedCounts => ({
  basis, days, looked: things.length + unasked.length, counts: countsOf(things), unasked: unasked.length, unread: sources.filter((s) => s.failing !== null || s.missing !== null).length, piece,
});

const MODES = { observe: "only to observe", recommend: "to recommend", internal: "to work inside Orbit Web", governed_external: "to act outside Orbit Web as well" } as const;
const wordsOf = ({ mode, backgroundAllowed }: { mode: keyof typeof MODES; backgroundAllowed: boolean }): string => `${MODES[mode]}${mode === "internal" || mode === "governed_external" ? (backgroundAllowed ? ", and may begin without asking" : ", and asks before it begins") : ""}`;
function assumedOf(e: EmployeeOfProfile, really: Stand, set: Stand): Said[] {
  const [is, as] = [wordsOf(really.settings), wordsOf(set.settings)];
  return [
    ...(really.mode === null ? [{ code: "employee_off", words: `${e.name} begins nothing by itself now: its autonomy is off.` }] : []),
    ...(is === as ? [] : [{ code: "set_otherwise", words: `${e.name} is taken to be set ${as}. It is set ${is}.` }]),
  ];
}

function sourceNamed(source: string, d: ResponsibilityDocument, names: ResponsibilityNames): string {
  const s = d.sources.find((x) => nameOf(x) === source);
  return s?.kind === "event_source" ? (names.of[s.sourceId] ?? "An event source that is gone") : s?.kind === "today" ? "Your Orbit Today" : "Orbit Web";
}

// What of it reaches outside Orbit Web, in the mode its employee is taken to be in, and as far as the policy lets it.
function effectsOf(actions: ResponsibilitySimulation["access"]["actions"], { resources: r }: ResponsibilityDocument, names: ResponsibilityNames): SimulatedEffect[] {
  const named = (ids: readonly string[]): string => ids.map((x) => names.of[x] ?? x).join(", ");
  return actions.filter((a) => a.external && a.inMode && a.policy !== "deny").map(({ action, policy }) => {
    const where = named(action === "connector.write" ? r.repositories : action === "email.send" ? r.recipients.filter((x) => x.includes("@")) : r.recipients.filter((x) => x.startsWith("teams:")));
    return { action, asksFirst: policy === "require_approval", words: `It may ${RESPONSIBILITY_ACTION_TEXT[action]}${where === "" ? "" : `: ${where}`}.` };
  });
}

// What nobody knows before the work begins.
function notesOf(d: ResponsibilityDocument, ran: Tried): string[] {
  const has = (kind: string): boolean => d.sources.some((s) => s.kind === kind);
  const checks = ran.things.some((t) => t.workType === "check");
  return [
    ...(ran.basis === "told" && has("event_source") ? ["Nobody heard of what happened before an event source was set up, or while it was paused: that is not among these."] : []),
    ...(ran.basis === "told" && has("today") ? ["Of your Orbit Today, only what is still yours on it is among these."] : []),
    ...(d.actions.includes("repository.read") && d.resources.repositories.length > 0 ? ["Whether GitHub and Azure DevOps give it a copy of its repositories is asked when its work begins."] : []),
    ...(checks ? ["Why a check failed is asked where it ran when work on it begins. The same failure again, after everything that was done about it, would be put before you then."] : []),
    ...(ran.things.some((t) => t.asksAi) ? ["Its employee's AI is asked what some of these are before work on them begins. It may find that there is nothing to do, or that you have to be asked."] : []),
  ];
}
