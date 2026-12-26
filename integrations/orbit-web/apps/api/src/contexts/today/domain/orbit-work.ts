// WHAT OF ORBIT'S OWN WAITS FOR SOMEBODY, as Orbit Today speaks of it: a decision a person owes, an approval asked of them,
// a result a lead reviews, a mail nobody knows the fate of. Each stays where it is decided -- Needs me, Governance, the
// mission, the mailbox -- and is read there every time; what is here is only how it is called and what is said of it.

export const ORBIT_WORK_KINDS = ["decision", "approval", "review", "email"] as const;
export type OrbitWorkKind = (typeof ORBIT_WORK_KINDS)[number];

export interface EmployeeNamed {
  id: string;
  name: string;
}

export interface OrbitWork {
  // The same for as long as it is the same thing: what a person kept of their own about it is kept by this.
  key: string;
  kind: OrbitWorkKind;
  // Which one of its kind, in its owner's own word: a Needs me item's kind, the action an approval is for, where a lead's
  // review stands, what became of a mail.
  type: string;
  title: string;
  // Why it waits, in its owner's own words (null: what it is says so).
  reason: string | null;
  mission: { id: string; title: string } | null;
  assignmentId: string | null;
  // Whose turn it is (null: the person's).
  turn: EmployeeNamed | null;
  // Whose work goes on once it is settled (null: nobody's by name).
  waiting: EmployeeNamed | null;
  // What a person decides first for it to go on: the keys of those decisions, each in the list by itself.
  needs: string[];
  since: string;
  // A real deadline of it, or none.
  dueAt: string | null;
  // Something to read and put away: nothing is decided, and nobody waits.
  notice: boolean;
}

export const orbitKey = (kind: OrbitWorkKind, id: string): string => `orbit:${kind}:${id}`;

const KEY = /^orbit:([a-z]+):([A-Za-z0-9-]{1,80})$/;

// What a key names (null: nothing of Orbit's own).
export function orbitKeyOf(key: string): { kind: OrbitWorkKind; id: string } | null {
  const m = KEY.exec(key);
  const kind = m?.[1] as OrbitWorkKind | undefined;
  return m === null || kind === undefined || !ORBIT_WORK_KINDS.includes(kind) ? null : { kind, id: m[2] as string };
}
