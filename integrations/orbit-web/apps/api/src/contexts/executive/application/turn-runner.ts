// THE CEO ANSWERS (Executive, application; ADR 0062): what a turn of CEO Chat asks of the CEO's AI once the admission pass
// admitted its run, and what becomes of what it says. HOW it runs -- everything checked again as it is now, a sandbox of
// its own, no tool, stopped where it must be -- is toolless-runs.ts's.
//
// What the CEO is asked is made a moment before its AI is: who it is, the company's records, what it decides on (0.8.2:
// executive-context.ts), what waits for the owner if they allow that (0.9.0: day-reading.ts), the conversation so far and
// the owner's words. The answer streams out as deltas, and is kept as the CEO's message. What it may hold beside its words
// -- a mission it proposes, a plan of the owner's day -- is read by the server (domain/proposal.ts, domain/day-plan.ts) and
// authorizes nothing. The turn's end is said on the conversation's stream, and the conversation's next answer starts.
//
// (0.9.0) WHAT WAS WRITTEN FROM THE OWNER'S DAY goes when that goes. So an answer is kept with the things it was written
// from, and only while every one of them may still be given; and an earlier answer is given to the CEO again only on the
// same condition.
import { Inject, Injectable, Logger } from "@nestjs/common";
import { EXECUTIVE_LIMITS, type CeoDayReceiver } from "@orbit-web/contracts";
import { createHash, randomUUID } from "node:crypto";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Db, type Row } from "../../../infra/db/db.js";
import { bounded } from "../../../infra/security/redact.js";
import { EMPLOYEE_RUNNING } from "../../execution/application/admission.service.js";
import type { ConversationDispatch } from "../../execution/application/conversation-dispatch.port.js";
import { ConversationRunRepository, type ConversationRunRecord } from "../../execution/infrastructure/conversation-runs.repository.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { NO_LABELS, type ContextLabels } from "../domain/context.js";
import { DAY_ANSWER_WITHHELD, DAY_NOT_GIVEN, dayContextOf, dayGivenLine, relabelled } from "../domain/day-context.js";
import { readDayPlan, type DayPlanWords } from "../domain/day-plan.js";
import { TURN_FAILURES, type TurnFailure } from "../domain/conversation.js";
import { readAnswer, type ReadAnswer } from "../domain/proposal.js";
import { DayRepository, type DayPlanMade, type KeptDaySettings } from "../infrastructure/day.repository.js";
import { executivePrompt, newNonce, type PromptMessage } from "../infrastructure/executive-prompt.js";
import { ExecutiveRepository, messageView, turnView, type TurnRecord } from "../infrastructure/executive.repository.js";
import { ExecutiveStream } from "../infrastructure/executive-stream.js";
import { CeoInOffice } from "./ceo-in-office.js";
import { DayReading, type DayGiven } from "./day-reading.js";
import { ExecutiveContext } from "./executive-context.js";
import { ExecutivePlans } from "./executive-plans.js";
import { ExecutiveReports } from "./executive-reports.js";
import { endStateOf, stopReasonOf, ToollessRuns, type AtWork, type RunEnd, type ToollessErrand } from "./toolless-runs.js";
import { TurnTasks, type AnswerBlocks } from "./turn-tasks.js";
import { ExecutiveTurns } from "./turns.js";

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const wordsOf = (code: TurnFailure, detail: string | null): string => (detail === null ? TURN_FAILURES[code] : `${TURN_FAILURES[code]} ${detail}`);
const itemsOf = (r: Row): string[] | null => (r.given_items === null || r.given_items === undefined ? null : (r.given_items as string[]));

// What of the owner's day a turn gave: by which AI, what of it, and a digest of its very lines.
interface GivenDay {
  receiver: CeoDayReceiver;
  settings: KeptDaySettings;
  day: DayGiven;
  lines: string[];
  digest: string;
}

// One answer on its way.
interface Answering {
  run: ConversationRunRecord;
  turn: TurnRecord;
  messageId: string;
  // What each label the CEO was given names (its answer is read through it).
  labels: ContextLabels;
  // What it was given of the owner's day; and every thing of it at a provider, those of the earlier answers it read among
  // them (null: nothing of it).
  day: GivenDay | null;
  given: string[] | null;
}

// What of a finished answer is kept.
interface Kept {
  said: ReadAnswer;
  completed: boolean;
  note: string | null;
  plan: DayPlanWords | null;
}

