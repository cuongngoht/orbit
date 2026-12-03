// A SOURCE'S SIGNING SECRET (0.8.2): `orbwh_` and 32 random bytes (base64url), made by Orbit Web -- never chosen by a
// person, so it is never a word somebody reuses -- shown once, and kept only SEALED (SecretBox, bound to its account and
// its source: a sealed secret copied onto another source does not open). Never in a log, an event, an audit record or a
// view.
import { SOURCE_SECRET_PREFIX } from "@orbit-web/contracts";
import { randomBytes } from "node:crypto";
import type { SecretBinding } from "../../../infra/security/secret-box.js";

export const SOURCE_SECRET_PURPOSE = "automation.source-secret";

export const newSourceSecret = (): string => `${SOURCE_SECRET_PREFIX}${randomBytes(32).toString("base64url")}`;

export const sourceSecretBinding = (accountId: string, sourceId: string): SecretBinding => ({ purpose: SOURCE_SECRET_PURPOSE, accountId, recordId: sourceId });
