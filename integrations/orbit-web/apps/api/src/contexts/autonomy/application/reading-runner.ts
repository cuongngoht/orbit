// AN EMPLOYEE'S AI, ASKED WHAT SOMETHING IS (0.9.1, ADR 0069): one bounded run with no tool (toolless-runs.ts), admitted after
// everything else that waits to start. Whether anybody still waits for its answer is asked again before it starts, and once
// more when its sandbox is there: an employee who was switched off meanwhile, a responsibility that changed, a thing that is
// over -- then nothing is asked. What it is given is put together then, and not before: the thing as it stands, its text as
// its employee may read it now, what else is open beside it, and who else works here.
//
// Its answer is read by rules (domain/reading.ts) and kept, and what waits is looked at again at once. With no answer, what
// waited says so: it is tried again a few times, later each time, and then a person is told. An AI that failed is asked
// nothing else until then -- and what had given up on it is taken up again once it answers.
import { Inject, Injectable, Logger } from "@nestjs/common";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Db } from "../../../infra/db/db.js";
import { redactSecrets } from "../../../infra/security/redact.js";
import type { GovernanceContext } from "../../../modules/auth/principal.js";
import type { ConversationDispatch } from "../../execution/application/conversation-dispatch.port.js";
import { ConversationRunRepository, type ConversationRunRecord } from "../../execution/infrastructure/conversation-runs.repository.js";
import { NotStarted, stopReasonOf, ToollessRuns, type AtWork, type RunEnd, type ToollessErrand } from "../../executive/application/toolless-runs.js";
import type { TurnFailure } from "../../executive/domain/conversation.js";
import { newNonce } from "../../executive/infrastructure/executive-prompt.js";
import { scriptOf } from "../../executive/infrastructure/executive-runtimes.js";
import { entered } from "../../shared/infrastructure/company-gate.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { EmployeeEligibility, type Eligibility } from "../../workforce/application/eligibility.js";
import { triedAgainAt } from "../domain/evaluation.js";
import type { Occurrence } from "../domain/occurrence.js";
import { NO_PLACE, NOT_READ, readAnswer, READING_MINUTES, type Labels, type NotRead } from "../domain/reading.js";
import { READING_SYSTEM_PROMPT, readingPrompt } from "../domain/reading-prompt.js";
import { TODAY } from "../domain/today-findings.js";
import { OccurrencesRepository } from "../infrastructure/occurrences.repository.js";
import { ReadingsRepository, type Reading } from "../infrastructure/readings.repository.js";
import { ResponsibilitiesRepository } from "../infrastructure/responsibilities.repository.js";
import { TodayFindings } from "../infrastructure/today-findings.repository.js";
import { readingKeyOf } from "./digest.js";
import { FindingText } from "./finding-text.js";
import { Judging, type Case } from "./judging.js";
import { Standings } from "./standings.js";

export const READING_SCRIPT = scriptOf("orbit-reading", "what it says of something found", "What something is that an employee's responsibility found: words only.", READING_SYSTEM_PROMPT);
// How much it is told of beside the thing itself.
const BESIDE = 20;
const COLLEAGUES = 60;
// Nobody waits to see what it says: how many minutes it waits for a sandbox itself -- its employee does nothing else
// meanwhile -- and when it asks for one again.
const PATIENCE = 1;
const NO_PLACE_MS = 5 * 60_000;

