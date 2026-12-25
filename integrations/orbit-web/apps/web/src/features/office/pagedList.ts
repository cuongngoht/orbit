// THE PAGES OF ONE LIST beyond its first (0.8.2). The first page is a read the page holds and reads again on every
// invalidation; the pages after it are what "Load more" brought. When the first page is read again, the pages already
// loaded are read again too -- from its new cursor, as far as they reached -- and every row is merged by id: a re-read
// never drops the rows a person had loaded, never keeps a row past the next re-read once the server no longer lists it,
// and never shows a row twice. A page "Load more" asked for from the OLD list's cursor that answers after the list was
// read again is dropped: it followed a row that may have moved, and the next "Load more" reads on from the new cursor.
import { useEffect, useRef, useState } from "react";
import { errorText } from "../../services/api";

export interface PagedSpec<P, I> {
  itemsOf: (page: P) => I[];
  cursorOf: (page: P) => string | null;
  fetchPage: (cursor: string, signal: AbortSignal) => Promise<P>;
  idOf: (item: I) => string;
}

export interface PagedList<I> {
  items: I[];
  hasMore: boolean;
  loadingMore: boolean;
  error: string | null;
  loadMore: () => void;
}

interface Extra<P, I> {
  // The first page these rows follow: when it is no longer the one shown, they are read again after the new one.
  after: P;
  items: I[];
  cursor: string | null;
}

// The rows of `first`, then the loaded rows it does not already hold (by id), in order.
export function mergeById<I>(first: I[], extra: I[], idOf: (item: I) => string): I[] {
  const seen = new Set(first.map(idOf));
  const out = [...first];
  for (const item of extra) {
    const key = idOf(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

// Reads pages from `cursor` until at least `wanted` rows came back or the list ends.
async function readAgain<P, I>(spec: PagedSpec<P, I>, cursor: string | null, wanted: number, signal: AbortSignal): Promise<{ items: I[]; cursor: string | null }> {
  const items: I[] = [];
  let next = cursor;
  while (next !== null && items.length < wanted) {
    const page = await spec.fetchPage(next, signal);
    items.push(...spec.itemsOf(page));
    next = spec.cursorOf(page);
  }
  return { items, cursor: next };
}

export function usePagedList<P, I>(first: P, spec: PagedSpec<P, I>): PagedList<I> {
  // null: no page was loaded beyond the first.
  const [extra, setExtra] = useState<Extra<P, I> | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(spec);
  const firstNow = useRef(first);
  const more = useRef<AbortController | null>(null);
  useEffect(() => {
    latest.current = spec;
    firstNow.current = first;
  });
  useEffect(() => () => more.current?.abort(), []);

  // The first page was read again: the rows loaded after the old one are read again after the new one.
  useEffect(() => {
    if (extra === null || extra.after === first) return;
    const ctrl = new AbortController();
    readAgain(latest.current, latest.current.cursorOf(first), extra.items.length, ctrl.signal).then(
      (again) => {
        if (ctrl.signal.aborted) return;
        setExtra({ after: first, items: again.items, cursor: again.cursor });
        setError(null);
      },
      (err: unknown) => {
        if (!ctrl.signal.aborted) setError(errorText(err));
      },
    );
    return () => ctrl.abort();
  }, [first, extra]);

  const cursor = extra === null ? spec.cursorOf(first) : extra.cursor;
  const loadMore = (): void => {
    if (cursor === null || loadingMore) return;
    const ctrl = new AbortController();
    // The list this page follows, and where in it: the answer lands only while both are still the ones shown.
    const base = extra === null ? first : extra.after;
    const from = cursor;
    more.current = ctrl;
    setLoadingMore(true);
    setError(null);
    spec
      .fetchPage(cursor, ctrl.signal)
      .then(
        (page) => {
          if (ctrl.signal.aborted) return;
          setExtra((e) => {
            const after = e?.after ?? firstNow.current;
            const at = e === null ? latest.current.cursorOf(firstNow.current) : e.cursor;
            if (after !== base || at !== from) return e;
            return { after, items: [...(e?.items ?? []), ...spec.itemsOf(page)], cursor: spec.cursorOf(page) };
          });
        },
        (err: unknown) => {
          if (!ctrl.signal.aborted) setError(errorText(err));
        },
      )
      .finally(() => {
        if (!ctrl.signal.aborted) setLoadingMore(false);
      });
  };
  return { items: mergeById(spec.itemsOf(first), extra?.items ?? [], spec.idOf), hasMore: cursor !== null, loadingMore, error, loadMore };
}
