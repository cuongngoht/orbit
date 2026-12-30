// A TEAMS ACCOUNT'S ACCESS, as Orbit Today uses it (0.9.0, ADR 0067 F9). GitHub's and Azure DevOps' own programs keep their
// sign-ins; Microsoft has none for Teams, so Orbit Web keeps this one: its refresh token sealed on the connection, and an
// access token asked for with it when one is needed and held IN MEMORY until shortly before it runs out -- never stored,
// logged, put in an event, a job or an answer.
//
//   ONE RENEWAL AT A TIME for a sign-in: whoever needs a token meanwhile waits for it. Microsoft gives another refresh token
//   with each renewal, sealed again at once.
//   WHOEVER ASKS MICROSOFT GRAPH names a sign-in by its handle (`teamsHandle`), and is given a token for one request
//   (infra/microsoft/graph.transport.ts).
//   ONE THAT GOES may still be used, by a handle of its own, for a minute and with the token it last had: to tell Microsoft
//   that nothing more is wanted of it (`parting`). Nobody else can name it.
//   WHAT A FAILURE MEANS is told apart: a sign-in Microsoft no longer honours, or made through an app that is no longer this
//   installation's, is lost, and its person signs in again; what this installation itself lacks (its app, the app's
//   certificate, a secrets key) leaves the sign-in as it is, for when it is put right.
import { Inject, Injectable, Logger } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { PUBLIC_HTTPS } from "../../../core/tokens.js";
import type { HttpPort } from "../../../infra/egress/https.js";
import { MicrosoftApps, type MicrosoftAppInUse } from "../../../infra/microsoft/app-in-use.js";
import type { GraphTokens } from "../../../infra/microsoft/graph.transport.js";
import { LASTING_SCOPES, renewSignIn, type MicrosoftIdentity } from "../../../infra/microsoft/platform.js";
import { OAuthError, type OAuthTokens } from "../../../infra/oauth/oauth.js";
import { ProviderError, type ProviderProblem } from "../../../infra/providers/transport.js";
import { SecretBox, SecretBoxError, SecretBoxKeyMissing } from "../../../infra/security/secret-box.js";
import { TodayConnectionRepository, type SealedSignIn, type TodayConnection } from "../infrastructure/connections.repository.js";
import { refreshTokenBinding } from "../infrastructure/sealing.js";

const TEAMS = "microsoft_teams" as const;
// A token is renewed this long before it runs out: a request that starts with it still ends with it.
const RENEW_BEFORE_MS = 2 * 60_000;
// How long what is still to be said with a sign-in that goes may take.
const PARTING_MS = 60_000;
// The operator is told of one sealed sign-in that cannot be opened at most this often.
const WARN_EVERY_MS = 60 * 60_000;

// How a sign-in is named to whoever asks Microsoft with it: whose it is, and which.
export const teamsHandle = (orbitId: string, profile: string): string => `${orbitId}/${profile}`;
const partsOf = (handle: string): [orbitId: string, profile: string] => handle.split("/") as [string, string];

// A connection signed in through another app than this installation has now.
export const ANOTHER_APP = { code: "app_changed", message: "Orbit Web uses another Microsoft app now: sign in to this account again." } as const;

const PROBLEMS: Record<OAuthError["problem"], ProviderProblem> = { auth: "unauthorized", registration: "unavailable", refused: "refused", throttled: "rate_limited", unavailable: "unavailable", unknown: "unavailable" };

// What went wrong at Microsoft's sign-in, in the words every provider's refusal is told in. A person is not told which of
// Microsoft's words ended their sign-in: all of them ask for the same.
export const providerErrorOf = (err: OAuthError): ProviderError =>
  new ProviderError(TEAMS, err.problem === "auth" ? "Microsoft no longer accepts this sign-in" : err.message, { problem: PROBLEMS[err.problem], retryAfterMs: err.retryAfterMs, hint: err.problem === "registration" ? "microsoft_app" : null });

interface Held {
  accessToken: string;
  expiresAt: number;
}

export interface TeamsToken extends Held {
  connection: TodayConnection;
  // Who Microsoft said it is as it renewed the sign-in (null: it said nothing, or nothing was asked).
  identity: MicrosoftIdentity | null;
}

const changed = (): ProviderError => new ProviderError(TEAMS, "This Teams account's sign-in changed meanwhile", { problem: "stopped" });

@Injectable()
export class TeamsAccess implements GraphTokens {
  private readonly logger = new Logger(TeamsAccess.name);
  // By the sign-in's id, which no other sign-in is ever given.
  private readonly held = new Map<string, Held>();
  private readonly renewing = new Map<string, Promise<TeamsToken>>();
  // The tokens of those that go, by the handle each is given for it.
  private readonly leaving = new Map<string, Held>();
  private warnedAt = 0;

  constructor(
    @Inject(TodayConnectionRepository) private readonly connections: TodayConnectionRepository,
    @Inject(MicrosoftApps) private readonly apps: MicrosoftApps,
    @Inject(SecretBox) private readonly box: SecretBox,
    @Inject(PUBLIC_HTTPS) private readonly http: HttpPort,
  ) {}

  // The connection a sign-in is of.
  async connection(handle: string): Promise<TodayConnection> {
    return (await this.kept(...partsOf(handle))).connection;
  }

