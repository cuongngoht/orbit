// WHAT AN EXTERNAL SYSTEM READS (0.8.2, /api/v1): its OWN requests and the missions they made -- where each stands, what
// happened to it, and, once the owner accepted its result, the accepted hand-in's files -- and the templates it may use.
// Never another service account's (one of the same department included), never the owner's own work, never who works on
// a mission or what anybody said: a mission is found through the request of THIS service account that made it, and an
// id it did not make is as if it did not exist (404).
//
// Every read of results is decided under the account's policy (`enterprise.artifact.read`) and recorded. A mission's
// feed is numbered by the mission itself (1, 2, 3 ...), counted over what a transaction still open can no longer put
// before it -- so a cursor a system kept means the same thing tomorrow, and nothing of the office's own journal leaks.
import { HttpStatus, Inject, Injectable } from "@nestjs/common";
import {
  isWorkforceId,
  type EnterpriseRequestRecord,
  type EnterpriseRequestView,
  type ExternalArtifactList,
  type ExternalEventPage,
  type ExternalEventType,
  type ExternalMissionStatus,
  type ExternalMissionView,
  type ExternalTemplateView,
} from "@orbit-web/contracts";
import { ApiError } from "../../../common/errors.js";
import type { AppConfig } from "../../../config/config.js";
import { agingMinutesOf } from "../../../config/scheduling-config.js";
import { APP_CONFIG } from "../../../core/tokens.js";
import { Db, type Row } from "../../../infra/db/db.js";
import type { PresentedKey } from "../../../infra/enterprise/api-keys.js";
import { PolicyService } from "../../../modules/governance/policy.service.js";
import { ArtifactStore } from "../../execution/infrastructure/artifact-store.js";
import type { Actor } from "../../shared/application/commands.js";
import { conflictWith, instantOf, invalid, missing, refused } from "../../shared/domain.js";
import { MissionTemplatesService } from "../../work/application/mission-templates.service.js";
import { EnterpriseRequestRepository, recordOf, type RequestRow } from "../infrastructure/requests.repository.js";
import { ServiceAccountRepository } from "../infrastructure/service-accounts.repository.js";

const s = (v: unknown): string => String(v);
const iso = (v: unknown): string => new Date(s(v)).toISOString();
const EVENTS_PAGE = 100;
const EVENTS_PAGE_MAX = 500;
const OWNER_PAGE = 50;
const OWNER_PAGE_MAX = 100;

// Where a mission stands, as an external system is told it -- from its root assignment's state while it is open.
const STATUS_OF: Readonly<Record<string, ExternalMissionStatus>> = {
  QUEUED: "queued",
  ASSIGNED: "working",
  RUNNING: "working",
  REVIEWING: "working",
  ANSWERING: "working",
  RECOVERING: "working",
  WAITING_FOR_SUBORDINATES: "working",
  BLOCKED: "waiting",
  PAUSED: "waiting",
  AWAITING_ACCEPTANCE: "in_review",
  CANCELLING: "cancelling",
  COMPLETED: "completed",
  CANCELLED: "cancelled",
  FAILED_FINAL: "failed",
};
const ENDED: Readonly<Record<string, ExternalMissionStatus>> = { completed: "completed", cancelled: "cancelled", failed: "failed" };

// What happened to a mission, as an external system is told it: its own events and its root assignment's, each said in
// the API's words -- and nothing else (not a run, not a part, not who did it).
const EXTERNAL_EVENT: Readonly<Record<string, ExternalEventType>> = {
  MissionCreated: "mission.created",
  AssignmentQueued: "mission.queued",
  AssignmentClaimed: "mission.started",
  AssignmentBlocked: "mission.waiting",
  AssignmentPaused: "mission.paused",
  AssignmentResumed: "mission.resumed",
  HandoffSubmitted: "mission.result_submitted",
  RevisionRequested: "mission.revision_requested",
  MissionCompleted: "mission.completed",
  AssignmentCancelled: "mission.cancelled",
  AssignmentFailed: "mission.failed",
};
const revisionOf = (type: string, payload: Record<string, unknown>): number | null => {
  const v = type === "HandoffSubmitted" ? payload.revision : type === "RevisionRequested" || type === "MissionCompleted" ? payload.handoffRevision : null;
  return typeof v === "number" ? v : null;
};

interface MissionFacts {
  id: string;
  state: string;
  externalRef: string | null;
  templateId: string | null;
  templateRevision: number | null;
  createdAt: string;
  updatedAt: string;
  root: { id: string; state: string } | null;
}

