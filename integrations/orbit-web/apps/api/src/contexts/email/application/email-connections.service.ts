// EMAIL CONNECTIONS (0.8.2, Settings › Connectors): an account's mailboxes, each connected by a person's own sign-in at
// Microsoft or Google -- the authorization code flow with PKCE (S256), a state of 256 random bits kept only as a digest,
// the verifier kept only sealed, both for EMAIL_LIMITS.signInMinutes and finished once, by the browser session that
// started it. Only a person changes them (`connection.manage`, whose ceiling is people), decided when the sign-in starts
// AND again when it finishes. The provider is asked (the code exchanged, whose mailbox it is read) outside any
// transaction; what the sign-in left is kept only if the policy still allows it then.
//
// A sign-in again to a connection keeps its mailbox: one that reaches another mailbox is refused, and nothing of it is
// kept. A sign-in to connect one more mailbox starts only while the account has room for one. Disconnecting forgets the
// sign-in at once, and a sign-in the provider gave that Orbit Web did not keep (the policy, the account's limit, another
// mailbox than the one expected) is forgotten as it is refused; Google is asked to end either (Microsoft has no way to
// end one sign-in from the app: a person removes Orbit Web from their account's apps) -- unless a connection of this
// installation still holds a sign-in to that mailbox, which one grant serves.
//
// Nothing here gives an employee anything: what an employee may read or send of a mailbox is its grants'. A disconnect
// takes every grant on the mailbox back with it (each recorded for its employee) and cancels every mail of it not yet
// handed over (one being handed over ends as its provider answers), and whoever keeps live attempts honest is told once
// it is committed.
import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  checkFinishEmailSignIn,
  checkStartEmailSignIn,
  EMAIL_LIMITS,
  EMAIL_PROVIDER_KINDS,
  isWorkforceId,
  type EmailConnectionView,
  type EmailProviderKind,
  type EmailProviderStatus,
  type EmailSetupView,
  type StartedEmailSignIn,
} from "@orbit-web/contracts";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { accepted } from "../../../common/errors.js";
import type { Owner } from "../../../modules/auth/principal.js";
import { pkce } from "../../../infra/oauth/oauth.js";
import { SecretBox, SecretBoxError } from "../../../infra/security/secret-box.js";
import { AccessHooks } from "../../../modules/governance/access-hooks.js";
import { AuditService } from "../../../modules/governance/audit.service.js";
import { OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, DomainError, limited, missing, refused, stale } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { EmailConnectionRepository, type EmailConnectionRecord, type SignedIn } from "../infrastructure/connections.repository.js";
import { MailboxGrantRepository } from "../infrastructure/mailbox-grants.repository.js";
import { OutboundRepository } from "../infrastructure/outbound.repository.js";
import { refreshTokenBinding, verifierBinding } from "../infrastructure/sealing.js";
import { EmailSignInRepository } from "../infrastructure/sign-ins.repository.js";
import { EmailAccess, notConnected } from "./email-access.js";
import { EMAIL_PROVIDERS, EmailProviderError, type EmailProvider, type EmailProviderRegistry, type EmailTokens, type RegisteredProvider } from "./email-provider.port.js";

const CONNECTION = "Mailbox connection";
const NAMES: Record<EmailProviderKind, string> = { microsoft: "Microsoft", google: "Google" };
const now = (): string => new Date().toISOString();

// The digest a sign-in's state is kept as (the state itself is 256 random bits: a digest of it cannot be turned back).
export const stateDigestOf = (state: string): string => createHash("sha256").update("orbit-web/email/sign-in-state\0").update(state).digest("hex");

const connectionLimit = (): DomainError => conflictWith("connection_limit", `An account keeps at most ${EMAIL_LIMITS.connections} mailbox connections: disconnect one it no longer needs first.`);

