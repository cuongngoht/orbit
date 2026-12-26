// SIGNING IN TO ORBIT WEB WITH MICROSOFT (0.9.0, ADR 0067 F9), through the installation's one app: for a person who allowed
// it for an account of theirs (external-identities.service.ts), and for nobody else. A stranger gets no account here, and is
// told the same whoever they are.
//
// Nothing is kept of somebody who has not signed in yet: what a sign-in is finished with -- its state, its PKCE verifier,
// when it runs out -- goes with their own browser, sealed, in a cookie no page can read and no other site can make it send.
// Both halves are counted against the address they come from.
import { HttpStatus, Inject, Injectable } from "@nestjs/common";
import { checkFinishMicrosoftSignIn, MICROSOFT_LIMITS, type StartedMicrosoftSignIn } from "@orbit-web/contracts";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { accepted, ApiError } from "../../common/errors.js";
import { PUBLIC_HTTPS } from "../../core/tokens.js";
import { AccountStore, ExternalIdentityStore, sha256, SYSTEM_ACCOUNT_ID, UserStore } from "../../infra/accounts/stores.js";
import type { HttpPort } from "../../infra/egress/https.js";
import { MicrosoftApps, type MicrosoftAppInUse } from "../../infra/microsoft/app-in-use.js";
import { finishSignIn, microsoftKeyOf, nonceOf, SIGN_IN_SCOPES, signInUrl, type MicrosoftIdentity } from "../../infra/microsoft/platform.js";
import { OAuthError, pkce } from "../../infra/oauth/oauth.js";
import { SecretBox, SecretBoxError, type SecretBinding } from "../../infra/security/secret-box.js";
import { AccountsService, type Issued } from "./accounts.service.js";
import { AuthHooks } from "./auth-hooks.js";
import type { ClientOf } from "./identity.service.js";
import { contextOf, systemContext } from "./principal.js";
import { ADDRESS_RULE, addressKey, LoginThrottle } from "./throttle.js";

export const MICROSOFT_COOKIE = "orbit_web_microsoft";
export const MICROSOFT_SIGN_IN_MS = MICROSOFT_LIMITS.signInMinutes * 60_000;

const KEPT: SecretBinding = { purpose: "auth.microsoft-sign-in", accountId: SYSTEM_ACCOUNT_ID, recordId: "browser" };

interface Kept {
  state: string;
  verifier: string;
  until: number;
}

const same = (a: string, b: string): boolean => timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)));
const startAgain = (why: string): ApiError => new ApiError(HttpStatus.CONFLICT, "sign_in_unknown", `${why}: start again.`);
const throttleKey = (client: ClientOf): string => `microsoft:${addressKey(client.address)}`;

function refusalOf(err: unknown): unknown {
  if (!(err instanceof OAuthError)) return err;
  const theirs = err.problem === "auth" || err.problem === "refused";
  return new ApiError(theirs ? HttpStatus.CONFLICT : HttpStatus.SERVICE_UNAVAILABLE, theirs ? "sign_in_refused" : "microsoft_unavailable", `${err.message}. Sign in with your password, or start again.`);
}

@Injectable()
export class MicrosoftSignIn {
  constructor(
    @Inject(MicrosoftApps) private readonly apps: MicrosoftApps,
    @Inject(PUBLIC_HTTPS) private readonly http: HttpPort,
    @Inject(SecretBox) private readonly box: SecretBox,
    @Inject(ExternalIdentityStore) private readonly identities: ExternalIdentityStore,
    @Inject(UserStore) private readonly users: UserStore,
    @Inject(AccountStore) private readonly accountStore: AccountStore,
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(LoginThrottle) private readonly throttle: LoginThrottle,
    @Inject(AuthHooks) private readonly hooks: AuthHooks,
  ) {}

  // Whether the sign-in page offers it: the app works, and somebody here allowed it.
  async offered(): Promise<boolean> {
    return (await this.apps.ready()) && (await this.identities.count()) > 0;
  }

