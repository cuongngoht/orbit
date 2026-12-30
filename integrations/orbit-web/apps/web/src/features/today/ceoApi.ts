// THE OWNER'S DAY WITH THEIR CEO, AS THE PAGES ASK FOR IT (0.9.0, F6): how a plan of the day stands, the plan itself, what the
// owner does with it, and what they allow their CEO. What is changed names the version it was read at (`If-Match`).
import type { ApplyCeoPlan, CeoDaySettings, CeoDaySettingsView, CeoDayView, CeoPlanView } from "@orbit-web/contracts";
import { get, ifMatch, send } from "../../services/api";

const BASE = "/api/executive/day";
const plan = (id: string): string => `${BASE}/plans/${encodeURIComponent(id)}`;

export const ceoDay = {
  day: (signal?: AbortSignal) => get<CeoDayView>(BASE, signal),
  prepare: () => send<CeoDayView>("POST", `${BASE}/prepare`),
  plan: (id: string, signal?: AbortSignal) => get<CeoPlanView>(plan(id), signal),
  // These times are set aside, all of them or none; or the plan is put away.
  take: (p: CeoPlanView, lines: ApplyCeoPlan["lines"]) => send<CeoPlanView>("POST", `${plan(p.id)}/apply`, { lines }, ifMatch(p.version)),
  putAway: (p: CeoPlanView) => send<CeoPlanView>("POST", `${plan(p.id)}/dismiss`, undefined, ifMatch(p.version)),
  settings: (signal?: AbortSignal) => get<CeoDaySettingsView>(`${BASE}/settings`, signal),
  // `version`: of the settings that were read (0: nothing was ever chosen).
  save: (s: CeoDaySettings, version: number) => send<CeoDaySettingsView>("PUT", `${BASE}/settings`, s, ifMatch(version)),
};
