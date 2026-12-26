// A PERSON ADDS ONE OF THEIR TEAMS ACCOUNTS, OR SIGNS IN TO IT AGAIN (0.9.0, ADR 0067 F9; Settings › Connections). They sign
// in at Microsoft in their own browser, through the installation's one app: the authorization code flow with PKCE (S256), a
// state of 256 random bits kept only as a digest, the verifier kept only sealed, both for a few minutes and finished once, by
// the browser session that started it. An address typed beforehand is only suggested to Microsoft: who signed in is what
// Microsoft says.
//
//   ONE PERSON, ONE CONNECTION. The same person at Microsoft goes on where their connection was. A sign-in again that turns
//   out to be somebody else's is refused, and nothing of it is kept: what two identities were sent never mixes.
//   ANOTHER ACCOUNT is added beside the ones there are: each has its own sign-in, its own reads and its own end.
//   ONLY WHAT READS IS KEPT. A sign-in that does not last, or that was not allowed to read chats, is refused.
//
// Only a person does this, decided by the account's policy when the sign-in starts AND again when it is kept. Microsoft is
// asked outside any transaction.
import { Inject, Injectable } from "@nestjs/common";
import { checkFinishMicrosoftSignIn, checkStartMicrosoftSignIn, isWorkforceId, MICROSOFT_LIMITS, type StartedMicrosoftSignIn, type TodayConnectionView } from "@orbit-web/contracts";
import { randomBytes, randomUUID } from "node:crypto";
import { accepted } from "../../../common/errors.js";
import { PUBLIC_HTTPS } from "../../../core/tokens.js";
import type { HttpPort } from "../../../infra/egress/https.js";
import { MicrosoftApps, type MicrosoftAppInUse } from "../../../infra/microsoft/app-in-use.js";
import { finishSignIn, microsoftKeyOf, nonceOf, signInUrl, type MicrosoftIdentity } from "../../../infra/microsoft/platform.js";
import { CHAT_READ, isGranted, TEAMS_ACCOUNT_SCOPES } from "../../../infra/microsoft/scopes.js";
import { OAuthError, pkce, type OAuthTokens } from "../../../infra/oauth/oauth.js";
import { SecretBox, SecretBoxError } from "../../../infra/security/secret-box.js";
import type { Owner } from "../../../modules/auth/principal.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, DomainError, limited, missing } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { TodayConnectionRepository, type NewSignIn, type TodayConnection } from "../infrastructure/connections.repository.js";
import { refreshTokenBinding, verifierBinding } from "../infrastructure/sealing.js";
import { stateDigestOf, TeamsSignInRepository, type TeamsSignIn } from "../infrastructure/teams-sign-ins.repository.js";
import { ConnectionAccess } from "./connection-access.js";
import type { ProviderIdentity } from "./provider.port.js";
import { TeamsAccess } from "./teams-access.js";

const TEAMS = "microsoft_teams" as const;
const RESOURCE = `today:connection:${TEAMS}`;
const NOTHING = "Nothing was changed: start again.";

const who = (i: ProviderIdentity): string => (i.displayName === null || i.displayName === i.login ? i.login : `${i.displayName} (${i.login})`);
const identityOf = (i: MicrosoftIdentity): ProviderIdentity => ({ key: microsoftKeyOf(i), login: i.username, displayName: i.displayName, tenant: i.tenant, canWrite: false });
const tooMany = (): DomainError => conflictWith("account_limit", `Orbit Web keeps at most ${MICROSOFT_LIMITS.accounts} Teams accounts for you: remove one you no longer need first.`);

// Microsoft's refusal while a sign-in finishes, as the person who signs in is told it.
function refusalOf(err: unknown): unknown {
  if (!(err instanceof OAuthError)) return err;
  if (err.problem === "throttled") return limited("provider_throttled", `${err.message}: try again in a moment.`, err.retryAfterMs === null ? null : Math.max(1, Math.ceil(err.retryAfterMs / 1000)));
  if (err.problem === "registration" || err.problem === "unavailable" || err.problem === "unknown") return new DomainError("unavailable", "provider_unavailable", `${err.message}. ${NOTHING}`);
  return conflictWith("sign_in_refused", `${err.message}. ${NOTHING}`);
}

