// THE DELEGATED SIGN-IN'S PROTOCOL (0.8.2), over oauth4webapi: the authorization code flow with PKCE (S256), a client
// secret sent in the token request's body, no OpenID Connect (whose mailbox a sign-in is comes from the provider's own
// API, not an ID token), and every request through Orbit Web's own way out (http.ts) -- never the platform's fetch, so
// a provider is reached on the public internet alone, with a deadline and a bounded answer.
//
// What oauth4webapi says when a request fails carries the provider's whole answer (a token among it, for an answer it
// could not use): nothing of an error leaves here but a sentence of our own and the provider's own error word.
import * as oauth from "oauth4webapi";
import { EgressError } from "../../../infra/egress/pinned-request.js";
import { EmailProviderError } from "../application/email-provider.port.js";
import type { EmailTokens } from "../application/email-provider.port.js";
import { retryAfterMs } from "./answers.js";
import type { HttpPort } from "./http.js";

export interface OAuthServer {
  issuer: string;
  authorization: string;
  token: string;
  revocation: string | null;
}

export interface OAuthClient {
  clientId: string;
  clientSecret: string;
}

// A PKCE verifier and its S256 challenge.
export async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = oauth.generateRandomCodeVerifier();
  return { verifier, challenge: await oauth.calculatePKCECodeChallenge(verifier) };
}

export const challengeOf = (verifier: string): Promise<string> => oauth.calculatePKCECodeChallenge(verifier);

const asOf = (s: OAuthServer): oauth.AuthorizationServer => ({ issuer: s.issuer, authorization_endpoint: s.authorization, token_endpoint: s.token, ...(s.revocation === null ? {} : { revocation_endpoint: s.revocation }) });

const headersOf = (h: unknown): Record<string, string> => (h instanceof Headers ? Object.fromEntries(h.entries()) : typeof h === "object" && h !== null ? Object.fromEntries(Object.entries(h as Record<string, unknown>).map(([k, v]) => [k, String(v)])) : {});

const bodyOf = (b: unknown): string | undefined => (b instanceof URLSearchParams ? b.toString() : typeof b === "string" ? b : undefined);

// oauth4webapi's fetch, through Orbit Web's way out.
export const fetchOver =
  (http: HttpPort) =>
  async (url: string, init: { method?: string; headers?: unknown; body?: unknown }): Promise<Response> => {
    const a = await http({ method: (init.method ?? "GET") as "GET" | "POST", url, headers: headersOf(init.headers), body: bodyOf(init.body) });
    return new Response(a.status === 204 || a.body.length === 0 ? null : new Uint8Array(a.body), { status: a.status, headers: a.headers });
  };

// What a provider's error word is allowed to be, said back to a person.
const WORD = /^[a-z][a-z0-9_]{0,63}$/;
const wordOf = (v: unknown): string | null => (typeof v === "string" && WORD.test(v) ? v : null);
// The words for a sign-in that waits for a person at the provider again (a second factor, a consent, a sign-in -- what
// Microsoft's token endpoint says when the organization's policy asks for one), and for a provider that could not
// answer now (said as an error word in a 4xx answer by some providers, instead of a 5xx).
const AGAIN = new Set(["interaction_required", "consent_required", "login_required"]);
const NOT_NOW = new Set(["temporarily_unavailable", "server_error"]);

// The longest refresh token kept, in bytes: it is kept sealed, in a column of bounded length, and no provider issues one
// anywhere near it.
export const REFRESH_TOKEN_BYTES = 8192;

