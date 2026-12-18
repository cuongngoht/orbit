// MAIL EMPLOYEES PROPOSE, AS IT IS KEPT (0.8.2): one row per mail -- what was proposed and what became of it, its intent
// and its sending in one. Every change of a row names the version it read, so two that read one row never both write it;
// the sending is written BEFORE the provider is asked (`sending`), and only what wrote it settles it.
import { Inject, Injectable } from "@nestjs/common";
import type { EmailOutboundOperation, EmailOutboundState, EmailOutboundView, EmailProviderKind } from "@orbit-web/contracts";
import { Db, pgCode, UNIQUE_VIOLATION, type Row } from "../../../infra/db/db.js";

export interface OutboundRecord {
  id: string;
  connectionId: string;
  employeeId: string;
  // The grant it was last let go under (proposed, or proposed again from a draft).
  grantId: string;
  runId: string | null;
  assignmentId: string | null;
  missionId: string | null;
  operation: EmailOutboundOperation;
  // A reply's: the provider's id of the mail it answers, that mail's Message-ID, the References it continues and the
  // provider's thread it joins.
  originalMessageId: string | null;
  inReplyTo: string | null;
  references: string[];
  threadId: string | null;
  to: string[];
  cc: string[];
  subject: string;
  // Null once it is no longer kept.
  body: string | null;
  contentDigest: string;
  internetMessageId: string;
  causalDepth: number;
  state: EmailOutboundState;
  reason: string | null;
  approvalId: string | null;
  decisionId: string | null;
  attempts: number;
  sendingSince: string | null;
  providerMessageId: string | null;
  acceptedAt: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
  // Its mailbox, as its connection names it, and its employee's name.
  mailbox: string;
  provider: EmailProviderKind;
  employeeName: string;
}

// What a new row holds (its state, times and version are the writer's).
export type NewOutbound = Pick<
  OutboundRecord,
  "id" | "connectionId" | "employeeId" | "grantId" | "runId" | "assignmentId" | "missionId" | "operation" | "originalMessageId" | "inReplyTo" | "references" | "threadId" | "to" | "cc" | "subject" | "body" | "contentDigest" | "internetMessageId" | "causalDepth" | "state" | "reason" | "approvalId" | "decisionId"
>;

// What a change of a row may set: everything else of it stays as it was proposed.
export type OutboundChange = Partial<Pick<OutboundRecord, "state" | "reason" | "grantId" | "runId" | "assignmentId" | "missionId" | "to" | "cc" | "approvalId" | "decisionId" | "attempts" | "sendingSince" | "providerMessageId" | "acceptedAt" | "causalDepth" | "threadId">>;

// A reason is the column's own bound, in characters.
const REASON_LENGTH = 500;
const keptReason = (reason: string | null): string | null => (reason === null || reason.length <= REASON_LENGTH ? reason : `${reason.slice(0, REASON_LENGTH - 1)}…`);

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const maybeIso = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));
const text = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

const recordOf = (r: Row): OutboundRecord => ({
  id: String(r.id),
  connectionId: String(r.connection_id),
  employeeId: String(r.employee_id),
  grantId: String(r.grant_id),
  runId: text(r.run_id),
  assignmentId: text(r.assignment_id),
  missionId: text(r.mission_id),
  operation: String(r.operation) as EmailOutboundOperation,
  originalMessageId: text(r.original_message_id),
  inReplyTo: text(r.in_reply_to),
  references: strings(r.message_references),
  threadId: text(r.provider_thread_id),
  to: strings(r.to_addresses),
  cc: strings(r.cc_addresses),
  subject: String(r.subject),
  body: text(r.body_text),
  contentDigest: String(r.content_digest),
  internetMessageId: String(r.internet_message_id),
  causalDepth: Number(r.causal_depth),
  state: String(r.state) as EmailOutboundState,
  reason: text(r.reason),
  approvalId: text(r.approval_id),
  decisionId: text(r.decision_id),
  attempts: Number(r.attempts),
  sendingSince: maybeIso(r.sending_since),
  providerMessageId: text(r.provider_message_id),
  acceptedAt: maybeIso(r.accepted_at),
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
  version: Number(r.version),
  mailbox: String(r.mailbox),
  provider: String(r.provider) as EmailProviderKind,
  employeeName: String(r.employee_name),
});

