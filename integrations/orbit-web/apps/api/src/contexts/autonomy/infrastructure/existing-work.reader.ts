// WORK ABOUT A THING THAT A PERSON OR A RULE GAVE SOMEBODY (0.9.1, ADR 0069), read where whoever gave it keeps that: what was
// made of it on Orbit Today, or linked to it there; what an automation rule began when it heard of it; its review, where one
// is prepared; the Factory's order that has a pull request from its branch; and the requirement somebody drafted from what was
// found out about it, with the order that became. Of each: its mission, as that stands now, and which round of the thing it is
// about, where that is known. Read only.
import { Inject, Injectable } from "@nestjs/common";
import type { AssignmentState, MissionState } from "@orbit-web/contracts";
import { Db, type Row } from "../../../infra/db/db.js";
import { wordIn } from "../../today/infrastructure/links.reader.js";
import type { Item } from "../domain/occurrence.js";
import { namesOnToday } from "../domain/today-findings.js";

const s = (v: unknown): string => String(v);
const text = (v: unknown): string | null => (v === null || v === undefined ? null : s(v));
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : s(v));

// One thing it is asked of. (`foundAt`: when it was told of, where that is news.)
export type Asked = Pick<Item, "subject" | "round" | "workType" | "source" | "entry" | "facts" | "repositories"> & { foundAt?: string };
export interface Given {
  subject: string;
  round: string | null;
  began: string;
  // (null: it waits to begin.)
  work: { missionId: string; mission: MissionState; root: AssignmentState } | null;
  // Whether that thing is all it is about, and what it is for is known.
  exact: boolean;
}
export interface Naming {
  id: string;
  title: string;
}
// A mission somebody found something out about it in.
type Looked = Pick<Given, "subject" | "round" | "exact"> & { missionId: string };

const STANDS = "m.id AS mission_id, m.state AS mission_state, a.state AS root_state";
// (Of a mission as `m`: the assignment everything else of it hangs on.)
const ROOT = "JOIN workforce.assignments a ON a.account_id = m.account_id AND a.mission_id = m.id AND a.parent_id IS NULL";
const COUNTS = "m.state IN ('open', 'completed')";
// A requirement (as `q`) nobody has given to anybody since is about to be built, for as long as somebody may still mean to:
// one that was drafted and left stands in nobody's way.
const ABOUT_TO_BE_BUILT = "q.state IN ('draft', 'accepted') AND q.updated_at > now() - interval '14 days'";

const givenOf = (r: Row, subject: string, round: string | null = text(r.round), exact = false): Given => ({
  subject, round, began: iso(r.began), exact,
  work: r.mission_id === null ? null : { missionId: s(r.mission_id), mission: s(r.mission_state) as MissionState, root: s(r.root_state) as AssignmentState },
});

const numberOf = (t: Asked): number | null => (typeof t.facts.number === "number" ? t.facts.number : null);
const factOf = (t: Asked, name: string): string | null => (typeof t.facts[name] === "string" ? t.facts[name] : null);
const isPull = (t: Asked): boolean => t.workType === "pull_request";

@Injectable()
export class ExistingWorkReader {
  constructor(@Inject(Db) private readonly db: Db) {}

  // What was given about each of these. (`reviews`: it is a review that somebody would begin, and nothing else is one.)
  async of(orbitId: string, things: readonly Asked[], reviews: boolean): Promise<Given[]> {
    if (things.length === 0) return [];
    if (reviews) return (await Promise.all([this.linked(orbitId, things), this.started(orbitId, things), this.reviews(orbitId, things)])).flat();
    const [given, branches, looked] = await Promise.all([Promise.all([this.linked(orbitId, things, true), this.started(orbitId, things)]), this.orders(orbitId, things), this.lookedInto(orbitId, things)]);
    const known = given.flat();
    return [...known, ...branches, ...(await this.required(orbitId, [...looked, ...known.flatMap((g) => (g.work === null ? [] : [{ subject: g.subject, round: g.round, exact: g.exact, missionId: g.work.missionId }]))]))];
  }

