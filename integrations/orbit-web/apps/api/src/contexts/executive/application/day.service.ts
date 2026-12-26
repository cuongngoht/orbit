// THE OWNER'S DAY WITH THEIR CEO (Executive, application; 0.9.0, ADR 0067 F6): whether a plan can be prepared and what is in
// the way, the one that is being prepared, the newest of the day -- and what the owner does with it.
//
// A plan is ADVICE that was written at one moment and is read at another. So everything in it that is a fact is Orbit's own
// as it is now -- what each thing is, whether it still waits, which time is still free for it -- and the CEO's words stand
// beside that, for as long as everything they were written from may be shown. Taking a plan sets times aside in the
// owner's own day, all of them or none, and approves nothing else.
import { Inject, Injectable } from "@nestjs/common";
import { checkApplyCeoPlan, isWorkforceId, type ApplyCeoPlan, type CeoDayView, type CeoPlanEvidence, type CeoPlanLineView, type CeoPlanView, type TodayAgendaEntry, type TodayItemView } from "@orbit-web/contracts";
import { accepted } from "../../../common/errors.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Db } from "../../../infra/db/db.js";
import { EMPLOYEE_RUNNING } from "../../execution/application/admission.service.js";
import { ConversationRunRepository } from "../../execution/infrastructure/conversation-runs.repository.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, missing, stale, unprocessable } from "../../shared/domain.js";
import { TodayBoardService, type TodayList } from "../../today/application/board.service.js";
import { namedSource } from "../../today/application/briefings.service.js";
import { TodayPlanService } from "../../today/application/plan.service.js";
import { instantAt, localOf } from "../../today/domain/day.js";
import { itemIdOf } from "../../today/domain/entry.js";
import { agendaOf } from "../../today/domain/plan.js";
import { dayFailureWords, dayEnds, nextPlan, type DayFailure } from "../domain/day.js";
import { laidOut, slotOf } from "../domain/day-layout.js";
import { readWords, type DayPlanLine, type DayPlanWords } from "../domain/day-plan.js";
import { DayRepository, type DayPlanAuthor, type DayPlanGiven, type DayPlanRecord, type PlanNames } from "../infrastructure/day.repository.js";
import { DayGate, type DayStanding } from "./day-gate.js";
import { DayPlanner } from "./day-planner.js";

const RESOURCE = "today:ceo";
const PLAN = "The plan";
const STALE = "This plan changed since you read it: reload and try again.";

// A plan whose words are kept.
type WrittenPlan = DayPlanRecord & { words: DayPlanWords; given: DayPlanGiven; author: DayPlanAuthor; madeAt: string };
const isWritten = (p: DayPlanRecord | null): p is WrittenPlan => p !== null && p.words !== null && p.given !== null && p.author !== null && p.madeAt !== null;

