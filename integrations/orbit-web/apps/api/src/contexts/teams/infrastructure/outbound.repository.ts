// THE MESSAGES EMPLOYEES PROPOSED TO TEAMS CHATS, AS THEY ARE KEPT (teams.outbound): one row for each -- what was proposed,
// who was in the chat, and what became of it. Every change names the version it read, so of two who read a row only one
// writes it; that it is being sent is written BEFORE Microsoft is asked, and only what wrote it settles it.
//
// Its times are this server's clock (CLOCK), except `sent_at`: that is Microsoft's.
import { Inject, Injectable } from "@nestjs/common";
import { TEAMS_LIMITS, type TeamsConversation, type TeamsOutboundState, type TeamsOutboundView, type TodayTalkType } from "@orbit-web/contracts";
import { notDeleting } from "../../../infra/db/company-fence.js";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";
import { teamsConversationOf, teamsMessageUrl } from "../../today/domain/scopes.js";
import type { ChatPerson } from "../domain/outbound.js";

export interface OutboundRecord {
  orbitId: string;
  id: string;
  connectionId: string;
  // The address of the account it goes out as.
  account: string;
  employeeId: string;
  employeeName: string;
  grantId: string;
  // The attempt that proposed it.
  runId: string | null;
  assignmentId: string | null;
  mission: { id: string; title: string } | null;
  conversation: TeamsConversation;
  // Who else is in the chat, and its text: none and null once they are no longer kept.
  people: ChatPerson[];
  text: string | null;
  edited: boolean;
  textDigest: string;
  proposedDigest: string;
  state: TeamsOutboundState;
  reason: string | null;
  approvalId: string | null;
  decisionId: string | null;
  attempts: number;
  handedAt: string | null;
  lookedAt: string | null;
  lookAt: string | null;
  remoteId: string | null;
  sentAt: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}

// What a new row holds: whose names go with its ids is read where they are kept.
export type NewOutbound = Pick<OutboundRecord, "id" | "connectionId" | "employeeId" | "grantId" | "runId" | "assignmentId" | "conversation" | "people" | "textDigest" | "proposedDigest" | "state" | "reason" | "approvalId" | "decisionId"> & { text: string; missionId: string | null };

// What a change may set: everything else stays as it was proposed.
export type OutboundChange = Partial<Pick<OutboundRecord, "state" | "reason" | "people" | "text" | "edited" | "textDigest" | "approvalId" | "decisionId" | "attempts" | "handedAt" | "lookedAt" | "lookAt" | "remoteId" | "sentAt">>;

export interface OutboundFilter {
  state: TeamsOutboundState | null;
  connectionId: string | null;
  cursor: { at: string; id: string } | null;
  limit: number;
}

// A reason is the column's own bound, in characters.
const REASON_LENGTH = 500;
const kept = (reason: string | null): string | null => (reason === null || reason.length <= REASON_LENGTH ? reason : `${reason.slice(0, REASON_LENGTH - 1)}…`);
const maybe = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

const recordOf = (r: Row): OutboundRecord => ({
  orbitId: String(r.account_id),
  id: String(r.id),
  connectionId: String(r.connection_id),
  account: String(r.login),
  employeeId: String(r.employee_id),
  employeeName: String(r.employee_name),
  grantId: String(r.grant_id),
  runId: maybe(r.run_id),
  assignmentId: maybe(r.assignment_id),
  mission: r.mission_id === null ? null : { id: String(r.mission_id), title: String(r.mission_title) },
  conversation: { key: String(r.conversation_key), type: String(r.conversation_type) as TodayTalkType, name: String(r.conversation_name) },
  people: r.people === null ? [] : (r.people as Record<string, unknown>[]).map((p) => ({ id: String(p.id), name: maybe(p.name) })),
  text: maybe(r.body_text),
  edited: r.edited === true,
  textDigest: String(r.text_digest),
  proposedDigest: String(r.proposed_digest),
  state: String(r.state) as TeamsOutboundState,
  reason: maybe(r.reason),
  approvalId: maybe(r.approval_id),
  decisionId: maybe(r.decision_id),
  attempts: Number(r.attempts),
  handedAt: maybe(r.handed_at),
  lookedAt: maybe(r.looked_at),
  lookAt: maybe(r.look_at),
  remoteId: maybe(r.remote_id),
  sentAt: maybe(r.sent_at),
  createdAt: String(r.created_at),
  updatedAt: String(r.updated_at),
  version: Number(r.version),
});

