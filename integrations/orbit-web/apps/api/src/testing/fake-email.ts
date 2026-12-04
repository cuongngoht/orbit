// MAILBOX PROVIDERS FOR TESTS (0.8.2): a Microsoft-like and a Google-like provider in memory, behind the same port the
// real adapters serve, holding a sign-in to what the real ones are held to -- a code is good once, for the PKCE verifier
// whose S256 challenge the sign-in was started with and the address it was started for; a refresh token works until it
// is revoked (or replaced, when the provider rotates them); an access token reaches the mailbox its sign-in reached. A
// test plays the person at the provider (`signIn`), changes what the provider does next (`next`, `behaviour`, `moved`,
// `endSignIns`, `hold`), and reads what it was asked (`calls`, `revoked`) and every value it handed out or was handed
// (`secrets`): what must never be found in clear anywhere Orbit Web keeps or says anything.
import { createHash, randomBytes } from "node:crypto";
import type { EmailProviderKind } from "@orbit-web/contracts";
import { EmailProviderError, type EmailIdentity, type EmailProvider, type EmailProviderRegistry, type EmailTokens } from "../contexts/email/application/email-provider.port.js";

export const FAKE_READ = "mail.read";
export const FAKE_SEND = "mail.send";
export const FAKE_REDIRECT_URI = "https://orbit.example/oauth/email/callback.html";

// A mailbox at the provider: its own id for it, its address, its name.
export type FakeMailbox = EmailIdentity;

interface Authorization {
  state: string;
  challenge: string;
  method: string;
  redirectUri: string;
  scopes: string[];
  loginHint: string | null;
}

interface Code {
  authorization: Authorization;
  mailbox: FakeMailbox;
  granted: string[];
  used: boolean;
}

interface Grant {
  mailbox: FakeMailbox;
  scopes: string[];
  revoked: boolean;
}

type Asked = "exchange" | "refresh" | "identity" | "revoke";

const made = (prefix: string): string => `${prefix}-${randomBytes(18).toString("base64url")}`;
const s256 = (verifier: string): string => createHash("sha256").update(verifier).digest("base64url");
const noLonger = (what: string): EmailProviderError => new EmailProviderError("auth", `${what}: the provider no longer honours this sign-in (invalid_grant)`);

export class FakeMailProvider implements EmailProvider {
  readonly revoke: ((refreshToken: string) => Promise<void>) | null;
  // Every code, token and verifier this provider handed out or was handed.
  readonly secrets = new Set<string>();
  readonly calls: Record<Asked, number> = { exchange: 0, refresh: 0, identity: 0, revoke: 0 };
  // The refresh tokens Orbit Web asked this provider to end.
  readonly revoked: string[] = [];
  // What the provider answers the next time it is asked (each used once).
  readonly next: Partial<Record<Asked, EmailProviderError>> = {};
  // How its token answers read: whether they name the scopes granted, carry a refresh token, replace the refresh token
  // with every renewal, and how long an access token lasts.
  readonly behaviour = { saysScopes: true, lasting: true, rotates: false, accessMs: 3_600_000 };
  // A mailbox whose sign-ins now reach another (by the first's subject): what `identity` answers for them.
  readonly moved = new Map<string, FakeMailbox>();
  // Every address a person was sent to sign in at, newest last.
  readonly asked: URL[] = [];
  private readonly authorizations = new Map<string, Authorization>();
  private readonly codes = new Map<string, Code>();
  private readonly grants = new Map<string, Grant>();
  private readonly access = new Map<string, { refreshToken: string; expiresAt: number }>();
  private readonly holds = new Map<Asked, Promise<void>>();

  constructor(
    readonly kind: EmailProviderKind,
    o: { revokes: boolean },
  ) {
    this.revoke = o.revokes ? (refreshToken) => this.end(refreshToken) : null;
  }

  authorizationUrl(o: { state: string; codeChallenge: string; redirectUri: string; send: boolean; loginHint: string | null }): string {
    const url = new URL(`https://${this.kind}.fake/authorize`);
    const scopes = this.scopesFor(o.send);
    url.search = new URLSearchParams({ response_type: "code", state: o.state, code_challenge: o.codeChallenge, code_challenge_method: "S256", redirect_uri: o.redirectUri, scope: scopes.join(" "), ...(o.loginHint === null ? {} : { login_hint: o.loginHint }) }).toString();
    this.authorizations.set(o.state, { state: o.state, challenge: o.codeChallenge, method: "S256", redirectUri: o.redirectUri, scopes, loginHint: o.loginHint });
    this.asked.push(url);
    return url.href;
  }

  // A person at the provider, signing in as `who` at the address Orbit Web sent their browser to: what the provider sends
  // the browser back with. It grants what was asked unless `grants` says what the person allowed.
  signIn(authorizationUrl: string, who: FakeMailbox, o: { grants?: string[] } = {}): { state: string; code: string } {
    const state = new URL(authorizationUrl).searchParams.get("state") ?? "";
    const a = this.authorizations.get(state);
    if (a === undefined) throw new Error(`the fake ${this.kind} provider made no sign-in with this state`);
    this.authorizations.delete(state);
    const code = made("code");
    this.secrets.add(code);
    this.codes.set(code, { authorization: a, mailbox: who, granted: o.grants ?? a.scopes, used: false });
    return { state, code };
  }

