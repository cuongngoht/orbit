// WHAT A DELIVERY SENDS (0.8.2): written by Orbit Web from records that never change -- the mission (its id, its title,
// the reference its requester gave it, where it came from), the hand-in its owner accepted (its id, revision, digest,
// when it was accepted) and that hand-in's files, each by name, kind, type, size and SHA-256 -- and nothing else: never
// an employee's words, never a file's content, never an input a requester sent. A receiver reads the files themselves
// where it may (the Enterprise API, for the service account whose request made the mission; Orbit Web, for a person).
//
// The same facts make the same bytes every time (the keys in one order, the files by name), so what is sent is exactly
// what was decided -- and approved: a delivery keeps its bytes, and their digest is part of what an approval binds. What
// it keeps is held to the column that keeps it: when the files listed would not fit, fewer are listed, and the rest are
// counted.
import { DELIVERY_EVENT_TYPE, DELIVERY_LISTED_ARTIFACTS, EMAIL_LIMITS, type DeliveredArtifact, type DeliveryWebhookBody, type MissionOriginKind } from "@orbit-web/contracts";

const NAME_CHARS = 200;
const TITLE_CHARS = 200;
const REF_CHARS = 200;
// What a delivery keeps of what it sends, at most (the column's own bound), and a mail's text, at most.
export const PAYLOAD_CHARS = 65_536;
const MAIL_TEXT_CHARS = EMAIL_LIMITS.outboundBodyChars;

export interface DeliveryFacts {
  deliveryId: string;
  missionId: string;
  title: string;
  externalRef: string | null;
  origin: { kind: MissionOriginKind; ref: string | null };
  handoff: { id: string; revision: number; digest: string; acceptedAt: string };
  artifacts: readonly DeliveredArtifact[];
}

// One line of text: control characters (a line break among them) and the marks that turn text around made spaces, half
// of a surrogate pair that has no other half made U+FFFD, the whole cut to `max` characters -- never inside a pair.
// eslint-disable-next-line no-control-regex -- control characters are what is replaced
const UNPRINTABLE = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029]/g;
const LONE_HALF = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
export const oneLine = (v: string, max: number): string => {
  const flat = v.replace(LONE_HALF, "\uFFFD").replace(UNPRINTABLE, " ").replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const end = /[\uD800-\uDBFF]/.test(flat.charAt(max - 2)) ? max - 2 : max - 1;
  return `${flat.slice(0, end)}…`;
};

const byName = (a: DeliveredArtifact, b: DeliveredArtifact): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

// What lists the most files -- the first DELIVERY_LISTED_ARTIFACTS by name at most, halved while what it makes does not
// fit -- the rest counted.
function fitted<T>(artifacts: readonly DeliveredArtifact[], make: (shown: readonly DeliveredArtifact[], left: number) => T, fits: (v: T) => boolean): T {
  const sorted = [...artifacts].sort(byName);
  let n = Math.min(sorted.length, DELIVERY_LISTED_ARTIFACTS);
  for (;;) {
    const v = make(sorted.slice(0, n), sorted.length - n);
    if (n === 0 || fits(v)) return v;
    n = Math.floor(n / 2);
  }
}

// A webhook's body: one JSON object, the same bytes for the same facts.
export function webhookBodyOf(f: DeliveryFacts): string {
  const mission = { id: f.missionId, title: oneLine(f.title, TITLE_CHARS), externalRef: f.externalRef === null ? null : oneLine(f.externalRef, REF_CHARS), origin: { kind: f.origin.kind, ref: f.origin.ref === null ? null : oneLine(f.origin.ref, REF_CHARS) } };
  const make = (shown: readonly DeliveredArtifact[], left: number): string => {
    const body: DeliveryWebhookBody = {
      deliveryId: f.deliveryId,
      type: DELIVERY_EVENT_TYPE,
      mission,
      result: {
        handoffId: f.handoff.id,
        revision: f.handoff.revision,
        digest: f.handoff.digest,
        acceptedAt: f.handoff.acceptedAt,
        artifacts: shown.map((a) => ({ id: a.id, name: oneLine(a.name, NAME_CHARS), kind: a.kind, mediaType: oneLine(a.mediaType, NAME_CHARS), size: a.size, sha256: a.sha256 })),
        artifactsNotListed: left,
      },
    };
    return JSON.stringify(body);
  };
  return fitted(f.artifacts, make, (s) => s.length <= PAYLOAD_CHARS);
}

export interface MailContent {
  subject: string;
  text: string;
}

// A mail's subject and text as a delivery keeps them: one JSON object, the same bytes for the same mail.
export const mailPayloadOf = (m: MailContent): string => JSON.stringify({ subject: m.subject, text: m.text });

// The mail a delivery kept (null: what it keeps is not one).
export function mailOfPayload(payload: string): MailContent | null {
  try {
    const v = JSON.parse(payload) as unknown;
    if (typeof v !== "object" || v === null) return null;
    const { subject, text } = v as Record<string, unknown>;
    return typeof subject === "string" && typeof text === "string" ? { subject, text } : null;
  } catch {
    return null;
  }
}

const sizeWords = (n: number): string => (n < 1024 ? `${n} bytes` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KiB` : `${(n / (1024 * 1024)).toFixed(1)} MiB`);

// A mail's subject and plain text: what was accepted and where to read it -- the same text for the same facts.
export function mailOf(f: DeliveryFacts, destinationName: string): MailContent {
  const title = oneLine(f.title, TITLE_CHARS);
  const make = (shown: readonly DeliveredArtifact[], left: number): MailContent => {
    const files = shown.map((a) => `- ${oneLine(a.name, NAME_CHARS)} (${oneLine(a.mediaType, NAME_CHARS)}, ${sizeWords(a.size)}, SHA-256 ${a.sha256})`);
    const text = [
      title,
      "",
      `Its result was accepted at ${f.handoff.acceptedAt} (hand-in revision ${f.handoff.revision}, digest ${f.handoff.digest}).`,
      `Mission: ${f.missionId}`,
      ...(f.externalRef === null ? [] : [`Reference: ${oneLine(f.externalRef, REF_CHARS)}`]),
      "",
      shown.length === 0 && left === 0 ? "Its accepted result has no files." : "Its accepted files:",
      ...files,
      ...(left > 0 ? [`- and ${left} more`] : []),
      "",
      `Orbit Web sent this for the delivery "${oneLine(destinationName, 80)}" of its account; the files are read in Orbit Web.`,
    ].join("\n");
    return { subject: oneLine(`Delivered: ${title}`, 200), text };
  };
  return fitted(f.artifacts, make, (m) => m.text.length <= MAIL_TEXT_CHARS && mailPayloadOf(m).length <= PAYLOAD_CHARS);
}
