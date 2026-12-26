// THE MICROSOFT IDENTITY PLATFORM (0.9.0, ADR 0067 F9), as Orbit Web signs in there through the one app a person
// registered in Microsoft Entra for this installation: on a person's behalf always, by the authorization code flow with
// PKCE. Orbit Web proves itself with the app's certificate -- an assertion it signs for each request, good for five
// minutes and for that endpoint alone -- and never with a client secret.
//
//   WHO SIGNED IN is what Microsoft's ID token says: the directory (`tid`) and the person's object in it (`oid`). Neither
//   ever changes, and neither is an e-mail address: an address is only how a person is named on a page. The token comes
//   from Microsoft's own endpoint in the answer to this very request, and is held to the app, the directory's issuer, its
//   times and the nonce of the sign-in.
//   A PERSONAL MICROSOFT ACCOUNT has no Teams of an organization: refused.
//   THE APP IS PROVED by asking for a token of the app's own, which is thrown away: Microsoft gives one to an app whose id,
//   directory and certificate belong together, whatever it may do. Why it does not is told by the number it says
//   (AADSTS…), never by its sentence, which may say more than a page should.
import { createHash, type webcrypto } from "node:crypto";
import * as oauth from "oauth4webapi";
import type { HttpPort } from "../egress/https.js";
import { asOf, fetchOver, OAuthError, oauthProblemOf, tokensOf, type OAuthApp, type OAuthServer, type OAuthTokens } from "../oauth/oauth.js";

const LOGIN = "https://login.microsoftonline.com";
const GRAPH_SCOPE = "https://graph.microsoft.com/";
// Where personal Microsoft accounts live.
const PERSONAL = "9188040d-6c67-4c5b-b112-36a304b66dad";
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ASSERTION_SECONDS = 300;

// `tenant`: a directory's id, or whose accounts may sign in ("organizations", "common").
export const microsoftServer = (tenant: string): OAuthServer => ({
  issuer: `${LOGIN}/${tenant}/v2.0`,
  authorization: `${LOGIN}/${tenant}/oauth2/v2.0/authorize`,
  token: `${LOGIN}/${tenant}/oauth2/v2.0/token`,
  revocation: null,
});

// What a sign-in asks for: who the person is, and -- for what is read later without them -- that it lasts.
export const SIGN_IN_SCOPES = ["openid", "profile"] as const;
export const LASTING_SCOPES = [...SIGN_IN_SCOPES, "offline_access"] as const;

// ---- the app's certificate ----------------------------------------------------------------------------------------------

export type SigningKey = webcrypto.CryptoKey;

// A certificate's private key (PKCS#8, DER), for signing alone: it cannot be read back out of what this returns.
export const signingKeyOf = (privateKey: Buffer): Promise<SigningKey> => crypto.subtle.importKey("pkcs8", new Uint8Array(privateKey), { name: "RSA-PSS", hash: "SHA-256" }, false, ["sign"]);

// The app as Microsoft knows it: its id, and an assertion signed for each request by the key of the certificate that
// `digest` names.
export const byCertificate = (clientId: string, key: SigningKey, digest: string): OAuthApp => ({
  clientId,
  registration: "the Microsoft app or its certificate (Settings › Connections › Microsoft Teams)",
  authenticate: (as, client, body, headers) =>
    oauth.PrivateKeyJwt(key, {
      [oauth.modifyAssertion]: (header, payload) => {
        header.typ = "JWT";
        header["x5t#S256"] = digest;
        payload.aud = as.token_endpoint;
        payload.exp = (payload.iat as number) + ASSERTION_SECONDS;
      },
    })(as, client, body, headers),
});

// ---- a person's sign-in -------------------------------------------------------------------------------------------------

export interface MicrosoftIdentity {
  tenant: string;
  objectId: string;
  // How Microsoft names them on a page (usually an address), and their name.
  username: string;
  displayName: string | null;
}

// What two sign-ins are compared by, here and wherever a record names one: Microsoft's own ids, and nothing it shows.
export const microsoftKeyOf = (i: Pick<MicrosoftIdentity, "tenant" | "objectId">): string => `microsoft:${i.tenant}:${i.objectId}`;

