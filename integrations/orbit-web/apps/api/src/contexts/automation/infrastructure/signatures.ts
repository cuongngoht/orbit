// WHAT A SOURCE'S REQUEST SAYS IT IS: the headers each kind of webhook signs or names its events with, read and checked
// here -- never the body (the intake streams it through the digest and the signature, bounded).
//
//   generic_webhook  Orbit-Event-Id, Orbit-Event-Type; optional Orbit-Causal-Depth (how many automated steps led to
//                    it), Orbit-Correlation-Id -- and Orbit-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256> of
//
//                      <t>\n<Orbit-Event-Id>\n<Orbit-Event-Type>\n<Orbit-Causal-Depth>\n<Orbit-Correlation-Id>\n<body>
//
//                    each header as it is sent, and nothing for one that is not (up to four v1: any may match, so a
//                    sender may sign with an old and a new secret while it changes over). What the request says the
//                    event is, is signed with what it says: nobody can send a signed body again under another id, as
//                    another type, or as fewer steps of automation deep.
//   github           X-Hub-Signature-256: sha256=<hex HMAC-SHA256 of the body>; X-GitHub-Delivery, X-GitHub-Event.
//                    GitHub signs its body alone: its delivery id is not signed, so a body already taken is the same
//                    event under any id (the intake keeps one event per body, events.repository.ts).
//   azure_devops     Authorization: Basic <user:secret> (any user); the event's id and type are in its body. Nothing is
//                    signed: whoever holds the secret may send any event.
//
// The key of every signature is the source's whole secret, as Orbit Web showed it (orbwh_...).
import { createHmac, timingSafeEqual } from "node:crypto";
import { AUTOMATION_LIMITS, isExternalEventId, isSourceEventType, type EventSourceKind } from "@orbit-web/contracts";
import { instantOf } from "../../shared/domain.js";

export type HeaderBag = Readonly<Record<string, string | string[] | undefined>>;

// A header's one value (null: not sent, or sent more than once).
const one = (h: HeaderBag, name: string): string | null => {
  const v = h[name];
  if (Array.isArray(v)) return v.length === 1 ? (v[0] ?? null) : null;
  return typeof v === "string" ? v : null;
};

const HEX64 = /^[0-9a-f]{64}$/;

export interface GenericSignature {
  t: number;
  v1: string[];
}

export function parseOrbitSignature(header: string | null): GenericSignature | null {
  if (header === null || header.length > 1000) return null;
  let t: number | null = null;
  const v1: string[] = [];
  for (const part of header.split(",")) {
    const [k, v, ...rest] = part.trim().split("=");
    if (rest.length > 0 || v === undefined) return null;
    if (k === "t") {
      // One time: a second could sign the body at one and be checked at the other.
      if (t !== null || !/^\d{1,12}$/.test(v)) return null;
      t = Number(v);
    } else if (k === "v1" && HEX64.test(v.toLowerCase())) v1.push(v.toLowerCase());
  }
  return t === null || v1.length === 0 || v1.length > 4 ? null : { t, v1 };
}

export function parseGitHubSignature(header: string | null): string | null {
  if (header === null || !header.startsWith("sha256=")) return null;
  const hex = header.slice(7).toLowerCase();
  return HEX64.test(hex) ? hex : null;
}

// The password of a basic authorization (null: none, or not one).
export function basicPassword(header: string | null): string | null {
  if (header === null || !/^basic[ \t]+/i.test(header)) return null;
  const encoded = header.replace(/^basic[ \t]+/i, "").trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length > 2000) return null;
  const decoded = Buffer.from(encoded, "base64").toString("utf8");
  const colon = decoded.indexOf(":");
  return colon === -1 ? null : decoded.slice(colon + 1);
}

// Equal, in a time that depends on neither value (both are hashed to the same length first).
export function sameSecret(given: string, expected: string): boolean {
  const a = createHmac("sha256", "orbit-web/source-secret").update(given).digest();
  const b = createHmac("sha256", "orbit-web/source-secret").update(expected).digest();
  return timingSafeEqual(a, b);
}

export const sameHex = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));

// What a request's headers say before its body is read: the event's id and type where the headers name them, how it is
// signed, and what a generic webhook adds (its causal depth, its correlation). `signedPrefix`: what its signature covers
// before the body. `problem`: why it is refused (400) -- never whether a secret was right, which is told only once the
// body was read.
export interface HeaderReading {
  externalEventId: string | null;
  eventType: string | null;
  generic: GenericSignature | null;
  github: string | null;
  password: string | null;
  causalDepth: number;
  correlationId: string | null;
  signedPrefix: string;
  problem: string | null;
}

