// WHY SOMETHING FOUND IS WHERE IT IS (pure): a closed list, each with the sentence a person reads. What a reason rests on (a
// policy's decision, a number over its limit) is kept beside it by name, never in its words.
export const REASONS = {
  // ---- it was begun, or waits for somebody's yes
  started: "Work on it was begun.",
  policy_asks: "The account's policy asks for your approval before it begins.",
  asks_first: "It asks for your approval before it begins: its employee, or the responsibility, is set to.",
  approved: "You approved it: it begins in its turn.",
  unclear: "Its employee's AI read it: something has to be asked before it can be done, so you are asked first.",
  unsure: "Its employee's AI read it and is not sure what it is, so you are asked first.",
  // ---- somebody is at it already, or may be
  joined: "Its employee is at work on it already, for the same purpose: this is part of that.",
  linked: "Somebody is at work on it already, for the same purpose: nothing else is begun for it.",
  handed_in: "Work on it was handed in, and waits for you: nothing else is begun for it.",
  reassigned: "You gave it to somebody else.",
  seems_at_work: "A mission that goes on names it, and may be about it already: you are asked before anything else is begun.",
  // ---- nothing is to be done about it
  observed: "Its employee only observes: it is written down, and nothing is begun for it.",
  not_matching: "It is not what its responsibility looks for.",
  own_work: "It came of this responsibility's own work, or of its employee's other work of the same kind.",
  not_independent: "Its employee had a part in that work: somebody else has to judge it.",
  too_deep: "It came of work that began by itself, over and over: that ends here.",
  nothing_found: "There was nothing to do.",
  all_at_work: "Somebody is at work on everything there is to do, or did it already.",
  done_already: "It was done already, for the same purpose, and is as it was then.",
  nothing_in_it: "Its employee's AI read it: there is nothing in it for this responsibility to do.",
  missed: "Its time passed while nobody was there for it.",
  no_longer_so: "It is not so any more.",
  declined: "You did not approve it.",
  not_approved: "Nobody approved it in time.",
  start_failed: "It could not be begun.",
  // ---- not now
  not_now: "Its employee does not begin anything now.",
  paused: "Its responsibility is paused.",
  not_answered: "Nobody answered in time: you are asked again, if it is still so.",
  put_off: "You put it off.",
  taken_up: "You took it up again: it is looked at now.",
  prioritized: "You gave it another priority.",
  snoozed: "You snoozed it in your Orbit Today: nothing is begun on it before then.",
  waiting_on: "In your Orbit Today it waits for somebody: nothing is begun on it before that is over.",
  source_unavailable: "What it is about cannot be read now: that is not the same as nothing to do.",
  busy: "Its employee is at work already.",
  results_waiting: "Its earlier results wait for you: it begins nothing new until one is settled.",
  limit_hour: "Its employee began as much as it may in an hour.",
  limit_day: "Its employee began as much as it may in a day.",
  limit_minutes: "Its employee worked as long by itself as it may in a day.",
  limit_department: "What its department may begin by itself is begun.",
  limit_company: "What your employees may begin by themselves together is begun.",
  connection_limited: "The provider of its employee's AI said there is no more for now.",
  limit_responsibility: "Its responsibility began as much as it may in a day.",
  approvals_waiting: "Others of it wait for your approval already.",
  other_work_first: "Something else of its employee's goes first.",
  too_old: "What there is to do was read a while ago: it is read again before it begins.",
  taken: "Somebody began on part of what there is to do meanwhile: it is read again before it begins.",
  earlier_at_work: "Somebody is at work on it as it was before: it is looked at again when that is over.",
  asked_already: "The same waits to begin already: what was asked first goes first.",
  often: "Its responsibility was at work on this very thing again and again today: it waits before it is at it once more.",
  too_many: "So much came of one thing today that began by itself: what came last waits.",
  being_read: "Its employee's AI reads what was found before anything begins, one thing at a time.",
  // (Never kept: how what was just found stands among the others.)
  looked_at_next: "It is looked at next.",
  // ---- it cannot go on
  no_access: "Its employee may not know of it any more.",
  no_grant: "Nobody has said yes to what its responsibility says now.",
  not_ready: "Something it needs is not there.",
  policy_denies: "The account's policy does not let it begin.",
  same_failure: "It still fails just the same after everything that was done about it: nothing more is begun on it by itself.",
  not_read: "Its employee's AI could not be asked what it is.",
  not_understood: "What its employee's AI said of it cannot be used.",
  went_wrong: "Something went wrong in Orbit Web while it was looked at.",
  // ---- something else stands in its place
  ended: "Its responsibility has ended.",
  later_time: "A later time of it came before it began.",
  newer: "Something newer about the same thing was found.",
  found_again: "It was found again, as it stands now.",
  switched_off: "It was switched off.",
  changed: "What its responsibility may reach or do changed.",
  handed_over: "Its responsibility was handed over to somebody else.",
  employee_left: "Its employee no longer works here.",
  retired: "Its responsibility was retired.",
  called_off: "You called it off.",
} as const;
export type ReasonCode = keyof typeof REASONS;
export interface Reason {
  code: ReasonCode;
  words: string;
}

export const reasonOf = (code: ReasonCode, words: string = REASONS[code]): Reason => ({ code, words: words.slice(0, 500) });
