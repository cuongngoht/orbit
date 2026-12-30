// WHAT STANDS IN THE WAY OF WHAT GOES ON BY ITSELF (Activity domain, pure; ADR 0067): what it is, since when, what puts it
// right and where. One thing that stands in the way of several is one trouble, and several things that stand still for one
// reason are one trouble with the names of all of them: a person deals with a cause once.
import { ACTIVITY_FEATURES, ACTIVITY_NAMES, type ActivityFeature, type ActivityPlace, type ActivityRemedy, type ActivityTroubleView, type ActivityWork, type RequeueDeadLetterRequest } from "@orbit-web/contracts";

export interface Trouble {
  // The cause: troubles of one group are one.
  group: string;
  name: string | null;
  work: ActivityWork | null;
  code: string;
  why: string;
  since: string | null;
  tries: number;
  nextAt: string | null;
  remedy: ActivityRemedy;
  place: ActivityPlace | null;
  again: RequeueDeadLetterRequest | null;
}

// What most of them say nothing of.
export const PLAIN = { work: null, since: null, tries: 0, nextAt: null, again: null } as const;

export const newest = (times: readonly (string | null)[]): string | null => times.filter((t) => t !== null).sort().at(-1) ?? null;
export const soonest = (times: readonly (string | null)[]): string | null => times.filter((t) => t !== null).sort()[0] ?? null;

interface Met {
  feature: ActivityFeature | null;
  trouble: Trouble;
}

// The names of the first few; since the one that has stood still the longest; gone on with as soon as the first of them is.
function together(group: string, met: readonly Met[]): ActivityTroubleView {
  const all = met.map((m) => m.trouble);
  const [t] = all as [Trouble, ...Trouble[]];
  const names = [...new Set(all.flatMap((x) => x.name ?? []))].sort((a, b) => a.localeCompare(b, "en"));
  return {
    key: group,
    features: ACTIVITY_FEATURES.filter((f) => met.some((m) => m.feature === f)),
    names: names.slice(0, ACTIVITY_NAMES),
    more: Math.max(0, names.length - ACTIVITY_NAMES),
    work: t.work,
    code: t.code,
    why: t.why,
    since: soonest(all.map((x) => x.since)),
    tries: Math.max(...all.map((x) => x.tries)),
    nextAt: soonest(all.map((x) => x.nextAt)),
    remedy: t.remedy,
    place: t.place,
    again: t.again,
  };
}

const inOrder = (a: string, b: string): number => Number(a > b) - Number(a < b);
// What a person can put right comes first, what has stood still the longest at its head and what nobody knows the beginning of
// at its end; what goes on by itself after.
const order = (a: ActivityTroubleView, b: ActivityTroubleView): number =>
  Number(a.remedy === "wait") - Number(b.remedy === "wait") || Number(a.since === null) - Number(b.since === null) || inOrder(a.since ?? "", b.since ?? "") || inOrder(a.key, b.key);

export function troublesOf(standings: readonly { feature: ActivityFeature | null; troubles: readonly Trouble[] }[]): ActivityTroubleView[] {
  const groups = new Map<string, Met[]>();
  for (const { feature, troubles } of standings) for (const trouble of troubles) groups.set(trouble.group, [...(groups.get(trouble.group) ?? []), { feature, trouble }]);
  return [...groups].map(([group, met]) => together(group, met)).sort(order);
}
