// What Orbit does by itself, as Settings › Activity reads it (0.9.0): each thing where it stands, one that stands in the way,
// and one line of what ran.
import { ACTIVITY_FEATURES, type ActivityEntryView, type ActivityFeature, type ActivityFeatureView, type ActivityLogPage, type ActivityPlace, type ActivityTroubleView, type ActivityView } from "@orbit-web/contracts";

export const ACTIVITY_AS_OF = "2026-11-26T03:00:00.000Z";
export const CORRELATION_ONE = "8313f9d4-72a2-4959-a780-1eddc7b22210";

const PLACES: Record<ActivityFeature, ActivityPlace["page"]> = { reading: "connections", teams: "connections", briefings: "today_settings", reminders: "today_settings", ceo: "ceo_settings", rules: "rule", reviews: "rule", deliveries: "factory", sending: "connectors" };

export const activityFeature = (feature: ActivityFeature, over: Partial<ActivityFeatureView> = {}): ActivityFeatureView => ({ feature, state: "unset", atWork: false, watched: null, lastAt: null, nextAt: null, lateMinutes: 0, place: { page: PLACES[feature], id: null }, ...over });

export const activityTrouble = (over: Partial<ActivityTroubleView> = {}): ActivityTroubleView => ({
  key: "source:1:access:access_lost",
  features: ["reading"],
  names: ["acme/two"],
  more: 0,
  work: null,
  code: "access_lost",
  why: "It may not be read there any more.",
  since: null,
  tries: 0,
  nextAt: null,
  remedy: "access",
  place: { page: "connections", id: null },
  again: null,
  ...over,
});

export const activityView = (over: Partial<ActivityView> = {}): ActivityView => ({
  features: ACTIVITY_FEATURES.map((f) => activityFeature(f)),
  withheld: [],
  troubles: [],
  queue: { waiting: 0, running: 0, retrying: 0, later: 0, oldestAt: null, ai: { running: 0, waiting: 0, oldestAt: null, atOnce: null } },
  allowances: [],
  asOf: ACTIVITY_AS_OF,
  ...over,
});

export const activityEntry = (over: Partial<ActivityEntryView> = {}): ActivityEntryView => ({
  id: "5a000000-0000-4000-8000-000000000001",
  feature: "reading",
  kind: "reading",
  provider: "github",
  name: "octo-ann",
  detail: "schedule",
  result: "done",
  code: null,
  why: null,
  askedAt: "2026-11-26T02:30:00.000Z",
  beganAt: "2026-11-26T02:30:02.000Z",
  endedAt: "2026-11-26T02:30:07.000Z",
  tries: null,
  parts: { done: 5, all: 5 },
  requests: { made: 12, again: 0 },
  place: { page: "connections", id: null },
  correlationId: CORRELATION_ONE,
  ...over,
});

export const activityLog = (entries: ActivityEntryView[] = [], over: Partial<ActivityLogPage> = {}): ActivityLogPage => ({ entries, nextCursor: null, withheld: [], asOf: ACTIVITY_AS_OF, ...over });
