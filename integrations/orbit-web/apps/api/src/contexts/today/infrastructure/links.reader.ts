// WHAT WAS MADE OF AN ITEM, as its page shows it: beside each link the mission as Work has it now -- who holds it, where it
// stands, what was handed in -- the record the company keeps of its result, and the requirement as the Factory has it. Each
// of these facts is read from whoever decides on it, and none is worked out from another. Read only.
import { Inject, Injectable } from "@nestjs/common";
import type { AssignmentState, MissionState, RecordPublicationState, RequirementState, TodayChange, TodayLinkedMission, TodayLinkedRequirement, TodayLinkPurpose, TodayMission, TodayNamedMission } from "@orbit-web/contracts";
import { Db, type Row } from "../../../infra/db/db.js";
import type { Known } from "../domain/links.js";
import { changeOf } from "./happenings.reader.js";
import { FOLLOWED } from "./links.repository.js";

const maybe = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

// Of an item's links, how many are ever shown; of a result's summary, how much is said here.
const LISTED = 50;
const SUMMARY = 600;
// That Orbit lost its access to an item, or has it again, is no change of the item; nor is that it was found.
const NOT_OF_THE_ITEM = "('access_lost', 'access_back', 'found')";

// Of a mission: the assignment everything else hangs on, who holds it, and the department it was given to -- else theirs.
const HOLDER = `JOIN workforce.assignments a ON a.account_id = m.account_id AND a.mission_id = m.id AND a.parent_id IS NULL
  JOIN workforce.employees e ON e.account_id = a.account_id AND e.id = a.employee_id
  LEFT JOIN workforce.departments d ON d.account_id = a.account_id AND d.id = coalesce(a.target_department_id, e.department_id)`;
const HELD = "a.state AS stage, a.waiting_on, e.id AS holder_id, e.name AS holder_name, d.name AS holder_department";

export interface LinkRecord {
  id: string;
  purpose: TodayLinkPurpose;
  round: number;
  linkedAt: string;
  mission: TodayLinkedMission | null;
  requirement: TodayLinkedRequirement | null;
  orderId: string | null;
  followed: boolean;
  knownSeq: number;
  knownMessageAt: string | null;
  version: number;
}

// The mission a list says of an item, and what its person had known of the item when it was made of it.
export interface ListedMission extends Known {
  mission: Omit<TodayMission, "asks">;
}

const holderOf = (r: Row): TodayNamedMission["holder"] => ({ name: String(r.holder_name), employeeId: String(r.holder_id), department: maybe(r.holder_department) });

const missionOf = (r: Row): TodayLinkedMission => ({
  id: String(r.mission_id),
  title: String(r.mission_title),
  state: String(r.mission_state) as MissionState,
  stage: String(r.stage) as AssignmentState,
  waitingOn: maybe(r.waiting_on),
  holder: holderOf(r),
  deadline: maybe(r.mission_deadline),
  result: r.result_revision === null ? null : { revision: Number(r.result_revision), summary: String(r.result_summary), handedInAt: String(r.result_at), acceptedAt: r.result_status === "accepted" ? maybe(r.result_reviewed_at) : null },
  record: r.record_id === null ? null : { id: String(r.record_id), title: String(r.record_title), publication: String(r.publication) as RecordPublicationState, publishedAt: maybe(r.published_at) },
});

const recordOf = (r: Row): LinkRecord => ({
  id: String(r.id),
  purpose: String(r.purpose) as TodayLinkPurpose,
  round: Number(r.round),
  linkedAt: String(r.created_at),
  mission: r.mission_id === null ? null : missionOf(r),
  requirement: r.requirement_id === null ? null : { id: String(r.requirement_id), state: String(r.requirement_state) as RequirementState, revisionNo: Number(r.requirement_revision), objective: String(r.objective ?? "") },
  orderId: maybe(r.order_id),
  followed: r.state === "ended",
  knownSeq: Number(r.known_seq),
  knownMessageAt: maybe(r.known_message_at),
  version: Number(r.version),
});

@Injectable()
export class TodayLinkReader {
  constructor(@Inject(Db) private readonly db: Db) {}

  // The mission each of these was linked to: one still at work, else one that came to a result, else the last there was. Of
  // several at work, what the person had known of the item is what they had known at the first of them -- and in a
  // conversation, where each was given what was written until then, at the last.
  async missions(orbitId: string, itemIds: readonly string[]): Promise<Map<string, ListedMission>> {
    if (itemIds.length === 0) return new Map();
    const rows = await this.db.query(
      `SELECT DISTINCT ON (l.item_id) l.item_id, l.purpose, m.id, m.title, m.state,
              coalesce(min(l.known_seq) FILTER (WHERE m.state = 'open') OVER (PARTITION BY l.item_id), l.known_seq) AS known_seq, max(l.known_message_at) FILTER (WHERE m.state = 'open') OVER (PARTITION BY l.item_id) AS known_message_at
         FROM today.links l JOIN workforce.missions m ON m.account_id = l.account_id AND m.id = l.mission_id
        WHERE l.account_id = $1 AND l.item_id = ANY($2::uuid[]) AND l.state = 'active' ORDER BY l.item_id, array_position(ARRAY['open', 'completed'], m.state), l.created_at DESC, l.id`,
      [orbitId, itemIds],
    );
    return new Map(rows.map((r) => [String(r.item_id), { mission: { id: String(r.id), title: String(r.title), state: String(r.state) as MissionState, purpose: String(r.purpose) as TodayLinkPurpose }, knownSeq: Number(r.known_seq), knownMessageAt: maybe(r.known_message_at) }]));
  }

