// WHAT A PERSON'S LIST IS MADE OF, as Today keeps it: the items the sources that still prove the right to them find, the
// missions they were linked to, and what the person has seen of each. Read only, and always by the account; WHICH sources
// prove it is decided before (domain/showing.ts) and named to every query here.
import { Inject, Injectable } from "@nestjs/common";
import type {
  MissionState,
  TodayHistoryEntry,
  TodayItemKind,
  TodayLinkPurpose,
  TodayLinkView,
  TodayMission,
  TodayProvider,
  TodayReason,
  TodayRoundBasis,
  TodayRoundEnding,
  TodayRoundView,
  TodayTalk,
  TodayTalkType,
} from "@orbit-web/contracts";
import { Db, type Row } from "../../../infra/db/db.js";
import type { FoundItem } from "../domain/entry.js";
import { changeOf } from "./happenings.reader.js";

const maybe = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

// Of an item's rounds and links, how many are ever shown.
const LISTED = 50;
// What happened to Orbit's own access is no change of the item.
const NOT_OF_THE_ITEM = "('access_lost', 'access_back')";

// Beside what the list shows of an item, what only its own page does.
export interface ItemRecord {
  found: FoundItem;
  baseRef: string | null;
  headSha: string | null;
  fork: boolean;
  createdAt: string | null;
}

const talkOf = (r: Row): TodayTalk => ({
  type: String(r.item_type) as TodayTalkType,
  account: maybe(r.account_login),
  messages: Number(r.talk_messages),
  lastAt: maybe(r.talk_last_at),
  excerpt: maybe(r.talk_excerpt),
  mention: r.talk_mention === true,
});

const recordOf = (r: Row): ItemRecord => ({
  found: {
    id: String(r.id),
    provider: String(r.provider) as TodayProvider,
    kind: String(r.kind) as TodayItemKind,
    label: String(r.label),
    title: String(r.title),
    url: String(r.url),
    place: String(r.place),
    itemType: maybe(r.item_type),
    providerState: String(r.provider_state),
    draft: r.is_draft === true,
    author: maybe(r.author),
    assignee: maybe(r.assignee),
    dueAt: maybe(r.due_at),
    dueFrom: maybe(r.due_from),
    unsure: r.status === "unknown",
    checkedAt: String(r.verified_at),
    firstSeenAt: String(r.first_seen_at),
    watchedSince: maybe(r.watched_since),
    talk: r.kind === "conversation" ? talkOf(r) : null,
    round: {
      number: Number(r.round),
      reason: String(r.reason) as TodayReason,
      startedAt: String(r.started_at),
      basis: String(r.started_basis) as TodayRoundBasis,
      ended: r.ended_at === null ? null : { at: String(r.ended_at), how: String(r.ended_reason) as TodayRoundEnding },
    },
    sources: r.source_ids as string[],
    mission: null,
  },
  baseRef: maybe(r.base_ref),
  headSha: maybe(r.head_sha),
  fork: r.is_fork === true,
  createdAt: maybe(r.provider_created_at),
});

// Where an item is found, as whoever asks for it again names it. A conversation is asked for by itself.
export interface ItemPlace {
  itemId: string;
  objectKey: string;
  talk: boolean;
  connectionId: string;
  sourceId: string;
}

const placeOf = (r: Row): ItemPlace => ({ itemId: String(r.id), objectKey: String(r.object_key), talk: r.kind === "conversation", connectionId: String(r.connection_id), sourceId: String(r.source_id) });

const linkOf = (r: Row): TodayLinkView => ({
  id: String(r.id),
  purpose: String(r.purpose) as TodayLinkPurpose,
  round: Number(r.round),
  mission: r.mission_id === null ? null : { id: String(r.mission_id), title: String(r.mission_title), state: String(r.mission_state) as MissionState },
  requirementId: maybe(r.requirement_id),
  orderId: maybe(r.order_id),
  linkedAt: String(r.created_at),
  changedSince: r.changed === true,
});

@Injectable()
export class TodayBoardReader {
  constructor(@Inject(Db) private readonly db: Db) {}

