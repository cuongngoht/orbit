// THE RUNS OF A COMPANY BEING DELETED (0.9.1, ADR 0068; Execution): every attempt of its employees and every answer of its
// CEO ends before anything of theirs is removed. They are asked on every look until none is left, so one that began while
// the first look was under way is asked by the next; and from the first on their tokens open nothing. A run is over here
// once its sandbox is verified gone and what it reserved went back (the worker's word), never because it was asked.
import { Inject, Injectable } from "@nestjs/common";
import { Db } from "../../../infra/db/db.js";
import { RunBindingStore } from "../../../infra/governance/stores.js";
import { ConversationRunRepository } from "../infrastructure/conversation-runs.repository.js";
import { RunRepository } from "../infrastructure/runs.repository.js";
import { WorkerSignals } from "./worker-signals.js";

// Why each ended, as its row keeps it. (To the worker any reason it does not know is a cancel.)
const WHY = "its company is being deleted";

const some = (n: number, one: string, more: string): string => (n === 1 ? `1 ${one}` : `${n} ${more}`);

@Injectable()
export class CompanyStop {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(RunBindingStore) private readonly bindings: RunBindingStore,
    @Inject(RunRepository) private readonly runs: RunRepository,
    @Inject(ConversationRunRepository) private readonly answers: ConversationRunRepository,
    @Inject(WorkerSignals) private readonly signals: WorkerSignals,
  ) {}

  async ask(orbitId: string): Promise<void> {
    await this.bindings.endCompanys(orbitId, new Date().toISOString());
    const asked = [await this.runs.endAll(orbitId, WHY), await this.answers.endAll(orbitId, WHY)];
    if (asked.some(Boolean)) this.signals.kick();
  }

  // What of them is not over yet, in words; null once nothing is.
  async left(orbitId: string): Promise<string | null> {
    const r = await this.db.one(
      `SELECT (SELECT count(*) FROM workforce.runs WHERE account_id = $1 AND state = 'unknown') AS unknown,
              (SELECT count(*) FROM workforce.runs r WHERE r.account_id = $1 AND (r.state IN ('requested', 'waiting_for_resources', 'unschedulable', 'starting', 'running')
                 OR (r.state <> 'unknown' AND EXISTS (SELECT 1 FROM workforce.compute_reservations c WHERE c.account_id = r.account_id AND c.run_id = r.id AND c.released_at IS NULL)))) AS attempts,
              (SELECT count(*) FROM workforce.conversation_runs WHERE account_id = $1 AND (state IN ('requested', 'waiting', 'starting', 'running') OR (reserved_at IS NOT NULL AND released_at IS NULL))) AS answers`,
      [orbitId],
    );
    const [unknown, attempts, answers] = [Number(r?.unknown ?? 0), Number(r?.attempts ?? 0), Number(r?.answers ?? 0)];
    if (attempts > 0) return `${some(attempts, "employee's run is", "employees' runs are")} being stopped.`;
    if (answers > 0) return "The CEO's answer is being stopped.";
    return unknown === 0 ? null : `Orbit Web cannot tell whether ${some(unknown, "employee's run has", "employees' runs have")} stopped: what runs them does not answer. It keeps asking.`;
  }
}