const iso = (ms: number): string => new Date(ms).toISOString();
const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// Why a run came to nothing, as what waited for it is told (`why` null: nobody waits for it any more, and nothing failed).
// (A word of CEO Chat's turns may mean something of its own here: `withdrawn`, that what it is about could not be read.)
const CAME_OF: Record<TurnFailure, { why: NotRead | null; words: string }> = {
  ceo_changed: { why: null, words: "Nobody waited for its answer any more." },
  stopped: { why: null, words: "Nobody waited for its answer any more." },
  ceo_unavailable: { why: "not_ready", words: "It cannot be asked as its employee is set up now." },
  runtime_unsupported: { why: "not_ready", words: "Its AI CLI cannot be held to answering without tools." },
  unschedulable: { why: "not_ready", words: "It cannot start as resources are configured." },
  connection_disconnected: { why: "not_ready", words: "Its AI connection was disconnected." },
  governance: { why: "not_allowed", words: "The account's policy did not let it be asked." },
  cli_error: { why: "away", words: "Its AI CLI failed." },
  tool_refused: { why: "away", words: "It tried to use a tool, which it is never given." },
  time_limit: { why: "away", words: `It took longer than ${READING_MINUTES} minutes.` },
  server_restart: { why: "away", words: "Orbit Web restarted while it was asked." },
  lost: { why: "away", words: "The process that asked it was lost." },
  withdrawn: { why: "no_text", words: "What is written in it could not be read." },
};
const WORDS = Object.fromEntries(Object.entries(CAME_OF).map(([code, { words }]) => [code, words])) as Record<TurnFailure, string>;

// One question on its way: what it is about as it stands now, and what it was told, once it was.
interface Asked {
  run: ConversationRunRecord;
  reading: Reading;
  c: Case | null;
  labels: Labels;
  given: string;
}

@Injectable()
export class ReadingRunner implements ConversationDispatch {
  private readonly logger = new Logger("ReadingRunner");

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(ToollessRuns) private readonly toolless: ToollessRuns,
    @Inject(ConversationRunRepository) private readonly runs: ConversationRunRepository,
    @Inject(ReadingsRepository) private readonly readings: ReadingsRepository,
    @Inject(OccurrencesRepository) private readonly occurrences: OccurrencesRepository,
    @Inject(ResponsibilitiesRepository) private readonly responsibilities: ResponsibilitiesRepository,
    @Inject(EmployeeEligibility) private readonly eligibility: EmployeeEligibility,
    @Inject(Standings) private readonly standings: Standings,
    @Inject(Judging) private readonly judging: Judging,
    @Inject(FindingText) private readonly texts: FindingText,
    @Inject(TodayFindings) private readonly today: TodayFindings,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // ---- what the worker hands over (CONVERSATION_DISPATCH) ------------------------------------------------------------

  admitted(orbitId: string, runId: string): void {
    void this.drive(orbitId, runId).catch((err: unknown) => this.logger.warn(`What was asked in run ${runId} ended in error: ${message(err)}`));
  }

  async held(orbitId: string, runId: string, outcome: { kind: "wait" | "unschedulable"; reason: string }): Promise<void> {
    if (outcome.kind === "unschedulable") await this.none(orbitId, runId, "unschedulable", outcome.reason);
  }

  async interrupted(orbitId: string, runId: string, reason: string): Promise<void> {
    if (!this.toolless.holds(runId)) await this.none(orbitId, runId, stopReasonOf(reason), null);
  }

  // ---- one question --------------------------------------------------------------------------------------------------

  private async drive(orbitId: string, runId: string): Promise<void> {
    const run = await this.runs.get(orbitId, runId);
    const reading = await this.readings.ofRun(orbitId, runId);
    if (run !== null && reading?.state === "asked" && run.stopRequested === null) return this.toolless.run(run, await this.errandOf({ run, reading, c: null, labels: { things: {}, people: {} }, given: "" }));
    await this.toolless.letGo(orbitId, runId, WORDS.stopped);
    await this.interrupted(orbitId, runId, run?.stopRequested ?? "stopped");
  }

  private async errandOf(a: Asked): Promise<ToollessErrand> {
    const { orbitId, id, employeeId } = a.run;
    return {
      who: { employeeId, name: (await this.eligibility.of(orbitId, employeeId, false))?.name ?? "The employee" },
      stands: () => this.stands(a),
      under: () => this.yesOf(a),
      script: READING_SCRIPT,
      minutes: READING_MINUTES,
      askedBy: "autonomy-reading",
      startedBy: `system:autonomy:${employeeId}`,
      place: a.reading.id,
      words: WORDS,
      waits: () => Promise.resolve(),
      unseen: { patience: PATIENCE, noPlace: () => this.noPlace(orbitId, id, employeeId) },
      prompt: (who, governance) => this.promptOf(a, who, governance),
      began: async () => (await this.readings.ofRun(orbitId, id))?.state === "asked",
      says: () => undefined,
      ended: (end) => this.ended(a, end),
      refused: (code, detail) => this.none(orbitId, id, code, detail),
      after: () => Promise.resolve(),
    };
  }

