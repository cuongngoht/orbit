// THE REVIEWS' ROWS, and what each stands on as it is now: its rule with the source, the grant and the template that rule
// names, and its mission. Every change of a row is made holding it (`hold`), and one that says something new to a person is a
// new version of it.
//
// Who holds a review's row and needs more takes it in this order: the account's audit chain, the root of its work, the row,
// and the office's versions last. A hand-in holds the root and comes to the row; nobody comes the other way.
import { Inject, Injectable } from "@nestjs/common";
import { PULL_REVIEW_LIMITS, PULL_REVIEW_LIVE, type AutomationGrantState, type EventSourceState, type HeldDraft, type MissionState, type MissionTarget, type MissionTemplateState, type PullReviewState, type PullReviewView, type RanCommand, type ReviewTerms, type TriggerExecutionState, type TriggerRuleState } from "@orbit-web/contracts";
import { notDeleting } from "../../../infra/db/company-fence.js";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";
import { grantStateOf } from "../../automation/infrastructure/grants.repository.js";
import type { TodayWritings } from "../../today/application/writings.port.js";
import type { RuleNow } from "../domain/fate.js";
import type { Review, ReviewVersion, Why } from "../domain/review.js";
import type { KeptFile } from "./review-files.js";

const s = (v: unknown): string => String(v);
const maybe = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

export interface NewReview extends ReviewVersion {
  id: string;
  label: string;
  itemId: string;
  round: number;
  fork: boolean;
  baseRef: string;
  ruleId: string;
  ruleRevision: number;
  commands: boolean;
}

export type ChangeSize = NonNullable<PullReviewView["change"]>;

export interface StandingReview {
  review: Review;
  rule: RuleNow;
  // Whom the work of its rule goes to.
  target: MissionTarget;
  mission: MissionState | null;
  // Who holds the root of its work (null: none was started).
  employeeId: string | null;
}

export interface Execution {
  state: TriggerExecutionState;
  code: string | null;
  reason: string | null;
}

// What its page and its mission's say of it.
export type ReviewRead = Omit<PullReviewView, "key" | "ran"> & { itemId: string };

const reviewOf = (r: Row): Review => ({
  id: s(r.id),
  repositoryId: s(r.repository_id),
  number: Number(r.number),
  label: s(r.label),
  itemId: s(r.item_id),
  round: Number(r.round),
  headSha: s(r.head_sha),
  fork: r.is_fork === true,
  baseRef: s(r.base_ref),
  baseSha: maybe(r.base_sha),
  baseCheckedAt: maybe(r.base_checked_at),
  mergeBase: maybe(r.merge_base),
  ruleId: s(r.rule_id),
  ruleRevision: Number(r.rule_revision),
  eventId: maybe(r.event_id),
  commands: r.commands === true,
  state: s(r.state) as PullReviewState,
  code: maybe(r.reason_code),
  reason: maybe(r.reason),
  againAt: maybe(r.again_at),
  missionId: maybe(r.mission_id),
  handoffId: maybe(r.handoff_id),
  draftedAt: maybe(r.drafted_at),
  createdAt: s(r.created_at),
  updatedAt: s(r.updated_at),
  version: Number(r.version),
});

const list = (states: readonly string[]): string => states.map((x) => `'${x}'`).join(", ");
const STANDING = list([...PULL_REVIEW_LIVE, "ready"]);
// The rule as it is now, at the revision in force.
const NOW = `SELECT r.*, m.state AS mission_state, a.employee_id, t.state AS rule_state, v.review AS terms, e.state AS source_state, g.state AS grant_state, g.expires_at AS grant_expires_at, w.state AS template_state, d.document -> 'target' AS target
    FROM pull_reviews.reviews r
    JOIN automation.trigger_rules t ON t.account_id = r.account_id AND t.id = r.rule_id
    JOIN automation.trigger_rule_revisions v ON v.account_id = t.account_id AND v.rule_id = t.id AND v.revision = t.revision
    JOIN automation.event_sources e ON e.account_id = v.account_id AND e.id = v.source_id
    JOIN automation.grants g ON g.account_id = v.account_id AND g.id = v.grant_id
    JOIN workforce.mission_templates w ON w.account_id = v.account_id AND w.id = v.template_id
    JOIN workforce.mission_template_revisions d ON d.account_id = v.account_id AND d.template_id = v.template_id AND d.revision = v.template_revision
    LEFT JOIN workforce.missions m ON m.account_id = r.account_id AND m.id = r.mission_id
    LEFT JOIN workforce.assignments a ON a.account_id = r.account_id AND a.mission_id = r.mission_id AND a.parent_id IS NULL
   WHERE r.account_id = $1`;
