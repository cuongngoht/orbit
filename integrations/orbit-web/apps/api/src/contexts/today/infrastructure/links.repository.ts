// WHAT WAS MADE OF AN ITEM (today.links): the mission it was given as, a mission that was there already, or a software
// requirement drafted from it -- and the order that one's transfer made. An item is given once for each time it is the
// person's, and drafted once: the database holds that, whoever asks and however often. What followed another keeps the
// other, ended.
//
// Every writer holds the account's events first (TodayItemRepository.hold): the item, what happened to it and what was made
// of it are then written by one at a time.
import { Inject, Injectable } from "@nestjs/common";
import type { MissionState, RequirementState, TodayLinkPurpose } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { Db, type Row } from "../../../infra/db/db.js";
import type { Known } from "../domain/links.js";

const maybe = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

// Why a link is over while what it named is not: another took its place.
export const FOLLOWED = "followed";

export interface KeptLink {
  id: string;
  itemId: string;
  round: number;
  purpose: TodayLinkPurpose;
  active: boolean;
  knownSeq: number;
  knownMessageAt: string | null;
  version: number;
  mission: { id: string; title: string; state: MissionState } | null;
  requirement: { id: string; state: RequirementState } | null;
  orderId: string | null;
}

export interface NewLink {
  id: string;
  itemId: string;
  round: number;
  purpose: TodayLinkPurpose;
  missionId: string | null;
  requirementId: string | null;
  orderId: string | null;
  // The item as it is now, and the preview that was confirmed (null: none was needed).
  itemRevision: string;
  knownSeq: number;
  knownMessageAt: string | null;
  digest: string | null;
}

const linkOf = (r: Row): KeptLink => ({
  id: String(r.id),
  itemId: String(r.item_id),
  round: Number(r.round),
  purpose: String(r.purpose) as TodayLinkPurpose,
  active: r.state === "active",
  knownSeq: Number(r.known_seq),
  knownMessageAt: maybe(r.known_message_at),
  version: Number(r.version),
  mission: r.mission_id === null ? null : { id: String(r.mission_id), title: String(r.mission_title), state: String(r.mission_state) as MissionState },
  requirement: r.requirement_id === null ? null : { id: String(r.requirement_id), state: String(r.requirement_state) as RequirementState },
  orderId: maybe(r.order_id),
});

const LINKS = `SELECT l.*, m.title AS mission_title, m.state AS mission_state, q.state AS requirement_state FROM today.links l
  LEFT JOIN workforce.missions m ON m.account_id = l.account_id AND m.id = l.mission_id
  LEFT JOIN factory.requirements q ON q.account_id = l.account_id AND q.id = l.requirement_id`;

@Injectable()
export class TodayLinkRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  async get(orbitId: string, id: string): Promise<KeptLink | null> {
    const r = await this.db.one(`${LINKS} WHERE l.account_id = $1 AND l.id = $2`, [orbitId, id]);
    return r === null ? null : linkOf(r);
  }

  // What stands of an item now, the last made first.
  async standing(orbitId: string, itemId: string): Promise<KeptLink[]> {
    return (await this.db.query(`${LINKS} WHERE l.account_id = $1 AND l.item_id = $2 AND l.state = 'active' ORDER BY l.created_at DESC, l.id`, [orbitId, itemId])).map(linkOf);
  }

  async ofRequirement(orbitId: string, requirementId: string): Promise<KeptLink[]> {
    return (await this.db.query(`${LINKS} WHERE l.account_id = $1 AND l.requirement_id = $2 AND l.state = 'active' ORDER BY l.created_at, l.id`, [orbitId, requirementId])).map(linkOf);
  }

  // The last that happened to an item (0: nothing that is still kept).
  async lastSeq(orbitId: string, itemId: string): Promise<number> {
    return Number((await this.db.one("SELECT max(seq) AS seq FROM today.item_events WHERE account_id = $1 AND item_id = $2", [orbitId, itemId]))?.seq ?? 0);
  }

  async insert(orbitId: string, l: NewLink, by: string, at: string): Promise<void> {
    await this.db.run(
      `INSERT INTO today.links (id, account_id, item_id, round, purpose, mission_id, requirement_id, order_id, item_revision, known_seq, known_message_at, digest, state, created_at, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'active', $13, $14)`,
      [l.id, orbitId, l.itemId, l.round, l.purpose, l.missionId, l.requirementId, l.orderId, l.itemRevision, l.knownSeq, l.knownMessageAt, l.digest, at, by],
    );
  }

  async end(orbitId: string, id: string, reason: string, at: string): Promise<void> {
    await this.db.run("UPDATE today.links SET state = 'ended', ended_at = $3, ended_reason = $4, version = version + 1 WHERE account_id = $1 AND id = $2 AND state = 'active'", [orbitId, id, at, reason]);
  }

  // The person has looked at what became of the item up to there, and the work goes on as it is.
  async known(orbitId: string, id: string, { knownSeq, knownMessageAt }: Known): Promise<void> {
    await this.db.run("UPDATE today.links SET known_seq = GREATEST(known_seq, $3), known_message_at = coalesce($4, known_message_at), version = version + 1 WHERE account_id = $1 AND id = $2", [orbitId, id, knownSeq, knownMessageAt]);
  }

  // The requirement of a link was transferred: the order it became, and the mission that works on it. Another order of the
  // same requirement -- a later revision's -- takes the place of the one before. A person who tied that mission to the item
  // by hand meanwhile has it once.
  async ordered(orbitId: string, l: KeptLink, to: { orderId: string; missionId: string }, at: string): Promise<void> {
    await this.db.run("UPDATE today.links SET state = 'ended', ended_at = $4, ended_reason = $5, version = version + 1 WHERE account_id = $1 AND item_id = $2 AND mission_id = $3 AND purpose = 'mission' AND state = 'active'", [orbitId, l.itemId, to.missionId, at, FOLLOWED]);
    if (l.orderId === null) {
      await this.db.run("UPDATE today.links SET order_id = $3, mission_id = $4, version = version + 1 WHERE account_id = $1 AND id = $2", [orbitId, l.id, to.orderId, to.missionId]);
      return;
    }
    await this.end(orbitId, l.id, FOLLOWED, at);
    await this.db.run(
      `INSERT INTO today.links (id, account_id, item_id, round, purpose, mission_id, requirement_id, order_id, item_revision, known_seq, known_message_at, state, created_at, created_by)
       SELECT $3, account_id, item_id, round, purpose, $5, requirement_id, $4, item_revision, known_seq, known_message_at, 'active', $6, created_by FROM today.links WHERE account_id = $1 AND id = $2`,
      [orbitId, l.id, randomUUID(), to.orderId, to.missionId, at],
    );
  }
}