  // Somebody waits for its answer, to just this question, and its employee may work. (Asked of it anew it would be another
  // question, where the thing says something else now: that one is asked in its own turn.)
  private async stands(a: Asked): Promise<Eligibility> {
    const { orbitId, employeeId } = a.run;
    const waiting = (await this.readings.get(orbitId, a.reading.id))?.state === "asked" ? await this.occurrences.waitingFor(orbitId, a.reading.id) : [];
    a.c = await this.firstOf(orbitId, waiting, a.reading.key);
    if (a.c === null) throw new NotStarted("stopped");
    const el = await this.eligibility.of(orbitId, employeeId, false);
    if (el === null || !el.eligible) throw new NotStarted("ceo_unavailable", el?.reason ?? null);
    return el;
  }

  // What it is asked is part of looking after this, and it is held to the yes that is looked after by.
  private async yesOf(a: Asked): Promise<string> {
    const yes = await this.responsibilities.authorization(a.run.orbitId, (a.c as Case).r.id);
    if (yes === null) throw new NotStarted("stopped");
    return yes.id;
  }

  private async firstOf(orbitId: string, waiting: readonly Occurrence[], key: string): Promise<Case | null> {
    for (const o of waiting) {
      const c = await this.judging.ready(orbitId, o.id);
      if (c !== null && readingKeyOf(c.r.document, c.o) === key) return c;
    }
    return null;
  }

  // What it is asked, made now -- and, before it is, written down whose words of an owner's Orbit Today are in it.
  private async promptOf(a: Asked, who: AtWork, governance: GovernanceContext): Promise<string> {
    const { orbitId, id } = a.run;
    const c = a.c as Case;
    const text = await this.texts.of(governance, c);
    if ("failed" in text) throw new NotStarted("withdrawn", text.failed);
    const beside = await this.given(a, c, "given" in text);
    if (beside === null) throw new NotStarted("stopped");
    const colleagues = await this.readings.colleagues(orbitId, a.run.employeeId, COLLEAGUES);
    a.labels = { things: Object.fromEntries(beside.map((o, i) => [`S${i + 2}`, o.id])), people: Object.fromEntries(colleagues.map((e, i) => [`E${i + 1}`, e.id])) };
    a.given = readingPrompt({
      nonce: newNonce(), who, document: c.r.document, o: c.o, text,
      beside: beside.map(({ title, what, reference }, i) => ({ label: `S${i + 2}`, title, what, reference })),
      colleagues: colleagues.map(({ name, title, department }, i) => ({ label: `E${i + 1}`, name, title, department })),
    });
    this.logger.debug(`Run ${id} is asked about ${c.o.subject}`);
    return a.given;
  }

  // What else of its responsibility's is open, as far as it may be told (null: the thing itself may not be any more). What is
  // on its owner's Orbit Today is held while that is written down: nothing of it is let go of in between.
  private async given({ run: { orbitId, id } }: Asked, { o }: Case, withText: boolean): Promise<Occurrence[] | null> {
    return this.db.tx(async () => {
      const beside = await this.occurrences.beside(orbitId, o, BESIDE);
      const theirs = [o, ...beside].flatMap((x) => itemOf(x));
      const kept = await this.today.kept(orbitId, theirs);
      const told = beside.filter((x) => itemOf(x).every((i) => kept.has(i)));
      const ok = itemOf(o).every((i) => kept.has(i)) && (await this.readings.gave(orbitId, id, { withText, today: theirs.filter((i) => kept.has(i)) }));
      return ok ? told : null;
    });
  }

  // ---- its end ---------------------------------------------------------------------------------------------------------

