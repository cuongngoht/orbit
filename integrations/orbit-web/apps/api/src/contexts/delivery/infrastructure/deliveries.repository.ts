// DELIVERIES, AS THEY ARE KEPT (0.8.2): one row per delivery of an accepted result -- whom it goes to, by which route, to
// which revision of which destination, exactly what it sends (its bytes and their digest, held to each other by the
// database) and what became of it -- and one row per try of it. Every change of a delivery names the version it read, so
// two that read one row never both write it; a try is written BEFORE the receiver is asked (`SENDING`, its attempt
// `sending`), and only the job the row names (`send_job`) acts on it.
import { Inject, Injectable } from "@nestjs/common";
import type { DeliveredArtifact, DeliveryAttemptView, DeliveryRoute, DeliveryState, DeliveryView, DestinationKind, DestinationState, EmailConnectionState, MissionOriginKind } from "@orbit-web/contracts";
import { Db, type Row } from "../../../infra/db/db.js";
import type { DeliveryFacts } from "../domain/payload.js";

const s = (v: unknown): string => String(v);
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const maybe = (v: unknown): string | null => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : String(v));
const maybeNumber = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

export interface DeliveryRecord {
  id: string;
  missionId: string;
  missionTitle: string;
  handoffId: string;
  digest: string;
  route: DeliveryRoute;
  recipient: string;
  destinationId: string | null;
  destinationRevision: number | null;
  destinationName: string | null;
  payload: string | null;
  payloadDigest: string | null;
  state: DeliveryState;
  attempts: number;
  attemptLimit: number;
  receipt: string | null;
  detail: string | null;
  approvalId: string | null;
  decisionId: string | null;
  nextAttemptAt: string | null;
  sendingSince: string | null;
  messageId: string | null;
  sendJob: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}

// A delivery with its destination's name and its mission's title, as they are now.
const ROW = `SELECT d.*, x.name AS destination_name, m.title AS mission_title FROM delivery.deliveries d
  JOIN workforce.missions m ON m.account_id = d.account_id AND m.id = d.mission_id
  LEFT JOIN delivery.destinations x ON x.account_id = d.account_id AND x.id = d.destination_id`;

export const recordOf = (r: Row): DeliveryRecord => ({
  id: s(r.id),
  missionId: s(r.mission_id),
  missionTitle: s(r.mission_title),
  handoffId: s(r.handoff_id),
  digest: s(r.digest),
  route: s(r.route) as DeliveryRoute,
  recipient: s(r.recipient),
  destinationId: maybe(r.destination_id),
  destinationRevision: maybeNumber(r.destination_revision),
  destinationName: maybe(r.destination_name),
  payload: maybe(r.payload),
  payloadDigest: maybe(r.payload_digest),
  state: s(r.state) as DeliveryState,
  attempts: Number(r.attempts),
  attemptLimit: Number(r.attempt_limit),
  receipt: maybe(r.receipt),
  detail: maybe(r.detail),
  approvalId: maybe(r.approval_id),
  decisionId: maybe(r.decision_id),
  nextAttemptAt: maybe(r.next_attempt_at),
  sendingSince: maybe(r.sending_since),
  messageId: maybe(r.message_id),
  sendJob: maybe(r.send_job),
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
  version: Number(r.version),
});

export const viewOf = (d: DeliveryRecord): DeliveryView => ({
  id: d.id,
  missionId: d.missionId,
  missionTitle: d.missionTitle,
  handoffId: d.handoffId,
  digest: d.digest,
  route: d.route,
  recipient: d.recipient,
  destination: d.destinationId === null ? null : { id: d.destinationId, name: d.destinationName ?? "", kind: d.route as DestinationKind, revision: d.destinationRevision ?? 0 },
  payloadDigest: d.payloadDigest,
  state: d.state,
  attempts: d.attempts,
  receipt: d.receipt,
  detail: d.detail,
  approvalId: d.approvalId,
  nextAttemptAt: d.nextAttemptAt,
  createdAt: d.createdAt,
  updatedAt: d.updatedAt,
  version: d.version,
});

// What a new delivery holds (its times and version are the writer's).
export type NewDelivery = Pick<DeliveryRecord, "id" | "missionId" | "handoffId" | "digest" | "route" | "recipient" | "destinationId" | "destinationRevision" | "payload" | "payloadDigest" | "messageId"> & { idempotencyKey: string };

// What a change may set: whom it goes to and what it sends only when a person sends it again (to its destination as it
// is then); everything else as it goes.
export type DeliveryChange = Partial<
  Pick<DeliveryRecord, "state" | "attempts" | "attemptLimit" | "receipt" | "detail" | "approvalId" | "decisionId" | "nextAttemptAt" | "sendingSince" | "sendJob" | "recipient" | "destinationRevision" | "payload" | "payloadDigest" | "messageId">