interface Completion {
  handoffId: string;
  revision: number;
  at: string;
}

@Injectable()
export class EnterpriseReadsService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(EnterpriseRequestRepository) private readonly requests: EnterpriseRequestRepository,
    @Inject(ServiceAccountRepository) private readonly accounts: ServiceAccountRepository,
    @Inject(MissionTemplatesService) private readonly templates: MissionTemplatesService,
    @Inject(ArtifactStore) private readonly store: ArtifactStore,
    @Inject(PolicyService) private readonly policy: PolicyService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  // ---- requests ----------------------------------------------------------------------------------------------------

  async request(p: PresentedKey, id: string): Promise<EnterpriseRequestView> {
    const r = isWorkforceId(id) ? await this.requests.get(p.accountId, id, p.serviceAccountId) : null;
    if (r === null) throw missing("The request");
    return this.requestView(p.accountId, r);
  }

  async requestView(orbitId: string, r: RequestRow): Promise<EnterpriseRequestView> {
    const position = r.missionId === null ? null : await this.positionOf(orbitId, r.missionId);
    return {
      requestId: r.id,
      state: r.state,
      missionId: r.missionId,
      queuePosition: position,
      departmentId: r.departmentId,
      templateId: r.templateId,
      templateRevision: r.templateRevision,
      externalRef: r.externalRef,
      // The decision that refused it, when one did (a request taken, or waiting, names none).
      decisionId: r.state === "refused" || r.state === "failed" ? r.decisionId : null,
      reason: r.reasonCode === null ? null : { code: r.reasonCode, message: r.reason ?? "" },
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }

  // The owner's list (Settings › API access): every request of the account's service accounts, newest first.
  async ownerPage(orbitId: string, q: { serviceAccountId?: unknown; cursor?: unknown; limit?: unknown }): Promise<{ items: EnterpriseRequestRecord[]; nextCursor: string | null }> {
    const serviceAccountId = q.serviceAccountId === undefined || q.serviceAccountId === "" ? null : s(q.serviceAccountId);
    if (serviceAccountId !== null && !isWorkforceId(serviceAccountId)) return { items: [], nextCursor: null };
    const limit = q.limit === undefined ? OWNER_PAGE : Number(q.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > OWNER_PAGE_MAX) throw invalid("invalid_request", `limit must be 1-${OWNER_PAGE_MAX}`);
    const cursor = this.cursorOf(q.cursor);
    const rows = await this.requests.page(orbitId, { serviceAccountId, cursor, limit: limit + 1 });
    const page = rows.slice(0, limit);
    const items = await Promise.all(page.map(async (r) => recordOf(r, await this.requestView(orbitId, r))));
    const last = page.at(-1);
    return { items, nextCursor: rows.length > limit && last !== undefined ? `${last.createdAt}|${last.id}` : null };
  }

  // ---- missions ----------------------------------------------------------------------------------------------------

  async mission(p: PresentedKey, missionId: string): Promise<ExternalMissionView> {
    const r = await this.ownRequest(p, missionId);
    const m = await this.facts(p.accountId, missionId);
    const completion = m.state === "completed" ? await this.completion(p.accountId, missionId) : null;
    return {
      id: m.id,
      requestId: r.id,
      externalRef: m.externalRef,
      departmentId: r.departmentId,
      template: m.templateId === null || m.templateRevision === null ? null : { id: m.templateId, revision: m.templateRevision },
      status: this.statusOf(m),
      queuePosition: m.state === "open" ? await this.positionOf(p.accountId, missionId) : null,
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
      completedAt: completion?.at ?? null,
    };
  }

  // What happened to the mission after `after` (this mission's own count), at most `limit` of it.
  async events(p: PresentedKey, missionId: string, q: { after?: unknown; limit?: unknown }): Promise<ExternalEventPage> {
    const after = q.after === undefined || q.after === "" ? 0 : Number(q.after);
    const limit = q.limit === undefined || q.limit === "" ? EVENTS_PAGE : Number(q.limit);
    if (!Number.isInteger(after) || after < 0) throw new ApiError(HttpStatus.BAD_REQUEST, "invalid_request", "after must be a cursor this feed gave (a whole number, 0 or more).");
    if (!Number.isInteger(limit) || limit < 1 || limit > EVENTS_PAGE_MAX) throw new ApiError(HttpStatus.BAD_REQUEST, "invalid_request", `limit must be 1-${EVENTS_PAGE_MAX}.`);
    await this.ownRequest(p, missionId);
    const m = await this.facts(p.accountId, missionId);
    const rows = await this.db.query(
      `SELECT x.n, x.type, x.occurred_at, x.payload FROM (
         SELECT row_number() OVER (ORDER BY e.txid NULLS FIRST, e.seq) AS n, e.type, e.occurred_at, e.payload
           FROM workforce.events e
          WHERE e.account_id = $1 AND e.mission_id = $2
            AND ((e.aggregate_type = 'mission' AND e.aggregate_id = $2) OR (e.aggregate_type = 'assignment' AND e.aggregate_id = $3::uuid))
            AND e.type = ANY($4::text[])
            AND (e.txid IS NULL OR e.txid < pg_snapshot_xmin(pg_current_snapshot()))
       ) x WHERE x.n > $5 ORDER BY x.n LIMIT $6`,
      [p.accountId, missionId, m.root?.id ?? null, Object.keys(EXTERNAL_EVENT), after, limit],
    );
    const events = rows.map((r) => ({ seq: Number(r.n), type: EXTERNAL_EVENT[s(r.type)] as ExternalEventType, at: iso(r.occurred_at), revision: revisionOf(s(r.type), (r.payload ?? {}) as Record<string, unknown>) }));
    return { events, nextCursor: String(events.at(-1)?.seq ?? after) };
  }

  // The results of a mission the owner accepted: its accepted hand-in's files.
  async artifacts(actor: Actor, p: PresentedKey, missionId: string): Promise<ExternalArtifactList> {
    await this.ownRequest(p, missionId);
    const done = await this.completed(p.accountId, missionId);
    await this.mayRead(actor, p, missionId, "all");
    const rows = await this.db.query("SELECT id, name, media_type, size, sha256 FROM workforce.artifacts WHERE account_id = $1 AND handoff_id = $2 ORDER BY name, id", [p.accountId, done.handoffId]);
    return { missionId, revision: done.revision, artifacts: rows.map((r) => ({ id: s(r.id), name: s(r.name), mediaType: s(r.media_type), size: Number(r.size), sha256: s(r.sha256) })) };
  }

  // One file of the accepted hand-in, its bytes checked against its hash.
  async artifact(actor: Actor, p: PresentedKey, missionId: string, artifactId: string): Promise<{ name: string; mediaType: string; sha256: string; bytes: Buffer }> {
    await this.ownRequest(p, missionId);
    const done = await this.completed(p.accountId, missionId);
    const a = isWorkforceId(artifactId) ? await this.db.one("SELECT name, media_type, sha256 FROM workforce.artifacts WHERE account_id = $1 AND handoff_id = $2 AND id = $3", [p.accountId, done.handoffId, artifactId]) : null;
    if (a === null) throw missing("The artifact");
    await this.mayRead(actor, p, missionId, artifactId);
    const bytes = this.store.read(p.accountId, s(a.sha256));
    if (bytes === null) throw conflictWith("artifact_unavailable", "This result's bytes are not available now: the account's owner restores them.");
    return { name: s(a.name), mediaType: s(a.media_type), sha256: s(a.sha256), bytes };
  }

  // ---- templates ---------------------------------------------------------------------------------------------------

  // The templates its grant lets the key use now, active, with the input each takes.
  async templatesOf(p: PresentedKey): Promise<ExternalTemplateView[]> {
    const sa = await this.accounts.get(p.accountId, p.serviceAccountId, new Date().toISOString());
    if (sa === null) return [];
    const all = await this.templates.list(p.accountId);
    return all
      .filter((t) => sa.grant.templateIds.includes(t.id) && t.state === "active")
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
      .map((t) => ({ id: t.id, name: t.name, revision: t.revision, inputSchema: t.document.inputSchema }));
  }

  // ---- what the reads stand on -------------------------------------------------------------------------------------

  // The request of THIS service account that made the mission: none, and the mission is not there for it.
  private async ownRequest(p: PresentedKey, missionId: string): Promise<RequestRow> {
    const r = isWorkforceId(missionId) ? await this.requests.byMission(p.accountId, missionId, p.serviceAccountId) : null;
    if (r === null) throw missing("The mission");
    return r;
  }

  private async facts(orbitId: string, missionId: string): Promise<MissionFacts> {
    const r = await this.db.one(
      `SELECT m.id, m.state, m.external_ref, m.template_id, m.template_revision, m.created_at, m.updated_at, a.id AS root_id, a.state AS root_state
         FROM workforce.missions m LEFT JOIN workforce.assignments a ON a.account_id = m.account_id AND a.mission_id = m.id AND a.parent_id IS NULL
        WHERE m.account_id = $1 AND m.id = $2`,
      [orbitId, missionId],
    );
    if (r === null) throw missing("The mission");
    return {
      id: s(r.id),
      state: s(r.state),
      externalRef: r.external_ref === null ? null : s(r.external_ref),
      templateId: r.template_id === null ? null : s(r.template_id),
      templateRevision: r.template_revision === null ? null : Number(r.template_revision),
      createdAt: iso(r.created_at),
      updatedAt: iso(r.updated_at),
      root: r.root_id === null ? null : { id: s(r.root_id), state: s(r.root_state) },
    };
  }

  private statusOf(m: MissionFacts): ExternalMissionStatus {
    return ENDED[m.state] ?? STATUS_OF[m.root?.state ?? "QUEUED"] ?? "working";
  }

  // Where a mission's root stands in its employee's queue: 1 and up while it waits there (by the order the scheduler
  // claims in), 0 while it is worked on, null otherwise.
  private async positionOf(orbitId: string, missionId: string): Promise<number | null> {
    const r = await this.db.one(
      `SELECT a.state,
              CASE WHEN a.state = 'QUEUED' THEN (
                SELECT count(*) FROM workforce.assignments q
                 WHERE q.account_id = a.account_id AND q.employee_id = a.employee_id AND q.state = 'QUEUED' AND q.eligible_at <= now() AND q.id <> a.id
                   AND (q.priority + floor(extract(epoch FROM (now() - q.eligible_at)) / ($3 * 60.0)) > a.priority + floor(extract(epoch FROM (now() - a.eligible_at)) / ($3 * 60.0))
                        OR (q.priority + floor(extract(epoch FROM (now() - q.eligible_at)) / ($3 * 60.0)) = a.priority + floor(extract(epoch FROM (now() - a.eligible_at)) / ($3 * 60.0))
                            AND (q.eligible_at, q.id) < (a.eligible_at, a.id)))
              ) END AS ahead
         FROM workforce.assignments a WHERE a.account_id = $1 AND a.mission_id = $2 AND a.parent_id IS NULL`,
      [orbitId, missionId, agingMinutesOf(this.config.sourceEnv)],
    );
    if (r === null) return null;
    const status = STATUS_OF[s(r.state)];
    if (status === "queued") return 1 + Number(r.ahead ?? 0);
    return status === "working" ? 0 : null;
  }

  // The owner's acceptance of the mission's result: the hand-in it accepted, and when.
  private async completion(orbitId: string, missionId: string): Promise<Completion | null> {
    const r = await this.db.one("SELECT payload, occurred_at FROM workforce.events WHERE account_id = $1 AND mission_id = $2 AND aggregate_type = 'mission' AND aggregate_id = $2 AND type = 'MissionCompleted' ORDER BY seq LIMIT 1", [orbitId, missionId]);
    if (r === null) return null;
    const payload = (r.payload ?? {}) as Row;
    return { handoffId: s(payload.handoffId), revision: Number(payload.handoffRevision), at: iso(r.occurred_at) };
  }

  private async completed(orbitId: string, missionId: string): Promise<Completion> {
    const done = await this.completion(orbitId, missionId);
    if (done === null) throw conflictWith("mission_not_completed", "This mission has no accepted result yet: its results are read once the account's owner accepted them.");
    return done;
  }

  // Every read of results is decided under the account's policy, as the service account, and recorded.
  private async mayRead(actor: Actor, p: PresentedKey, missionId: string, artifact: string): Promise<void> {
    const d = await this.policy.decide(actor.governance, { action: "enterprise.artifact.read", resource: missionId, scope: "ACCOUNT", params: { serviceAccount: p.serviceAccountId, mission: missionId, artifact }, grantDepartmentId: p.departmentId });
    if (d.verdict !== "allow") throw refused("policy_denied", `The account's policy does not let this service account read these results (decision ${d.decisionId}).`, { decisionId: d.decisionId });
  }

  // A cursor is one a page gave: the time and id of its last request, exactly as said.
  private cursorOf(v: unknown): { at: string; id: string } | null {
    if (v === undefined || v === null || v === "") return null;
    const [at, id, ...rest] = s(v).split("|");
    const instant = instantOf(at);
    if (instant === null || id === undefined || rest.length > 0 || !isWorkforceId(id)) throw invalid("invalid_request", "cursor must be one a page of this list gave");
    return { at: instant, id };
  }
}
