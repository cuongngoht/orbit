// A MAILBOX'S TURNS (0.8.2). A provider lets one app ask only so many requests of one mailbox at once -- Outlook four,
// Gmail a handful (per user) -- and every employee reading a mailbox, and its sync, ask it as the same app. So every
// request Orbit Web makes of a mailbox waits for a turn among the requests this process makes of THAT mailbox (its
// provider and the provider's own id for it, whichever connection or account reached it): at most the provider's
// `concurrency` at once, the others in the order they asked, each for at most `waitMs`. One that waits longer is never
// made: the caller is told the mailbox is busy (`throttled`), as the provider itself would have said.
//
// In process only: a second replica of the API would ask the provider as much again (one replica is what 0.8.2 runs).
// One instance serves the process (office.module.ts provides it); a test makes its own, with a short wait.
import { EmailProviderError, type MailboxCall } from "./email-provider.port.js";

interface Waiting {
  go(): void;
  timer: NodeJS.Timeout;
}

interface Lane {
  running: number;
  waiting: Waiting[];
}

export const MAILBOX_WAIT_MS = 15_000;

export class MailboxTurns {
  private readonly lanes = new Map<string, Lane>();

  constructor(private readonly waitMs: number = MAILBOX_WAIT_MS) {}

  // One call of a mailbox -- `mailbox` names it ("<provider>:<the provider's id for it>") -- at most `width` at once.
  call(mailbox: string, width: number, accessToken: string): MailboxCall {
    return { mailbox, accessToken, turn: (request) => this.turn(mailbox, width, request) };
  }

  // How many of a mailbox's requests run and wait now (a test's view).
  load(mailbox: string): { running: number; waiting: number } {
    const lane = this.lanes.get(mailbox);
    return { running: lane?.running ?? 0, waiting: lane?.waiting.length ?? 0 };
  }

  async turn<T>(mailbox: string, width: number, request: () => Promise<T>): Promise<T> {
    await this.enter(mailbox, Math.max(1, width));
    try {
      return await request();
    } finally {
      this.leave(mailbox);
    }
  }

  private enter(mailbox: string, width: number): Promise<void> {
    const lane = this.lanes.get(mailbox) ?? { running: 0, waiting: [] };
    this.lanes.set(mailbox, lane);
    // Nobody passes those already waiting.
    if (lane.running < width && lane.waiting.length === 0) {
      lane.running += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const waiting: Waiting = {
        go: () => {
          clearTimeout(waiting.timer);
          resolve();
        },
        timer: setTimeout(() => {
          lane.waiting.splice(lane.waiting.indexOf(waiting), 1);
          this.forget(mailbox, lane);
          reject(new EmailProviderError("throttled", "The mailbox is busy with Orbit Web's other requests of it: ask again shortly", this.waitMs));
        }, this.waitMs),
      };
      lane.waiting.push(waiting);
    });
  }

  // A turn ends: the first still waiting takes it, or it is free.
  private leave(mailbox: string): void {
    const lane = this.lanes.get(mailbox);
    if (lane === undefined) return;
    const next = lane.waiting.shift();
    if (next !== undefined) return next.go();
    lane.running -= 1;
    this.forget(mailbox, lane);
  }

  private forget(mailbox: string, lane: Lane): void {
    if (lane.running === 0 && lane.waiting.length === 0) this.lanes.delete(mailbox);
  }
}
