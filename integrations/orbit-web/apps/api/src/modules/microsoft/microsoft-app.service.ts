// THE INSTALLATION'S MICROSOFT APP, AS A PERSON SETS IT UP (0.9.0, ADR 0067 F9; Settings › Connections › Microsoft Teams):
// its two ids are saved and a certificate is made; the person puts the certificate on the app in Microsoft Entra; Microsoft
// is asked whether the three belong together. Only then does anything here use it.
//
//   WHO: the first account set up here, and nobody else. The app is where every person of the installation gives Orbit Web
//   their consent, so whoever could change it could change whom they give it to. Any other account is told to ask whoever
//   set Orbit Web up, and never who that is.
//   A CERTIFICATE'S KEY is made here, kept sealed and never handed out: what a person carries to Entra is public. Another
//   certificate waits beside the one in use until Microsoft says the app has it, so nothing stops working meanwhile; then
//   it takes its place, and the old key is gone. A person's sign-in belongs to them and to the app, not to a certificate:
//   nobody signs in again for a new one.
//   ANOTHER APP starts over: its certificate has to be put on it, and people sign in through it again. The same app with
//   another directory or audience is asked about first, with the certificate in use: what works is not swapped for what
//   does not.
//
// Microsoft is asked, and a key made, outside any transaction: what comes of it is kept only if the app is still the one it
// was about.
import { Inject, Injectable } from "@nestjs/common";
import { checkSaveMicrosoftApp, type MicrosoftAppUses, type MicrosoftAppView, type MicrosoftCertificateView, type SaveMicrosoftApp } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { accepted } from "../../common/errors.js";
import type { AppConfig } from "../../config/config.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../contexts/shared/application/commands.js";
import { conflictWith, DomainError, missing, refused, stale } from "../../contexts/shared/domain.js";
import { CLOCK, type Clock } from "../../core/clock.js";
import { APP_CONFIG, PUBLIC_HTTPS } from "../../core/tokens.js";
import { AccountStore, ExternalIdentityStore } from "../../infra/accounts/stores.js";
import type { HttpPort } from "../../infra/egress/https.js";
import { authorityOf, MicrosoftApps, microsoftRedirectOf, microsoftUnavailable } from "../../infra/microsoft/app-in-use.js";
import { makeCertificate } from "../../infra/microsoft/certificate.js";
import { appRefusalOf, approvalUrl, proveApp, type AppRefusal } from "../../infra/microsoft/platform.js";
import { approvedScopes, CHANNEL_SCOPES, CHAT_SEND, TEAMS_ACCOUNT_SCOPES } from "../../infra/microsoft/scopes.js";
import { certificateKeyBinding, MicrosoftAppStore, type MicrosoftAppIds, type MicrosoftAppRecord, type MicrosoftCertificateRecord, type NewMicrosoftCertificate } from "../../infra/microsoft/stores.js";
import { OAuthError } from "../../infra/oauth/oauth.js";
import { SecretBox } from "../../infra/security/secret-box.js";
import { MicrosoftAppHooks } from "./microsoft-hooks.js";

const RESOURCE = "microsoft:app";
const RETIRED_SHOWN = 3;
// Where an administrator comes back to is a page that thanks them; nothing here waits for them.
const APPROVAL_STATE = "approval.organization";

const fileNameOf = (clientId: string): string => `orbit-${clientId.slice(0, 8)}.cer`;
const sameApp = (a: MicrosoftAppIds | null, b: MicrosoftAppIds): boolean => a !== null && a.clientId === b.clientId && a.tenantId === b.tenantId && a.audience === b.audience;
const said = (a: MicrosoftAppIds): string => `app ${a.clientId}, directory ${a.tenantId}, ${a.audience === "tenant" ? "that directory only" : "several organizations"}`;

const certificateView = (c: MicrosoftCertificateRecord, clientId: string): MicrosoftCertificateView => ({
  id: c.id,
  state: c.state,
  fileName: fileNameOf(clientId),
  thumbprint: c.thumbprint,
  notBefore: c.notBefore,
  notAfter: c.notAfter,
  checkedAt: c.checkedAt,
  trouble: c.trouble,
  createdAt: c.createdAt,
  createdBy: c.createdBy,
});

const moved = (r: MicrosoftAppRecord): DomainError => stale("The Microsoft app changed since you read it: load the latest.", { version: r.version });
const noApp = (): DomainError => conflictWith("microsoft_app_missing", "There is no Microsoft app yet: save its two ids first.");

const UNAVAILABLE: Record<NonNullable<MicrosoftAppView["unavailable"]>, string> = {
  public_origin: "Orbit Web has no public address here (ORBIT_WEB_PUBLIC_ORIGIN), so Microsoft would have nowhere to send a person back. Its operator sets one.",
  trial: "A trial of Orbit Web cannot use Microsoft: it has no address Microsoft could send a person back to.",
};

