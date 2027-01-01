// A COMPANY DELETED BY ITS OWNER, SO THAT ANOTHER CAN BE MADE IN ITS PLACE (0.9.1, ADR 0068). A company is in five places --
// what runs, its employees' desks on the storage, files on Orbit Web's own disk, rows, and the right to act outside -- and
// it is deleted once it is in none of them.
//
// The owner ASKS, with the company's name typed back, against the version they read. From that transaction on it is being
// deleted: nothing of it is begun any more (company-fence.ts), nobody changes anything of it (company-gate.ts), its keys
// and hooks open nothing -- and it is never taken back. The rest is one job of the account's own, which goes on by itself
// through a restart, a storage that does not answer and a server that stops between two steps:
//
//   stopping  its runs end, what it asked of its owner is taken back, and whoever was in the middle of something is waited for
//   volumes   every desk, cache, workspace and team room, by the storage's own word that they are gone
//   files     what its keepers hold on this disk (company-files.port.ts)
//   records   its rows, in the order of their references, until no table holds one (company-tables.ts)
//
// Each step can be done again from its start, so nothing has to be remembered of one that was cut short. Only a
// transaction that finds no table, no volume and no file of it left says it is gone: whatever was still being written
// while it went is found there, and the step goes round again.
import { Inject, Injectable, Logger, Optional, type OnApplicationBootstrap, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { checkDeleteCompany, companyNameKey, OFFICE_AREAS, type CompanyDeletionStep, type CompanyDeletionView } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { accepted } from "../../../common/errors.js";
import { Db, pgCode } from "../../../infra/db/db.js";
import { redactSecrets } from "../../../infra/security/redact.js";
import { ApprovalService } from "../../../modules/governance/approvals.service.js";
import { CompanyStop } from "../../execution/application/company-stop.js";
import { SANDBOX_PROVIDER, type SandboxProvider } from "../../execution/application/sandbox.port.js";
import { assertPerson, OfficeGovernance, systemActor, type Actor } from "../../shared/application/commands.js";
import { missing, unprocessable } from "../../shared/domain.js";
import { JobQueue, type JobOutcome } from "../../shared/infrastructure/jobs.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { COMPANY_TABLES } from "../domain/company-tables.js";
import { CompanyDeletionRepository, type CompanyRow } from "../infrastructure/company-deletion.repository.js";
import { COMPANY_FILES, type CompanyFiles } from "./company-files.port.js";
import { SandboxProvisioner } from "./sandbox-provisioner.js";

export const DELETE_COMPANY_JOB = "office.delete";

// How long one try works before it lets others have its place; its slowest single act (a storage that answers late, a
// table removed whole) ends well within its deadline.
const TURN_MS = 20_000;
const DEADLINE_MS = 12 * 60_000;
const TRIES = 100;
// How long it waits before it looks again: a tenth of the time it has taken so far, from a second to half a minute.
const PAUSE_MS = { least: 1_000, most: 30_000 };
// A row that refers to one being removed (SQLSTATE 23503): somebody wrote it meanwhile.
const STILL_REFERRED_TO = "23503";

// How a step ended: the next one begins; it has more to do; it waits for something, said in words; or nothing is left of
// the company.
type Ended = { then: CompanyDeletionStep } | { more: true } | { waits: string } | { gone: true };

interface Going {
  orbitId: string;
  deletionId: string;
  company: CompanyRow;
  // When this try lets others have its place.
  until: number;
}

const said = (err: unknown): string => redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 300);
const over = (g: Going): boolean => Date.now() >= g.until;

