// THE FOLDERS EMAIL SOURCES WATCH, AND HOW THEIR SYNC STANDS (0.8.2): one row per email source -- the connection and the
// folder (Microsoft) or label (Gmail) it watches, fixed when it was made -- and one row per watched folder of a
// connection: the provider's own place in its changes (its cursor), from when it was read, when it was last read through,
// and what went wrong. Sources that watch the same folder share its sync: the folder is read once, and each source takes
// what was received after it was made. Whether a source still watches is its own row's (automation's): what is read here
// of it is its state alone.
import { Inject, Injectable } from "@nestjs/common";
import type { EmailConnectionState, EmailProviderKind, SourceMailboxView } from "@orbit-web/contracts";
import { Db } from "../../../infra/db/db.js";

const s = (v: unknown): string => String(v);
const maybe = (v: unknown): string | null => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : String(v));

export interface NewWatchedFolder {
  connectionId: string;
  folderId: string;
  folderName: string;
}

// A folder of a connection that sources that are not retired watch, and those sources.
export interface WatchedFolder {
  folderId: string;
  folderName: string;
  sourceIds: string[];
}

// A folder's sync, as one sync run took it: where the provider's changes are read from (null: nowhere yet), from when
// its sources take mail, when the last mail it took was received, and the messages ahead of the cursor its provider
// failed to give (by their id there: in how many runs).
export interface SyncLease {
  cursor: string | null;
  startedAt: string;
  lastReceivedAt: string | null;
  unreadable: Record<string, number>;
}

// What a sync run that read a folder writes back: where to read from next, the last mail it took, whether it read
// everything the provider had to tell (`through`), whether it read again after the provider lost its place, the
// messages ahead of the cursor its provider failed to give, and the messages it passed over (and why the last was).
export interface SyncProgress {
  cursor: string;
  lastReceivedAt: string | null;
  through: boolean;
  resynced: boolean;
  unreadable: Record<string, number>;
  passedOver: number;
  lastPassedOver: string | null;
}

// A stored map of message ids to runs, as a sync reads it: only what it could have written.
function unreadableOf(v: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (v === null || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [id, runs] of Object.entries(v as Record<string, unknown>)) if (typeof runs === "number" && Number.isInteger(runs) && runs > 0) out[id] = runs;
  return out;
}

// Whether an employee holds what reading an email source's mail takes, as it stands.
export interface WatchStanding {
  mailbox: string;
  folderName: string;
  connectionState: EmailConnectionState;
  canRead: boolean;
  granted: boolean;
}

