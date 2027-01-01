// THE CEO PREPARES THE PLAN OF ITS OWNER'S DAY (Executive, application; 0.9.0, ADR 0067 F6). A run nobody watches: Orbit
// asked for it (day-planner.ts), the admission pass admitted it behind every review and every mission, and the CEO's AI is
// run as for an answer -- with no tool, in a sandbox of its own (toolless-runs.ts). No message is written for it, and none in
// the owner's name: what it is asked is Orbit's, and what comes of it is a plan, or the reason there is none.
//
// It is given what waits for the owner a moment before it starts, if that may be given to that AI then. Its words are read
// by the server (domain/day-plan.ts), and kept only while everything they stand on still holds: the CEO it was asked of is
// in office as they were, the owner still allows this AI, and every thing that was given may still be shown.
import { Inject, Injectable, Logger } from "@nestjs/common";
import type { CeoDayReceiver } from "@orbit-web/contracts";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Db } from "../../../infra/db/db.js";
import type { ConversationDispatch } from "../../execution/application/conversation-dispatch.port.js";
import { ConversationRunRepository, type ConversationRunRecord } from "../../execution/infrastructure/conversation-runs.repository.js";
import { OfficeGovernance, systemActor, type Actor } from "../../shared/application/commands.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { OrgReader } from "../../work/infrastructure/org.reader.js";
import { EmployeeEligibility } from "../../workforce/application/eligibility.js";
import { NO_LABELS, type ContextLabels } from "../domain/context.js";
import { dayContextOf, dayTaskLines } from "../domain/day-context.js";
import { dayPlanBlocks, readDayPlan, type DayPlanWords } from "../domain/day-plan.js";
import { dayOutcomeOf, NOT_NEEDED, type DayFailure } from "../domain/day.js";
import { DayRepository, type DayPlanAuthor, type DayPlanRecord } from "../infrastructure/day.repository.js";
import { executivePrompt, newNonce } from "../infrastructure/executive-prompt.js";
import { CeoInOffice } from "./ceo-in-office.js";
import { DayReading, EXECUTIVE_ACTOR, type DayGiven } from "./day-reading.js";
import { ExecutiveContext } from "./executive-context.js";
import { ExecutiveReports } from "./executive-reports.js";
import { NotStarted, stopReasonOf, ToollessRuns, type AtWork, type RunEnd, type ToollessErrand } from "./toolless-runs.js";
import { digestOf, personaOf } from "./turn-runner.js";

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// Why a run is asked to stop that waited past the end of the day it was for (conversation_runs.stop_requested).
export const DAY_OVER = "day_over";

// One plan on its way.
interface Preparing {
  run: ConversationRunRecord;
  plan: DayPlanRecord;
  author: DayPlanAuthor;
  // What each label the CEO was given names; and what of the owner's day it was given, by which AI.
  labels: ContextLabels;
  day: { receiver: CeoDayReceiver; given: DayGiven; digest: string } | null;
}

export const dayActor = (orbitId: string, period: string): Actor => systemActor(orbitId, EXECUTIVE_ACTOR, `executive:day:${period}`);

@Injectable()
export class DayPlanRunner implements ConversationDispatch {
  private readonly logger = new Logger("CeoDay");

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(ToollessRuns) private readonly toolless: ToollessRuns,
    @Inject(CeoInOffice) private readonly ceo: CeoInOffice,
    @Inject(ConversationRunRepository) private readonly runs: ConversationRunRepository,
    @Inject(DayRepository) private readonly days: DayRepository,
    @Inject(DayReading) private readonly reading: DayReading,
    @Inject(ExecutiveContext) private readonly context: ExecutiveContext,
    @Inject(ExecutiveReports) private readonly reports: ExecutiveReports,
    @Inject(OrgReader) private readonly org: OrgReader,
    @Inject(EmployeeEligibility) private readonly eligibility: EmployeeEligibility,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // ---- what the worker hands over (CONVERSATION_DISPATCH) -----------------------------------------------------------

