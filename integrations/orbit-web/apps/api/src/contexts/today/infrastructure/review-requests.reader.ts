// THE REVIEWS ASKED OF A PERSON, read from what Today keeps (application: contexts/pull-reviews). Read only, always by the
// account, and in one statement each: nothing here asks a provider anything.
import { Inject, Injectable } from "@nestjs/common";
import type { TodayConnectionState, TodayProvider, TodayRoundBasis, TodayRoundEnding, TodaySourceKind, TodaySourceState } from "@orbit-web/contracts";
import { Db, type Row } from "../../../infra/db/db.js";
import { companyPlaceOf } from "../domain/delegation.js";
import { requestStanding, type ReviewRequest } from "../domain/review-request.js";
import { objectNumberOf } from "../domain/scopes.js";
import { proves } from "../domain/showing.js";

const maybe = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

interface FindingSource {
  kind: TodaySourceKind;
  organization: string;
  project: string | null;
  name: string;
  state: TodaySourceState;
  lastSuccessAt: string | null;
}

// A pull request with its round, the sources that find it (of one that ended: that found it), and since when its last commit
// is known to be the last: since it was first seen so, and at any rate since its provider last changed anything of it (the
// order of a pull request's answers is that time, or, where a provider gives none, the time it was asked).
const REQUESTS = `SELECT i.id, i.provider, i.object_key, i.label, i.title, i.url, i.author, i.status, i.round, i.base_ref, i.head_sha, i.is_draft, i.is_fork, i.verified_at, i.emptied_at,
         r.started_at, r.started_basis, r.ended_reason, c.state AS connection_state, f.sources,
         LEAST(coalesce((SELECT max(e.observed_at) FROM today.item_events e WHERE e.account_id = i.account_id AND e.item_id = i.id AND e.type = 'head'), i.first_seen_at), to_timestamp(i.revision_order / 1000.0)) AS head_since
    FROM today.items i
    JOIN today.rounds r ON r.account_id = i.account_id AND r.item_id = i.id AND r.number = i.round AND r.reason = 'review_requested'
    JOIN today.connections c ON c.account_id = i.account_id AND c.id = i.connection_id
    LEFT JOIN LATERAL (SELECT jsonb_agg(jsonb_build_object('kind', s.kind, 'organization', s.organization, 'project', s.project, 'name', s.name, 'state', s.state, 'lastSuccessAt', s.last_success_at) ORDER BY s.created_at, s.id) AS sources
                         FROM today.item_matches m JOIN today.sources s ON s.account_id = m.account_id AND s.id = m.source_id AND s.state <> 'removed'
                        WHERE m.account_id = i.account_id AND m.item_id = i.id AND (m.matching OR r.ended_at IS NOT NULL)) f ON true
   WHERE i.account_id = $1 AND i.kind = 'pull_request'`;

function requestOf(r: Row, now: number): ReviewRequest {
  const sources = (r.sources ?? []) as FindingSource[];
  const ending = maybe(r.ended_reason) as TodayRoundEnding | null;
  const proving = sources.find((s) => proves(s, String(r.connection_state) as TodayConnectionState, now));
  const from = proving ?? sources[0];
  const key = String(r.object_key);
  return {
    itemId: String(r.id),
    provider: String(r.provider) as TodayProvider,
    number: objectNumberOf(key),
    label: String(r.label),
    title: String(r.title),
    url: String(r.url),
    author: maybe(r.author),
    providerRepositoryId: key.split(":").at(-2) as string,
    place: from === undefined ? null : companyPlaceOf(from),
    standing: requestStanding({ status: String(r.status), ending, emptied: r.emptied_at !== null, proven: proving !== undefined }),
    ending,
    round: Number(r.round),
    since: { at: String(r.started_at), basis: String(r.started_basis) as TodayRoundBasis },
    baseRef: maybe(r.base_ref),
    headSha: maybe(r.head_sha),
    headSince: String(r.head_since),
    draft: r.is_draft === true,
    fork: r.is_fork === true,
    checkedAt: String(r.verified_at),
  };
}

@Injectable()
export class ReviewRequestReader {
  constructor(@Inject(Db) private readonly db: Db) {}

  // Those the person has not answered, the one that waits longest first (of several found at once, the one opened first)
  // -- also what may not be shown now.
  async open(orbitId: string, now: number): Promise<ReviewRequest[]> {
    const rows = await this.db.query(`${REQUESTS} AND i.status IN ('open', 'unknown') AND r.ended_at IS NULL ORDER BY r.started_at, i.id`, [orbitId]);
    return rows.map((r) => requestOf(r, now)).sort((a, b) => Date.parse(a.since.at) - Date.parse(b.since.at) || a.number - b.number);
  }

  // The repositories whose pull requests are read for the person, and when each was last read to the end (null: never yet).
  async read(orbitId: string): Promise<{ place: NonNullable<ReturnType<typeof companyPlaceOf>>; at: string | null }[]> {
    const rows = await this.db.query(
      `SELECT s.kind, s.organization, s.project, s.name, s.last_success_at FROM today.sources s JOIN today.connections c ON c.account_id = s.account_id AND c.id = s.connection_id
        WHERE s.account_id = $1 AND s.kind IN ('github_repository', 'azure_repository') AND s.state = 'active' AND c.state = 'connected'`,
      [orbitId],
    );
    return rows.flatMap((r) => {
      const place = companyPlaceOf({ kind: String(r.kind) as TodaySourceKind, organization: String(r.organization), project: maybe(r.project), name: String(r.name) });
      return place === null ? [] : [{ place, at: maybe(r.last_success_at) }];
    });
  }

  // These, whatever became of them.
  async of(orbitId: string, itemIds: readonly string[], now: number): Promise<Map<string, ReviewRequest>> {
    if (itemIds.length === 0) return new Map();
    const rows = await this.db.query(`${REQUESTS} AND i.id = ANY($2::uuid[])`, [orbitId, [...new Set(itemIds)]]);
    return new Map(rows.map((r) => [String(r.id), requestOf(r, now)]));
  }
}
