// AN EMPLOYEE'S AI, READING WHAT ITS OWNER WROTE IT IS TO LOOK AFTER (0.9.1, ADR 0069): one bounded run with no tool
// (toolless-runs.ts), like an answer in CEO Chat. Somebody waits for it, so it begins as soon as there is room -- beside what
// its employee is at: it is none of their work. What it is asked is put together the moment before: the words, what was made
// of them so far, what it is to change as that is now, and the names of what is here.
//
// What it says is kept as it said it, and nothing is made of it here: that happens whenever somebody looks at the draft
// (responsibility-drafts.service.ts). With no answer the draft says why, and what had come of earlier words is still there.
import { Inject, Injectable, Logger } from "@nestjs/common";
import { daysInWords, usualAutonomySettings } from "@orbit-web/contracts";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Db } from "../../../infra/db/db.js";
import { redactWritten } from "../../../infra/security/redact.js";
import type { ConversationDispatch } from "../../execution/application/conversation-dispatch.port.js";
import { ConversationRunRepository, type ConversationRunRecord } from "../../execution/infrastructure/conversation-runs.repository.js";
import { NotStarted, stopReasonOf, ToollessRuns, type AtWork, type RunEnd, type ToollessErrand } from "../../executive/application/toolless-runs.js";
import type { TurnFailure } from "../../executive/domain/conversation.js";
import { newNonce } from "../../executive/infrastructure/executive-prompt.js";
import { scriptOf } from "../../executive/infrastructure/executive-runtimes.js";
import { entered } from "../../shared/infrastructure/company-gate.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { dateIn, wallAt, weekday } from "../../work/domain/schedule.js";
import { EmployeeEligibility, type Eligibility } from "../../workforce/application/eligibility.js";
import { DRAFT_MINUTES, readDraft } from "../domain/draft-answer.js";
import { DRAFT_SYSTEM_PROMPT, draftPrompt } from "../domain/draft-prompt.js";
import { inWords, localDay } from "../domain/working-time.js";
import { DraftsRepository, type KeptDraft } from "../infrastructure/drafts.repository.js";
import { AutonomyProfilesRepository } from "../infrastructure/profiles.repository.js";
import { ResponsibilitiesRepository } from "../infrastructure/responsibilities.repository.js";
import { changeable } from "./draft-base.js";
import { WhatIsHere } from "./what-is-here.js";

export const DRAFT_SCRIPT = scriptOf("orbit-draft", "what it makes of what somebody wrote", "What somebody's words say an employee is to look after: words only.", DRAFT_SYSTEM_PROMPT);

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// Why nothing came of what was said, as the person who said it reads it (`code` null: nobody waited for it any more).
// (A word of CEO Chat's turns may mean something of its own here: `withdrawn`, that what it was to change is gone.)
//   not_ready    it cannot be asked as its employee is set up now
//   not_allowed  the account's policy does not let it be asked
//   away         it did not answer: said again, it may
//   gone         what it was to change is not there any more
//   unusable     it answered something else than it was asked for
const CAME_OF: Record<TurnFailure, { code: "not_ready" | "not_allowed" | "away" | "gone" | null; words: string }> = {
  ceo_changed: { code: null, words: "Nobody waited for its answer any more." },
  stopped: { code: null, words: "Nobody waited for its answer any more." },
  ceo_unavailable: { code: "not_ready", words: "Its AI cannot be asked as it is set up now." },
  runtime_unsupported: { code: "not_ready", words: "Its AI CLI cannot be held to answering without tools." },
  unschedulable: { code: "not_ready", words: "Its AI cannot start as resources are configured." },
  connection_disconnected: { code: "not_ready", words: "Its AI connection was disconnected." },
  governance: { code: "not_allowed", words: "The account's policy did not let its AI be asked." },
  cli_error: { code: "away", words: "Its AI CLI failed." },
  tool_refused: { code: "away", words: "Its AI tried to use a tool, which it is never given." },
  time_limit: { code: "away", words: `Its AI took longer than ${DRAFT_MINUTES} minutes.` },
  server_restart: { code: "away", words: "Orbit Web restarted while its AI was asked." },
  lost: { code: "away", words: "The process that asked its AI was lost." },
  withdrawn: { code: "gone", words: "What it was to change is not there any more, or is somebody else's now." },
};
const WORDS = Object.fromEntries(Object.entries(CAME_OF).map(([code, { words }]) => [code, words])) as Record<TurnFailure, string>;
// The run ended, and whoever ran it was cut off before it could say so.
export const LOST = { code: "away", words: WORDS.lost } as const;

@Injectable()
export class DraftRunner implements ConversationDispatch {
  private readonly logger = new Logger("DraftRunner");

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(ToollessRuns) private readonly toolless: ToollessRuns,
    @Inject(ConversationRunRepository) private readonly runs: ConversationRunRepository,
    @Inject(DraftsRepository) private readonly drafts: DraftsRepository,
    @Inject(ResponsibilitiesRepository) private readonly responsibilities: ResponsibilitiesRepository,
    @Inject(AutonomyProfilesRepository) private readonly profiles: AutonomyProfilesRepository,
    @Inject(EmployeeEligibility) private readonly eligibility: EmployeeEligibility,
    @Inject(WhatIsHere) private readonly here: WhatIsHere,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // ---- what the worker hands over (CONVERSATION_DISPATCH) ------------------------------------------------------------