  // Where the browser goes, and what it is given to keep until it is back.
  async start(client: ClientOf): Promise<StartedMicrosoftSignIn & { kept: string }> {
    await this.throttle.attempt([{ key: throttleKey(client), rule: ADDRESS_RULE }], new Date().toISOString());
    const app = await this.app();
    const state = `sign_in.${randomBytes(32).toString("base64url")}`;
    const { verifier, challenge } = await pkce();
    const until = Date.now() + MICROSOFT_SIGN_IN_MS;
    const kept: Kept = { state, verifier, until };
    const authorizationUrl = signInUrl(app.authority, app.clientId, { state, codeChallenge: challenge, nonce: nonceOf(verifier), redirectUri: app.redirectUri, scopes: SIGN_IN_SCOPES, loginHint: null });
    return { authorizationUrl, expiresAt: new Date(until).toISOString(), kept: this.box.seal(JSON.stringify(kept), KEPT) };
  }

  // What Microsoft sent back, with what this browser kept: a new session of whoever allowed that account.
  async finish(body: unknown, sealed: string | null, client: ClientOf): Promise<Issued> {
    const req = accepted(checkFinishMicrosoftSignIn(body));
    await this.throttle.attempt([{ key: throttleKey(client), rule: ADDRESS_RULE }], new Date().toISOString());
    const kept = this.opened(sealed);
    if (kept === null || !same(kept.state, req.state)) throw startAgain("This sign-in is not one this browser started");
    if (kept.until <= Date.now()) throw startAgain(`This sign-in ran out (one lasts ${MICROSOFT_LIMITS.signInMinutes} minutes)`);
    if (req.code === null) throw new ApiError(HttpStatus.CONFLICT, "sign_in_declined", `Microsoft did not finish the sign-in (${req.error}). Sign in with your password, or start again.`, { providerError: req.error });
    const app = await this.app();
    const { identity } = await finishSignIn(this.http, app.app, app.authority, { code: req.code, state: req.state, verifier: kept.verifier, redirectUri: app.redirectUri }).catch((err: unknown) => {
      throw refusalOf(err);
    });
    const issued = await this.issued(identity, client);
    await this.throttle.clear(throttleKey(client));
    return issued;
  }

  private async issued(who: MicrosoftIdentity, client: ClientOf): Promise<Issued> {
    const allowed = await this.identities.byKey(microsoftKeyOf(who));
    const user = allowed === null ? null : await this.users.get(allowed.userId);
    const account = user === null ? null : await this.accountStore.get(user.accountId);
    if (allowed === null || user === null || user.disabledAt !== null || account === null || account.status !== "active") {
      await this.hooks.identity(systemContext("sign-in", allowed?.accountId ?? null), { kind: "login_refused", cause: "identity_not_allowed" });
      throw new ApiError(HttpStatus.FORBIDDEN, "identity_not_allowed", `${who.username} does not sign anybody in to this Orbit Web. Sign in with your username and password; then you can allow it in Settings › Connections › Microsoft Teams.`);
    }
    await this.identities.used(allowed.id, who.username.slice(0, 320), new Date().toISOString());
    const issued = await this.accounts.issue(user, { previousToken: client.previousToken, userAgent: client.userAgent });
    await this.hooks.identity(contextOf(issued.owner), { kind: "way_in", did: "used", provider: "microsoft", label: who.username });
    return issued;
  }

  private opened(sealed: string | null): Kept | null {
    if (sealed === null) return null;
    try {
      return JSON.parse(this.box.open(sealed, KEPT)) as Kept;
    } catch (err) {
      if (err instanceof SecretBoxError || err instanceof SyntaxError) return null;
      throw err;
    }
  }

  private async app(): Promise<MicrosoftAppInUse> {
    const app = await this.apps.current().catch((err: unknown) => {
      throw refusalOf(err);
    });
    if (app === null) throw new ApiError(HttpStatus.SERVICE_UNAVAILABLE, "microsoft_unavailable", "Signing in with Microsoft is not set up here. Sign in with your password.");
    return app;
  }
}
