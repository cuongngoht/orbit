// WHO LOOKS ROUND BY THEMSELVES, on PostgreSQL: what is due by the clock -- a reading, a briefing, a reminder, a pull request
// and its checks, what an employee looks after -- is looked for as the server starts and each minute after that (or as often
// as each of them says), at nobody's word. Every other test has it looked for when it says so (HarnessOptions.byItself), so
// none of them would notice if nobody looked any more. This does.
import assert from "node:assert/strict";
import { afterEach, describe, mock, test } from "node:test";
import { ModulesContainer } from "@nestjs/core";
import { AutonomyEngine, SWEEP_MS } from "../../src/contexts/autonomy/application/autonomy-engine.js";
import { DayPlanner } from "../../src/contexts/executive/application/day-planner.js";
import { DeliveryChecks } from "../../src/contexts/factory/application/delivery-checks.service.js";
import { PullRequestWorker } from "../../src/contexts/factory/application/pull-request-worker.js";
import { ObjectiveEvaluator } from "../../src/contexts/objectives/application/objective-evaluator.js";
import { PullReviewKeeper } from "../../src/contexts/pull-reviews/application/review-keeper.js";
import { ConversationListener } from "../../src/contexts/teams/application/conversation-listener.js";
import { OutboundSender } from "../../src/contexts/teams/application/outbound-sender.js";
import { TodayDayKeeper } from "../../src/contexts/today/application/day-keeper.js";
import { TodayMicrosoftKeeper } from "../../src/contexts/today/application/microsoft-app-keeper.js";
import { TodaySignInService } from "../../src/contexts/today/application/sign-in.service.js";
import { TodaySyncRunner } from "../../src/contexts/today/application/sync-runner.js";
import { TeamsSubscriptionsService } from "../../src/contexts/today/application/teams-subscriptions.service.js";
import { ConnectionCatalogKeeper } from "../../src/modules/connections/connection-catalog.keeper.js";
import { startHarness, type Harness } from "../../src/testing/harness.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

// Each of them, by what it does when it looks: how often it does, and whether it does as the server starts.
interface Keeper {
  of: { name: string; prototype: object };
  looks: string;
  every: number;
  first: boolean;
}
const eachMinute = (of: Keeper["of"], looks = "tick", first = true): Keeper => ({ of, looks, every: MINUTE, first });
const KEEPERS: Keeper[] = [
  eachMinute(TodaySyncRunner),
  eachMinute(TodayDayKeeper),
  eachMinute(TodayMicrosoftKeeper),
  eachMinute(TeamsSubscriptionsService, "look"),
  eachMinute(ConversationListener),
  eachMinute(OutboundSender),
  eachMinute(PullReviewKeeper),
  eachMinute(DayPlanner),
  eachMinute(PullRequestWorker),
  eachMinute(DeliveryChecks),
  eachMinute(ObjectiveEvaluator, "enqueueDue", false),
  // (One for the whole installation, however many employees look after however much.)
  { of: AutonomyEngine, looks: "tick", every: SWEEP_MS, first: true },
  { of: TodaySignInService, looks: "sweep", every: HOUR, first: true },
  { of: ConnectionCatalogKeeper, looks: "refreshDue", every: HOUR, first: true },
];

describe("what is due by the clock", () => {
  let h: Harness;

  // Starts a server whose minutes are this test's: how often each has looked so far.
  const started = async (byItself: boolean): Promise<() => Record<string, number>> => {
    mock.timers.enable({ apis: ["setInterval"] });
    const looked = KEEPERS.map((k) => [k.of.name, mock.method(k.of.prototype as Record<string, () => Promise<number>>, k.looks, () => Promise.resolve(0))] as const);
    h = await startHarness({ byItself, account: { connect: false } });
    return () => Object.fromEntries(looked.map(([name, m]) => [name, m.mock.callCount()]));
  };
  const each = (times: (k: Keeper) => number): Record<string, number> => Object.fromEntries(KEEPERS.map((k) => [k.of.name, times(k)]));

  afterEach(async () => {
    await h.close();
    mock.timers.reset();
    mock.restoreAll();
  });

  test("is looked for as the server starts, and each minute after that", async () => {
    const looked = await started(true);
    const first = (k: Keeper): number => (k.first ? 1 : 0);
    assert.deepEqual(looked(), each(first));
    mock.timers.tick(MINUTE);
    assert.deepEqual(looked(), each((k) => first(k) + Math.floor(MINUTE / k.every)));
    mock.timers.tick(HOUR - MINUTE);
    assert.deepEqual(looked(), each((k) => first(k) + HOUR / k.every));
  });

  test("is looked for by nobody where a test has it done, whoever asks", async () => {
    const looked = await started(false);
    mock.timers.tick(HOUR);
    // (What a sign-in that was cut short left behind is deleted as the server starts, either way.)
    assert.deepEqual(looked(), each((k) => (k.of === TodaySignInService ? 1 : 0)));

    const asks = [...h.app.get(ModulesContainer).values()]
      .flatMap((m) => [...m.providers.values()].map((p) => p.instance as { onApplicationBootstrap?: () => unknown } | null))
      .filter((p) => typeof p?.onApplicationBootstrap === "function" && String(p.onApplicationBootstrap).includes("ORBIT_WEB_DISABLE_TIMERS"));
    assert.deepEqual([...new Set(asks.map((p) => p?.constructor.name))].sort(), KEEPERS.map((k) => k.of.name).sort(), "and these are all who ask whether they are to");
  });
});
