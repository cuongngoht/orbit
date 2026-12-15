// SOFTWARE FACTORY OPERATIONAL MEASUREMENTS (Factory context, application; ADR 0065 §23):
// Strictly tenant-scoped, redacted operational telemetry across Factory orders, reviews, resources, approvals,
// independent verification, bounded repairs, capability reuse, overdue UNKNOWN external effects, and record publication.
// NEVER infers developer quality from lines changed or commit counts, and NEVER reports unknown subscription spend as 0.
import { Inject, Injectable } from "@nestjs/common";
import { Db } from "../../../infra/db/db.js";

export interface FactoryOperationalMetricsView {
  readonly asOf: string;
  readonly ordersTotal: number;
  readonly ordersActive: number;
  readonly ordersDelivered: number;
  readonly queueWaitMsAvg: number | null;
  readonly queueWaitSamples: number;
  readonly reviewWaitMsAvg: number | null;
  readonly reviewWaitSamples: number;
  readonly resourceReleasesCount: number;
  readonly unsettledRunsCount: number;
  readonly staleApprovalsCount: number;
  readonly timeToFirstVerifiedCandidateMsAvg: number | null;
  readonly verifiedCandidateCount: number;
  readonly totalRepairCount: number;
  readonly avgRepairsPerOrder: number | null;
  readonly activeCapabilitiesCount: number;
  readonly adapterReuseCount: number;
  readonly overdueUnknownEffectsCount: number;
  readonly pendingHumanReconciliationsCount: number;
  readonly publicationFailuresCount: number;
  readonly subscriptionCost: "UNKNOWN";
}

const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Math.round(Number(v)));

@Injectable()
export class FactoryMetricsService {
  constructor(@Inject(Db) private readonly db: Db) {}

