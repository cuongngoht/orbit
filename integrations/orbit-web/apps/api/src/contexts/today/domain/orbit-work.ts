// WHAT OF ORBIT'S OWN WAITS FOR SOMEBODY, as Orbit Today speaks of it: a decision a person owes, an approval asked of them,
// a result a lead reviews, a mail or a Teams message nobody knows the fate of. Each stays where it is decided -- Needs me,
// Governance, the mission, the mailbox, the Teams account -- and is read there every time; what is here is only how it is
// called and what is said of it.
import { TODAY_ORBIT_KINDS, type FactoryCheckProvider, type FactoryDeliveryReviewView, type MissionState, type TodayOrbitKind } from "@orbit-web/contracts";

export interface EmployeeNamed {
  id: string;
  name: string;
}

// Whose move something is: one of the company's employees, or (null) nobody of it.
export interface Mover {
  id: string | null;
  name: string;
}

export interface MissionNamed {
  id: string;
  title: string;
  state: MissionState;
}

export interface OrbitWork {
  // The same for as long as it is the same thing: what a person kept of their own about it is kept by this.
  key: string;
  kind: TodayOrbitKind;
  // Which one of its kind, in its owner's own word: a Needs me item's kind, the action an approval is for, where a lead's
  // review stands, what became of a mail or a message.
  type: string;
  title: string;
  // Why it waits, in its owner's own words (null: what it is says so).
  reason: string | null;
  mission: MissionNamed | null;
  assignmentId: string | null;
  // Whose turn it is (null: the person's).
  turn: Mover | null;
  // Whose work goes on once it is settled (null: nobody's by name).
  waiting: EmployeeNamed | null;
  // What a person decides first for it to go on: the keys of those decisions, each in the list by itself.
  needs: string[];
  since: string;
  // A real deadline of it, or none.
  dueAt: string | null;
  // Something to read and put away: nothing is decided, and nobody waits.
  notice: boolean;
  // How it was settled, and when (null: it waits still).
  settled: { at: string; how: string } | null;
}

export const orbitKey = (kind: TodayOrbitKind, id: string): string => `orbit:${kind}:${id}`;

const CHECKED_BY: Record<FactoryCheckProvider, string> = { github_actions: "GitHub", azure_pipelines: "Azure DevOps" };

// WHAT COMES BEFORE THE PERSON'S WORD ON A RESULT OF THE FACTORY'S, as its delivery stands now. It is not theirs to decide
// on while its provider still checks it, or while Orbit Web opens its pull request or looks for it; nor before another
// decision of their own about it, which is listed by itself (`settles`: those that say what became of it). Anything else
// that is short of it is theirs: they have it done, or have the work done again.
export function aheadOf(delivery: FactoryDeliveryReviewView | undefined, settles: readonly string[]): Pick<OrbitWork, "turn" | "needs"> {
  if (delivery === undefined) return { turn: null, needs: [] };
  const { next, pullRequest, checks } = delivery;
  if (next.whose === "provider") return { turn: { id: null, name: CHECKED_BY[checks.required[0]?.provider ?? "github_actions"] }, needs: [] };
  if (next.whose === "orbit") return { turn: { id: null, name: "Orbit Web" }, needs: [] };
  if (next.move === "approve" && pullRequest.approvalId !== null) return { turn: null, needs: [orbitKey("approval", pullRequest.approvalId)] };
  return { turn: null, needs: next.move === "settle" ? [...settles] : [] };
}

const KEY = /^orbit:([a-z]+):([A-Za-z0-9-]{1,80})$/;

// What a key names (null: nothing of Orbit's own).
export function orbitKeyOf(key: string): { kind: TodayOrbitKind; id: string } | null {
  const m = KEY.exec(key);
  const kind = m?.[1] as TodayOrbitKind | undefined;
  return m === null || kind === undefined || !TODAY_ORBIT_KINDS.includes(kind) ? null : { kind, id: m[2] as string };
}