// What an attempt's rights stand on goes by the machine's clock, like all of Automation's.
const standingOf = (r: Row): StandingReview => ({
  review: reviewOf(r),
  rule: {
    state: s(r.rule_state) as TriggerRuleState,
    source: s(r.source_state) as EventSourceState,
    grant: grantStateOf(s(r.grant_state), maybe(r.grant_expires_at), new Date().toISOString()) satisfies AutomationGrantState,
    template: s(r.template_state) as MissionTemplateState,
    terms: r.terms as ReviewTerms | null,
  },
  target: r.target as MissionTarget,
  mission: maybe(r.mission_state) as MissionState | null,
  employeeId: maybe(r.employee_id),
});

const READ = `SELECT r.*, c.source AS catalog_source, c.full_name, t.name AS rule_name, m.title AS mission_title, m.state AS mission_state
    FROM pull_reviews.reviews r
    JOIN workforce.repository_catalog c ON c.account_id = r.account_id AND c.id = r.repository_id
    JOIN automation.trigger_rules t ON t.account_id = r.account_id AND t.id = r.rule_id
    LEFT JOIN workforce.missions m ON m.account_id = r.account_id AND m.id = r.mission_id
   WHERE r.account_id = $1`;

function readOf(row: Row): ReviewRead {
  const r = reviewOf(row);
  // A draft is shown once it was held to what the pull request is now.
  const shown = r.state !== "checking" && row.draft !== null;
  return {
    id: r.id,
    itemId: r.itemId,
    provider: row.catalog_source === "github" ? "github" : "azure_devops",
    repository: s(row.full_name),
    label: r.label,
    baseRef: r.baseRef,
    mergeBase: r.mergeBase,
    headSha: r.headSha,
    state: r.state,
    reason: r.code === null ? null : { code: r.code, message: r.reason ?? "" },
    rule: { id: r.ruleId, name: s(row.rule_name) },
    mission: r.missionId === null ? null : { id: r.missionId, title: s(row.mission_title), state: s(row.mission_state) as MissionState },
    change: row.change as ChangeSize | null,
    commands: r.commands,
    draft: shown ? (row.draft as HeldDraft) : null,
    draftedAt: r.draftedAt,
    own: shown ? maybe(row.own_text) : null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    version: r.version,
  };
}

@Injectable()
export class ReviewRepository implements TodayWritings {
  constructor(@Inject(Db) private readonly db: Db) {}

  // ---- which there are -------------------------------------------------------------------------------------------------------

  // The accounts whose reviews are looked at: a rule of theirs asks for some, or one of theirs is not over.
  async accounts(): Promise<string[]> {
    const rows = await this.db.query(
      `SELECT a.account_id FROM (
         SELECT t.account_id FROM automation.trigger_rules t JOIN automation.trigger_rule_revisions v ON v.account_id = t.account_id AND v.rule_id = t.id AND v.revision = t.revision WHERE t.state = 'enabled' AND v.review IS NOT NULL
         UNION SELECT r.account_id FROM pull_reviews.reviews r WHERE r.state IN (${STANDING})
         UNION SELECT r.account_id FROM pull_reviews.reviews r WHERE r.cleared_at IS NULL AND r.merge_base IS NOT NULL
       ) a WHERE ${notDeleting("a.account_id")} ORDER BY 1`,
    );
    return rows.map((r) => s(r.account_id));
  }