// Why a provider could not be asked to end a sign-in, as the log says it: the provider's own sentence, or what of Orbit
// Web's own failed -- never the words an error of its own was raised with.
const reasonOf = (err: unknown): string =>
  err instanceof EmailProviderError ? err.message : err instanceof SecretBoxError ? "its kept sign-in could not be opened" : `an error of Orbit Web's own (${err instanceof Error ? err.name : typeof err})`;

// A provider's refusal while a sign-in finishes, as the person who signs in is told it.
function signInRefusal(err: unknown): unknown {
  if (!(err instanceof EmailProviderError)) return err;
  if (err.problem === "throttled") return limited("provider_throttled", `${err.message}: try again in a moment.`, err.retryAfterMs === null ? null : Math.ceil(err.retryAfterMs / 1000));
  if (err.problem === "registration" || err.problem === "unavailable" || err.problem === "unknown") return new DomainError("unavailable", "provider_unavailable", `${err.message}. Nothing was connected: start again.`);
  return conflictWith("sign_in_refused", `${err.message}. Nothing was connected: start again.`);
}

@Injectable()
export class EmailConnectionsService {
  private readonly logger = new Logger(EmailConnectionsService.name);

  constructor(
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(EmailConnectionRepository) private readonly connections: EmailConnectionRepository,
    @Inject(EmailSignInRepository) private readonly signIns: EmailSignInRepository,
    @Inject(EMAIL_PROVIDERS) private readonly providers: EmailProviderRegistry,
    @Inject(EmailAccess) private readonly access: EmailAccess,
    @Inject(SecretBox) private readonly box: SecretBox,
    @Inject(MailboxGrantRepository) private readonly grants: MailboxGrantRepository,
    @Inject(OutboundRepository) private readonly outbound: OutboundRepository,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(AccessHooks) private readonly hooks: AccessHooks,
  ) {}

  // ---- reading ------------------------------------------------------------------------------------------------------

  // Which providers a mailbox can be connected at here, and where they send a person back.
  async setup(): Promise<EmailSetupView> {
    const { redirectUri } = this.providers;
    const statusOf = async (provider: EmailProviderKind): Promise<EmailProviderStatus> => {
      const registered = redirectUri === null ? null : await this.working(provider);
      const url = registered?.approvalUrl ?? null;
      return { provider, available: registered !== null, approval: url === null ? null : { read: url(false), send: url(true) } };
    };
    return { providers: await Promise.all(EMAIL_PROVIDER_KINDS.map(statusOf)), redirectUri };
  }

  list(orbitId: string): Promise<EmailConnectionView[]> {
    return this.connections.list(orbitId);
  }

  async get(orbitId: string, id: string): Promise<EmailConnectionView> {
    return (await this.record(orbitId, id)).view;
  }

  // ---- a person's sign-in -------------------------------------------------------------------------------------------

  // Where the person's browser goes to sign in to a mailbox (to connect it, or -- `connectionId` -- to sign in to a
  // connected one again). The state goes to that browser alone; Orbit Web keeps its digest.
  async startSignIn(actor: Actor, body: unknown): Promise<StartedEmailSignIn> {
    const req = accepted(checkStartEmailSignIn(body));
    const owner = this.person(actor);
    const orbitId = actor.command.orbitId;
    const { provider, redirectUri, errand } = await this.registered(req.provider);
    const id = randomUUID();
    const state = `${errand}${randomBytes(32).toString("base64url")}`;
    const { verifier, challenge } = await pkce();
    const createdAt = now();
    const expiresAt = new Date(Date.parse(createdAt) + EMAIL_LIMITS.signInMinutes * 60_000).toISOString();
    const loginHint = await this.governance.command(actor, "email.sign_in.start", id, async () => {
      await this.governance.authorize(actor, "connection.manage", `email:${req.connectionId ?? "new"}`, { connection: "email" });
      const hint = req.connectionId === null ? await this.roomForOneMore(orbitId) : await this.signInAgainTo(orbitId, req.connectionId, req.provider);
      if ((await this.signIns.countOpenLocked(orbitId, createdAt)) >= EMAIL_LIMITS.openSignIns) {
        throw limited("sign_in_limit", `At most ${EMAIL_LIMITS.openSignIns} mailbox sign-ins may be under way at once: finish one, or wait until one runs out.`, EMAIL_LIMITS.signInMinutes * 60);
      }
      const verifierSealed = this.box.seal(verifier, verifierBinding(orbitId, id));
      await this.signIns.insert(orbitId, { id, sessionId: owner.sessionId, provider: req.provider, connectionId: req.connectionId, send: req.send, stateDigest: stateDigestOf(state), verifierSealed, createdBy: actor.command.actor, createdAt, expiresAt });
      await this.governance.recorded(actor, "email.sign_in.start", "email_sign_in", id, 1, `${req.provider}${req.connectionId === null ? "" : ", again"}${req.send ? ", asking to send" : ""}`);
      return hint;
    });
    return { authorizationUrl: provider.authorizationUrl({ state, codeChallenge: challenge, redirectUri, send: req.send, loginHint }), expiresAt };
  }

