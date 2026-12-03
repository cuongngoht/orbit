// THE REQUESTS EXTERNAL SYSTEMS MADE (0.8.2): one row per request a service account made under a key of its own
// (Idempotency-Key) -- one per key, for ever -- with what it asked (its department, the template revision it was held to,
// a digest of its input), what the account's policy decided, and what became of it. The input itself is kept only while
// the request waits for the owner's approval (its mission keeps its own); nothing else here holds what was sent.
import { Inject, Injectable } from "@nestjs/common";
import type { EnterpriseRequestRecord, EnterpriseRequestState, TemplateInput } from "@orbit-web/contracts";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";

const s = (v: unknown): string => String(v);
const maybe = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

// The states a request holds its place in the limits by: its mission made, or waiting to be.
const COUNTED = "state IN ('accepted', 'awaiting_approval')";

export interface RequestRow {
  id: string;
  serviceAccountId: string;
  credentialId: string;
  idempotencyKey: string;
  requestDigest: string;
  departmentId: string;
  templateId: string;
  templateRevision: number;
  inputDigest: string;
  input: TemplateInput | null;
  externalRef: string | null;
  state: EnterpriseRequestState;
  missionId: string | null;
  approvalId: string | null;
  decisionId: string | null;
  reasonCode: string | null;
  reason: string | null;
  createdAt: string;
  updatedAt: string;
}

export type NewRequest = Omit<RequestRow, "updatedAt">;

// What a request settles to: its mission made, or an end without one.
export type Settlement = { state: "accepted"; missionId: string } | { state: "refused" | "rejected" | "expired" | "failed"; reasonCode: string; reason: string; decisionId?: string | null };

// A service account's place in its limits now: its requests counted in the last hour and day, and its missions open now
// with those waiting to be made.
export interface Standing {
  lastHour: number;
  lastDay: number;
  open: number;
}

const rowOf = (r: Row): RequestRow => ({
  id: s(r.id),
  serviceAccountId: s(r.service_account_id),
  credentialId: s(r.credential_id),
  idempotencyKey: s(r.idempotency_key),
  requestDigest: s(r.request_digest),
  departmentId: s(r.department_id),
  templateId: s(r.template_id),
  templateRevision: Number(r.template_revision),
  inputDigest: s(r.input_digest),
  input: (r.input ?? null) as TemplateInput | null,
  externalRef: maybe(r.external_ref),
  state: s(r.state) as EnterpriseRequestState,
  missionId: maybe(r.mission_id),
  approvalId: maybe(r.approval_id),
  decisionId: maybe(r.decision_id),
  reasonCode: maybe(r.reason_code),
  reason: maybe(r.reason),
  createdAt: new Date(s(r.created_at)).toISOString(),
  updatedAt: new Date(s(r.updated_at)).toISOString(),
});

