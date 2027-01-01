// WHY SOMETHING FOUND IS WHERE IT IS (pure): a closed list, each with the sentence a person reads. What a reason rests on (a
// policy's decision, a number over its limit) is kept beside it by name, never in its words.
export const REASONS = {
  started: "Work on it was begun.",
  policy_asks: "The account's policy asks for your approval before it begins.",
  declined: "You did not approve it.",
  not_approved: "Nobody approved it in time.",
  start_failed: "It was approved, and could not be begun.",
  switched_off: "Its responsibility was switched off.",
  changed: "What its responsibility may reach or do changed.",
  handed_over: "Its responsibility was handed over to somebody else.",
  employee_left: "Its employee no longer works here.",
  retired: "Its responsibility was retired.",
} as const;
export type ReasonCode = keyof typeof REASONS;

export const reasonOf = (code: ReasonCode, words: string = REASONS[code]): { code: ReasonCode; words: string } => ({ code, words: words.slice(0, 500) });
