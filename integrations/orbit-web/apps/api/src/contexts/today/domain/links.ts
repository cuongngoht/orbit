// WHAT BECAME OF AN ITEM SINCE WORK WAS MADE OF IT (pure). A mission that was given is what it was given as: nothing that
// happens to the item later changes it. So whatever does is shown beside it, and when what the work is ABOUT is another
// than it was, the person is asked whether it goes on as it is.
import type { TodayChange, TodayEventType, TodayLinkedMission, TodayLinkedRequirement, TodayProvider, TodayTalk } from "@orbit-web/contracts";
import { inDays } from "./due.js";
import type { FoundItem } from "./entry.js";

// Each kind of change once: from what it was to what it is. What was changed back is no change.
export function foldedChanges(events: readonly TodayChange[]): TodayChange[] {
  const by = new Map<TodayEventType, TodayChange>();
  for (const e of events) {
    const first = by.get(e.type);
    by.set(e.type, first !== undefined && "from" in e.detail ? { ...e, detail: { ...e.detail, from: first.detail.from ?? null } } : e);
  }
  return [...by.values()].filter((e) => !("from" in e.detail) || e.detail.from !== e.detail.to).sort((a, b) => a.seq - b.seq);
}

// What the work is about: what the item says it is, when it is due, the code it is of -- and that it is over at its
// provider.
const ABOUT: readonly TodayEventType[] = ["title", "due", "base", "head", "round_ended"];

export const isAbout = (c: Pick<TodayChange, "type">): boolean => ABOUT.includes(c.type);

export interface Made {
  mission: Pick<TodayLinkedMission, "state"> | null;
  requirement: Pick<TodayLinkedRequirement, "state"> | null;
  followed: boolean;
}

// Whether what was made of it goes on: its mission is under way; or, before there is one, its requirement still stands.
export const goesOn = ({ mission, requirement, followed }: Made): boolean => !followed && (mission !== null ? mission.state === "open" : requirement !== null && (requirement.state === "draft" || requirement.state === "accepted"));

// What its person knew of an item when work was made of it, or when they last said that the work goes on as it is: the last
// that had happened to it, and -- of a conversation in which something waited -- when the last message was written.
export interface Known {
  knownSeq: number;
  knownMessageAt: string | null;
}

// Of a conversation, what was given is what was chosen in it: nothing said later changes that. But what somebody wrote since
// is not what was given away: it waits for the person until they caught up with it.
const wroteSince = ({ messages, lastAt }: TodayTalk, known: string | null): boolean => messages > 0 && lastAt !== null && (known === null || Date.parse(lastAt) > Date.parse(known));

// Whether the person has to look at what became of it since. `changes`: folded, the first first; `talk`: of a conversation,
// what waits in it now.
export const asksAgain = (made: Made & Pick<Known, "knownMessageAt">, changes: readonly TodayChange[], talk: TodayTalk | null): boolean =>
  goesOn(made) && (talk === null ? changes.some(isAbout) : wroteSince(talk, made.knownMessageAt));

// How people write down which item they mean: its page, and at GitHub its number behind the repository's name.
export function namesOf(i: Pick<FoundItem, "provider" | "url" | "place" | "label">): string[] {
  return [i.url, ...(i.provider === "github" && i.place !== "" && i.label.startsWith("#") ? [`${i.place}${i.label}`] : [])].filter((n) => n !== "");
}

// A link as its item's page shows it: with what became of the item since its person last looked, a date as the day it is.
export function linkView<L extends Made & Known>({ knownSeq, knownMessageAt, ...link }: L, events: readonly TodayChange[], i: { provider: TodayProvider; talk: TodayTalk | null }, timezone: string): Omit<L, keyof Known> & { changes: TodayChange[]; asks: boolean } {
  const changes = foldedChanges(events.filter((e) => e.seq > knownSeq));
  return { ...link, changes: changes.map((e) => inDays(e, i.provider, timezone)), asks: asksAgain({ ...link, knownMessageAt }, changes, i.talk) };
}
