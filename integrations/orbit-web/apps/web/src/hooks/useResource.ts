// Loads a resource, and loads it again on demand (and, optionally, every few seconds or whenever `refreshKey` moves).
//
// `deps` name the QUERY (which thing is read): when they change, the read under way for the old query is aborted and its
// answer, should it still arrive, is dropped. Until the new query answers, the data of the one shown stays shown, marked
// `current: false` -- as every page had it before 0.8.2, so a pager's own button is not unmounted under the person
// pressing it -- unless the page passes `keepPrevious: false`, because another query's data would mislead there (one
// tab's rows under the next, one entity's page under another's id): then nothing is shown meanwhile. A re-read of the
// SAME query (`reload`, a poll, a `refreshKey` that moved) keeps the data shown until its answer lands; one already under
// way is not abandoned (a stream of invalidations would otherwise starve every read), it is followed by ONE more read
// that starts after it, however many were asked for meanwhile. A re-read that fails keeps the last good data and says so
// (`refreshError`).
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, errorText } from "../services/api";

export interface Resource<T> {
  data: T | null;
  // The newest read of this query failed (with data from an earlier read still shown when `refreshError` is set too).
  error: string | null;
  errorCode: string | null;
  // A re-read failed while the data of an earlier read of the same query is still shown: say it is stale, keep it.
  refreshError: string | null;
  // No answer yet for this query, or a `reload` under way.
  loading: boolean;
  // The data shown answers the query named now (false while `keepPrevious` shows the previous query's data).
  current: boolean;
  // When the data shown was read (ISO): what a page says as "Data as of".
  loadedAt: string | null;
  reload: () => Promise<void>;
  set: (value: T) => void;
}

export interface ResourceOptions {
  pollMs?: number;
  // A value that moves when the thing read changed (an invalidation): the same query is read again, data kept meanwhile.
  refreshKey?: string | number;
  // When the query changes, keep showing the previous query's data (with `current: false`) until the new one answers
  // (the default); false when another query's data would mislead, and nothing should be shown meanwhile.
  keepPrevious?: boolean;
}

// A load may take the signal that aborts it once nobody wants its answer.
export type Loader<T> = (signal: AbortSignal) => Promise<T>;

interface Answer<T> {
  query: string;
  data: T;
  at: string;
}

interface Failure {
  query: string;
  message: string;
  code: string | null;
}

interface Flight {
  query: string;
  ctrl: AbortController;
  done: Promise<void>;
}

const isAbort = (err: unknown): boolean => err instanceof DOMException && err.name === "AbortError";

// A query's identity from the caller's deps, compared as React compares deps (Object.is): a primitive by its value,
// anything else by its reference (numbered once, held weakly).
const refIds = new WeakMap<object, number>();
const counter = { last: 0 };
function idOf(v: unknown): string {
  if (typeof v === "string") return JSON.stringify(v);
  if ((typeof v !== "object" && typeof v !== "function") || v === null) return `${typeof v}:${String(v)}`;
  const known = refIds.get(v);
  if (known !== undefined) return `#${known}`;
  counter.last += 1;
  refIds.set(v, counter.last);
  return `#${counter.last}`;
}
export const queryKeyOf = (deps: readonly unknown[]): string => deps.map(idOf).join(",");

export function useResource<T>(load: Loader<T> | null, deps: unknown[], pollOrOptions?: number | ResourceOptions): Resource<T> {
  const options: ResourceOptions = typeof pollOrOptions === "number" ? { pollMs: pollOrOptions } : (pollOrOptions ?? {});
  const { pollMs, refreshKey, keepPrevious = true } = options;
  // The query's identity: it changes exactly when the caller's deps do.
  const query = queryKeyOf(deps);
  const [answer, setAnswer] = useState<Answer<T> | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [reloading, setReloading] = useState(0);
  const loader = useRef(load);
  const active = useRef<string | null>(null);
  const flight = useRef<Flight | null>(null);
  const again = useRef<Promise<void> | null>(null);
  // Moves on every answer that must win over a read still under way (`set`): that read's answer is dropped.
  const epoch = useRef(0);
  const covered = useRef<string | number | undefined>(undefined);
  useEffect(() => {
    loader.current = load;
  });

  // One read of the query in effect; its answer lands only while that query is still the one shown.
  const start = useCallback((): Promise<void> => {
    const q = active.current;
    const fn = loader.current;
    if (q === null || fn === null) return Promise.resolve();
    const ctrl = new AbortController();
    const mine = epoch.current;
    const done = (async () => {
      try {
        const data = await fn(ctrl.signal);
        if (ctrl.signal.aborted || active.current !== q || mine !== epoch.current) return;
        setAnswer({ query: q, data, at: new Date().toISOString() });
        setFailure(null);
      } catch (err) {
        if (ctrl.signal.aborted || isAbort(err) || active.current !== q || mine !== epoch.current) return;
        setFailure({ query: q, message: errorText(err), code: err instanceof ApiError ? err.code : null });
      } finally {
        if (flight.current?.ctrl === ctrl) flight.current = null;
      }
    })();
    flight.current = { query: q, ctrl, done };
    return done;
  }, []);

  // The same query read again: now, or -- when a read is under way -- once more right after it (one trailing read).
  const refresh = useCallback((): Promise<void> => {
    const f = flight.current;
    if (f === null || f.query !== active.current) return start();
    if (again.current === null) {
      const q = f.query;
      // Clears only itself: an aborted query's read settling late must not forget the trailing read of the next one.
      const next: Promise<void> = f.done.then(() => {
        if (again.current === next) again.current = null;
        return active.current === q ? start() : undefined;
      });
      again.current = next;
    }
    return again.current;
  }, [start]);

  useEffect(() => {
    loader.current = load;
    active.current = query;
    covered.current = refreshKey;
    void start();
    const timer = pollMs ? setInterval(() => void refresh(), pollMs) : null;
    return () => {
      if (timer !== null) clearInterval(timer);
      active.current = null;
      flight.current?.ctrl.abort();
      flight.current = null;
      again.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the caller's deps (as `query`) name what the load depends on
  }, [query, pollMs]);

  useEffect(() => {
    if (refreshKey === undefined || Object.is(covered.current, refreshKey)) return;
    covered.current = refreshKey;
    void refresh();
  }, [refreshKey, refresh]);

  const reload = useCallback(async () => {
    setReloading((n) => n + 1);
    try {
      await refresh();
    } finally {
      setReloading((n) => n - 1);
    }
  }, [refresh]);

  const set = useCallback((value: T) => {
    const q = active.current;
    if (q === null) return;
    epoch.current += 1;
    setAnswer({ query: q, data: value, at: new Date().toISOString() });
    setFailure(null);
  }, []);

  const current = answer !== null && answer.query === query;
  const shown = answer !== null && (current || keepPrevious) ? answer : null;
  const failed = failure !== null && failure.query === query ? failure : null;
  const answered = current || failed !== null;
  return {
    data: shown?.data ?? null,
    error: failed?.message ?? null,
    errorCode: failed?.code ?? null,
    refreshError: failed !== null && current ? failed.message : null,
    loading: (load !== null && !answered) || reloading > 0,
    current,
    loadedAt: shown?.at ?? null,
    reload,
    set,
  };
}
