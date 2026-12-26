// WHAT TIME IT IS, as a port (0.9.0). What turns on an hour a person chose -- a briefing at 08:00, a reminder at 13:30, a
// review that waited four hours -- asks this clock and never the machine's, so a test moves the time instead of waiting
// for it. What only records when something happened (an audit record, a row's own dates) goes on taking the machine's.
//
// A job is never put off by this clock: the queue claims by the database's own time. What is due is found by a sweep that
// asks it, and its job is due at once.
export interface Clock {
  now(): Date;
}

export const CLOCK = Symbol("OfficeClock");

export const systemClock: Clock = { now: () => new Date() };