>;

// A destination as a delivery to it stands on it: the destination as it is now (its state, the revision in force, its
// signing secrets SEALED) and the revision the delivery was decided for (where it delivers to, a webhook's address
// SEALED, an email destination's mailbox connection as it is now).
export interface DestinationStanding {
  name: string;
  state: DestinationState;
  currentRevision: number;
  kind: DestinationKind;
  // The revision the delivery names.
  revision: number;
  addresses: string[];
  recipients: string[];
  origin: string | null;
  internal: boolean;
  urlSealed: string | null;
  connectionId: string | null;
  connection: { mailbox: string; state: EmailConnectionState; canSend: boolean } | null;
  secretSealed: string | null;
  previousSecretSealed: string | null;
  previousSecretUntil: string | null;
}

// The column's own bounds, in characters (a pair of surrogates is never split).
function cut(v: string | null, max: number): string | null {
  if (v === null || v.length <= max) return v;
  const end = /[\uD800-\uDBFF]/.test(v.charAt(max - 2)) ? max - 2 : max - 1;
  return `${v.slice(0, end)}…`;
}

@Injectable()
export class DeliveryRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // A delivery once per key (false: one is already kept under it -- an acceptance delivered twice delivers once).
  async insert(orbitId: string, d: NewDelivery, at: string): Promise<boolean> {
    const row = await this.db.one(
      `INSERT INTO delivery.deliveries (id, account_id, mission_id, handoff_id, digest, route, recipient, destination_id, destination_revision, payload, payload_digest, message_id, state, attempts, idempotency_key, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'PENDING', 0, $13, $14, $14) ON CONFLICT (account_id, idempotency_key) DO NOTHING RETURNING id`,
      [d.id, orbitId, d.missionId, d.handoffId, d.digest, d.route, cut(d.recipient, 6000), d.destinationId, d.destinationRevision, d.payload, d.payloadDigest, d.messageId, d.idempotencyKey, at],
    );
    return row !== null;
  }

  async get(orbitId: string, id: string, lock = false): Promise<DeliveryRecord | null> {
    const r = await this.db.one(`${ROW} WHERE d.account_id = $1 AND d.id = $2${lock ? " FOR UPDATE OF d" : ""}`, [orbitId, id]);
    return r === null ? null : recordOf(r);
  }

  async byApproval(orbitId: string, approvalId: string, lock = false): Promise<DeliveryRecord | null> {
    const r = await this.db.one(`${ROW} WHERE d.account_id = $1 AND d.approval_id = $2${lock ? " FOR UPDATE OF d" : ""}`, [orbitId, approvalId]);
    return r === null ? null : recordOf(r);
  }

  // The change, only while the row is still as `read` read it (false: it changed meanwhile, and nothing is written).
  async write(orbitId: string, read: DeliveryRecord, change: DeliveryChange, at: string): Promise<boolean> {
    const n = { ...read, ...change };
    const done = await this.db.run(
      `UPDATE delivery.deliveries
          SET state = $4, attempts = $5, attempt_limit = $6, receipt = $7, detail = $8, approval_id = $9, decision_id = $10, next_attempt_at = $11, sending_since = $12,
              send_job = $13, recipient = $14, destination_revision = $15, payload = $16, payload_digest = $17, message_id = $18, updated_at = $19, version = version + 1
        WHERE account_id = $1 AND id = $2 AND version = $3`,
      [orbitId, read.id, read.version, n.state, n.attempts, n.attemptLimit, cut(n.receipt, 1000), cut(n.detail, 1000), n.approvalId, n.decisionId, n.nextAttemptAt, n.sendingSince, n.sendJob, cut(n.recipient, 6000), n.destinationRevision, n.payload, n.payloadDigest, n.messageId, at],
    );
    return done > 0;
  }

  async attemptStarted(orbitId: string, id: string, attempt: number, at: string): Promise<void> {
    await this.db.query("INSERT INTO delivery.attempts (account_id, delivery_id, attempt, state, started_at) VALUES ($1, $2, $3, 'sending', $4)", [orbitId, id, attempt, at]);
  }

  // How a try ended, written once (a try already ended stays as it ended).
  async attemptEnded(orbitId: string, id: string, attempt: number, end: { state: "succeeded" | "failed" | "unknown"; httpStatus: number | null; outcome: string }, at: string): Promise<void> {
    await this.db.query(
      "UPDATE delivery.attempts SET state = $4, ended_at = $5, http_status = $6, outcome = $7 WHERE account_id = $1 AND delivery_id = $2 AND attempt = $3 AND state = 'sending'",
      [orbitId, id, attempt, end.state, at, end.httpStatus, cut(end.outcome, 300)],
    );
  }

  // Its tries, the latest first (the last 50).
  async attempts(orbitId: string, id: string): Promise<DeliveryAttemptView[]> {
    const rows = await this.db.query("SELECT * FROM delivery.attempts WHERE account_id = $1 AND delivery_id = $2 ORDER BY attempt DESC LIMIT 50", [orbitId, id]);
    return rows.map((r) => ({ attempt: Number(r.attempt), state: s(r.state) as DeliveryAttemptView["state"], startedAt: iso(r.started_at), endedAt: maybe(r.ended_at), httpStatus: maybeNumber(r.http_status), outcome: maybe(r.outcome) }));
  }

  async ofMission(orbitId: string, missionId: string): Promise<DeliveryRecord[]> {
    return (await this.db.query(`${ROW} WHERE d.account_id = $1 AND d.mission_id = $2 ORDER BY d.created_at, d.id`, [orbitId, missionId])).map(recordOf);
  }

  // The account's deliveries, the newest first: `limit + 1` of them from the cursor (the one past says there are more).
  async page(orbitId: string, q: { state: DeliveryState | null; destinationId: string | null; cursor: { at: string; id: string } | null; limit: number }): Promise<DeliveryRecord[]> {
    const rows = await this.db.query(
      `${ROW}
        WHERE d.account_id = $1 AND ($2::text IS NULL OR d.state = $2::text) AND ($3::uuid IS NULL OR d.destination_id = $3::uuid)
          AND ($4::timestamptz IS NULL OR (d.created_at, d.id) < ($4::timestamptz, $5::uuid))
        ORDER BY d.created_at DESC, d.id DESC LIMIT $6`,
      [orbitId, q.state, q.destinationId, q.cursor?.at ?? null, q.cursor?.id ?? null, q.limit + 1],
    );
    return rows.map(recordOf);
  }

  // A destination and one of its revisions -- `revision`, else the one in force -- as a delivery stands on them (null: no
  // such destination of the account, or no such revision of it). `hold`: held (FOR SHARE) until the caller's transaction
  // ends, so it is not changed while a delivery to it is decided.
  async destinationFor(orbitId: string, destinationId: string, revision: number | null, hold = false): Promise<DestinationStanding | null> {
    const r = await this.db.one(
      `SELECT x.name, x.state, x.revision AS current_revision, x.kind, x.secret_sealed, x.previous_secret_sealed, x.previous_secret_until,
              v.revision, v.settings, v.url_sealed, v.connection_id, c.mailbox AS connection_mailbox, c.state AS connection_state, c.can_send AS connection_can_send
         FROM delivery.destinations x
         JOIN delivery.destination_revisions v ON v.account_id = x.account_id AND v.destination_id = x.id AND v.revision = COALESCE($3::integer, x.revision)
         LEFT JOIN email.connections c ON c.account_id = v.account_id AND c.id = v.connection_id
        WHERE x.account_id = $1 AND x.id = $2${hold ? " FOR SHARE OF x" : ""}`,
      [orbitId, destinationId, revision],
    );
    if (r === null) return null;
    const o = (r.settings ?? {}) as Record<string, unknown>;
    return {
      name: s(r.name),
      state: s(r.state) as DestinationState,
      currentRevision: Number(r.current_revision),
      kind: s(r.kind) as DestinationKind,
      revision: Number(r.revision),
      addresses: strings(o.addresses),
      recipients: strings(o.recipients),
      origin: typeof o.origin === "string" ? o.origin : null,
      internal: o.private === true,
      urlSealed: maybe(r.url_sealed),
      connectionId: maybe(r.connection_id),
      connection: r.connection_mailbox === null || r.connection_mailbox === undefined ? null : { mailbox: s(r.connection_mailbox), state: s(r.connection_state) as EmailConnectionState, canSend: r.connection_can_send === true },
      secretSealed: maybe(r.secret_sealed),
      previousSecretSealed: maybe(r.previous_secret_sealed),
      previousSecretUntil: maybe(r.previous_secret_until),
    };
  }

  // The person of the account an inbox delivery is for: one whose email is verified and who may still sign in (null: none).
  async personOf(orbitId: string, address: string): Promise<string | null> {
    const r = await this.db.one("SELECT id FROM app.users WHERE account_id = $1 AND lower(email) = lower($2) AND email_verified_at IS NOT NULL AND disabled_at IS NULL", [orbitId, address]);
    return r === null ? null : s(r.id);
  }

  // Where a mission came from, as it says where its result goes: the occurrence a schedule made it for, and the template
  // revision it was made from (null: no such mission of the account).
  async deliveredBy(orbitId: string, missionId: string): Promise<{ occurrenceId: string | null; template: { id: string; revision: number } | null } | null> {
    const r = await this.db.one("SELECT occurrence_id, template_id, template_revision FROM workforce.missions WHERE account_id = $1 AND id = $2", [orbitId, missionId]);
    if (r === null) return null;
    return { occurrenceId: maybe(r.occurrence_id), template: r.template_id === null || r.template_id === undefined ? null : { id: s(r.template_id), revision: Number(r.template_revision) } };
  }

  // The recipients of the schedule revision an occurrence was made from.
  async scheduleRecipientsOf(orbitId: string, occurrenceId: string): Promise<unknown[]> {
    const r = await this.db.one(
      `SELECT v.document FROM workforce.occurrences o
         JOIN workforce.schedule_revisions v ON v.account_id = o.account_id AND v.schedule_id = o.schedule_id AND v.revision = o.schedule_revision
        WHERE o.account_id = $1 AND o.id = $2`,
      [orbitId, occurrenceId],
    );
    const recipients = (r?.document as { recipients?: unknown } | undefined)?.recipients;
    return Array.isArray(recipients) ? recipients : [];
  }

  // The destinations a template revision names.
  async templateDestinationsOf(orbitId: string, templateId: string, revision: number): Promise<string[]> {
    const r = await this.db.one("SELECT document FROM workforce.mission_template_revisions WHERE account_id = $1 AND template_id = $2 AND revision = $3", [orbitId, templateId, revision]);
    return strings((r?.document as { destinationIds?: unknown } | undefined)?.destinationIds);
  }

  // Whether the hand-in is still the mission's accepted result, with the digest a delivery of it was decided for.
  async stillAccepted(orbitId: string, missionId: string, handoffId: string, digest: string): Promise<boolean> {
    return (await this.factsOf(orbitId, missionId, handoffId))?.handoff.digest === digest;
  }

  // What a delivery of this accepted hand-in sends: the mission, the hand-in its owner accepted and its files (null: the
  // hand-in is not the mission's accepted ROOT result).
  async factsOf(orbitId: string, missionId: string, handoffId: string): Promise<Omit<DeliveryFacts, "deliveryId"> | null> {
    const m = await this.db.one(
      `SELECT m.id, m.title, m.external_ref, m.origin_kind, m.origin_ref, m.occurrence_id, h.id AS handoff_id, h.revision, h.digest, h.review ->> 'at' AS accepted_at
         FROM workforce.missions m
         JOIN workforce.assignments a ON a.account_id = m.account_id AND a.mission_id = m.id AND a.parent_id IS NULL
         JOIN workforce.handoffs h ON h.account_id = a.account_id AND h.assignment_id = a.id AND h.status = 'accepted'
        WHERE m.account_id = $1 AND m.id = $2 AND h.id = $3`,
      [orbitId, missionId, handoffId],
    );
    if (m === null) return null;
    const files = await this.db.query("SELECT id, name, kind, media_type, size, sha256 FROM workforce.artifacts WHERE account_id = $1 AND handoff_id = $2 ORDER BY name, id", [orbitId, handoffId]);
    const artifacts: DeliveredArtifact[] = files.map((r) => ({ id: s(r.id), name: s(r.name), kind: s(r.kind) as DeliveredArtifact["kind"], mediaType: s(r.media_type), size: Number(r.size), sha256: s(r.sha256) }));
    // A mission made before missions said where they came from reads as a schedule's when an occurrence made it.
    const kind = (maybe(m.origin_kind) ?? (m.occurrence_id === null ? "person" : "schedule")) as MissionOriginKind;
    return {
      missionId: s(m.id),
      title: s(m.title),
      externalRef: maybe(m.external_ref),
      origin: { kind, ref: maybe(m.origin_ref) },
      handoff: { id: s(m.handoff_id), revision: Number(m.revision), digest: s(m.digest), acceptedAt: maybe(m.accepted_at) ?? "" },
      artifacts,
    };
  }

  // The automated steps behind the mission: a delivery's webhook says one more (its receiver may start work of it).
  async depthOf(orbitId: string, missionId: string): Promise<number> {
    const r = await this.db.one("SELECT causal_depth FROM workforce.missions WHERE account_id = $1 AND id = $2", [orbitId, missionId]);
    return r === null ? 0 : Number(r.causal_depth);
  }
}
