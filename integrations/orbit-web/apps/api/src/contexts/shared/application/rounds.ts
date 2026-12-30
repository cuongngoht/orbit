// THE ROUNDS OF A KEEPER THAT IS ASKED BY WHAT HAPPENED, beside its timer: a run ended and left room, a conversation has
// rested, an app was replaced. One round at a time; and what happens during one may be what it has looked at already, so
// another follows it, one for however many asked. Whoever asks waits for a round that began after they did.
//
// (A keeper that only its timer asks needs none of this: the round under way is its answer, and the next minute's another.)
export class Rounds {
  private under: Promise<void> | null = null;
  private next: Promise<void> | null = null;
  private over = false;

  // `round` says itself what went wrong in it: it never fails whoever asked.
  constructor(private readonly round: () => Promise<void>) {}

  ask(): Promise<void> {
    if (this.over) return Promise.resolve();
    if (this.under === null) {
      this.under = this.round().finally(() => {
        this.under = null;
      });
      return this.under;
    }
    this.next ??= this.under.then(() => {
      this.next = null;
      return this.ask();
    });
    return this.next;
  }

  // No other begins from now on. Resolves once the one under way is over.
  async end(): Promise<void> {
    this.over = true;
    await this.under;
  }
}