@Injectable()
export class DayService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(DayRepository) private readonly days: DayRepository,
    @Inject(DayGate) private readonly gate: DayGate,
    @Inject(DayPlanner) private readonly planner: DayPlanner,
    @Inject(TodayBoardService) private readonly board: TodayBoardService,
    @Inject(TodayPlanService) private readonly times: TodayPlanService,
    @Inject(ConversationRunRepository) private readonly runs: ConversationRunRepository,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // ---- what is asked ------------------------------------------------------------------------------------------------------

  async day(actor: Actor): Promise<CeoDayView> {
    const orbitId = await this.reading(actor);
    return this.db.snapshot(async () => {
      const s = await this.gate.standing(orbitId);
      const shown = await this.days.shown(orbitId, s.day);
      const plan = isWritten(shown) ? await this.viewOf(orbitId, shown, await this.board.list(orbitId, s.now)) : null;
      return {
        day: s.day,
        timezone: s.preferences.timezone,
        chosen: s.settings !== null,
        readsToday: s.readsToday,
        plansDay: s.settings?.plansDay === true,
        ceo: s.duty.ok ? { employeeId: s.duty.ceo.employeeId, name: s.duty.ceo.name } : null,
        blocked: s.blocked,
        next: nextOf(s),
        preparing: await this.preparing(orbitId, s),
        failed: failedOf(s, await this.days.lastMade(orbitId, s.day)),
        plan,
        runs: { used: s.used, allowed: s.settings?.runsADay ?? 0 },
        asOf: new Date(s.now).toISOString(),
      };
    });
  }

  // One of them, wherever it is named: today's, an answer's in CEO Chat, an older day's.
  async plan(actor: Actor, id: string): Promise<CeoPlanView> {
    const orbitId = await this.reading(actor);
    return this.db.snapshot(async () => {
      const p = isWorkforceId(id) ? await this.days.plan(orbitId, id) : null;
      if (!isWritten(p)) throw missing(PLAN);
      return this.viewOf(orbitId, p, await this.board.list(orbitId, this.clock.now().getTime()));
    });
  }

  // One is prepared now, because the owner asks.
  async prepare(actor: Actor): Promise<CeoDayView> {
    assertPerson(actor, "asks their CEO to plan their day");
    await this.planner.ask(actor);
    return this.day(actor);
  }

  // The owner takes it, as they left it: which of its things, and when.
  async apply(actor: Actor, id: string, body: unknown, expected: number): Promise<CeoPlanView> {
    const { lines } = accepted(checkApplyCeoPlan(body));
    await this.times.setAside(actor, "executive.day.apply", subjectOf(id), async (list, now) => {
      const p = await this.toSettle(actor, id, expected);
      if (p.period !== list.moment.day || now >= dayEnds(list.preferences, p.period)) throw conflictWith("plan_over", "The day this plan was for is over.");
      heldTo(p, lines);
      await this.settled(actor, p, "applied", now, `${p.period}: ${lines.length} of ${p.words.lines.length} time(s) set aside`);
      return lines;
    });
    return this.plan(actor, id);
  }

  // Or sets it aside itself: nothing of their day changes.
  async dismiss(actor: Actor, id: string, expected: number): Promise<CeoPlanView> {
    await this.times.setAside(actor, "executive.day.dismiss", subjectOf(id), async (_, now) => {
      const p = await this.toSettle(actor, id, expected);
      await this.settled(actor, p, "dismissed", now, p.period);
      return [];
    });
    return this.plan(actor, id);
  }

  private async toSettle({ command: { orbitId } }: Actor, id: string, expected: number): Promise<WrittenPlan> {
    const p = isWorkforceId(id) ? await this.days.held(orbitId, id) : null;
    if (!isWritten(p)) throw missing(PLAN);
    if (p.version !== expected) throw stale(STALE);
    if (p.settled !== null) throw conflictWith("plan_settled", p.settled.how === "applied" ? "You took this plan already." : "You set this plan aside already.");
    return p;
  }

  private async settled(actor: Actor, p: WrittenPlan, how: "applied" | "dismissed", now: number, said: string): Promise<void> {
    const { orbitId, actor: by } = actor.command;
    await this.days.settle(orbitId, p.id, how, by, new Date(now).toISOString());
    await this.governance.recorded(actor, how === "applied" ? "executive.day.apply" : "executive.day.dismiss", "day_plan", p.id, p.version + 1, said);
  }

  private async reading(actor: Actor): Promise<string> {
    assertPerson(actor, "reads Orbit Today");
    await this.governance.authorizeRead(actor, "today.read", RESOURCE);
    return actor.command.orbitId;
  }

  // ---- the one on its way -----------------------------------------------------------------------------------------------------

  private async preparing(orbitId: string, { live, duty }: DayStanding): Promise<CeoDayView["preparing"]> {
    if (live === null) return null;
    const reason = (await this.runs.get(orbitId, live.runId))?.waitingReason ?? null;
    const waiting = reason === EMPLOYEE_RUNNING ? `${duty.ok ? duty.ceo.name : "Your CEO"} is at work on something else now: this is prepared once that ends.` : reason;
    return { askedAt: live.askedAt, running: live.beganAt !== null, waiting: live.beganAt !== null || waiting === "" ? null : waiting };
  }

  // ---- a plan, as it is read ----------------------------------------------------------------------------------------------------

  private async viewOf(orbitId: string, p: WrittenPlan, list: TodayList): Promise<CeoPlanView> {
    const { words, given } = p;
    const { timezone, now, day } = list.moment;
    const views = await this.board.views(orbitId, list, keysOf(p));
    // Its words speak of all that was given: they are shown while nothing of it has to be kept back.
    const shown = (await this.board.withheld(orbitId, p.givenItems, now)).size === 0;
    const names = await this.days.names(orbitId, {
      records: words.lines.flatMap((l) => l.evidence.flatMap((e) => (e.kind === "record" ? [e.id] : []))),
      missions: words.lines.flatMap((l) => l.evidence.flatMap((e) => (e.kind === "mission" ? [e.id] : []))),
      departments: words.lines.flatMap((l) => l.department?.id ?? []),
    });
    const open = p.settled === null && p.period === day && now < dayEnds(list.preferences, p.period);
    const said = (text: string): string => readWords(text, (n) => views.get(given.keys[n - 1] ?? "")?.title ?? null);
    const lines = words.lines.map((l) => lineOf(l, views, names, shown ? said(l.why) : null));
    return {
      id: p.id,
      period: p.period,
      timezone,
      author: { employeeId: p.author.employeeId, name: p.author.name },
      madeAt: p.madeAt,
      conversationId: p.conversationId,
      summary: shown ? said(words.summary) : null,
      unclear: shown ? words.unclear.map(said) : [],
      lines: open ? inTheDay(lines, words, list) : lines,
      busy: open ? othersOf(lines, list) : [],
      given: given.keys.length,
      waited: given.waited,
      withheld: given.withheld,
      sources: { ...given.sources, behind: given.sources.behind.map((s) => ({ ...s, ...namedSource(list, s.sourceId) })) },
      complete: given.complete,
      notes: shown ? words.notes : [],
      open,
      settled: p.settled,
      version: p.version,
      asOf: new Date(now).toISOString(),
    };
  }
}

