// A Server-Sent Events subscription. The browser's EventSource reconnects on its own and sends Last-Event-ID, so a
// durable event is never missed; the caller de-duplicates by sequence number. When the browser gives up instead -- an
// answer that is not a 200 event stream (a restart's 502, a sign-in that expired) CLOSES the source for good -- a new
// one is opened after a backoff (1 s, doubling, at most 30 s), so a page is never left deaf until it is reloaded.
export interface Subscription {
  close(): void;
}

export const RETRY_FIRST_MS = 1000;
export const RETRY_MAX_MS = 30_000;
const CLOSED = 2;

export function subscribe<T>(url: string, onData: (data: T) => void, onState?: (open: boolean) => void): Subscription {
  let source: EventSource | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let wait = RETRY_FIRST_MS;
  let ended = false;
  const open = (): void => {
    timer = null;
    if (ended) return;
    const s = new EventSource(url, { withCredentials: true });
    source = s;
    s.onmessage = (e: MessageEvent<string>) => {
      try {
        onData(JSON.parse(e.data) as T);
      } catch {
        // A frame that is not JSON is not ours.
      }
    };
    s.onopen = () => {
      wait = RETRY_FIRST_MS;
      onState?.(true);
    };
    s.onerror = () => {
      onState?.(false);
      if (s.readyState !== CLOSED || ended || timer !== null) return;
      s.close();
      timer = setTimeout(open, wait);
      wait = Math.min(wait * 2, RETRY_MAX_MS);
    };
  };
  open();
  return {
    close: () => {
      ended = true;
      if (timer !== null) clearTimeout(timer);
      source?.close();
    },
  };
}
