// WHO HAS MICROSOFT SAY WHEN SOMETHING IS WRITTEN (0.9.0, ADR 0067 F9). Microsoft lets nobody look all day whether there is
// something new, and says so itself instead, to whoever asked: with a subscription, made with the person's own sign-in
// and through the installation's app. It says only THAT something was written and where (teams-notifications.service.ts takes
// it); what, each account reads with its own sign-in.
//
// A subscription lasts three days at most, may be taken away at any time, and Microsoft calls this server to see that
// somebody is there before it agrees to one. So what there is to be is worked out anew from what is watched, every minute
// and whenever a person changed that, and each row says what is next:
//
//   made       at once for a place somebody watches, unless another source of that place has one: Microsoft keeps one of
//              an app for each place. What may have been missed before it agreed is read then.
//   renewed    once a day, long before it runs out. One Microsoft has no more is made again, and what was missed is read.
//   taken back when nothing reads the place through it any more: at once, while the sign-in still can say so. One that
//              cannot be taken back runs out by itself, and nothing it says meanwhile is anybody's.
//
// Whether Microsoft agreed may stay unknown (its answer was lost): what it has is looked at before it is asked again, and
// one of ours is taken as it is. One of ours that no row names is taken back.
//
// Nothing here is needed for the truth of a list: everything is read once a day in any case.
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { HOOK_PATH_PREFIX, type TodayHearing, type TodayTrouble } from "@orbit-web/contracts";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { AppConfig } from "../../../config/config.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { APP_CONFIG } from "../../../core/tokens.js";
import { TeamsApi, type TeamsCall } from "../../../infra/microsoft/teams.api.js";
import { ProviderError } from "../../../infra/providers/transport.js";
import { OfficeGovernance, systemActor } from "../../shared/application/commands.js";
import { DomainError, missing } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { afterFailure } from "../domain/pace.js";
import { teamsResourceOf } from "../domain/scopes.js";
import { TodayConnectionRepository } from "../infrastructure/connections.repository.js";
import { TeamsSubscriptionRepository, type HearingSource, type TeamsSubscription } from "../infrastructure/teams-subscriptions.repository.js";
import { ConnectionAccess } from "./connection-access.js";
import { inParallel, troubleOf } from "./provider-refusals.js";
import { TODAY_ACTOR } from "./source-reading.js";
import { TodaySyncRunner } from "./sync-runner.js";
import { TeamsAccess } from "./teams-access.js";
import { TEAMS_COMPANY, type TeamsCompany } from "./teams-company.port.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const TICK_MS = MINUTE;
// How many are seen to in one look, how many places at once, and how long one may take: nobody else sees to it meanwhile.
const A_LOOK = 60;
const AT_ONCE = 4;
const ATTEMPT_MS = 100_000;
const CLAIM_MS = 2 * MINUTE;
// Microsoft gives one three days; it is renewed after one.
const LASTS_MS = 71 * HOUR;
const RENEWED_MS = 24 * HOUR;
// How often whoever is told by another's looks whether that one is still there, and the longest wait between two tries.
const RESTS_MS = HOUR;
const RETRY_MINUTES = 60;
// How long a connection that has ended waits for Microsoft to hear of it.
const PARTING_MS = 5_000;

export const MICROSOFT_HOOKS = `${HOOK_PATH_PREFIX}microsoft-graph/`;

const iso = (at: number): string => new Date(at).toISOString();
// 256 random bits, as an address's last word or as a secret.
const word = (): string => randomBytes(32).toString("base64url");
export const secretDigestOf = (secret: string): string => createHash("sha256").update("orbit-web/teams/notification-secret\0").update(secret).digest("hex");

const NOT_REACHED: TodayTrouble = {
  code: "not_reached",
  message: "Microsoft called this server and got no answer, so it does not say when something is written. Its operator sees that calls from the internet to /api/v1/hooks/ come through. Until then Orbit Web looks once a day.",
};
const TAKEN: TodayTrouble = {
  code: "taken",
  message: "Microsoft keeps one subscription of an app for a person's chats or a channel, and one Orbit Web cannot see is there already: another installation's that uses the same Microsoft app, or an old one that has not run out yet, which takes three days at most. Until then Orbit Web looks once a day.",
};
const NOT_ASKED: TodayTrouble = { code: "not_asked", message: "Orbit Web could not have Microsoft say when something is written. It tries again by itself." };