const urlOf = (o: OutboundRecord): string | null => {
  const ref = o.remoteId === null ? null : teamsConversationOf(o.conversation.key);
  return ref === null || ref.chat === null ? null : teamsMessageUrl(ref, o.remoteId as string);
};

export const outboundViewOf = (o: OutboundRecord): TeamsOutboundView => ({
  id: o.id,
  connectionId: o.connectionId,
  account: o.account,
  employeeId: o.employeeId,
  employeeName: o.employeeName,
  mission: o.mission,
  conversation: o.conversation,
  people: o.people.slice(0, TEAMS_LIMITS.peopleNamed).map((p) => p.name),
  morePeople: Math.max(0, o.people.length - TEAMS_LIMITS.peopleNamed),
  text: o.text,
  edited: o.edited,
  state: o.state,
  reason: o.reason,
  looking: o.lookAt !== null,
  approvalId: o.approvalId,
  createdAt: o.createdAt,
  updatedAt: o.updatedAt,
  sentAt: o.sentAt,
  url: urlOf(o),
  version: o.version,
});

const WITH_NAMES = `SELECT o.*, c.login, e.name AS employee_name, m.title AS mission_title
  FROM teams.outbound o
  JOIN today.connections c ON c.account_id = o.account_id AND c.id = o.connection_id
  JOIN workforce.employees e ON e.account_id = o.account_id AND e.id = o.employee_id
  LEFT JOIN workforce.missions m ON m.account_id = o.account_id AND m.id = o.mission_id`;

// The states in which one piece of work has said something to a chat, or is about to (as the index outbound_once has it).
const SAID = ["awaiting_approval", "ready", "sending", "sent", "unknown"];
// Those Microsoft was not asked for yet.
export const UNSENT: readonly TeamsOutboundState[] = ["awaiting_approval", "ready"];