  async accessToken(handle: string, o: { fresh: boolean }): Promise<string> {
    const last = this.leaving.get(handle);
    if (last === undefined) return (await this.token(handle, o)).accessToken;
    if (o.fresh || last.expiresAt <= Date.now()) throw changed();
    return last.accessToken;
  }

  // An access token of a sign-in. `fresh`: renewed now, whatever is held, so Microsoft says that it still stands and who
  // it is.
  async token(handle: string, o: { fresh?: boolean } = {}): Promise<TeamsToken> {
    const [orbitId, profile] = partsOf(handle);
    const held = o.fresh === true ? undefined : this.held.get(profile);
    if (held !== undefined && held.expiresAt - RENEW_BEFORE_MS > Date.now()) return { ...held, identity: null, connection: await this.connection(handle) };
    let renewal = this.renewing.get(profile);
    if (renewal === undefined) {
      renewal = this.renew(orbitId, profile).finally(() => this.renewing.delete(profile));
      this.renewing.set(profile, renewal);
    }
    return renewal;
  }

  // The token a finished sign-in brought: its first use asks for nothing again.
  remember(profile: string, tokens: OAuthTokens): void {
    this.held.set(profile, { accessToken: tokens.accessToken, expiresAt: tokens.expiresAt });
  }

  forget(profile: string): void {
    this.held.delete(profile);
  }

  // The handle of a sign-in that is about to be forgotten, for what is still to be said with it (null: it holds no token,
  // and is asked for none any more).
  parting(profile: string): string | null {
    const now = Date.now();
    for (const [handle, h] of this.leaving) if (h.expiresAt <= now) this.leaving.delete(handle);
    const held = this.held.get(profile);
    if (held === undefined || held.expiresAt <= now) return null;
    const handle = `parting/${randomUUID()}`;
    this.leaving.set(handle, { accessToken: held.accessToken, expiresAt: Math.min(held.expiresAt, now + PARTING_MS) });
    return handle;
  }

  parted(handle: string): void {
    this.leaving.delete(handle);
  }

  private async kept(orbitId: string, profile: string): Promise<{ connection: TodayConnection; sealed: SealedSignIn }> {
    const kept = await this.connections.signIn(orbitId, profile);
    if (kept === null) throw changed();
    return kept;
  }

  private async renew(orbitId: string, profile: string): Promise<TeamsToken> {
    const { connection, sealed } = await this.kept(orbitId, profile);
    const app = await this.app();
    if (app.clientId !== sealed.client) throw new ProviderError(TEAMS, "Orbit Web uses another Microsoft app now", { problem: "unauthorized", hint: ANOTHER_APP.code });
    const binding = refreshTokenBinding(orbitId, connection.view.id);
    const refreshToken = this.opened(sealed.refresh, binding);
    const { tokens, identity } = await renewSignIn(this.http, app.app, connection.view.tenant ?? app.tenantId, refreshToken, [...LASTING_SCOPES, ...sealed.scopes]).catch((err: unknown) => {
      throw err instanceof OAuthError ? providerErrorOf(err) : err;
    });
    // Sealed again also when the key that sealed it was replaced.
    const next = tokens.refreshToken ?? refreshToken;
    if (next !== refreshToken || this.box.stale(sealed.refresh)) {
      if (!(await this.connections.resealed(orbitId, profile, sealed.refresh, this.box.seal(next, binding), new Date().toISOString()))) throw changed();
    }
    const held = { accessToken: tokens.accessToken, expiresAt: tokens.expiresAt };
    this.held.set(profile, held);
    return { ...held, identity, connection };
  }

  private async app(): Promise<MicrosoftAppInUse> {
    try {
      const app = await this.apps.current();
      if (app !== null) return app;
    } catch (err) {
      throw err instanceof OAuthError ? providerErrorOf(err) : err;
    }
    throw new ProviderError(TEAMS, "This installation has no working Microsoft app now: whoever set Orbit Web up sees to it in Settings › Connections › Microsoft Teams", { problem: "unavailable", hint: "microsoft_app" });
  }

  // Sealed with a key this installation no longer lists: kept, it opens again once the operator lists that key. Changed where
  // it is kept: it never opens again, and its person signs in again.
  private opened(sealed: string, binding: ReturnType<typeof refreshTokenBinding>): string {
    try {
      return this.box.open(sealed, binding);
    } catch (err) {
      if (err instanceof SecretBoxKeyMissing) {
        this.warn(err.message);
        throw new ProviderError(TEAMS, "Orbit Web cannot open this account's kept sign-in: it was sealed with a secrets key this installation no longer lists. Its operator lists that key again", { problem: "unavailable", hint: "secrets_key" });
      }
      if (err instanceof SecretBoxError) throw new ProviderError(TEAMS, "Orbit Web can no longer open this account's kept sign-in", { problem: "unauthorized" });
      throw err;
    }
  }

  private warn(why: string): void {
    const now = Date.now();
    if (now - this.warnedAt < WARN_EVERY_MS) return;
    this.warnedAt = now;
    this.logger.warn(`a Teams account's kept sign-in cannot be opened here (${why}); it is kept, and works again once that key is listed`);
  }
}