  admitted(orbitId: string, runId: string): void {
    void this.drive(orbitId, runId).catch((err: unknown) => this.logger.warn(`The plan of run ${runId} ended in error: ${message(err)}`));
  }

  async held(orbitId: string, runId: string, outcome: { kind: "wait" | "unschedulable"; reason: string }): Promise<void> {
    if (outcome.kind === "unschedulable") return this.none(orbitId, runId, "unschedulable", outcome.reason);
    await this.outbox.touched(orbitId, ["today"]);
  }

  async interrupted(orbitId: string, runId: string, reason: string): Promise<void> {
    if (this.toolless.holds(runId)) return;
    await (reason === DAY_OVER ? this.none(orbitId, runId, "stopped", NOT_NEEDED.over) : this.none(orbitId, runId, stopReasonOf(reason), null));
  }

  // ---- one plan -----------------------------------------------------------------------------------------------------

  private async drive(orbitId: string, runId: string): Promise<void> {
    const run = await this.runs.get(orbitId, runId);
    const asked = await this.days.tryOfRun(orbitId, runId);
    const plan = asked === null ? null : await this.days.plan(orbitId, asked.planId);
    if (run !== null && plan !== null && asked?.endedAt === null && run.stopRequested === null) return this.toolless.run(run, this.errandOf({ run, plan, author: await this.authorOf(run), labels: NO_LABELS, day: null }));
    await this.toolless.letGo(orbitId, runId, "Its plan was not asked for any more, or was stopped before it started.");
    await this.interrupted(orbitId, runId, run?.stopRequested ?? "stopped");
  }

  private async authorOf({ orbitId, employeeId, requested }: ConversationRunRecord): Promise<DayPlanAuthor> {
    const name = (await this.eligibility.of(orbitId, employeeId, false))?.name ?? "The CEO";
    return { employeeId, name, appointmentId: requested.appointmentId ?? "", appointmentRevision: requested.appointmentRevision ?? 0 };
  }

  private errandOf(p: Preparing): ToollessErrand {
    const { orbitId, id } = p.run;
    return {
      ...this.ceo.asked(orbitId, p.author),
      askedBy: "ceo-day",
      place: p.plan.id,
      waits: (reason) => this.waits(orbitId, id, reason),
      prompt: (ceo) => this.promptOf(p, ceo),
      began: () => this.began(orbitId, id),
      // Nobody reads it while it is written: the plan is shown once it was read, or not at all.
      says: () => undefined,
      ended: (end) => this.ended(p, end),
      refused: (code, detail) => this.none(orbitId, id, code, detail),
      after: () => Promise.resolve(),
    };
  }

  private async waits(orbitId: string, runId: string, reason: string): Promise<void> {
    await this.db.tx(async () => {
      if (await this.runs.move(orbitId, runId, ["starting"], "starting", { waitingReason: reason })) await this.outbox.touched(orbitId, ["today"]);
    });
  }

  // What the CEO is asked, made now: the company as a question in CEO Chat would find it -- by what the owner's things are
  // about -- and those things. That they were given to it is written down before it is.
  private async promptOf(p: Preparing, ceo: AtWork): Promise<string> {
    const { orbitId, id } = p.run;
    const receiver: CeoDayReceiver = { runtime: ceo.runtime, connectionId: ceo.connectionId };
    const allowed = await this.reading.grant(orbitId, receiver, `executive:day:${p.plan.period}`);
    if (!allowed.ok) throw new NotStarted("withdrawn", allowed.message);
    const given = await this.reading.read(orbitId, allowed.settings);
    if (given.day !== p.plan.period || given.told.now >= given.told.ends) throw new NotStarted("stopped", NOT_NEEDED.over);
    if (given.told.things.length === 0) throw new NotStarted("stopped", NOT_NEEDED.nothing);
    const records = await this.reports.lines(orbitId);
    const { sections, labels } = await this.context.of(orbitId, given.told.things.map((t) => t.view.title));
    const today = dayContextOf({ ...given.told, missions: labels.missions });
    p.labels = { ...labels, work: today.labels };
    p.day = { receiver, given, digest: digestOf(today.lines) };
    await this.days.gave(orbitId, id, given.items);
    return executivePrompt({ persona: personaOf(ceo, records), records, history: [], asked: [], nonce: newNonce(), task: { tag: "day", lines: dayTaskLines(given.told, allowed.settings.language) }, context: { ...sections, today: today.lines } });
  }

