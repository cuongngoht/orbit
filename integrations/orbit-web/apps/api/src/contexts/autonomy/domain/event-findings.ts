// WHAT AN EVENT SOURCE OF AUTOMATION TOOK, AS SOMETHING FOUND (pure). An event is a piece of news: it is found once, by the
// one id it is kept under, however often its source sent it. What it said is kept beside it as the few plain fields a rule
// could read of it -- those the responsibility asks about first, and the rest while there is room.
import { WEBHOOK_FIELD_PREFIX, type ConditionGroup, type EventProjection } from "@orbit-web/contracts";
import type { Found, OccurrenceFacts } from "./occurrence.js";

// An event as it is kept.
export interface EventTaken {
  id: string;
  eventType: string;
  receivedAt: string;
  projection: EventProjection | null;
  causalDepth: number;
  correlationId: string | null;
}

// The fields a responsibility's conditions ask about.
export const askedFields = (g: ConditionGroup): string[] => ("all" in g ? g.all : g.any).flatMap((n) => ("field" in n ? [n.field] : askedFields(n)));

const utf8 = new TextEncoder();
const ROOM = 12_000;
const LONG = 1_000;
const short = (v: unknown): unknown => (typeof v === "string" && v.length > LONG ? `${v.slice(0, LONG - 1)}…` : v);

// What an event said, as facts under `event.`: whole where a condition asks about it (it is compared as it is).
export function saidOf(p: EventProjection | null, asked: readonly string[]): OccurrenceFacts {
  const out: OccurrenceFacts = {};
  let left = ROOM;
  const keep = (path: string, v: unknown): void => {
    const cost = utf8.encode(JSON.stringify([path, v])).length;
    if (cost > left || Object.hasOwn(out, path)) return;
    left -= cost;
    out[path] = v as OccurrenceFacts[string];
  };
  const fields = Object.entries(p ?? {});
  const wanted = new Set(asked);
  for (const [k, v] of fields) if (wanted.has(`${WEBHOOK_FIELD_PREFIX}${k}`)) keep(`${WEBHOOK_FIELD_PREFIX}${k}`, v);
  for (const [k, v] of fields) keep(`${WEBHOOK_FIELD_PREFIX}${k}`, Array.isArray(v) ? v.map(short) : short(v));
  return out;
}

export function ofWebhook(e: EventTaken, source: { id: string; name: string }, asked: readonly string[]): Found {
  return {
    subject: `event:${e.id}`, round: "1", what: "webhook.received", workType: "webhook", title: `${source.name}: ${e.eventType}`.slice(0, 300), url: null, facts: saidOf(e.projection, asked),
    source: `event_source:${source.id}`, entry: e.id, correlationId: e.correlationId ?? `event:${e.id}`, causalDepth: e.causalDepth, reference: source.name.slice(0, 200), repositories: [],
  };
}
