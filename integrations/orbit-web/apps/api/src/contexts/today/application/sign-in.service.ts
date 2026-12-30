// A PERSON SIGNS IN AT GITHUB OR AZURE DEVOPS FOR THEMSELVES (Settings › Connections, F1). The provider's own CLI does it, in
// a new directory of its own; the page follows it -- the address the CLI printed and its one-time code go to the browser
// session that started it, and to nothing else: no event, record, job or log is given them.
//
//   NOTHING IS LOST BY TRYING. A sign-in that is cancelled, fails or runs out of time leaves the connection in use as it
//   was, and its directory is deleted.
//   THE PROVIDER SAYS WHO. When the CLI ends well, who signed in is asked of the provider with the new sign-in; only then
//   is anything kept, in one transaction, as the person who asked, in the session they asked from while it stands, and as
//   the policy is then.
//   ONE IDENTITY, ONE CONNECTION. The same identity goes on where it was. Another one is refused, unless the person said
//   that is what they want: then the old connection ends, and the scopes it watched wait, unread, until a person confirms
//   each for the new identity. Nothing else of the old one is carried over.
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { checkStartTodaySignIn, isTodayCliProvider, LOGIN_ACTIVE, type LoginSnapshot, type StartTodaySignIn, type TodayCliProvider, type TodaySignInView } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { accepted } from "../../../common/errors.js";
import { lastWords, LoginFlow, type LoginDriver } from "../../../common/login-flow.js";
import type { AppConfig } from "../../../config/config.js";
import { APP_CONFIG, PROCESS_PORT } from "../../../core/tokens.js";
import type { ProcessPort } from "../../../infra/process/process.port.js";
import { ProviderProfiles } from "../../../infra/providers/profiles.js";
import { ProviderError } from "../../../infra/providers/transport.js";
import { AccountsService } from "../../../modules/auth/accounts.service.js";
import type { Owner } from "../../../modules/auth/principal.js";
import { assertPerson, deferredOwnerActor, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, DomainError, missing } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { PROVIDER_LABELS } from "../domain/scopes.js";
import { TodayConnectionRepository, type TodayConnection } from "../infrastructure/connections.repository.js";
import { TodayKeepings } from "../infrastructure/keepings.repository.js";
import { TodayRunRepository } from "../infrastructure/runs.repository.js";
import { TodaySourceRepository } from "../infrastructure/sources.repository.js";
import { ConnectionAccess } from "./connection-access.js";
import { TODAY_PROVIDER_PORTS, type ProviderIdentity, type TodayCliProviderPort, type TodayProviderRegistry } from "./provider.port.js";

interface Attempt {
  id: string;
  orbitId: string;
  provider: TodayCliProvider;
  asked: StartTodaySignIn;
  // Who started it, and in which browser session.
  owner: Owner;
  profile: string;
  flow: LoginFlow;
  // Whether a connection keeps its directory now.
  kept: boolean;
  endedAt: number | null;
}

// An ended sign-in's outcome stays readable this long, then goes.
const KEEP_ENDED_MS = 10 * 60_000;
// A directory no connection names is somebody's sign-in under way until it is older than any can be.
const ABANDONED_AFTER_MS = 60 * 60_000;
const SWEEP_MS = 60 * 60_000;

const keyOf = (orbitId: string, provider: TodayCliProvider): string => `${orbitId}:${provider}`;
const who = (i: ProviderIdentity): string => (i.displayName === null || i.displayName === i.login ? i.login : `${i.displayName} (${i.login})`);