@Injectable()
export class WatchedFolderRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  async insert(orbitId: string, sourceId: string, w: NewWatchedFolder, at: string): Promise<void> {
    await this.db.query("INSERT INTO email.watched_folders (account_id, source_id, connection_id, folder_id, folder_name, created_at) VALUES ($1, $2, $3, $4, $5, $6)", [
      orbitId,
      sourceId,
      w.connectionId,
      w.folderId,
      w.folderName,
      at,
    ]);
  }

  // The folder read from `cursor` on, as of `at` -- unless another source that is not retired watches it already: its
  // sync goes on as it was (what arrived before the new source was made is not the new source's anyway). A sync still
  // under way of a folder nobody watched any more loses its hold: what it writes back is not written.
  async start(orbitId: string, sourceId: string, w: NewWatchedFolder, cursor: string, at: string): Promise<void> {
    await this.db.query(
      `INSERT INTO email.sync_state AS st (account_id, connection_id, folder_id, cursor, started_at, updated_at) VALUES ($1, $2, $3, $4, $5, $5)
       ON CONFLICT (account_id, connection_id, folder_id) DO UPDATE
          SET cursor = EXCLUDED.cursor, started_at = EXCLUDED.started_at, last_received_at = NULL, last_synced_at = NULL, lease_until = NULL, lease_holder = NULL,
              failures = 0, resyncs = 0, last_error = NULL, unreadable = '{}', passed_over = 0, last_passed_over = NULL, updated_at = EXCLUDED.updated_at
        WHERE NOT EXISTS (
          SELECT 1 FROM email.watched_folders o
            JOIN automation.event_sources src ON src.account_id = o.account_id AND src.id = o.source_id
           WHERE o.account_id = st.account_id AND o.connection_id = st.connection_id AND o.folder_id = st.folder_id AND o.source_id <> $6 AND src.state <> 'retired')`,
      [orbitId, w.connectionId, w.folderId, cursor, at, sourceId],
    );
  }

  // The account's connections whose folders a source that is not retired watches, of mailboxes that are connected: what
  // a sync reads, by connection (of every account).
  async due(): Promise<Array<{ accountId: string; connectionId: string }>> {
    const rows = await this.db.query(
      `SELECT DISTINCT w.account_id, w.connection_id FROM email.watched_folders w
         JOIN automation.event_sources src ON src.account_id = w.account_id AND src.id = w.source_id
         JOIN email.connections c ON c.account_id = w.account_id AND c.id = w.connection_id
        WHERE src.state <> 'retired' AND c.state = 'connected' AND c.can_read
        ORDER BY w.account_id, w.connection_id`,
    );
    return rows.map((r) => ({ accountId: s(r.account_id), connectionId: s(r.connection_id) }));
  }

  // A connection's folders that sources that are not retired watch, each with those sources.
  async watchedOf(orbitId: string, connectionId: string): Promise<WatchedFolder[]> {
    const rows = await this.db.query(
      `SELECT w.folder_id, min(w.folder_name) AS folder_name, array_agg(w.source_id ORDER BY w.source_id) AS source_ids FROM email.watched_folders w
         JOIN automation.event_sources src ON src.account_id = w.account_id AND src.id = w.source_id
        WHERE w.account_id = $1 AND w.connection_id = $2 AND src.state <> 'retired'
        GROUP BY w.folder_id ORDER BY w.folder_id`,
      [orbitId, connectionId],
    );
    return rows.map((r) => ({ folderId: s(r.folder_id), folderName: s(r.folder_name), sourceIds: (r.source_ids as unknown[]).map(s) }));
  }

  // The sources that watch a folder and are not retired.
  async sourcesOf(orbitId: string, connectionId: string, folderId: string): Promise<string[]> {
    const rows = await this.db.query(
      `SELECT w.source_id FROM email.watched_folders w
         JOIN automation.event_sources src ON src.account_id = w.account_id AND src.id = w.source_id
        WHERE w.account_id = $1 AND w.connection_id = $2 AND w.folder_id = $3 AND src.state <> 'retired' ORDER BY w.source_id`,
      [orbitId, connectionId, folderId],
    );
    return rows.map((r) => s(r.source_id));
  }

  // A folder's sync, taken by `holder` until `until` -- unless another sync holds it, or its provider asked Orbit Web to
  // wait (null: nothing is read now).
  async lease(orbitId: string, connectionId: string, folderId: string, holder: string, now: string, until: string): Promise<SyncLease | null> {
    const r = await this.db.one(
      `UPDATE email.sync_state SET lease_until = $5, lease_holder = $6
        WHERE account_id = $1 AND connection_id = $2 AND folder_id = $3 AND (lease_until IS NULL OR lease_until <= $4) AND (wait_until IS NULL OR wait_until <= $4)
        RETURNING cursor, started_at, last_received_at, unreadable`,
      [orbitId, connectionId, folderId, now, until, holder],
    );
    if (r === null) return null;
    return { cursor: maybe(r.cursor), startedAt: maybe(r.started_at) as string, lastReceivedAt: maybe(r.last_received_at), unreadable: unreadableOf(r.unreadable) };
  }

  // What a sync read, written back -- only while it still holds the folder (false: it does not, and nothing is written).
  async progressed(orbitId: string, connectionId: string, folderId: string, holder: string, p: SyncProgress, at: string): Promise<boolean> {
    const n = await this.db.run(
      `UPDATE email.sync_state
          SET cursor = $5, last_received_at = GREATEST(last_received_at, $6::timestamptz), last_synced_at = CASE WHEN $7 THEN $9::timestamptz ELSE last_synced_at END,
              failures = 0, last_error = NULL, resyncs = resyncs + CASE WHEN $8 THEN 1 ELSE 0 END, unreadable = $10::jsonb,
              passed_over = passed_over + $11, last_passed_over = COALESCE($12, last_passed_over), updated_at = $9
        WHERE account_id = $1 AND connection_id = $2 AND folder_id = $3 AND lease_holder = $4 AND lease_until > $9`,
      [orbitId, connectionId, folderId, holder, p.cursor, p.lastReceivedAt, p.through, p.resynced, at, JSON.stringify(p.unreadable), p.passedOver, p.lastPassedOver?.slice(0, 300) ?? null],
    );
    return n > 0;
  }

  // A sync that could not read the folder: counted, and why said, with the messages ahead of the cursor its provider
  // failed to give -- while it still holds it. How many runs in a row could not (0: it no longer holds it, and nothing
  // was written).
  async troubled(orbitId: string, connectionId: string, folderId: string, holder: string, why: string, unreadable: Record<string, number>, at: string): Promise<number> {
    const r = await this.db.one(
      `UPDATE email.sync_state SET failures = failures + 1, last_error = $5, unreadable = $7::jsonb, updated_at = $6
        WHERE account_id = $1 AND connection_id = $2 AND folder_id = $3 AND lease_holder = $4 RETURNING failures`,
      [orbitId, connectionId, folderId, holder, why.slice(0, 500), at, JSON.stringify(unreadable)],
    );
    return r === null ? 0 : Number(r.failures);
  }

  // The mailbox's provider asked Orbit Web to wait: none of the connection's folders is read before `until`.
  async wait(orbitId: string, connectionId: string, until: string): Promise<void> {
    await this.db.run("UPDATE email.sync_state SET wait_until = GREATEST(wait_until, $3::timestamptz) WHERE account_id = $1 AND connection_id = $2", [orbitId, connectionId, until]);
  }

  // A sync's hold let go.
  async release(orbitId: string, connectionId: string, folderId: string, holder: string): Promise<void> {
    await this.db.run("UPDATE email.sync_state SET lease_until = NULL, lease_holder = NULL WHERE account_id = $1 AND connection_id = $2 AND folder_id = $3 AND lease_holder = $4", [orbitId, connectionId, folderId, holder]);
  }

  // The folders these sources watch, with how their sync stands.
  async describe(orbitId: string, sourceIds: readonly string[]): Promise<Map<string, SourceMailboxView>> {
    if (sourceIds.length === 0) return new Map();
    const rows = await this.db.query(
      `SELECT w.source_id, w.connection_id, w.folder_id, w.folder_name, c.provider, c.mailbox, c.state, st.last_synced_at, st.failures, st.last_error, st.resyncs,
              st.passed_over, st.last_passed_over
         FROM email.watched_folders w
         JOIN email.connections c ON c.account_id = w.account_id AND c.id = w.connection_id
         LEFT JOIN email.sync_state st ON st.account_id = w.account_id AND st.connection_id = w.connection_id AND st.folder_id = w.folder_id
        WHERE w.account_id = $1 AND w.source_id = ANY($2::uuid[])`,
      [orbitId, sourceIds],
    );
    return new Map(
      rows.map((r) => [
        s(r.source_id),
        {
          connectionId: s(r.connection_id),
          provider: s(r.provider) as EmailProviderKind,
          mailbox: s(r.mailbox),
          connectionState: s(r.state) as EmailConnectionState,
          folderId: s(r.folder_id),
          folderName: s(r.folder_name),
          lastSyncedAt: maybe(r.last_synced_at),
          failures: Number(r.failures ?? 0),
          lastError: maybe(r.last_error),
          resyncs: Number(r.resyncs ?? 0),
          passedOver: Number(r.passed_over ?? 0),
          lastPassedOver: maybe(r.last_passed_over),
        },
      ]),
    );
  }

  // Whether an employee holds a live grant on the folder an email source watches (null: the source watches none).
  async standing(orbitId: string, sourceId: string, employeeId: string): Promise<WatchStanding | null> {
    const r = await this.db.one(
      `SELECT w.folder_name, c.mailbox, c.state, c.can_read,
              EXISTS (SELECT 1 FROM email.mailbox_grants g
                       WHERE g.account_id = w.account_id AND g.employee_id = $3 AND g.connection_id = w.connection_id
                         AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now()) AND w.folder_id = ANY (g.folder_ids)) AS granted
         FROM email.watched_folders w
         JOIN email.connections c ON c.account_id = w.account_id AND c.id = w.connection_id
        WHERE w.account_id = $1 AND w.source_id = $2`,
      [orbitId, sourceId, employeeId],
    );
    if (r === null) return null;
    return { mailbox: s(r.mailbox), folderName: s(r.folder_name), connectionState: s(r.state) as EmailConnectionState, canRead: r.can_read === true, granted: r.granted === true };
  }
}
