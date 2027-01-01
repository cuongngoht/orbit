// WHICH RUN STARTS NEXT, WHERE ONLY SO MANY GO AT ONCE: whoever somebody waits for, in the order they asked. What nobody waits to
// see (0.9.1: an employee's AI, asked about a thing it found) starts only while `kept` places stay free beside it for those, and
// while none of them waits -- and is told, once it has waited as long as it would, that there is no place for it now. Nothing
// that runs is ever stopped for another.
//
// (Where there is one place, or as many are kept as there are, it may have one when that is free: nothing waits for good.)
export class NoPlace extends Error {
  constructor() {
    super("Every sandbox it may have was in use by other runs.");
  }
}

export class RunPlaces {
  private running = 0;
  private readonly asked: (() => void)[] = [];
  private readonly unseen: (() => void)[] = [];
  private readonly shared: number;

  constructor(
    private readonly max: number,
    kept: number,
  ) {
    this.shared = Math.max(1, max - kept);
  }

  // `patienceMs`: how long what nobody waits to see waits itself (null: somebody waits to see it, and it waits for as long as
  // it takes). `waiting` is told, once, how many run when it has to.
  take(patienceMs: number | null, waiting: (running: number) => void): Promise<void> {
    if (patienceMs === null ? this.running < this.max : this.running < this.shared && this.asked.length === 0) {
      this.running += 1;
      return Promise.resolve();
    }
    waiting(this.running);
    return new Promise<void>((resolve, reject) => {
      if (patienceMs === null) {
        this.asked.push(resolve);
        return;
      }
      const starts = (): void => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        this.unseen.splice(this.unseen.indexOf(starts), 1);
        reject(new NoPlace());
      }, patienceMs).unref();
      this.unseen.push(starts);
    });
  }

  free(): void {
    this.running -= 1;
    const next = this.asked.shift() ?? (this.running < this.shared ? this.unseen.shift() : undefined);
    if (next === undefined) return;
    this.running += 1;
    next();
  }
}