@Injectable()
export class TurnRunner implements ConversationDispatch {
  private readonly logger = new Logger("CeoChat");

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(ToollessRuns) private readonly toolless: ToollessRuns,
    @Inject(CeoInOffice) private readonly ceo: CeoInOffice,
    @Inject(ExecutiveRepository) private readonly repo: ExecutiveRepository,
    @Inject(ExecutiveStream) private readonly stream: ExecutiveStream,
    @Inject(ExecutiveTurns) private readonly turns: ExecutiveTurns,
    @Inject(ExecutiveReports) private readonly reports: ExecutiveReports,
    @Inject(ConversationRunRepository) private readonly runs: ConversationRunRepository,
    @Inject(TurnTasks) private readonly tasks: TurnTasks,
    @Inject(ExecutiveContext) private readonly context: ExecutiveContext,
    @Inject(ExecutivePlans) private readonly plans: ExecutivePlans,
    @Inject(DayReading) private readonly reading: DayReading,
    @Inject(DayRepository) private readonly days: DayRepository,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // ---- what the worker hands over (CONVERSATION_DISPATCH) -----------------------------------------------------------

  admitted(orbitId: string, runId: string): void {
    void this.drive(orbitId, runId).catch((err: unknown) => this.logger.warn(`The answer of run ${runId} ended in error: ${message(err)}`));
  }

  async held(orbitId: string, runId: string, outcome: { kind: "wait" | "unschedulable"; reason: string }): Promise<void> {
    const turn = await this.repo.turnOfRun(orbitId, runId);
    if (turn === null) return;
    if (outcome.kind === "unschedulable") {
      await this.db.tx(() => this.turns.end(turn, "failed", "unschedulable", outcome.reason));
      return this.turns.next(orbitId, turn.conversationId);
    }
    const reason = outcome.reason === EMPLOYEE_RUNNING ? await this.busyWith(turn) : outcome.reason;
    const waiting = await this.repo.updateTurn(orbitId, turn.id, ["waiting"], { waitingReason: reason === "" ? null : reason });
    if (waiting !== null) await this.stream.publish(orbitId, waiting.conversationId, "executive.turn.waiting", { turn: turnView(waiting) }, waiting.id);
  }

  // What the CEO is at now: an attempt of a mission, the plan of the owner's day, or (0.9.1) what it is asked about something
  // that one of its responsibilities found.
  private async busyWith({ orbitId, employeeId, authorName }: TurnRecord): Promise<string> {
    const purpose = (await this.runs.liveOfEmployee(orbitId, employeeId))?.purpose;
    if (purpose === "day_plan") return `${authorName} is preparing the plan of your day now: the answer starts once that is written.`;
    if (purpose === "triage") return `${authorName} is reading what one of its responsibilities found now: the answer starts once that is read.`;
    return `${authorName} is working on a mission run now: the answer starts once that run ends.`;
  }

  async interrupted(orbitId: string, runId: string, reason: string): Promise<void> {
    const turn = await this.repo.turnOfRun(orbitId, runId);
    if (turn === null || this.toolless.holds(runId)) return;
    const why = stopReasonOf(reason);
    await this.db.tx(() => this.turns.end(turn, endStateOf(why), why));
    await this.turns.next(orbitId, turn.conversationId);
  }

  // ---- one answer ---------------------------------------------------------------------------------------------------

  private async drive(orbitId: string, runId: string): Promise<void> {
    const run = await this.runs.get(orbitId, runId);
    const turn = await this.repo.turnOfRun(orbitId, runId);
    if (run !== null && turn !== null && turn.state === "waiting" && run.stopRequested === null) return this.toolless.run(run, this.errandOf({ run, turn, messageId: randomUUID(), labels: NO_LABELS, day: null, given: null }));
    await this.toolless.letGo(orbitId, runId, "Its answer was no longer waiting, or was stopped before it started.");
    if (turn === null || turn.state !== "waiting") return;
    await this.db.tx(() => this.turns.end(turn, "cancelled", "stopped"));
    await this.turns.next(orbitId, turn.conversationId);
  }