  // What the provider sent back, handed on by Orbit Web's own page: the sign-in it finishes is taken first (once, by the
  // session that started it), the code exchanged and the mailbox read outside any transaction, and what it left kept
  // only if the account's policy still allows it.
  async finishSignIn(actor: Actor, body: unknown): Promise<EmailConnectionView> {
    const req = accepted(checkFinishEmailSignIn(body));
    const owner = this.person(actor);
    const orbitId = actor.command.orbitId;
    const signIn = await this.signIns.take(orbitId, owner.sessionId, stateDigestOf(req.state));
    if (signIn === null) throw conflictWith("sign_in_unknown", "This sign-in is not one this browser started, or it was finished already: start again.");
    if (Date.parse(signIn.expiresAt) <= Date.now()) throw conflictWith("sign_in_expired", `This sign-in ran out (a sign-in lasts ${EMAIL_LIMITS.signInMinutes} minutes): start again.`);
    if (req.error !== null) {
      throw conflictWith("sign_in_declined", `${NAMES[signIn.provider]} did not finish the sign-in (${req.error})${req.error === "access_denied" ? ": it was declined, or the organization does not allow Orbit Web" : ""}. Nothing was connected.`, { providerError: req.error });
    }
    const { provider, redirectUri } = await this.registered(signIn.provider);
    let verifier: string;
    try {
      verifier = this.box.open(signIn.verifierSealed, verifierBinding(orbitId, signIn.id));
    } catch (err) {
      if (err instanceof SecretBoxError) throw conflictWith("sign_in_unknown", "This sign-in can no longer be finished: start again.");
      throw err;
    }
    const id = signIn.connectionId ?? randomUUID();
    const { signedIn, tokens, refreshToken } = await this.signedInAt(provider, { code: req.code, state: req.state, verifier, redirectUri }, signIn.send, orbitId, id);
    const again = signIn.connectionId !== null;
    const command = again ? "email.connection.sign_in_again" : "email.connection.connect";
    try {
      await this.governance.command(actor, command, id, async () => {
        await this.governance.authorize(actor, "connection.manage", `email:${id}`, { connection: "email" });
        const version = again ? await this.keepSignInAgain(actor, id, signedIn) : await this.keepNew(actor, id, signIn.provider, signedIn);
        await this.outbox.touched(orbitId, ["email"]);
        await this.governance.recorded(actor, command, "email_connection", id, version, `${signIn.provider}, ${signedIn.canSend ? "reads and sends" : "reads"}`);
      });
    } catch (err) {
      // Nothing of the sign-in was kept: it is not left working at the provider either.
      await this.endSignIn(provider, signedIn.subject, null, () => refreshToken, "a mailbox sign-in Orbit Web did not keep");
      throw err;
    }
    this.access.remember(orbitId, id, tokens, signedIn.refreshSealed);
    return this.get(orbitId, id);
  }

