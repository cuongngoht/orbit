// USING A PERSON'S OWN SIGN-IN (Orbit Today). Whoever reads a provider for an account asks here with the connection it
// read, and is handed that connection's sign-in and nobody else's: there is no other to fall back to. What the provider
// then says of the sign-in itself is written on the connection -- it ended, or it asks to wait -- and only while that
// sign-in is still the one kept.
//
// Every request under way is known by the sign-in it uses, so a disconnect stops them at once: the program making the
// request is ended, and what it would have brought is not written.
import { Inject, Injectable, Logger } from "@nestjs/common";
import type { TodayProvider, TodayTrouble } from "@orbit-web/contracts";
import { ProviderError, RequestMeter } from "../../../infra/providers/transport.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { conflictWith, limited } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { PROVIDER_LABELS } from "../domain/scopes.js";
import { TodayConnectionRepository, type TodayConnection } from "../infrastructure/connections.repository.js";
import { TODAY_PROVIDER_PORTS, type AskOptions, type ProviderIdentity, type TodayProviderPort, type TodayProviderRegistry } from "./provider.port.js";
import { troubleOf } from "./provider-refusals.js";

// How long a connection waits when the provider asks for it without saying how long.
const WAIT_MS = 60_000;

export const ANOTHER_IDENTITY: TodayTrouble = { code: "another_identity", message: "This sign-in is another person's now: sign in again." };

export interface SignInInUse {
  provider: TodayProviderPort;
  // What its adapter finds the sign-in by: handed to that adapter, and to nothing else.
  profile: string;
  // What every question asked with it carries: it is stopped with the sign-in, and counted.
  ask: Required<AskOptions>;
}

@Injectable()
export class ConnectionAccess {
  private readonly logger = new Logger(ConnectionAccess.name);
  private readonly using = new Map<string, Set<AbortController>>();

  constructor(
    @Inject(TodayConnectionRepository) private readonly connections: TodayConnectionRepository,
    @Inject(TODAY_PROVIDER_PORTS) private readonly providers: TodayProviderRegistry,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  private port(provider: TodayProvider): TodayProviderPort {
    return this.providers.get(provider) as TodayProviderPort;
  }

  // The connection as a request may use it now: signed in, and not asked to wait. Refused otherwise, as a person is told.
  usable(c: TodayConnection): string {
    const name = PROVIDER_LABELS[c.view.provider];
    if (c.view.state === "ended") throw conflictWith("connection_ended", `This ${name} connection has ended: connect again in Settings.`);
    if (c.profile === null) throw conflictWith("connection_reauth_required", `${name} no longer accepts this sign-in: sign in again in Settings.`);
    const wait = c.view.waitUntil === null ? 0 : Date.parse(c.view.waitUntil) - this.clock.now().getTime();
    if (wait > 0) throw limited("provider_throttled", `${name} asked Orbit Web to wait before it asks again.`, Math.ceil(wait / 1000));
    return c.profile;
  }

  // Works with the connection's sign-in. A failure that is the sign-in's own is written on the connection, then thrown; so
  // is a pause the provider asked for, whether or not the work ended before it had to be waited out. Work that ends early
  // leaves no request of its own under way.
  async use<T>(c: TodayConnection, work: (s: SignInInUse) => Promise<T>, o: AskOptions = {}): Promise<T> {
    const profile = this.usable(c);
    const { signal, meter = new RequestMeter(c.view.provider) } = o;
    const stop = new AbortController();
    const relay = (): void => stop.abort();
    signal?.addEventListener("abort", relay, { once: true });
    if (signal?.aborted === true) stop.abort();
    const held = this.using.get(profile) ?? new Set();
    this.using.set(profile, held.add(stop));
    try {
      const provider = this.port(c.view.provider);
      const done = await work({ provider, profile: provider.at(c.orbitId, profile), ask: { signal: stop.signal, meter } });
      if (meter.pauseMs !== null) await this.learnt(c, profile, meter.pause());
      return done;
    } catch (err) {
      if (err instanceof ProviderError) await this.learnt(c, profile, err);
      throw err;
    } finally {
      signal?.removeEventListener("abort", relay);
      stop.abort();
      held.delete(stop);
      if (held.size === 0) this.using.delete(profile);
    }
  }

  // Who the sign-in is now, as the provider says (`brief`: or said a short while ago). Somebody else than the connection is
  // for: it is given up, and nothing is read with it.
  async identified(c: TodayConnection, s: SignInInUse, o: { brief?: boolean } = {}): Promise<ProviderIdentity> {
    const who = await s.provider.identify(s.profile, { ...s.ask, ...o });
    if (who.key === c.identityKey) return who;
    await this.lose(c, c.profile as string, ANOTHER_IDENTITY);
    throw new ProviderError(c.view.provider, ANOTHER_IDENTITY.message, { problem: "stopped", hint: ANOTHER_IDENTITY.code });
  }

  // Ends every request under way with a sign-in that is no longer kept, and deletes the sign-in.
  forget(provider: TodayProvider, orbitId: string, profile: string): void {
    for (const stop of this.using.get(profile) ?? []) stop.abort();
    try {
      this.port(provider).forget(orbitId, profile);
    } catch (err) {
      // Left for the sweep: no connection names it any more.
      this.logger.warn(`a sign-in that is no longer used could not be deleted yet (${(err as NodeJS.ErrnoException).code ?? "unknown error"})`);
    }
  }

  private async learnt(c: TodayConnection, profile: string, err: ProviderError): Promise<void> {
    if (err.problem === "unauthorized") return this.lose(c, profile, troubleOf(err));
    if (err.problem !== "rate_limited") return;
    const now = this.clock.now().getTime();
    await this.connections.troubled(c.orbitId, c.view.id, profile, troubleOf(err), new Date(now + (err.retryAfterMs ?? WAIT_MS)).toISOString(), this.clock.now().toISOString());
  }

  // The provider no longer honours the sign-in: forgotten, and the connection asks its person back.
  async lose(c: TodayConnection, profile: string, why: TodayTrouble): Promise<void> {
    const orbitId = c.orbitId;
    if (!(await this.connections.lost(orbitId, c.view.id, profile, why, this.clock.now().toISOString()))) return;
    this.forget(c.view.provider, orbitId, profile);
    await this.outbox.touched(orbitId, ["today"]);
  }
}
