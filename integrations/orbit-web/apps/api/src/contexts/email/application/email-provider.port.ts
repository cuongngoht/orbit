// A MAILBOX PROVIDER, as the email context asks it (0.8.2): Microsoft (Graph) and Google (Gmail) are adapters of this
// port (infrastructure/), a test binds a fake. A provider is asked only by Orbit Web's own control plane, with a sign-in
// it keeps sealed: nothing here ever reaches an employee's sandbox.
//
// What a provider answers is the provider's word, never an instruction: an address, a name and a list of scopes are
// data, bounded before they are kept.
import type { EmailProviderKind } from "@orbit-web/contracts";

export const EMAIL_PROVIDERS = Symbol("EMAIL_PROVIDERS");

// A sign-in's tokens, as the provider issued them. The access token is held in memory until shortly before it expires,
// and never kept; the refresh token is kept only sealed.
export interface EmailTokens {
  accessToken: string;
  // When the access token stops working (ms since the epoch).
  expiresAt: number;
  // A new refresh token (Microsoft issues one with every refresh), or null: keep the one held.
  refreshToken: string | null;
  // What the sign-in granted, as the provider said (null: it did not say -- the scopes held stand).
  scopes: string[] | null;
}

// Whose mailbox a sign-in is: the provider's own id for it (what makes two sign-ins the same mailbox), its address and
// its name.
export interface EmailIdentity {
  subject: string;
  mailbox: string;
  displayName: string | null;
}

// Why a provider did not answer as asked:
//   auth          the sign-in is no longer honoured (revoked, expired, a code already used): a person signs in again
//   registration  Orbit Web's own setup lacks what the request needs -- the provider refused its registration (its client
//                 id or secret), it has no registration for the provider any more, or it no longer lists the secrets key a
//                 kept sign-in was sealed with: the installation's to fix, and the sign-in is kept for when it is fixed
//   refused       the provider refused this request (a scope not granted, a mailbox it does not hold)
//   throttled     the provider asks Orbit Web to wait (`retryAfterMs`)
//   unavailable   the request did not reach the provider, or it failed on its side before doing anything: it may be asked again
//   unknown       the request may have reached the provider, and what it did is not known: never sent again blindly
export type EmailProviderProblem = "auth" | "registration" | "refused" | "throttled" | "unavailable" | "unknown";

export class EmailProviderError extends Error {
  constructor(
    readonly problem: EmailProviderProblem,
    // A short sentence for a person, with the provider's own error word when it gave one -- never a token, a body or a
    // header of what was sent or answered.
    message: string,
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
  }
}

export interface EmailProvider {
  readonly kind: EmailProviderKind;
  // The address a person signs in at: the authorization code flow, with the PKCE challenge (S256) and the state Orbit
  // Web made, asking to read mail -- and to send it when `send`.
  authorizationUrl(o: { state: string; codeChallenge: string; redirectUri: string; send: boolean; loginHint: string | null }): string;
  // The code the provider sent back, exchanged for the sign-in's tokens with the PKCE verifier.
  exchangeCode(o: { code: string; state: string; verifier: string; redirectUri: string }): Promise<EmailTokens>;
  // A new access token for a sign-in, by its refresh token.
  refresh(refreshToken: string): Promise<EmailTokens>;
  // The scopes a sign-in asks for: reading -- and sending when `send`. What a token answer that names none granted
  // (OAuth 2.0: an answer without a scope granted what was asked).
  scopesFor(send: boolean): string[];
  // Whose mailbox the access token reaches.
  identity(accessToken: string): Promise<EmailIdentity>;
  // Ends the sign-in at the provider, where the provider has a way to (null: it has none -- Microsoft revokes no single
  // sign-in; a person removes Orbit Web from their account's apps).
  readonly revoke: ((refreshToken: string) => Promise<void>) | null;
  // What the scopes a sign-in granted allow.
  canRead(scopes: readonly string[]): boolean;
  canSend(scopes: readonly string[]): boolean;
}

// The providers this installation registered Orbit Web with: null for one it did not.
export interface EmailProviderRegistry {
  get(kind: EmailProviderKind): EmailProvider | null;
  // Where a provider sends a person back (null: no public origin, so no mailbox can be connected).
  readonly redirectUri: string | null;
}
