// A MAILBOX'S ACCESS, as Orbit Web's own control plane uses it (0.8.2): an access token asked of the provider with the
// connection's sealed sign-in when one is needed, and held IN MEMORY until shortly before it expires -- never stored,
// logged, put in an event, an audit record, a job's error or a tool's answer. Every caller that needs a token while one
// is being renewed waits on that renewal: ONE renewal at a time per connection, which reads the connection again as it is
// kept then (a caller may have read it before another renewal replaced its sign-in). A sign-in the provider renews with
// a new refresh token is sealed again at once (a renewal never leaves the old one as the only one kept); a sign-in the
// provider no longer honours -- or that was changed where it is kept -- is forgotten, and the connection says a person
// must sign in again. What a renewal learns is written only while the sign-in it used is still the one kept: a person's
// disconnect or new sign-in meanwhile wins.
//
// What Orbit Web's own setup lacks is never a lost sign-in: a provider the installation no longer has a registration
// for, or a sign-in sealed with a secrets key it no longer lists, is said on the connection, which keeps its sign-in for
// when the operator sets them again (and the operator is told in the log, once in a while).
//
// One API process holds these tokens (Orbit Web runs one): a second process would renew on its own, which a provider
// allows.
import { Inject, Injectable, Logger } from "@nestjs/common";
import type { EmailConnectionView, EmailProviderKind } from "@orbit-web/contracts";
import { SecretBox, SecretBoxError, SecretBoxKeyMissing } from "../../../infra/security/secret-box.js";
import { conflictWith, DomainError, limited, missing } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { EmailConnectionRepository, type EmailConnectionRecord } from "../infrastructure/connections.repository.js";
import { refreshTokenBinding } from "../infrastructure/sealing.js";
import { EMAIL_PROVIDERS, EmailProviderError, type EmailProvider, type EmailProviderRegistry, type EmailTokens } from "./email-provider.port.js";

// A token is renewed this long before it expires: a call that starts with it still finishes with it.
export const RENEW_BEFORE_MS = 2 * 60_000;
// The operator is told of a connection whose kept sign-in this installation cannot open at most this often (and of at
// most so many connections between two clear-outs of what was told).
const WARN_EVERY_MS = 60 * 60_000;
const WARNED_CONNECTIONS = 1_000;
const NAMES: Record<EmailProviderKind, string> = { microsoft: "Microsoft", google: "Google" };

interface Held {
  accessToken: string;
  expiresAt: number;
  // The sealed sign-in it was asked with: a token of a sign-in no longer kept is never handed out.
  sealed: string;
}

export interface MailboxAccess {
  accessToken: string;
  connection: EmailConnectionRecord;
  provider: EmailProvider;
  // The sealed sign-in the token was asked with, as it is kept now (a renewal may have sealed a new one).
  sealed: string;
}

const at = (): string => new Date().toISOString();
const keyOf = (orbitId: string, connectionId: string): string => `${orbitId}:${connectionId}`;

export const notConnected = (c: EmailConnectionView): EmailProviderError =>
  new EmailProviderError("auth", c.state === "disconnected" ? "This mailbox was disconnected." : "This mailbox's sign-in no longer works: a person of the account signs in to it again.");

// What a provider answered a person's look into a mailbox (its folders, where a source would start), as that person is
// told it.
export function readRefusal(err: unknown): unknown {
  if (!(err instanceof EmailProviderError)) return err;
  if (err.problem === "throttled") return limited("provider_throttled", `${err.message}: try again in a moment.`, err.retryAfterMs === null ? null : Math.max(1, Math.ceil(err.retryAfterMs / 1000)));
  if (err.problem === "auth") return conflictWith("connection_not_connected", err.message);
  if (err.problem === "refused") return conflictWith("provider_refused", err.message);
  return new DomainError("unavailable", "provider_unavailable", err.message);
}

// A connection as it is kept now, while it may be used.
interface Usable {
  c: EmailConnectionRecord;
  sealed: string;
  provider: EmailProvider;
}

@Injectable()
export class EmailAccess {
  private readonly logger = new Logger(EmailAccess.name);
  private readonly held = new Map<string, Held>();
  private readonly renewing = new Map<string, Promise<MailboxAccess>>();
  private readonly warned = new Map<string, number>();