const subjectOf = (id: string): string => `ceo-plan:${id}`;

const keysOf = ({ words, given }: WrittenPlan): string[] => [...new Set([...given.keys, ...words.lines.flatMap((l) => [l.key, ...l.evidence.flatMap((e) => (e.kind === "work" ? [e.id] : []))])])];

// What the owner takes is of this plan, and on its day.
function heldTo(p: WrittenPlan, lines: ApplyCeoPlan["lines"]): void {
  if (!lines.every((l) => p.words.lines.some((x) => x.key === l.key))) throw unprocessable("not_in_plan", "Something here is not in this plan: reload and try again.");
  if (!lines.every((l) => l.slot.day === p.period)) throw unprocessable("another_day", "A plan of the day sets times aside on that day: choose times of it.");
}

const titleOf = (e: DayPlanLine["evidence"][number], views: ReadonlyMap<string, TodayItemView>, names: PlanNames): string | null =>
  e.kind === "work" ? (views.get(e.id)?.title ?? null) : ((e.kind === "record" ? names.records : names.missions).get(e.id) ?? null);

// A line before its time is looked for: what it is about, as that is now.
function lineOf(l: DayPlanLine, views: ReadonlyMap<string, TodayItemView>, names: PlanNames, why: string | null): CeoPlanLineView {
  const item = views.get(l.key) ?? null;
  const department = l.department === null ? undefined : names.departments.get(l.department.id);
  const evidence = l.evidence.map((e): CeoPlanEvidence => ({ ...e, title: titleOf(e, views, names) }));
  return { key: l.key, item, why, minutes: l.minutes, department: l.department === null || department === undefined ? null : { id: l.department.id, name: department }, evidence, standing: standingOf(l.key, item), slot: null };
}

// One of Orbit's own that is not on the list any more is over; a thing at a provider that is not shown may not be.
function standingOf(key: string, item: TodayItemView | null): CeoPlanLineView["standing"] {
  if (item === null) return itemIdOf(key) === null ? "over" : "hidden";
  if (item.done !== null) return "over";
  return item.plan.slot === null ? "free" : "planned";
}

// Where the things that still have no time fit in what is left of the day -- or of the part of it that was planned -- around
// every time that is set aside already.
function inTheDay(lines: readonly CeoPlanLineView[], words: DayPlanWords, { moment, preferences, entries }: TodayList): CeoPlanLineView[] {
  const at = (time: string): number => instantAt(preferences.timezone, moment.day, time);
  const ends = dayEnds(preferences, moment.day);
  const day = { start: Math.max(moment.now, words.from === null ? 0 : at(words.from)), end: words.until === null ? ends : Math.min(ends, at(words.until)) };
  const busy = agendaOf(entries).map((s) => ({ start: Date.parse(s.start), end: Date.parse(s.end) }));
  const free = lines.filter((l) => l.standing === "free");
  const found = laidOut(free.map((l) => l.minutes), busy, day);
  const slots = new Map(free.map((l, i) => [l.key, found[i] ?? null]));
  return lines.map((l) => {
    const plan = l.item?.plan.slot ?? null;
    if (l.standing === "planned" && plan !== null) return { ...l, slot: slotOf(preferences.timezone, { start: Date.parse(plan.start), end: Date.parse(plan.end) }) };
    if (l.standing !== "free") return l;
    const slot = slots.get(l.key) ?? null;
    return slot === null ? { ...l, standing: "no_room" as const } : { ...l, slot: slotOf(preferences.timezone, slot) };
  });
}

// The times of that day which are set aside for something else.
function othersOf(lines: readonly CeoPlanLineView[], { moment, preferences, entries }: TodayList): TodayAgendaEntry[] {
  const ours = new Set(lines.map((l) => l.key));
  return agendaOf(entries).filter((a) => !ours.has(a.key) && localOf(preferences.timezone, Date.parse(a.start)).day === moment.day);
}

// The next the CEO prepares by itself.
function nextOf({ settings, preferences, now, briefing, day, last }: DayStanding): CeoDayView["next"] {
  if (settings === null) return null;
  const today = briefing !== null && briefing.period === day;
  const next = nextPlan(settings, preferences, now, briefing, today && last !== null && last.outcome !== "interrupted");
  return next === null ? null : { at: new Date(next.at).toISOString(), period: next.period };
}

// Why the last run brought none, unless one came since.
function failedOf({ last }: DayStanding, madeAt: string | null): CeoDayView["failed"] {
  if (last === null || last.endedAt === null || last.outcome === "made" || (madeAt !== null && madeAt > last.askedAt)) return null;
  return { code: last.code ?? "failed", message: dayFailureWords((last.code ?? "cli_error") as DayFailure, last.detail), at: last.endedAt };
}