@Injectable()
export class CompanyDeletionService implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger("CompanyDeletion");
  private closing = false;
  private readonly steps: Record<CompanyDeletionStep, (g: Going) => Promise<Ended>> = {
    stopping: (g) => this.stopping(g),
    volumes: (g) => this.volumes(g),
    files: (g) => this.files(g),
    records: (g) => this.records(g),
  };

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(CompanyDeletionRepository) private readonly companies: CompanyDeletionRepository,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CompanyStop) private readonly runs: CompanyStop,
    @Inject(ApprovalService) private readonly approvals: ApprovalService,
    @Inject(SandboxProvisioner) private readonly sandboxes: SandboxProvisioner,
    @Inject(COMPANY_FILES) private readonly keepers: readonly CompanyFiles[],
    @Optional() @Inject(SANDBOX_PROVIDER) private readonly provider: SandboxProvider | null = null,
  ) {}

  onModuleInit(): void {
    this.jobs.register({ kind: DELETE_COMPANY_JOB, of: "account", deadlineMs: DEADLINE_MS, maxAttempts: TRIES, handle: (job) => this.goOn(job.accountId, String(job.payload.deletionId)) });
  }

  // A deletion goes on through a start, whatever became of its job: done, given up on, or in the hands of the process that
  // stopped. (Two at once do each other no harm: each step finds what is left.)
  async onApplicationBootstrap(): Promise<void> {
    for (const d of await this.companies.going()) await this.arm(d.orbitId, d.deletionId, true);
  }

  onModuleDestroy(): void {
    this.closing = true;
  }

  // ---- what its owner reads and asks ------------------------------------------------------------------------------------

  async view(orbitId: string): Promise<CompanyDeletionView> {
    const c = await this.companies.company(orbitId);
    if (c === null) return { company: null, holds: null, deletion: null };
    const company = { id: c.officeId, name: c.name, version: c.version };
    if (c.deletion === null) return { company, holds: await this.companies.holds(orbitId), deletion: null };
    const { step, requestedAt, requestedBy, waiting } = c.deletion;
    return { company, holds: null, deletion: { step, requestedAt, requestedBy, waiting } };
  }

  // Asked again while it is being deleted (a retry, a second tab), it answers how far that is -- and sees to it that it goes
  // on.
  async request(actor: Actor, body: unknown, expectedVersion: number): Promise<CompanyDeletionView> {
    assertPerson(actor, "deletes its company");
    const { confirmName } = accepted(checkDeleteCompany(body));
    const orbitId = actor.command.orbitId;
    const going = (await this.companies.company(orbitId))?.deletion ?? null;
    if (going !== null) await this.arm(orbitId, going.id);
    else
      await this.begin(actor, orbitId, confirmName, expectedVersion).catch(async (err: unknown) => {
        // Asked twice at the same moment, it is being deleted: that is the answer to both.
        if (((await this.companies.company(orbitId))?.deletion ?? null) === null) throw err;
      });
    return this.view(orbitId);
  }

  private begin(actor: Actor, orbitId: string, confirmName: string, expectedVersion: number): Promise<void> {
    return this.governance.command(actor, "office.delete", orbitId, async () => {
      await this.governance.authorize(actor, "office.department.manage", orbitId, { account: orbitId });
      const c = await this.companies.company(orbitId, true);
      if (c === null) throw missing("The company");
      if (companyNameKey(c.name) !== confirmName) throw unprocessable("confirm_name", `Type the company's name exactly as it is to delete it: ${c.name}.`);
      const id = randomUUID();
      const begun = await this.companies.begin(orbitId, id, actor.command.actor, new Date().toISOString(), expectedVersion);
      await this.jobs.enqueue(orbitId, DELETE_COMPANY_JOB, id, { deletionId: id });
      await this.outbox.touched(orbitId, [...OFFICE_AREAS]);
      await this.governance.recorded(actor, "office.delete", "office", c.officeId, begun.version, `${c.name}: everything it holds goes with it`);
    });
  }

  private async arm(orbitId: string, deletionId: string, taken = false): Promise<void> {
    const { created } = await this.jobs.enqueue(orbitId, DELETE_COMPANY_JOB, deletionId, { deletionId });
    if (!created) await this.jobs.beginAgain(orbitId, DELETE_COMPANY_JOB, deletionId, taken);
  }

  // ---- one try: as many steps as its turn has time for ---------------------------------------------------------------------

  private async goOn(orbitId: string, deletionId: string): Promise<JobOutcome> {
    const until = Date.now() + TURN_MS;
    for (;;) {
      const company = await this.companies.company(orbitId);
      // It is gone; and a company made since is none of this deletion's.
      if (company?.deletion?.id !== deletionId) return undefined;
      const g: Going = { orbitId, deletionId, company, until };
      const { step, requestedAt } = company.deletion;
      const ended = await this.tried(step, g);
      if ("gone" in ended) return undefined;
      if ("waits" in ended) {
        await this.say(g, step, ended.waits);
        return { deferUntil: this.later(requestedAt) };
      }
      await this.say(g, "then" in ended ? ended.then : step, null);
      if (over(g) || this.closing) return { deferUntil: new Date().toISOString() };
    }
  }

  // A step that failed is tried again from its start: why is kept where its owner reads it.
  private async tried(step: CompanyDeletionStep, g: Going): Promise<Ended> {
    try {
      return await this.steps[step](g);
    } catch (err) {
      this.logger.warn(`Deleting the company of ${g.orbitId} (${step}) is tried again: ${said(err)}`);
      return { waits: pgCode(err) === STILL_REFERRED_TO ? "Something of it was still being written while its records were removed. They are removed again." : sentence(said(err)) };
    }
  }

  private later(requestedAt: string): string {
    const taken = Date.now() - Date.parse(requestedAt);
    return new Date(Date.now() + Math.min(PAUSE_MS.most, Math.max(PAUSE_MS.least, taken / 10))).toISOString();
  }

  // How far it is, where pages read it: told only when it says something new.
  private async say(g: Going, step: CompanyDeletionStep, waiting: string | null): Promise<void> {
    await this.db.tx(async () => {
      if (await this.companies.at(g.orbitId, g.deletionId, step, waiting)) await this.outbox.touched(g.orbitId, ["roster"]);
    });
  }

  // ---- its steps ---------------------------------------------------------------------------------------------------------

  private async stopping(g: Going): Promise<Ended> {
    await this.runs.ask(g.orbitId);
    if ((await this.approvals.withdrawCompanys(g.orbitId, "its company is being deleted")) > 0) return { more: true };
    const waits = await this.underWay(g.orbitId);
    return waits === null ? { then: "volumes" } : { waits };
  }

  // What began before it was being deleted and is not over: the runs, the work in a worker's hands, a desk the storage was
  // asked for a moment ago, and whoever is in the middle of changing something of it.
  private async underWay(orbitId: string): Promise<string | null> {
    const runs = await this.runs.left(orbitId);
    if (runs !== null) return runs;
    const jobs = await this.jobs.companysUnderWay(orbitId);
    if (jobs > 0) return `${jobs === 1 ? "One background task of its has" : `${jobs} background tasks of its have`} to finish first.`;
    if (await this.sandboxes.justAsked(orbitId)) return "An employee's desk was being made a moment ago.";
    return (await this.companies.quiet(orbitId)) ? null : "A change to the company that began before is being finished.";
  }

  private async volumes(g: Going): Promise<Ended> {
    const waits = await this.volumesLeft(g.orbitId);
    return waits === null ? { then: "files" } : { waits };
  }

  // The storage's own word that nothing of the company is on it: null; else what is, or why it could not say.
  private async volumesLeft(orbitId: string): Promise<string | null> {
    if (this.provider === null) return null;
    const { gone, detail } = await this.provider.deleteAccount(orbitId);
    return gone ? null : sentence(detail);
  }

  private async files(g: Going): Promise<Ended> {
    await this.filesGone(g.orbitId);
    return { then: "records" };
  }

  private async filesGone(orbitId: string): Promise<void> {
    for (const k of this.keepers) {
      await k.removeCompanys(orbitId).catch((err: unknown) => {
        throw new Error(`${sentence(k.companyFiles).slice(0, -1)} could not be removed: ${said(err)}`);
      });
    }
  }

  private async records(g: Going): Promise<Ended> {
    const own = this.jobs.accountKinds();
    for (const step of COMPANY_TABLES) {
      while ((await this.companies.removeSome(g.orbitId, own, step)) > 0) if (over(g) || this.closing) return { more: true };
    }
    // What came back while its rows went -- a desk made late, a file of a hand-in -- goes before it is said to be gone.
    const waits = await this.volumesLeft(g.orbitId);
    if (waits !== null) return { waits };
    await this.filesGone(g.orbitId);
    return this.end(g, own);
  }

  // It is gone when this transaction finds nothing of it. It waits for nobody: a command still under way keeps it from
  // ending now, and it looks again.
  private async end(g: Going, own: readonly string[]): Promise<Ended> {
    const { orbitId, deletionId } = g;
    const actor = systemActor(orbitId, "office-deletion", `office-deletion:${deletionId}`);
    return this.db.tx(async () => {
      await this.governance.holdChain(actor);
      if (!(await this.companies.quiet(orbitId))) return { waits: "A change to the company that began before is being finished." };
      const c = await this.companies.company(orbitId, true);
      if (c?.deletion?.id !== deletionId) return { gone: true };
      const left = await this.companies.left(orbitId, own);
      if (left.length > 0) {
        this.logger.warn(`Deleting the company of ${orbitId} goes round again: something is left in ${left.join(", ")}`);
        return { more: true };
      }
      const { employees } = await this.companies.finish(orbitId, deletionId, new Date().toISOString());
      // (Who asked is in the record of that: of this same office.)
      await this.governance.recorded(actor, "office.deleted", "office", c.officeId, c.version, goneWords(c.name, employees));
      await this.outbox.touched(orbitId, [...OFFICE_AREAS]);
      this.logger.log(`The company of ${orbitId} is gone`);
      return { gone: true };
    });
  }
}

const goneWords = (name: string, employees: number): string => `${name}: ${employees === 0 ? "everything it held is gone" : `its ${employees === 1 ? "employee" : `${employees} employees`} and everything else it held are gone`}`;
const sentence = (words: string): string => `${words.charAt(0).toUpperCase()}${words.slice(1)}${/[.!?]$/.test(words) ? "" : "."}`;