  private errandOf(a: Answering): ToollessErrand {
    const { orbitId, conversationId, employeeId, authorName, appointmentId, appointmentRevision } = a.turn;
    return {
      ...this.ceo.asked(orbitId, { employeeId, name: authorName, appointmentId, appointmentRevision }),
      askedBy: "ceo-chat",
      place: conversationId,
      waits: (reason) => this.held(orbitId, a.run.id, { kind: "wait", reason }),
      prompt: (ceo) => this.promptOf(a, ceo),
      began: (model) => this.began(a, model),
      says: (offset, text) => this.stream.emit(orbitId, conversationId, "executive.response.delta", { messageId: a.messageId, offset, text }, a.turn.id),
      ended: (end) => this.ended(a, end),
      refused: async (code, detail) => void (await this.db.tx(() => this.turns.end(a.turn, endStateOf(code), code, detail))),
      after: () => this.turns.next(orbitId, conversationId),
    };
  }

  // ---- what the CEO is asked ------------------------------------------------------------------------------------------

  // Every line the CEO is given is kept on the turn (what its answer stands on), with what each label names -- but of the
  // owner's day only how much of it there was: what is there is theirs to see for as long as Orbit Today may show it.
  private async promptOf(a: Answering, ceo: AtWork): Promise<string> {
    const { turn } = a;
    const { orbitId } = turn;
    const request = await this.repo.message(orbitId, turn.requestMessageId);
    const rows = await this.repo.history(orbitId, turn.conversationId, Number(request?.position ?? 0), EXECUTIVE_LIMITS.historyMessages + 10);
    const lastCeo = rows.map((r) => String(r.role)).lastIndexOf("ceo");
    const since = rows.slice(lastCeo + 1).filter((r) => r.role === "owner").map((r) => String(r.text));
    const asked = since.length > 0 ? since : [String(request?.text ?? "")];
    const records = await this.reports.lines(orbitId);
    const context = await this.context.of(orbitId, asked);
    const day = turn.kind === "answer" ? await this.dayOf(turn, ceo, context.labels.missions) : null;
    a.labels = { ...context.labels, work: day?.labels ?? {} };
    a.day = day?.given ?? null;
    const history = await this.historyOf(orbitId, rows.slice(Math.max(0, lastCeo + 1 - EXECUTIVE_LIMITS.historyMessages), lastCeo + 1), a);
    a.given = a.day === null ? null : [...new Set([...a.day.day.items, ...history.items])];
    const { sections: s } = context;
    const own = a.day === null ? [] : [dayGivenLine(a.day.day.told)];
    await this.repo.updateTurn(orbitId, turn.id, ["waiting"], { context: { records: [...records, ...s.records, ...s.missions, ...s.departments, ...s.repositories, ...s.capacity, ...own], labels: a.labels, given: a.given } });
    return executivePrompt({ persona: personaOf(ceo, records), records, history: history.messages, asked, nonce: newNonce(), task: await this.tasks.taskOf(turn), context: { ...s, today: day?.lines ?? null } });
  }

  // What waits for the owner, if this AI may be given it -- or why it is not.
  private async dayOf(turn: TurnRecord, ceo: AtWork, missions: ContextLabels["missions"]): Promise<{ lines: readonly string[]; labels: ContextLabels["work"]; given: GivenDay | null }> {
    const receiver: CeoDayReceiver = { runtime: ceo.runtime, connectionId: ceo.connectionId };
    const allowed = await this.reading.grant(turn.orbitId, receiver, `executive:turn:${turn.id}`);
    if (!allowed.ok) return { lines: [DAY_NOT_GIVEN[allowed.code]], labels: {}, given: null };
    const day = await this.reading.read(turn.orbitId, allowed.settings);
    const { lines, labels } = dayContextOf({ ...day.told, missions });
    return { lines, labels, given: { receiver, settings: allowed.settings, day, lines, digest: digestOf(lines) } };
  }

  // The conversation so far. An earlier answer that was written from the owner's day is given again only if every thing it
  // was written from may be given now, and calls each by the label it has now.
  private async historyOf(orbitId: string, rows: readonly Row[], a: Answering): Promise<{ messages: PromptMessage[]; items: string[] }> {
    const written = rows.filter((r) => itemsOf(r) !== null);
    const may = a.day === null ? new Set<string>() : await this.reading.givable(orbitId, a.day.settings, [...new Set(written.flatMap((r) => itemsOf(r) ?? []))]);
    const again = new Set(written.filter((r) => a.day !== null && r.emptied_at === null && (itemsOf(r) as string[]).every((id) => may.has(id))));
    return {
      messages: rows.map((r) => ({ role: String(r.role) as PromptMessage["role"], author: String(r.author_name), text: itemsOf(r) === null ? String(r.text) : again.has(r) ? relabelled(String(r.text), workOf(r), a.labels.work) : DAY_ANSWER_WITHHELD })),
      items: [...again].flatMap((r) => itemsOf(r) ?? []),
    };
  }