  // What happened to each of these since then, the first first.
  async changesOf(orbitId: string, since: readonly { itemId: string; knownSeq: number }[]): Promise<Map<string, TodayChange[]>> {
    if (since.length === 0) return new Map();
    const rows = await this.db.query(
      `SELECT e.* FROM unnest($2::uuid[], $3::bigint[]) AS l(item_id, known_seq) JOIN today.item_events e ON e.account_id = $1 AND e.item_id = l.item_id AND e.seq > l.known_seq AND e.type NOT IN ${NOT_OF_THE_ITEM} ORDER BY e.seq`,
      [orbitId, since.map((s) => s.itemId), since.map((s) => s.knownSeq)],
    );
    const by = new Map<string, TodayChange[]>();
    for (const r of rows) by.set(String(r.item_id), [...(by.get(String(r.item_id)) ?? []), changeOf(r)]);
    return by;
  }

  // Everything made of an item, the last first -- also what another took the place of.
  async ofItem(orbitId: string, itemId: string): Promise<LinkRecord[]> {
    const rows = await this.db.query(
      `SELECT l.*, x.*, q.state AS requirement_state, q.current_revision_no AS requirement_revision, v.objective FROM today.links l
         LEFT JOIN LATERAL (SELECT m.title AS mission_title, m.state AS mission_state, m.deadline AS mission_deadline, ${HELD},
                                   h.revision AS result_revision, left(h.summary, ${SUMMARY}) AS result_summary, h.submitted_at AS result_at, h.status AS result_status, h.review ->> 'at' AS result_reviewed_at,
                                   r.id AS record_id, r.title AS record_title, r.publication, r.published_at
                              FROM workforce.missions m ${HOLDER}
                              LEFT JOIN LATERAL (SELECT * FROM workforce.handoffs WHERE account_id = a.account_id AND assignment_id = a.id ORDER BY (status = 'accepted') DESC, revision DESC LIMIT 1) h ON true
                              LEFT JOIN LATERAL (SELECT * FROM records.documents WHERE account_id = h.account_id AND handoff_id = h.id ORDER BY (scope = 'company') DESC, id LIMIT 1) r ON true
                             WHERE m.account_id = l.account_id AND m.id = l.mission_id) x ON true
         LEFT JOIN factory.requirements q ON q.account_id = l.account_id AND q.id = l.requirement_id
         LEFT JOIN factory.requirement_revisions v ON v.account_id = q.account_id AND v.id = q.current_revision_id
        WHERE l.account_id = $1 AND l.item_id = $2 AND (l.state = 'active' OR l.ended_reason = '${FOLLOWED}') ORDER BY l.created_at DESC, l.id LIMIT ${LISTED}`,
      [orbitId, itemId],
    );
    return rows.map(recordOf);
  }

  // The missions under way that name an item in their words, or were given its address, and are not linked to it: the one
  // that moved last first.
  async named(orbitId: string, itemId: string, names: readonly string[], limit: number): Promise<TodayNamedMission[]> {
    if (names.length === 0) return [];
    const rows = await this.db.query(
      `SELECT m.id, m.title, ${HELD} FROM workforce.missions m ${HOLDER}
         LEFT JOIN workforce.mission_inputs i ON i.account_id = m.account_id AND i.mission_id = m.id
        WHERE m.account_id = $1 AND m.state = 'open' AND (m.title ~* $3 OR m.goal ~* $3 OR i.input ->> 'url' = ANY($4::text[]))
          AND NOT EXISTS (SELECT 1 FROM today.links l WHERE l.account_id = m.account_id AND l.item_id = $2 AND l.mission_id = m.id AND l.state = 'active')
        ORDER BY m.updated_at DESC, m.id LIMIT $5`,
      [orbitId, itemId, wordIn(names), names, limit],
    );
    return rows.map((r) => ({ id: String(r.id), title: String(r.title), stage: String(r.stage) as AssignmentState, holder: holderOf(r) }));
  }

  // The items a mission was given or linked to, the first first.
  async ofMission(orbitId: string, missionId: string): Promise<{ itemId: string; purpose: TodayLinkPurpose; linkedAt: string }[]> {
    const rows = await this.db.query(
      `SELECT DISTINCT ON (item_id) item_id, purpose, created_at FROM today.links WHERE account_id = $1 AND mission_id = $2 AND (state = 'active' OR ended_reason = '${FOLLOWED}') ORDER BY item_id, created_at LIMIT ${LISTED}`,
      [orbitId, missionId],
    );
    return rows.map((r) => ({ itemId: String(r.item_id), purpose: String(r.purpose) as TodayLinkPurpose, linkedAt: String(r.created_at) })).sort((a, b) => a.linkedAt.localeCompare(b.linkedAt));
  }
}

// These names as a whole, wherever in a text they stand: #12 is no part of #123, nor app#1 of my-app#1.
export const wordIn = (names: readonly string[]): string => `(?<![A-Za-z0-9_-])(?:${names.map((n) => n.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")).join("|")})(?![0-9])`;
