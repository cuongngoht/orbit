// The person's own day (0.9.0, F4), as more than one page of Orbit Today needs it: where a briefing is, and what of their
// preferences is theirs to say.
import type { TodayPreferences, TodayPreferencesView } from "@orbit-web/contracts";
import { browserTimeZone } from "../../components/TimeZoneSelect";

const BRIEFING = "briefing:";

// A briefing's place on Orbit Today, beside the things' own (`#/office/today/briefing:<its day>`).
export const briefingKey = (period: string): string => `${BRIEFING}${period}`;
export const briefingIn = (item: string): string | null => (item.startsWith(BRIEFING) ? item.slice(BRIEFING.length) : null);

// An account is in UTC until somebody says another zone: until they do, the one this browser is in is the likelier.
export const likelyZone = (p: TodayPreferencesView): string => (p.saved || p.timezone !== "UTC" ? p.timezone : browserTimeZone());

// What is saved of them: the rest is the server's to say.
export function preferencesOf(p: TodayPreferencesView): TodayPreferences {
  const { saved: _saved, nextBriefing: _nextBriefing, updatedAt: _updatedAt, version: _version, ...theirs } = p;
  return theirs;
}
