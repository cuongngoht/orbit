// WHAT IS KEPT OF A DELIVERY'S CHECKS (factory.check_runs, and what factory.pull_requests says of its last reading; ADR 0067
// F8): every try of every run that was read of a pull request, with what it tested, and where the pull request stood then.
//
// A READING IS KEPT WHOLE, OR NOT AT ALL, and never over a later one. What a run tested is settled once, one way or the
// other (checks.ts): only what is not known yet of it is written again. A run that is not listed any more stays: that it is
// not there proves nothing.
//
// The pull request that is followed is the one of the candidate its work stands at. Which that is stands on the order's last
// checkpoint and nowhere else, so work that goes back to an earlier candidate goes back to that one's pull request.
import { Inject, Injectable } from "@nestjs/common";
import type { AccessConnector, DeliveryTarget, FactoryChecksProblem, ProjectRequiredWorkflow } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { notDeleting } from "../../../infra/db/company-fence.js";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";
import type { CheckOutcome, CheckRun, Delivered, FollowedPullRequest, RunFailure, Tested } from "../domain/checks.js";
import type { FollowedDelivery } from "../domain/delivery-review.js";
import { overOf, wasAccepted } from "../domain/order-end.js";
import { GOES_ON, ORDERS_AND_WORK } from "./orders.sql.js";
import type { RepositoryPlace } from "./pull-request.hosts.js";

const str = (v: unknown): string => String(v);
const maybe = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const isoOr = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));

const runOf = (r: Row): CheckRun => ({
  workflowId: str(r.workflow_key),
  runKey: str(r.run_key),
  runNumber: Number(r.run_number),
  attempt: Number(r.attempt),
  startedBy: str(r.started_by),
  said: str(r.said),
  outcome: str(r.outcome) as CheckOutcome,
  headCommit: str(r.head_commit),
  tested: str(r.tested) as Tested,
  testedCommit: maybe(r.tested_commit),
  baseCommit: maybe(r.base_commit),
  why: maybe(r.why),
  revision: maybe(r.revision),
  url: str(r.url),
  startedAt: iso(r.started_at),
  changedAt: iso(r.changed_at),
  failure: (r.failure ?? null) as RunFailure | null,
});

const followedOf = (r: Row): FollowedPullRequest => ({
  state: str(r.state) as FollowedPullRequest["state"],
  head: str(r.head_commit),
  openedAt: iso(r.opened_at),
  baseBranch: str(r.base_branch),
  seenHead: maybe(r.seen_head),
  goesOnto: maybe(r.goes_onto),
  checkedAt: isoOr(r.checked_at),
  askedFor: r.checked_for as string[],
  dueAt: isoOr(r.check_due_at),
  problem: r.check_problem === null ? null : { why: str(r.check_problem), passes: r.check_problem_passes === true },
});

// What a project requires of a change, by its binding's own config (null: the work is of no project).
export function requiredOf(config: unknown): ProjectRequiredWorkflow[] {
  const list = typeof config === "object" && config !== null ? (config as { requiredWorkflows?: unknown }).requiredWorkflows : null;
  return Array.isArray(list) ? (list as ProjectRequiredWorkflow[]) : [];
}

// One pull request, with everything a reading of it goes by.
export interface FollowedRow {
  readonly id: string;
  readonly orbitId: string;
  readonly orderId: string;
  readonly missionId: string;
  readonly deliveryTarget: DeliveryTarget;
  readonly number: number;
  readonly headBranch: string;
  readonly delivered: Delivered;
  readonly place: RepositoryPlace;
  readonly providerRepository: string;
  readonly required: readonly ProjectRequiredWorkflow[];
  readonly pull: FollowedPullRequest;
  readonly draft: boolean;
  readonly mergedAs: string | null;
  // When something new was last seen of it (at the latest when it was opened), and when a webhook last said that something
  // happened there (null: none did).
  readonly newsAt: string;
  readonly hintAt: string | null;
  // Why it is not followed (null: it is): its work is over or was accepted, or stands at another candidate.
  readonly over: string | null;
  // The company's repository is not registered any more: nobody here reads it.
  readonly archived: boolean;
}

// The candidate a work order (`o`) stands at.
const CANDIDATE = "(SELECT c.candidate_tree FROM factory.checkpoints c WHERE c.account_id = o.account_id AND c.order_id = o.id ORDER BY c.created_at DESC, c.id DESC LIMIT 1)";

