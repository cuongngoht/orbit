// A DELIVERY FOLLOWED AT ITS PROVIDER (Factory context, application; ADR 0067 F8): where a pull request of the Factory's
// stands, and what the checks its project requires came to on the very commit that was verified.
//
//   by itself    from the moment it is open: often while something is still to come, less and less while nothing moves, once
//                an hour when nothing is under way, and for two weeks. Its time is kept with it, so whichever server comes
//                next goes on where the last one stopped
//   on a hint    a webhook says that something happened there. It is read sooner for that, also when it was being read just
//                then: what the webhook says of it is never taken
//   on a word    before a hand-in, before an acceptance, and when a person asks
//
// It is only ever read: whatever it shows, nothing out there is written, started or stopped. A look is whole or it is
// nothing, and an older one never takes the place of a newer; what could not be read is said beside what is known, and
// whether that passes by itself or somebody here has to mend it. (That a provider asked to be left alone is the business of
// whatever carries a request to it: infra/providers/transport.ts. Here it is one more reason why it could not be read, and
// it is not read by itself before that is over.)
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { isWorkforceId, type FactoryChecksProblem, type FactoryChecksReview, type FactoryChecksStatus, type RepositoryWorkflowsView } from "@orbit-web/contracts";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Db } from "../../../infra/db/db.js";
import { ProviderError, type ProviderProblem } from "../../../infra/providers/transport.js";
import { redactSecrets } from "../../../infra/security/redact.js";
import { AccessStore } from "../../../modules/employee-access/access.store.js";
import type { ProviderSignal, ProviderSignalListener } from "../../automation/application/provider-signals.port.js";
import { runAt } from "../../automation/domain/run-failure.js";
import { RunFailures, toldAs } from "../../automation/infrastructure/run-failures.js";
import { conflictWith, DomainError, missing } from "../../shared/domain.js";
import { JobQueue } from "../../shared/infrastructure/jobs.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import type { FactoryLook } from "../../work/application/factory-verification-gate.port.js";
import { checksOf, nextReading, wokenAt, type CheckRun } from "../domain/checks.js";
import { checksInWords } from "../domain/delivery-way.js";
import { sentence } from "../domain/pull-request.js";
import { CheckHosts, NotToBeRead, type SeenDelivery } from "../infrastructure/check.hosts.js";
import { DeliveryChecksRepository, type DueReading, type FollowedRow } from "../infrastructure/delivery-checks.repository.js";
import { DeliveryStanding } from "./delivery-standing.js";

// One job for each time a pull request is due; it holds its id alone.
const CHECKS_JOB = "factory.checks";

const MINUTE = 60_000;
const TICK_MS = MINUTE;
const A_ROUND = 200;
// How long a look may take: by itself, and while somebody waits for it.
const BY_ITSELF_MS = 2 * MINUTE;
export const WHILE_WAITING_MS = 25_000;
// How many runs that failed are asked in one look what went wrong in them: the next look asks the others.
const FAILURES_A_LOOK = 5;
// A job has as long as its look, and a little for keeping what it saw.
const JOB_MS = BY_ITSELF_MS + MINUTE;

const iso = (at: number): string => new Date(at).toISOString();
const brief = (err: unknown): string => redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 400);

// The events that can change what a delivery stands at: a run, a push to either of its branches, the pull request itself.
const ON_GITHUB = ["workflow_run", "check_suite", "check_run", "pull_request", "push"];
const isRunInAzure = (type: string): boolean => type.startsWith("build.") || type.startsWith("ms.vss-pipelines.");
const isChangeInAzure = (type: string): boolean => type === "git.push" || type.startsWith("git.pullrequest.");

// What keeps something from being read and does not pass by itself: Orbit Web is not signed in there any more, or not let in,
// or what it asks for is not there, or is more than can be read.
const LASTS: readonly ProviderProblem[] = ["unauthorized", "forbidden", "not_found", "refused"];
const lasts = (err: unknown): boolean => (err instanceof ProviderError ? LASTS.includes(err.problem) : err instanceof NotToBeRead);

// Where one is followed that a webhook may be about. (Azure DevOps does not say in which repository a run is: any of them.)
function placeOf(s: ProviderSignal): { repository: string | null } | null {
  if (s.provider === "azure_devops" && isRunInAzure(s.eventType)) return { repository: null };
  const tells = s.provider === "github" ? ON_GITHUB.includes(s.eventType) : isChangeInAzure(s.eventType);
  return tells && s.repositoryId !== null ? { repository: s.repositoryId } : null;
}

