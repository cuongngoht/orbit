// WHAT A MISSION'S END MAKES OF THE NOTES ITS WORK LEFT (Employee intelligence, 0.8.2): pure. A note taken with a hand-in
// waits, validated, for its mission to end; then
//   - the mission completed (its owner accepted its result): a note taken with the hand-in its work had accepted is
//     ACCEPTED -- a part's as much as the root's, since the owner accepted the result its parts make up -- and every other
//     is DISCARDED (another hand-in of its work was accepted, or none was);
//   - the mission cancelled or failed: every note is discarded;
//   - still open: a note of work that was cancelled, or failed, is discarded; the rest wait (a part its lead accepted is
//     not yet what a person accepted).
// Only a validated note moves: a refused one stays refused, and one that already moved never moves back.

export type MissionEnd = "open" | "completed" | "cancelled" | "failed";

export interface NoteToSettle {
  id: string;
  assignmentId: string;
  revision: number;
  state: string;
}

export interface WorkFacts {
  // The work's state, as Work keeps it (COMPLETED, CANCELLED, FAILED_FINAL, ...).
  state: string;
  // The revision of its hand-in that was accepted (null: none was).
  acceptedRevision: number | null;
}

export type Settled = { id: string; state: "accepted" | "discarded"; reason: string };

const MISSION_ENDED: Record<Exclude<MissionEnd, "open" | "completed">, string> = {
  cancelled: "Its mission was cancelled: nothing of its work was accepted.",
  failed: "Its mission failed: nothing of its work was accepted.",
};

const WORK_ENDED: Record<string, string> = {
  CANCELLED: "Its work was cancelled.",
  FAILED_FINAL: "Its work failed.",
};

export function settle(mission: MissionEnd, notes: readonly NoteToSettle[], work: ReadonlyMap<string, WorkFacts>): Settled[] {
  const out: Settled[] = [];
  for (const n of notes) {
    if (n.state !== "validated") continue;
    const w = work.get(n.assignmentId) ?? null;
    const moved = settleOne(mission, n, w);
    if (moved !== null) out.push({ id: n.id, ...moved });
  }
  return out;
}

function settleOne(mission: MissionEnd, n: NoteToSettle, w: WorkFacts | null): Omit<Settled, "id"> | null {
  if (mission === "cancelled" || mission === "failed") return { state: "discarded", reason: MISSION_ENDED[mission] };
  if (mission === "completed") {
    if (w !== null && w.acceptedRevision === n.revision) return { state: "accepted", reason: `Its mission's result was accepted, with hand-in ${n.revision} of its work.` };
    if (w !== null && w.acceptedRevision !== null) return { state: "discarded", reason: `Hand-in ${w.acceptedRevision} of its work was accepted, not hand-in ${n.revision}.` };
    return { state: "discarded", reason: "No hand-in of its work was accepted when its mission's result was." };
  }
  const ended = w === null ? undefined : WORK_ENDED[w.state];
  return ended === undefined ? null : { state: "discarded", reason: ended };
}
