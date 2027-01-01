// INCOMING EVENTS' ROWS (0.8.2): one row per event a source sent, once per (source, the event's own id) -- and, for a
// GitHub event, once per (source, its body), since GitHub signs its body alone -- the row is what keeps a replayed event
// from being taken twice, for as long as it is kept, which outlives what the event said (its projection is cleared
// first, its row removed long after). Its body is never kept: a digest and a size.
import { Inject, Injectable } from "@nestjs/common";
import type { EventProjection, EventSourceKind, IgnoredReason, IncomingEventState, IncomingEventView } from "@orbit-web/contracts";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";
import { settingsOf } from "./sources.repository.js";

const s = (v: unknown): string => String(v);
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const maybeIso = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));

export interface NewEvent {
  id: string;
  accountId: string;
  sourceId: string;
  sourceRevision: number;
  externalEventId: string;
  eventType: string;
  occurredAt: string | null;
  receivedAt: string;
  payloadDigest: string;
  payloadBytes: number;
  // What else names the event: a GitHub event's body digest (null for any other's).
  bodyKey: string | null;
  projection: EventProjection | null;
  correlationId: string | null;
  causalDepth: number;
  state: "received" | "ignored";
  ignoredReason: IgnoredReason | null;
}

export interface PriorEvent {
  id: string;
  state: IncomingEventState;
  payloadDigest: string;
}

// An event as its rules read it: what it is, its fields (null once cleared), how deep in automation it is, and how many
// rules one event may start work through -- as its source stood when it was received.
export interface EventForRules {
  id: string;
  sourceId: string;
  eventType: string;
  receivedAt: string;
  state: IncomingEventState;
  projection: EventProjection | null;
  causalDepth: number;
  correlationId: string | null;
  matchesPerEvent: number;
}

// An event as somebody who listens to its source reads it.
export interface EventHeard {
  id: string;
  eventType: string;
  receivedAt: string;
  projection: EventProjection | null;
  causalDepth: number;
  correlationId: string | null;
}

// `withProjection`: one event, read whole; a list shows no event's fields (they are read one event at a time).
const viewOf = (r: Row, withProjection: boolean): IncomingEventView => ({
  id: s(r.id),
  sourceId: s(r.source_id),
  sourceName: s(r.source_name),
  sourceKind: s(r.source_kind) as EventSourceKind,
  eventType: s(r.event_type),
  externalEventId: s(r.external_event_id),
  occurredAt: maybeIso(r.occurred_at),
  receivedAt: iso(r.received_at),
  payloadBytes: Number(r.payload_bytes),
  payloadDigest: s(r.payload_digest),
  causalDepth: Number(r.causal_depth),
  correlationId: r.correlation_id === null ? null : s(r.correlation_id),
  state: s(r.state) as IncomingEventState,
  ignoredReason: r.ignored_reason === null ? null : (s(r.ignored_reason) as IgnoredReason),
  matched: Number(r.matched),
  evaluatedAt: maybeIso(r.evaluated_at),
  projection: withProjection ? ((r.projection ?? null) as EventProjection | null) : null,
});

const WITH_SOURCE = `SELECT e.*, src.name AS source_name, src.kind AS source_kind FROM automation.incoming_events e
  JOIN automation.event_sources src ON src.account_id = e.account_id AND src.id = e.source_id`;

