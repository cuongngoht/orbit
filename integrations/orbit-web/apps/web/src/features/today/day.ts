// The person's own day (0.9.0, F4 and F6), as more than one page of Orbit Today needs it: where a briefing and a plan of
// their CEO's are, what of their preferences is theirs to say, and a time of day in minutes.
import type { CeoDaySettings, CeoDaySettingsView, TodayPreferences, TodayPreferencesView } from "@orbit-web/contracts";
import { browserTimeZone } from "../../components/TimeZoneSelect";

const BRIEFING = "briefing:";

// A briefing's place on Orbit Today, beside the things' own (`#/office/today/briefing:<its day>`).
export const briefingKey = (period: string): string => `${BRIEFING}${period}`;
export const briefingIn = (item: string): string | null => (item.startsWith(BRIEFING) ? item.slice(BRIEFING.length) : null);

// And a plan's (`#/office/today/plan:<its id>`).
const PLAN = "plan:";
export const planKey = (id: string): string => `${PLAN}${id}`;
export const planIn = (item: string): string | null => (item.startsWith(PLAN) ? item.slice(PLAN.length) : null);

// A time of day as an input has it (HH:MM), and the minutes since midnight.
const HOUR = 60;
export const minutesOf = (time: string): number => Number(time.slice(0, 2)) * HOUR + Number(time.slice(3, 5));
export const timeOf = (minutes: number): string => `${String(Math.floor(minutes / HOUR)).padStart(2, "0")}:${String(minutes % HOUR).padStart(2, "0")}`;

// An account is in UTC until somebody says another zone: until they do, the one this browser is in is the likelier.
export const likelyZone = (p: TodayPreferencesView): string => (p.saved || p.timezone !== "UTC" ? p.timezone : browserTimeZone());

// What is saved of what their CEO is given; and of their preferences: the rest is the server's to say.
export function settingsOf(v: CeoDaySettingsView): CeoDaySettings {
  const { saved: _saved, updatedAt: _updatedAt, version: _version, runsOn: _runsOn, noneRuns: _noneRuns, connected: _connected, briefing: _briefing, ...theirs } = v;
  return theirs;
}
export function preferencesOf(p: TodayPreferencesView): TodayPreferences {
  const { saved: _saved, nextBriefing: _nextBriefing, updatedAt: _updatedAt, version: _version, ...theirs } = p;
  return theirs;
}