@Injectable()
export class TeamsSignInService {
  constructor(
    @Inject(MicrosoftApps) private readonly apps: MicrosoftApps,
    @Inject(PUBLIC_HTTPS) private readonly http: HttpPort,
    @Inject(SecretBox) private readonly box: SecretBox,
    @Inject(TodayConnectionRepository) private readonly connections: TodayConnectionRepository,
    @Inject(TeamsSignInRepository) private readonly signIns: TeamsSignInRepository,
    @Inject(TeamsAccess) private readonly teams: TeamsAccess,
    @Inject(ConnectionAccess) private readonly access: ConnectionAccess,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
  ) {}

  // Where the person's browser goes. The state goes to that browser alone.
  async start(actor: Actor, body: unknown): Promise<StartedMicrosoftSignIn> {
    assertPerson(actor, "signs in at Microsoft");
    const req = accepted(checkStartMicrosoftSignIn(body));
    const app = await this.app();
    const orbitId = actor.command.orbitId;
    const id = randomUUID();
    const state = `teams.${randomBytes(32).toString("base64url")}`;
    const { verifier, challenge } = await pkce();
    const createdAt = new Date().toISOString();
    const expiresAt = new Date(Date.parse(createdAt) + MICROSOFT_LIMITS.signInMinutes * 60_000).toISOString();
    const loginHint = await this.governance.command(actor, "today.sign_in.start", id, async () => {
      await this.governance.holdChain(actor);
      await this.governance.authorize(actor, "today.source.manage", RESOURCE, { target: TEAMS });
      const again = req.connectionId === null ? null : await this.theirs(orbitId, req.connectionId);
      if (again === null && (await this.accounts(orbitId)).length >= MICROSOFT_LIMITS.accounts) throw tooMany();
      if ((await this.signIns.open(orbitId, createdAt)) >= MICROSOFT_LIMITS.openSignIns) {
        throw limited("sign_in_limit", `At most ${MICROSOFT_LIMITS.openSignIns} sign-ins at Microsoft may be under way at once: finish one, or wait until one runs out.`, MICROSOFT_LIMITS.signInMinutes * 60);
      }
      const verifierSealed = this.box.seal(verifier, verifierBinding(orbitId, id));
      await this.signIns.insert(orbitId, { id, connectionId: req.connectionId, sessionId: (actor.owner as Owner).sessionId, stateDigest: stateDigestOf(state), verifierSealed, createdBy: actor.command.actor, createdAt, expiresAt });
      await this.governance.recorded(actor, "today.sign_in.start", "today_sign_in", id, 1, `${TEAMS}${again === null ? "" : `, again as ${again.view.login}`}`);
      return again?.view.login ?? req.loginHint;
    });
    const authorizationUrl = signInUrl(app.authority, app.clientId, { state, codeChallenge: challenge, nonce: nonceOf(verifier), redirectUri: app.redirectUri, scopes: TEAMS_ACCOUNT_SCOPES, loginHint });
    return { authorizationUrl, expiresAt };
  }

  // What Microsoft sent back, handed on by Orbit Web's own page: the account as it is connected now.
  async finish(actor: Actor, body: unknown): Promise<TodayConnectionView> {
    assertPerson(actor, "signs in at Microsoft");
    const req = accepted(checkFinishMicrosoftSignIn(body));
    const orbitId = actor.command.orbitId;
    const signIn = await this.signIns.take(orbitId, (actor.owner as Owner).sessionId, stateDigestOf(req.state));
    if (signIn === null) throw conflictWith("sign_in_unknown", "This sign-in is not one this browser started, or it was finished already: start again.");
    if (Date.parse(signIn.expiresAt) <= Date.now()) throw conflictWith("sign_in_expired", `This sign-in ran out (one lasts ${MICROSOFT_LIMITS.signInMinutes} minutes): start again.`);
    if (req.code === null) {
      const why = req.error === "access_denied" ? "it was declined, or your organization wants an administrator to allow Orbit Web first. Send them the approval link, then add the account again" : "start again";
      throw conflictWith("sign_in_declined", `Microsoft did not finish the sign-in (${req.error}): ${why}. Nothing was changed.`, { providerError: req.error });
    }
    const app = await this.app();
    const { identity, tokens, refresh } = await this.signedIn(app, { code: req.code, state: req.state, verifier: this.verifierOf(orbitId, signIn), redirectUri: app.redirectUri });
    const profile = randomUUID();
    const { id, replaced } = await this.keep(actor, signIn.connectionId, identity, (connectionId) => ({ profile, sealed: { client: app.clientId, scopes: [CHAT_READ], refresh: this.box.seal(refresh, refreshTokenBinding(orbitId, connectionId)) } }));
    if (replaced !== null) this.access.forget(TEAMS, orbitId, replaced);
    this.teams.remember(profile, tokens);
    return ((await this.connections.get(orbitId, id)) as TodayConnection).view;
  }