  // ---- a person's check and disconnect -----------------------------------------------------------------------------

  // Whether the sign-in works now: renewed, and the mailbox it reaches read. The answer is the connection as it now is --
  // when it was checked, and what the provider said if it did not work.
  async check(actor: Actor, id: string): Promise<EmailConnectionView> {
    this.person(actor);
    const orbitId = actor.command.orbitId;
    const c = await this.record(orbitId, id);
    if (c.view.state !== "connected") throw conflictWith("connection_not_connected", notConnected(c.view).message);
    try {
      const access = await this.access.token(orbitId, id, { fresh: true });
      try {
        const who = await access.provider.identity(access.accessToken);
        if (who.subject !== access.connection.subject) await this.access.lose(orbitId, access.connection, access.sealed, `The sign-in now reaches another mailbox (${who.mailbox}): a person signs in to ${c.view.mailbox} again.`);
      } catch (err) {
        if (!(err instanceof EmailProviderError)) throw err;
        await this.access.failed(orbitId, access, err);
      }
    } catch (err) {
      // What a renewal could not do is already said on the connection.
      if (!(err instanceof EmailProviderError)) throw err;
    }
    await this.outbox.touched(orbitId, ["email"]);
    return this.get(orbitId, id);
  }

  // Forgets the sign-in at once and keeps the record, takes back every grant on the mailbox and cancels every mail of it
  // not yet handed over. Asked of the provider too, where it can end one (after the record says disconnected, so nothing
  // uses it meanwhile).
  async disconnect(actor: Actor, id: string, expectedVersion: number): Promise<EmailConnectionView> {
    this.person(actor);
    const orbitId = actor.command.orbitId;
    const { ended, revoked } = await this.governance.command(actor, "email.connection.disconnect", id, async () => {
      // Decided (and recorded) before the connection is locked, as a sign-in again and a change of an employee's access
      // hold the account's audit chain before they lock it: they wait for one another, never each for the other.
      await this.governance.authorize(actor, "connection.manage", `email:${id}`, { connection: "email" });
      const c = await this.record(orbitId, id, "update");
      if (c.view.version !== expectedVersion) throw stale("This mailbox connection changed since you read it: load the latest.", { version: c.view.version });
      if (c.view.state === "disconnected") throw conflictWith("connection_disconnected", "This mailbox is already disconnected.");
      const at = now();
      await this.connections.disconnect(orbitId, id, actor.command.actor, at);
      const { employeeIds: employees, departmentIds: departments } = await this.grants.revokeConnection(orbitId, id, actor.command.actor, at, "the mailbox was disconnected");
      for (const employeeId of employees) {
        await this.audit.record(actor.governance, { type: "settings.privileged.changed", outcome: "narrowed", data: { setting: `employee_access.mailbox.${id}`, value: "off (the mailbox was disconnected)", employeeId } });
      }
      for (const departmentId of departments) {
        await this.audit.record(actor.governance, { type: "settings.privileged.changed", outcome: "narrowed", data: { setting: `department_access.${departmentId}.mailbox.${id}`, value: "off (the mailbox was disconnected)" } });
      }
      const cancelled = await this.outbound.cancelUnsent(orbitId, id, "Its mailbox was disconnected before it was sent.", at);
      await this.outbox.touched(orbitId, ["email"]);
      const taken = [...(employees.length > 0 ? [`${employees.length} employees' grants taken back`] : []), ...(departments.length > 0 ? [`${departments.length} departments' grants taken back`] : [])];
      const said = [c.view.provider, ...taken, ...(cancelled > 0 ? [`${cancelled} unsent mails cancelled`] : [])];
      await this.governance.recorded(actor, "email.connection.disconnect", "email_connection", id, c.view.version + 1, said.join(", "));
      return { ended: c, revoked: { employees, departments } };
    });
    this.access.forget(orbitId, id);
    for (const employeeId of revoked.employees) this.hooks.changed(orbitId, { employeeId, cause: "a mailbox the employee could read was disconnected" });
    for (const departmentId of revoked.departments) this.hooks.changed(orbitId, { departmentId, cause: "a mailbox the department's employees could read was disconnected" });
    const provider = (await this.working(ended.view.provider))?.provider ?? null;
    const sealed = ended.refreshSealed;
    if (provider !== null && sealed !== null) await this.endSignIn(provider, ended.subject, id, () => this.box.open(sealed, refreshTokenBinding(orbitId, id)), "a disconnected mailbox's sign-in");
    return this.get(orbitId, id);
  }