const NONE: HeaderReading = { externalEventId: null, eventType: null, generic: null, github: null, password: null, causalDepth: 0, correlationId: null, signedPrefix: "", problem: null };

// What a generic webhook's signature covers before its body: its time, then each header that says what the event is, as
// it was sent (nothing for one that was not), a line each.
const genericPrefix = (t: number, said: readonly (string | null)[]): string => `${[String(t), ...said.map((v) => v ?? "")].join("\n")}\n`;

function genericHeaders(h: HeaderBag): HeaderReading {
  const generic = parseOrbitSignature(one(h, "orbit-signature"));
  const id = one(h, "orbit-event-id");
  const type = one(h, "orbit-event-type");
  const depthText = one(h, "orbit-causal-depth");
  const depth = depthText === null ? 0 : /^\d{1,3}$/.test(depthText) ? Number(depthText) : -1;
  const correlation = one(h, "orbit-correlation-id");
  const problem =
    generic === null ? "Orbit-Signature must be t=<unix seconds>,v1=<hex HMAC-SHA256 of <t>, Orbit-Event-Id, Orbit-Event-Type, Orbit-Causal-Depth, Orbit-Correlation-Id and the body, a line each>"
    : !isExternalEventId(id) ? "Orbit-Event-Id must be 1-200 printable characters without spaces"
    : !isSourceEventType(type) ? "Orbit-Event-Type must be a letter or digit, then letters, digits or . _ : - / (at most 100)"
    : depth < 0 || depth > 100 ? "Orbit-Causal-Depth must be a whole number 0-100"
    : correlation !== null && !isExternalEventId(correlation) ? "Orbit-Correlation-Id must be 1-200 printable characters without spaces"
    : null;
  const signedPrefix = generic === null ? "" : genericPrefix(generic.t, [id, type, depthText, correlation]);
  return { ...NONE, generic, externalEventId: isExternalEventId(id) ? id : null, eventType: isSourceEventType(type) ? type : null, causalDepth: Math.max(0, depth), correlationId: correlation, signedPrefix, problem };
}

function gitHubHeaders(h: HeaderBag): HeaderReading {
  const github = parseGitHubSignature(one(h, "x-hub-signature-256"));
  const id = one(h, "x-github-delivery");
  const type = one(h, "x-github-event");
  const problem =
    github === null ? "X-Hub-Signature-256 must be sha256=<hex HMAC-SHA256 of the body>: set the webhook's secret"
    : !isExternalEventId(id) ? "X-GitHub-Delivery is missing"
    : !isSourceEventType(type) ? "X-GitHub-Event is missing"
    : null;
  return { ...NONE, github, externalEventId: isExternalEventId(id) ? id : null, eventType: isSourceEventType(type) ? type : null, problem };
}

export function readHeaders(kind: EventSourceKind, h: HeaderBag): HeaderReading {
  if (kind === "generic_webhook") return genericHeaders(h);
  if (kind === "github") return gitHubHeaders(h);
  if (kind === "azure_devops") {
    const password = basicPassword(one(h, "authorization"));
    return { ...NONE, password, problem: password === null ? "Send basic authentication whose password is the source's secret (the service hook's Basic authentication password)" : null };
  }
  return { ...NONE, problem: "An internal source takes no webhook" };
}

// Whether a generic webhook's signature time is within the source's tolerance of `nowMs`.
export const withinTolerance = (t: number, nowMs: number, toleranceSeconds: number): boolean => Math.abs(nowMs / 1000 - t) <= toleranceSeconds;

// An Azure DevOps service hook's event, read from its body: its own id and type, and when it happened (an ISO 8601
// instant, else not known: a time it says in another way, or of a year the database does not keep, is no time).
export function azureEventOf(body: unknown): { externalEventId: string; eventType: string; occurredAt: string | null } | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (!isExternalEventId(b.id) || !isSourceEventType(b.eventType)) return null;
  return { externalEventId: b.id, eventType: b.eventType, occurredAt: instantOf(b.createdDate) };
}

// An event more automated steps deep than this is kept, and nothing may come of it (`too_deep`).
export const MAX_DEPTH = AUTOMATION_LIMITS.maxCausalDepth;