export interface MicrosoftSignIn {
  identity: MicrosoftIdentity;
  tokens: OAuthTokens;
}

// The nonce of a sign-in, from its verifier: nothing more to keep, and nothing to guess it from.
export const nonceOf = (verifier: string): string => createHash("sha256").update("orbit-web/microsoft/nonce\0").update(verifier).digest("base64url");

// Where a person's browser goes to sign in. They choose the account there; Microsoft asks for their consent when it needs
// it (asking for it every time would stop the people whose administrator consented for them).
export function signInUrl(authority: string, clientId: string, o: { state: string; codeChallenge: string; nonce: string; redirectUri: string; scopes: readonly string[]; loginHint: string | null }): string {
  const url = new URL(microsoftServer(authority).authorization);
  url.search = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    response_mode: "query",
    redirect_uri: o.redirectUri,
    scope: o.scopes.join(" "),
    state: o.state,
    nonce: o.nonce,
    code_challenge: o.codeChallenge,
    code_challenge_method: "S256",
    prompt: "select_account",
    ...(o.loginHint === null ? {} : { login_hint: o.loginHint }),
  }).toString();
  return url.href;
}

// Where an administrator of an organization allows the app for everybody in it, once. They need no account here.
export function approvalUrl(authority: string, clientId: string, o: { state: string; redirectUri: string; scopes: readonly string[] }): string {
  const url = new URL(`${LOGIN}/${authority}/v2.0/adminconsent`);
  url.search = new URLSearchParams({ client_id: clientId, scope: o.scopes.join(" "), redirect_uri: o.redirectUri, state: o.state }).toString();
  return url.href;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const guid = (v: unknown): string | null => (typeof v === "string" && GUID.test(v.toLowerCase()) ? v.toLowerCase() : null);
const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim().length > 0 ? v.trim().slice(0, max) : null);

// The directory an answer's ID token says it is from. Read before the token is held to anything, and only to know which
// directory's issuer it must be: "organizations" is a door, and no directory of its own. A directory's own door lets in
// nobody but its people, so an answer from there is held to that directory whatever it says.
async function directoryOf(answer: Response): Promise<string | null> {
  try {
    const body: unknown = await answer.json();
    const token = isRecord(body) && typeof body.id_token === "string" ? body.id_token : "";
    const claims: unknown = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"));
    return isRecord(claims) ? guid(claims.tid) : null;
  } catch {
    return null;
  }
}

function identityOf(claims: oauth.IDToken | undefined, what: string): MicrosoftIdentity {
  const [tenant, objectId] = [guid(claims?.tid), guid(claims?.oid)];
  if (tenant === null || objectId === null) throw new OAuthError("refused", `${what}: Microsoft did not say who signed in`);
  if (tenant === PERSONAL) throw new OAuthError("refused", `${what}: a personal Microsoft account cannot be used here -- sign in with a work or school account`);
  const displayName = text(claims?.name, 200);
  return { tenant, objectId, username: text(claims?.preferred_username, 320) ?? displayName ?? objectId, displayName };
}

// The code Microsoft sent back, exchanged for the sign-in's tokens, and who signed in. `authority`: the door it was
// started at.
export async function finishSignIn(http: HttpPort, app: OAuthApp, authority: string, o: { code: string; state: string; verifier: string; redirectUri: string }): Promise<MicrosoftSignIn> {
  const what = "Finishing the sign-in";
  const as = asOf(microsoftServer(authority));
  const client: oauth.Client = { client_id: app.clientId };
  try {
    const params = oauth.validateAuthResponse(as, client, new URLSearchParams({ code: o.code, state: o.state }), o.state);
    const res = await oauth.authorizationCodeGrantRequest(as, client, app.authenticate, params, o.redirectUri, o.verifier, { [oauth.customFetch]: fetchOver(http) });
    const from = GUID.test(authority) ? null : await directoryOf(res.clone());
    const issuer = from === null ? as.issuer : microsoftServer(from).issuer;
    const done = await oauth.processAuthorizationCodeResponse({ ...as, issuer }, client, res, { expectedNonce: nonceOf(o.verifier), requireIdToken: true });
    return { identity: identityOf(oauth.getValidatedIdTokenClaims(done), what), tokens: tokensOf(done, Date.now()) };
  } catch (err) {
    throw oauthProblemOf(err, what, app.registration);
  }
}

