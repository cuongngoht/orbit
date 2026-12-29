// MICROSOFT FOR TESTS, as Orbit Web asks it over HTTPS: Microsoft Entra's directories, the people in them, the app a person
// registered there with the certificates they uploaded, and the sign-ins those people gave it. It holds Orbit Web to what
// Microsoft does: every request to a token endpoint must carry an assertion signed by the key of a certificate the app has
// -- checked here with the uploaded file and nothing else -- for that very endpoint, once, and within its times; a code is
// good once, for the address and the verifier it was asked with; a refresh token is one person's, for one app. A token is
// good for all its person ever allowed that app, and says so: more than was asked for this time, as Microsoft's are.
//
// A person's part -- choosing the account at Microsoft's page, declining, an administrator allowing the app -- is a method
// here that takes the address Orbit Web sent the browser to, and gives back what the browser returns with.
import assert from "node:assert/strict";
import { constants, createHash, randomBytes, randomUUID, verify, X509Certificate } from "node:crypto";
import type { HttpAnswer, HttpPort } from "../infra/egress/https.js";
import { EgressError } from "../infra/egress/pinned-request.js";
import { FakeProvider, type Asked, type Told } from "./fake-provider.js";

const LOGIN = "login.microsoftonline.com";
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const OPEN_ID = ["openid", "profile", "offline_access"];

export interface MicrosoftDirectory {
  id: string;
  name: string;
  // An ordinary person cannot allow an app to read anything: an administrator allows it for everybody.
  asksAnAdministrator: boolean;
  // The apps an administrator allowed, by client id.
  allowed: Set<string>;
}

export interface MicrosoftPerson {
  objectId: string;
  directory: MicrosoftDirectory;
  username: string;
  name: string | null;
}

export interface EntraApp {
  clientId: string;
  directory: MicrosoftDirectory;
  // Whether people of other directories may sign in through it.
  severalOrganizations: boolean;
  redirects: Set<string>;
  certificates: X509Certificate[];
  disabled: boolean;
}

// What the browser comes back with.
export type Returned = { state: string; code: string } | { state: string; error: string };

interface Code {
  app: EntraApp;
  person: MicrosoftPerson;
  scopes: string[];
  redirectUri: string;
  challenge: string;
  nonce: string;
}

interface Grant {
  app: EntraApp;
  person: MicrosoftPerson;
  scopes: string[];
}

export interface Granted extends Grant {
  token: string;
  expiresAt: number;
}

type Json = Record<string, unknown>;

const part = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString("base64url");
const read = (v: string | undefined): Json => {
  try {
    return JSON.parse(Buffer.from(v ?? "", "base64url").toString("utf8")) as Json;
  } catch {
    return {};
  }
};
const seconds = (): number => Math.floor(Date.now() / 1000);

// As Microsoft says no: its error word, and its own number beside it.
const refusal = (status: number, error: string, n: number, why: string): Told => ({
  status,
  body: { error, error_description: `AADSTS${n}: ${why} Trace ID: ${randomUUID()}`, error_codes: [n], timestamp: new Date().toISOString(), trace_id: randomUUID(), correlation_id: randomUUID() },
});

export class FakeMicrosoft extends FakeProvider {
  readonly directories = new Map<string, MicrosoftDirectory>();
  readonly apps = new Map<string, EntraApp>();
  // Everything Microsoft gave that nobody but Orbit Web may hold (a test asserts that none is found anywhere else).
  readonly secrets: string[] = [];
  // The refresh tokens that were used, in order.
  readonly renewed: string[] = [];
  private readonly codes = new Map<string, Code>();
  private readonly refreshTokens = new Map<string, Grant>();
  private readonly accessTokens = new Map<string, Granted>();
  private readonly assertions = new Set<string>();
  // What each person allowed each app, over every sign-in.
  private readonly consents = new Map<string, Set<string>>();
  private serial = 0;

