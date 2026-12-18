// FACTORY TRANSFERRED RECORDS ADAPTER (Factory context, application; ADR 0065 §6, ADR 0061 §9):
// Resolves accepted Company Records explicitly linked on a Software Work Order's frozen requirement revision into
// read-only GrantedHandoffInput entries staged into `/input/` for the Software Factory Engineer.
// Re-evaluates publication and classification LIVE on every call so restricting a record immediately revokes
// access via AttemptInputs.withdrawn().
import { Inject, Injectable } from "@nestjs/common";
import { Db } from "../../../infra/db/db.js";
import type { GrantedHandoffInput } from "../../execution/application/run-outcomes.port.js";
import type { FactoryTransferredRecordsPort } from "../../work/application/factory-transferred-records.port.js";
import { normalizeTransferredRecordIds, recordUnitKeyOf, selectUniqueTransferredRecords } from "../domain/transferred-records.js";

@Injectable()
export class FactoryTransferredRecordsAdapter implements FactoryTransferredRecordsPort {
  constructor(@Inject(Db) private readonly db: Db) {}

  async recordsForAssignment(orbitId: string, assignmentId: string): Promise<GrantedHandoffInput[]> {
    const order = await this.db.one(
      `SELECT rr.source_record_ids
         FROM factory.orders o
         JOIN factory.requirement_revisions rr
           ON rr.account_id = o.account_id AND rr.id = o.source_revision_id
        WHERE o.account_id = $1 AND o.root_assignment_id = $2`,
      [orbitId, assignmentId],
    );
    if (order === null) return [];
    const ids = normalizeTransferredRecordIds(order.source_record_ids);
    if (ids.length === 0) return [];

    const docs = await this.db.query(
      `SELECT id, scope, title, summary, handoff_id, assignment_id, handoff_revision, handoff_digest
         FROM records.documents
        WHERE account_id = $1
          AND id = ANY($2::uuid[])
          AND publication = 'published'
          AND classification <> 'restricted'`,
      [orbitId, ids],
    );
    if (docs.length === 0) return [];

    const uniqueDocs = selectUniqueTransferredRecords(
      ids,
      docs.map((d) => ({
        id: String(d.id),
        scope: String(d.scope ?? "department"),
        handoffId: String(d.handoff_id),
        assignmentId: String(d.assignment_id),
        title: String(d.title),
        summary: String(d.summary),
        handoffRevision: Number(d.handoff_revision),
        handoffDigest: String(d.handoff_digest),
      })),
    );
    const visibleIds = uniqueDocs.map((d) => d.id);
    const files = await this.db.query(
      `SELECT document_id, name, sha256
         FROM records.files
        WHERE account_id = $1 AND document_id = ANY($2::uuid[])
        ORDER BY name, id`,
      [orbitId, visibleIds],
    );
    const filesByDoc = new Map<string, { name: string; sha256: string }[]>();
    for (const f of files) {
      const docId = String(f.document_id);
      const list = filesByDoc.get(docId) ?? [];
      list.push({ name: String(f.name), sha256: String(f.sha256) });
      filesByDoc.set(docId, list);
    }

    const out: GrantedHandoffInput[] = [];
    for (const [idx, doc] of uniqueDocs.entries()) {
      out.push({
        handoffId: doc.handoffId,
        assignmentId: doc.assignmentId,
        unitKey: recordUnitKeyOf(idx, doc.title),
        revision: doc.handoffRevision,
        digest: doc.handoffDigest,
        summary: doc.summary,
        mode: "full",
        origin: "mission",
        ref: null,
        artifacts: filesByDoc.get(doc.id) ?? [],
      });
    }
    return out;
  }
}
