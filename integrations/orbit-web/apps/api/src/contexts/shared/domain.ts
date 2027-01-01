// What every bounded context of the virtual office shares in its DOMAIN layer: the account (OrbitId) every aggregate
// belongs to, the errors a command refuses with, and the shape of the events an aggregate raises. Pure TypeScript: no
// NestJS, no PostgreSQL, no HTTP, no filesystem (a test greps the imports of every `domain/` file).
import type { IntegrationEvent, IntegrationEventType } from "@orbit-web/contracts";

// The id of the Orbit account (the tenant) a record belongs to.
export type OrbitId = string;

// Every aggregate of the office is one account's: its repository is always asked with the OrbitId first, and an id of
// another account's record is as if it did not exist.
export abstract class AccountOwned {
  protected constructor(readonly orbitId: OrbitId) {}
}

// Why a command was refused, in the terms of the domain. The presentation layer maps the kind to an HTTP status.
// `limited` (0.8.2): a limit the owner set was reached -- what was asked is not wrong, only too much for now.
export type RefusalKind = "invalid" | "not_found" | "conflict" | "stale" | "forbidden" | "unprocessable" | "unavailable" | "limited";

export class DomainError extends Error {
  constructor(
    readonly kind: RefusalKind,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export const invalid = (code: string, message: string, details?: unknown) => new DomainError("invalid", code, message, details);
export const missing = (what: string) => new DomainError("not_found", "not_found", `${what} was not found`);
export const conflictWith = (code: string, message: string, details?: unknown) => new DomainError("conflict", code, message, details);
export const stale = (message: string, details?: unknown) => new DomainError("stale", "stale_version", message, details);
export const refused = (code: string, message: string, details?: unknown) => new DomainError("forbidden", code, message, details);
export const unprocessable = (code: string, message: string, details?: unknown) => new DomainError("unprocessable", code, message, details);
// A limit reached; `retryAfterSeconds`, when it is known, is when what is asked fits again (said as Retry-After).
export const limited = (code: string, message: string, retryAfterSeconds: number | null, details: Record<string, unknown> = {}) => new DomainError("limited", code, message, { ...details, ...(retryAfterSeconds !== null ? { retryAfterSeconds } : {}) });

// An instant as an ISO 8601 date and time with its zone (Z or an offset) of the years 1970-9999 -- what every page's
// cursor says and the database keeps -- normalized to UTC milliseconds; anything else (another format JavaScript would
// guess at, a year the database refuses) is null.
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
export function instantOf(v: unknown): string | null {
  if (typeof v !== "string" || !ISO_INSTANT.test(v)) return null;
  const ms = Date.parse(v);
  if (Number.isNaN(ms)) return null;
  const year = new Date(ms).getUTCFullYear();
  return year >= 1970 && year <= 9999 ? new Date(ms).toISOString() : null;
}

// What somebody outside wrote -- a title, a label, a name -- as it is kept and shown: one line, with no character in it that a
// database or a page would trip over, and an end.
// eslint-disable-next-line no-control-regex -- finding control characters is the point
const UNSHOWABLE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;
// Half of a character that is written in two.
const HALF = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
export function lineOf(s: string, max: number): string {
  const clean = s.replace(HALF, "\ufffd").replace(UNSHOWABLE, " ").replace(/ {2,}/g, " ").trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).replace(/[\ud800-\udbff]$/, "")}…`;
}

// An event an aggregate raised, before the outbox gives it an id, an actor and a correlation.
export interface RaisedEvent {
  type: IntegrationEventType;
  aggregateType: IntegrationEvent["aggregateType"];
  aggregateId: string;
  // The aggregate's version once the change that raised it is saved.
  aggregateVersion: number;
  missionId?: string | null;
  payload: IntegrationEvent["payload"];
}
