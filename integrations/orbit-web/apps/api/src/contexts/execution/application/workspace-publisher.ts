// THE WORKSPACES OF ENDED ASSIGNMENTS (Execution): an ACCEPTED assignment's workspace is published to its employee's
// desk ONCE (`workforce.desk_publications` is that once) and then removed; a cancelled or failed one is removed. What was
// accepted -- the files and the toolbox the employee wrote for itself -- is what its next work starts from.
//
// A publish is CLAIMED, ASKED and SETTLED, and the provider is never asked inside a transaction (0.8.2): the claim (a
// `publishing` row: one per employee at a time, in the order its work was accepted) is committed under the employee's
// sandbox lock first; the provider is asked with no transaction open; what it answered is settled in a transaction of its
// own. An answer that is lost -- a crash, a timeout, a provider that could not be reached -- leaves the claim, which is
// asked again (the provider answers a retry of one publish as it answered the first, and finishes one cut short while it
// wrote the desk), never a tree let go after it may have reached the desk. Every ask names its claim (the row's version
// when it was claimed): an answer settles only the claim it was asked for, so one that straggles in after a newer claim
// was made settles nothing. A claim the desk has not answered three times is told to the owner in Needs me (Orbit asks
// on). A durable job drives it (`desk.publish`), one tree a try: asked for when an assignment is accepted, when an
// attempt it waited for has ended, when a sandbox is ready again, after a tree is let go, and by the worker's recovery for
// attempts that wait; the worker also brings the desk up to date itself before it prepares the employee's next attempt.
// A removal is verified before the scratch it committed goes back to the account's storage budget; one that cannot be
// verified is tried again.
//
// A TREE THE DESK COULD NOT TAKE -- the provider REFUSED it: its quota cannot hold it, it was made from the desk before
// later accepted work changed it, it holds what its own employee cannot read, or its publish failed before it wrote the
// desk (or the desk is frozen, its employee archived) -- is KEPT, never dropped: its workspace and its scratch stay, the
// owner is asked in Needs me, and the employee's next attempt waits (admission.service.ts), since it would begin from a
// desk without what was accepted. No later tree of the employee is published past it. The owner publishes it again (one
// kept for the quota or a failure, while its employee is in the office: a person's claim, asked and settled the same
// way), or lets it go (inside the owner's command); a tree let go never reaches the desk, and its workspace goes. Only a
// refusal keeps a tree, so letting one go never drops what reached the desk -- but for a frozen desk, whose refusal says
// when part of the tree may be on it. A desk that is deleted lets every tree kept, claimed or still to publish for it go.
//
// THE TREE OF CONFINED WORK (0.9.0) was never made from the desk and never reaches it: accepted, it is let go by Orbit Web
// itself -- what its owner accepted is the hand-in -- and the employee's next work waits for nothing of it. So is the tree
// of what an employee BEGAN BY ITSELF (0.9.1), a copy of its desk: the work it does by hand may go on meanwhile, so nothing
// it did by itself is written over that, and it goes whatever else of its employee's is kept or being published.
import { Inject, Injectable, Optional, type OnModuleInit } from "@nestjs/common";
import { isWorkforceId, type DeskKeptResult, type IntegrationEvent } from "@orbit-web/contracts";
import { notDeleting } from "../../../infra/db/company-fence.js";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";
import { redactSecrets } from "../../../infra/security/redact.js";
import { systemActor, type Actor } from "../../shared/application/commands.js";
import { conflictWith, DomainError, missing, stale } from "../../shared/domain.js";
import { EventDispatcher } from "../../shared/infrastructure/consumers.js";
import { JobQueue, type JobOutcome, type JobRecord } from "../../shared/infrastructure/jobs.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { DecisionRepository } from "../../work/infrastructure/decisions.js";
import { PUBLISH_REFUSALS, type PublishResult } from "../infrastructure/sandbox/allocator-protocol.js";
import { AdmissionService } from "./admission.service.js";
import { MANAGED_REPOSITORIES, type ManagedRepositories } from "./managed-repositories.port.js";
import { SANDBOX_PROVIDER, type SandboxIds, type SandboxProvider } from "./sandbox.port.js";

export const DESK_PUBLISH_JOB = "desk.publish";
// One try asks the provider for ONE tree, bounded by the provider's own deadline (15 minutes) -- well inside the try's.
const DEADLINE_MS = 20 * 60_000;
const PER_PASS = 1;
// A claim the desk has not answered this many times is told to the owner (Orbit asks on).
const TOLD_AFTER_TRIES = 3;
// How long a person's publish waits for the desk's answer before it answers `publishing` (and Orbit asks on).
export const OWNER_WAIT_MS = 15_000;
// A claim nobody settled in this long is asked again by the worker's recovery.
const STALE_CLAIM_MINUTES = 10;
// An attempt of the next tree still ending: looked at again in this long.
const ENDING_MS = 15_000;

const deskItem = (assignmentId: string): string => `desk:${assignmentId}`;
// Why the work in an ended workspace's repository clones was never promoted (only accepted work is).
const NOT_PROMOTED: Readonly<Record<string, string>> = {
  AssignmentCancelled: "the assignment was cancelled: its work was not accepted",
  AssignmentFailed: "the assignment failed: its work was not accepted",
  AssignmentHandedOver: "the assignment was handed over to another employee: this employee's work in it was not accepted",
};
const ITS_OWN = "the work was its employee's own, done on a copy of the desk: nothing of it comes back to their copies";
const reasonOf = (r: PublishResult): string => (r.reason ?? "it was not published").slice(0, 1000);
const later = (ms: number): string => new Date(Date.now() + ms).toISOString();
const messageOf = (err: unknown): string => redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 1000);

