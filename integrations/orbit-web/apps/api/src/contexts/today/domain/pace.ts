// WHEN A SOURCE IS READ NEXT (pure).
const MINUTE = 60_000;

// Read, or being read: a whole interval after it began.
export const afterReading = (now: number, minutes: number): string => new Date(now + minutes * MINUTE).toISOString();

// Not read: sooner than its interval, later each time it fails again, and never two of them at one moment (a quarter of
// jitter either way) -- nor before a pause the provider asked for.
export function afterFailure(now: number, minutes: number, failures: number, pauseMs: number | null, random: () => number = Math.random): string {
  const wait = Math.min(minutes * MINUTE, MINUTE * 2 ** Math.min(16, Math.max(0, failures - 1))) * (0.75 + random() * 0.5);
  return new Date(now + Math.round(Math.max(wait, pauseMs ?? 0))).toISOString();
}
