// THE MAILBOX PROVIDERS THIS INSTALLATION REGISTERED ORBIT WEB WITH (0.8.2): Microsoft and Google, each from its
// operator's own registration (config.email) -- a provider it did not register answers null -- and where they send a
// person back: the public origin's callback page (none without a public origin).
import { EMAIL_CALLBACK_PATH, type EmailProviderKind } from "@orbit-web/contracts";
import type { AppConfig } from "../../../config/config.js";
import type { EmailProvider, EmailProviderRegistry } from "../application/email-provider.port.js";
import { GoogleMail } from "./google.js";
import { publicInternet, type HttpPort } from "./http.js";
import { MicrosoftMail } from "./microsoft.js";

export function emailProvidersOf(config: Pick<AppConfig, "publicOrigin" | "email">, http: HttpPort = publicInternet()): EmailProviderRegistry {
  const providers: Record<EmailProviderKind, EmailProvider | null> = {
    microsoft: config.email.microsoft === null ? null : new MicrosoftMail(config.email.microsoft, http),
    google: config.email.google === null ? null : new GoogleMail(config.email.google, http),
  };
  return { get: (kind) => providers[kind], redirectUri: config.publicOrigin === null ? null : `${config.publicOrigin}${EMAIL_CALLBACK_PATH}` };
}
