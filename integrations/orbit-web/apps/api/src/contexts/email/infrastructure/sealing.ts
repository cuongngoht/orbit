// WHAT THE EMAIL CONTEXT KEEPS SEALED (0.8.2), and what each sealed value is bound to: a connection's refresh token to its
// account and its connection, a sign-in's PKCE verifier to its account and its sign-in -- so a sealed value copied onto
// another row, another account or the other column does not open.
import type { SecretBinding } from "../../../infra/security/secret-box.js";

export const REFRESH_TOKEN_PURPOSE = "email.refresh-token";
export const SIGN_IN_VERIFIER_PURPOSE = "email.sign-in-verifier";

export const refreshTokenBinding = (accountId: string, connectionId: string): SecretBinding => ({ purpose: REFRESH_TOKEN_PURPOSE, accountId, recordId: connectionId });

export const verifierBinding = (accountId: string, signInId: string): SecretBinding => ({ purpose: SIGN_IN_VERIFIER_PURPOSE, accountId, recordId: signInId });