  // ---- while it answers, and its end ------------------------------------------------------------------------------------

  // Its turn says that it runs. Not wanted any more: a person stopped it while it was starting.
  private async began(a: Answering, model: string): Promise<boolean> {
    const turn = await this.repo.updateTurn(a.turn.orbitId, a.turn.id, ["waiting"], { state: "running", startedAt: new Date().toISOString(), waitingReason: null });
    if (turn === null) return false;
    a.turn = turn;
    await this.stream.publish(turn.orbitId, turn.conversationId, "executive.response.started", { turn: turnView(turn), messageId: a.messageId, authorName: turn.authorName, model }, turn.id);
    return true;
  }

  // The answer kept (with what it proposed) and the turn's end said, in one transaction. What it proposed is checked
  // before: that reads the company, never inside the end. Whether what it was given of the owner's day may still be used
  // is asked inside it, with the account's things held.
  private async ended(a: Answering, end: RunEnd): Promise<void> {
    const completed = end.state === "completed";
    const said = end.answer.trim().length === 0 || end.code === "withdrawn" ? null : await this.checked(a, readAnswer(end.answer, a.labels), completed);
    await this.db.tx(async () => {
      if (said === null || isNothing(said)) return this.unanswered(a, end.state === "interrupted" && end.code !== "withdrawn" ? "interrupted" : "failed", end.code ?? "cli_error", end.code === null ? "The CEO's AI CLI ended without an answer." : wordsOf(end.code, end.detail));
      if (!(await this.stands(a))) return this.unanswered(a, "failed", "withdrawn", TURN_FAILURES.withdrawn);
      await this.keep(a, end, this.keptOf(a, said, completed));
    });
  }

  private async stands(a: Answering): Promise<boolean> {
    if (a.day === null) return true;
    await this.reading.hold(a.turn.orbitId);
    return this.reading.stands(a.turn.orbitId, a.day.receiver, a.given ?? []);
  }

  // No answer is kept: the turn says why.
  private async unanswered(a: Answering, state: "failed" | "interrupted" | "cancelled", code: TurnFailure, detail: string): Promise<void> {
    const { turn } = a;
    const ended = await this.repo.updateTurn(turn.orbitId, turn.id, ["waiting", "running"], { state, code, detail, endedAt: new Date().toISOString() });
    if (ended !== null) await this.stream.publish(turn.orbitId, turn.conversationId, "executive.response.failed", { turn: turnView(ended) }, turn.id);
    await this.settle(turn, null, { completed: false, detail });
  }

  // What of the answer is kept beside its words, and what is said under it: a block only another kind of turn reads (a
  // staffing plan, a profile) is ignored, and so is a plan of the day that does not read.
  private keptOf(a: Answering, said: ReadAnswer, completed: boolean): Kept {
    const plan = completed && said.dayPlan !== null ? this.planOf(a, said.dayPlan) : null;
    const notes = [...(completed && said.note !== null ? [said.note] : []), ...(plan !== null && !plan.ok ? [plan.why] : []), ...this.tasks.ignored(a.turn, said)];
    return { said, completed, note: notes.length > 0 ? notes.join(" ") : null, plan: plan !== null && plan.ok ? plan.words : null };
  }

  private planOf(a: Answering, raw: string): { ok: true; words: DayPlanWords } | { ok: false; why: string } {
    if (a.day === null) return { ok: false, why: "The CEO wrote a plan of your day without having been given what waits for you, so it was not kept." };
    const read = readDayPlan(raw, a.labels);
    return read.ok ? read : { ok: false, why: `The CEO wrote a plan of your day that could not be used (${read.why}): ask for it again.` };
  }