  private async ended(a: Asked, end: RunEnd): Promise<void> {
    const { orbitId, id, employeeId } = a.run;
    if (end.state !== "completed") return this.none(orbitId, id, end.code ?? "cli_error", end.detail);
    const read = readAnswer(redactSecrets(end.answer), a.labels, a.given);
    if (!read.ok) return this.noAnswer(orbitId, id, "unusable", `${read.why}.`);
    const at = iso(this.clock.now().getTime());
    await this.db.tx(async () => {
      if (!(await entered(this.db, orbitId))) return;
      // (What was found is held before its reading, like everywhere.)
      await this.occurrences.wake(orbitId, { employeeId }, ["READY"], at);
      await this.occurrences.wake(orbitId, { employeeId, reason: "not_read" }, ["BLOCKED"], at, true);
      if (await this.readings.answered(orbitId, id, read, at)) await this.outbox.touched(orbitId, ["autonomy"]);
    });
  }

  // There was no sandbox for it: that is nobody's failure, and nothing found is the worse for it. Its AI is asked nothing for a
  // while; what its employee has ready that needs no answer goes on.
  private async noPlace(orbitId: string, runId: string, employeeId: string): Promise<void> {
    const now = this.clock.now().getTime();
    await this.db.tx(async () => {
      if (!(await entered(this.db, orbitId))) return;
      await this.occurrences.wake(orbitId, { employeeId }, ["READY"], iso(now));
      if (await this.readings.failed(orbitId, runId, { code: NO_PLACE, words: "Every sandbox its AI could be asked in was in use.", retryAt: iso(now + NO_PLACE_MS) }, iso(now))) await this.outbox.touched(orbitId, ["autonomy"]);
    });
  }

  private none(orbitId: string, runId: string, code: TurnFailure, detail: string | null): Promise<void> {
    const { why, words } = CAME_OF[code];
    return this.noAnswer(orbitId, runId, why, detail === null ? words : `${words} ${detail}`);
  }

  // There is no answer: what waited for it says why, and when it is tried again. (`why` null: nobody waited for it. What is
  // ready is looked at again, and asks anew what it has to.)
  private async noAnswer(orbitId: string, runId: string, why: NotRead | null, words: string): Promise<void> {
    const reading = await this.readings.ofRun(orbitId, runId);
    if (reading?.state !== "asked") return;
    const now = this.clock.now().getTime();
    await this.db.tx(async () => {
      const s = (await entered(this.db, orbitId)) ? await this.standings.of(orbitId, reading.employeeId, now, true) : null;
      if (s === null) return;
      const waiting = await this.occurrences.waitingFor(orbitId, reading.id, true);
      const ended = why === null ? await this.readings.letGo(orbitId, runId, iso(now)) : await this.said(orbitId, reading, waiting, { why, words, tries: s.settings.limits.retryAttempts }, now);
      if (!ended) return;
      await this.occurrences.wake(orbitId, { employeeId: reading.employeeId }, ["READY"], iso(now));
      await this.outbox.touched(orbitId, ["autonomy"]);
    });
  }

  // Each that waited is tried again in its own time, later every time. An AI that failed is asked about nothing else before
  // the first of them is.
  private async said(orbitId: string, reading: Reading, waiting: readonly Occurrence[], { why, words, tries }: { why: NotRead; words: string; tries: number }, now: number): Promise<boolean> {
    const { failure, reason, again } = NOT_READ[why];
    const due = waiting.map((o) => ({ o, at: again ? triedAgainAt(o.failures, tries, o.id, now) : null }));
    const first = why === "away" ? Math.min(...due.map(({ at }) => at ?? Infinity)) : Infinity;
    if (!(await this.readings.failed(orbitId, reading.runId, { code: why, words, retryAt: first === Infinity ? null : iso(first) }, iso(now)))) return false;
    const why_ = { code: reason.code, words: `${reason.words} ${words}`.slice(0, 500) };
    for (const { o, at } of due) await this.occurrences.step(orbitId, o, "BLOCKED", "system", { reason: why_, failure, dueAt: at === null ? null : iso(at) }, iso(now), { by: { kind: "system", id: null }, evidence: { reading: reading.id, tries: reading.tries } });
    return true;
  }
}

// Which thing of its owner's Orbit Today it is (none: it was found elsewhere).
const itemOf = (o: Pick<Occurrence, "source" | "entry">): string[] => (o.source === TODAY && o.entry !== null ? [o.entry] : []);