  async snapshot(orbitId: string, overdueMinutes = 15): Promise<FactoryOperationalMetricsView> {
    const asOf = new Date().toISOString();

    const ordersRow = await this.db.one(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE state IN ('AUTHORIZED', 'QUEUED', 'EXECUTING', 'BLOCKED'))::int AS active,
              COUNT(*) FILTER (WHERE state IN ('DELIVERED', 'VERIFIED', 'ACCEPTED'))::int AS delivered
         FROM factory.orders
        WHERE account_id = $1`,
      [orbitId],
    );

    // Queue wait time: order creation -> first checkpoint recorded
    const queueRow = await this.db.one(
      `SELECT AVG(EXTRACT(EPOCH FROM (first_cp - o.created_at)) * 1000) AS avg_ms,
              COUNT(*)::int AS samples
         FROM factory.orders o
         JOIN (
           SELECT account_id, order_id, MIN(created_at) AS first_cp
             FROM factory.checkpoints
            WHERE account_id = $1
            GROUP BY account_id, order_id
         ) c ON c.account_id = o.account_id AND c.order_id = o.id
        WHERE o.account_id = $1`,
      [orbitId],
    );

    // Review wait time: acceptance decisions on Factory missions
    const reviewRow = await this.db.one(
      `SELECT AVG(EXTRACT(EPOCH FROM (COALESCE(d.resolved_at, now()) - d.created_at)) * 1000) AS avg_ms,
              COUNT(*)::int AS samples
         FROM workforce.decisions d
         JOIN factory.orders o ON o.account_id = d.account_id AND o.mission_id = d.mission_id
        WHERE d.account_id = $1 AND d.kind = 'acceptance'`,
      [orbitId],
    );

    // Resource releases & unsettled runs on Factory assignments
    const runRow = await this.db.one(
      `SELECT COUNT(*) FILTER (WHERE r.state IN ('succeeded', 'failed', 'interrupted', 'cancelled'))::int AS released,
              COUNT(*) FILTER (WHERE r.state IN ('starting', 'running', 'unknown'))::int AS unsettled
         FROM workforce.runs r
         JOIN factory.orders o ON o.account_id = r.account_id AND o.root_assignment_id = r.assignment_id
        WHERE r.account_id = $1`,
      [orbitId],
    );

    // Stale approvals (superseded Factory proposals + expired Factory-related governance approvals)
    const staleRow = await this.db.one(
      `SELECT (
          (SELECT COUNT(*) FROM factory.external_proposals WHERE account_id = $1 AND state = 'superseded')
          + (SELECT COUNT(*) FROM governance.approvals WHERE account_id = $1 AND state = 'expired'
               AND action IN ('repository.pull_request', 'repository.merge', 'deployment.staging', 'deployment.production', 'deployment.rollback', 'database.external.write', 'database.production.migrate'))
        )::int AS stale_count`,
      [orbitId],
    );

    // Time to first verified candidate (order creation -> first PASS verification receipt)
    const verifyRow = await this.db.one(
      `SELECT AVG(EXTRACT(EPOCH FROM (first_pass - o.created_at)) * 1000) AS avg_ms,
              COUNT(*)::int AS samples
         FROM factory.orders o
         JOIN (
           SELECT account_id, order_id, MIN(verified_at) AS first_pass
             FROM factory.verification_receipts
            WHERE account_id = $1 AND verdict = 'PASS'
            GROUP BY account_id, order_id
         ) v ON v.account_id = o.account_id AND v.order_id = o.id
        WHERE o.account_id = $1`,
      [orbitId],
    );

    // Repair counts (max repair_count per order)
    const repairRow = await this.db.one(
      `SELECT COALESCE(SUM(max_rep), 0)::int AS total_repairs,
              AVG(max_rep) AS avg_repairs
         FROM (
           SELECT order_id, MAX(repair_count) AS max_rep
             FROM factory.checkpoints
            WHERE account_id = $1
            GROUP BY order_id
         ) r`,
      [orbitId],
    );

    // Capability / adapter reuse
    const capRow = await this.db.one(
      `SELECT COUNT(*) FILTER (WHERE state = 'active')::int AS active_caps,
              COALESCE(SUM(reuse_count), 0)::int AS reuse_total
         FROM factory.capabilities
        WHERE account_id = $1`,
      [orbitId],
    );

    // Overdue UNKNOWN external effects & pending human reconciliations
    const effectRow = await this.db.one(
      `SELECT COUNT(*) FILTER (WHERE state = 'unknown' AND updated_at <= now() - ($2::text || ' minutes')::interval)::int AS overdue_unknown,
              COUNT(*) FILTER (WHERE state = 'needs_human_reconciliation')::int AS pending_human
         FROM factory.dispatch_intents
        WHERE account_id = $1`,
      [orbitId, String(Math.max(0, overdueMinutes))],
    );

    // Publication failures on Factory mission company records
    const pubRow = await this.db.one(
      `SELECT COUNT(*)::int AS failed_pub
         FROM records.documents d
         JOIN factory.orders o ON o.account_id = d.account_id AND o.mission_id = d.mission_id
        WHERE d.account_id = $1 AND d.publication = 'failed'`,
      [orbitId],
    );

    return {
      asOf,
      ordersTotal: Number(ordersRow?.total ?? 0),
      ordersActive: Number(ordersRow?.active ?? 0),
      ordersDelivered: Number(ordersRow?.delivered ?? 0),
      queueWaitMsAvg: numOrNull(queueRow?.avg_ms),
      queueWaitSamples: Number(queueRow?.samples ?? 0),
      reviewWaitMsAvg: numOrNull(reviewRow?.avg_ms),
      reviewWaitSamples: Number(reviewRow?.samples ?? 0),
      resourceReleasesCount: Number(runRow?.released ?? 0),
      unsettledRunsCount: Number(runRow?.unsettled ?? 0),
      staleApprovalsCount: Number(staleRow?.stale_count ?? 0),
      timeToFirstVerifiedCandidateMsAvg: numOrNull(verifyRow?.avg_ms),
      verifiedCandidateCount: Number(verifyRow?.samples ?? 0),
      totalRepairCount: Number(repairRow?.total_repairs ?? 0),
      avgRepairsPerOrder: repairRow?.avg_repairs === null || repairRow?.avg_repairs === undefined ? null : Number(Number(repairRow.avg_repairs).toFixed(2)),
      activeCapabilitiesCount: Number(capRow?.active_caps ?? 0),
      adapterReuseCount: Number(capRow?.reuse_total ?? 0),
      overdueUnknownEffectsCount: Number(effectRow?.overdue_unknown ?? 0),
      pendingHumanReconciliationsCount: Number(effectRow?.pending_human ?? 0),
      publicationFailuresCount: Number(pubRow?.failed_pub ?? 0),
      subscriptionCost: "UNKNOWN",
    };
  }
}
