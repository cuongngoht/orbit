// WHAT SOMEBODY WROTE FROM WHAT ORBIT READ (Today → whoever wrote it; 0.9.0, ADR 0067 F6). A title, a name or the beginning
// of a message is kept for as long as its person's right to read it is proven (TodayKeepings). When that text goes, the
// words made from it go with it -- an answer of the CEO that was given it, its plan of the day -- in the same transaction:
// whoever keeps such words is told which things it was, and lets go of them.
export const TODAY_WRITINGS = Symbol("TODAY_WRITINGS");

export interface TodayWritings {
  forget(orbitId: string, itemIds: readonly string[], at: string): Promise<void>;
}

// All who keep such words, told one after the other.
export const everyWriting = (all: readonly TodayWritings[]): TodayWritings => ({
  forget: async (orbitId, itemIds, at) => {
    for (const w of all) await w.forget(orbitId, itemIds, at);
  },
});
