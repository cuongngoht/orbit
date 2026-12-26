// A MAILBOX'S SIGN-IN over the shared protocol (infra/oauth/oauth.ts), with what fails of it said in this context's words.
import type { HttpPort } from "../../../infra/egress/https.js";
import * as shared from "../../../infra/oauth/oauth.js";
import { EmailProviderError, type EmailTokens } from "../application/email-provider.port.js";

export type { OAuthApp, OAuthServer } from "../../../infra/oauth/oauth.js";

// A request of a mailbox provider's that got no answer to use. `what`: the request, in a person's words.
export function problemOf(err: unknown, what: string): EmailProviderError {
  if (err instanceof EmailProviderError) return err;
  const e = shared.oauthProblemOf(err, what);
  return new EmailProviderError(e.problem, e.message, e.retryAfterMs);
}

const inOurWords = async <T>(asked: Promise<T>): Promise<T> => {
  try {
    return await asked;
  } catch (err) {
    throw problemOf(err, "Signing in to the mailbox");
  }
};

export const exchangeCode = (http: HttpPort, s: shared.OAuthServer, app: shared.OAuthApp, o: { code: string; state: string; verifier: string; redirectUri: string }): Promise<EmailTokens> => inOurWords(shared.exchangeCode(http, s, app, o));

export const refreshTokens = (http: HttpPort, s: shared.OAuthServer, app: shared.OAuthApp, refreshToken: string): Promise<EmailTokens> => inOurWords(shared.refreshTokens(http, s, app, refreshToken, "Renewing the mailbox's sign-in"));

export const revokeToken = (http: HttpPort, s: shared.OAuthServer, app: shared.OAuthApp, token: string): Promise<void> => inOurWords(shared.revokeToken(http, s, app, token));
