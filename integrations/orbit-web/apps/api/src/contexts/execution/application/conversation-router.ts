// WHOSE A CONVERSATION RUN IS (Execution, application; 0.9.1, ADR 0067, ADR 0069). Execution admits, holds and recovers every
// one of them the same way and hands it on; what it is for says who goes on with it -- an answer in CEO Chat, the plan of
// the owner's day, what something is that an employee's responsibility found. Whoever composes the module names one for
// each purpose there is.
import { Logger } from "@nestjs/common";
import type { ConversationPurpose } from "@orbit-web/contracts";
import type { ConversationRunRepository } from "../infrastructure/conversation-runs.repository.js";
import type { ConversationDispatch } from "./conversation-dispatch.port.js";

export class ConversationRouter implements ConversationDispatch {
  private readonly logger = new Logger("ConversationRuns");

  constructor(
    private readonly runs: Pick<ConversationRunRepository, "get">,
    private readonly whose: Readonly<Record<ConversationPurpose, ConversationDispatch>>,
  ) {}

  admitted(orbitId: string, runId: string): void {
    this.of(orbitId, runId)
      .then((whose) => whose?.admitted(orbitId, runId))
      .catch((err: unknown) => this.logger.warn(`The conversation run ${runId} could not be taken up: ${err instanceof Error ? err.message : String(err)}`));
  }

  async held(orbitId: string, runId: string, outcome: { kind: "wait" | "unschedulable"; reason: string }): Promise<void> {
    await (await this.of(orbitId, runId))?.held(orbitId, runId, outcome);
  }

  async interrupted(orbitId: string, runId: string, reason: string): Promise<void> {
    await (await this.of(orbitId, runId))?.interrupted(orbitId, runId, reason);
  }

  // (None: the run is gone, with its company.)
  private async of(orbitId: string, runId: string): Promise<ConversationDispatch | null> {
    const run = await this.runs.get(orbitId, runId);
    return run === null ? null : this.whose[run.purpose];
  }
}