  // Those under way, and the drafts that stand.
  async standing(orbitId: string): Promise<StandingReview[]> {
    return (await this.db.query(`${NOW} AND r.state IN (${STANDING}) ORDER BY r.created_at, r.id`, [orbitId])).map(standingOf);
  }

  async one(orbitId: string, id: string): Promise<StandingReview | null> {
    const r = await this.db.one(`${NOW} AND r.id = $2`, [orbitId, id]);
    return r === null ? null : standingOf(r);
  }

  async ofMission(orbitId: string, missionId: string): Promise<StandingReview | null> {
    const r = await this.db.one(`${NOW} AND r.mission_id = $2`, [orbitId, missionId]);
    return r === null ? null : standingOf(r);
  }

  async ofEvent(orbitId: string, eventId: string): Promise<StandingReview | null> {
    const r = await this.db.one(`${NOW} AND r.event_id = $2`, [orbitId, eventId]);
    return r === null ? null : standingOf(r);
  }

  // Everything that was made of these pull requests, the newest first, by `<repository>#<number>`.
  async ofPulls(orbitId: string, pulls: readonly { repositoryId: string; number: number }[]): Promise<Map<string, Review[]>> {
    const rows = pulls.length === 0 ? [] : await this.db.query("SELECT r.* FROM pull_reviews.reviews r JOIN unnest($2::uuid[], $3::bigint[]) AS p(repository_id, number) USING (repository_id, number) WHERE r.account_id = $1 ORDER BY r.created_at DESC, r.id", [orbitId, pulls.map((p) => p.repositoryId), pulls.map((p) => p.number)]);
    const out = new Map<string, Review[]>();
    for (const r of rows.map(reviewOf)) out.set(pullKey(r), [...(out.get(pullKey(r)) ?? []), r]);
    return out;
  }

  // The draft there is of a version, when what the change shows is told by both its ends.
  async draftOf(orbitId: string, v: ReviewVersion & { mergeBase: string }): Promise<Review | null> {
    const r = await this.db.one("SELECT * FROM pull_reviews.reviews WHERE account_id = $1 AND repository_id = $2 AND number = $3 AND head_sha = $4 AND merge_base = $5 AND draft IS NOT NULL", [orbitId, v.repositoryId, v.number, v.headSha, v.mergeBase]);
    return r === null ? null : reviewOf(r);
  }

  // How many reviews of each rule were begun and have started nothing yet: they are counted against its grant's limits
  // already, which counts only what was started.
  async pending(orbitId: string): Promise<Map<string, number>> {
    const rows = await this.db.query(
      `SELECT r.rule_id, count(*) AS n FROM pull_reviews.reviews r
        WHERE r.account_id = $1 AND r.state IN ('preparing', 'asked')
          AND NOT EXISTS (SELECT 1 FROM automation.trigger_executions x WHERE x.account_id = r.account_id AND x.rule_id = r.rule_id AND x.incoming_event_id = r.event_id AND x.state = 'awaiting_approval')
        GROUP BY r.rule_id`,
      [orbitId],
    );
    return new Map(rows.map((r) => [s(r.rule_id), Number(r.n)]));
  }

  // What became of the events that asked for these (absent: nothing was decided yet).
  async executions(orbitId: string, reviewIds: readonly string[]): Promise<Map<string, Execution>> {
    if (reviewIds.length === 0) return new Map();
    const rows = await this.db.query(
      `SELECT r.id, x.state, x.reason_code, x.reason FROM pull_reviews.reviews r JOIN automation.trigger_executions x ON x.account_id = r.account_id AND x.rule_id = r.rule_id AND x.incoming_event_id = r.event_id
        WHERE r.account_id = $1 AND r.id = ANY($2::uuid[])`,
      [orbitId, reviewIds],
    );
    return new Map(rows.map((r) => [s(r.id), { state: s(r.state) as TriggerExecutionState, code: maybe(r.reason_code), reason: maybe(r.reason) }]));
  }

  // Whether an event was evaluated: asked and started by nothing, it was taken by no rule.
  async evaluated(orbitId: string, eventId: string): Promise<boolean> {
    return (await this.db.one("SELECT 1 FROM automation.incoming_events WHERE account_id = $1 AND id = $2 AND state <> 'received'", [orbitId, eventId])) !== null;
  }