  // The items that are the person's now, and those that ended since then, as far as one of these sources finds them -- or,
  // of one that ended, found it. What a connection's end took is not among them. `only`: these of them. A conversation
  // says which account it was written to when the person has several.
  async items(orbitId: string, sources: readonly string[], endedSince: string, only: readonly string[] | null = null): Promise<ItemRecord[]> {
    if (sources.length === 0 || only?.length === 0) return [];
    const rows = await this.db.query(
      `SELECT i.*, r.reason, r.started_at, r.started_basis, r.ended_at, r.ended_reason, f.source_ids, f.watched_since, t.login AS account_login
         FROM today.items i
         JOIN today.rounds r ON r.account_id = i.account_id AND r.item_id = i.id AND r.number = i.round
         CROSS JOIN LATERAL (SELECT array_agg(DISTINCT m.source_id::text) AS source_ids, min(s.created_at) AS watched_since
                               FROM today.item_matches m JOIN today.sources s ON s.account_id = m.account_id AND s.id = m.source_id
                              WHERE m.account_id = i.account_id AND m.item_id = i.id AND m.source_id = ANY($2::uuid[]) AND (m.matching OR r.ended_at IS NOT NULL)) f
         LEFT JOIN LATERAL (SELECT max(c.login) FILTER (WHERE c.id = i.connection_id) AS login FROM today.connections c
                             WHERE c.account_id = i.account_id AND c.provider = 'microsoft_teams' AND c.state <> 'ended' HAVING count(*) > 1) t ON i.kind = 'conversation'
        WHERE i.account_id = $1 AND i.emptied_at IS NULL AND f.source_ids IS NOT NULL AND ($4::uuid[] IS NULL OR i.id = ANY($4))
          AND ((i.status IN ('open', 'unknown') AND r.ended_at IS NULL) OR (i.status <> 'access_lost' AND r.ended_at >= $3 AND r.ended_reason <> 'connection_ended'))`,
      [orbitId, sources, endedSince, only],
    );
    return rows.map(recordOf);
  }

  // How many that were the person's when they were last read are not shown: none of these sources finds them, and one the
  // person still wants read did.
  async hidden(orbitId: string, sources: readonly string[]): Promise<number> {
    const r = await this.db.one(
      `SELECT count(*) AS n FROM today.items i JOIN today.connections c ON c.account_id = i.account_id AND c.id = i.connection_id AND c.state <> 'ended'
        WHERE i.account_id = $1 AND i.status IN ('open', 'unknown', 'access_lost')
          AND EXISTS (SELECT 1 FROM today.item_matches m JOIN today.sources s ON s.account_id = m.account_id AND s.id = m.source_id AND s.state NOT IN ('removed', 'paused')
                       WHERE m.account_id = i.account_id AND m.item_id = i.id AND m.matching)
          AND NOT EXISTS (SELECT 1 FROM today.item_matches m WHERE m.account_id = i.account_id AND m.item_id = i.id AND m.matching AND m.source_id = ANY($2::uuid[]))`,
      [orbitId, sources],
    );
    return Number(r?.n ?? 0);
  }

  // The sources that find each of these, whatever they prove now.
  async foundBy(orbitId: string, itemIds: readonly string[]): Promise<Map<string, string[]>> {
    if (itemIds.length === 0) return new Map();
    const rows = await this.db.query(
      `SELECT m.item_id, array_agg(DISTINCT m.source_id::text) AS source_ids FROM today.item_matches m JOIN today.sources s ON s.account_id = m.account_id AND s.id = m.source_id AND s.state <> 'removed'
        WHERE m.account_id = $1 AND m.item_id = ANY($2::uuid[]) AND m.matching GROUP BY m.item_id`,
      [orbitId, itemIds],
    );
    return new Map(rows.map((r) => [String(r.item_id), r.source_ids as string[]]));
  }

  // Where each of these can be read again now: by every source that finds it and is read.
  async places(orbitId: string, itemIds: readonly string[]): Promise<ItemPlace[]> {
    if (itemIds.length === 0) return [];
    const rows = await this.db.query(
      `SELECT DISTINCT i.id, i.object_key, i.kind, s.connection_id, s.id AS source_id FROM today.items i
         JOIN today.item_matches m ON m.account_id = i.account_id AND m.item_id = i.id AND m.matching
         JOIN today.sources s ON s.account_id = m.account_id AND s.id = m.source_id AND s.state = 'active'
         JOIN today.connections c ON c.account_id = s.account_id AND c.id = s.connection_id AND c.state = 'connected'
        WHERE i.account_id = $1 AND i.id = ANY($2::uuid[]) ORDER BY i.id, s.id`,
      [orbitId, itemIds],
    );
    return rows.map(placeOf);
  }

