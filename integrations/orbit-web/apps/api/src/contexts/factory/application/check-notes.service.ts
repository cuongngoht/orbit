// WHAT A PERSON NOTES OF A CHECK (Factory context, application; ADR 0067 F8): "that run was green", kept with the work order
// for whoever reads it. It is theirs to say and nobody's to believe: what a check came to counts only as Orbit Web read it
// at its provider (delivery-checks.service.ts), so no gate ever reads a note, and the database takes none that says it is
// trusted.
import { Inject, Injectable } from "@nestjs/common";
import { checkFactoryCheckNote, isWorkforceId, type FactoryCheckNoteView } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { accepted } from "../../../common/errors.js";
import { Db, type Row } from "../../../infra/db/db.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { missing } from "../../shared/domain.js";
import { FactoryRepository } from "../infrastructure/factory.repository.js";

const noteOf = (r: Row): FactoryCheckNoteView => ({
  id: String(r.id),
  repositoryRef: String(r.repository_ref),
  headSha: String(r.head_sha),
  workflowKey: String(r.workflow_key),
  workflowRevision: String(r.workflow_revision),
  runKey: String(r.run_key),
  attemptNo: Number(r.attempt_no),
  conclusion: String(r.conclusion) as FactoryCheckNoteView["conclusion"],
  observedAt: String(r.observed_at),
});

@Injectable()
export class CheckNotes {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(FactoryRepository) private readonly factory: FactoryRepository,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
  ) {}

  async noted(actor: Actor, orderId: string, body: unknown): Promise<FactoryCheckNoteView> {
    assertPerson(actor, "notes what a check came to");
    const n = accepted(checkFactoryCheckNote(body));
    const { orbitId } = actor.command;
    await this.assertOrder(orbitId, orderId);
    return this.governance.command(actor, "factory.check.note", orderId, async () => {
      await this.governance.authorize(actor, "factory.manage", orderId, { account: orbitId, order: orderId });
      const row = await this.db.one(
        `INSERT INTO factory.ci_receipts (id, account_id, order_id, repository_ref, head_sha, trusted_provider, workflow_key, workflow_revision, run_key, attempt_no, conclusion, trusted, rejection_reason, observed_at)
         VALUES ($1, $2, $3, $4, $5, 'person', $6, $7, $8, $9, $10, false, 'A person noted it: only what Orbit Web reads at its provider counts.', $11)
         ON CONFLICT (account_id, order_id, head_sha, workflow_key, run_key, attempt_no) DO UPDATE SET conclusion = excluded.conclusion, observed_at = excluded.observed_at
         RETURNING *`,
        [randomUUID(), orbitId, orderId, n.repositoryRef, n.headSha, n.workflowKey, n.workflowRevision, n.runKey, n.attemptNo, n.conclusion, new Date().toISOString()],
      );
      const note = noteOf(row as Row);
      await this.governance.recorded(actor, "factory.check.note", "factory_order", orderId, 1, `${n.workflowKey} ${n.runKey}.${n.attemptNo}: ${n.conclusion}`);
      return note;
    });
  }

  async ofOrder(orbitId: string, orderId: string): Promise<FactoryCheckNoteView[]> {
    await this.assertOrder(orbitId, orderId);
    return (await this.db.query("SELECT * FROM factory.ci_receipts WHERE account_id = $1 AND order_id = $2 ORDER BY observed_at DESC, attempt_no DESC", [orbitId, orderId])).map(noteOf);
  }

  private async assertOrder(orbitId: string, orderId: string): Promise<void> {
    if (!isWorkforceId(orderId) || (await this.factory.orderById(orbitId, orderId)) === null) throw missing("Software Work Order");
  }
}
