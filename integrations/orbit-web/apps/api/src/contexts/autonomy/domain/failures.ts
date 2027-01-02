// THE SAME FAILURE AGAIN (pure). A check that fails is found again with every commit it fails at, and on every branch; what
// went wrong in it is one thing for as long as it goes wrong in the same way (its mark: automation/domain/run-failure.ts). So
// that is asked about like the check itself -- is somebody at it, was it handed in -- and about one thing more: how often it
// was worked on before. What still fails just the same after as many tries as its employee may make is not tried once more by
// itself: the next would come to the same, and a person looks.
import { runAt, type RunAt } from "../../automation/domain/run-failure.js";
import { alreadyOf, type Work } from "./already.js";
import { ASKED_STILL, type Fresh, type Verdict } from "./evaluation.js";
import { isOneThing, type Occurrence, type OccurrenceFacts } from "./occurrence.js";
import { reasonOf, type ReasonCode } from "./reasons.js";

const DAY = 86_400_000;
// How far back a try at it counts: what went wrong the same way months ago may have come back for another reason.
const TRIED_DAYS = 14;
export const triedSince = (now: number): string => new Date(now - TRIED_DAYS * DAY).toISOString();

const SUBJECT = "failure:";
const isMark = (v: unknown): v is string => typeof v === "string" && v !== "";
// What went wrong in it, as a thing somebody works on (null: nobody could read that, or it is nothing that runs).
export const failureOf = (o: Pick<Occurrence, "facts">): string | null => (isMark(o.facts.failure) ? `${SUBJECT}${o.facts.failure}` : null);

// The run to read that of (null: there is none, or it was read).
export const unreadRun = (o: Pick<Occurrence, "what" | "workType" | "url" | "facts">): RunAt | null => (isOneThing(o) && o.workType === "check" && o.url !== null && failureOf(o) === null ? runAt(o.url) : null);
// What is known of it once it was: its mark, and what it said.
export const factsOfFailure = ({ mark, words }: { mark: string | null; words: string | null }): OccurrenceFacts => (mark === null || words === null ? {} : { failure: mark, failed: words });

// Its facts as it stands now. (What went wrong in a run is so for as long as it is that run of that commit.)
export function withFailure(was: Pick<Occurrence, "url" | "facts">, is: Fresh): OccurrenceFacts {
  const { failure, failed } = was.facts;
  return was.url === is.url && was.facts.commit === is.facts.commit && isMark(failure) ? { ...is.facts, failure, ...(failed === undefined ? {} : { failed }) } : is.facts;
}

const WORDS: Partial<Record<ReasonCode, string>> = {
  joined: "Its employee is at work on the same failure already: this is part of that.",
  linked: "Somebody is at work on the same failure already: nothing else is begun for it.",
  handed_in: "Work on the same failure was handed in, and waits for you: nothing else is begun for it.",
  done_already: "The same failure was worked on since this was found: nothing else is begun for it.",
};

export interface Tries {
  // How often somebody began to work on it lately, and how often its employee may.
  begun: number;
  most: number;
}

// What becomes of something that fails as it did before, by the work there is about that (null: nobody is at it, and it may be
// worked on once more). (Whoever is at it is at the same, whichever commit they began on.)
export function sameFailure(o: Pick<Occurrence, "round" | "foundAt">, works: readonly Work[], { begun, most }: Tries, now: number): Verdict | null {
  const said = alreadyOf(o, works.map((w) => (w.stands === "at_work" || w.stands === "handed_in" ? { ...w, round: o.round } : w)), now);
  if (said !== null) return "reason" in said ? { ...said, reason: { ...said.reason, words: WORDS[said.reason.code] ?? said.reason.words } } : said;
  if (begun < most) return null;
  return { to: "BLOCKED", reason: reasonOf("same_failure", `It still fails just the same after ${begun === 1 ? "work" : `${begun} pieces of work`} on it: nothing more is begun on it by itself. Look at what was handed in, and have it tried once more, or call it off.`), failure: "HUMAN_DECISION", until: now + ASKED_STILL };
}

// Which time somebody works on it, told to whoever does (nothing, at the first).
export const triedBefore = ({ begun, most }: Tries): OccurrenceFacts => (begun === 0 ? {} : { attempt: begun + 1, attempts: Math.max(most, begun + 1) });
