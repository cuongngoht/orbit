// An EventSource a test drives: each one opened is kept by URL, and the test pushes events into it -- or fails it the
// way a browser does (`fail`: reconnecting on its own, or CLOSED for good after an answer that was no event stream).
export class FakeEventSource {
  static instances: FakeEventSource[] = [];
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  onmessage: ((e: MessageEvent<string>) => void) | null = null;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  readyState = FakeEventSource.CONNECTING;

  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
    queueMicrotask(() => {
      if (this.closed) return;
      this.readyState = FakeEventSource.OPEN;
      this.onopen?.();
    });
  }

  static reset(): void {
    FakeEventSource.instances = [];
  }

  static last(urlPart: string): FakeEventSource {
    const found = [...FakeEventSource.instances].reverse().find((s) => s.url.includes(urlPart) && !s.closed);
    if (!found) throw new Error(`no open EventSource for ${urlPart}`);
    return found;
  }

  emit(data: unknown): void {
    this.onmessage?.({ data: JSON.stringify(data) } as MessageEvent<string>);
  }

  // The connection dropped: `closed` as a browser does after a non-200 answer (it will not retry), else reconnecting.
  fail(how: "closed" | "reconnecting" = "closed"): void {
    this.readyState = how === "closed" ? FakeEventSource.CLOSED : FakeEventSource.CONNECTING;
    this.onerror?.();
  }

  // A reconnecting source opened again.
  reopen(): void {
    this.readyState = FakeEventSource.OPEN;
    this.onopen?.();
  }

  close(): void {
    this.closed = true;
    this.readyState = FakeEventSource.CLOSED;
  }
}