@Injectable()
export class TodaySignInService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(TodaySignInService.name);
  private readonly attempts = new Map<string, Attempt>();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(PROCESS_PORT) private readonly process: ProcessPort,
    @Inject(ProviderProfiles) private readonly profiles: ProviderProfiles,
    @Inject(TODAY_PROVIDER_PORTS) private readonly providers: TodayProviderRegistry,
    @Inject(TodayConnectionRepository) private readonly connections: TodayConnectionRepository,
    @Inject(TodaySourceRepository) private readonly sources: TodaySourceRepository,
    @Inject(TodayRunRepository) private readonly runs: TodayRunRepository,
    @Inject(TodayKeepings) private readonly keepings: TodayKeepings,
    @Inject(ConnectionAccess) private readonly access: ConnectionAccess,
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.sweep();
    if (process.env.ORBIT_WEB_DISABLE_TIMERS === "1") return;
    this.timer = setInterval(() => void this.sweep(), SWEEP_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer !== null) clearInterval(this.timer);
    for (const a of this.attempts.values()) a.flow.cancel();
  }

  // This provider's sign-in under way, or how the last one ended, as this browser may see it.
  view(orbitId: string, sessionId: string, provider: TodayCliProvider): TodaySignInView | null {
    this.prune();
    const a = this.attempts.get(keyOf(orbitId, provider));
    return a === undefined ? null : this.viewOf(a, sessionId);
  }

  async read(actor: Actor, provider: string): Promise<TodaySignInView> {
    assertPerson(actor, "signs in at a provider");
    const p = this.providerOf(provider);
    await this.governance.authorizeRead(actor, "today.read", `today:connection:${p}`);
    const found = this.view(actor.command.orbitId, (actor.owner as Owner).sessionId, p);
    if (found === null) throw missing("A sign-in under way");
    return found;
  }

  async start(actor: Actor, provider: string, body: unknown): Promise<TodaySignInView> {
    assertPerson(actor, "signs in at a provider");
    const p = this.providerOf(provider);
    const asked = accepted(checkStartTodaySignIn(body, p));
    const owner = actor.owner as Owner;
    const orbitId = actor.command.orbitId;
    this.prune();
    const current = this.underWay(orbitId, p, owner);
    if (current !== null) return this.viewOf(current, owner.sessionId);
    const id = randomUUID();
    await this.governance.command(actor, "today.sign_in.start", id, async () => {
      await this.governance.authorize(actor, "today.source.manage", `today:connection:${p}`, { target: p });
      await this.governance.recorded(actor, "today.sign_in.start", "today_sign_in", id, 1, `${p}${asked.replace ? ", to use another identity" : ""}`);
    });
    return this.viewOf(this.begin({ id, orbitId, provider: p, asked, owner }), owner.sessionId);
  }

  // Stops the sign-in under way. Any browser of the account may: it only ends one.
  cancel(actor: Actor, provider: string): TodaySignInView {
    assertPerson(actor, "stops a sign-in");
    const a = this.attempts.get(keyOf(actor.command.orbitId, this.providerOf(provider)));
    if (a === undefined) throw missing("A sign-in under way");
    a.flow.cancel();
    return this.viewOf(a, (actor.owner as Owner).sessionId);
  }

  providerOf(provider: string): TodayCliProvider {
    if (!isTodayCliProvider(provider)) throw missing("The provider");
    return provider;
  }

  private port(a: Attempt): TodayCliProviderPort {
    return this.providers.get(a.provider) as TodayCliProviderPort;
  }

  // The sign-in this browser has under way (null: nobody has one). Another browser's is refused: one at a time.
  private underWay(orbitId: string, provider: TodayCliProvider, owner: Owner): Attempt | null {
    const a = this.attempts.get(keyOf(orbitId, provider));
    if (a === undefined || !a.flow.active()) return null;
    if (a.owner.sessionId === owner.sessionId) return a;
    throw conflictWith("sign_in_busy", `Somebody is signing in at ${PROVIDER_LABELS[provider]} from another browser of this account. Wait for it to end, or cancel it.`);
  }

  // Looked for again here, with nothing awaited before the new one is in its place: of two requests at once one begins.
  private begin(o: Pick<Attempt, "id" | "orbitId" | "provider" | "asked" | "owner">): Attempt {
    const other = this.underWay(o.orbitId, o.provider, o.owner);
    if (other !== null) return other;
    const { profile, dir } = this.profiles.create(o.orbitId);
    const a: Attempt = { ...o, profile, flow: new LoginFlow(this.process), kept: false, endedAt: null };
    a.flow.subscribe((s) => this.moved(a, s));
    this.attempts.set(keyOf(o.orbitId, o.provider), a);
    a.flow.start(this.driver(a, dir));
    return a;
  }

  private driver(a: Attempt, dir: string): LoginDriver {
    const command = this.port(a).signIn(dir, a.asked.tenant);
    return {
      ...command,
      cwd: this.config.controlHome,
      timeoutMs: this.config.limits.loginTimeoutMs,
      ready: (f) => typeof f.url === "string" && typeof f.code === "string",
      verify: () => this.finish(a, dir),
      failure: (output, exit) => lastWords(output, exit),
    };
  }

  private moved(a: Attempt, s: LoginSnapshot): void {
    if (LOGIN_ACTIVE.includes(s.state) || a.endedAt !== null) return;
    a.endedAt = Date.now();
    if (!a.kept) this.access.forget(a.provider, a.orbitId, a.profile);
  }

  // The CLI says it is done: who signed in is asked of the provider, and kept.
  private async finish(a: Attempt, dir: string): Promise<{ ok: boolean; message: string }> {
    try {
      const identity = await this.port(a).identify(dir);
      await this.keep(a, identity);
      return { ok: true, message: `Connected to ${PROVIDER_LABELS[a.provider]} as ${who(identity)}.` };
    } catch (err) {
      if (err instanceof ProviderError || err instanceof DomainError) return { ok: false, message: err.message };
      this.logger.error(`a sign-in at ${PROVIDER_LABELS[a.provider]} could not be kept: ${err instanceof Error ? err.name : "unknown error"}`);
      return { ok: false, message: "Orbit Web could not keep this sign-in. Nothing was changed: try again." };
    }
  }

  private async keep(a: Attempt, identity: ProviderIdentity): Promise<void> {
    // Only for the session that was shown the code: one that was ended meanwhile -- signed out, or ended by its person
    // because somebody else held it -- puts no identity in the account.
    const owner = (await this.accounts.sessionLive(a.owner.sessionId)) ? await this.accounts.ownerNow(a.orbitId, a.owner.userId, a.owner.sessionId) : null;
    if (owner === null) throw conflictWith("session_ended", "The Orbit Web session that started this sign-in has ended. Nothing was changed: start it again.");
    const actor = deferredOwnerActor(owner, `sign-in:${a.id}`);
    const replaced = await this.governance.command(actor, "today.connection.keep", a.id, async () => {
      // The account's chain first: two sign-ins that end at once are kept one after the other.
      await this.governance.holdChain(actor);
      await this.governance.authorize(actor, "today.source.manage", `today:connection:${a.provider}`, { target: a.provider });
      const live = await this.connections.liveOf(a.orbitId, a.provider, true);
      if (live !== null && live.identityKey !== identity.key && !a.asked.replace) {
        throw conflictWith("another_identity", `You signed in as ${who(identity)}, and this account is connected as ${live.view.login}. Nothing was changed. To watch with this identity instead, choose “Use another account”.`);
      }
      const id = await this.kept(actor, a, live, identity);
      a.kept = true;
      await this.outbox.touched(a.orbitId, ["today"]);
      await this.governance.recorded(actor, "today.connection.keep", "today_connection", id, (live?.identityKey === identity.key ? live.view.version : 0) + 1, `${a.provider} as ${identity.login}${live !== null && live.identityKey !== identity.key ? `, in the place of ${live.view.login}` : ""}`);
      return live?.profile ?? null;
    }).catch((err: unknown) => {
      a.kept = false;
      throw err;
    });
    if (replaced !== null) this.access.forget(a.provider, a.orbitId, replaced);
  }

  // The connection the identity has now: its own again, or a new one -- in the place of another's, whose scopes wait for
  // a person's word.
  private async kept(actor: Actor, a: Attempt, live: TodayConnection | null, identity: ProviderIdentity): Promise<string> {
    const { orbitId, actor: by } = actor.command;
    const at = new Date().toISOString();
    const signIn = { profile: a.profile, sealed: null };
    if (live !== null && live.identityKey === identity.key) {
      await this.connections.signedInAgain(orbitId, live.view.id, identity, signIn, by, at);
      return live.view.id;
    }
    const id = randomUUID();
    if (live !== null) await this.connections.end(orbitId, live.view.id, "identity_changed", by, at);
    await this.connections.insert(orbitId, id, a.provider, identity, signIn, by, at);
    if (live !== null) {
      await this.runs.cancelQueued(orbitId, live.view.id, at);
      await this.sources.carryUnconfirmed(orbitId, live.view.id, id, by, at);
      await this.sources.removeAll(orbitId, live.view.id, at);
      await this.keepings.connectionEnded(orbitId, live.view.id, at);
    }
    return id;
  }

  private viewOf(a: Attempt, sessionId: string): TodaySignInView {
    const mine = a.owner.sessionId === sessionId;
    const flow = a.flow.current();
    return { provider: a.provider, mine, startedBy: a.owner.fullName || a.owner.username, replace: a.asked.replace, flow: mine ? flow : { ...flow, url: null, code: null, needsCode: false } };
  }

  private prune(): void {
    const now = Date.now();
    for (const [key, a] of this.attempts) if (a.endedAt !== null && now - a.endedAt > KEEP_ENDED_MS) this.attempts.delete(key);
  }

  // Deletes the sign-ins nobody's connection names: those a restart cut short.
  private async sweep(): Promise<void> {
    try {
      const removed = this.profiles.sweep(await this.connections.profiles(), Date.now() - ABANDONED_AFTER_MS);
      if (removed > 0) this.logger.log(`${removed} abandoned sign-in(s) deleted`);
    } catch (err) {
      this.logger.warn(`abandoned sign-ins could not be looked for: ${err instanceof Error ? err.name : "unknown error"}`);
    }
  }
}