@Injectable()
export class DeliveryChecks implements ProviderSignalListener, OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger("FactoryChecks");
  private timer: NodeJS.Timeout | null = null;
  private ticking: Promise<void> | null = null;

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(DeliveryChecksRepository) private readonly checks: DeliveryChecksRepository,
    @Inject(CheckHosts) private readonly hosts: CheckHosts,
    @Inject(RunFailures) private readonly failures: RunFailures,
    @Inject(DeliveryStanding) private readonly standing: DeliveryStanding,
    @Inject(AccessStore) private readonly access: AccessStore,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  onModuleInit(): void {
    this.jobs.register({ kind: CHECKS_JOB, deadlineMs: JOB_MS, handle: (job, { signal }) => this.byItself(job.accountId, job.payload.pullRequestId, signal) });
  }

  onApplicationBootstrap(): void {
    if (process.env.ORBIT_WEB_DISABLE_TIMERS === "1") return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
    void this.tick();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer !== null) clearInterval(this.timer);
    await this.ticking;
  }

  private now(): number {
    return this.clock.now().getTime();
  }

  // ---- by itself, and on a hint --------------------------------------------------------------------------------------------------

  // Has each that is due read. One round at a time; asked for during one, it is that one's answer.
  tick(): Promise<void> {
    this.ticking ??= this.round()
      .catch((err: unknown) => this.logger.error(`the deliveries that are due could not be looked for: ${brief(err)}`))
      .finally(() => {
        this.ticking = null;
      });
    return this.ticking;
  }

  private async round(): Promise<void> {
    const now = this.now();
    for (const due of await this.checks.due(iso(now), A_ROUND)) await this.soon(due, now);
  }

  async heard(s: ProviderSignal): Promise<void> {
    const at = placeOf(s);
    if (at === null) return;
    const { orbitId } = s;
    const now = this.now();
    const woken = await this.db.tx(async () => {
      const due: DueReading[] = [];
      for (const r of await this.checks.followedAt(orbitId, s.provider, at.repository)) {
        const dueAt = wokenAt({ now, triedAt: r.triedAt === null ? null : Date.parse(r.triedAt), newsAt: Date.parse(r.newsAt), dueAt: Date.parse(r.dueAt) });
        await this.checks.wake(orbitId, r.id, iso(now), iso(dueAt));
        if (dueAt <= now) due.push({ orbitId, id: r.id, dueAt: iso(dueAt) });
      }
      return due;
    });
    for (const due of woken) await this.soon(due, now);
  }

  // One job for each time it is due, however often that is seen; and the next one once that one's time is over.
  private async soon({ orbitId, id, dueAt }: DueReading, now: number): Promise<void> {
    await this.jobs.enqueue(orbitId, CHECKS_JOB, `${id}:${dueAt}:${Math.floor((now - Date.parse(dueAt)) / JOB_MS)}`, { pullRequestId: id });
  }

  // (Read meanwhile for another reason, it is not due any more.)
  private async byItself(orbitId: string, id: unknown, signal: AbortSignal): Promise<undefined> {
    const row = isWorkforceId(id) ? await this.checks.followed(orbitId, id) : null;
    if (row !== null && row.pull.dueAt !== null && Date.parse(row.pull.dueAt) <= this.now()) await this.read(row, AbortSignal.any([signal, AbortSignal.timeout(BY_ITSELF_MS)]));
    return undefined;
  }

  // ---- on a word -------------------------------------------------------------------------------------------------------------------

  // The pull request that was opened of a proposal, read now. Null: there is none, or nobody follows it any more.
  async lookAt(orbitId: string, proposalId: string, withinMs = WHILE_WAITING_MS): Promise<FactoryLook | null> {
    if (this.db.inTransaction()) throw new Error("a delivery is looked at while a transaction is open");
    const id = await this.checks.openedOf(orbitId, proposalId);
    const row = id === null ? null : await this.checks.followed(orbitId, id);
    return row === null ? null : this.read(row, AbortSignal.timeout(withinMs));
  }

  // The same for a person who asked, in words.
  async lookNow(orbitId: string, proposalId: string): Promise<{ said: string }> {
    const id = await this.checks.openedOf(orbitId, proposalId);
    const read = id === null ? null : await this.checks.followed(orbitId, id);
    if (id === null || read === null) throw missing("The pull request");
    if (read.over !== null) throw conflictWith("nothing_to_look_for", `This pull request is not followed any more: ${read.over}.`);
    const look = await this.read(read, AbortSignal.timeout(WHILE_WAITING_MS));
    if (look !== null && look.problem !== null) throw new DomainError("unavailable", "not_read", sentence(`${wordsOf(read)} could not be read now: ${look.problem}`));
    const row = await this.checks.followed(orbitId, id);
    return { said: row === null ? "" : sentence(`Its checks: ${checksInWords(standsAt(row, await this.checks.runsOf(orbitId, id)))}`) };
  }

  // What a repository of the company's has that a project may require.
  async workflowsOf(orbitId: string, repositoryId: string): Promise<RepositoryWorkflowsView> {
    const entry = isWorkforceId(repositoryId) ? await this.access.entry(orbitId, repositoryId) : null;
    if (entry === null || entry.archivedAt !== null) throw missing("Repository");
    const provider = entry.source === "github" ? "github_actions" : "azure_pipelines";
    try {
      const workflows = await this.hosts.workflows({ connector: entry.source, owner: entry.owner, project: entry.project, repository: entry.name, externalId: entry.externalId }, { signal: AbortSignal.timeout(WHILE_WAITING_MS) });
      return { repositoryId, repository: entry.fullName, provider, workflows, readAt: iso(this.now()) };
    } catch (err) {
      throw new DomainError("unavailable", "not_read", sentence(`The checks of ${entry.fullName} could not be read now: ${brief(err)}`));
    }
  }

  // ---- one look --------------------------------------------------------------------------------------------------------------------

  private async read(row: FollowedRow, signal: AbortSignal): Promise<FactoryLook | null> {
    if (row.over !== null) {
      await this.letGo(row);
      return null;
    }
    const began = this.now();
    if (row.archived) return this.notRead(row, began, { why: "it is not one of the company's repositories any more", passes: false });
    // (One that ends early leaves no request of its own under way.)
    const ends = new AbortController();
    try {
      const kept = await this.checks.runsOf(row.orbitId, row.id);
      const within = AbortSignal.any([signal, ends.signal]);
      const seen = await this.hosts.look({ ...row, baseBranch: row.pull.baseBranch, kept }, { signal: within });
      await this.kept(row, began, { ...seen, runs: await this.withFailures(seen.runs, kept, within) });
      return { at: iso(began), problem: null };
    } catch (err) {
      const problem = signal.aborted ? { why: "it did not answer in time", passes: true } : { why: brief(err), passes: !lasts(err) };
      return this.notRead(row, began, problem, err instanceof ProviderError ? (err.retryAfterMs ?? 0) : 0);
    } finally {
      ends.abort();
    }
  }

  // The same runs, each that failed with what went wrong in it, where nobody knows that yet. It is no part of the look: what
  // cannot be read of it now takes nothing from what was seen, and is asked again with the next one.
  private async withFailures(runs: readonly CheckRun[], kept: readonly CheckRun[], signal: AbortSignal): Promise<CheckRun[]> {
    const isKnown = (r: CheckRun): boolean => kept.some((k) => k.workflowId === r.workflowId && k.runKey === r.runKey && k.attempt === r.attempt && k.failure !== null);
    const ask = runs.filter((r) => r.outcome === "failed" && !isKnown(r)).slice(0, FAILURES_A_LOOK);
    const said = new Map<CheckRun, CheckRun["failure"]>();
    for (const r of ask) said.set(r, await this.failureOf(r, signal));
    return runs.map((r) => ({ ...r, failure: said.get(r) ?? null }));
  }

  private async failureOf(r: CheckRun, signal: AbortSignal): Promise<CheckRun["failure"]> {
    const at = runAt(r.url);
    if (at === null) return null;
    try {
      return toldAs(at, await this.failures.of(at, { signal }));
    } catch (err) {
      this.logger.warn(`what went wrong in ${r.url} could not be read: ${brief(err)}`);
      return null;
    }
  }

  // It as it stands now, held for what a look that began then came to. Null: that says nothing any more -- nobody follows it,
  // or what a later one saw is kept already.
  private async held({ orbitId, id }: FollowedRow, began: number): Promise<FollowedRow | null> {
    const row = await this.checks.followed(orbitId, id, true);
    return row === null || row.over !== null || (row.pull.checkedAt !== null && Date.parse(row.pull.checkedAt) > began) ? null : row;
  }

  // Nobody follows it any more -- unless its work came back to it just now.
  private letGo({ orbitId, id }: FollowedRow): Promise<void> {
    return this.db.tx(async () => {
      const row = await this.checks.followed(orbitId, id, true);
      if (row !== null && row.over !== null) await this.checks.letGo(orbitId, id);
    });
  }

  // What it showed, with what follows from it.
  private kept(read: FollowedRow, began: number, seen: SeenDelivery): Promise<void> {
    const { orbitId, id } = read;
    return this.db.tx(async () => {
      const row = await this.held(read, began);
      if (row === null) return;
      const before = toldOf(row, await this.checks.runsOf(orbitId, id));
      for (const run of seen.runs) await this.checks.keepRun(orbitId, id, run, iso(began));
      const runs = await this.checks.runsOf(orbitId, id);
      const askedFor = read.required.map((w) => w.workflowId);
      const now: FollowedRow = { ...row, draft: seen.draft, mergedAs: seen.mergedAs, pull: { ...row.pull, state: seen.state, seenHead: seen.seenHead, goesOnto: seen.goesOnto, checkedAt: iso(began), askedFor, problem: null } };
      const isNews = toldOf(now, runs) !== before;
      await this.checks.keepReading(orbitId, id, { ...seen, askedFor, began: iso(began), ...this.next(row, began, isNews, standsAt(now, runs).status) });
      if (isNews) await this.told(row);
    });
  }

  // `waitMs`: how long its provider asked to be left alone.
  private async notRead(read: FollowedRow, began: number, problem: FactoryChecksProblem, waitMs = 0): Promise<FactoryLook> {
    await this.db.tx(async () => {
      const row = await this.held(read, began);
      if (row === null) return;
      // (Read again as often as if something were still to come: that it cannot be read may be over in a minute.)
      await this.checks.keepProblem(row.orbitId, row.id, { began: iso(began), problem, ...this.next(row, began, row.pull.problem === null, "waiting", waitMs) });
      if (problem.why !== row.pull.problem?.why || problem.passes !== row.pull.problem.passes) await this.told(row);
    });
    return { at: iso(began), problem: problem.why };
  }

  // When something new was last seen of it, and when it is read again by itself, after a try that began then. (In `waitMs` at
  // the soonest, where its provider asked to be left alone that long.)
  private next(row: FollowedRow, began: number, isNews: boolean, status: FactoryChecksStatus, waitMs = 0): { readonly newsAt: string; readonly dueAt: string | null } {
    const now = this.now();
    const newsAt = isNews ? now : Date.parse(row.newsAt);
    const due = nextReading({ now, openedAt: Date.parse(row.pull.openedAt), newsAt, dueAt: isNews || row.pull.dueAt === null ? null : Date.parse(row.pull.dueAt), status });
    if (due === null) return { newsAt: iso(newsAt), dueAt: null };
    // (Something happened there meanwhile, or the project asks for something else since: this try may not have seen it.)
    const isMissed = [row.hintAt, row.newsAt].some((at) => at !== null && Date.parse(at) > began);
    const dueAt = isMissed ? wokenAt({ now, triedAt: began, newsAt, dueAt: due }) : due;
    return { newsAt: iso(newsAt), dueAt: iso(Math.max(dueAt, now + waitMs)) };
  }

  private async told(row: FollowedRow): Promise<void> {
    await this.standing.retell(row.orbitId, row.orderId);
    await this.outbox.touched(row.orbitId, ["missions", "inbox"], row.missionId);
  }
}

const wordsOf = (row: FollowedRow): string => `Pull request ${row.number} in ${[row.place.owner, row.place.project, row.place.repository].filter((x) => x !== null).join("/")}`;

const standsAt = (row: FollowedRow, runs: readonly CheckRun[]): FactoryChecksReview => checksOf({ deliveryTarget: row.deliveryTarget, pull: row.pull, required: row.required, runs });

// Everything of it that anybody is shown, but for when it was read.
const toldOf = (row: FollowedRow, runs: readonly CheckRun[]): string => JSON.stringify([{ ...standsAt(row, runs), readAt: null, nextAt: null }, row.pull.state, row.draft, row.mergedAs]);