  // ---- a review, changed ------------------------------------------------------------------------------------------------------

  // Inside a transaction: the row, held to its end.
  async hold(orbitId: string, id: string): Promise<Review | null> {
    const r = await this.db.one("SELECT * FROM pull_reviews.reviews WHERE account_id = $1 AND id = $2 FOR UPDATE", [orbitId, id]);
    return r === null ? null : reviewOf(r);
  }

  // False: another is under way for this pull request.
  async begin(orbitId: string, r: NewReview, at: string): Promise<boolean> {
    return (
      (await this.db.run(
        `INSERT INTO pull_reviews.reviews (id, account_id, repository_id, number, label, item_id, round, head_sha, base_ref, is_fork, rule_id, rule_revision, commands, state, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'preparing', $14, $14) ON CONFLICT DO NOTHING`,
        [r.id, orbitId, r.repositoryId, r.number, r.label, r.itemId, r.round, r.headSha, r.baseRef, r.fork, r.ruleId, r.ruleRevision, r.commands, at],
      )) === 1
    );
  }

  // The tries of a rule at a pull request that started nothing, when a new one takes their place. Their ids.
  async retried(orbitId: string, ruleId: string, repositoryId: string, number: number): Promise<string[]> {
    const ids = (await this.db.query("SELECT id FROM pull_reviews.reviews WHERE account_id = $1 AND rule_id = $2 AND repository_id = $3 AND number = $4 AND state = 'let_go' FOR UPDATE", [orbitId, ruleId, repositoryId, number])).map((r) => s(r.id));
    if (ids.length === 0) return ids;
    await this.db.query("DELETE FROM pull_reviews.files WHERE account_id = $1 AND review_id = ANY($2::uuid[])", [orbitId, ids]);
    await this.db.query("DELETE FROM pull_reviews.reviews WHERE account_id = $1 AND id = ANY($2::uuid[])", [orbitId, ids]);
    return ids;
  }

  // Its change was fetched and laid out, and its rule asked to start the work.
  async asked(orbitId: string, id: string, o: { baseSha: string; mergeBase: string; change: ChangeSize; eventId: string; files: readonly KeptFile[] }, at: string): Promise<void> {
    await this.db.query("UPDATE pull_reviews.reviews SET state = 'asked', base_sha = $3, merge_base = $4, base_checked_at = $7, change = $5::jsonb, event_id = $6, updated_at = $7, version = version + 1 WHERE account_id = $1 AND id = $2", [orbitId, id, o.baseSha, o.mergeBase, jsonParam(o.change), o.eventId, at]);
    await this.db.query(
      `INSERT INTO pull_reviews.files (account_id, review_id, name, position, kind, sha256, size, about)
       SELECT $1, $2, f.name, f.at - 1, f.kind, f.sha256, f.size, f.about FROM unnest($3::text[], $4::text[], $5::text[], $6::bigint[], $7::text[]) WITH ORDINALITY AS f(name, kind, sha256, size, about, at)`,
      [orbitId, id, o.files.map((f) => f.name), o.files.map((f) => f.kind), o.files.map((f) => f.sha256), o.files.map((f) => f.size), o.files.map((f) => f.about)],
    );
  }

  async began(orbitId: string, id: string, missionId: string, at: string): Promise<void> {
    await this.db.query("UPDATE pull_reviews.reviews SET state = 'working', mission_id = $3, updated_at = $4, version = version + 1 WHERE account_id = $1 AND id = $2", [orbitId, id, missionId, at]);
  }

  // A draft was handed in (again, perhaps): what the person made of the one before stays theirs.
  async drafted(orbitId: string, id: string, handoffId: string, draft: HeldDraft, at: string): Promise<void> {
    await this.db.query("UPDATE pull_reviews.reviews SET state = 'checking', reason_code = NULL, reason = NULL, settled_at = NULL, handoff_id = $3, draft = $4::jsonb, drafted_at = $5, updated_at = $5, version = version + 1 WHERE account_id = $1 AND id = $2", [orbitId, id, handoffId, jsonParam(draft), at]);
  }

