// ONE ITEM, ASKED FOR AGAIN (Orbit Today, F5): what a person is about to give away is what its provider says of it now, not
// what it said when its source was last read. It is read by itself, like whatever a reminder is about, and waited for --
// for a moment. A provider that does not answer in it stops nobody: the preview says when it last did. The review of a pull
// request is held to what its provider says in the same way (contexts/pull-reviews).
import { Inject, Injectable } from "@nestjs/common";
import type { TodaySyncReason } from "@orbit-web/contracts";
import { setTimeout as sleep } from "node:timers/promises";
import { CLOCK, type Clock } from "../../../core/clock.js";
import type { FoundItem } from "../domain/entry.js";
import { TodayBoardReader, type ItemPlace } from "../infrastructure/board.reader.js";
import { TodayWakeRepository } from "../infrastructure/wakes.repository.js";
import { WAKE_REST_MS } from "./source-reading.js";
import { TodaySyncRunner } from "./sync-runner.js";

const PATIENCE_MS = 5_000;
const EVERY_MS = 100;

export interface LookAsked {
  // Why (not said: a person asked).
  reason?: TodaySyncReason;
  by: string;
  correlationId: string;
}
type Looked = Pick<FoundItem, "id" | "checkedAt">;

@Injectable()
export class TodayItemLook {
  constructor(
    @Inject(TodayBoardReader) private readonly kept: TodayBoardReader,
    @Inject(TodayWakeRepository) private readonly wakes: TodayWakeRepository,
    @Inject(TodaySyncRunner) private readonly runner: TodaySyncRunner,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // Has it read, and does not wait for it. One that was read a moment ago is as it is. Where it is asked for (null: nowhere).
  async ask(orbitId: string, item: Looked, asked: LookAsked): Promise<ItemPlace | null> {
    if (this.clock.now().getTime() - Date.parse(item.checkedAt) < WAKE_REST_MS) return null;
    const [place] = await this.kept.places(orbitId, [item.id]);
    if (place === undefined) return null;
    const { connectionId, sourceId, objectKey } = place;
    await this.runner.wake({ orbitId, connectionId, sourceId, objectKeys: [objectKey], reason: "manual", ...asked });
    return place;
  }

  async again(orbitId: string, item: Looked, asked: LookAsked): Promise<void> {
    const place = await this.ask(orbitId, item, asked);
    if (place === null) return;
    const until = performance.now() + PATIENCE_MS;
    while (performance.now() < until && (await this.wakes.underWay(orbitId, place))) await sleep(EVERY_MS);
  }
}
