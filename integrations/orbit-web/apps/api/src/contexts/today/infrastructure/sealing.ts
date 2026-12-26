// WHAT ORBIT TODAY KEEPS SEALED (0.9.0, ADR 0067 F9), and what each sealed value is bound to: a Teams account's refresh
// token to its account and its connection, a sign-in's PKCE verifier to its account and that sign-in -- so a sealed value
// copied onto another row, another account or the other column does not open.
import type { SecretBinding } from "../../../infra/security/secret-box.js";

export const refreshTokenBinding = (accountId: string, connectionId: string): SecretBinding => ({ purpose: "today.microsoft-refresh-token", accountId, recordId: connectionId });

export const verifierBinding = (accountId: string, signInId: string): SecretBinding => ({ purpose: "today.microsoft-sign-in-verifier", accountId, recordId: signInId });
