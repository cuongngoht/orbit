// WHEN SOMETHING HAPPENED TO A THING, and whether two who tell of it mean the same (pure). A webhook says exactly when an
// issue was reopened; whoever reads a list now and then only knows between which two readings it was. What may be one moment
// is one: it is called by what was told of it first, and never by anything else afterwards -- so what came of it once is
// known again, whoever tells of it the next time.
//
//   reopened       a closed thing is open again: another life of it begins
//   state:<name>   a work item came to this state
export interface Moment {
  subject: string;
  what: string;
  // After the one, and not later than the other.
  after: string;
  at: string;
}

const ms = (at: string): number => Date.parse(at);
const newest = (of: readonly Moment[]): Moment | null => of.reduce<Moment | null>((a, b) => (a === null || ms(b.at) > ms(a.at) ? b : a), null);

export const REOPENED = "reopened";
export const cameTo = (state: string): string => `state:${state}`;
// (Moments are kept to the millisecond.)
export const exactly = (subject: string, what: string, at: string): Moment => ({ subject, what, after: new Date(ms(at) - 1).toISOString(), at });

// Which of what is known already is the same moment (null: nobody told of it yet).
export const known = (of: readonly Moment[], m: Moment): Moment | null => newest(of.filter((k) => k.subject === m.subject && k.what === m.what && ms(k.after) < ms(m.at) && ms(m.after) < ms(k.at)));

// When the life of a thing began that it was in at a time (null: it was not reopened before, as far as anybody told).
export const lifeBegan = (of: readonly Moment[], at: string): Moment | null => newest(of.filter((k) => k.what === REOPENED && ms(k.after) < ms(at)));

// What a life is called.
export const lifeCalled = (began: Moment | null): string => (began === null ? "opened" : `reopened-${began.at}`);
