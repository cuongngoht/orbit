// WHAT TODAY FOUND, as it is kept: each object once for the connection that proves the right to read it (today.items),
// each time it was the person's (today.rounds), which sources found it and why (today.item_matches), and what changed of
// it (today.item_events). Every method takes the account first.
//
// An account's items are written by one transaction at a time (`hold`, which every writer calls before it reads what is
// known): the numbers of their events are then in the order they were committed in, so whoever read up to one -- a page, a
// briefing -- has read all before it.
import { Inject, Injectable } from "@nestjs/common";
import type { TodayItemKind, TodayItemStatus, TodayProvider, TodayReason } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { Db, jsonParam, type Param, type Row } from "../../../infra/db/db.js";
import type { KnownObject } from "../application/provider.port.js";
import type { Conclusion, Facts, KnownItem, NewRound, Observation } from "../domain/observation.js";

const maybe = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const flag = (v: unknown): boolean | null => (v === null || v === undefined ? null : v === true);

// The transaction-long lock of an account's items and events.
export const eventsLock = (orbitId: string): string => `today:events:${orbitId}`;
export const HOLD_EVENTS = "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))";

// Where something was found, and why it is the person's there.
export interface FoundIn {
  orbitId: string;
  provider: TodayProvider;
  connectionId: string;
  sourceId: string;
  reason: TodayReason;
}

export interface KeptConversation {
  id: string;
  connectionId: string;
  objectKey: string;
  round: number;
  version: number;
  // Its round is under way; when the last message that waits in it was written; and up to when its person said that they
  // are done with it.
  open: boolean;
  lastAt: string | null;
  handledAt: string | null;
}

type KeptFacts = Facts & { order: number };

const factsOfRow = (r: Row): KeptFacts => ({
  label: String(r.label),
  title: String(r.title),
  url: String(r.url),
  place: String(r.place),
  itemType: maybe(r.item_type),
  providerState: String(r.provider_state),
  author: maybe(r.author),
  assignee: maybe(r.assignee),
  dueAt: maybe(r.due_at),
  dueFrom: maybe(r.due_from),
  baseRef: maybe(r.base_ref),
  baseSha: maybe(r.base_sha),
  headSha: maybe(r.head_sha),
  isDraft: flag(r.is_draft),
  isFork: flag(r.is_fork),
  messages: r.talk_messages === null ? null : Number(r.talk_messages),
  lastMessageAt: maybe(r.talk_last_at),
  mention: flag(r.talk_mention),
  excerpt: maybe(r.talk_excerpt),
  createdAt: maybe(r.provider_created_at),
  revision: String(r.revision),
  order: Number(r.revision_order),
});

// Each fact in its column.
const FACTS: readonly [string, (f: KeptFacts) => Param][] = [
  ["label", (f) => f.label],
  ["title", (f) => f.title],
  ["url", (f) => f.url],
  ["place", (f) => f.place],
  ["item_type", (f) => f.itemType],
  ["provider_state", (f) => f.providerState],
  ["author", (f) => f.author],
  ["assignee", (f) => f.assignee],
  ["due_at", (f) => f.dueAt],
  ["due_from", (f) => f.dueFrom],
  ["base_ref", (f) => f.baseRef],
  ["base_sha", (f) => f.baseSha],
  ["head_sha", (f) => f.headSha],
  ["is_draft", (f) => f.isDraft],
  ["is_fork", (f) => f.isFork],
  ["talk_messages", (f) => f.messages],
  ["talk_last_at", (f) => f.lastMessageAt],
  ["talk_mention", (f) => f.mention],
  ["talk_excerpt", (f) => f.excerpt],
  ["provider_created_at", (f) => f.createdAt],
  ["revision", (f) => f.revision],
  ["revision_order", (f) => f.order],
];
const FACT_COLUMNS = FACTS.map(([name]) => name);
const factParams = (f: KeptFacts): Param[] => FACTS.map(([, of]) => of(f));

const knownOf = (r: Row): KnownItem => ({
  id: String(r.id),
  objectKey: String(r.object_key),
  kind: String(r.kind) as TodayItemKind,
  facts: factsOfRow(r),
  askedAt: String(r.asked_at),
  status: String(r.status) as TodayItemStatus,
  round: { number: Number(r.round), open: r.round_open === true, startedAt: String(r.round_started_at) },
  emptied: r.emptied_at !== null,
  handledAt: maybe(r.handled_at),
  kept: r.kept as KnownItem["kept"],
  givenUpTo: maybe(r.given_up_to),
});

