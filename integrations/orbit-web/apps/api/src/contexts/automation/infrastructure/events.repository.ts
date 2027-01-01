// INCOMING EVENTS' ROWS (0.8.2): one row per event a source sent, once per (source, the event's own id) -- and, for a
// GitHub event, once per (source, its body), since GitHub signs its body alone -- the row is what keeps a replayed event
// from being taken twice, for as long as it is kept, which outlives what the event said (its projection is cleared
// first, its row removed long after). Its body is never kept: a digest and a size.
import { Inject, Injectable } from "@nestjs/common";
import type { EventProjection, EventSourceKind, IgnoredReason, IncomingEventState, IncomingEventView } from "@orbit-web/contracts";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";
import type { ProviderNews, ToldOfThing } from "../domain/provider-news.js";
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
  // What a provider's event says of one thing of its, and where that is by name (any other's event: nothing).
  about?: { news: ProviderNews; area: string | null } | null;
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

const toldOf = (r: Row): ToldOfThing => ({
  id: s(r.id),
  receivedAt: iso(r.received_at),
  at: iso(r.thing_at),
  taken: r.state !== "ignored",
  causalDepth: Number(r.causal_depth),
  correlationId: r.correlation_id === null ? null : s(r.correlation_id),
  news: r.news as unknown as ProviderNews,
});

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
    const about = e.about ?? null;
    const r = await this.db.one(
      `INSERT INTO automation.incoming_events (id, account_id, source_id, source_revision, external_event_id, event_type, occurred_at, received_at, payload_digest, payload_bytes, body_key, projection, correlation_id, causal_depth, state, ignored_reason,
                                               news, thing, thing_at, area, says)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14, $15, $16, $17::jsonb, $18, $19, $20, $21)
       ON CONFLICT DO NOTHING RETURNING id`,
      [
        e.id, e.accountId, e.sourceId, e.sourceRevision, e.externalEventId, e.eventType, e.occurredAt, e.receivedAt, e.payloadDigest, e.payloadBytes, e.bodyKey, e.projection === null ? null : jsonParam(e.projection), e.correlationId, e.causalDepth, e.state, e.ignoredReason,
        about === null ? null : jsonParam(about.news), about?.news.thing ?? null, about === null ? null : (about.news.at ?? e.receivedAt), about?.area ?? null, about?.news.says ?? null,
      ],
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

  // ---- what a provider's events say of its things --------------------------------------------------------------------

  // Of which things something was said from one moment to another, in the order it came, and where: in these places, or
  // nobody knows where. (`page`: as for `heard`. What a source ignored is none of it.)
  async things(orbitId: string, sourceId: string, areas: readonly string[], from: string, until: string, page: number): Promise<{ thing: string; area: string | null; receivedAt: string }[]> {
    const rows = await this.db.query(
      `SELECT * FROM (SELECT thing, area, received_at, id FROM automation.incoming_events
        WHERE account_id = $1 AND source_id = $2 AND received_at >= $3 AND received_at <= $4 AND state <> 'ignored' AND news IS NOT NULL AND (area = ANY($5) OR area IS NULL) ORDER BY received_at FETCH FIRST $6 ROWS WITH TIES) x ORDER BY received_at, id`,
      [orbitId, sourceId, from, until, areas, page],
    );
    return rows.map((r) => ({ thing: s(r.thing), area: r.area === null ? null : s(r.area), receivedAt: iso(r.received_at) }));
  }

  // What was said of each of these, the newest first by when it was so, at most `each` of it.
  async histories(orbitId: string, sourceId: string, things: readonly string[], each: number): Promise<Map<string, ToldOfThing[]>> {
    const out = new Map<string, ToldOfThing[]>(things.map((t) => [t, []]));
    if (things.length === 0) return out;
    const rows = await this.db.query(
      `SELECT x.thing AS of_thing, e.* FROM unnest($3::text[]) AS x (thing) CROSS JOIN LATERAL (
         SELECT id, received_at, thing_at, state, causal_depth, correlation_id, news FROM automation.incoming_events
          WHERE account_id = $1 AND source_id = $2 AND thing = x.thing AND news IS NOT NULL ORDER BY thing_at DESC, received_at DESC, id LIMIT $4) e
        ORDER BY x.thing, e.thing_at DESC, e.received_at DESC, e.id`,
      [orbitId, sourceId, [...out.keys()], each],
    );
    for (const r of rows) out.get(s(r.of_thing))?.push(toldOf(r));
    return out;
  }

  // The issues and work items there that are open by the newest word on them, those longest without one first.
  async openItems(orbitId: string, sourceId: string, areas: readonly string[], limit: number): Promise<string[]> {
    const rows = await this.db.query(
      `SELECT thing FROM (SELECT DISTINCT ON (thing) thing, thing_at, area, news FROM automation.incoming_events
        WHERE account_id = $1 AND source_id = $2 AND news IS NOT NULL AND news->>'kind' IN ('issue', 'work_item') ORDER BY thing, thing_at DESC, received_at DESC, id) x
        WHERE (news->>'open')::boolean AND area = ANY($3) ORDER BY thing_at, thing LIMIT $4`,
      [orbitId, sourceId, areas, limit],
    );
    return rows.map((r) => s(r.thing));
  }

  // When each of these was reopened, as far back as its events are kept.
  async reopenings(orbitId: string, sourceId: string, things: readonly string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>(things.map((t) => [t, []]));
    const rows = things.length === 0 ? [] : await this.db.query("SELECT thing, thing_at FROM automation.incoming_events WHERE account_id = $1 AND source_id = $2 AND thing = ANY($3) AND says @> '{reopened}' ORDER BY thing, thing_at DESC", [orbitId, sourceId, [...out.keys()]]);
    for (const r of rows) out.get(s(r.thing))?.push(iso(r.thing_at));
    return out;
  }

  // The checks, workflows and builds there that failed at least so many times from `from` on and did not pass since: how
  // often, and since when they fail (they did not pass since then either), the one that failed last first.
  async failing(orbitId: string, sourceId: string, areas: readonly string[], from: string, times: number, limit: number): Promise<{ thing: string; times: number; since: string }[]> {
    const rows = await this.db.query(
      `SELECT x.thing, x.times, (SELECT min(f.thing_at) FROM automation.incoming_events f WHERE f.account_id = $1 AND f.source_id = $2 AND f.thing = x.thing AND f.says @> '{failed}' AND f.thing_at > COALESCE(x.passed, '-infinity')) AS since
         FROM (SELECT e.thing, e.passed, count(*) AS times, max(e.thing_at) AS last FROM (
                 SELECT i.thing, i.thing_at, (SELECT max(p.thing_at) FROM automation.incoming_events p WHERE p.account_id = i.account_id AND p.source_id = i.source_id AND p.thing = i.thing AND p.says @> '{passed}') AS passed
                   FROM automation.incoming_events i WHERE i.account_id = $1 AND i.source_id = $2 AND i.says @> '{failed}' AND i.thing_at >= $4 AND (i.area = ANY($3) OR i.area IS NULL)) e
                WHERE e.passed IS NULL OR e.thing_at > e.passed GROUP BY e.thing, e.passed HAVING count(*) >= $5) x
        ORDER BY x.last DESC, x.thing LIMIT $6`,
      [orbitId, sourceId, areas, from, times, limit],
    );
    return rows.map((r) => ({ thing: s(r.thing), times: Number(r.times), since: iso(r.since) }));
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
