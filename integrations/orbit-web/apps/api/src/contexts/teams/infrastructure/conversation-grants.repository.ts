// WHAT MAY BE READ OF A TEAMS ACCOUNT, AS IT IS KEPT (teams.grants): one row per grant -- a department's (what its employees
// read) or one employee's own -- never updated but to revoke it. A change revokes the live grant and writes the next, so a
// grant's history stays; an account that is removed takes every live grant on it with it. A grant is LIVE while it is not
// revoked and has not expired; WHO reads with it, and whether they may propose a message, is the access resolver's to say at
// every use (EffectiveAccessService), and the account must be signed in then too.
import { Inject, Injectable } from "@nestjs/common";
import type { TeamsConversation, TodayTalkType } from "@orbit-web/contracts";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";

// Whose a grant is: a department's, or one employee's.
export interface GrantHolder {
  kind: "department" | "employee";
  id: string;
}

export interface ConversationGrant {
  id: string;
  employeeId: string | null;
  departmentId: string | null;
  connectionId: string;
  // In the order a person chose them, each called as it was then.
  conversations: TeamsConversation[];
  propose: boolean;
  expiresAt: string | null;
  createdAt: string;
  createdBy: string;
}

// A grant on an account that is signed in now: whose it is, and whether it may send.
export interface LiveConversationGrant extends ConversationGrant {
  account: string;
  canSend: boolean;
}

// What a new grant holds (when it is made and by whom are the writer's).
export type NewConversationGrant = Omit<ConversationGrant, "createdAt" | "createdBy">;

const HOLDER_COLUMN = { department: "department_id", employee: "employee_id" } as const;

const maybe = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

const recordOf = (r: Row): ConversationGrant => ({
  id: String(r.id),
  employeeId: maybe(r.employee_id),
  departmentId: maybe(r.department_id),
  connectionId: String(r.connection_id),
  conversations: (r.conversations as Record<string, unknown>[]).map((c) => ({ key: String(c.key), type: String(c.type) as TodayTalkType, name: String(c.name) })),
  propose: r.may_propose === true,
  expiresAt: maybe(r.expires_at),
  createdAt: String(r.created_at),
  createdBy: String(r.created_by),
});

@Injectable()
export class ConversationGrantRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // The holder's grants that are not revoked -- one per account, expired or not (what its page shows).
  async current(orbitId: string, holder: GrantHolder): Promise<ConversationGrant[]> {
    return (await this.db.query(`SELECT * FROM teams.grants WHERE account_id = $1 AND ${HOLDER_COLUMN[holder.kind]} = $2 AND revoked_at IS NULL`, [orbitId, holder.id])).map(recordOf);
  }

  // The grants named (those the resolver says an employee reads through), as they are now: still live, on an account that is
  // signed in. Read again at every call: what was taken back, or stopped working, since the last one gives nothing.
  async live(orbitId: string, ids: readonly string[]): Promise<LiveConversationGrant[]> {
    if (ids.length === 0) return [];
    const rows = await this.db.query(
      `SELECT g.*, c.login, c.can_write FROM teams.grants g JOIN today.connections c ON c.account_id = g.account_id AND c.id = g.connection_id
        WHERE g.account_id = $1 AND g.id = ANY ($2::uuid[]) AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now()) AND c.state = 'connected'
        ORDER BY c.login, c.id`,
      [orbitId, [...ids]],
    );
    return rows.map((r) => ({ ...recordOf(r), account: String(r.login), canSend: r.can_write === true }));
  }

  // Revokes the holder's live grant on an account, if it has one: when that grant was to end (null: never) -- undefined when
  // it had none. (One live grant per holder and account: a unique index says so.)
  async revokeLive(orbitId: string, holder: GrantHolder, connectionId: string, by: string, at: string, reason: string): Promise<{ expiresAt: string | null } | undefined> {
    const r = await this.db.one(
      `UPDATE teams.grants SET revoked_at = $4, revoked_by = $5, revoked_reason = $6, version = version + 1
        WHERE account_id = $1 AND ${HOLDER_COLUMN[holder.kind]} = $2 AND connection_id = $3 AND revoked_at IS NULL RETURNING expires_at`,
      [orbitId, holder.id, connectionId, at, by, reason],
    );
    return r === null ? undefined : { expiresAt: maybe(r.expires_at) };
  }

  async insert(orbitId: string, g: NewConversationGrant, by: string, at: string): Promise<void> {
    await this.db.run(
      `INSERT INTO teams.grants (id, account_id, employee_id, department_id, connection_id, conversations, may_propose, expires_at, created_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10)`,
      [g.id, orbitId, g.employeeId, g.departmentId, g.connectionId, jsonParam(g.conversations), g.propose, g.expiresAt, by, at],
    );
  }

  // Revokes every live grant on an account (it was removed): the employees and the departments whose they were.
  async revokeAccount(orbitId: string, connectionId: string, by: string, at: string, reason: string): Promise<GrantHolder[]> {
    const rows = await this.db.query(
      `UPDATE teams.grants SET revoked_at = $3, revoked_by = $4, revoked_reason = $5, version = version + 1
        WHERE account_id = $1 AND connection_id = $2 AND revoked_at IS NULL RETURNING employee_id, department_id`,
      [orbitId, connectionId, at, by, reason],
    );
    return rows.map((r): GrantHolder => (r.employee_id === null ? { kind: "department", id: String(r.department_id) } : { kind: "employee", id: String(r.employee_id) }));
  }
}