  // ---- inside ------------------------------------------------------------------------------------------------------

  // A person, in their own browser session: what connects a mailbox (an API key, automation or an employee never does).
  private person(actor: Actor): Owner {
    if (actor.owner === null) throw refused("person_only", "Only a person of the account connects or disconnects a mailbox.");
    return actor.owner;
  }

  // A provider as it is registered here, or what stands in the way, for the person who is about to sign in there.
  private async registered(kind: EmailProviderKind): Promise<RegisteredProvider> {
    if (this.providers.redirectUri === null) throw new DomainError("unavailable", "email_unavailable", "This installation has no public origin (ORBIT_WEB_PUBLIC_ORIGIN): a mailbox's provider would have nowhere to send a person back. Its operator sets one.");
    const found = await this.providers.get(kind).catch((err: unknown) => {
      throw signInRefusal(err);
    });
    if (found !== null) return found;
    if (kind === "microsoft") throw new DomainError("unavailable", "email_provider_unavailable", "This installation has no working Microsoft app yet: whoever set Orbit Web up enters one in Settings › Connections › Microsoft Teams.");
    throw new DomainError("unavailable", "email_provider_unavailable", `This installation has not registered Orbit Web with ${NAMES[kind]}: its operator sets ORBIT_WEB_EMAIL_${kind.toUpperCase()}_CLIENT_ID and ORBIT_WEB_EMAIL_${kind.toUpperCase()}_CLIENT_SECRET.`);
  }

  // The same, where having none that works is no failure.
  private async working(kind: EmailProviderKind): Promise<RegisteredProvider | null> {
    return this.providers.get(kind).catch((err: unknown) => {
      if (err instanceof EmailProviderError) return null;
      throw err;
    });
  }

  private async record(orbitId: string, id: string, lock?: "update"): Promise<EmailConnectionRecord> {
    const c = isWorkforceId(id) ? await this.connections.get(orbitId, id, lock) : null;
    if (c === null) throw missing(CONNECTION);
    return c;
  }

  // A sign-in to connect one more mailbox: only while the account has room for one (asked again when it finishes). No
  // address is suggested to the person.
  private async roomForOneMore(orbitId: string): Promise<null> {
    if ((await this.connections.countLiveLocked(orbitId)) >= EMAIL_LIMITS.connections) throw connectionLimit();
    return null;
  }

  // A sign-in again to a connection: it must still be connected (or need a sign-in), at the same provider. The person is
  // asked to sign in as its mailbox.
  private async signInAgainTo(orbitId: string, connectionId: string, kind: EmailProviderKind): Promise<string> {
    const c = await this.record(orbitId, connectionId);
    if (c.view.state === "disconnected") throw conflictWith("connection_disconnected", "This mailbox is disconnected: connect it again as a new connection.");
    if (c.view.provider !== kind) throw conflictWith("connection_provider", `This connection is a ${NAMES[c.view.provider]} mailbox.`);
    return c.view.mailbox;
  }