  // ---- inside -----------------------------------------------------------------------------------------------------------

  private async app(): Promise<MicrosoftAppInUse> {
    const app = await this.apps.current().catch((err: unknown) => {
      throw refusalOf(err);
    });
    if (app === null) throw new DomainError("unavailable", "microsoft_app_missing", "Orbit Web has no working Microsoft app yet: whoever set it up enters one in Settings › Connections › Microsoft Teams.");
    return app;
  }

  private verifierOf(orbitId: string, signIn: TeamsSignIn): string {
    try {
      return this.box.open(signIn.verifierSealed, verifierBinding(orbitId, signIn.id));
    } catch (err) {
      if (err instanceof SecretBoxError) throw conflictWith("sign_in_unknown", "This sign-in can no longer be finished: start again.");
      throw err;
    }
  }

  // Who signed in, and the lasting sign-in they gave: one that reads what they are sent.
  private async signedIn(app: MicrosoftAppInUse, o: { code: string; state: string; verifier: string; redirectUri: string }): Promise<{ identity: ProviderIdentity; tokens: OAuthTokens; refresh: string }> {
    const { identity, tokens } = await finishSignIn(this.http, app.app, app.authority, o).catch((err: unknown) => {
      throw refusalOf(err);
    });
    if (tokens.refreshToken === null) throw conflictWith("sign_in_not_lasting", `Microsoft gave no lasting sign-in for this account, so Orbit Web could not keep it. ${NOTHING}`);
    if (tokens.scopes !== null && !isGranted(tokens.scopes, CHAT_READ)) throw conflictWith("sign_in_without_reading", `The sign-in did not allow Orbit Web to read this account's chats, which is what it is added for. ${NOTHING}`);
    return { identity: identityOf(identity), tokens, refresh: tokens.refreshToken };
  }

  private async keep(actor: Actor, again: string | null, identity: ProviderIdentity, signInOf: (connectionId: string) => NewSignIn): Promise<{ id: string; replaced: string | null }> {
    const { orbitId, actor: by } = actor.command;
    const fresh = randomUUID();
    return this.governance.command(actor, "today.connection.keep", again ?? fresh, async () => {
      // The account's chain first: two sign-ins that end at once are kept one after the other.
      await this.governance.holdChain(actor);
      await this.governance.authorize(actor, "today.source.manage", RESOURCE, { target: TEAMS });
      const accounts = await this.accounts(orbitId);
      const meant = again === null ? null : await this.theirs(orbitId, again);
      if (meant !== null && meant.identityKey !== identity.key) {
        throw conflictWith("another_identity", `You signed in as ${who(identity)}, not as ${meant.view.login}. Nothing was changed. To use ${identity.login} too, add it as an account of its own.`);
      }
      const live = accounts.find((c) => c.identityKey === identity.key) ?? null;
      if (live === null && accounts.length >= MICROSOFT_LIMITS.accounts) throw tooMany();
      const at = new Date().toISOString();
      const id = live?.view.id ?? fresh;
      if (live === null) await this.connections.insert(orbitId, id, TEAMS, identity, signInOf(id), by, at);
      else {
        await this.connections.get(orbitId, id, "update");
        await this.connections.signedInAgain(orbitId, id, identity, signInOf(id), by, at);
      }
      await this.outbox.touched(orbitId, ["today"]);
      await this.governance.recorded(actor, "today.connection.keep", "today_connection", id, (live?.view.version ?? 0) + 1, `${TEAMS} as ${identity.login}`);
      return { id, replaced: live?.profile ?? null };
    });
  }

  private async accounts(orbitId: string): Promise<TodayConnection[]> {
    return (await this.connections.live(orbitId)).filter((c) => c.view.provider === TEAMS);
  }

  // The account's own Teams connection to sign in to again: one that has not ended.
  private async theirs(orbitId: string, id: string): Promise<TodayConnection> {
    const c = isWorkforceId(id) ? await this.connections.get(orbitId, id) : null;
    if (c === null || c.view.provider !== TEAMS) throw missing("The Teams account");
    if (c.view.state === "ended") throw conflictWith("connection_ended", "This Teams account was removed: add it again as a new one.");
    return c;
  }
}