// What the person planned with a conversation this time it is theirs, by how long it stays on their list for that; or that
// work was made of it, and did not come to nothing.
const KEPT = `CASE WHEN i.kind = 'conversation' THEN coalesce(
             (SELECT CASE WHEN p.pinned OR p.waiting_on IS NOT NULL THEN 'until_done' WHEN p.slot_start IS NOT NULL OR p.snoozed_until IS NOT NULL THEN 'until_answered' END
                FROM today.personal_states p WHERE p.account_id = i.account_id AND p.item_id = i.id AND p.round = i.round),
             (SELECT 'until_answered' FROM today.links l LEFT JOIN workforce.missions m ON m.account_id = l.account_id AND m.id = l.mission_id
               WHERE l.account_id = i.account_id AND l.item_id = i.id AND l.round = i.round AND l.state = 'active' AND (m.id IS NULL OR m.state IN ('open', 'completed')) LIMIT 1)) END`;
// Up to when what was written there was given away with work that goes on.
const GIVEN = `CASE WHEN i.kind = 'conversation' THEN (
             SELECT max(l.known_message_at) FROM today.links l JOIN workforce.missions m ON m.account_id = l.account_id AND m.id = l.mission_id AND m.state = 'open'
              WHERE l.account_id = i.account_id AND l.item_id = i.id AND l.state = 'active') END`;

