// THE DELEGATED SIGN-IN'S PROTOCOL (0.8.2), over oauth4webapi: the authorization code flow with PKCE (S256), Orbit Web
// proving itself to the server with the client secret of its registration or -- at Microsoft, through the installation's
// own app -- with a certificate's key (infra/microsoft/), and every request through Orbit Web's own way out
// (egress/https.ts): never the platform's fetch, so a provider is reached on the public internet alone, with a deadline
// and a bounded answer. The mailboxes and everything Orbit Web does with Microsoft sign in through here.
//
// What oauth4webapi says when a request fails carries the provider's whole answer (a token among it, for an answer it
// could not use): nothing of an error leaves here but a sentence of our own, the provider's own error word, and the
// numbers some servers put beside it.
import * as oauth from "oauth4webapi";
import { retryAfterMs, type HttpPort } from "../egress/https.js";
import { EgressError } from "../egress/pinned-request.js";

export interface OAuthServer {
  issuer: string;
  authorization: string;
  token: string;
  revocation: string | null;
}

// Orbit Web as a server knows it: its id there, how it proves itself, and what a person looks at when the server refuses it.
export interface OAuthApp {
  clientId: string;
  authenticate: oauth.ClientAuth;
  registration: string;
}

export const bySecret = (c: { clientId: string; clientSecret: string }): OAuthApp => ({ clientId: c.clientId, authenticate: oauth.ClientSecretPost(c.clientSecret), registration: "the installation's client id or secret" });

// A sign-in's tokens, as the server issued them.
export interface OAuthTokens {
  accessToken: string;
  // When the access token stops working (ms since the epoch).
  expiresAt: number;
  // A new refresh token, or null: keep the one held.
  refreshToken: string | null;
  // What the sign-in granted, as the server said (null: it did not say).
  scopes: string[] | null;
}

// Why a request of a sign-in failed:
//   auth          the sign-in is no longer honoured, or waits for a person at the provider again
//   registration  the server refused Orbit Web itself: the installation's to fix, and no sign-in is lost for it
//   refused       the server refused this request
//   throttled     the server asks Orbit Web to wait (`retryAfterMs`)
//   unavailable   the request did not reach the server, or it failed on its side: it may be asked again
//   unknown       the request may have reached the server, and what it did is not known
export type OAuthProblem = "auth" | "registration" | "refused" | "throttled" | "unavailable" | "unknown";

export class OAuthError extends Error {
  constructor(
    readonly problem: OAuthProblem,
    // A short sentence for a person: never a token, a body or a header of what was sent or answered.
    message: string,
    readonly retryAfterMs: number | null = null,
    // The server's own error word (null: it gave none), and the numbers beside it (Microsoft's AADSTS…).
    readonly word: string | null = null,
    readonly codes: readonly number[] = [],
  ) {
    super(message);
    this.name = "OAuthError";
  }
}

// A PKCE verifier and its S256 challenge.
export async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = oauth.generateRandomCodeVerifier();
  return { verifier, challenge: await oauth.calculatePKCECodeChallenge(verifier) };
}

export const challengeOf = (verifier: string): Promise<string> => oauth.calculatePKCECodeChallenge(verifier);

export const asOf = (s: OAuthServer): oauth.AuthorizationServer => ({ issuer: s.issuer, authorization_endpoint: s.authorization, token_endpoint: s.token, ...(s.revocation === null ? {} : { revocation_endpoint: s.revocation }) });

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
export const wordOf = (v: unknown): string | null => (typeof v === "string" && WORD.test(v) ? v : null);
const codesOf = (body: unknown): number[] => {
  const said = typeof body === "object" && body !== null ? (body as { error_codes?: unknown }).error_codes : null;
  return Array.isArray(said) ? said.filter((n): n is number => Number.isSafeInteger(n) && (n as number) > 0).slice(0, 5) : [];
};
// The words for a sign-in that waits for a person at the provider again (a second factor, a consent, a sign-in -- what
// Microsoft's token endpoint says when the organization's policy asks for one), and for a provider that could not
// answer now (said as an error word in a 4xx answer by some providers, instead of a 5xx).
const AGAIN = new Set(["interaction_required", "consent_required", "login_required"]);
const NOT_NOW = new Set(["temporarily_unavailable", "server_error"]);

// The longest refresh token kept, in bytes: it is kept sealed, in a column of bounded length, and no provider issues one
// anywhere near it.
export const REFRESH_TOKEN_BYTES = 8192;