  // The draft there is of a version is asked for again, by a rule that may be another now: it is held to what the pull
  // request is now, like a new one.
  async revived(orbitId: string, id: string, o: { itemId: string; round: number; ruleId: string; ruleRevision: number }, at: string): Promise<void> {
    await this.db.query("UPDATE pull_reviews.reviews SET state = 'checking', reason_code = NULL, reason = NULL, settled_at = NULL, item_id = $3, round = $4, rule_id = $5, rule_revision = $6, updated_at = $7, version = version + 1 WHERE account_id = $1 AND id = $2", [orbitId, id, o.itemId, o.round, o.ruleId, o.ruleRevision, at]);
  }

  // A try that came to a version whose draft is there: nothing was begun for it, and nothing of it is kept.
  async dropped(orbitId: string, id: string): Promise<void> {
    await this.db.query("DELETE FROM pull_reviews.reviews WHERE account_id = $1 AND id = $2 AND state = 'preparing'", [orbitId, id]);
  }

  async published(orbitId: string, id: string, at: string): Promise<void> {
    await this.db.query("UPDATE pull_reviews.reviews SET state = 'ready', settled_at = $3, updated_at = $3, version = version + 1 WHERE account_id = $1 AND id = $2", [orbitId, id, at]);
  }

  async ended(orbitId: string, id: string, as: "outdated" | "stopped" | "let_go", why: Why, againAt: string | null, at: string): Promise<void> {
    await this.db.query("UPDATE pull_reviews.reviews SET state = $3, reason_code = $4, reason = $5, again_at = $6, settled_at = $7, updated_at = $7, version = version + 1 WHERE account_id = $1 AND id = $2", [orbitId, id, as, why.code, why.words.slice(0, 1000), againAt, at]);
  }

  // Where its branch was when the two were last compared, or that they could not be: nothing a person sees changed.
  async compared(orbitId: string, id: string, o: { baseRef: string; baseSha: string }, at: string): Promise<void> {
    await this.db.query("UPDATE pull_reviews.reviews SET base_ref = $3, base_sha = $4, base_checked_at = $5 WHERE account_id = $1 AND id = $2 AND merge_base IS NOT NULL", [orbitId, id, o.baseRef, o.baseSha, at]);
  }

  // Asked of the person once more at the same version: it is the same work.
  async rounded(orbitId: string, id: string, round: number): Promise<void> {
    await this.db.query("UPDATE pull_reviews.reviews SET round = $3 WHERE account_id = $1 AND id = $2 AND round < $3", [orbitId, id, round]);
  }

  async ownText(orbitId: string, id: string, text: string | null, at: string): Promise<void> {
    await this.db.query("UPDATE pull_reviews.reviews SET own_text = $3, updated_at = $4, version = version + 1 WHERE account_id = $1 AND id = $2", [orbitId, id, text, at]);
  }

  // ---- its files ---------------------------------------------------------------------------------------------------------------

  async files(orbitId: string, id: string): Promise<KeptFile[]> {
    const rows = await this.db.query("SELECT f.* FROM pull_reviews.files f JOIN pull_reviews.reviews r ON r.account_id = f.account_id AND r.id = f.review_id WHERE f.account_id = $1 AND f.review_id = $2 AND r.cleared_at IS NULL ORDER BY f.position", [orbitId, id]);
    return rows.map((r) => ({ name: s(r.name), kind: s(r.kind) as KeptFile["kind"], sha256: s(r.sha256), size: Number(r.size), about: s(r.about) }));
  }

  // Those whose files nobody works with any more, since a while.
  async uncleared(orbitId: string, before: string): Promise<string[]> {
    const rows = await this.db.query(
      `SELECT r.id FROM pull_reviews.reviews r LEFT JOIN workforce.missions m ON m.account_id = r.account_id AND m.id = r.mission_id
        WHERE r.account_id = $1 AND r.cleared_at IS NULL AND r.merge_base IS NOT NULL AND r.settled_at < $2 AND r.state <> 'ready' AND m.state IS DISTINCT FROM 'open' ORDER BY r.settled_at LIMIT 50`,
      [orbitId, before],
    );
    return rows.map((r) => s(r.id));
  }