@Injectable()
export class TeamsOutboundRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  async insert(orbitId: string, o: NewOutbound, at: string): Promise<void> {
    await this.db.run(
      `INSERT INTO teams.outbound (id, account_id, connection_id, employee_id, grant_id, run_id, assignment_id, mission_id, conversation_key, conversation_type, conversation_name, people, body_text, text_digest, proposed_digest,
                                   state, reason, approval_id, decision_id, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14, $15, $16, $17, $18, $19, $20, $20)`,
      [o.id, orbitId, o.connectionId, o.employeeId, o.grantId, o.runId, o.assignmentId, o.missionId, o.conversation.key, o.conversation.type, o.conversation.name, jsonParam(o.people), o.text, o.textDigest, o.proposedDigest, o.state, kept(o.reason), o.approvalId, o.decisionId, at],
    );
  }

  private async one(where: string, params: readonly (string | string[])[], lock: boolean): Promise<OutboundRecord | null> {
    const r = await this.db.one(`${WITH_NAMES} WHERE ${where}${lock ? " FOR UPDATE OF o" : ""}`, [...params]);
    return r === null ? null : recordOf(r);
  }

  // One of the account's (`lock`: held until the transaction ends).
  get(orbitId: string, id: string, lock = false): Promise<OutboundRecord | null> {
    return this.one("o.account_id = $1 AND o.id = $2", [orbitId, id], lock);
  }

  // The one an approval was asked for.
  byApproval(orbitId: string, approvalId: string, lock = false): Promise<OutboundRecord | null> {
    return this.one("o.account_id = $1 AND o.approval_id = $2", [orbitId, approvalId], lock);
  }

  // The one in which this piece of work said the same to that chat already, or is about to (null: it did not).
  said(orbitId: string, assignmentId: string, conversationKey: string, proposedDigest: string): Promise<OutboundRecord | null> {
    return this.one("o.account_id = $1 AND o.assignment_id = $2 AND o.conversation_key = $3 AND o.proposed_digest = $4 AND o.state = ANY ($5::text[])", [orbitId, assignmentId, conversationKey, proposedDigest, SAID], false);
  }

  // Newest first, a page at a time: one more than asked is read, so whoever asked knows whether there is a next page.
  async page(orbitId: string, q: OutboundFilter): Promise<OutboundRecord[]> {
    const rows = await this.db.query(
      `${WITH_NAMES}
        WHERE o.account_id = $1 AND ($2::text IS NULL OR o.state = $2) AND ($3::uuid IS NULL OR o.connection_id = $3)
          AND ($4::timestamptz IS NULL OR (o.created_at, o.id) < ($4, $5::uuid))
        ORDER BY o.created_at DESC, o.id DESC LIMIT $6`,
      [orbitId, q.state, q.connectionId, q.cursor?.at ?? null, q.cursor?.id ?? null, q.limit + 1],
    );
    return rows.map(recordOf);
  }

  // Those a person says the fate of: nobody knows it, and Orbit Web looks for it no more.
  async unsettled(orbitId: string, limit: number): Promise<OutboundRecord[]> {
    return (await this.db.query(`${WITH_NAMES} WHERE o.account_id = $1 AND o.state = 'unknown' AND o.look_at IS NULL ORDER BY o.updated_at DESC, o.id LIMIT $2`, [orbitId, limit])).map(recordOf);
  }

  // Those that were let go and wait for their next try: one employee's, or everybody's.
  async waiting(orbitId: string, employeeId: string | null): Promise<OutboundRecord[]> {
    return (await this.db.query(`${WITH_NAMES} WHERE o.account_id = $1 AND o.state = 'ready' AND ($2::uuid IS NULL OR o.employee_id = $2) ORDER BY o.created_at, o.id`, [orbitId, employeeId])).map(recordOf);
  }

  // A change of a row as it was read: false when it moved since, and nothing is written.
  async write(read: OutboundRecord, change: OutboundChange, at: string): Promise<boolean> {
    const o = { ...read, ...change };
    const n = await this.db.run(
      `UPDATE teams.outbound SET state = $4, reason = $5, people = $6::jsonb, body_text = $7, edited = $8, text_digest = $9, approval_id = $10, decision_id = $11, attempts = $12,
              handed_at = $13, looked_at = $14, look_at = $15, remote_id = $16, sent_at = $17, updated_at = $18, version = version + 1
        WHERE account_id = $1 AND id = $2 AND version = $3`,
      [read.orbitId, read.id, read.version, o.state, kept(o.reason), jsonParam(o.people), o.text, o.edited, o.textDigest, o.approvalId, o.decisionId, o.attempts, o.handedAt, o.lookedAt, o.lookAt, o.remoteId, o.sentAt, at],
    );
    return n > 0;
  }

  // Which messages written in a chat since then are known to be Orbit Web's.
  async remoteIds(orbitId: string, conversationKey: string, since: string): Promise<ReadonlySet<string>> {
    const rows = await this.db.query("SELECT remote_id FROM teams.outbound WHERE account_id = $1 AND conversation_key = $2 AND remote_id IS NOT NULL AND sent_at >= $3", [orbitId, conversationKey, since]);
    return new Set(rows.map((r) => String(r.remote_id)));
  }

  // Those to be looked for now, whoever's they are, the one that has waited longest first.
  async toLook(now: string, limit: number): Promise<{ orbitId: string; id: string }[]> {
    return (await this.db.query(`SELECT account_id, id FROM teams.outbound WHERE look_at <= $1 AND ${notDeleting("outbound.account_id")} ORDER BY look_at, id LIMIT $2`, [now, limit])).map((r) => ({ orbitId: String(r.account_id), id: String(r.id) }));
  }

  // An account's messages in these states, for which Microsoft was not asked yet, are called off: how many.
  cancelUnsent(orbitId: string, connectionId: string, states: readonly TeamsOutboundState[], reason: string, at: string): Promise<number> {
    return this.db.run("UPDATE teams.outbound SET state = 'cancelled', reason = $4, updated_at = $5, version = version + 1 WHERE account_id = $1 AND connection_id = $2 AND state = ANY ($3::text[])", [orbitId, connectionId, [...states], kept(reason), at]);
  }
}