@Injectable()
export class MicrosoftAppService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(MicrosoftAppStore) private readonly store: MicrosoftAppStore,
    @Inject(MicrosoftApps) private readonly apps: MicrosoftApps,
    @Inject(AccountStore) private readonly accounts: AccountStore,
    @Inject(ExternalIdentityStore) private readonly identities: ExternalIdentityStore,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(MicrosoftAppHooks) private readonly hooks: MicrosoftAppHooks,
    @Inject(SecretBox) private readonly box: SecretBox,
    @Inject(PUBLIC_HTTPS) private readonly http: HttpPort,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // ---- reading ----------------------------------------------------------------------------------------------------------

  async view(orbitId: string): Promise<MicrosoftAppView> {
    const [record, certificates, mayEdit] = [await this.store.read(), await this.store.certificates(RETIRED_SHOWN), await this.mayEdit(orbitId)];
    const { app } = record;
    const works = certificates.some((c) => c.state === "in_use" && Date.parse(c.notAfter) > this.clock.now().getTime());
    const unavailable = microsoftUnavailable(this.config);
    const redirectUri = microsoftRedirectOf(this.config);
    const state = app === null ? "none" : works && unavailable === null ? "ready" : "certificate";
    const link = (scopes: readonly string[]): string | null => (state === "ready" && app !== null && redirectUri !== null ? approvalUrl(authorityOf(app), app.clientId, { state: APPROVAL_STATE, redirectUri, scopes: approvedScopes(scopes) }) : null);
    const theirs = mayEdit && app !== null ? app : null;
    return {
      state,
      unavailable,
      redirectUri,
      mayEdit,
      clientId: theirs?.clientId ?? null,
      tenantId: theirs?.tenantId ?? null,
      audience: theirs?.audience ?? null,
      certificates: theirs === null ? [] : certificates.map((c) => certificateView(c, theirs.clientId)),
      uses: theirs === null ? null : await this.uses(),
      runsOutAt: theirs === null ? null : await this.apps.runsOutAt(),
      approvalUrl: link(TEAMS_ACCOUNT_SCOPES),
      channelsApprovalUrl: link([...TEAMS_ACCOUNT_SCOPES, ...CHANNEL_SCOPES]),
      sendingApprovalUrl: link([...TEAMS_ACCOUNT_SCOPES, CHAT_SEND]),
      version: record.version,
    };
  }

  // A certificate as the file a person uploads. Never its key.
  async file(actor: Actor, id: string): Promise<{ name: string; bytes: Buffer }> {
    await this.editor(actor);
    const { app } = await this.store.read();
    const bytes = app === null || !/^[0-9a-f-]{36}$/.test(id) ? null : await this.store.file(id);
    if (app === null || bytes === null) throw missing("The certificate");
    return { name: fileNameOf(app.clientId), bytes };
  }

  // ---- changing ---------------------------------------------------------------------------------------------------------

  async save(actor: Actor, body: unknown, expected: number): Promise<MicrosoftAppView> {
    const ids: SaveMicrosoftApp = accepted(checkSaveMicrosoftApp(body));
    await this.editor(actor);
    const before = await this.at(expected);
    if (sameApp(before.app, ids)) return this.view(actor.command.orbitId);
    const inUse = await this.store.inUse();
    const sameClient = before.app?.clientId === ids.clientId;
    if (sameClient && inUse !== null && before.app?.tenantId !== ids.tenantId) await this.stillProved(ids, inUse);
    // What waits to be uploaded serves whichever app it is put on, until one certificate was taken for one app.
    const waiting = (await this.store.certificates(0)).some((c) => c.state === "waiting");
    const startsOver = !sameClient && inUse !== null;
    const made = startsOver || (!waiting && inUse === null) ? await this.certificate(actor) : null;
    await this.change(actor, "microsoft.app.save", expected, said(ids), async (at) => {
      await this.store.write(ids, actor.command.actor, at);
      if (startsOver) await this.store.retire(at);
      if (made !== null) await this.kept(made);
    });
    return this.view(actor.command.orbitId);
  }

  // Another certificate, waiting for the person to put it on the app: in place of one that was waiting, and beside the one
  // in use.
  async renew(actor: Actor, expected: number): Promise<MicrosoftAppView> {
    await this.editor(actor);
    if ((await this.at(expected)).app === null) throw noApp();
    const made = await this.certificate(actor);
    await this.change(actor, "microsoft.app.certificate", expected, `certificate ${made.thumbprint}`, async (at) => {
      await this.kept(made);
      await this.store.moved(actor.command.actor, at);
    });
    return this.view(actor.command.orbitId);
  }

  // Whether the app has the certificate that waits (or, when none does, the one in use), as Microsoft says. What it said is
  // on the certificate; one it has is the one in use from now on.
  async check(actor: Actor): Promise<MicrosoftAppView> {
    await this.editor(actor);
    const { app, version } = await this.store.read();
    if (app === null) throw noApp();
    await this.governance.authorize(actor, "connection.manage", RESOURCE, { connection: "microsoft" });
    const kept = await this.store.certificates(0);
    const c = kept.find((x) => x.state === "waiting") ?? kept[0];
    if (c === undefined) throw noApp();
    const refusal = await this.asked(app, c);
    await this.governance.command(actor, "microsoft.app.check", app.clientId, async () => {
      await this.governance.holdChain(actor);
      if ((await this.store.held()).version !== version) throw conflictWith("microsoft_app_changed", "The Microsoft app changed while Microsoft was asked: load the latest, and check again.");
      const at = this.clock.now().toISOString();
      const taken = refusal === null && c.state === "waiting";
      if (taken) {
        await this.store.retire(at);
        await this.store.use(c.id, at);
        await this.store.moved(actor.command.actor, at);
      } else await this.store.checked(c.id, refusal, at);
      await this.governance.recorded(actor, "microsoft.app.check", "microsoft_app", app.clientId, version + (taken ? 1 : 0), refusal === null ? `Microsoft took certificate ${c.thumbprint}` : `${refusal.code}: certificate ${c.thumbprint}`);
    });
    this.hooks.changed(actor.command.orbitId);
    return this.view(actor.command.orbitId);
  }

  async remove(actor: Actor, expected: number): Promise<MicrosoftAppView> {
    await this.editor(actor);
    const { app } = await this.at(expected);
    if (app === null) throw noApp();
    await this.change(actor, "microsoft.app.remove", expected, said(app), async (at) => {
      await this.store.clear();
      await this.store.write(null, actor.command.actor, at);
    });
    return this.view(actor.command.orbitId);
  }

  // ---- inside -----------------------------------------------------------------------------------------------------------

  // One change: of the app as the person read it, decided by their account's policy, recorded, and then told to what uses it.
  private async change(actor: Actor, name: string, expected: number, detail: string, work: (at: string) => Promise<void>): Promise<void> {
    await this.governance.command(actor, name, RESOURCE, async () => {
      await this.governance.holdChain(actor);
      const now = await this.store.held();
      if (now.version !== expected) throw moved(now);
      await this.governance.authorize(actor, "connection.manage", RESOURCE, { connection: "microsoft" });
      await work(this.clock.now().toISOString());
      await this.governance.recorded(actor, name, "microsoft_app", RESOURCE, expected + 1, detail);
    });
    this.hooks.changed(actor.command.orbitId);
  }

  private async at(expected: number): Promise<MicrosoftAppRecord> {
    const r = await this.store.read();
    if (r.version !== expected) throw moved(r);
    return r;
  }

  private async mayEdit(orbitId: string): Promise<boolean> {
    return (await this.accounts.firstCustomer()) === orbitId;
  }

  private async editor(actor: Actor): Promise<void> {
    assertPerson(actor, "sets up the Microsoft app");
    if (!(await this.mayEdit(actor.command.orbitId))) throw refused("microsoft_app_not_yours", "The Microsoft app is this whole installation's: whoever set Orbit Web up enters and changes it. Ask them.");
    const unavailable = microsoftUnavailable(this.config);
    if (unavailable !== null) throw new DomainError("unavailable", "microsoft_unavailable", UNAVAILABLE[unavailable]);
  }

  private async uses(): Promise<MicrosoftAppUses> {
    return { teamsAccounts: 0, mailboxes: 0, ...(await this.hooks.uses()), signIns: await this.identities.count() };
  }

  private async certificate(actor: Actor): Promise<NewMicrosoftCertificate> {
    const now = this.clock.now();
    const made = await makeCertificate(now);
    const id = randomUUID();
    const keySealed = this.box.seal(made.privateKey.toString("base64"), certificateKeyBinding(id));
    return { id, certificate: made.certificate, thumbprint: made.thumbprint, digest: made.digest, keySealed, notBefore: made.notBefore, notAfter: made.notAfter, createdAt: now.toISOString(), createdBy: actor.command.actor };
  }

  private async kept(made: NewMicrosoftCertificate): Promise<void> {
    await this.store.dropWaiting();
    await this.store.insert(made);
  }

  // What Microsoft says of the app, its directory and a certificate together: null when they belong together.
  private async asked(app: MicrosoftAppIds, c: MicrosoftCertificateRecord): Promise<AppRefusal | null> {
    try {
      await proveApp(this.http, await this.apps.with(app.clientId, c), app.tenantId);
      return null;
    } catch (err) {
      if (err instanceof OAuthError) return appRefusalOf(err);
      throw err;
    }
  }

  private async stillProved(ids: MicrosoftAppIds, c: MicrosoftCertificateRecord): Promise<void> {
    const refusal = await this.asked(ids, c);
    if (refusal === null) return;
    if (refusal.code === "unavailable") throw new DomainError("unavailable", "microsoft_unreachable", `${refusal.message} Nothing was changed.`);
    throw conflictWith("microsoft_app_refused", `${refusal.message} Nothing was changed: the app goes on as it was.`, { reason: refusal.code });
  }
}