function overWith(r: Row): string | null {
  if (wasAccepted(str(r.order_state), str(r.mission_state))) return "its work was accepted";
  return overOf(str(r.order_state), str(r.mission_state), str(r.assignment_state)) ?? (r.candidate_tree === r.tree ? null : "its work stands at another candidate now");
}

const rowOf = (r: Row): FollowedRow => {
  const repositoryId = str(r.repository_id);
  return {
    id: str(r.id),
    orbitId: str(r.account_id),
    orderId: str(r.order_id),
    missionId: str(r.mission_id),
    deliveryTarget: str(r.delivery_target) as DeliveryTarget,
    number: Number(r.number),
    headBranch: str(r.head_branch),
    delivered: { head: str(r.head_commit), base: str(r.base_commit), tree: str(r.tree) },
    place: { connector: str(r.source) as AccessConnector, owner: str(r.owner), project: maybe(r.project), repository: str(r.name), externalId: str(r.external_id) },
    providerRepository: str(r.provider_repository),
    required: requiredOf(r.config).filter((w) => w.repositoryId === repositoryId),
    pull: followedOf(r),
    draft: r.draft === true,
    mergedAs: maybe(r.merged_as),
    newsAt: iso(r.check_news_at ?? r.opened_at),
    hintAt: isoOr(r.check_hint_at),
    over: overWith(r),
    archived: r.archived_at !== null,
  };
};

// What a reading found, to be kept.
export interface KeptReading {
  readonly state: FollowedPullRequest["state"];
  readonly draft: boolean;
  readonly seenHead: string | null;
  readonly goesOnto: string;
  readonly mergedAs: string | null;
  readonly began: string;
  readonly askedFor: readonly string[];
  readonly newsAt: string;
  readonly dueAt: string | null;
}

// One that could not be made.
export interface FailedReading {
  readonly began: string;
  readonly problem: FactoryChecksProblem;
  readonly newsAt: string;
  readonly dueAt: string | null;
}

// One that is followed, by what says when it is read again.
export interface FollowedThere {
  readonly id: string;
  readonly triedAt: string | null;
  readonly newsAt: string;
  readonly dueAt: string;
}

// One that is to be read, and since when it is.
export interface DueReading {
  readonly orbitId: string;
  readonly id: string;
  readonly dueAt: string;
}

const dueOf = (r: Row): DueReading => ({ orbitId: str(r.account_id), id: str(r.id), dueAt: iso(r.check_due_at) });

