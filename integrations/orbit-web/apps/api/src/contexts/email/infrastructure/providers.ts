// THE MAILBOX PROVIDERS OF THIS INSTALLATION (0.8.2), and where each sends a person back:
//   - one its operator registered Orbit Web with (config.email, a client id and a secret): Microsoft or Google, back to the
//     mailboxes' own page at the public origin;
//   - Microsoft without that (0.9.0, ADR 0067 F9): the one app a person set up here for everything of Microsoft's, proved by
//     its certificate, back to that app's one page -- whose answers are told apart by how their state begins. It is asked
//     for each time it is needed, so another app or certificate is used as soon as there is one.
// A provider with neither answers null.
import { EMAIL_CALLBACK_PATH, type EmailProviderKind } from "@orbit-web/contracts";
import type { AppConfig } from "../../../config/config.js";
import type { HttpPort } from "../../../infra/egress/https.js";
import type { MicrosoftApps } from "../../../infra/microsoft/app-in-use.js";
import { approvalUrl } from "../../../infra/microsoft/platform.js";
import { approvedScopes } from "../../../infra/microsoft/scopes.js";
import { bySecret, OAuthError, type OAuthApp } from "../../../infra/oauth/oauth.js";
import { EmailProviderError, type EmailProviderRegistry, type RegisteredProvider } from "../application/email-provider.port.js";
import { GoogleMail } from "./google.js";
import { MicrosoftMail } from "./microsoft.js";

const ERRAND = "mailbox.";
// Where an administrator comes back to is a page that thanks them; nothing here waits for them.
const APPROVAL_STATE = "approval.mailboxes";

export class MailboxProviders implements EmailProviderRegistry {
  readonly redirectUri: string | null;
  // Whether Microsoft is asked through the installation's one app: its operator registered nothing of their own.
  readonly throughTheApp: boolean;
  private readonly registered: Record<EmailProviderKind, RegisteredProvider | null>;
  // The adapter of the app as it was last asked for: one for as long as neither it nor its certificate changes.
  private made: { app: OAuthApp; authority: string; provider: MicrosoftMail } | null = null;

  constructor(
    config: Pick<AppConfig, "publicOrigin" | "email">,
    private readonly http: HttpPort,
    private readonly apps: Pick<MicrosoftApps, "current">,
  ) {
    const redirectUri = config.publicOrigin === null ? null : `${config.publicOrigin}${EMAIL_CALLBACK_PATH}`;
    this.redirectUri = redirectUri;
    this.throughTheApp = config.email.microsoft === null;
    const own = (provider: RegisteredProvider["provider"]): RegisteredProvider | null => (redirectUri === null ? null : { provider, redirectUri, errand: "", approvalUrl: null });
    this.registered = {
      microsoft: config.email.microsoft === null ? null : own(new MicrosoftMail(bySecret(config.email.microsoft), config.email.microsoft.tenant, http)),
      google: config.email.google === null ? null : own(new GoogleMail(bySecret(config.email.google), http)),
    };
  }

  async get(kind: EmailProviderKind): Promise<RegisteredProvider | null> {
    if (kind !== "microsoft" || !this.throughTheApp) return this.registered[kind];
    const inUse = await this.apps.current().catch((err: unknown) => {
      throw err instanceof OAuthError ? new EmailProviderError("registration", err.message) : err;
    });
    if (inUse === null) return null;
    const { app, authority, redirectUri, clientId } = inUse;
    if (this.made?.app !== app || this.made.authority !== authority) this.made = { app, authority, provider: new MicrosoftMail(app, authority, this.http) };
    const { provider } = this.made;
    return { provider, redirectUri, errand: ERRAND, approvalUrl: (send) => approvalUrl(authority, clientId, { state: APPROVAL_STATE, redirectUri, scopes: approvedScopes(provider.scopesFor(send)) }) };
  }
}
