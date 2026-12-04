// WHAT AN EMPLOYEE MAY READ OF A MAILBOX, AS IT IS KEPT (0.8.2): one row per grant, never updated but to revoke it. A
// change revokes the live grant and writes the next, so a grant's history stays; a disconnect revokes every live grant of
// its connection. A grant is LIVE while it is not revoked and has not expired -- and it gives something only while its
// connection works, which whoever reads it asks of the connection too.
import { Inject, Injectable } from "@nestjs/common";
import type { EmailProviderKind } from "@orbit-web/contracts";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";

export interface MailboxGrantRecord {
  id: string;
  employeeId: string;
  connectionId: string;
  // The folders (Microsoft) or labels (Gmail) it may read, in the order a person chose them, with their names then.
  folders: { id: string; name: string }[];
  attachments: boolean;
  reply: boolean;
  send: boolean;
  recipients: string[];
  expiresAt: string | null;
  createdAt: string;
  createdBy: string;
}

// A grant an employee may read with now, the mailbox its connection reaches, and whether its sign-in may send.
export interface ReadableGrant extends MailboxGrantRecord {
  mailbox: string;
  provider: EmailProviderKind;
  canSend: boolean;
}

// What a new grant holds (its id, when and by whom are the writer's).
export type NewMailboxGrant = Omit<MailboxGrantRecord, "createdAt" | "createdBy">;

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const maybeIso = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

function recordOf(r: Row): MailboxGrantRecord {
  const names = typeof r.folder_names === "object" && r.folder_names !== null ? (r.folder_names as Record<string, unknown>) : {};
  return {
    id: String(r.id),
    employeeId: String(r.employee_id),
    connectionId: String(r.connection_id),
    folders: strings(r.folder_ids).map((id) => ({ id, name: typeof names[id] === "string" ? names[id] : id })),
    attachments: r.attachments === true,
    reply: r.may_reply === true,
    send: r.may_send === true,
    recipients: strings(r.recipients),
    expiresAt: maybeIso(r.expires_at),
    createdAt: iso(r.created_at),
    createdBy: String(r.created_by),
  };
}

@Injectable()
export class MailboxGrantRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // The employee's grants that are not revoked -- one per connection, expired or not (what its Access page shows).
  async current(orbitId: string, employeeId: string): Promise<MailboxGrantRecord[]> {
    return (await this.db.query("SELECT * FROM email.mailbox_grants WHERE account_id = $1 AND employee_id = $2 AND revoked_at IS NULL", [orbitId, employeeId])).map(recordOf);
  }

  // The grants an employee may read with NOW: not revoked, not expired, on a connection that works and may read -- held
  // by an employee who works here (on probation or active, and not past a temporary one's end). A grant is read again at
  // every call: what was taken back, or stopped working, since the last one gives nothing.
  async readable(orbitId: string, employeeId: string): Promise<ReadableGrant[]> {
    const rows = await this.db.query(
      `SELECT g.*, c.mailbox, c.provider, c.can_send FROM email.mailbox_grants g
         JOIN email.connections c ON c.account_id = g.account_id AND c.id = g.connection_id
         JOIN workforce.employees e ON e.account_id = g.account_id AND e.id = g.employee_id
        WHERE g.account_id = $1 AND g.employee_id = $2 AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())
          AND c.state = 'connected' AND c.can_read
          AND e.employment IN ('probation', 'active') AND (e.expires_at IS NULL OR e.expires_at > now())
        ORDER BY c.mailbox, c.id`,
      [orbitId, employeeId],
    );
    return rows.map((r) => ({ ...recordOf(r), mailbox: String(r.mailbox), provider: String(r.provider) as EmailProviderKind, canSend: r.can_send === true }));
  }

  // Revokes the employee's live grant on a connection, if it has one: when that grant was to end (null: never) --
  // undefined when it had none. (One live grant per employee and connection: a unique index says so.)
  async revokeLive(orbitId: string, employeeId: string, connectionId: string, by: string, at: string, reason: string): Promise<{ expiresAt: string | null } | undefined> {
    const r = await this.db.one(
      `UPDATE email.mailbox_grants SET revoked_at = $4, revoked_by = $5, revoked_reason = $6, version = version + 1
        WHERE account_id = $1 AND employee_id = $2 AND connection_id = $3 AND revoked_at IS NULL
        RETURNING expires_at`,
      [orbitId, employeeId, connectionId, at, by, reason.slice(0, 300)],
    );
    return r === null ? undefined : { expiresAt: maybeIso(r.expires_at) };
  }

  async insert(orbitId: string, id: string, g: NewMailboxGrant, by: string, at: string): Promise<void> {
    await this.db.query(
      `INSERT INTO email.mailbox_grants (id, account_id, employee_id, connection_id, folder_ids, folder_names, attachments, may_reply, may_send, recipients, expires_at, created_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [id, orbitId, g.employeeId, g.connectionId, g.folders.map((f) => f.id), jsonParam(Object.fromEntries(g.folders.map((f) => [f.id, f.name]))), g.attachments, g.reply, g.send, g.recipients, g.expiresAt, by, at],
    );
  }

  // Revokes every live grant of a connection (it was disconnected): the employees whose grant it was.
  async revokeConnection(orbitId: string, connectionId: string, by: string, at: string, reason: string): Promise<string[]> {
    const rows = await this.db.query(
      `UPDATE email.mailbox_grants SET revoked_at = $3, revoked_by = $4, revoked_reason = $5, version = version + 1
        WHERE account_id = $1 AND connection_id = $2 AND revoked_at IS NULL
        RETURNING employee_id`,
      [orbitId, connectionId, at, by, reason.slice(0, 300)],
    );
    return rows.map((r) => String(r.employee_id));
  }
}
