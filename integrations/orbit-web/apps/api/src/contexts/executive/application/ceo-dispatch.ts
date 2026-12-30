// WHOSE A RUN OF THE CEO IS (Executive, application; 0.9.0, ADR 0067 F6). Execution admits, holds and recovers every one of
// them the same way and hands it here; what it is for says who goes on with it: an answer in CEO Chat, or the plan of the
// owner's day.
import { Inject, Injectable, Logger } from "@nestjs/common";
import type { ConversationDispatch } from "../../execution/application/conversation-dispatch.port.js";
import { ConversationRunRepository } from "../../execution/infrastructure/conversation-runs.repository.js";
import { DayPlanRunner } from "./day-plan-runner.js";
import { TurnRunner } from "./turn-runner.js";

@Injectable()
export class CeoDispatch implements ConversationDispatch {
  private readonly logger = new Logger("CeoRuns");

  constructor(
    @Inject(ConversationRunRepository) private readonly runs: ConversationRunRepository,
    @Inject(TurnRunner) private readonly answers: TurnRunner,
    @Inject(DayPlanRunner) private readonly plans: DayPlanRunner,
  ) {}

  admitted(orbitId: string, runId: string): void {
    this.of(orbitId, runId)
      .then((whose) => whose.admitted(orbitId, runId))
      .catch((err: unknown) => this.logger.warn(`The CEO's run ${runId} could not be taken up: ${err instanceof Error ? err.message : String(err)}`));
  }

  async held(orbitId: string, runId: string, outcome: { kind: "wait" | "unschedulable"; reason: string }): Promise<void> {
    await (await this.of(orbitId, runId)).held(orbitId, runId, outcome);
  }

  async interrupted(orbitId: string, runId: string, reason: string): Promise<void> {
    await (await this.of(orbitId, runId)).interrupted(orbitId, runId, reason);
  }

  private async of(orbitId: string, runId: string): Promise<ConversationDispatch> {
    return (await this.runs.get(orbitId, runId))?.purpose === "day_plan" ? this.plans : this.answers;
  }
}