  // The person removes Orbit Web from the mailbox's apps (or an administrator does): every sign-in to it ends.
  endSignIns(subject: string): void {
    for (const g of this.grants.values()) if (g.mailbox.subject === subject) g.revoked = true;
  }

  // Calls of this kind wait, once counted, until the test lets them answer (what the returned function does).
  hold(what: Asked): () => void {
    let release: () => void = () => undefined;
    this.holds.set(what, new Promise<void>((resolve) => (release = resolve)));
    return () => {
      this.holds.delete(what);
      release();
    };
  }

  // Whether a refresh token still works here.
  honours(refreshToken: string): boolean {
    const g = this.grants.get(refreshToken);
    return g !== undefined && !g.revoked;
  }

  scopesFor(send: boolean): string[] {
    return [FAKE_READ, ...(send ? [FAKE_SEND] : [])];
  }

  canRead(scopes: readonly string[]): boolean {
    return scopes.includes(FAKE_READ);
  }

  canSend(scopes: readonly string[]): boolean {
    return scopes.includes(FAKE_SEND);
  }

  async exchangeCode(o: { code: string; state: string; verifier: string; redirectUri: string }): Promise<EmailTokens> {
    await this.asking("exchange");
    this.secrets.add(o.verifier);
    const c = this.codes.get(o.code);
    if (c === undefined || c.used) throw noLonger("Finishing the sign-in");
    c.used = true;
    if (c.authorization.method !== "S256" || s256(o.verifier) !== c.authorization.challenge) throw noLonger("Finishing the sign-in");
    if (o.redirectUri !== c.authorization.redirectUri || o.state !== c.authorization.state) throw new EmailProviderError("refused", "Finishing the sign-in: the provider refused it (invalid_request)");
    const refreshToken = made("rt");
    this.secrets.add(refreshToken);
    this.grants.set(refreshToken, { mailbox: c.mailbox, scopes: c.granted, revoked: false });
    return this.issued(refreshToken, this.behaviour.lasting ? refreshToken : null);
  }

  async refresh(refreshToken: string): Promise<EmailTokens> {
    await this.asking("refresh");
    const g = this.grants.get(refreshToken);
    if (g === undefined || g.revoked) throw noLonger("Renewing the mailbox's sign-in");
    if (!this.behaviour.rotates) return this.issued(refreshToken, null);
    g.revoked = true;
    const next = made("rt");
    this.secrets.add(next);
    this.grants.set(next, { mailbox: g.mailbox, scopes: g.scopes, revoked: false });
    return this.issued(next, next);
  }

  async identity(accessToken: string): Promise<EmailIdentity> {
    await this.asking("identity");
    const a = this.access.get(accessToken);
    const g = a === undefined ? undefined : this.grants.get(a.refreshToken);
    if (a === undefined || g === undefined || g.revoked || a.expiresAt <= Date.now()) throw new EmailProviderError("auth", "Reading whose mailbox this is: the provider no longer honours this sign-in (401)");
    // As Gmail's profile does: whose mailbox it is is read only by a sign-in that may read it.
    if (!g.scopes.includes(FAKE_READ)) throw new EmailProviderError("refused", "Reading whose mailbox this is: the provider refused it (403)");
    return this.moved.get(g.mailbox.subject) ?? g.mailbox;
  }

  private async end(refreshToken: string): Promise<void> {
    await this.asking("revoke");
    this.revoked.push(refreshToken);
    const g = this.grants.get(refreshToken);
    if (g !== undefined) g.revoked = true;
  }

  // A call counted, held while the test holds it, and failed when the test said it would.
  private async asking(what: Asked): Promise<void> {
    this.calls[what] += 1;
    await this.holds.get(what);
    const failure = this.next[what];
    delete this.next[what];
    if (failure !== undefined) throw failure;
  }

  private issued(refreshToken: string, said: string | null): EmailTokens {
    const g = this.grants.get(refreshToken) as Grant;
    const accessToken = made("at");
    this.secrets.add(accessToken);
    const expiresAt = Date.now() + this.behaviour.accessMs;
    this.access.set(accessToken, { refreshToken, expiresAt });
    return { accessToken, expiresAt, refreshToken: said, scopes: this.behaviour.saysScopes ? [...g.scopes] : null };
  }
}

// The registry a test binds for EMAIL_PROVIDERS: both providers registered, sending a person back to FAKE_REDIRECT_URI,
// until the test says otherwise.
export class FakeEmail implements EmailProviderRegistry {
  readonly microsoft = new FakeMailProvider("microsoft", { revokes: false });
  readonly google = new FakeMailProvider("google", { revokes: true });
  redirectUri: string | null = FAKE_REDIRECT_URI;
  readonly unregistered = new Set<EmailProviderKind>();

  get(kind: EmailProviderKind): EmailProvider | null {
    return this.unregistered.has(kind) ? null : this[kind];
  }

  // Every code, token and verifier either provider handed out or was handed.
  secrets(): string[] {
    return [...this.microsoft.secrets, ...this.google.secrets];
  }
}