  // The mission under way that names one of these, in its words or as what it was given, and that nobody here began by
  // themselves: the one that moved last.
  async naming(orbitId: string, names: readonly string[]): Promise<Naming | null> {
    if (names.length === 0) return null;
    const r = await this.db.one(
      `SELECT m.id, m.title FROM workforce.missions m LEFT JOIN workforce.mission_inputs i ON i.account_id = m.account_id AND i.mission_id = m.id
        WHERE m.account_id = $1 AND m.state = 'open' AND COALESCE(m.origin_kind, '') NOT IN ('responsibility', 'check') AND (m.title ~* $2 OR m.goal ~* $2 OR i.input ->> 'url' = ANY($3::text[])) ORDER BY m.updated_at DESC, m.id LIMIT 1`,
      [orbitId, wordIn(names), names],
    );
    return r === null ? null : { id: s(r.id), title: s(r.title) };
  }

  // ---- where it is kept -------------------------------------------------------------------------------------------------

  // (Of a pull request the version it was linked at is known while no other was pushed since. `drafted`: a requirement that was
  // drafted from it counts as well, before it is anybody's.)
  private async linked(orbitId: string, things: readonly Asked[], drafted = false): Promise<Given[]> {
    const organizations = things.some((t) => t.subject.startsWith("azure:"))
      ? (await this.db.query("SELECT DISTINCT split_part(scope_key, ':', 3) AS id, organization AS name FROM today.sources WHERE account_id = $1 AND scope_key LIKE 'azure:%'", [orbitId])).map((r) => ({ id: s(r.id), name: s(r.name) }))
      : [];
    const called = new Map(things.flatMap((t) => namesOnToday(t.subject, organizations).map((key) => [key, t.subject] as const)));
    if (called.size === 0) return [];
    const rows = await this.db.query(
      `SELECT i.object_key, l.created_at AS began, ${STANDS},
              CASE WHEN i.kind = 'pull_request' AND NOT EXISTS (SELECT 1 FROM today.item_events v WHERE v.account_id = i.account_id AND v.item_id = i.id AND v.type = 'head' AND v.observed_at > l.created_at) THEN i.head_sha END AS round
         FROM today.connections c
         JOIN today.items i ON i.account_id = c.account_id AND i.connection_id = c.id AND i.object_key = ANY($2)
         JOIN today.links l ON l.account_id = i.account_id AND l.item_id = i.id AND l.state = 'active' AND (l.mission_id IS NOT NULL OR $3::boolean)
         LEFT JOIN (workforce.missions m ${ROOT}) ON m.account_id = l.account_id AND m.id = l.mission_id
         LEFT JOIN factory.requirements q ON q.account_id = l.account_id AND q.id = l.requirement_id
        WHERE c.account_id = $1 AND CASE WHEN l.mission_id IS NULL THEN ${ABOUT_TO_BE_BUILT} ELSE ${COUNTS} END`,
      [orbitId, [...called.keys()], drafted],
    );
    return rows.map((r) => givenOf(r, called.get(s(r.object_key)) as string));
  }

  // (What was begun by the very event that made it something to find is about the same round of it, whatever that is called.)
  private async started(orbitId: string, things: readonly Asked[]): Promise<Given[]> {
    const byEvent = new Map(things.flatMap((t) => (t.source.startsWith("event_source:") && typeof t.entry === "string" ? [[t.entry, t] as const] : [])));
    const rows = await this.db.query(
      `SELECT e.id AS event_id, e.thing, e.round, x.created_at AS began, ${STANDS} FROM (
          SELECT v.id, v.thing, v.news ->> 'commit' AS round FROM automation.event_sources q JOIN automation.incoming_events v ON v.account_id = q.account_id AND v.source_id = q.id AND v.thing = ANY($2::text[]) WHERE q.account_id = $1
          UNION SELECT v.id, v.thing, v.news ->> 'commit' FROM automation.incoming_events v WHERE v.account_id = $1 AND v.id = ANY($3::uuid[])) e
         JOIN automation.trigger_executions x ON x.account_id = $1 AND x.incoming_event_id = e.id AND x.state IN ('pending', 'awaiting_approval', 'started')
         LEFT JOIN (workforce.missions m ${ROOT}) ON m.account_id = x.account_id AND m.id = x.mission_id
        WHERE x.mission_id IS NULL OR ${COUNTS}`,
      [orbitId, [...new Set(things.map((t) => t.subject))], [...byEvent.keys()]],
    );
    return rows.flatMap((r) => {
      const same = byEvent.get(s(r.event_id));
      if (same !== undefined) return [givenOf(r, same.subject, same.round)];
      return r.thing === null ? [] : [givenOf(r, s(r.thing))];
    });
  }