@Injectable()
export class IncomingEventRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // The event, once: a second event of the source under the same id -- or a GitHub event's same body -- is not kept
  // (false), whatever it says.
  async insert(e: NewEvent): Promise<boolean> {
    const r = await this.db.one(
      `INSERT INTO automation.incoming_events (id, account_id, source_id, source_revision, external_event_id, event_type, occurred_at, received_at, payload_digest, payload_bytes, body_key, projection, correlation_id, causal_depth, state, ignored_reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14, $15, $16)
       ON CONFLICT DO NOTHING RETURNING id`,
      [e.id, e.accountId, e.sourceId, e.sourceRevision, e.externalEventId, e.eventType, e.occurredAt, e.receivedAt, e.payloadDigest, e.payloadBytes, e.bodyKey, e.projection === null ? null : jsonParam(e.projection), e.correlationId, e.causalDepth, e.state, e.ignoredReason],
    );
    return r !== null;
  }

  // The event a source already sent under an id -- else, when the event has one, under its body key.
  async prior(accountId: string, sourceId: string, externalEventId: string, bodyKey: string | null): Promise<PriorEvent | null> {
    const r = await this.db.one(
      `SELECT id, state, payload_digest FROM automation.incoming_events
        WHERE account_id = $1 AND source_id = $2 AND (external_event_id = $3 OR ($4::text IS NOT NULL AND body_key = $4::text))
        ORDER BY external_event_id = $3 DESC LIMIT 1`,
      [accountId, sourceId, externalEventId, bodyKey],
    );
    return r === null ? null : { id: s(r.id), state: s(r.state) as IncomingEventState, payloadDigest: s(r.payload_digest) };
  }

  async view(orbitId: string, id: string): Promise<IncomingEventView | null> {
    const r = await this.db.one(`${WITH_SOURCE} WHERE e.account_id = $1 AND e.id = $2`, [orbitId, id]);
    return r === null ? null : viewOf(r, true);
  }

  // The event as rules read it -- `lock`: held for its evaluation until the transaction ends (a change that keeps its key,
  // so the executions that name it are kept meanwhile), and read after it is held, in a statement of its own.
  async forRules(orbitId: string, id: string, lock = false): Promise<EventForRules | null> {
    if (lock) await this.db.query("SELECT 1 FROM automation.incoming_events WHERE account_id = $1 AND id = $2 FOR NO KEY UPDATE", [orbitId, id]);
    const r = await this.db.one(
      `SELECT e.id, e.source_id, e.event_type, e.received_at, e.state, e.projection, e.causal_depth, e.correlation_id, rv.settings
         FROM automation.incoming_events e
         JOIN automation.event_source_revisions rv ON rv.account_id = e.account_id AND rv.source_id = e.source_id AND rv.revision = e.source_revision
        WHERE e.account_id = $1 AND e.id = $2`,
      [orbitId, id],
    );
    if (r === null) return null;
    return {
      id: s(r.id),
      sourceId: s(r.source_id),
      eventType: s(r.event_type),
      receivedAt: iso(r.received_at),
      state: s(r.state) as IncomingEventState,
      projection: (r.projection ?? null) as EventProjection | null,
      causalDepth: Number(r.causal_depth),
      correlationId: r.correlation_id === null ? null : s(r.correlation_id),
      matchesPerEvent: settingsOf(r.settings).matchesPerEvent,
    };
  }

  // What a source took from one moment to another, in the order it came (what it ignored is none of it): the first `page` of
  // it, and whatever came in the same moment as the last of them, so whoever reads on reads on from the next moment.
  async heard(orbitId: string, sourceId: string, from: string, until: string, page: number): Promise<EventHeard[]> {
    const rows = await this.db.query(
      `SELECT * FROM (SELECT id, event_type, received_at, projection, causal_depth, correlation_id FROM automation.incoming_events
        WHERE account_id = $1 AND source_id = $2 AND received_at >= $3 AND received_at <= $4 AND state <> 'ignored' ORDER BY received_at FETCH FIRST $5 ROWS WITH TIES) x ORDER BY received_at, id`,
      [orbitId, sourceId, from, until, page],
    );
    return rows.map((r) => ({ id: s(r.id), eventType: s(r.event_type), receivedAt: iso(r.received_at), projection: (r.projection ?? null) as EventProjection | null, causalDepth: Number(r.causal_depth), correlationId: r.correlation_id === null ? null : s(r.correlation_id) }));
  }

  // Its rules were asked: `matched` of them took it (the rest of what matched is skipped). Once: an event evaluated is
  // never evaluated again.
  async evaluated(orbitId: string, id: string, matched: number, at: string): Promise<void> {
    await this.db.query("UPDATE automation.incoming_events SET state = 'evaluated', matched = $3, evaluated_at = $4 WHERE account_id = $1 AND id = $2 AND state = 'received'", [orbitId, id, matched, at]);
  }

  // Newest first, a page at a time (`cursor`: the last event of the page before).
  async page(orbitId: string, q: { sourceId: string | null; state: IncomingEventState | null; cursor: { at: string; id: string } | null; limit: number }): Promise<IncomingEventView[]> {
    const rows = await this.db.query(
      `${WITH_SOURCE}
        WHERE e.account_id = $1 AND ($2::uuid IS NULL OR e.source_id = $2::uuid) AND ($3::text IS NULL OR e.state = $3::text)
          AND ($4::timestamptz IS NULL OR (e.received_at, e.id) < ($4::timestamptz, $5::uuid))
        ORDER BY e.received_at DESC, e.id DESC LIMIT $6`,
      [orbitId, q.sourceId, q.state, q.cursor?.at ?? null, q.cursor?.id ?? null, q.limit],
    );
    return rows.map((r) => viewOf(r, false));
  }
}