export const outboundViewOf = (o: OutboundRecord): EmailOutboundView => ({
  id: o.id,
  connectionId: o.connectionId,
  provider: o.provider,
  mailbox: o.mailbox,
  employeeId: o.employeeId,
  employeeName: o.employeeName,
  missionId: o.missionId,
  operation: o.operation,
  to: o.to,
  cc: o.cc,
  subject: o.subject,
  body: o.body,
  inReplyTo: o.inReplyTo,
  messageId: o.internetMessageId,
  state: o.state,
  reason: o.reason,
  approvalId: o.approvalId,
  decisionId: o.decisionId,
  attempts: o.attempts,
  createdAt: o.createdAt,
  updatedAt: o.updatedAt,
  acceptedAt: o.acceptedAt,
  version: o.version,
});

const WITH_NAMES = `SELECT o.*, c.mailbox, c.provider, e.name AS employee_name
  FROM email.outbound o
  JOIN email.connections c ON c.account_id = o.account_id AND c.id = o.connection_id
  JOIN workforce.employees e ON e.account_id = o.account_id AND e.id = o.employee_id`;

// The states a mail is in until it is handed to its provider: what a disconnect ends.
const UNSENT = ["draft", "awaiting_approval", "ready"];

@Injectable()
export class OutboundRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  async insert(orbitId: string, o: NewOutbound, at: string): Promise<void> {
    await this.db.query(
      `INSERT INTO email.outbound (id, account_id, connection_id, employee_id, grant_id, run_id, assignment_id, mission_id, operation, original_message_id, in_reply_to, message_references, provider_thread_id,
                                   to_addresses, cc_addresses, subject, body_text, content_digest, internet_message_id, causal_depth, state, reason, approval_id, decision_id, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $25)`,
      [o.id, orbitId, o.connectionId, o.employeeId, o.grantId, o.runId, o.assignmentId, o.missionId, o.operation, o.originalMessageId, o.inReplyTo, o.references, o.threadId, o.to, o.cc, o.subject, o.body, o.contentDigest, o.internetMessageId, o.causalDepth, o.state, keptReason(o.reason), o.approvalId, o.decisionId, at],
    );
  }

  // One mail of the account (`lock`: held until the transaction ends).
  async get(orbitId: string, id: string, lock = false): Promise<OutboundRecord | null> {
    const r = await this.db.one(`${WITH_NAMES} WHERE o.account_id = $1 AND o.id = $2${lock ? " FOR UPDATE OF o" : ""}`, [orbitId, id]);
    return r === null ? null : recordOf(r);
  }

  // The mail an approval was asked for (`lock`: held until the transaction ends).
  async byApproval(orbitId: string, approvalId: string, lock = false): Promise<OutboundRecord | null> {
    const r = await this.db.one(`${WITH_NAMES} WHERE o.account_id = $1 AND o.approval_id = $2${lock ? " FOR UPDATE OF o" : ""}`, [orbitId, approvalId]);
    return r === null ? null : recordOf(r);
  }

  // Newest first, a page at a time (`cursor`: the last mail of the page before). One more than asked is read, so the
  // caller knows whether there is a next page.
  async page(orbitId: string, q: { state: EmailOutboundState | null; connectionId: string | null; cursor: { at: string; id: string } | null; limit: number }): Promise<OutboundRecord[]> {
    const rows = await this.db.query(
      `${WITH_NAMES}
        WHERE o.account_id = $1 AND ($2::text IS NULL OR o.state = $2::text) AND ($3::uuid IS NULL OR o.connection_id = $3::uuid)
          AND ($4::timestamptz IS NULL OR (o.created_at, o.id) < ($4::timestamptz, $5::uuid))
        ORDER BY o.created_at DESC, o.id DESC LIMIT $6`,
      [orbitId, q.state, q.connectionId, q.cursor?.at ?? null, q.cursor?.id ?? null, q.limit + 1],
    );
    return rows.map(recordOf);
  }

  // A change of the row as it was read (its version): false when it moved since -- nothing is written then.
  async write(orbitId: string, read: OutboundRecord, change: OutboundChange, at: string): Promise<boolean> {
    const next = { ...read, ...change };
    const n = await this.db.run(
      `UPDATE email.outbound
          SET state = $4, reason = $5, grant_id = $6, run_id = $7, assignment_id = $8, mission_id = $9, to_addresses = $10, cc_addresses = $11, approval_id = $12, decision_id = $13,
              attempts = $14, sending_since = $15, provider_message_id = $16, accepted_at = $17, causal_depth = $18, provider_thread_id = $20, updated_at = $19, version = version + 1
        WHERE account_id = $1 AND id = $2 AND version = $3`,
      [orbitId, read.id, read.version, next.state, keptReason(next.reason), next.grantId, next.runId, next.assignmentId, next.missionId, next.to, next.cc, next.approvalId, next.decisionId, next.attempts, next.sendingSince, next.providerMessageId, next.acceptedAt, next.causalDepth, at, next.threadId],
    );
    return n > 0;
  }

  // The Message-ID its provider says it went out with, when that is not the one Orbit Web gave it (Gmail may give a mail
  // one of its own): what a reply to it names. Kept only while no other mail of the account is known by it (false: it
  // is not, and the one Orbit Web gave stays).
  async renamed(orbitId: string, id: string, internetMessageId: string): Promise<boolean> {
    try {
      return await this.db.tx(async () => (await this.db.run("UPDATE email.outbound SET internet_message_id = $3 WHERE account_id = $1 AND id = $2", [orbitId, id, internetMessageId])) > 0);
    } catch (err) {
      if (pgCode(err) === UNIQUE_VIOLATION) return false;
      throw err;
    }
  }

  // Whether the account sent (or proposed) a mail under this id -- an employee's, or a delivery's of an accepted result:
  // a mail that comes back saying it is one of Orbit Web's.
  async exists(orbitId: string, id: string): Promise<boolean> {
    const r = await this.db.one(
      `SELECT 1 AS k FROM email.outbound WHERE account_id = $1 AND id = $2
       UNION ALL SELECT 1 FROM delivery.deliveries WHERE account_id = $1 AND id = $2 AND route = 'email' LIMIT 1`,
      [orbitId, id],
    );
    return r !== null;
  }

  // How deep in automation the deepest of the account's mails a mail answers is: those its Message-IDs name -- an
  // employee's, or a delivery's (as deep as the mission whose result it delivered) -- else, when they name none, those of
  // its connection handed to the provider into the same provider thread (null: it answers none of Orbit Web's).
  async answeredDepth(orbitId: string, connectionId: string, messageIds: readonly string[], threadId: string | null): Promise<number | null> {
    if (messageIds.length > 0) {
      const named = await this.db.one(
        `SELECT max(depth) AS d FROM (
           SELECT causal_depth AS depth FROM email.outbound WHERE account_id = $1 AND internet_message_id = ANY($2::text[])
           UNION ALL
           SELECT m.causal_depth FROM delivery.deliveries x JOIN workforce.missions m ON m.account_id = x.account_id AND m.id = x.mission_id
            WHERE x.account_id = $1 AND x.route = 'email' AND x.message_id = ANY($2::text[])
         ) answered`,
        [orbitId, [...messageIds]],
      );
      if (named?.d !== null && named?.d !== undefined) return Number(named.d);
    }
    if (threadId === null) return null;
    const threaded = await this.db.one(
      `SELECT max(causal_depth) AS d FROM email.outbound
        WHERE account_id = $1 AND connection_id = $2 AND provider_thread_id = $3 AND state IN ('sending', 'accepted_by_provider', 'unknown', 'needs_reconciliation')`,
      [orbitId, connectionId, threadId],
    );
    return threaded?.d === null || threaded?.d === undefined ? null : Number(threaded.d);
  }

  // A connection's mail not handed to its provider, cancelled (it was disconnected): how many.
  async cancelUnsent(orbitId: string, connectionId: string, reason: string, at: string): Promise<number> {
    return this.db.run(
      `UPDATE email.outbound SET state = 'cancelled', reason = $4, updated_at = $5, version = version + 1
        WHERE account_id = $1 AND connection_id = $2 AND state = ANY($3::text[])`,
      [orbitId, connectionId, UNSENT, keptReason(reason), at],
    );
  }
}