// A failed sign-in request, as a sentence of our own. `what`: the request, in a person's words; `registration`: what a
// person looks at when the provider refused Orbit Web itself.
export function oauthProblemOf(err: unknown, what: string, registration = "the installation's registration"): OAuthError {
  if (err instanceof OAuthError) return err;
  if (err instanceof EgressError) return err.sent ? new OAuthError("unknown", `${what}: the provider's answer did not arrive (${err.problem})`) : new OAuthError("unavailable", `${what}: the provider could not be reached (${err.problem})`);
  // An OAuth error the provider said (oauth4webapi reads one only from a 4xx answer).
  if (err instanceof oauth.ResponseBodyError) {
    const word = wordOf(err.error);
    const said = (problem: OAuthProblem, message: string): OAuthError => new OAuthError(problem, `${what}: ${message}`, null, word, codesOf(err.cause));
    if (word === "invalid_grant") return said("auth", "the provider no longer honours this sign-in (invalid_grant)");
    if (word !== null && AGAIN.has(word)) return said("auth", `the provider needs a person to sign in again (${word})`);
    if (word !== null && NOT_NOW.has(word)) return said("unavailable", `the provider is unavailable for now (${word})`);
    if (word === "invalid_client" || word === "unauthorized_client") return said("registration", `the provider refused Orbit Web's registration (${word}) -- ${registration}`);
    return said("refused", `the provider refused it (${word ?? err.status})`);
  }
  if (err instanceof oauth.WWWAuthenticateChallengeError) return new OAuthError("registration", `${what}: the provider asked for another sign-in of Orbit Web's own (${err.status})`);
  // An answer of a status the protocol has no body for: the provider asks Orbit Web to wait, or failed on its side.
  const answer = err instanceof oauth.OperationProcessingError && err.cause instanceof Response ? err.cause : null;
  if (answer?.status === 429) return new OAuthError("throttled", `${what}: the provider asks Orbit Web to wait (429)`, retryAfterMs(answer.headers.get("retry-after") ?? undefined));
  if (answer !== null && answer.status >= 500) return new OAuthError("unavailable", `${what}: the provider failed (${answer.status})`);
  return new OAuthError("unavailable", `${what}: the provider's answer was not one Orbit Web can use`);
}

const scopesOf = (scope: string | undefined): string[] | null => (scope === undefined ? null : scope.split(" ").filter((s) => s.length > 0 && s.length <= 200).slice(0, 30));

export function tokensOf(r: oauth.TokenEndpointResponse, now: number): OAuthTokens {
  const refreshToken = typeof r.refresh_token === "string" && r.refresh_token.length > 0 ? r.refresh_token : null;
  // Thrown as no answer at all (oauthProblemOf: "not one Orbit Web can use"), never with the token in its words.
  if (refreshToken !== null && Buffer.byteLength(refreshToken, "utf8") > REFRESH_TOKEN_BYTES) throw new Error("a refresh token longer than any a provider issues");
  return {
    accessToken: r.access_token,
    // An answer that does not say how long its token lasts is held for five minutes.
    expiresAt: now + Math.max(0, Math.min(r.expires_in ?? 300, 86_400)) * 1000,
    refreshToken,
    scopes: scopesOf(r.scope),
  };
}

export async function exchangeCode(http: HttpPort, s: OAuthServer, app: OAuthApp, o: { code: string; state: string; verifier: string; redirectUri: string }): Promise<OAuthTokens> {
  const as = asOf(s);
  const client: oauth.Client = { client_id: app.clientId };
  try {
    const params = oauth.validateAuthResponse(as, client, new URLSearchParams({ code: o.code, state: o.state }), o.state);
    const res = await oauth.authorizationCodeGrantRequest(as, client, app.authenticate, params, o.redirectUri, o.verifier, { [oauth.customFetch]: fetchOver(http) });
    return tokensOf(await oauth.processAuthorizationCodeResponse(as, client, res), Date.now());
  } catch (err) {
    throw oauthProblemOf(err, "Finishing the sign-in", app.registration);
  }
}

// `what`: whose sign-in is renewed, in a person's words.
export async function refreshTokens(http: HttpPort, s: OAuthServer, app: OAuthApp, refreshToken: string, what = "Renewing the sign-in"): Promise<OAuthTokens> {
  const as = asOf(s);
  const client: oauth.Client = { client_id: app.clientId };
  try {
    const res = await oauth.refreshTokenGrantRequest(as, client, app.authenticate, refreshToken, { [oauth.customFetch]: fetchOver(http) });
    return tokensOf(await oauth.processRefreshTokenResponse(as, client, res), Date.now());
  } catch (err) {
    throw oauthProblemOf(err, what, app.registration);
  }
}

export async function revokeToken(http: HttpPort, s: OAuthServer, app: OAuthApp, token: string): Promise<void> {
  const as = asOf(s);
  try {
    const res = await oauth.revocationRequest(as, { client_id: app.clientId }, app.authenticate, token, { [oauth.customFetch]: fetchOver(http) });
    await oauth.processRevocationResponse(res);
  } catch (err) {
    throw oauthProblemOf(err, "Ending the sign-in at the provider", app.registration);
  }
}
