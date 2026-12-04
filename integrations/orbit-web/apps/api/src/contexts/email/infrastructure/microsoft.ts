// MICROSOFT 365 / OUTLOOK MAILBOXES, through Microsoft Graph (0.8.2): a person's delegated sign-in at the Microsoft
// identity platform (v2.0 endpoints of the installation's tenant setting), with the installation's own app registration.
// Scopes asked: offline_access (a lasting sign-in), User.Read (whose mailbox it is), Mail.Read -- and Mail.Send only when
// the person asked for sending. Every Graph call asks for immutable ids (`Prefer: IdType="ImmutableId"`), so a message
// moved to another folder keeps its id.
//
// Microsoft has no way to revoke one sign-in from the app: disconnecting forgets it here, and a person removes Orbit Web
// from their account's apps (or an administrator from the tenant) to end it there too.
import type { EmailProvider, EmailIdentity, EmailTokens } from "../application/email-provider.port.js";
import { EmailProviderError } from "../application/email-provider.port.js";
import type { HttpPort } from "./http.js";
import { parsed, retryAfterMs } from "./answers.js";
import { exchangeCode, problemOf, refreshTokens, type OAuthClient, type OAuthServer } from "./oauth.js";

export const GRAPH = "https://graph.microsoft.com/v1.0";
const GRAPH_RESOURCE = "https://graph.microsoft.com/";

// Each scope as Microsoft says it back -- `Mail.Read` or `https://graph.microsoft.com/Mail.Read` -- in one form.
const scopeName = (s: string): string => (s.toLowerCase().startsWith(GRAPH_RESOURCE) ? s.slice(GRAPH_RESOURCE.length) : s).toLowerCase();
const READ = new Set(["mail.read", "mail.readwrite"]);
const SEND = new Set(["mail.send"]);

export const microsoftServer = (tenant: string): OAuthServer => ({
  issuer: `https://login.microsoftonline.com/${tenant}/v2.0`,
  authorization: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`,
  token: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
  revocation: null,
});

// A text Graph answered, trimmed, at least `min` and at most `max` characters long -- counted as the database counts
// them, by code point (a character outside the basic plane is two UTF-16 units, and one character) -- or null.
function text(v: unknown, max: number, min = 1): string | null {
  if (typeof v !== "string" || v.length > max) return null;
  const t = v.trim();
  return [...t].length >= min ? t : null;
}

export class MicrosoftMail implements EmailProvider {
  readonly kind = "microsoft" as const;
  readonly revoke = null;
  private readonly server: OAuthServer;

  constructor(
    private readonly client: OAuthClient & { tenant: string },
    private readonly http: HttpPort,
  ) {
    this.server = microsoftServer(client.tenant);
  }

  authorizationUrl(o: { state: string; codeChallenge: string; redirectUri: string; send: boolean; loginHint: string | null }): string {
    const url = new URL(this.server.authorization);
    url.search = new URLSearchParams({
      client_id: this.client.clientId,
      response_type: "code",
      response_mode: "query",
      redirect_uri: o.redirectUri,
      scope: this.scopesFor(o.send).join(" "),
      state: o.state,
      code_challenge: o.codeChallenge,
      code_challenge_method: "S256",
      prompt: "select_account",
      ...(o.loginHint === null ? {} : { login_hint: o.loginHint }),
    }).toString();
    return url.href;
  }

  scopesFor(send: boolean): string[] {
    return ["offline_access", "User.Read", "Mail.Read", ...(send ? ["Mail.Send"] : [])];
  }

  exchangeCode(o: { code: string; state: string; verifier: string; redirectUri: string }): Promise<EmailTokens> {
    return exchangeCode(this.http, this.server, this.client, o);
  }

  refresh(refreshToken: string): Promise<EmailTokens> {
    return refreshTokens(this.http, this.server, this.client, refreshToken);
  }

  async identity(accessToken: string): Promise<EmailIdentity> {
    const me = await this.graph(accessToken, "/me?$select=id,displayName,mail,userPrincipalName", "Reading whose mailbox this is");
    const subject = text(me.id, 200);
    const mailbox = text(me.mail, 320, 3) ?? text(me.userPrincipalName, 320, 3);
    if (subject === null || mailbox === null) throw new EmailProviderError("refused", "Reading whose mailbox this is: Microsoft Graph named no mailbox for this sign-in");
    return { subject, mailbox, displayName: text(me.displayName, 200) };
  }

  canRead(scopes: readonly string[]): boolean {
    return scopes.some((s) => READ.has(scopeName(s)));
  }

  canSend(scopes: readonly string[]): boolean {
    return scopes.some((s) => SEND.has(scopeName(s)));
  }

  // One Graph read: its JSON object, or why not.
  private async graph(accessToken: string, path: string, what: string): Promise<Record<string, unknown>> {
    let answer;
    try {
      answer = await this.http({ method: "GET", url: `${GRAPH}${path}`, headers: { authorization: `Bearer ${accessToken}`, accept: "application/json", prefer: 'IdType="ImmutableId"' } });
    } catch (err) {
      throw problemOf(err, what);
    }
    if (answer.status === 401) throw new EmailProviderError("auth", `${what}: Microsoft Graph no longer honours this sign-in (401)`);
    if (answer.status === 429 || answer.status === 503) throw new EmailProviderError("throttled", `${what}: Microsoft Graph asks Orbit Web to wait (${answer.status})`, retryAfterMs(answer.headers["retry-after"]));
    if (answer.status >= 500) throw new EmailProviderError("unavailable", `${what}: Microsoft Graph failed (${answer.status})`);
    if (answer.status !== 200) throw new EmailProviderError("refused", `${what}: Microsoft Graph refused it (${answer.status}${graphCode(answer.body)})`);
    const body = parsed(answer.body);
    if (body === null) throw new EmailProviderError("unavailable", `${what}: Microsoft Graph's answer was not JSON`);
    return body;
  }
}

// Graph's own error code (`ErrorAccessDenied`, …), when it gave one in the letters a code is written in.
function graphCode(body: Buffer): string {
  const code = (parsed(body)?.error as { code?: unknown } | undefined)?.code;
  return typeof code === "string" && /^[A-Za-z][A-Za-z0-9_.]{0,63}$/.test(code) ? `, ${code}` : "";
}
