// THE APP EVERYTHING HERE USES MICROSOFT THROUGH (0.9.0, ADR 0067 F9), as it is now: read where it is kept each time it
// is needed, so an app that was changed or removed is not used once more by anybody. Only how it proves itself is held between
// two uses -- with a key that signs and cannot be read back -- and only while its certificate is the one in use.
//
// Null is an answer: this installation has no app yet, or none that was proved, or cannot use Microsoft at all. An app
// that is there and cannot be used (its certificate ran out, its key was sealed with a secrets key that is not listed) is
// refused as the installation's own trouble: nobody's sign-in is lost for it.
import { Inject, Injectable } from "@nestjs/common";
import { MICROSOFT_CALLBACK_PATH, MICROSOFT_LIMITS, type MicrosoftAppView } from "@orbit-web/contracts";
import type { AppConfig } from "../../config/config.js";
import { CLOCK, type Clock } from "../../core/clock.js";
import { APP_CONFIG } from "../../core/tokens.js";
import { OAuthError, type OAuthApp } from "../oauth/oauth.js";
import { SecretBox, SecretBoxError } from "../security/secret-box.js";
import { byCertificate, signingKeyOf } from "./platform.js";
import { certificateKeyBinding, MicrosoftAppStore, type MicrosoftAppIds, type MicrosoftCertificateRecord } from "./stores.js";

const DAY_MS = 24 * 60 * 60_000;

export interface MicrosoftAppInUse extends MicrosoftAppIds {
  // The door a person signs in at: any organization's, or the app's own directory's.
  authority: string;
  // Where Microsoft sends them back.
  redirectUri: string;
  // How Orbit Web proves itself: the same one for as long as neither the app nor its certificate changes.
  app: OAuthApp;
}

export const authorityOf = (a: MicrosoftAppIds): string => (a.audience === "tenant" ? a.tenantId : "organizations");

// Whether this installation can use Microsoft at all: it needs an address of its own to be sent back to, and a trial has
// none.
export const microsoftUnavailable = (config: Pick<AppConfig, "publicOrigin" | "identity">): MicrosoftAppView["unavailable"] => (config.identity.trial ? "trial" : config.publicOrigin === null ? "public_origin" : null);

export const microsoftRedirectOf = (config: Pick<AppConfig, "publicOrigin">): string | null => (config.publicOrigin === null ? null : `${config.publicOrigin}${MICROSOFT_CALLBACK_PATH}`);

const trouble = (why: string): OAuthError => new OAuthError("registration", why);

@Injectable()
export class MicrosoftApps {
  private held: { certificateId: string; app: OAuthApp } | null = null;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(MicrosoftAppStore) private readonly store: MicrosoftAppStore,
    @Inject(SecretBox) private readonly box: SecretBox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async current(): Promise<MicrosoftAppInUse | null> {
    const redirectUri = microsoftRedirectOf(this.config);
    const found = redirectUri === null ? null : await this.proved();
    if (redirectUri === null || found === null) return null;
    const { ids, certificate } = found;
    if (Date.parse(certificate.notAfter) <= this.clock.now().getTime()) throw trouble("The Microsoft app's certificate has run out: whoever set Orbit Web up makes another one in Settings › Connections › Microsoft Teams");
    return { ...ids, authority: authorityOf(ids), redirectUri, app: await this.with(ids.clientId, certificate) };
  }

  // Whether it works now, as far as this installation knows: what a page offers something of Microsoft's by.
  async ready(): Promise<boolean> {
    const found = await this.proved();
    return found !== null && Date.parse(found.certificate.notAfter) > this.clock.now().getTime();
  }

  // When its certificate runs out, once that is close enough to see to it now, or past (null: it is not, or there is none).
  async runsOutAt(): Promise<string | null> {
    const at = (await this.proved())?.certificate.notAfter ?? null;
    return at !== null && Date.parse(at) - this.clock.now().getTime() <= MICROSOFT_LIMITS.certificateWarnDays * DAY_MS ? at : null;
  }

  private async proved(): Promise<{ ids: MicrosoftAppIds; certificate: MicrosoftCertificateRecord } | null> {
    if (microsoftUnavailable(this.config) !== null) return null;
    const { app: ids } = await this.store.read();
    const certificate = ids === null ? null : await this.store.inUse();
    return ids === null || certificate === null ? null : { ids, certificate };
  }

  // The app, proved with one of its certificates.
  async with(clientId: string, c: MicrosoftCertificateRecord): Promise<OAuthApp> {
    if (this.held?.certificateId === c.id && this.held.app.clientId === clientId) return this.held.app;
    const app = byCertificate(clientId, await signingKeyOf(this.opened(c)), c.digest);
    if (c.state === "in_use") this.held = { certificateId: c.id, app };
    return app;
  }

  private opened(c: MicrosoftCertificateRecord): Buffer {
    try {
      return Buffer.from(this.box.open(c.keySealed ?? "", certificateKeyBinding(c.id)), "base64");
    } catch (err) {
      if (err instanceof SecretBoxError) throw trouble("Orbit Web cannot open the key of its Microsoft certificate: it was sealed with a secrets key this installation no longer lists, or it was changed where it is kept. Its operator lists that key again, or another certificate is made in Settings › Connections › Microsoft Teams");
      throw err;
    }
  }
}