@Injectable()
export class EnterpriseRequestRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // The request a service account made under a key (taken to settle it, when asked).
  async byKey(orbitId: string, serviceAccountId: string, key: string): Promise<RequestRow | null> {
    const r = await this.db.one("SELECT * FROM enterprise.requests WHERE account_id = $1 AND service_account_id = $2 AND idempotency_key = $3", [orbitId, serviceAccountId, key]);
    return r === null ? null : rowOf(r);
  }

  // One request -- of one service account, when `serviceAccountId` is given (another's is as if it did not exist).
  async get(orbitId: string, id: string, serviceAccountId: string | null = null, lock: "update" | null = null): Promise<RequestRow | null> {
    const r = await this.db.one(`SELECT * FROM enterprise.requests WHERE account_id = $1 AND id = $2 AND ($3::uuid IS NULL OR service_account_id = $3::uuid)${lock === "update" ? " FOR UPDATE" : ""}`, [orbitId, id, serviceAccountId]);
    return r === null ? null : rowOf(r);
  }

  // The request waiting for an approval, taken to settle it.
  async byApproval(orbitId: string, approvalId: string): Promise<RequestRow | null> {
    const r = await this.db.one("SELECT * FROM enterprise.requests WHERE account_id = $1 AND approval_id = $2 FOR UPDATE", [orbitId, approvalId]);
    return r === null ? null : rowOf(r);
  }

  // The request that made a mission -- of one service account, when `serviceAccountId` is given.
  async byMission(orbitId: string, missionId: string, serviceAccountId: string | null = null): Promise<RequestRow | null> {
    const r = await this.db.one("SELECT * FROM enterprise.requests WHERE account_id = $1 AND mission_id = $2 AND ($3::uuid IS NULL OR service_account_id = $3::uuid)", [orbitId, missionId, serviceAccountId]);
    return r === null ? null : rowOf(r);
  }

  // The request of a service account that holds a reference: its mission made, or waiting to be (one reference, one
  // mission).
  async holdingRef(orbitId: string, serviceAccountId: string, externalRef: string): Promise<RequestRow | null> {
    const r = await this.db.one(`SELECT * FROM enterprise.requests WHERE account_id = $1 AND service_account_id = $2 AND external_ref = $3 AND ${COUNTED} ORDER BY created_at LIMIT 1`, [orbitId, serviceAccountId, externalRef]);
    return r === null ? null : rowOf(r);
  }

  async insert(orbitId: string, r: NewRequest): Promise<RequestRow> {
    const row = await this.db.one(
      `INSERT INTO enterprise.requests (id, account_id, service_account_id, credential_id, idempotency_key, request_digest, department_id, template_id, template_revision, input_digest, input, external_ref, state, mission_id, approval_id, decision_id, reason_code, reason, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13, $14, $15, $16, $17, $18, $19, $19) RETURNING *`,
      [r.id, orbitId, r.serviceAccountId, r.credentialId, r.idempotencyKey, r.requestDigest, r.departmentId, r.templateId, r.templateRevision, r.inputDigest, r.input === null ? null : jsonParam(r.input), r.externalRef, r.state, r.missionId, r.approvalId, r.decisionId, r.reasonCode, r.reason, r.createdAt],
    );
    return rowOf(row as Row);
  }

  // A request that waited settles once: its input goes (its mission keeps its own, or there is none).
  async settle(orbitId: string, id: string, to: Settlement, at: string): Promise<RequestRow | null> {
    const ended = to.state === "accepted" ? { missionId: to.missionId, reasonCode: null, reason: null, decisionId: null } : { missionId: null, reasonCode: to.reasonCode, reason: to.reason, decisionId: to.decisionId ?? null };
    const r = await this.db.one(
      `UPDATE enterprise.requests SET state = $3, mission_id = $4, reason_code = $5, reason = $6, decision_id = COALESCE($7, decision_id), input = NULL, updated_at = $8, version = version + 1
        WHERE account_id = $1 AND id = $2 AND state = 'awaiting_approval' RETURNING *`,
      [orbitId, id, to.state, ended.missionId, ended.reasonCode, ended.reason, ended.decisionId, at],
    );
    return r === null ? null : rowOf(r);
  }

  // Where a service account stands in its limits (read under its row's lock, so two requests at once are counted one
  // after the other).
  async standing(orbitId: string, serviceAccountId: string, now: string): Promise<Standing> {
    const r = await this.db.one(
      `SELECT count(*) FILTER (WHERE created_at > $3::timestamptz - interval '1 hour')::int AS hour, count(*)::int AS day
         FROM enterprise.requests
        WHERE account_id = $1 AND service_account_id = $2 AND ${COUNTED} AND created_at > $3::timestamptz - interval '1 day'`,
      [orbitId, serviceAccountId, now],
    );
    const open = await this.db.one(
      `SELECT (SELECT count(*) FROM workforce.missions WHERE account_id = $1 AND origin_kind = 'enterprise' AND origin_ref = $2::text AND state = 'open')
            + (SELECT count(*) FROM enterprise.requests WHERE account_id = $1 AND service_account_id = $2::uuid AND state = 'awaiting_approval') AS n`,
      [orbitId, serviceAccountId],
    );
    return { lastHour: Number(r?.hour ?? 0), lastDay: Number(r?.day ?? 0), open: Number(open?.n ?? 0) };
  }

  // Seconds until a window of `windowMs` holds fewer than `limit` counted requests again.
  async freesIn(orbitId: string, serviceAccountId: string, now: string, window: "hour" | "day", limit: number): Promise<number> {
    const windowMs = window === "hour" ? HOUR_MS : DAY_MS;
    const r = await this.db.one(
      `SELECT created_at FROM enterprise.requests
        WHERE account_id = $1 AND service_account_id = $2 AND ${COUNTED} AND created_at > $3::timestamptz - $4::interval
        ORDER BY created_at DESC OFFSET $5 LIMIT 1`,
      [orbitId, serviceAccountId, now, window === "hour" ? "1 hour" : "1 day", Math.max(0, limit - 1)],
    );
    if (r === null) return 1;
    // Never longer than the window itself (a clock that stepped back must not make a caller wait past it).
    return Math.min(windowMs / 1000, Math.max(1, Math.ceil((Date.parse(s(r.created_at)) + windowMs - Date.parse(now)) / 1000)));
  }

  // The owner's list: every service account's requests (or one's), newest first, a page at a time (`cursor`: the last
  // one of the page before, as `<created at>|<id>`).
  async page(orbitId: string, q: { serviceAccountId: string | null; cursor: { at: string; id: string } | null; limit: number }): Promise<(RequestRow & { serviceAccountName: string })[]> {
    const rows = await this.db.query(
      `SELECT r.*, a.name AS service_account_name FROM enterprise.requests r
         JOIN enterprise.service_accounts a ON a.account_id = r.account_id AND a.id = r.service_account_id
        WHERE r.account_id = $1 AND ($2::uuid IS NULL OR r.service_account_id = $2::uuid)
          AND ($3::timestamptz IS NULL OR (r.created_at, r.id) < ($3::timestamptz, $4::uuid))
        ORDER BY r.created_at DESC, r.id DESC
        LIMIT $5`,
      [orbitId, q.serviceAccountId, q.cursor?.at ?? null, q.cursor?.id ?? null, q.limit],
    );
    return rows.map((r) => ({ ...rowOf(r), serviceAccountName: s(r.service_account_name) }));
  }
}

// A request as the owner reads it.
export const recordOf = (r: RequestRow & { serviceAccountName: string }, view: Omit<EnterpriseRequestRecord, "serviceAccountId" | "serviceAccountName" | "approvalId">): EnterpriseRequestRecord => ({ ...view, serviceAccountId: r.serviceAccountId, serviceAccountName: r.serviceAccountName, approvalId: r.approvalId });