  admitted(orbitId: string, runId: string): void {
    void this.drive(orbitId, runId).catch((err: unknown) => this.logger.warn(`The draft of run ${runId} ended in error: ${message(err)}`));
  }

  // (What it waits for is said by its run.)
  async held(orbitId: string, runId: string, outcome: { kind: "wait" | "unschedulable"; reason: string }): Promise<void> {
    if (outcome.kind === "unschedulable") await this.none(orbitId, runId, "unschedulable", outcome.reason);
    else await this.outbox.touched(orbitId, ["autonomy"]);
  }

  async interrupted(orbitId: string, runId: string, reason: string): Promise<void> {
    if (!this.toolless.holds(runId)) await this.none(orbitId, runId, stopReasonOf(reason), null);
  }

  // ---- one draft ------------------------------------------------------------------------------------------------------

  private async drive(orbitId: string, runId: string): Promise<void> {
    const [run, d] = [await this.runs.get(orbitId, runId), await this.drafts.ofRun(orbitId, runId)];
    if (run !== null && d?.state === "asked" && run.stopRequested === null) return this.toolless.run(run, await this.errandOf(run, d));
    await this.toolless.letGo(orbitId, runId, WORDS.stopped);
    await this.interrupted(orbitId, runId, run?.stopRequested ?? "stopped");
  }

  private async errandOf(run: ConversationRunRecord, d: KeptDraft): Promise<ToollessErrand> {
    const { orbitId, id, employeeId } = run;
    return {
      who: { employeeId, name: (await this.eligibility.of(orbitId, employeeId, false))?.name ?? "The employee" },
      stands: () => this.stands(run),
      script: DRAFT_SCRIPT,
      minutes: DRAFT_MINUTES,
      askedBy: "autonomy-draft",
      startedBy: `owner:${orbitId}`,
      place: d.id,
      words: WORDS,
      waits: async (reason) => {
        await this.runs.move(orbitId, id, ["starting"], "starting", { waitingReason: reason });
        await this.outbox.touched(orbitId, ["autonomy"]);
      },
      prompt: (who) => this.promptOf(run, who),
      began: async () => (await this.drafts.ofRun(orbitId, id))?.state === "asked",
      says: () => undefined,
      ended: (end) => this.ended(run, end),
      refused: (code, detail) => this.none(orbitId, id, code, detail),
      after: () => Promise.resolve(),
    };
  }

  // Somebody waits for it still, and its employee may work.
  private async stands({ orbitId, id, employeeId }: ConversationRunRecord): Promise<Eligibility> {
    if ((await this.drafts.ofRun(orbitId, id))?.state !== "asked") throw new NotStarted("stopped");
    const el = await this.eligibility.of(orbitId, employeeId, false);
    if (el === null || !el.eligible) throw new NotStarted("ceo_unavailable", el?.reason ?? null);
    return el;
  }

  private async promptOf({ orbitId, id, employeeId }: ConversationRunRecord, who: AtWork): Promise<string> {
    const [d, e] = [await this.drafts.ofRun(orbitId, id), await this.profiles.employee(orbitId, employeeId)];
    if (d?.state !== "asked" || e === null) throw new NotStarted("stopped");
    const base = d.responsibilityId === null ? null : await this.responsibilities.get(orbitId, d.responsibilityId);
    if (d.responsibilityId !== null && !changeable(base, e.id)) throw new NotStarted("withdrawn");
    const [here, profile] = [await this.here.of(orbitId, e), await this.profiles.get(orbitId, e.id)];
    const now = this.clock.now().getTime();
    const { timezone } = here.employee;
    const { y, m, d: day } = dateIn(timezone, now);
    return draftPrompt({
      nonce: newNonce(), who, here, base: base?.document ?? null, rounds: d.said.map((r) => r.words), selected: d.said.at(-1)?.repositories ?? [], earlier: d.answer,
      today: { day: localDay(timezone, now), weekday: daysInWords([weekday(y, m, day)]), time: new Date(wallAt(timezone, now)).toISOString().slice(11, 16), timezone, works: inWords(profile?.settings ?? usualAutonomySettings(timezone)) },
    });
  }

  // ---- its end ---------------------------------------------------------------------------------------------------------

  private async ended({ orbitId, id }: ConversationRunRecord, end: RunEnd): Promise<void> {
    if (end.state !== "completed") return this.none(orbitId, id, end.code ?? "cli_error", end.detail);
    const read = readDraft(redactWritten(end.answer));
    await this.write(orbitId, (at) => (read.ok ? this.drafts.answered(orbitId, id, { answer: read.said, model: end.model }, at) : this.drafts.failed(orbitId, id, { code: "unusable", words: `Nothing could be made of what its AI said: ${read.why}. Say it again, or in other words.` }, at)));
  }

  private async none(orbitId: string, runId: string, why: TurnFailure, detail: string | null): Promise<void> {
    const { code, words } = CAME_OF[why];
    await this.write(orbitId, (at) => (code === null ? this.drafts.stopped(orbitId, runId, at) : this.drafts.failed(orbitId, runId, { code, words: detail === null ? words : `${words} ${detail}` }, at)));
  }

  private async write(orbitId: string, work: (at: string) => Promise<boolean>): Promise<void> {
    await this.db.tx(async () => {
      if ((await entered(this.db, orbitId)) && (await work(this.clock.now().toISOString()))) await this.outbox.touched(orbitId, ["autonomy"]);
    });
  }
}
