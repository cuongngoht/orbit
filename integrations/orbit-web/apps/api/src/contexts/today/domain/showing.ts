// WHAT MAY BE SHOWN OF WHAT WAS FOUND, AND HOW MUCH THERE IS OF IT (pure). Orbit read it with a person's right to read it at
// that moment. It shows it for as long as that right is proven: their sign-in is honoured, the source is watched, and the
// provider let them read it lately. Past that it is kept and not shown -- and that there is something not shown is said, as
// are the sources that were not read: a list that is short must not look like a day that is done.
import { TODAY_PROOF_HOURS, type TodayConnectionState, type TodaySourceStanding, type TodaySourceView } from "@orbit-web/contracts";

const HOUR = 3_600_000;
// A reading takes a while and waits its turn: a source is late once it missed two of them, and a little.
const LATE_AFTER = { readings: 2, ms: 10 * 60_000 };

export type Watched = Pick<TodaySourceView, "state" | "lastSuccessAt" | "failures" | "trouble" | "syncMinutes">;

export const proves = (s: Pick<Watched, "state" | "lastSuccessAt">, connection: TodayConnectionState, now: number): boolean =>
  connection === "connected" && s.state === "active" && s.lastSuccessAt !== null && now - Date.parse(s.lastSuccessAt) <= TODAY_PROOF_HOURS * HOUR;

// How a source stands. What the person did comes first, then what stops every reading of it, then how the last one went.
export function standingOf(s: Watched, connection: TodayConnectionState, usualMinutes: number, now: number): TodaySourceStanding {
  if (s.state === "paused") return "paused";
  if (connection !== "connected") return "signed_out";
  if (s.state === "access_lost" || s.state === "unconfirmed") return s.state;
  if (s.trouble !== null || s.failures > 0) return "failing";
  if (s.lastSuccessAt === null) return "reading";
  const late = LATE_AFTER.readings * (s.syncMinutes ?? usualMinutes) * 60_000 + LATE_AFTER.ms;
  return now - Date.parse(s.lastSuccessAt) > late ? "late" : "updated";
}