  // The code exchanged for the sign-in's tokens, and whose mailbox they reach: what a connection keeps of it (its refresh
  // token sealed for the connection it will be). A sign-in that gives no lasting access, or does not allow reading mail,
  // is refused before its mailbox is asked for (reading whose mailbox it is may need reading mail), and nothing of it is
  // kept. A connection sends only when its person asked for that HERE: a provider may name all they ever allowed the app.
  private async signedInAt(provider: EmailProvider, o: { code: string; state: string; verifier: string; redirectUri: string }, send: boolean, orbitId: string, id: string): Promise<{ signedIn: SignedIn; tokens: EmailTokens; refreshToken: string }> {
    try {
      const tokens = await provider.exchangeCode(o);
      const refreshToken = tokens.refreshToken;
      if (refreshToken === null) throw conflictWith("sign_in_not_lasting", `${NAMES[provider.kind]} gave no lasting sign-in for this mailbox, so Orbit Web could not keep it. Nothing was connected: start again.`);
      const scopes = tokens.scopes ?? provider.scopesFor(send);
      const canRead = provider.canRead(scopes);
      if (!canRead) throw conflictWith("sign_in_without_reading", "The sign-in did not allow reading mail, which is what Orbit Web connects a mailbox for. Nothing was connected: start again and allow it.");
      const who = await provider.identity(tokens.accessToken);
      const refreshSealed = this.box.seal(refreshToken, refreshTokenBinding(orbitId, id));
      const signedIn: SignedIn = { subject: who.subject, mailbox: who.mailbox, displayName: who.displayName, scopes, canRead, canSend: send && provider.canSend(scopes), refreshSealed };
      return { signedIn, tokens, refreshToken };
    } catch (err) {
      throw signInRefusal(err);
    }
  }

  // A new connection: one per mailbox in the account, at most EMAIL_LIMITS.connections not disconnected.
  private async keepNew(actor: Actor, id: string, provider: EmailProviderKind, signedIn: SignedIn): Promise<number> {
    const orbitId = actor.command.orbitId;
    if ((await this.connections.countLiveLocked(orbitId)) >= EMAIL_LIMITS.connections) throw connectionLimit();
    const live = await this.connections.liveOf(orbitId, provider, signedIn.subject);
    if (live !== null) throw conflictWith("mailbox_connected", `${live.mailbox} is already connected. If its sign-in stopped working, sign in to it again from its own row.`, { connectionId: live.id });
    await this.connections.insert(orbitId, id, provider, signedIn, actor.command.actor, now());
    return 1;
  }

  // A sign-in again: only to the connection's own mailbox.
  private async keepSignInAgain(actor: Actor, id: string, signedIn: SignedIn): Promise<number> {
    const orbitId = actor.command.orbitId;
    const c = await this.record(orbitId, id, "update");
    if (c.view.state === "disconnected") throw conflictWith("connection_disconnected", "This mailbox was disconnected meanwhile: connect it again as a new connection.");
    if (c.subject !== signedIn.subject) {
      throw conflictWith("mailbox_switch", `This sign-in is ${signedIn.mailbox}, not ${c.view.mailbox}: signing in again keeps a connection's mailbox. Connect ${signedIn.mailbox} as a connection of its own.`);
    }
    this.access.forget(orbitId, id);
    await this.connections.signedInAgain(orbitId, id, signedIn, actor.command.actor, now());
    return c.view.version + 1;
  }

  // A sign-in Orbit Web no longer keeps (`except`: the connection that kept it), ended at its provider where the provider
  // has a way to -- unless a connection of this installation still holds a sign-in to the same mailbox, which ending this
  // one would end too (one grant serves them all). Best effort, after what Orbit Web kept is already gone: what could not
  // be done is said in the log, never to the person, whose request is answered all the same.
  private async endSignIn(provider: EmailProvider, subject: string, except: string | null, refreshToken: () => string, what: string): Promise<void> {
    if (provider.revoke === null) return;
    try {
      if (await this.connections.sharedElsewhere(provider.kind, subject, except)) return;
      await provider.revoke(refreshToken());
    } catch (err) {
      this.logger.warn(`${what} could not be ended at ${NAMES[provider.kind]}: ${reasonOf(err)}`);
    }
  }
}
