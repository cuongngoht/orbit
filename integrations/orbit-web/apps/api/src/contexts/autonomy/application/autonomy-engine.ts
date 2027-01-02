// THE ONE SWEEP OVER WHAT EVERYBODY LOOKS AFTER (0.9.1, ADR 0069): every few seconds, for the whole installation, what is due
// -- responsibilities to look at, findings to judge, results to look at before their owner is asked about them, employees whose
// turn it is -- and nothing else. No employee has a timer,
// a process or a session of an AI of its own, and one with nothing due costs nothing: what waits for an event, for its hour
// or for a person is no row this finds (the indexes hold only what has a next time). Nothing here asks an AI anything: an
// employee's is asked what something is only where its responsibility says so, about one thing its rules let through and
// that nothing else stands in the way of (asking.ts).
//
// Each of them takes what is due a bounded number at a time, one of each account before the second of any and one of
// each employee before the second of theirs, so that whoever has much due keeps nobody else waiting. Two servers may sweep
// at once: each thing is taken by one of them, for a while, and whoever does not come back loses it. What is in the database
// is all there is: a server that starts goes on where the last one was.
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { inParallel } from "../../today/application/provider-refusals.js";
import { OccurrencesRepository } from "../infrastructure/occurrences.repository.js";
import { ResponsibilitiesRepository } from "../infrastructure/responsibilities.repository.js";
import { VerificationsRepository } from "../infrastructure/verifications.repository.js";
import { Judging } from "./judging.js";
import { Looking } from "./looking.js";
import { Turns } from "./turns.js";
import { Verifying } from "./verifying.js";

export const SWEEP_MS = 5_000;
// How much of each is taken in one sweep, and how many of them are at it at once. (The rest is due still, a few seconds
// later.)
const LOOKS = 50;
const JUDGED = 100;
const RESULTS = 50;
const TURNS = 50;
const AT_ONCE = 4;
// What is judged when it is due. (What is ready begins in its employee's turn.)
const JUDGEABLE = ["DISCOVERED", "DEFERRED", "BLOCKED", "EVALUATING", "DISPATCHING", "WAITING_APPROVAL"] as const;

@Injectable()
export class AutonomyEngine implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger("Autonomy");
  private timer: NodeJS.Timeout | null = null;
  private sweeping: Promise<void> | null = null;

  constructor(
    @Inject(ResponsibilitiesRepository) private readonly responsibilities: ResponsibilitiesRepository,
    @Inject(OccurrencesRepository) private readonly occurrences: OccurrencesRepository,
    @Inject(Looking) private readonly looking: Looking,
    @Inject(Judging) private readonly judging: Judging,
    @Inject(Turns) private readonly turns: Turns,
    @Inject(VerificationsRepository) private readonly verifications: VerificationsRepository,
    @Inject(Verifying) private readonly verifying: Verifying,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  onApplicationBootstrap(): void {
    if (process.env.ORBIT_WEB_DISABLE_TIMERS === "1") return;
    this.timer = setInterval(() => void this.tick(), SWEEP_MS);
    this.timer.unref();
    void this.tick();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer !== null) clearInterval(this.timer);
    await this.sweeping;
  }

  // One sweep at a time; asked for during one, it is that one's answer.
  tick(): Promise<void> {
    this.sweeping ??= this.sweep()
      .catch((err: unknown) => this.logger.error(`what is due could not be looked for: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => {
        this.sweeping = null;
      });
    return this.sweeping;
  }

  // (In this order, each asking what is due anew: what is found in one sweep is judged in it, and may begin in it. What was handed
  // in comes before anything new: work that has to be done again is an employee's first.)
  private async sweep(): Promise<void> {
    await this.each(await this.responsibilities.due(this.now(), LOOKS), "responsibility", (x) => this.looking.look(x.orbitId, x.id));
    await this.each(await this.occurrences.due(this.now(), JUDGEABLE, JUDGED), "finding", (x) => this.judging.judge(x.orbitId, x.id));
    await this.each(await this.verifications.unseen(RESULTS), "hand-in", (x) => this.verifying.begin(x.orbitId, x.id));
    await this.each(await this.verifications.due(this.now(), RESULTS), "look at a result", (x) => this.verifying.look(x.orbitId, x.id));
    await this.each((await this.occurrences.employeesReady(this.now(), TURNS)).map((x) => ({ orbitId: x.orbitId, id: x.employeeId })), "turn of employee", (x) => this.turns.turn(x.orbitId, x.id));
  }

  private now(): string {
    return this.clock.now().toISOString();
  }

  // What cannot be done for one keeps none of the others waiting.
  private async each(due: readonly { orbitId: string; id: string }[], what: string, work: (x: { orbitId: string; id: string }) => Promise<void>): Promise<void> {
    await inParallel(due, AT_ONCE, async (x) => {
      try {
        await work(x);
      } catch (err) {
        this.logger.error(`the ${what} ${x.id} of account ${x.orbitId} could not be looked at: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
  }
}