// A failed sign-in request, as a sentence of our own. `what`: the request, in a person's words.
export function problemOf(err: unknown, what: string): EmailProviderError {
  if (err instanceof EmailProviderError) return err;
  if (err instanceof EgressError) return err.sent ? new EmailProviderError("unknown", `${what}: the provider's answer did not arrive (${err.problem})`) : new EmailProviderError("unavailable", `${what}: the provider could not be reached (${err.problem})`);
  // An OAuth error the provider said (oauth4webapi reads one only from a 4xx answer).
  if (err instanceof oauth.ResponseBodyError) {
    const word = wordOf(err.error);
    if (word === "invalid_grant") return new EmailProviderError("auth", `${what}: the provider no longer honours this sign-in (invalid_grant)`);
    if (word !== null && AGAIN.has(word)) return new EmailProviderError("auth", `${what}: the provider needs a person to sign in again (${word})`);
    if (word !== null && NOT_NOW.has(word)) return new EmailProviderError("unavailable", `${what}: the provider is unavailable for now (${word})`);
    if (word === "invalid_client" || word === "unauthorized_client") return new EmailProviderError("registration", `${what}: the provider refused Orbit Web's registration (${word}) -- the installation's client id or secret`);
    return new EmailProviderError("refused", `${what}: the provider refused it (${word ?? err.status})`);
  }
  if (err instanceof oauth.WWWAuthenticateChallengeError) return new EmailProviderError("registration", `${what}: the provider asked for another sign-in of Orbit Web's own (${err.status})`);
  // An answer of a status the protocol has no body for: the provider asks Orbit Web to wait, or failed on its side.
  const answer = err instanceof oauth.OperationProcessingError && err.cause instanceof Response ? err.cause : null;
  if (answer?.status === 429) return new EmailProviderError("throttled", `${what}: the provider asks Orbit Web to wait (429)`, retryAfterMs(answer.headers.get("retry-after") ?? undefined));
  if (answer !== null && answer.status >= 500) return new EmailProviderError("unavailable", `${what}: the provider failed (${answer.status})`);
  return new EmailProviderError("unavailable", `${what}: the provider's answer was not one Orbit Web can use`);
}

const scopesOf = (scope: string | undefined): string[] | null => (scope === undefined ? null : scope.split(" ").filter((s) => s.length > 0 && s.length <= 200).slice(0, 30));

function tokensOf(r: oauth.TokenEndpointResponse, now: number): EmailTokens {
  const refreshToken = typeof r.refresh_token === "string" && r.refresh_token.length > 0 ? r.refresh_token : null;
  // Thrown as no answer at all (problemOf: "not one Orbit Web can use"), never with the token in its words.
  if (refreshToken !== null && Buffer.byteLength(refreshToken, "utf8") > REFRESH_TOKEN_BYTES) throw new Error("a refresh token longer than any a provider issues");
  return {
    accessToken: r.access_token,
    // An answer that does not say how long its token lasts is held for five minutes.
    expiresAt: now + Math.max(0, Math.min(r.expires_in ?? 300, 86_400)) * 1000,
    refreshToken,
    scopes: scopesOf(r.scope),
  };
}

export async function exchangeCode(http: HttpPort, s: OAuthServer, c: OAuthClient, o: { code: string; state: string; verifier: string; redirectUri: string }): Promise<EmailTokens> {
  const as = asOf(s);
  const client: oauth.Client = { client_id: c.clientId };
  try {
    const params = oauth.validateAuthResponse(as, client, new URLSearchParams({ code: o.code, state: o.state }), o.state);
    const res = await oauth.authorizationCodeGrantRequest(as, client, oauth.ClientSecretPost(c.clientSecret), params, o.redirectUri, o.verifier, { [oauth.customFetch]: fetchOver(http) });
    return tokensOf(await oauth.processAuthorizationCodeResponse(as, client, res), Date.now());
  } catch (err) {
    throw problemOf(err, "Finishing the sign-in");
  }
}

export async function refreshTokens(http: HttpPort, s: OAuthServer, c: OAuthClient, refreshToken: string): Promise<EmailTokens> {
  const as = asOf(s);
  const client: oauth.Client = { client_id: c.clientId };
  try {
    const res = await oauth.refreshTokenGrantRequest(as, client, oauth.ClientSecretPost(c.clientSecret), refreshToken, { [oauth.customFetch]: fetchOver(http) });
    return tokensOf(await oauth.processRefreshTokenResponse(as, client, res), Date.now());
  } catch (err) {
    throw problemOf(err, "Renewing the mailbox's sign-in");
  }
}

export async function revokeToken(http: HttpPort, s: OAuthServer, c: OAuthClient, token: string): Promise<void> {
  const as = asOf(s);
  try {
    const res = await oauth.revocationRequest(as, { client_id: c.clientId }, oauth.ClientSecretPost(c.clientSecret), token, { [oauth.customFetch]: fetchOver(http) });
    await oauth.processRevocationResponse(res);
  } catch (err) {
    throw problemOf(err, "Ending the sign-in at the provider");
  }
}