// What Microsoft's refusal of a subscription means here, where its words say more than its number.
function whyNot(err: unknown): TodayTrouble | null {
  if (err instanceof DomainError) return { code: err.code, message: err.message };
  if (!(err instanceof ProviderError)) return null;
  if (/validation request|validation token|respond with 200/i.test(err.message)) return NOT_REACHED;
  return /limit of '?\d+'? reached/i.test(err.message) ? TAKEN : troubleOf(err);
}

const isGone = (err: unknown): boolean => err instanceof ProviderError && err.problem === "not_found";

// Of the same place, one after the other: the second may find that the first is enough.
function byPlace(rows: readonly TeamsSubscription[]): TeamsSubscription[][] {
  const places = new Map<string, TeamsSubscription[]>();
  for (const t of rows) places.set(t.scopeKey, [...(places.get(t.scopeKey) ?? []), t]);
  return [...places.values()];
}

@Injectable()
export class TeamsSubscriptionsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger("TeamsSubscriptions");
  private readonly stopping = new AbortController();
  // Where Microsoft calls (null: it cannot call this installation).
  private readonly door: string | null;
  private readonly partings = new Set<Promise<void>>();
  private timer: NodeJS.Timeout | null = null;
  private looking: Promise<void> | null = null;
  private next: Promise<void> | null = null;

  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    @Inject(TeamsSubscriptionRepository) private readonly kept: TeamsSubscriptionRepository,
    @Inject(TodayConnectionRepository) private readonly connections: TodayConnectionRepository,
    @Inject(ConnectionAccess) private readonly access: ConnectionAccess,
    @Inject(TeamsAccess) private readonly tokens: TeamsAccess,
    @Inject(TeamsApi) private readonly api: TeamsApi,
    @Inject(TodaySyncRunner) private readonly runner: TodaySyncRunner,
    @Inject(TEAMS_COMPANY) private readonly company: TeamsCompany,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    // Microsoft calls a public https address only, at the door for calls from outside.
    this.door = config.enterpriseApi.enabled && config.publicOrigin?.startsWith("https://") === true ? `${config.publicOrigin}${MICROSOFT_HOOKS}` : null;
  }

  private now(): number {
    return this.clock.now().getTime();
  }

  onApplicationBootstrap(): void {
    if (process.env.ORBIT_WEB_DISABLE_TIMERS === "1") return;
    this.timer = setInterval(() => void this.look(), TICK_MS);
    this.timer.unref();
    void this.look();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer !== null) clearInterval(this.timer);
    this.stopping.abort();
    await Promise.all([this.looking, ...this.partings]);
  }

  // Sees to everything that is up. One look at a time; however often it is asked for during one, one more follows it.
  look(): Promise<void> {
    if (this.stopping.signal.aborted) return Promise.resolve();
    if (this.looking === null) {
      this.looking = this.round().finally(() => {
        this.looking = null;
      });
      return this.looking;
    }
    this.next ??= this.looking.then(() => {
      this.next = null;
      return this.look();
    });
    return this.next;
  }

  private async round(): Promise<void> {
    try {
      const now = this.now();
      await this.kept.arrange(iso(now), this.door !== null, iso(now + CLAIM_MS));
      await inParallel(byPlace(await this.kept.due(iso(now), iso(now + CLAIM_MS), A_LOOK)), AT_ONCE, async (rows) => {
        for (const t of rows) await this.seeTo(t);
      });
    } catch (err) {
      this.logger.error(`what Microsoft is to say could not be seen to: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async seeTo(t: TeamsSubscription): Promise<void> {
    if (this.stopping.signal.aborted) return;
    try {
      if (t.state === "ended") await this.takeBack(t);
      else if (t.state === "active") await this.renew(t);
      else await this.make(t);
    } catch (err) {
      if (!this.stopping.signal.aborted) await this.failed(t, err);
    }
  }

  // ---- one of them -------------------------------------------------------------------------------------------------------------

  private async make(t: TeamsSubscription): Promise<void> {
    const now = this.now();
    const others = await this.kept.toldBy(t, iso(now));
    if (others !== null) {
      await this.kept.rests(t, iso(Math.min(Date.parse(others), now + RESTS_MS)), iso(now));
      return;
    }
    await this.allowed(t);
    if (!(await this.withSignIn(t, (handle, o) => this.ask(t, this.door as string, handle, o)))) return;
    await this.outbox.touched(t.orbitId, ["today"]);
    await this.readAgain(t.scopeKey);
  }

  // Asks Microsoft, once what it has is known. True: it says now.
  private async ask(t: TeamsSubscription, door: string, handle: string, o: TeamsCall): Promise<boolean> {
    const ours = (await this.api.subscriptions(handle, o)).flatMap((s) => (s.address?.startsWith(door) === true ? [{ ...s, word: s.address.slice(door.length) }] : []));
    const agreed = ours.find((s) => s.word === t.address);
    if (agreed !== undefined && t.address !== null) return this.kept.agreed(t, t.address, { remote: agreed.id, ...this.lasts(agreed.expiresAt) }, iso(this.now()));
    const named = await this.kept.named(ours.map((s) => s.word));
    for (const s of ours) if (!named.has(s.word)) await this.unsubscribe(handle, s.id, o);
    const [address, secret] = [word(), word()];
    if (!(await this.kept.asking(t, { address, secretDigest: secretDigestOf(secret) }, iso(this.now())))) return false;
    const made = await this.api.subscribe(handle, { resource: teamsResourceOf(t.scopeKey), address: `${door}${address}`, secret, expiresAt: iso(this.now() + LASTS_MS) }, o);
    if (await this.kept.agreed(t, address, { remote: made.id, ...this.lasts(made.expiresAt) }, iso(this.now()))) return true;
    // Nobody wants it any more.
    await this.unsubscribe(handle, made.id, o);
    return false;
  }

  private async renew(t: TeamsSubscription): Promise<void> {
    await this.allowed(t);
    try {
      const { expiresAt } = await this.withSignIn(t, (handle, o) => this.api.prolong(handle, t.remote as string, iso(this.now() + LASTS_MS), o));
      await this.kept.prolonged(t, this.lasts(expiresAt), iso(this.now()));
    } catch (err) {
      if (!isGone(err)) throw err;
      if (await this.kept.lost(t, iso(this.now()))) await this.make({ ...t, state: "wanted", remote: null, expiresAt: null });
    }
  }

  // Tells Microsoft that nobody wants it. One whose sign-in cannot say so any more is left to run out.
  private async takeBack(t: TeamsSubscription): Promise<void> {
    await this.withSignIn(t, (handle, o) => this.unsubscribe(handle, t.remote as string, o));
    await this.kept.gone(t);
  }

  private async unsubscribe(handle: string, remote: string, o: TeamsCall): Promise<void> {
    await this.api.unsubscribe(handle, remote, o).catch((err: unknown) => {
      if (!isGone(err)) throw err;
    });
  }

  private async failed(t: TeamsSubscription, err: unknown): Promise<void> {
    const now = this.now();
    const why = whyNot(err);
    if (why === null) this.logger.error(`a subscription at Microsoft Teams could not be seen to: ${err instanceof Error ? err.message : String(err)}`);
    const again = afterFailure(now, RETRY_MINUTES, t.failures + 1, err instanceof ProviderError ? err.retryAfterMs : null);
    if (t.state === "ended") {
      const runsOut = t.expiresAt as string;
      await this.kept.leftFor(t, err instanceof DomainError || Date.parse(runsOut) < Date.parse(again) ? runsOut : again, iso(now));
      return;
    }
    if ((await this.kept.failed(t, why ?? NOT_ASKED, again, iso(now))) && t.failures === 0) await this.outbox.touched(t.orbitId, ["today"]);
  }

  // Until when Microsoft lets one last, and when it is renewed: well before that.
  private lasts(expiresAt: string): { expiresAt: string; nextAt: string } {
    const now = this.now();
    return { expiresAt, nextAt: iso(now + Math.max(MINUTE, Math.min(RENEWED_MS, (Date.parse(expiresAt) - now) / 2))) };
  }

  // The account's policy lets Orbit Web read with this connection: what Microsoft says is only of use then.
  private allowed(t: TeamsSubscription): Promise<void> {
    return this.governance.authorizeRead(systemActor(t.orbitId, TODAY_ACTOR, `today:subscription:${t.sourceId}`), "today.sync", `today:connection:${t.connectionId}`);
  }

  private async withSignIn<T>(t: TeamsSubscription, work: (handle: string, o: TeamsCall) => Promise<T>): Promise<T> {
    const c = await this.connections.get(t.orbitId, t.connectionId);
    if (c === null) throw missing("The connection");
    return this.access.use(c, (use) => work(use.profile, use.ask), { signal: AbortSignal.any([this.stopping.signal, AbortSignal.timeout(ATTEMPT_MS)]) });
  }

  // ---- what others say ----------------------------------------------------------------------------------------------------------

  // Something may have been written at a place that nobody was told of: whoever watches it reads it whole.
  async readAgain(scopeKey: string): Promise<void> {
    for (const { orbitId, connectionId, sourceId } of await this.kept.watching(scopeKey)) {
      await this.runner.soon({ orbitId, connectionId, reason: "webhook", by: TODAY_ACTOR, correlationId: `today:subscription:${randomUUID()}`, sourceIds: [sourceId] });
    }
    await this.company.missed(scopeKey);
  }

  // A connection has ended, and its sign-in is about to be let go of: Microsoft is told so with it, as far as it still can
  // be. Nobody waits for that.
  part(orbitId: string, connectionId: string, profile: string): void {
    const handle = this.tokens.parting(profile);
    if (handle === null) return;
    const parting = this.parted(orbitId, connectionId, handle)
      .catch((err: unknown) => this.logger.warn(`Microsoft could not be told that a Teams account was removed here: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => {
        this.tokens.parted(handle);
        this.partings.delete(parting);
      });
    this.partings.add(parting);
  }

  private async parted(orbitId: string, connectionId: string, handle: string): Promise<void> {
    const now = this.now();
    await this.kept.arrange(iso(now), this.door !== null, iso(now + CLAIM_MS));
    for (const t of await this.kept.ended(orbitId, connectionId)) {
      await this.unsubscribe(handle, t.remote as string, { signal: AbortSignal.timeout(PARTING_MS) });
      await this.kept.gone(t);
    }
  }

  // How each Teams account of the person's hears, by its connection. In the caller's snapshot.
  async hearing(orbitId: string): Promise<Map<string, TodayHearing>> {
    const by = new Map<string, HearingSource[]>();
    for (const s of await this.kept.hearing(orbitId, iso(this.now()))) by.set(s.connectionId, [...(by.get(s.connectionId) ?? []), s]);
    return new Map([...by].map(([id, sources]) => [id, hearingOf(sources, this.door !== null)]));
  }

  // How something written at one place is heard with one of the person's accounts, as that account reads it now: not at all,
  // when it does not.
  async hearingAt(orbitId: string): Promise<(connectionId: string, scopeKey: string) => TodayHearing> {
    const all = await this.kept.hearing(orbitId, iso(this.now()));
    return (connectionId, scopeKey) => {
      const there = all.filter((s) => s.connectionId === connectionId && s.scopeKey === scopeKey);
      return there.some((s) => s.wanted) ? hearingOf(there, this.door !== null) : NOT_HEARD;
    };
  }
}

const NOT_HEARD: TodayHearing = { state: "off", lastAt: null, trouble: null };

// How an account hears, by how each of its sources does: what fails for one of them is said of it.
export function hearingOf(sources: readonly HearingSource[], callable: boolean): TodayHearing {
  const wanted = sources.filter((s) => s.wanted);
  const lastAt = sources.map((s) => s.toldAt ?? "").sort().at(-1) || null;
  if (!callable) return { state: "unreachable", lastAt, trouble: null };
  if (wanted.length === 0) return { state: "off", lastAt, trouble: null };
  const silent = wanted.filter((s) => !s.told);
  const trouble = silent.find((s) => s.trouble !== null)?.trouble ?? null;
  if (trouble !== null) return { state: "failing", lastAt, trouble };
  return { state: silent.length === 0 ? "told" : "starting", lastAt, trouble: null };
}