  private async keep(a: Answering, end: RunEnd, k: Kept): Promise<void> {
    const { turn } = a;
    const { said, completed } = k;
    const { orbitId, conversationId } = turn;
    const at = new Date().toISOString();
    const planId = k.plan === null ? null : randomUUID();
    const text = said.text.length > 0 ? said.text : "(The CEO answered with what it was asked for, below.)";
    const row = await this.repo.addMessage({
      id: a.messageId,
      orbitId,
      conversationId,
      role: "ceo",
      authorName: turn.authorName,
      employeeId: turn.employeeId,
      appointmentId: turn.appointmentId,
      appointmentRevision: turn.appointmentRevision,
      text: bounded(text, EXECUTIVE_LIMITS.textLength * 4).text,
      partial: !completed,
      model: end.model,
      effort: end.effort,
      proposal: completed ? said.proposal : null,
      proposalNote: k.note,
      intent: completed ? { ...said.intent, dayPlan: planId } : null,
      turnId: turn.id,
      givenItems: a.given,
      at,
    });
    if (planId !== null && k.plan !== null && a.day !== null) await this.keepPlan(a, a.day, planId, k.plan);
    const ended = await this.repo.updateTurn(orbitId, turn.id, ["waiting", "running"], { state: end.state, responseMessageId: a.messageId, code: end.code, detail: end.code === null ? null : wordsOf(end.code, end.detail), endedAt: at });
    if (row !== null && ended !== null) await this.stream.publish(orbitId, conversationId, "executive.response.completed", { turn: turnView(ended), message: messageView(row, turn.appointmentId) }, turn.id);
    await this.settle(turn, said, { completed, detail: end.code === null ? null : (end.detail ?? TURN_FAILURES[end.code]) });
    if (planId !== null) await this.outbox.touched(orbitId, ["today"]);
  }

  // The plan of the day the answer wrote, beside it: Orbit Today shows it as the newest of its day.
  private async keepPlan(a: Answering, { day, digest }: GivenDay, id: string, words: DayPlanWords): Promise<void> {
    const { orbitId, employeeId, authorName: name, appointmentId, appointmentRevision } = a.turn;
    const made: DayPlanMade = { words, given: day.given, digest, givenItems: a.given ?? [], author: { employeeId, name, appointmentId, appointmentRevision }, at: this.clock.now().toISOString() };
    await this.days.ofAnswer(orbitId, { id, messageId: a.messageId, period: day.day, timezone: day.told.timezone }, made);
  }

  // (0.8.2) A mission the answer proposes, held to the company as it stands now (domain/plan.ts): what stands in the way of
  // giving it is said with it -- the owner gives it only once nothing does, and it is checked again then. Not read for an
  // answer that did not complete (its proposal is not kept). A check that could not be made is said, never fatal.
  private async checked(a: Answering, said: ReadAnswer, completed: boolean): Promise<ReadAnswer> {
    if (!completed || said.proposal === null) return said;
    try {
      return { ...said, intent: { ...said.intent, problems: await this.plans.problems(a.run.orbitId, said.intent, said.proposal) } };
    } catch (err) {
      this.logger.warn(`The plan of CEO answer ${a.run.id} was not checked: ${message(err)}`);
      return { ...said, intent: { ...said.intent, notes: [...said.intent.notes, "Whether this plan can be given now could not be checked: it is checked when you give it."] } };
    }
  }

  // What the turn asked beyond an answer (a hiring request's plan, a draft) is settled, in a savepoint of the turn's end:
  // what could not be settled never takes the turn's end with it.
  private async settle(turn: TurnRecord, blocks: AnswerBlocks | null, ended: { completed: boolean; detail: string | null }): Promise<void> {
    await this.db.tx(() => this.tasks.settled(turn, blocks, ended)).catch((err: unknown) => this.logger.error(`What CEO answer ${turn.id} was asked for was not settled: ${message(err)}`));
  }
}

export const digestOf = (lines: readonly string[]): string => createHash("sha256").update(lines.join("\n")).digest("hex");

// Who the CEO is, and of which company, as the first of the records says it.
export function personaOf(ceo: AtWork, records: readonly string[]): { name: string; title: string; company: string; duties: string; instructions: string } {
  const company = (records[0] ?? "Company: the company").replace(/^Company: /, "").replace(/ \(records as of .*\)$/, "");
  return { name: ceo.name, title: ceo.title, company, duties: ceo.duties, instructions: ceo.instructions };
}

const workOf = (r: Row): { label: string; key: string }[] => ((r.intent as { work?: { label: string; key: string }[] } | null)?.work ?? []);
const isNothing = (s: ReadAnswer): boolean => s.text.length === 0 && s.staffing === null && s.profile === null && s.dayPlan === null;