  // The way out Orbit Web is given in place of the public internet.
  readonly http: HttpPort = async (r): Promise<HttpAnswer> => {
    const headers = new Map(Object.entries(r.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    const a: Asked = { who: null, method: r.method, url: new URL(r.url), headers, body: r.body };
    await this.prepared(a);
    const told = await this.exchange(a);
    if (told === null) {
      const arrived = !this.dropped(a);
      throw new EgressError(arrived ? "cut_off" : "unreachable", arrived ? "the answer never came" : "nobody was there", arrived, { host: a.url.host, port: 443, address: null, code: null });
    }
    const body = told.body === undefined ? Buffer.alloc(0) : Buffer.isBuffer(told.body) ? told.body : Buffer.from(typeof told.body === "string" ? told.body : JSON.stringify(told.body));
    return { status: told.status, headers: { "content-type": "application/json; charset=utf-8", ...told.headers }, body };
  };

  // What Microsoft does itself before it answers this (fake-teams.ts).
  protected prepared(_: Asked): Promise<void> {
    return Promise.resolve();
  }

  // ---- what people did in Microsoft Entra -------------------------------------------------------------------------------

  directory(name: string, o: { id?: string; asksAnAdministrator?: boolean } = {}): MicrosoftDirectory {
    const d: MicrosoftDirectory = { id: o.id ?? randomUUID(), name, asksAnAdministrator: o.asksAnAdministrator ?? false, allowed: new Set() };
    this.directories.set(d.id, d);
    return d;
  }

  person(directory: MicrosoftDirectory, username: string, name: string | null = null): MicrosoftPerson {
    return { objectId: randomUUID(), directory, username, name };
  }

  register(directory: MicrosoftDirectory, redirect: string, o: { severalOrganizations?: boolean } = {}): EntraApp {
    const app: EntraApp = { clientId: randomUUID(), directory, severalOrganizations: o.severalOrganizations ?? true, redirects: new Set([redirect]), certificates: [], disabled: false };
    this.apps.set(app.clientId, app);
    return app;
  }

  // The file a person downloaded from Orbit Web, uploaded under Certificates & secrets.
  upload(app: EntraApp, file: Buffer): X509Certificate {
    const c = new X509Certificate(file);
    app.certificates.push(c);
    return c;
  }

  // Every sign-in this person gave ends (their administrator revoked them).
  revoke(person: MicrosoftPerson): void {
    for (const [token, g] of this.refreshTokens) if (g.person === person) this.refreshTokens.delete(token);
    for (const [token, g] of this.accessTokens) if (g.person === person) this.accessTokens.delete(token);
  }

  // This person took back at Microsoft all they had allowed the apps: their sign-ins end, and an app is let do nothing until
  // they allow it again.
  withdraw(person: MicrosoftPerson): void {
    this.revoke(person);
    for (const app of this.apps.values()) this.consentOf(app, person).clear();
  }

  // Whose token this is, and what it may do (null: Microsoft gave no such token, or it is over).
  granted(token: string): Granted | null {
    const g = this.accessTokens.get(token) ?? null;
    return g !== null && g.expiresAt > Date.now() ? g : null;
  }

  // ---- what a person does in their browser ------------------------------------------------------------------------------

  // Signs in where Orbit Web sent the browser. `grants`: only these of what was asked.
  signIn(authorizationUrl: string, person: MicrosoftPerson, o: { decline?: boolean; grants?: string[] } = {}): Returned {
    const url = new URL(authorizationUrl);
    const said = (name: string): string => url.searchParams.get(name) ?? "";
    const [, tenant] = url.pathname.split("/");
    assert.equal(`${url.protocol}//${url.host}`, `https://${LOGIN}`);
    assert.equal(url.pathname, `/${tenant}/oauth2/v2.0/authorize`);
    const app = this.apps.get(said("client_id"));
    assert.ok(app !== undefined, "Microsoft's page: AADSTS700016, no such app");
    assert.ok(app.redirects.has(said("redirect_uri")), `Microsoft's page: AADSTS50011, ${said("redirect_uri")} is not one of the app's`);
    assert.deepEqual([said("response_type"), said("response_mode"), said("code_challenge_method")], ["code", "query", "S256"]);
    const scopes = said("scope").split(" ");
    assert.ok(said("state").length >= 32 && said("code_challenge").length === 43, "a state and a challenge");
    assert.ok(!scopes.includes("openid") || said("nonce").length >= 32, "a nonce, where who signs in is asked");
    assert.notEqual(said("prompt"), "consent", "asking for a consent stops the people whose administrator consented for them");
    const theirs = GUID.test(tenant ?? "") ? tenant === person.directory.id : app.severalOrganizations || app.directory === person.directory;
    assert.ok(theirs, "Microsoft's page: AADSTS50020, this account is not of an organization the app is for");
    const state = said("state");
    const reads = scopes.some((s) => !OPEN_ID.includes(s));
    if (o.decline === true || (reads && person.directory.asksAnAdministrator && !person.directory.allowed.has(app.clientId))) return { state, error: "access_denied" };
    const code = this.secret("code");
    this.codes.set(code, { app, person, scopes: scopes.filter((s) => o.grants === undefined || o.grants.includes(s)), redirectUri: said("redirect_uri"), challenge: said("code_challenge"), nonce: said("nonce") });
    return { state, code };
  }

  // An administrator of that directory opens the link they were sent, and allows the app. What their browser returns with.
  approve(approvalUrl: string, directory: MicrosoftDirectory): URLSearchParams {
    const url = new URL(approvalUrl);
    assert.match(`${url.host}${url.pathname}`, /^login\.microsoftonline\.com\/[^/]+\/v2\.0\/adminconsent$/);
    const app = this.apps.get(url.searchParams.get("client_id") ?? "");
    assert.ok(app !== undefined && app.redirects.has(url.searchParams.get("redirect_uri") ?? ""), "Microsoft's page: the app or its address is not known");
    directory.allowed.add(app.clientId);
    return new URLSearchParams({ admin_consent: "True", tenant: directory.id, scope: url.searchParams.get("scope") ?? "", state: url.searchParams.get("state") ?? "" });
  }

  // ---- the token endpoint -----------------------------------------------------------------------------------------------

  protected answer(a: Asked): Told {
    const token = /^\/([^/]+)\/oauth2\/v2\.0\/token$/.exec(a.url.pathname);
    if (a.url.host === LOGIN && a.method === "POST" && token !== null) return this.token(a, token[1] as string);
    assert.equal(a.url.host, "graph.microsoft.com", `Microsoft was asked something this fake does not know: ${a.method} ${a.url.href}`);
    return this.graph(a);
  }

  // Microsoft Graph, by the token a request carries.
  private graph(a: Asked): Told {
    const g = this.granted((a.headers.get("authorization") ?? "").replace(/^Bearer /, ""));
    if (g === null) return { status: 401, body: { error: { code: "InvalidAuthenticationToken", message: "Access token has expired or is not yet valid." } } };
    if (a.method === "GET" && a.url.pathname === "/v1.0/me") return this.allowed(g, "User.Read", () => ({ id: g.person.objectId, displayName: g.person.name, mail: g.person.username, userPrincipalName: g.person.username }));
    return this.other(a, g);
  }

  protected allowed(g: Granted, scope: string, body: () => unknown): Told {
    return g.scopes.includes(scope) ? { status: 200, body: body() } : { status: 403, body: { error: { code: "ErrorAccessDenied", message: "Access is denied. Check credentials and try again." } } };
  }

  // What else Graph is asked (fake-teams.ts).
  protected other(a: Asked, _: Granted): Told {
    throw new Error(`Microsoft was asked something this fake does not know: ${a.method} ${a.url.href}`);
  }

  // Its questions are all asked with POST.
  protected override readsWithPost(a: Asked): boolean {
    return a.url.host === LOGIN;
  }

  private token(a: Asked, tenant: string): Told {
    const form = new URLSearchParams(String(a.body ?? ""));
    if (GUID.test(tenant) && !this.directories.has(tenant)) return refusal(400, "invalid_request", 90002, `Tenant '${tenant}' not found.`);
    const app = this.apps.get(form.get("client_id") ?? "");
    if (app === undefined) return refusal(400, "unauthorized_client", 700016, `Application with identifier '${form.get("client_id")}' was not found in the directory '${tenant}'.`);
    const why = this.unproved(app, form, `https://${LOGIN}${a.url.pathname}`);
    if (why !== null) return why;
    const kind = form.get("grant_type");
    if (kind === "client_credentials") return this.ofItsOwn(app, tenant);
    if (kind === "authorization_code") return this.exchanged(app, form);
    if (kind === "refresh_token") return this.renewal(app, form, tenant);
    return refusal(400, "unsupported_grant_type", 70003, "The app requested an unsupported grant type.");
  }

  // The app proves itself with an assertion one of its certificates signed.
  private unproved(app: EntraApp, form: URLSearchParams, endpoint: string): Told | null {
    if (app.disabled) return refusal(401, "invalid_client", 7000112, `Application '${app.clientId}' is disabled.`);
    assert.equal(form.get("client_secret"), null, "a client secret was sent to Microsoft");
    assert.equal(form.get("client_assertion_type"), "urn:ietf:params:oauth:client-assertion-type:jwt-bearer");
    const [h, p, s] = (form.get("client_assertion") ?? "").split(".");
    const [header, claims] = [read(h), read(p)];
    const digestOf = (c: X509Certificate): string => createHash("sha256").update(c.raw).digest("base64url");
    const certificate = app.certificates.find((c) => digestOf(c) === header["x5t#S256"]);
    if (certificate === undefined) return refusal(401, "invalid_client", 700027, "The certificate with identifier used to sign the client assertion is not registered on application.");
    const now = this.now().getTime();
    if (now < Date.parse(certificate.validFrom) || now > Date.parse(certificate.validTo)) return refusal(401, "invalid_client", 700027, "The certificate used to sign the client assertion has expired.");
    const signed = header.alg === "PS256" && header.typ === "JWT" && verify("sha256", Buffer.from(`${h}.${p}`), { key: certificate.publicKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }, Buffer.from(s ?? "", "base64url"));
    if (!signed) return refusal(401, "invalid_client", 700027, "The signature of the client assertion is invalid.");
    const [aud, iss, sub, exp, jti] = [claims.aud, claims.iss, claims.sub, claims.exp, claims.jti];
    if (typeof exp !== "number" || exp < seconds() || exp > seconds() + 24 * 3600) return refusal(401, "invalid_client", 700024, "Client assertion is not within its valid time range.");
    assert.deepEqual([aud, iss, sub], [endpoint, app.clientId, app.clientId], "the assertion is for that endpoint, and of that app");
    assert.ok(typeof jti === "string" && !this.assertions.has(jti), "an assertion was used twice");
    this.assertions.add(jti);
    return null;
  }

  private ofItsOwn(app: EntraApp, tenant: string): Told {
    if (tenant !== app.directory.id) return refusal(401, "invalid_client", 7000229, `The client application ${app.clientId} is missing service principal in the tenant ${tenant}.`);
    return { status: 200, body: { token_type: "Bearer", expires_in: 3599, ext_expires_in: 3599, access_token: this.secret("app") } };
  }

  private exchanged(app: EntraApp, form: URLSearchParams): Told {
    const code = form.get("code") ?? "";
    const kept = this.codes.get(code);
    this.codes.delete(code);
    const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
    if (kept === undefined || kept.app !== app) return refusal(400, "invalid_grant", 54005, "OAuth2 Authorization code was already redeemed.");
    if (kept.redirectUri !== form.get("redirect_uri")) return refusal(400, "invalid_grant", 50011, "The redirect URI does not match the one the code was asked with.");
    if (kept.challenge !== challenge) return refusal(400, "invalid_grant", 501481, "The Code_Verifier does not match the code_challenge supplied in the authorization request.");
    return this.given({ app, person: kept.person, scopes: kept.scopes }, kept.scopes, kept.nonce);
  }

  private renewal(app: EntraApp, form: URLSearchParams, tenant: string): Told {
    const token = form.get("refresh_token") ?? "";
    const kept = this.refreshTokens.get(token);
    if (kept === undefined || kept.app !== app) return refusal(400, "invalid_grant", 50173, "The provided grant has expired due to it being revoked, a fresh auth token is needed.");
    if (GUID.test(tenant) && tenant !== kept.person.directory.id) return refusal(400, "invalid_grant", 50020, "User account does not exist in tenant.");
    const asked = (form.get("scope") ?? "").split(" ").filter((s) => s !== "");
    const allowed = this.consentOf(app, kept.person);
    if (asked.some((s) => !OPEN_ID.includes(s) && !allowed.has(s))) return refusal(400, "invalid_grant", 65001, "The user or administrator has not consented to use the application.");
    this.renewed.push(token);
    return this.given(kept, asked.length === 0 ? kept.scopes : asked, null);
  }

  // Tokens of a person's sign-in. A refresh token that was used stays good, as Microsoft's do; another comes with each answer.
  private given(g: Grant, scopes: string[], nonce: string | null): Told {
    const allowed = this.consentOf(g.app, g.person);
    for (const s of scopes) if (!OPEN_ID.includes(s)) allowed.add(s);
    const good = [...scopes.filter((s) => OPEN_ID.includes(s)), ...allowed];
    const access = this.secret("access");
    this.accessTokens.set(access, { ...g, scopes: good, token: access, expiresAt: Date.now() + 3_599_000 });
    const lasting = scopes.includes("offline_access");
    const refresh = lasting ? this.secret("refresh") : null;
    if (refresh !== null) this.refreshTokens.set(refresh, g);
    const { person, app } = g;
    const claims = {
      aud: app.clientId,
      iss: `https://${LOGIN}/${person.directory.id}/v2.0`,
      iat: seconds() - 1,
      nbf: seconds() - 1,
      exp: seconds() + 3600,
      sub: createHash("sha256").update(`${app.clientId}/${person.objectId}`).digest("base64url"),
      tid: person.directory.id,
      oid: person.objectId,
      preferred_username: person.username,
      ...(person.name === null ? {} : { name: person.name }),
      ...(nonce === null ? {} : { nonce }),
      ver: "2.0",
    };
    const idToken = `${part({ typ: "JWT", alg: "RS256", kid: "microsoft-1" })}.${part(claims)}.${randomBytes(64).toString("base64url")}`;
    return {
      status: 200,
      body: {
        token_type: "Bearer",
        // Microsoft names what the token is good for, and never `offline_access` among it.
        scope: good.filter((s) => s !== "offline_access").join(" "),
        expires_in: 3599,
        ext_expires_in: 3599,
        access_token: access,
        ...(refresh === null ? {} : { refresh_token: refresh }),
        ...(scopes.includes("openid") ? { id_token: idToken } : {}),
      },
    };
  }

  private consentOf(app: EntraApp, person: MicrosoftPerson): Set<string> {
    const key = `${app.clientId}/${person.objectId}`;
    const known = this.consents.get(key) ?? new Set<string>();
    this.consents.set(key, known);
    return known;
  }

  private secret(kind: string): string {
    this.serial += 1;
    const s = `ms-${kind}-${this.serial}-${randomBytes(24).toString("base64url")}`;
    this.secrets.push(s);
    return s;
  }
}
