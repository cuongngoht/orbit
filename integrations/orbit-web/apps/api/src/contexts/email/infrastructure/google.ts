// GMAIL AND GOOGLE WORKSPACE MAILBOXES, through the Gmail API (0.8.2): a person's delegated sign-in at Google, with the
// installation's own OAuth client. Scopes asked: gmail.readonly -- and gmail.send only when the person asked for sending
// (Google lets a person grant one and not the other: what was granted is what the sign-in can do). `access_type=offline`
// and `prompt=consent` ask for a lasting sign-in every time, so a reconnect is never left without one.
//
// Both are RESTRICTED scopes: an installation whose OAuth client Google has not verified, in testing, gets sign-ins that
// expire after seven days -- the connection then says a person must sign in again.
import type { EmailProvider, EmailIdentity, EmailTokens } from "../application/email-provider.port.js";
import { EmailProviderError } from "../application/email-provider.port.js";
import type { HttpPort } from "./http.js";
import { parsed, retryAfterMs } from "./answers.js";
import { exchangeCode, problemOf, refreshTokens, revokeToken, type OAuthClient, type OAuthServer } from "./oauth.js";

export const GMAIL = "https://gmail.googleapis.com/gmail/v1";
export const GMAIL_READ = "https://www.googleapis.com/auth/gmail.readonly";
export const GMAIL_SEND = "https://www.googleapis.com/auth/gmail.send";

export const GOOGLE_SERVER: OAuthServer = {
  issuer: "https://accounts.google.com",
  authorization: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  revocation: "https://oauth2.googleapis.com/revoke",
};

// An address as Gmail names one, no longer than a connection keeps (320 characters).
const ADDRESS = /^[^\s@]{1,200}@[^\s@]{1,200}$/;
const isAddress = (v: unknown): v is string => typeof v === "string" && v.length <= 320 && ADDRESS.test(v);

export class GoogleMail implements EmailProvider {
  readonly kind = "google" as const;

  constructor(
    private readonly client: OAuthClient,
    private readonly http: HttpPort,
  ) {}

  authorizationUrl(o: { state: string; codeChallenge: string; redirectUri: string; send: boolean; loginHint: string | null }): string {
    const url = new URL(GOOGLE_SERVER.authorization);
    url.search = new URLSearchParams({
      client_id: this.client.clientId,
      response_type: "code",
      redirect_uri: o.redirectUri,
      scope: this.scopesFor(o.send).join(" "),
      state: o.state,
      code_challenge: o.codeChallenge,
      code_challenge_method: "S256",
      access_type: "offline",
      prompt: "consent",
      ...(o.loginHint === null ? {} : { login_hint: o.loginHint }),
    }).toString();
    return url.href;
  }

  scopesFor(send: boolean): string[] {
    return [GMAIL_READ, ...(send ? [GMAIL_SEND] : [])];
  }

  exchangeCode(o: { code: string; state: string; verifier: string; redirectUri: string }): Promise<EmailTokens> {
    return exchangeCode(this.http, GOOGLE_SERVER, this.client, o);
  }

  refresh(refreshToken: string): Promise<EmailTokens> {
    return refreshTokens(this.http, GOOGLE_SERVER, this.client, refreshToken);
  }

  readonly revoke = (refreshToken: string): Promise<void> => revokeToken(this.http, GOOGLE_SERVER, this.client, refreshToken);

  // The Gmail profile: the mailbox's address is its id (Google names no other without asking for the person's profile).
  async identity(accessToken: string): Promise<EmailIdentity> {
    const what = "Reading whose mailbox this is";
    let answer;
    try {
      answer = await this.http({ method: "GET", url: `${GMAIL}/users/me/profile`, headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" } });
    } catch (err) {
      throw problemOf(err, what);
    }
    if (answer.status === 401) throw new EmailProviderError("auth", `${what}: Gmail no longer honours this sign-in (401)`);
    if (answer.status === 429) throw new EmailProviderError("throttled", `${what}: Gmail asks Orbit Web to wait (429)`, retryAfterMs(answer.headers["retry-after"]));
    if (answer.status >= 500) throw new EmailProviderError("unavailable", `${what}: Gmail failed (${answer.status})`);
    if (answer.status !== 200) throw new EmailProviderError("refused", `${what}: Gmail refused it (${answer.status})`);
    const address = parsed(answer.body)?.emailAddress;
    // Its id is the address in lower case, which may be longer (a character may lower to two): it too fits what is kept.
    if (!isAddress(address) || address.toLowerCase().length > 320) throw new EmailProviderError("refused", `${what}: Gmail named no mailbox for this sign-in`);
    return { subject: address.toLowerCase(), mailbox: address, displayName: null };
  }

  canRead(scopes: readonly string[]): boolean {
    return scopes.includes(GMAIL_READ);
  }

  canSend(scopes: readonly string[]): boolean {
    return scopes.includes(GMAIL_SEND);
  }
}