  constructor(
    @Inject(EmailConnectionRepository) private readonly connections: EmailConnectionRepository,
    @Inject(EMAIL_PROVIDERS) private readonly providers: EmailProviderRegistry,
    @Inject(SecretBox) private readonly box: SecretBox,
    @Inject(Outbox) private readonly outbox: Outbox,
  ) {}

  // A working access token for one of the account's connections. `fresh`: renewed now, whatever is held (a person's
  // check). Refused (EmailProviderError) when the connection does not work, or the provider would not renew it.
  async token(orbitId: string, connectionId: string, o: { fresh?: boolean } = {}): Promise<MailboxAccess> {
    const now = await this.usable(orbitId, connectionId);
    const key = keyOf(orbitId, connectionId);
    const held = o.fresh === true ? null : this.heldFor(key, now);
    if (held !== null) return held;
    let renewal = this.renewing.get(key);
    if (renewal === undefined) {
      renewal = this.renewNow(orbitId, connectionId, o.fresh === true).finally(() => this.renewing.delete(key));
      this.renewing.set(key, renewal);
    }
    return renewal;
  }

  // What a call with a connection's token learnt when it failed: a sign-in the provider no longer honours is lost; any
  // other trouble is said on the connection, which keeps its sign-in.
  async failed(orbitId: string, access: MailboxAccess, err: EmailProviderError): Promise<void> {
    if (err.problem === "auth") await this.lose(orbitId, access.connection, access.sealed, err.message);
    else await this.connections.troubled(orbitId, access.connection.view.id, access.sealed, err.message, at());
  }

  // The token a finished sign-in brought, held for the connection it made (so its first use asks nothing again).
  remember(orbitId: string, connectionId: string, tokens: EmailTokens, sealed: string): void {
    this.held.set(keyOf(orbitId, connectionId), { accessToken: tokens.accessToken, expiresAt: tokens.expiresAt, sealed });
  }

  // A connection disconnected or signed in again: nothing held of its former sign-in is handed out again.
  forget(orbitId: string, connectionId: string): void {
    this.held.delete(keyOf(orbitId, connectionId));
  }

  // The sign-in no longer works: forgotten, and the connection says so (only while it is still the sign-in kept).
  async lose(orbitId: string, c: EmailConnectionRecord, used: string, why: string): Promise<void> {
    this.forget(orbitId, c.view.id);
    if (await this.connections.lost(orbitId, c.view.id, used, why, at())) await this.outbox.touched(orbitId, ["email"]);
  }

  // The connection as it is kept now, while it may be used: connected, with its sign-in, at a provider this installation
  // has a working registration for -- one it no longer has, or that does not work, is said on the connection, which keeps
  // its sign-in.
  private async usable(orbitId: string, connectionId: string): Promise<Usable> {
    const c = await this.connections.get(orbitId, connectionId);
    if (c === null) throw missing("Mailbox connection");
    const sealed = c.refreshSealed;
    if (c.view.state !== "connected" || sealed === null) throw notConnected(c.view);
    try {
      const registered = await this.providers.get(c.view.provider);
      if (registered !== null) return { c, sealed, provider: registered.provider };
      const again = c.view.provider === "microsoft" && this.providers.throughTheApp ? "whoever set Orbit Web up enters its Microsoft app again in Settings › Connections" : "its operator sets it again";
      throw new EmailProviderError("registration", `This installation no longer has a ${NAMES[c.view.provider]} registration for Orbit Web: ${again}.`);
    } catch (err) {
      if (err instanceof EmailProviderError) await this.connections.troubled(orbitId, c.view.id, sealed, err.message, at());
      throw err;
    }
  }

  // The token held for the sign-in kept now, while it lasts (null: none).
  private heldFor(key: string, u: Usable): MailboxAccess | null {
    const held = this.held.get(key);
    if (held === undefined || held.sealed !== u.sealed || held.expiresAt - RENEW_BEFORE_MS <= Date.now()) return null;
    return { accessToken: held.accessToken, connection: u.c, provider: u.provider, sealed: u.sealed };
  }

