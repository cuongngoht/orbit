// WHAT ORBIT DOES BY ITSELF, AS SETTINGS › ACTIVITY ASKS FOR IT (0.9.0): where each thing stands, what ran, and -- the one
// thing that is done from there -- that what Orbit gave up on is tried again.
import type { ActivityFeature, ActivityLogPage, ActivityResult, ActivityView, OfficeArea, RequeueDeadLetterRequest } from "@orbit-web/contracts";
import { get, send } from "../../services/api";

// Whose changes move what is told there.
export const ACTIVITY_AREAS: readonly OfficeArea[] = ["today", "automation", "email", "teams", "missions", "inbox", "connections", "objectives", "intelligence"];

export interface LogQuery {
  feature: ActivityFeature | null;
  result: ActivityResult | null;
}

function logPath({ feature, result }: LogQuery, cursor: string | null): string {
  const p = new URLSearchParams();
  if (feature !== null) p.set("feature", feature);
  if (result !== null) p.set("result", result);
  if (cursor !== null) p.set("cursor", cursor);
  p.set("limit", "20");
  return `/api/activity/log?${p.toString()}`;
}

export const activity = {
  standing: (signal?: AbortSignal) => get<ActivityView>("/api/activity", signal),
  log: (q: LogQuery, cursor: string | null, signal?: AbortSignal) => get<ActivityLogPage>(logPath(q, cursor), signal),
  again: (what: RequeueDeadLetterRequest) => send<{ requeued: true }>("POST", "/api/office/dead-letters/requeue", what),
};