// A sign-in renewed at its person's own directory, for the scopes it is used for. A refresh token is Microsoft's for one
// person and one app, so who they are cannot change; what it says of them -- their name may have -- comes with it (null:
// it said nothing).
export async function renewSignIn(http: HttpPort, app: OAuthApp, tenant: string, refreshToken: string, scopes: readonly string[]): Promise<{ identity: MicrosoftIdentity | null; tokens: OAuthTokens }> {
  const what = "Renewing the Microsoft sign-in";
  const as = asOf(microsoftServer(tenant));
  const client: oauth.Client = { client_id: app.clientId };
  try {
    const res = await oauth.refreshTokenGrantRequest(as, client, app.authenticate, refreshToken, { [oauth.customFetch]: fetchOver(http), additionalParameters: { scope: scopes.join(" ") } });
    const done = await oauth.processRefreshTokenResponse(as, client, res);
    const claims = oauth.getValidatedIdTokenClaims(done);
    return { identity: claims === undefined ? null : identityOf(claims, what), tokens: tokensOf(done, Date.now()) };
  } catch (err) {
    throw oauthProblemOf(err, what, app.registration);
  }
}

// ---- the app itself -----------------------------------------------------------------------------------------------------

export interface AppRefusal {
  code: string;
  message: string;
}

// What Microsoft's numbers mean for a person who is setting the app up.
const REFUSALS: ReadonlyMap<number, AppRefusal> = new Map([
  [700016, { code: "app_unknown", message: "Microsoft knows no app with this Application (client) ID in this directory. Compare both IDs with the app's Overview page." }],
  [90002, { code: "tenant_unknown", message: "Microsoft knows no directory with this Directory (tenant) ID. Compare it with the app's Overview page." }],
  [900023, { code: "tenant_unknown", message: "Microsoft knows no directory with this Directory (tenant) ID. Compare it with the app's Overview page." }],
  [700027, { code: "certificate_missing", message: "The app does not have this certificate yet. Upload the file under Certificates & secrets › Certificates, wait a minute, and check again." }],
  [700024, { code: "clock_differs", message: "This server's clock and Microsoft's differ by minutes. Set the server's clock, and check again." }],
  [7000229, { code: "app_not_in_tenant", message: "The app was not registered in this directory. Compare the Directory (tenant) ID with the app's Overview page." }],
  [7000112, { code: "app_disabled", message: "The app is switched off in Microsoft Entra: an administrator of the directory switches it on under Enterprise applications." }],
]);

export function appRefusalOf(err: OAuthError): AppRefusal {
  for (const n of err.codes) if (REFUSALS.has(n)) return REFUSALS.get(n) as AppRefusal;
  const [n] = err.codes;
  if (err.problem === "registration" || err.problem === "refused" || err.problem === "auth") return { code: "refused", message: `Microsoft refused the app${n === undefined ? "" : ` (AADSTS${n})`}.` };
  return { code: "unavailable", message: "Microsoft could not be asked now. Try again in a moment." };
}

// Whether the app, its directory and its certificate belong together: refused (OAuthError) when they do not.
export async function proveApp(http: HttpPort, app: OAuthApp, tenant: string): Promise<void> {
  const as = asOf(microsoftServer(tenant));
  const client: oauth.Client = { client_id: app.clientId };
  try {
    const res = await oauth.clientCredentialsGrantRequest(as, client, app.authenticate, { scope: `${GRAPH_SCOPE}.default` }, { [oauth.customFetch]: fetchOver(http) });
    await oauth.processClientCredentialsResponse(as, client, res);
  } catch (err) {
    throw oauthProblemOf(err, "Checking the Microsoft app", app.registration);
  }
}