  private async began(orbitId: string, runId: string): Promise<boolean> {
    return this.db.tx(async () => {
      const wanted = await this.days.began(orbitId, runId, this.at());
      await this.outbox.touched(orbitId, ["today"]);
      return wanted;
    });
  }

  // ---- its end --------------------------------------------------------------------------------------------------------

  private async ended(p: Preparing, end: RunEnd): Promise<void> {
    const { orbitId, id } = p.run;
    if (end.state !== "completed" || p.day === null) return this.none(orbitId, id, end.code ?? "cli_error", end.detail);
    const { last } = dayPlanBlocks(end.answer);
    const read = last === null ? { ok: false as const, why: "its answer held none" } : readDayPlan(last, p.labels);
    await (read.ok ? this.made(p, p.day, read.words) : this.none(orbitId, id, "unusable", `${read.why}.`));
  }

  // Kept, with what it was made from -- while the account's things are held, so that none of them goes before what was
  // written from it is there to go with it.
  private async made(p: Preparing, { given, digest, receiver }: NonNullable<Preparing["day"]>, words: DayPlanWords): Promise<void> {
    const { orbitId, id } = p.run;
    const actor = dayActor(orbitId, p.plan.period);
    await this.db.tx(async () => {
      await this.governance.holdChain(actor);
      await this.reading.hold(orbitId);
      const gone = await this.gone(p, receiver, given.items);
      if (gone !== null) return this.none(orbitId, id, gone, null);
      const at = this.at();
      if (!(await this.days.ended(orbitId, id, "made", null, null, at))) return;
      await this.days.write(orbitId, p.plan.id, { words, given: given.given, digest, givenItems: given.items, author: p.author, at });
      await this.governance.recorded(actor, "executive.day.made", "day_plan", p.plan.id, p.plan.version + 1, `${p.plan.period}: ${words.lines.length} of the ${given.given.waited} thing(s) that waited`);
      await this.outbox.touched(orbitId, ["today"]);
    });
  }

  // What it stands on that does not hold any more (null: all of it does).
  private async gone({ run: { orbitId }, author }: Preparing, receiver: CeoDayReceiver, items: readonly string[]): Promise<DayFailure | null> {
    const now = (await this.org.slot(orbitId, { kind: "ceo" }, false)).incumbent;
    if (now === null || now.appointmentId !== author.appointmentId || now.slotRevision !== author.appointmentRevision) return "ceo_changed";
    return (await this.reading.stands(orbitId, receiver, items)) && (await this.reading.planning(orbitId)) === null ? null : "withdrawn";
  }

  // No plan came of it: why is kept, and said on Orbit Today. The briefing stands.
  private async none(orbitId: string, runId: string, code: DayFailure, detail: string | null): Promise<void> {
    const asked = await this.days.tryOfRun(orbitId, runId);
    if (asked === null || asked.endedAt !== null) return;
    const actor = dayActor(orbitId, asked.day);
    const outcome = dayOutcomeOf(code);
    await this.db.tx(async () => {
      await this.governance.holdChain(actor);
      if (!(await this.days.ended(orbitId, runId, outcome, code, detail, this.at()))) return;
      await this.governance.recorded(actor, "executive.day.none", "day_plan", asked.planId, 1, `${asked.day}: ${outcome} (${code})`);
      await this.outbox.touched(orbitId, ["today"]);
    });
  }

  private readonly at = (): string => this.clock.now().toISOString();
}
