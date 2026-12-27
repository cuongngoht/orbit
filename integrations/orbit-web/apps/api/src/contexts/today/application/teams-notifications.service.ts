// MICROSOFT CALLS (0.9.0, ADR 0067 F9; POST /api/v1/hooks/microsoft-graph/:address): something was written at a place that is
// watched here, or something about the subscription itself is to be seen to. It is believed for one thing only, that it is
// worth looking: what it names is read again, by each account that watches that place and with that account's own sign-in.
//
// What a call is held to, in this order (a call that fails 2, 3, 4 or 5 is counted against the address it came from):
//
//   1. its length                                                                          413 payload_too_large
//   2. an address Microsoft was given: 256 random bits, one subscription's alone           404 hook_unknown
//   3. Microsoft's first call to it, which only asks to have a word said back               200, that word as text
//   4. a body that is what Microsoft Graph sends                                           400 hook_invalid
//   5. in every entry of it, the secret that subscription was asked for with                401 signature_invalid
//   6. how often that address may be called in a minute                                    429 rate_limited
//
// What came is KEPT before Microsoft is answered (202, within moments: it stops calling an address that is slow): if it
// cannot be, it is refused, and Microsoft calls again. The same call twice, or two in the wrong order, is one more look at
// the same conversation; nothing that was written is in a call, and nothing of a call is logged.
import { HttpStatus, Inject, Injectable } from "@nestjs/common";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { ApiError } from "../../../common/errors.js";
import type { AppConfig } from "../../../config/config.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { APP_CONFIG } from "../../../core/tokens.js";
import { readNotifications, type TeamsNotification, type TeamsPlace } from "../../../infra/microsoft/notifications.js";
import { HookRefusals } from "../../automation/application/hook-refusals.js";
import { readBody, tooLarge, type HookRequest } from "../../automation/infrastructure/hook-body.js";
import { teamsChannelOf, teamsChatKey, teamsThreadKey } from "../domain/scopes.js";
import { TeamsSubscriptionRepository, type TeamsSubscription } from "../infrastructure/teams-subscriptions.repository.js";
import { TODAY_ACTOR } from "./source-reading.js";
import { TodaySyncRunner } from "./sync-runner.js";
import { TEAMS_COMPANY, type TeamsCompany } from "./teams-company.port.js";
import { secretDigestOf, TeamsSubscriptionsService } from "./teams-subscriptions.service.js";

// Microsoft sends a few entries at a time, each of a few hundred bytes.
const MAX_BYTES = 256 * 1024;
const ADDRESS = /^[0-9A-Za-z_-]{43}$/;
// The word it asks to have said back: what it is made of is Microsoft's, that it can be written out plainly is not.
const TOKEN = /^[\x20-\x7e]{1,2000}$/;

const unknown = (): ApiError => new ApiError(HttpStatus.NOT_FOUND, "hook_unknown", "Nothing is called at this address.");
const invalid = (): ApiError => new ApiError(HttpStatus.BAD_REQUEST, "hook_invalid", "This is not what Microsoft Graph sends.");

const holds = (n: TeamsNotification, digest: string): boolean => n.secret !== null && timingSafeEqual(Buffer.from(secretDigestOf(n.secret), "hex"), Buffer.from(digest, "hex"));

const parsed = (body: Buffer | null): unknown => {
  try {
    return JSON.parse(body?.toString("utf8") ?? "") as unknown;
  } catch {
    return null;
  }
};

const CHATS = /^teams:chats:([0-9a-f-]{36}):/;

// The conversation a call names, as it is known here. Null: it is not at the place the subscription is of.
export function conversationIn(place: TeamsPlace, scopeKey: string): string | null {
  const channel = teamsChannelOf(scopeKey);
  if (place.chatId !== null) return channel === null ? teamsChatKey((CHATS.exec(scopeKey) as RegExpExecArray)[1] as string, place.chatId) : null;
  return channel !== null && channel.teamId === place.teamId && channel.channelId === place.channelId ? teamsThreadKey(channel, place.rootId) : null;
}

@Injectable()
export class TeamsNotificationsService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(TeamsSubscriptionRepository) private readonly kept: TeamsSubscriptionRepository,
    @Inject(TeamsSubscriptionsService) private readonly subscriptions: TeamsSubscriptionsService,
    @Inject(TodaySyncRunner) private readonly runner: TodaySyncRunner,
    @Inject(TEAMS_COMPANY) private readonly company: TeamsCompany,
    @Inject(HookRefusals) private readonly refusals: HookRefusals,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  private now(): string {
    return this.clock.now().toISOString();
  }

  // The word to say back, when that is all that is asked; null: what came is kept. `token`: as the address had it.
  async take(address: string, token: unknown, req: HookRequest): Promise<string | null> {
    if (req.contentLength !== null && req.contentLength > MAX_BYTES) {
      req.stop("close");
      throw tooLarge(MAX_BYTES);
    }
    const t = ADDRESS.test(address) ? await this.kept.at(address, this.now()) : null;
    if (t === null) return this.refusals.failed(req, unknown());
    if (token !== undefined) return typeof token === "string" && TOKEN.test(token) ? token : this.refusals.failed(req, invalid());
    const body = await readBody(req, { keep: MAX_BYTES, secrets: [], prefix: "", ceiling: MAX_BYTES });
    const said = readNotifications(parsed(body.kept));
    if (said === null) return this.refusals.failed(req, invalid());
    if (!said.every((n) => holds(n, t.secretDigest as string))) return this.refusals.failed(req, new ApiError(HttpStatus.UNAUTHORIZED, "signature_invalid", "This call does not hold the secret it was asked for with."));
    await this.refusals.counted(t.orbitId, `teams:${t.sourceId}`, this.config.enterpriseApi.hooksPerSourcePerMinute, "calls to this address", new Date().toISOString());
    await this.keep(t, said);
    return null;
  }

  private async keep(t: TeamsSubscription, said: readonly TeamsNotification[]): Promise<void> {
    const written = said.filter((n) => n.about === null);
    const keys = written.map((n) => (n.place === null ? null : conversationIn(n.place, t.scopeKey)));
    await this.wake(t, [...new Set(keys.flatMap((k) => k ?? []))]);
    if (written.length > 0) await this.kept.told(t, this.now());
    // Something was missed, or came in words that say nothing here: the place is read whole.
    if (keys.includes(null) || said.some((n) => n.about === "missed")) await this.subscriptions.readAgain(t.scopeKey);
    const gone = said.some((n) => n.about === "gone") && (await this.kept.lost(t, this.now()));
    const renew = said.some((n) => n.about === "renew") && (await this.kept.soon(t, this.now()));
    if (gone || renew) void this.subscriptions.look();
  }

  private async wake(t: TeamsSubscription, objectKeys: readonly string[]): Promise<void> {
    if (objectKeys.length === 0) return;
    for (const { orbitId, connectionId, sourceId } of await this.kept.watching(t.scopeKey)) {
      await this.runner.wake({ orbitId, connectionId, sourceId, objectKeys, reason: "webhook", by: TODAY_ACTOR, correlationId: `today:teams:${randomUUID()}` });
    }
    await this.company.written(t.scopeKey, objectKeys);
  }
}