@Injectable()
export class TodayItemRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // No other transaction writes the account's items until this one ends.
  async hold(orbitId: string): Promise<void> {
    await this.db.query(HOLD_EVENTS, [eventsLock(orbitId)]);
  }

  // What is kept of these objects, by key.
  async known(orbitId: string, connectionId: string, keys: readonly string[]): Promise<Map<string, KnownItem>> {
    if (keys.length === 0) return new Map();
    const rows = await this.db.query(
      `SELECT i.*, r.started_at AS round_started_at, r.ended_at IS NULL AS round_open, ${KEPT} AS kept, ${GIVEN} AS given_up_to FROM today.items i
         JOIN today.rounds r ON r.account_id = i.account_id AND r.item_id = i.id AND r.number = i.round
        WHERE i.account_id = $1 AND i.connection_id = $2 AND i.object_key = ANY($3::text[])`,
      [orbitId, connectionId, keys],
    );
    return new Map(rows.map((r) => [String(r.object_key), knownOf(r)]));
  }

  // Which of these have been read since then.
  async readSince(orbitId: string, connectionId: string, keys: readonly string[], since: string): Promise<Set<string>> {
    if (keys.length === 0) return new Set();
    const rows = await this.db.query("SELECT object_key FROM today.items WHERE account_id = $1 AND connection_id = $2 AND object_key = ANY($3::text[]) AND asked_at >= $4", [orbitId, connectionId, keys, since]);
    return new Set(rows.map((r) => String(r.object_key)));
  }

  // ---- a conversation, by its id here ---------------------------------------------------------------------------------------

  async conversation(orbitId: string, id: string): Promise<KeptConversation | null> {
    const r = await this.db.one(
      `SELECT i.connection_id, i.object_key, i.round, i.version, i.talk_last_at, i.handled_at, r.ended_at IS NULL AS open FROM today.items i
         JOIN today.rounds r ON r.account_id = i.account_id AND r.item_id = i.id AND r.number = i.round
        WHERE i.account_id = $1 AND i.id = $2 AND i.kind = 'conversation'`,
      [orbitId, id],
    );
    if (r === null) return null;
    return { id, connectionId: String(r.connection_id), objectKey: String(r.object_key), round: Number(r.round), version: Number(r.version), open: r.open === true, lastAt: maybe(r.talk_last_at), handledAt: maybe(r.handled_at) };
  }

  // Its person is done with it, up to then (null: with nothing new): the round under way ends, and of what was written
  // nothing is kept.
  async handled(orbitId: string, c: KeptConversation, upTo: string | null, now: string): Promise<void> {
    await this.db.run(
      `UPDATE today.items SET status = 'handled', status_at = $4, handled_at = coalesce($3, handled_at), author = NULL, talk_messages = 0, talk_last_at = NULL, talk_mention = false, talk_excerpt = NULL, version = version + 1
        WHERE account_id = $1 AND id = $2`,
      [orbitId, c.id, upTo, now],
    );
    await this.db.run("UPDATE today.rounds SET ended_at = $4, ended_reason = 'handled' WHERE account_id = $1 AND item_id = $2 AND number = $3 AND ended_at IS NULL", [orbitId, c.id, c.round, now]);
    await this.db.run("UPDATE today.item_matches SET matching = false WHERE account_id = $1 AND item_id = $2", [orbitId, c.id]);
    await this.db.run("INSERT INTO today.item_events (account_id, item_id, round, type, detail, observed_at) VALUES ($1, $2, $3, 'round_ended', $4::jsonb, $5)", [orbitId, c.id, c.round, jsonParam({ reason: "handled" }), now]);
  }

  // ---- what one answer said ---------------------------------------------------------------------------------------------

  // An object seen for the first time. Returns its id here.
  async insert(at: FoundIn, o: Observation, c: Conclusion, askedAt: string, now: string): Promise<string> {
    const id = randomUUID();
    const facts = c.facts as KeptFacts;
    const values = factParams(facts);
    await this.db.run(
      `INSERT INTO today.items (id, account_id, connection_id, provider, kind, object_key, asked_at, status, status_at, round, first_seen_at, last_seen_at, verified_at, ${FACT_COLUMNS.join(", ")})
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 1, $9, $9, $9, ${values.map((_, i) => `$${i + 10}`).join(", ")})`,
      [id, at.orbitId, at.connectionId, at.provider, o.kind, o.objectKey, askedAt, c.status, now, ...values],
    );
    await this.told(at, id, 0, c, now);
    return id;
  }

  // What an answer concluded of an object that is known. Of a message only what waits is kept: over, or not to be seen any
  // more, its words go.
  async update(at: FoundIn, known: KnownItem, c: Conclusion, askedAt: string, now: string): Promise<void> {
    const facts = c.facts === null ? [] : factParams(c.facts);
    const columns = facts.length === 0 ? ", talk_excerpt = CASE WHEN $3 IN ('open', 'unknown') THEN talk_excerpt END" : `, asked_at = $6, emptied_at = NULL, ${FACT_COLUMNS.map((name, i) => `${name} = $${i + 7}`).join(", ")}`;
    await this.db.run(
      `UPDATE today.items SET status = $3, status_at = CASE WHEN status = $3 THEN status_at ELSE $4 END, round = $5, verified_at = CASE WHEN $3 = 'unknown' THEN verified_at ELSE $4 END, version = version + 1${columns}
        WHERE account_id = $1 AND id = $2`,
      [at.orbitId, known.id, c.status, now, c.begins?.number ?? known.round.number, ...(facts.length === 0 ? [] : [askedAt, ...facts])],
    );
    await this.told(at, known.id, known.round.number, c, now);
  }

  // The rounds and the events of a conclusion: an event belongs to the round it happened in -- the one that ended, or the
  // one that began.
  private async told(at: FoundIn, itemId: string, round: number, c: Conclusion, now: string): Promise<void> {
    if (c.ends !== null) await this.db.run("UPDATE today.rounds SET ended_at = $4, ended_reason = $5 WHERE account_id = $1 AND item_id = $2 AND number = $3 AND ended_at IS NULL", [at.orbitId, itemId, round, now, c.ends]);
    if (c.begins !== null) await this.begun(at, itemId, c.begins);
    for (const e of c.events) {
      const of = c.begins !== null && ["found", "round_started"].includes(e.type) ? c.begins.number : round;
      await this.db.run("INSERT INTO today.item_events (account_id, item_id, source_id, round, type, detail, observed_at) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)", [at.orbitId, itemId, at.sourceId, of, e.type, jsonParam(e.detail), now]);
    }
  }

  private async begun(at: FoundIn, itemId: string, r: NewRound): Promise<void> {
    await this.db.run("INSERT INTO today.rounds (account_id, item_id, number, reason, started_at, started_basis, requested_by) VALUES ($1, $2, $3, $4, $5, $6, $7)", [at.orbitId, itemId, r.number, at.reason, r.startedAt, r.basis, r.requestedBy?.slice(0, 200) ?? null]);
  }

  // Seen again, and nothing new of them: when that was, and how newer answers are told from it.
  async verified(orbitId: string, seen: readonly { id: string; order: number }[], askedAt: string, now: string): Promise<void> {
    if (seen.length === 0) return;
    await this.db.run(
      `UPDATE today.items i SET last_seen_at = $4, verified_at = $4, asked_at = $5, revision_order = v.ord FROM unnest($2::uuid[], $3::bigint[]) AS v(id, ord)
        WHERE i.account_id = $1 AND i.id = v.id`,
      [orbitId, seen.map((s) => s.id), seen.map((s) => s.order), now, askedAt],
    );
  }

  // ---- where they were found --------------------------------------------------------------------------------------------

  // Listed there by this pass (or read there by their id, as good as listed).
  async matched(at: FoundIn, ids: readonly string[], pass: number, now: string): Promise<void> {
    if (ids.length === 0) return;
    await this.db.run(
      `INSERT INTO today.item_matches (account_id, item_id, source_id, reason, pass, matching, first_seen_at, last_seen_at) SELECT $1, v.id, $3, $4, $5, true, $6, $6 FROM unnest($2::uuid[]) AS v(id)
       ON CONFLICT (account_id, item_id, source_id, reason) DO UPDATE SET pass = $5, matching = true, last_seen_at = $6`,
      [at.orbitId, ids, at.sourceId, at.reason, pass, now],
    );
    await this.db.run("UPDATE today.items SET last_seen_at = $3 WHERE account_id = $1 AND id = ANY($2::uuid[]) AND last_seen_at < $3", [at.orbitId, ids, now]);
  }

  // Listed by an answer older than what is known of them: this pass has not missed them, and says no more.
  async listed(at: FoundIn, ids: readonly string[], pass: number): Promise<void> {
    if (ids.length > 0) await this.db.run("UPDATE today.item_matches SET pass = $5 WHERE account_id = $1 AND item_id = ANY($2::uuid[]) AND source_id = $3 AND reason = $4 AND matching", [at.orbitId, ids, at.sourceId, at.reason, pass]);
  }

  // Not the person's there any more, as the object itself said.
  async unmatched(at: FoundIn, ids: readonly string[]): Promise<void> {
    if (ids.length > 0) await this.db.run("UPDATE today.item_matches SET matching = false WHERE account_id = $1 AND item_id = ANY($2::uuid[]) AND source_id = $3 AND reason = $4", [at.orbitId, ids, at.sourceId, at.reason]);
  }

  // Which of these are the person's by something else that is read: another source, or another reason.
  async elsewhere(at: FoundIn, ids: readonly string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await this.db.query(
      `SELECT DISTINCT m.item_id FROM today.item_matches m JOIN today.sources s ON s.account_id = m.account_id AND s.id = m.source_id AND s.state = 'active'
        WHERE m.account_id = $1 AND m.item_id = ANY($2::uuid[]) AND m.matching AND (m.source_id, m.reason) <> ($3::uuid, $4)`,
      [at.orbitId, ids, at.sourceId, at.reason],
    );
    return new Set(rows.map((r) => String(r.item_id)));
  }

  // Those found there before, which the pass did not list: each is asked for by its id. One that could not be read the
  // last time comes after the others.
  async absent(at: FoundIn, pass: number, limit: number): Promise<KnownObject[]> {
    const rows = await this.db.query(
      `SELECT i.object_key, r.started_at FROM today.item_matches m
         JOIN today.items i ON i.account_id = m.account_id AND i.id = m.item_id
         JOIN today.rounds r ON r.account_id = i.account_id AND r.item_id = i.id AND r.number = i.round
        WHERE m.account_id = $1 AND m.source_id = $2 AND m.reason = $3 AND m.matching AND m.pass < $4
        ORDER BY i.status = 'unknown', m.last_seen_at, i.id LIMIT $5`,
      [at.orbitId, at.sourceId, at.reason, pass, limit],
    );
    return rows.map((r) => ({ objectKey: String(r.object_key), roundStartedAt: String(r.started_at) }));
  }

  // Whether the source's last whole list, unchanged, says everything of what was found there: each of them open, and with
  // its text.
  async listSaysAll(at: FoundIn): Promise<boolean> {
    const r = await this.db.one(
      `SELECT 1 FROM today.item_matches m JOIN today.items i ON i.account_id = m.account_id AND i.id = m.item_id
        WHERE m.account_id = $1 AND m.source_id = $2 AND m.reason = $3 AND m.matching AND (i.status <> 'open' OR i.emptied_at IS NOT NULL) LIMIT 1`,
      [at.orbitId, at.sourceId, at.reason],
    );
    return r === null;
  }

  // The whole list, unchanged since the last pass: every one of them was seen again. Returns how many.
  async seenAgain(at: FoundIn, pass: number, askedAt: string, now: string): Promise<number> {
    return this.db.run(
      `WITH seen AS (UPDATE today.item_matches SET pass = $4, last_seen_at = $6 WHERE account_id = $1 AND source_id = $2 AND reason = $3 AND matching RETURNING item_id)
       UPDATE today.items i SET last_seen_at = $6, verified_at = $6, asked_at = $5 FROM seen WHERE i.account_id = $1 AND i.id = seen.item_id`,
      [at.orbitId, at.sourceId, at.reason, pass, askedAt, now],
    );
  }
}