// What a publish came to, as the row says it: only a refusal keeps a tree.
function stateOf(r: PublishResult): "published" | "kept" | "not_published" {
  if (r.published) return "published";
  return r.refusal === "no_workspace" ? "not_published" : "kept";
}

// One claimed tree, as its asking and settling need it.
interface Claim {
  orbitId: string;
  employeeId: string;
  sandboxId: string;
  assignmentId: string;
  missionId: string;
  // The desk's version the tree is published onto: the sandbox's, as Orbit last recorded it.
  deskVersion: number;
  // The claim: the row's version when it was claimed (nothing else moves it while it is being published). An answer
  // settles only the claim it was asked for.
  claim: number;
  // Its employee was archived when it was claimed: the desk is frozen (the provider told so first) before it is asked.
  frozen: boolean;
}

// What one step of an employee's publishing found: a claim to ask, or why there is none. done: nothing left (or no desk
// to publish to); kept: a tree waits for the owner; not_ready: the sandbox cannot take a tree now (its SandboxReady asks
// again); ending: an attempt of the next tree is still ending. A frozen desk (its employee archived) is asked too: it
// answers every claim -- published, if the tree reached it before it froze; else refused, kept for the owner. apart: the next
// tree was of confined work, and was let go.
type Next = { kind: "claim"; claim: Claim } | { kind: "done" } | { kind: "kept" } | { kind: "not_ready"; why: string } | { kind: "ending" } | { kind: "apart" };
type Ended = Exclude<Next, { kind: "claim" } | { kind: "apart" }> | { kind: "more" };