@Injectable()
export class DeliveryChecksRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // One of the account's (`lock`: its row held until the transaction ends -- first of all, so that everything it is judged by
  // is read as whoever held it before has left it).
  async followed(orbitId: string, id: string, lock = false): Promise<FollowedRow | null> {
    if (lock) await this.db.one("SELECT 1 AS held FROM factory.pull_requests WHERE account_id = $1 AND id = $2 FOR UPDATE", [orbitId, id]);
    const row = await this.db.one(
      `SELECT r.*, o.mission_id, o.delivery_target, o.state AS order_state, m.state AS mission_state, a.state AS assignment_state, ${CANDIDATE} AS candidate_tree,
              c.source, c.external_id, c.owner, c.project, c.name, c.archived_at, b.config
         FROM factory.pull_requests r
         JOIN factory.orders o ON o.account_id = r.account_id AND o.id = r.order_id
         JOIN workforce.missions m ON m.account_id = o.account_id AND m.id = o.mission_id
         JOIN workforce.assignments a ON a.account_id = o.account_id AND a.id = o.root_assignment_id
         JOIN workforce.repository_catalog c ON c.account_id = r.account_id AND c.id = r.repository_id
         LEFT JOIN factory.project_bindings b ON b.account_id = o.account_id AND b.id = o.project_binding_id
        WHERE r.account_id = $1 AND r.id = $2`,
      [orbitId, id],
    );
    return row === null ? null : rowOf(row);
  }

  // The one that was opened of a proposal.
  async openedOf(orbitId: string, proposalId: string): Promise<string | null> {
    return maybe((await this.db.one("SELECT id FROM factory.pull_requests WHERE account_id = $1 AND proposal_id = $2", [orbitId, proposalId]))?.id);
  }

  async runsOf(orbitId: string, id: string): Promise<CheckRun[]> {
    return (await this.db.query("SELECT * FROM factory.check_runs WHERE account_id = $1 AND pull_request_id = $2 ORDER BY run_number DESC, attempt DESC", [orbitId, id])).map(runOf);
  }

  // Those that are due by now, whoever's they are, the one that has waited longest first. (Those of an account that was
  // suspended wait until it goes on.)
  async due(now: string, limit: number): Promise<DueReading[]> {
    const rows = await this.db.query(
      `SELECT r.account_id, r.id, r.check_due_at FROM factory.pull_requests r JOIN app.accounts a ON a.id = r.account_id AND a.status = 'active'
        WHERE r.check_due_at <= $1 AND ${notDeleting("r.account_id")} ORDER BY r.check_due_at, r.id LIMIT $2`,
      [now, limit],
    );
    return rows.map(dueOf);
  }

  // (Several rows are always locked in one order, so that two who change them wait for each other and for nothing else.)

  // Those of the account that are followed at one place (`repository`: null when its provider did not say in which), held
  // until the transaction ends.
  async followedAt(orbitId: string, provider: "github" | "azure_devops", repository: string | null): Promise<FollowedThere[]> {
    const rows = await this.db.query(
      `SELECT id, check_tried_at, COALESCE(check_news_at, opened_at) AS news_at, check_due_at FROM factory.pull_requests
        WHERE account_id = $1 AND provider = $2 AND ($3::text IS NULL OR provider_repository = $3) AND check_due_at IS NOT NULL
        ORDER BY id FOR UPDATE`,
      [orbitId, provider, repository],
    );
    return rows.map((r) => ({ id: str(r.id), triedAt: isoOr(r.check_tried_at), newsAt: iso(r.news_at), dueAt: iso(r.check_due_at) }));
  }

  // Something happened there: it is read by then. That it was said is kept for whoever is reading it just now.
  async wake(orbitId: string, id: string, hintAt: string, dueAt: string): Promise<void> {
    await this.db.run("UPDATE factory.pull_requests SET check_hint_at = $3, check_due_at = $4 WHERE account_id = $1 AND id = $2", [orbitId, id, hintAt, dueAt]);
  }

  // Those of a project's work that goes on, followed (again) from now. Answers with the work orders they are of.
  async dueOfProject(orbitId: string, bindingId: string, now: string): Promise<string[]> {
    const rows = await this.db.query(
      `WITH theirs AS (
         SELECT r.id FROM ${ORDERS_AND_WORK}
         JOIN factory.pull_requests r ON r.account_id = o.account_id AND r.order_id = o.id
          WHERE r.account_id = $1 AND o.project_binding_id = $2 AND ${GOES_ON} AND r.tree = ${CANDIDATE}
          ORDER BY r.id FOR UPDATE OF r
       )
       UPDATE factory.pull_requests r SET check_due_at = $3, check_news_at = $3 FROM theirs WHERE r.account_id = $1 AND r.id = theirs.id
       RETURNING r.order_id`,
      [orbitId, bindingId, now],
    );
    return [...new Set(rows.map((r) => str(r.order_id)))].sort();
  }

  // The work stands at this candidate from now on: the pull request it has of it, if it has one, is followed (again).
  async dueOfCandidate(orbitId: string, orderId: string, tree: string, now: string): Promise<void> {
    await this.db.run("UPDATE factory.pull_requests SET check_due_at = $4, check_news_at = $4 WHERE account_id = $1 AND order_id = $2 AND tree = $3", [orbitId, orderId, tree, now]);
  }

  // One try of a run, as it was read. (What went wrong in it is read once: a try that failed stays one.)
  async keepRun(orbitId: string, id: string, r: CheckRun, observedAt: string): Promise<void> {
    await this.db.run(
      `INSERT INTO factory.check_runs AS k (id, account_id, pull_request_id, workflow_key, run_key, run_number, attempt, started_by, outcome, said, head_commit, tested, tested_commit, base_commit, why, revision, url, started_at, changed_at, observed_at, failure)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21::jsonb)
       ON CONFLICT (account_id, pull_request_id, workflow_key, run_key, attempt) DO UPDATE
         SET outcome = excluded.outcome, said = excluded.said, url = excluded.url, changed_at = excluded.changed_at, observed_at = excluded.observed_at,
             revision = COALESCE(excluded.revision, k.revision),
             tested = CASE k.tested WHEN 'unproven' THEN excluded.tested ELSE k.tested END,
             tested_commit = CASE k.tested WHEN 'unproven' THEN excluded.tested_commit ELSE k.tested_commit END,
             base_commit = CASE k.tested WHEN 'unproven' THEN excluded.base_commit ELSE k.base_commit END,
             why = CASE k.tested WHEN 'unproven' THEN excluded.why ELSE k.why END,
             failure = CASE excluded.outcome WHEN 'failed' THEN COALESCE(k.failure, excluded.failure) END`,
      [
        ...[randomUUID(), orbitId, id, r.workflowId, r.runKey, r.runNumber, r.attempt, r.startedBy.slice(0, 80), r.outcome, r.said.slice(0, 80), r.headCommit],
        ...[r.tested, r.testedCommit, r.baseCommit, r.why?.slice(0, 500) ?? null, r.revision, r.url, r.startedAt, r.changedAt, observedAt, r.failure === null ? null : jsonParam(r.failure)],
      ],
    );
  }

  async keepReading(orbitId: string, id: string, k: KeptReading): Promise<void> {
    await this.db.run(
      `UPDATE factory.pull_requests
          SET state = $3, draft = $4, seen_head = $5, goes_onto = $6, merged_as = $7, seen_at = $8, checked_at = $8, check_tried_at = $8, checked_for = $9, check_news_at = $10, check_due_at = $11,
              check_problem = NULL, check_problem_passes = NULL, updated_at = $8, version = version + 1
        WHERE account_id = $1 AND id = $2`,
      [orbitId, id, k.state, k.draft, k.seenHead, k.goesOnto, k.mergedAs, k.began, [...k.askedFor], k.newsAt, k.dueAt],
    );
  }

  // It could not be read.
  async keepProblem(orbitId: string, id: string, f: FailedReading): Promise<void> {
    await this.db.run("UPDATE factory.pull_requests SET check_tried_at = $3, check_problem = $4, check_problem_passes = $5, check_news_at = $6, check_due_at = $7, version = version + 1 WHERE account_id = $1 AND id = $2", [
      ...[orbitId, id, f.began, f.problem.why.slice(0, 1000), f.problem.passes, f.newsAt, f.dueAt],
    ]);
  }

  // Nobody follows it any more.
  async letGo(orbitId: string, id: string): Promise<void> {
    await this.db.run("UPDATE factory.pull_requests SET check_due_at = NULL WHERE account_id = $1 AND id = $2 AND check_due_at IS NOT NULL", [orbitId, id]);
  }
}

