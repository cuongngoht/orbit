// WHAT ORBIT TODAY DOES BY THE CLOCK (F4): every minute, the briefings that are due are given their job, and the reminders
// are looked at. It is the clock of the installation that says what is due (CLOCK), never a timer set for later: a server
// that was away does what is owed when it is back, and two servers do it once.
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { TodayBriefingMaker } from "./briefing-maker.js";
import { TodayReminderKeeper } from "./reminder-keeper.js";

const TICK_MS = 60_000;

@Injectable()
export class TodayDayKeeper implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger("TodayDay");
  private timer: NodeJS.Timeout | null = null;
  private ticking: Promise<void> | null = null;

  constructor(
    @Inject(TodayBriefingMaker) private readonly briefings: TodayBriefingMaker,
    @Inject(TodayReminderKeeper) private readonly reminders: TodayReminderKeeper,
  ) {}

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

  // One round at a time; asked for during one, it is that one's answer. Neither of the two keeps the other waiting.
  tick(): Promise<void> {
    this.ticking ??= Promise.all([this.tried("briefings", this.briefings.round()), this.tried("reminders", this.reminders.round())])
      .then(() => undefined)
      .finally(() => {
        this.ticking = null;
      });
    return this.ticking;
  }

  private async tried(what: string, round: Promise<void>): Promise<void> {
    try {
      await round;
    } catch (err) {
      this.logger.error(`the ${what} that are due could not be looked at: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
