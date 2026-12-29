// A PROVIDER FOR TESTS: what GitHub (fake-github.ts) and Azure DevOps (fake-azure-devops.ts), answered through their own
// CLIs, and Microsoft (fake-microsoft.ts), answered over HTTPS, have in common. It keeps its state, so what one request
// changes the next one reads; it answers only for the sign-in a request carries, so one made with the wrong sign-in is
// answered as somebody else, or as nobody; and it can be told to misbehave: refuse, be out of reach, lose the answer to
// something it did, or keep a request waiting.
export interface Asked {
  // Whose sign-in the request carried (null: one the provider does not honour).
  who: string | null;
  method: string;
  url: URL;
  headers: Map<string, string>;
  body: unknown;
}

export interface Told {
  status: number;
  headers?: Record<string, string>;
  body?: unknown;
}

// A request as it was answered (null: the caller got no answer).
export interface Exchange extends Asked {
  status: number | null;
}

export type On = RegExp | ((a: Asked) => boolean);

// "drop": the request never arrives. "lose": it arrives and takes effect, and the caller never hears of it.
export type Fault = "drop" | "lose" | Told;

interface Planned {
  on: On;
  what: Fault;
  times: number;
}

interface Held {
  on: On;
  reached(): void;
  released: Promise<void>;
}

const hits = (on: On, a: Asked): boolean => (on instanceof RegExp ? on.test(`${a.method} ${a.url.host}${a.url.pathname}${a.url.search}`) : on(a));

export abstract class FakeProvider {
  readonly exchanges: Exchange[] = [];
  // The provider's own clock (a test may move it).
  now = (): Date => new Date();
  // How long it takes to answer, in milliseconds.
  takes = 0;
  // How many requests were under way at once, at most.
  peak = 0;
  private underWay = 0;
  private faults: Planned[] = [];
  private held: Held[] = [];
  private readonly never = new WeakSet<Asked>();

  // What the provider answers when nothing is wrong, and what the request changes.
  protected abstract answer(a: Asked): Told;

  // The next `times` requests this matches go wrong. A pattern reads "GET api.github.com/repos/octo/one?page=2".
  fault(on: On, what: Fault, times = 1): this {
    this.faults.push({ on, what, times });
    return this;
  }

  clearFaults(): void {
    this.faults = [];
  }

  // The next request this matches waits until it is released. `reached` resolves once it is waiting.
  hold(on: On): { reached: Promise<void>; release(): void } {
    let release = (): void => undefined;
    let reached = (): void => undefined;
    const arrived = new Promise<void>((resolve) => (reached = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    this.held.push({ on, reached: () => reached(), released });
    return { reached: arrived, release: () => release() };
  }

  asked(on: On): Exchange[] {
    return this.exchanges.filter((a) => hits(on, a));
  }

  // What changed something at the provider, or tried to.
  writes(): Exchange[] {
    return this.exchanges.filter((a) => a.method !== "GET" && !this.readsWithPost(a));
  }

  // A provider's questions that are asked with POST.
  protected readsWithPost(_: Asked): boolean {
    return false;
  }

  // Whether a request nobody heard an answer to never arrived (it may have had its effect, otherwise).
  protected dropped(a: Asked): boolean {
    return this.never.has(a);
  }

  protected async exchange(a: Asked): Promise<Told | null> {
    this.underWay += 1;
    this.peak = Math.max(this.peak, this.underWay);
    try {
      await this.waited(a);
      if (this.takes > 0) await new Promise((resolve) => setTimeout(resolve, this.takes));
      const told = this.outcome(a);
      this.exchanges.push({ ...a, status: told?.status ?? null });
      return told;
    } finally {
      this.underWay -= 1;
    }
  }

  private async waited(a: Asked): Promise<void> {
    const at = this.held.findIndex((h) => hits(h.on, a));
    if (at === -1) return;
    const [h] = this.held.splice(at, 1) as [Held];
    h.reached();
    await h.released;
  }

  private outcome(a: Asked): Told | null {
    const planned = this.faults.find((f) => f.times > 0 && hits(f.on, a));
    if (planned === undefined) return this.answer(a);
    planned.times -= 1;
    if (planned.what === "drop") {
      this.never.add(a);
      return null;
    }
    if (planned.what !== "lose") return planned.what;
    this.answer(a);
    return null;
  }
}

// A one-time code's sign-in, waiting for a person at the provider's page.
export interface WaitingSignIn {
  code: string;
  dir: string;
  args: string[];
}