// Those of one work order, each with every run that was read of it, as delivery-review.ts reads them. (What its owner sent
// back was proposed by an attempt that had begun before they did.)
export async function followedDeliveries(db: Db, orbitId: string, orderId: string): Promise<FollowedDelivery[]> {
  const pulls = await db.query(
    `SELECT r.*, NOT EXISTS (
              SELECT 1 FROM factory.external_proposals p
                JOIN workforce.runs w ON w.account_id = p.account_id AND w.id = p.run_id
                JOIN workforce.handoffs h ON h.account_id = w.account_id AND h.assignment_id = w.assignment_id AND h.status = 'revision_requested' AND (h.review->>'at')::timestamptz > w.created_at
               WHERE p.account_id = r.account_id AND p.id = r.proposal_id) AS since_their_word
       FROM factory.pull_requests r
      WHERE r.account_id = $1 AND r.order_id = $2 ORDER BY r.created_at DESC, r.id DESC`,
    [orbitId, orderId],
  );
  if (pulls.length === 0) return [];
  const runs = await db.query("SELECT k.* FROM factory.check_runs k JOIN factory.pull_requests r ON r.account_id = k.account_id AND r.id = k.pull_request_id WHERE k.account_id = $1 AND r.order_id = $2 ORDER BY k.run_number DESC, k.attempt DESC", [orbitId, orderId]);
  return pulls.map((p) => ({ ...followedOf(p), proposalId: str(p.proposal_id), repositoryId: str(p.repository_id), mergedAs: maybe(p.merged_as), runs: runs.filter((r) => r.pull_request_id === p.id).map(runOf), sinceTheirWord: p.since_their_word === true }));
}