  // What employees did about it by themselves, whatever for.
  private async lookedInto(orbitId: string, things: readonly Asked[]): Promise<Looked[]> {
    const rows = await this.db.query("SELECT subject, round, among, mission_id FROM autonomy.claims WHERE account_id = $1 AND subject = ANY($2) AND state <> 'let_go'", [orbitId, [...new Set(things.map((t) => t.subject))]]);
    return rows.map((r) => ({ subject: s(r.subject), round: s(r.round), exact: r.among !== true, missionId: s(r.mission_id) }));
  }

  // What was drafted from the results of these, and the orders that became: whoever goes on with it is at the thing itself.
  private async required(orbitId: string, looked: readonly Looked[]): Promise<Given[]> {
    if (looked.length === 0) return [];
    const rows = await this.db.query(
      `SELECT DISTINCT t.subject, t.round, t.exact, coalesce(o.created_at, q.created_at) AS began, ${STANDS} FROM unnest($2::text[], $3::text[], $4::boolean[], $5::text[]) AS t (subject, round, exact, mission)
         JOIN factory.requirement_revisions v ON v.account_id = $1 AND v.source_mission_ids ? t.mission
         JOIN factory.requirements q ON q.account_id = $1 AND q.id = v.requirement_id
         LEFT JOIN factory.orders o ON o.account_id = $1 AND o.requirement_id = q.id
         LEFT JOIN (workforce.missions m ${ROOT}) ON m.account_id = $1 AND m.id = o.mission_id
        WHERE CASE WHEN o.id IS NULL THEN ${ABOUT_TO_BE_BUILT} ELSE ${COUNTS} END`,
      [orbitId, looked.map((l) => l.subject), looked.map((l) => l.round), looked.map((l) => String(l.exact)), looked.map((l) => l.missionId)],
    );
    return rows.map((r) => givenOf(r, s(r.subject), text(r.round), r.exact === true));
  }

  private async reviews(orbitId: string, things: readonly Asked[]): Promise<Given[]> {
    const pulls = things.filter((t) => isPull(t) && numberOf(t) !== null && t.repositories.length === 1);
    if (pulls.length === 0) return [];
    const rows = await this.db.query(
      `SELECT t.subject, r.head_sha AS round, r.created_at AS began, ${STANDS} FROM unnest($2::text[], $3::uuid[], $4::bigint[]) AS t (subject, repository_id, number)
         JOIN pull_reviews.reviews r ON r.account_id = $1 AND r.repository_id = t.repository_id AND r.number = t.number AND r.state IN ('preparing', 'asked', 'working', 'checking', 'ready')
         LEFT JOIN (workforce.missions m ${ROOT}) ON m.account_id = r.account_id AND m.id = r.mission_id
        WHERE r.mission_id IS NULL OR ${COUNTS}`,
      [orbitId, pulls.map((t) => t.subject), pulls.map((t) => t.repositories[0] as string), pulls.map((t) => numberOf(t) as number)],
    );
    return rows.map((r) => givenOf(r, s(r.subject), s(r.round), true));
  }

  // (An order has its branch until it is over, whatever is pushed to it: which of its versions it is about now nobody says.)
  private async orders(orbitId: string, things: readonly Asked[]): Promise<Given[]> {
    const branches = things.flatMap((t) => {
      const branch = factOf(t, "branch");
      return branch === null || t.facts.fork === true ? [] : t.repositories.map((repository) => ({ subject: t.subject, repository, branch }));
    });
    if (branches.length === 0) return [];
    const rows = await this.db.query(
      `SELECT t.subject, NULL AS round, p.created_at AS began, ${STANDS} FROM unnest($2::text[], $3::uuid[], $4::text[]) AS t (subject, repository_id, branch)
         JOIN factory.external_proposals p ON p.account_id = $1 AND p.repository_id = t.repository_id AND p.head_branch = t.branch
         JOIN factory.orders o ON o.account_id = p.account_id AND o.id = p.order_id
         JOIN workforce.missions m ON m.account_id = o.account_id AND m.id = o.mission_id AND m.state = 'open' ${ROOT}`,
      [orbitId, branches.map((b) => b.subject), branches.map((b) => b.repository), branches.map((b) => b.branch)],
    );
    return rows.map((r) => givenOf(r, s(r.subject)));
  }
}
