// A WEBHOOK DESTINATION'S SECRETS (0.8.2): the secret it signs what it sends with -- `orbdl_` and 32 random bytes
// (base64url), made by Orbit Web and shown once, or one a person gave (the receiver's own), never shown back -- and its
// address, which a receiver often takes its own secret in. Both are kept only SEALED (SecretBox): the signing secret
// bound to its account and its destination, an address to its account, its destination and the revision that names it,
// so a sealed value copied onto another record does not open. Never in a log, an event, an audit record or a view (an
// address is shown by its origin alone).
import { DESTINATION_SECRET_PREFIX } from "@orbit-web/contracts";
import { randomBytes } from "node:crypto";
import type { SecretBinding } from "../../../infra/security/secret-box.js";

export const DESTINATION_SECRET_PURPOSE = "delivery.destination-secret";
export const WEBHOOK_URL_PURPOSE = "delivery.webhook-url";

export const newDestinationSecret = (): string => `${DESTINATION_SECRET_PREFIX}${randomBytes(32).toString("base64url")}`;

export const destinationSecretBinding = (accountId: string, destinationId: string): SecretBinding => ({ purpose: DESTINATION_SECRET_PURPOSE, accountId, recordId: destinationId });

export const webhookUrlBinding = (accountId: string, destinationId: string, revision: number): SecretBinding => ({ purpose: WEBHOOK_URL_PURPOSE, accountId, recordId: `${destinationId}:${revision}` });