  // The conversations that are the person's now and were last looked at before then, the one looked at longest ago first.
  async conversationsSeenBefore(orbitId: string, before: string, limit: number): Promise<string[]> {
    const rows = await this.db.query("SELECT id FROM today.items WHERE account_id = $1 AND kind = 'conversation' AND status IN ('open', 'unknown') AND verified_at < $2 ORDER BY verified_at, id LIMIT $3", [orbitId, before, limit]);
    return rows.map((r) => String(r.id));
  }

  // The mission each of these was linked to: one still at work, else one that came to a result, else the last there was.
  async missions(orbitId: string, itemIds: readonly string[]): Promise<Map<string, TodayMission>> {
    if (itemIds.length === 0) return new Map();
    const rows = await this.db.query(
      `SELECT DISTINCT ON (l.item_id) l.item_id, l.purpose, m.id, m.title, m.state FROM today.links l JOIN workforce.missions m ON m.account_id = l.account_id AND m.id = l.mission_id
        WHERE l.account_id = $1 AND l.item_id = ANY($2::uuid[]) AND l.state = 'active' ORDER BY l.item_id, array_position(ARRAY['open', 'completed'], m.state), l.created_at DESC, l.id`,
      [orbitId, itemIds],
    );
    return new Map(rows.map((r) => [String(r.item_id), { id: String(r.id), title: String(r.title), state: String(r.state) as MissionState, purpose: String(r.purpose) as TodayLinkPurpose }]));
  }

  // How far the person has seen each of these, and what happened to it since. One they never opened is not in it.
  async looks(orbitId: string, itemIds: readonly string[]): Promise<Map<string, { changes: number; readSeq: number; at: string }>> {
    if (itemIds.length === 0) return new Map();
    const rows = await this.db.query(
      `SELECT p.item_id, p.read_seq, p.read_at, (SELECT count(*) FROM today.item_events e WHERE e.account_id = p.account_id AND e.item_id = p.item_id AND e.seq > p.read_seq AND e.type NOT IN ${NOT_OF_THE_ITEM}) AS changes
         FROM today.personal_states p WHERE p.account_id = $1 AND p.item_id = ANY($2::uuid[]) AND p.read_at IS NOT NULL`,
      [orbitId, itemIds],
    );
    return new Map(rows.map((r) => [String(r.item_id), { changes: Number(r.changes), readSeq: Number(r.read_seq), at: String(r.read_at) }]));
  }

  // ---- one of them ------------------------------------------------------------------------------------------------------

  async rounds(orbitId: string, itemId: string): Promise<TodayRoundView[]> {
    const rows = await this.db.query("SELECT * FROM today.rounds WHERE account_id = $1 AND item_id = $2 ORDER BY number DESC LIMIT $3", [orbitId, itemId, LISTED]);
    return rows.map((r) => ({
      number: Number(r.number),
      reason: String(r.reason) as TodayReason,
      since: { at: String(r.started_at), basis: String(r.started_basis) as TodayRoundBasis },
      requestedBy: maybe(r.requested_by),
      endedAt: maybe(r.ended_at),
      ended: maybe(r.ended_reason) as TodayRoundEnding | null,
    }));
  }

  // What happened to it, the last first; what came after `readSeq` the person has not seen.
  async history(orbitId: string, itemId: string, readSeq: number, limit: number): Promise<TodayHistoryEntry[]> {
    const rows = await this.db.query("SELECT seq, round, type, detail, observed_at FROM today.item_events WHERE account_id = $1 AND item_id = $2 ORDER BY seq DESC LIMIT $3", [orbitId, itemId, limit]);
    return rows.map((r) => ({ ...changeOf(r), unseen: Number(r.seq) > readSeq }));
  }

  async links(orbitId: string, itemId: string): Promise<TodayLinkView[]> {
    const rows = await this.db.query(
      `SELECT l.*, l.item_revision <> i.revision AS changed, m.title AS mission_title, m.state AS mission_state FROM today.links l
         JOIN today.items i ON i.account_id = l.account_id AND i.id = l.item_id
         LEFT JOIN workforce.missions m ON m.account_id = l.account_id AND m.id = l.mission_id
        WHERE l.account_id = $1 AND l.item_id = $2 AND l.state = 'active' ORDER BY l.created_at DESC, l.id LIMIT $3`,
      [orbitId, itemId, LISTED],
    );
    return rows.map(linkOf);
  }

  // Whether the account has its company.
  async company(orbitId: string): Promise<boolean> {
    return (await this.db.one("SELECT 1 FROM workforce.offices WHERE account_id = $1", [orbitId])) !== null;
  }
}