  async cleared(orbitId: string, id: string, at: string): Promise<void> {
    await this.db.query("UPDATE pull_reviews.reviews SET cleared_at = $3 WHERE account_id = $1 AND id = $2 AND cleared_at IS NULL", [orbitId, id, at]);
  }

  // The repositories whose commits are still compared.
  async compares(orbitId: string): Promise<Set<string>> {
    return new Set((await this.db.query(`SELECT DISTINCT repository_id FROM pull_reviews.reviews WHERE account_id = $1 AND state IN (${STANDING})`, [orbitId])).map((r) => s(r.repository_id)));
  }

  // ---- what a person reads -------------------------------------------------------------------------------------------------------

  // The newest reviews of one thing on Today, those that started nothing left out but for the last.
  async readOfItem(orbitId: string, itemId: string): Promise<ReviewRead[]> {
    const rows = await this.db.query(`${READ} AND r.item_id = $2 AND (r.state <> 'let_go' OR r.id = (SELECT id FROM pull_reviews.reviews l WHERE l.account_id = $1 AND l.item_id = $2 ORDER BY l.created_at DESC, l.id LIMIT 1)) ORDER BY r.created_at DESC, r.id LIMIT ${PULL_REVIEW_LIMITS.versions}`, [orbitId, itemId]);
    return rows.map(readOf);
  }

  async readOfMission(orbitId: string, missionId: string): Promise<ReviewRead[]> {
    return (await this.db.query(`${READ} AND r.mission_id = $2`, [orbitId, missionId])).map(readOf);
  }

  async read(orbitId: string, id: string): Promise<ReviewRead | null> {
    const r = await this.db.one(`${READ} AND r.id = $2`, [orbitId, id]);
    return r === null ? null : readOf(r);
  }

  // What the work on these ran, as Orbit saw it, in that order (of very many, the last), by mission.
  async ran(orbitId: string, missionIds: readonly string[]): Promise<Map<string, RanCommand[]>> {
    const out = new Map<string, RanCommand[]>();
    if (missionIds.length === 0) return out;
    const rows = await this.db.query(
      `SELECT * FROM (SELECT a.mission_id, c.seq, c.command, c.exit_code, c.timed_out, c.seconds, c.ran_at, row_number() OVER (PARTITION BY a.mission_id ORDER BY c.seq DESC) AS nth
                        FROM workforce.run_commands c JOIN workforce.runs n ON n.account_id = c.account_id AND n.id = c.run_id JOIN workforce.assignments a ON a.account_id = n.account_id AND a.id = n.assignment_id
                       WHERE c.account_id = $1 AND a.mission_id = ANY($2::uuid[])) x
        WHERE x.nth <= ${PULL_REVIEW_LIMITS.ran} ORDER BY x.seq`,
      [orbitId, missionIds],
    );
    for (const r of rows) out.set(s(r.mission_id), [...(out.get(s(r.mission_id)) ?? []), { at: s(r.ran_at), command: s(r.command), exitCode: r.exit_code === null ? null : Number(r.exit_code), timedOut: r.timed_out === true, seconds: Number(r.seconds) }]);
    return out;
  }

  // ---- when Today forgets --------------------------------------------------------------------------------------------------------

  // The events that were made from these things keep what they said of them no longer.
  async forget(orbitId: string, itemIds: readonly string[], at: string): Promise<void> {
    await this.db.query(
      `UPDATE automation.incoming_events e SET projection = NULL, projection_cleared_at = $3
         FROM pull_reviews.reviews r WHERE r.account_id = $1 AND r.item_id = ANY($2::uuid[]) AND e.account_id = r.account_id AND e.id = r.event_id AND e.projection IS NOT NULL`,
      [orbitId, itemIds, at],
    );
  }
}

export const pullKey = (p: { repositoryId: string; number: number }): string => `${p.repositoryId}#${p.number}`;