  // The one renewal under way for a connection. It reads the connection again, as it is kept now (a caller may have read
  // it before another renewal replaced its sign-in), and -- unless the caller asked for a fresh token -- uses a token
  // another renewal brought meanwhile as it is.
  private async renewNow(orbitId: string, connectionId: string, fresh: boolean): Promise<MailboxAccess> {
    const now = await this.usable(orbitId, connectionId);
    const held = fresh ? null : this.heldFor(keyOf(orbitId, connectionId), now);
    if (held !== null) return held;
    const renewed = await this.renew(orbitId, now.c, now.sealed, now.provider);
    return { accessToken: renewed.accessToken, connection: now.c, provider: now.provider, sealed: renewed.sealed };
  }

  private async renew(orbitId: string, c: EmailConnectionRecord, sealed: string, provider: EmailProvider): Promise<Held> {
    const binding = refreshTokenBinding(orbitId, c.view.id);
    let refreshToken: string;
    try {
      refreshToken = this.box.open(sealed, binding);
    } catch (err) {
      if (!(err instanceof SecretBoxError)) throw err;
      throw await this.unopened(orbitId, c, sealed, err);
    }
    let tokens: EmailTokens;
    try {
      tokens = await provider.refresh(refreshToken);
    } catch (err) {
      const e = err instanceof EmailProviderError ? err : new EmailProviderError("unavailable", "Renewing the mailbox's sign-in failed.");
      if (e.problem === "auth") await this.lose(orbitId, c, sealed, e.message);
      else await this.connections.troubled(orbitId, c.view.id, sealed, e.message, at());
      throw e;
    }
    // A new refresh token is sealed at once; the one held is sealed again when the key that sealed it was replaced.
    const rotated = tokens.refreshToken !== null && tokens.refreshToken !== refreshToken ? tokens.refreshToken : null;
    const resealed = rotated !== null ? this.box.seal(rotated, binding) : this.box.stale(sealed) ? this.box.seal(refreshToken, binding) : null;
    const scopes = tokens.scopes;
    const canRead = scopes === null ? c.view.canRead : provider.canRead(scopes);
    // Never more than the person asked for as they signed in, whatever else they allowed the app since.
    const canSend = c.view.canSend && (scopes === null || provider.canSend(scopes));
    if (!(await this.connections.renewed(orbitId, c.view.id, sealed, { refreshSealed: resealed, scopes, canRead, canSend }, at()))) {
      throw new EmailProviderError("unavailable", "This mailbox's connection changed while its sign-in was renewed: ask again.");
    }
    if (canRead !== c.view.canRead || canSend !== c.view.canSend) await this.outbox.touched(orbitId, ["email"]);
    const held = { accessToken: tokens.accessToken, expiresAt: tokens.expiresAt, sealed: resealed ?? sealed };
    this.held.set(keyOf(orbitId, c.view.id), held);
    return held;
  }

  // A kept sign-in that does not open. Sealed with a key this installation no longer lists: kept -- it opens again once
  // the operator lists that key -- said on the connection, and the operator told (once in a while). Changed where it is
  // kept, or not this connection's: it never opens again, so it is forgotten, and a person signs in again.
  private async unopened(orbitId: string, c: EmailConnectionRecord, sealed: string, err: SecretBoxError): Promise<EmailProviderError> {
    if (err instanceof SecretBoxKeyMissing) {
      const why = "Orbit Web cannot open this mailbox's kept sign-in: it was sealed with a secrets key this installation no longer lists. Its operator lists that key in ORBIT_WEB_SECRETS_PREVIOUS_KEYS_FILE.";
      await this.connections.troubled(orbitId, c.view.id, sealed, why, at());
      if (this.toWarn(c.view.id)) this.logger.warn(`mailbox connection ${c.view.id}: its kept sign-in cannot be opened here (${err.message}); it is kept, and works again once that key is listed`);
      return new EmailProviderError("registration", why);
    }
    const why = "Orbit Web can no longer open this mailbox's kept sign-in (it was changed where it is kept): a person signs in to it again.";
    await this.lose(orbitId, c, sealed, why);
    return new EmailProviderError("auth", why);
  }

  private toWarn(connectionId: string): boolean {
    const nowMs = Date.now();
    const last = this.warned.get(connectionId);
    if (last !== undefined && nowMs - last < WARN_EVERY_MS) return false;
    if (this.warned.size >= WARNED_CONNECTIONS) this.warned.clear();
    this.warned.set(connectionId, nowMs);
    return true;
  }
}
