// WHAT AN OWNER ASKS THEIR CEO OF THEIR DAY (0.9.0, F6), ready to be said: each has a name of its own in the address
// (`#/ceo?ask=<name>`), and begins a conversation as the person's own message -- which they read, change and send.
import type { MessageKey } from "../../i18n";
import { hrefOf } from "../../hooks/useHashRoute";

export const DAY_QUESTIONS = ["before", "waiting", "missions", "afternoon"] as const;
export type DayQuestion = (typeof DAY_QUESTIONS)[number];

export const QUESTION_TEXT: Readonly<Record<DayQuestion, MessageKey>> = {
  before: "executive.ask.before",
  waiting: "executive.ask.waiting",
  missions: "executive.ask.missions",
  afternoon: "executive.ask.afternoon",
};

// An address nobody can have been given asks nothing.
export const questionIn = (v: string | null | undefined): DayQuestion | null => DAY_QUESTIONS.find((q) => q === v) ?? null;

export const askHref = (ask: DayQuestion): string => hrefOf({ view: { view: "ceo", conversationId: null, ask }, settings: null });