@Injectable()
export class WorkspacePublisher implements OnModuleInit {
  // How long a person's publish waits for the desk's answer (a test shortens it to see a publish still being asked).
  ownerWaitMs = OWNER_WAIT_MS;

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(EventDispatcher) private readonly dispatcher: EventDispatcher,
    @Inject(AdmissionService) private readonly admission: AdmissionService,
    @Inject(DecisionRepository) private readonly decisions: DecisionRepository,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Optional() @Inject(SANDBOX_PROVIDER) private readonly provider: SandboxProvider | null = null,
    // The employee's managed repositories (P13): an accepted assignment's committed work in their clones is promoted into
    // them before its workspace is published; work that was not accepted never is.
    @Optional() @Inject(MANAGED_REPOSITORIES) private readonly repositories: ManagedRepositories | null = null,
  ) {}

  onModuleInit(): void {
    if (this.provider === null) return;
    this.jobs.register({ kind: DESK_PUBLISH_JOB, deadlineMs: DEADLINE_MS, handle: (job) => this.publishJob(job) });
    this.dispatcher.register({ id: "execution.desk", types: ["AssignmentAccepted", "SandboxReady"], handle: (e) => this.wake(e) });
    this.dispatcher.register({ id: "execution.workspace-cleanup", types: ["DeskPublished", "DeskTreeLetGo", "AssignmentCancelled", "AssignmentFailed", "AssignmentHandedOver"], handle: async (e) => this.cleanup(e) });
  }

  // Every accepted tree of the employee that has not reached its desk yet, published now, oldest first. Refused (it
  // throws) when one is kept for the owner, when its sandbox cannot take one, or when the desk gave no answer: the desk
  // does not hold everything the employee had accepted.
  async publishPending(orbitId: string, employeeId: string): Promise<void> {
    if (this.provider === null) return;
    const ended = await this.publishAll(orbitId, employeeId, 100);
    if (ended.kind === "kept") throw new Error("accepted work of this employee is kept for its owner: its desk holds it once the owner publishes it, or never once it is let go");
    if (ended.kind === "not_ready") throw new Error(`accepted work of this employee cannot reach its desk now: ${ended.why}`);
    if (ended.kind === "ending") throw new Error("an attempt of accepted work of this employee is still ending; it reaches the desk once it has");
    if (ended.kind === "more") throw new Error("more accepted work of this employee is still being published to its desk");
  }

  // An attempt ended (the worker, once its run is recorded ended): an assignment accepted while that attempt was still
  // ending was held back (`ending`), and goes on to the desk now -- not once the pause an ending attempt is given is over.
  async attemptEnded(orbitId: string, assignmentId: string, runId: string): Promise<void> {
    if (this.provider === null) return;
    const a = await this.db.one(
      `SELECT a.employee_id FROM workforce.assignments a
        WHERE a.account_id = $1 AND a.id = $2 AND a.state = 'COMPLETED'
          AND NOT EXISTS (SELECT 1 FROM workforce.desk_publications p WHERE p.account_id = a.account_id AND p.assignment_id = a.id)`,
      [orbitId, assignmentId],
    );
    if (a !== null) await this.jobs.enqueue(orbitId, DESK_PUBLISH_JOB, `ended:${runId}`, { employeeId: String(a.employee_id) });
  }

  // The worker's recovery: an employee whose next attempt waits for accepted work to reach its desk, or whose claim went
  // unsettled for a while, is asked on by a job -- at most one an hour each, so a desk that keeps failing is not asked on
  // every pass. Only for a sandbox that can answer (a ready one, or a frozen one; a ready one's SandboxReady asks on its
  // own), the longest waiting first, those asked this hour left out -- so 200 a pass reach every employee in turn.
  async wakeWaiting(): Promise<void> {
    if (this.provider === null) return;
    const hour = Math.floor(Date.now() / 3_600_000);
    const rows = await this.db.query(
      `SELECT w.account_id, w.employee_id, min(w.since) AS since FROM (
         SELECT account_id, employee_id, COALESCE(waiting_since, created_at) AS since FROM workforce.runs WHERE state = 'waiting_for_resources' AND waiting_code = 'desk_publishing'
         UNION ALL
         SELECT account_id, employee_id, COALESCE(decided_at, at) AS since FROM workforce.desk_publications WHERE state = 'publishing' AND COALESCE(decided_at, at) < now() - make_interval(mins => $1)
       ) w
       JOIN workforce.sandboxes s ON s.account_id = w.account_id AND s.employee_id = w.employee_id AND s.state IN ('READY', 'ARCHIVED')
       WHERE NOT EXISTS (SELECT 1 FROM workforce.jobs j WHERE j.account_id = w.account_id AND j.kind = $2 AND j.dedup_key = 'sweep:' || w.employee_id || ':' || $3)
         AND ${notDeleting("w.account_id")}
       GROUP BY w.account_id, w.employee_id
       ORDER BY since, w.account_id, w.employee_id
       LIMIT 200`,
      [STALE_CLAIM_MINUTES, DESK_PUBLISH_JOB, String(hour)],
    );
    for (const r of rows) await this.jobs.enqueue(String(r.account_id), DESK_PUBLISH_JOB, `sweep:${String(r.employee_id)}:${hour}`, { employeeId: String(r.employee_id) });
  }

  // A person's clean refused because accepted work has not reached the desk (DeskService, after its command): the
  // employee's publishing is asked on by a job -- only when a tree is still to publish or being published, at most once an
  // hour. Never published inline: a person's request does not wait on the desk.
  async nudge(orbitId: string, employeeId: string): Promise<void> {
    if (this.provider === null) return;
    const r = await this.db.one(
      `SELECT EXISTS (SELECT 1 FROM workforce.desk_publications WHERE account_id = $1 AND employee_id = $2 AND state = 'publishing')
           OR EXISTS (SELECT 1 FROM workforce.assignments a WHERE a.account_id = $1 AND a.employee_id = $2 AND a.state = 'COMPLETED'
                        AND NOT EXISTS (SELECT 1 FROM workforce.desk_publications p WHERE p.account_id = a.account_id AND p.assignment_id = a.id)) AS owed`,
      [orbitId, employeeId],
    );
    if (r?.owed !== true) return;
    await this.jobs.enqueue(orbitId, DESK_PUBLISH_JOB, `nudge:${employeeId}:${Math.floor(Date.now() / 3_600_000)}`, { employeeId });
  }

  // POST …/desk/kept/:assignmentId/publish, inside the owner's command (DeskService): the kept tree CLAIMED for publishing
  // -- committed with the command and asked after it (`settleWithin`), and by a job should that answer not come. Only a
  // tree kept for the quota or for a failure, once its sandbox is READY; one made from an older desk, or holding what its
  // employee cannot read, can only be let go.
  async claimKept(actor: Actor, employeeId: string, assignmentId: string, expected: number): Promise<DeskKeptResult> {
    if (this.provider === null) throw new DomainError("unavailable", "desk_unavailable", "No sandbox provider is configured.");
    const orbitId = actor.command.orbitId;
    const s = await this.sandboxOf(orbitId, employeeId);
    const k = await this.kept(orbitId, employeeId, assignmentId, expected);
    if (s === null || s.state !== "READY") throw conflictWith("desk_unavailable", `The employee's sandbox is ${s === null ? "gone" : String(s.state)}: a kept work tree is published once it is READY.`);
    if (k.refusal === "moved") throw conflictWith("desk_refused", "This work tree was made from the desk before later accepted work changed it: published, it would put back what that work changed. It can only be let go.", { refusal: "moved" });
    if (k.refusal !== "quota" && k.refusal !== "failed") throw conflictWith("desk_refused", "This work tree holds what its employee cannot read: the desk cannot take it. It can only be let go.", { refusal: String(k.refusal) });
    const r = await this.db.one(
      "UPDATE workforce.desk_publications SET state = 'publishing', decided_by = $3, decided_at = $4, tries = 0, last_error = NULL, version = version + 1 WHERE account_id = $1 AND assignment_id = $2 RETURNING version",
      [orbitId, assignmentId, actor.command.actor, new Date().toISOString()],
    );
    const version = Number(r?.version);
    // Should its answer not come within the person's wait, a job asks on (and goes on to the employee's later work). The
    // item asking the owner stays open until the claim settles.
    await this.jobs.enqueue(orbitId, DESK_PUBLISH_JOB, `kept:${assignmentId}:${version}`, { employeeId }, { runAt: later(this.ownerWaitMs + 5000) });
    await this.outbox.touched(orbitId, ["roster", "missions"], String(k.mission_id));
    return { assignmentId, state: "publishing", deskVersion: Number(s.desk_version), digest: null, version };
  }

  // After a person's publish committed its claim: the desk asked now, and its answer waited for -- for `waitMs` at most.
  // How the claim stands then: published; still `publishing` (no answer yet: Orbit asks on, and the desk shows how it
  // ends); or refused again (409, nothing changed on the desk).
  async settleWithin(orbitId: string, employeeId: string, assignmentId: string, waitMs = this.ownerWaitMs): Promise<DeskKeptResult> {
    const c = await this.claimOf(orbitId, employeeId, assignmentId);
    if (c !== null) {
      const asked = this.ask(c).then((r) => this.settle(c, r)).then(() => undefined, () => undefined);
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([asked, new Promise<void>((resolve) => (timer = setTimeout(resolve, waitMs)))]);
      clearTimeout(timer);
    }
    return this.resultOf(orbitId, employeeId, assignmentId);
  }

  // POST …/desk/kept/:assignmentId/let-go, inside the owner's command: the kept tree never reaches the desk; its
  // workspace goes, and its scratch with it. A tree being published is not let go: the desk may be taking it.
  async letGoKept(actor: Actor, employeeId: string, assignmentId: string, expected: number): Promise<DeskKeptResult> {
    const orbitId = actor.command.orbitId;
    const s = await this.sandboxOf(orbitId, employeeId);
    const k = await this.kept(orbitId, employeeId, assignmentId, expected);
    const version = await this.letGo(actor, employeeId, s, k, "resolved", "let go");
    // The employee's later accepted work goes on to its desk.
    if (this.provider !== null) await this.jobs.enqueue(orbitId, DESK_PUBLISH_JOB, `after:${assignmentId}`, { employeeId });
    return { assignmentId, state: "let_go", deskVersion: Number(s?.desk_version ?? 0), digest: null, version };
  }

  // A desk that is deleted (inside the command that deletes it, under its sandbox's lock): every tree kept, claimed or
  // still to publish for it goes -- nothing could ever reach it. A claim being asked meanwhile settles nothing.
  async letGoAllKept(actor: Actor, employeeId: string): Promise<void> {
    const orbitId = actor.command.orbitId;
    const s = await this.sandboxOf(orbitId, employeeId);
    const held = await this.db.query(
      `SELECT p.assignment_id, p.refusal, a.mission_id FROM workforce.desk_publications p
         JOIN workforce.assignments a ON a.account_id = p.account_id AND a.id = p.assignment_id
        WHERE p.account_id = $1 AND p.employee_id = $2 AND p.state IN ('kept', 'publishing')
        ORDER BY p.at, p.assignment_id FOR UPDATE OF p`,
      [orbitId, employeeId],
    );
    const never = await this.db.query(
      `SELECT a.id AS assignment_id, NULL AS refusal, a.mission_id FROM workforce.assignments a
        WHERE a.account_id = $1 AND a.employee_id = $2 AND a.state = 'COMPLETED'
          AND NOT EXISTS (SELECT 1 FROM workforce.desk_publications p WHERE p.account_id = a.account_id AND p.assignment_id = a.id)
        ORDER BY a.finished_at, a.id`,
      [orbitId, employeeId],
    );
    for (const k of [...held, ...never]) await this.letGo(actor, employeeId, s, k, "withdrawn", "its desk was deleted");
  }

  // ---- one employee's publishing: claim, ask, settle ------------------------------------------------------------------

  // The job: the employee's accepted trees, published in turn. Not now while an attempt of the next one is still ending;
  // ended when one is kept (the owner's to answer) or its sandbox cannot take one (its SandboxReady asks again). A desk
  // that gives no answer fails the try: tried again, the claim kept.
  private async publishJob(job: JobRecord): Promise<JobOutcome> {
    const employeeId = job.payload.employeeId;
    if (typeof employeeId !== "string" || !isWorkforceId(employeeId)) return undefined;
    const ended = await this.publishAll(job.accountId, employeeId, PER_PASS);
    if (ended.kind === "ending") return { deferUntil: later(ENDING_MS) };
    if (ended.kind === "more") return { deferUntil: later(0) };
    return undefined;
  }

  // The employee's accepted trees not on its desk yet, each claimed, asked and settled in turn -- at most `limit` of
  // them. Why it stopped; it throws when the desk gave no answer (the claim stays, asked again).
  private async publishAll(orbitId: string, employeeId: string, limit: number): Promise<Ended> {
    for (let n = 0; n < limit; n++) {
      const next = await this.claimNext(orbitId, employeeId);
      if (next.kind === "apart") continue;
      if (next.kind !== "claim") return next;
      await this.settle(next.claim, await this.ask(next.claim));
    }
    return { kind: "more" };
  }

  // Under the employee's sandbox lock: the claim to ask now -- one already made (its answer was lost, or it is being asked
  // elsewhere: asked again, the desk answers as it did), else the next accepted tree not on the desk, claimed and
  // committed here. Never past a kept tree, never while an attempt of the tree is ending, never into a sandbox that
  // cannot take it.
  private async claimNext(orbitId: string, employeeId: string): Promise<Next> {
    return this.db.tx(async (): Promise<Next> => {
      const s = await this.sandboxOf(orbitId, employeeId);
      if (s === null || s.state === "DELETING" || s.state === "DELETED") return { kind: "done" };
      if (s.state !== "READY" && s.state !== "ARCHIVED") return { kind: "not_ready", why: `its sandbox is ${String(s.state)}` };
      const letGo = async (a: Row): Promise<Next> => {
        await this.letGo(systemActor(orbitId, "desk-publisher", deskItem(String(a.id))), employeeId, s, { assignment_id: a.id, mission_id: a.mission_id, refusal: null }, "withdrawn", "kept apart from the desk");
        return { kind: "apart" };
      };
      // What it began by itself, and no attempt of it is ending (one still ending is asked for again once it has).
      const own = await this.db.one(
        `SELECT a.id, a.mission_id FROM workforce.assignments a
          WHERE a.account_id = $1 AND a.employee_id = $2 AND a.state = 'COMPLETED' AND a.apart
            AND NOT EXISTS (SELECT 1 FROM workforce.desk_publications p WHERE p.account_id = a.account_id AND p.assignment_id = a.id)
            AND NOT EXISTS (SELECT 1 FROM workforce.runs r WHERE r.account_id = a.account_id AND r.assignment_id = a.id AND r.state IN ('starting', 'running', 'unknown'))
          ORDER BY a.finished_at, a.id LIMIT 1`,
        [orbitId, employeeId],
      );
      if (own !== null) return letGo(own);
      const claim = (assignmentId: string, missionId: string, version: number): Next => ({ kind: "claim", claim: { orbitId, employeeId, sandboxId: String(s.id), assignmentId, missionId, deskVersion: Number(s.desk_version), claim: version, frozen: s.state === "ARCHIVED" } });
      const held = await this.db.one(
        `SELECT p.assignment_id, p.state, p.version, a.mission_id FROM workforce.desk_publications p
           JOIN workforce.assignments a ON a.account_id = p.account_id AND a.id = p.assignment_id
          WHERE p.account_id = $1 AND p.employee_id = $2 AND p.state IN ('publishing', 'kept')
          ORDER BY p.state = 'publishing' DESC, p.at, p.assignment_id LIMIT 1`,
        [orbitId, employeeId],
      );
      if (held !== null) return held.state === "publishing" ? claim(String(held.assignment_id), String(held.mission_id), Number(held.version)) : { kind: "kept" };
      const next = await this.db.one(
        `SELECT a.id, a.mission_id, m.confined IS NOT NULL AS apart,
                EXISTS (SELECT 1 FROM workforce.runs r WHERE r.account_id = a.account_id AND r.assignment_id = a.id AND r.state IN ('starting', 'running', 'unknown')) AS ending
           FROM workforce.assignments a
           JOIN workforce.missions m ON m.account_id = a.account_id AND m.id = a.mission_id
          WHERE a.account_id = $1 AND a.employee_id = $2 AND a.state = 'COMPLETED' AND NOT a.apart
            AND NOT EXISTS (SELECT 1 FROM workforce.desk_publications p WHERE p.account_id = a.account_id AND p.assignment_id = a.id)
          ORDER BY a.finished_at, a.id LIMIT 1`,
        [orbitId, employeeId],
      );
      if (next === null) return { kind: "done" };
      if (next.ending === true) return { kind: "ending" };
      if (next.apart === true) return letGo(next);
      const made = await this.db.one(
        "INSERT INTO workforce.desk_publications (account_id, assignment_id, employee_id, state, desk_version, changed, changed_total, at) VALUES ($1, $2, $3, 'publishing', $4, '[]'::jsonb, 0, $5) RETURNING version",
        [orbitId, String(next.id), employeeId, Number(s.desk_version), new Date().toISOString()],
      );
      return claim(String(next.id), String(next.mission_id), Number(made?.version));
    });
  }

  // The provider asked, with no transaction open. A try that got no answer (or one that is not an answer) is recorded on
  // its claim -- what asking it cost -- and thrown: the claim stays, asked again; past TOLD_AFTER_TRIES the owner is told.
  // The desk of an archived employee is frozen first (archiving it records only Orbit's own row): it answers what reached
  // it before, and takes nothing more. The accepted work committed in the workspace's clones of the employee's managed
  // repositories is promoted into them first (a promotion the copies could not be asked for is asked again with the
  // claim; one already settled is never asked again), whatever the desk then answers: the work was accepted.
  private async ask(c: Claim): Promise<PublishResult> {
    const provider = this.provider;
    if (provider === null) throw new Error("no sandbox provider is configured");
    const ids: SandboxIds = { orbitId: c.orbitId, employeeId: c.employeeId, sandboxId: c.sandboxId };
    try {
      if (c.frozen) await provider.archiveEmployee(ids);
      await this.promote(c);
      const r = await provider.publishWorkspace(ids, c.assignmentId, c.deskVersion, c.claim);
      if (r.published && (typeof r.digest !== "string" || !/^[0-9a-f]{64}$/.test(r.digest))) throw new Error("the desk answered published without naming what it holds (a digest)");
      if (!r.published && !(PUBLISH_REFUSALS as readonly (string | null)[]).includes(r.refusal)) throw new Error(`the desk answered neither published nor a refusal it may give (${String(r.refusal)})`);
      return r;
    } catch (err) {
      const why = messageOf(err);
      await this.unanswered(c, why);
      throw new Error(`the desk gave no answer: ${why}`, { cause: err });
    }
  }

  private async promote(c: Claim): Promise<void> {
    if (this.repositories === null) return;
    try {
      await this.repositories.promoteAccepted(c.orbitId, c.employeeId, c.sandboxId, c.assignmentId);
    } catch (err) {
      throw new Error(`its accepted work could not be promoted into the employee's managed repositories (${messageOf(err)})`, { cause: err });
    }
  }

  // A try of a claim the desk did not answer, recorded on it (only while it is that claim) and told to the office (a desk
  // page shows how the last try went); told to the owner once it has gone unanswered TOLD_AFTER_TRIES times -- the item
  // says Orbit asks on, and goes once the claim settles. Its sandbox's lock first, then the claim's: the order every
  // claim, settle and word on a kept tree takes, so none of them waits on another in turn.
  private async unanswered(c: Claim, why: string): Promise<void> {
    await this.db.tx(async () => {
      await this.sandboxOf(c.orbitId, c.employeeId);
      const r = await this.db.one("UPDATE workforce.desk_publications SET tries = tries + 1, last_error = $3 WHERE account_id = $1 AND assignment_id = $2 AND state = 'publishing' AND version = $4 RETURNING tries", [c.orbitId, c.assignmentId, why, c.claim]);
      if (r === null) return;
      await this.outbox.touched(c.orbitId, ["roster", "missions"], c.missionId);
      const tries = Number(r.tries);
      if (tries < TOLD_AFTER_TRIES) return;
      const e = await this.namesOf(c);
      await this.decisions.open({
        orbitId: c.orbitId,
        kind: "desk_publication",
        missionId: c.missionId,
        assignmentId: c.assignmentId,
        title: `Desk: ${e.title}`,
        reason: `Publishing this accepted work to the desk has not ended in ${tries} tries (the last: ${why.slice(0, 300)}). ${c.frozen ? `${e.name} has left the office: once the desk answers, the tree is kept for you to let go;` : `${e.name}'s next work waits for it;`} Orbit keeps asking.`,
        waiting: null,
        deadline: null,
        pin: { assignmentVersion: null, handoffDigest: null, deliveryId: null },
        dedupKey: deskItem(c.assignmentId),
      });
    });
  }

  // What the desk answered, settled in a transaction of its own (its sandbox's lock, then the claim's): published -- the
  // desk moved, and is told; refused -- kept for the owner and asked about, or not published when nothing was left.
  // Nothing when the claim is not the one asked: settled already (another asker), let go with its desk, or claimed anew
  // since (an answer straggling in for an older claim). Either way the item about it is answered or kept current.
  private async settle(c: Claim, r: PublishResult): Promise<void> {
    await this.db.tx(async () => {
      const s = await this.sandboxOf(c.orbitId, c.employeeId);
      const p = await this.db.one("SELECT state, decided_by, version FROM workforce.desk_publications WHERE account_id = $1 AND assignment_id = $2 FOR UPDATE", [c.orbitId, c.assignmentId]);
      if (s === null || p === null || p.state !== "publishing" || Number(p.version) !== c.claim) return;
      const by = p.decided_by === null ? null : String(p.decided_by);
      const ids: SandboxIds = { orbitId: c.orbitId, employeeId: c.employeeId, sandboxId: String(s.id) };
      const at = new Date().toISOString();
      const state = stateOf(r);
      if (state === "published") {
        await this.db.query(
          `UPDATE workforce.desk_publications SET state = 'published', digest = $3, desk_version = $4, changed = $5::jsonb, changed_total = $6, at = CASE WHEN decided_by IS NULL THEN $7::timestamptz ELSE at END,
                  tries = tries + 1, last_error = NULL, version = version + 1
            WHERE account_id = $1 AND assignment_id = $2`,
          [c.orbitId, c.assignmentId, r.digest, r.deskVersion, jsonParam(r.changed.slice(0, 500)), r.changedTotal, at],
        );
        const version = await this.moved(ids, r.deskVersion, at);
        await this.decisions.close(c.orbitId, deskItem(c.assignmentId), "resolved", "published", by);
        await this.told(ids, version, c, r, state, by);
        return;
      }
      // Refused: nothing was written. Kept (a person's claim refused again is kept again, its person's word spent), or not
      // published when nothing was left of the tree.
      await this.db.query(
        `UPDATE workforce.desk_publications SET state = $3, refusal = $4, reason = $5, desk_version = $6, at = $7, decided_by = NULL, decided_at = NULL, tries = tries + 1, last_error = NULL, version = version + 1
          WHERE account_id = $1 AND assignment_id = $2`,
        [c.orbitId, c.assignmentId, state, r.refusal, reasonOf(r), r.deskVersion, at],
      );
      if (state === "kept") await this.askOwner(c, r, s.state === "ARCHIVED");
      if (state === "not_published") await this.decisions.close(c.orbitId, deskItem(c.assignmentId), "withdrawn", "nothing was left to publish", by);
      await this.told(ids, Number(s.version), c, r, state, by);
    });
  }

  // ---- the workspace of an assignment that ended ----------------------------------------------------------------------

  // An accepted assignment, or a sandbox ready again: its employee's accepted work goes on to its desk -- by a job, never
  // inside the dispatcher's transaction (asking the desk is an effect outside Orbit Web's database).
  private async wake(e: IntegrationEvent): Promise<void> {
    if (e.type === "SandboxReady") {
      if (typeof e.payload.employeeId === "string") await this.jobs.enqueue(e.accountId, DESK_PUBLISH_JOB, `ready:${e.aggregateId}:${e.aggregateVersion}`, { employeeId: e.payload.employeeId });
      return;
    }
    const a = await this.db.one("SELECT employee_id, state FROM workforce.assignments WHERE account_id = $1 AND id = $2", [e.accountId, e.aggregateId]);
    if (a !== null && a.state === "COMPLETED") await this.jobs.enqueue(e.accountId, DESK_PUBLISH_JOB, `accepted:${e.aggregateId}`, { employeeId: String(a.employee_id) });
  }

  // The workspace of an assignment that ended goes, verified; then its scratch commitment goes back. A tree kept for its
  // owner stays: it goes once it is published or let go.
  private async cleanup(e: IntegrationEvent): Promise<void> {
    const provider = this.provider;
    if (provider === null) return;
    if (e.type === "DeskPublished" && e.payload.state === "kept") return;
    const assignmentId = e.type === "DeskPublished" || e.type === "DeskTreeLetGo" ? String(e.payload.assignmentId ?? "") : e.aggregateId;
    const a = await this.db.one("SELECT employee_id, apart FROM workforce.assignments WHERE account_id = $1 AND id = $2", [e.accountId, assignmentId]);
    if (a === null) return;
    // Handed over: the workspace that goes is the one its former holder worked in (the new holder starts from its own desk).
    const holder = e.type === "AssignmentHandedOver" ? String(e.payload.fromEmployeeId ?? "") : String(a.employee_id);
    // Whatever of its clones of the employee's managed repositories was not promoted never will be (accepted work was
    // promoted before its tree was published): recorded with why.
    if (isWorkforceId(holder)) await this.repositories?.notPromoted(e.accountId, holder, assignmentId, NOT_PROMOTED[e.type] ?? (a.apart === true ? ITS_OWN : "its workspace went before its work was promoted"));
    const s = await this.db.one("SELECT id FROM workforce.sandboxes WHERE account_id = $1 AND employee_id = $2", [e.accountId, holder]);
    if (s === null) return;
    const live = await this.db.one("SELECT 1 AS live FROM workforce.runs WHERE account_id = $1 AND assignment_id = $2 AND state IN ('starting', 'running', 'unknown') LIMIT 1", [e.accountId, assignmentId]);
    if (live !== null) throw new Error("an attempt of the assignment is still ending; its workspace is removed once it has");
    const r = await provider.removeWorkspace({ orbitId: e.accountId, employeeId: holder, sandboxId: String(s.id) }, assignmentId);
    if (!r.gone) throw new Error(`the workspace was not verified removed: ${r.detail}`);
    // The work goes on under its new holder: its scratch commitment (per assignment) stays.
    if (e.type !== "AssignmentHandedOver") await this.admission.releaseScratch(e.accountId, assignmentId);
  }

  // ---- small things ---------------------------------------------------------------------------------------------------

  // The employee's sandbox, locked: every claim, settle and word on a kept tree takes it first.
  private async sandboxOf(orbitId: string, employeeId: string): Promise<Row | null> {
    return this.db.one("SELECT id, state, desk_version, version FROM workforce.sandboxes WHERE account_id = $1 AND employee_id = $2 FOR UPDATE", [orbitId, employeeId]);
  }

  // A kept tree of the employee, locked, at the version the person read: another account's, or another employee's, is
  // not found; one no longer kept -- or being published, which the desk may be taking -- is a conflict.
  private async kept(orbitId: string, employeeId: string, assignmentId: string, expected: number): Promise<Row> {
    const k = await this.db.one(
      "SELECT p.assignment_id, p.state, p.refusal, p.version, a.mission_id FROM workforce.desk_publications p JOIN workforce.assignments a ON a.account_id = p.account_id AND a.id = p.assignment_id WHERE p.account_id = $1 AND p.employee_id = $2 AND p.assignment_id = $3 FOR UPDATE OF p",
      [orbitId, employeeId, assignmentId],
    );
    if (k === null) throw missing("Kept work tree");
    if (Number(k.version) !== expected) throw stale(`The kept work tree is at version ${String(k.version)}, not ${expected}: look at the desk again.`);
    if (k.state === "publishing") throw conflictWith("desk_publishing", "This work tree is being published: the desk has not answered yet. Look at the desk again in a moment.");
    if (k.state !== "kept") throw conflictWith("not_kept", `This work tree is no longer kept: it was ${k.state === "let_go" ? "let go" : String(k.state).replace("_", " ")}.`);
    return k;
  }

  // The claim a person's publish made, as asking it needs it; null when it is no longer being published.
  private async claimOf(orbitId: string, employeeId: string, assignmentId: string): Promise<Claim | null> {
    const r = await this.db.one(
      `SELECT s.id AS sandbox_id, s.state AS sandbox_state, s.desk_version, p.version, a.mission_id FROM workforce.desk_publications p
         JOIN workforce.sandboxes s ON s.account_id = p.account_id AND s.employee_id = p.employee_id
         JOIN workforce.assignments a ON a.account_id = p.account_id AND a.id = p.assignment_id
        WHERE p.account_id = $1 AND p.employee_id = $2 AND p.assignment_id = $3 AND p.state = 'publishing'`,
      [orbitId, employeeId, assignmentId],
    );
    return r === null ? null : { orbitId, employeeId, sandboxId: String(r.sandbox_id), assignmentId, missionId: String(r.mission_id), deskVersion: Number(r.desk_version), claim: Number(r.version), frozen: r.sandbox_state === "ARCHIVED" };
  }

  // How a kept tree a person asked to publish stands now: published, still publishing, or refused again (409).
  private async resultOf(orbitId: string, employeeId: string, assignmentId: string): Promise<DeskKeptResult> {
    const p = await this.db.one("SELECT state, refusal, reason, desk_version, digest, version FROM workforce.desk_publications WHERE account_id = $1 AND employee_id = $2 AND assignment_id = $3", [orbitId, employeeId, assignmentId]);
    if (p === null) throw missing("Kept work tree");
    const version = Number(p.version);
    if (p.state === "published") return { assignmentId, state: "published", deskVersion: Number(p.desk_version), digest: String(p.digest), version };
    if (p.state === "publishing") return { assignmentId, state: "publishing", deskVersion: Number(p.desk_version), digest: null, version };
    if (p.state === "let_go") throw conflictWith("not_kept", "This work tree was let go: its desk was deleted.");
    const then = p.refusal === "quota" ? "Give the desk more room (the employee's resources), or let it go." : p.refusal === "failed" ? "Publish it again, or let it go." : p.refusal === "no_workspace" ? "Nothing was left of it to publish." : "It can only be let go.";
    throw conflictWith("desk_refused", `The desk could not take it: ${String(p.reason ?? "it was not published")}. ${then}`, { refusal: String(p.refusal), version });
  }

  // A tree let go (kept, claimed, or never claimed when its desk is deleted): the row says who and when, the event takes
  // its workspace away (cleanup), the item is answered. Its new version.
  private async letGo(actor: Actor, employeeId: string, s: Row | null, k: Row, item: "resolved" | "withdrawn", resolution: string): Promise<number> {
    const orbitId = actor.command.orbitId;
    const assignmentId = String(k.assignment_id);
    const missionId = String(k.mission_id);
    const at = new Date().toISOString();
    const r = await this.db.one(
      `INSERT INTO workforce.desk_publications (account_id, assignment_id, employee_id, state, desk_version, changed, changed_total, at, decided_by, decided_at)
       VALUES ($1, $2, $3, 'let_go', $4, '[]'::jsonb, 0, $5, $6, $5)
       ON CONFLICT (account_id, assignment_id) DO UPDATE SET state = 'let_go', decided_by = EXCLUDED.decided_by, decided_at = EXCLUDED.decided_at, last_error = NULL, version = workforce.desk_publications.version + 1
       RETURNING version`,
      [orbitId, assignmentId, employeeId, Number(s?.desk_version ?? 0), at, actor.command.actor],
    );
    const refusal = k.refusal === null || k.refusal === undefined ? null : String(k.refusal);
    const event = { type: "DeskTreeLetGo" as const, aggregateType: "sandbox" as const, aggregateId: String(s?.id ?? employeeId), aggregateVersion: Number(s?.version ?? 0), missionId, payload: { employeeId, assignmentId, refusal, by: actor.command.actor } };
    await this.outbox.append(actor.command, [event]);
    await this.decisions.close(orbitId, deskItem(assignmentId), item, resolution, actor.command.actor);
    await this.outbox.touched(orbitId, ["roster", "missions"], missionId);
    return Number(r?.version);
  }

  // The desk moved to a version: the sandbox says so. Its new version.
  private async moved(ids: SandboxIds, deskVersion: number, at: string): Promise<number> {
    const r = await this.db.one("UPDATE workforce.sandboxes SET desk_version = $3, updated_at = $4, version = version + 1 WHERE account_id = $1 AND id = $2 RETURNING version", [ids.orbitId, ids.sandboxId, deskVersion, at]);
    return Number(r?.version ?? 0);
  }

  // The employee's name and the mission's title, as an item about one of its trees says them.
  private async namesOf(c: Claim): Promise<{ name: string; title: string }> {
    const e = await this.db.one(
      "SELECT (SELECT name FROM workforce.employees WHERE account_id = $1 AND id = $2) AS name, (SELECT title FROM workforce.missions WHERE account_id = $1 AND id = $3) AS title",
      [c.orbitId, c.employeeId, c.missionId],
    );
    return { name: e === null || e.name === null ? "The employee" : String(e.name), title: e === null || e.title === null ? "accepted work" : String(e.title) };
  }

  // The owner is asked about a kept tree in Needs me: one item per tree, its reason the desk's latest. A frozen desk's
  // tree (its employee archived) can only be let go.
  private async askOwner(c: Claim, r: PublishResult, frozen: boolean): Promise<void> {
    const e = await this.namesOf(c);
    const again = !frozen && (r.refusal === "quota" || r.refusal === "failed");
    const then = !again ? "It can only be let go" : r.refusal === "quota" ? "Publish it once the desk has room (its resources), or let it go" : "Publish it again, or let it go";
    await this.decisions.open({
      orbitId: c.orbitId,
      kind: "desk_publication",
      missionId: c.missionId,
      assignmentId: c.assignmentId,
      title: `Desk: ${e.title}`,
      reason: `${reasonOf(r)}. ${frozen ? "Its employee left the office" : `${e.name}'s next work waits for it`}. ${then}.`,
      waiting: null,
      deadline: null,
      pin: { assignmentVersion: null, handoffDigest: null, deliveryId: null },
      dedupKey: deskItem(c.assignmentId),
    });
  }

  // DeskPublished, by the publisher (a person's claim names the person who asked).
  private async told(ids: SandboxIds, version: number, c: Claim, r: PublishResult, state: string, by: string | null): Promise<void> {
    const actor = systemActor(ids.orbitId, "desk-publisher", deskItem(c.assignmentId));
    const payload = { employeeId: ids.employeeId, assignmentId: c.assignmentId, state, published: r.published, refusal: r.refusal, deskVersion: r.deskVersion, digest: r.published ? r.digest : null, changed: r.changedTotal, reason: r.refusal === null ? null : reasonOf(r), by };
    await this.outbox.append(actor.command, [{ type: "DeskPublished", aggregateType: "sandbox", aggregateId: ids.sandboxId, aggregateVersion: version, missionId: c.missionId, payload }]);
    await this.outbox.touched(ids.orbitId, ["roster", "missions"], c.missionId);
  }
}
