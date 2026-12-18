// WHAT A READ SHOWS WHILE ITS QUERY CHANGES: by default -- as every page had it before 0.8.2 -- the data of the query
// shown stays shown, marked not current, until the new query answers, so a pager's own button is not unmounted under the
// person pressing it; a page for which another query's data would mislead (one tab's rows under the next, one entity's
// page under another's id) asks for nothing to be shown instead. Either way an answer for a query no longer named never
// lands.
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { useResource, type ResourceOptions } from "./useResource";

interface Deferred {
  promise: Promise<string>;
  resolve: (v: string) => void;
}

function deferred(): Deferred {
  let resolve: (v: string) => void = () => undefined;
  const promise = new Promise<string>((r) => (resolve = r));
  return { promise, resolve };
}

// One pending read per query, answered by the test.
function reads() {
  const pending = new Map<string, Deferred>();
  const of = (q: string): Deferred => {
    const known = pending.get(q);
    if (known !== undefined) return known;
    const d = deferred();
    pending.set(q, d);
    return d;
  };
  const answer = async (q: string, v: string) => {
    await act(async () => {
      of(q).resolve(v);
      await of(q).promise;
    });
  };
  return { of, answer };
}

const mount = (r: ReturnType<typeof reads>, options?: ResourceOptions) =>
  renderHook(({ q }: { q: string }) => useResource<string>(() => r.of(q).promise, [q], options), { initialProps: { q: "page-1" } });

describe("useResource: what is shown while the query changes", () => {
  test("by default the data shown stays, marked not current, until the new query answers", async () => {
    const r = reads();
    const { result, rerender } = mount(r);
    await r.answer("page-1", "first page");
    expect(result.current).toMatchObject({ data: "first page", current: true, loading: false });
    rerender({ q: "page-2" });
    expect(result.current).toMatchObject({ data: "first page", current: false, loading: true });
    await r.answer("page-2", "second page");
    await waitFor(() => expect(result.current).toMatchObject({ data: "second page", current: true, loading: false }));
  });

  test("a page for which another query's data would mislead shows nothing of it", async () => {
    const r = reads();
    const { result, rerender } = mount(r, { keepPrevious: false });
    await r.answer("page-1", "first page");
    rerender({ q: "page-2" });
    expect(result.current).toMatchObject({ data: null, current: false, loading: true });
    await r.answer("page-2", "second page");
    await waitFor(() => expect(result.current.data).toBe("second page"));
  });

  test("an answer for a query no longer named never lands, whichever way the page asked", async () => {
    for (const options of [undefined, { keepPrevious: false }]) {
      const r = reads();
      const { result, rerender, unmount } = mount(r, options);
      rerender({ q: "page-2" });
      await r.answer("page-2", "second page");
      await r.answer("page-1", "first page, late");
      expect(result.current).toMatchObject({ data: "second page", current: true });
      unmount();
    }
  });
});

describe("useResource: one trailing read per query", () => {
  test("an aborted read of the previous query settling late does not lose the new query's trailing read: it runs once", async () => {
    const calls: { q: string; d: Deferred }[] = [];
    const { result, rerender } = renderHook(
      ({ q }: { q: string }) =>
        useResource<string>(() => {
          const d = deferred();
          calls.push({ q, d });
          return d.promise;
        }, [q]),
      { initialProps: { q: "a" } },
    );
    const of = (q: string) => calls.filter((c) => c.q === q);
    // A re-read of "a" asked for while its first read is under way: one trailing read is queued behind it.
    await act(async () => void result.current.reload());
    // The query moves to "b" (the read of "a" is aborted, but its loader settles only later), and "b" is asked again.
    rerender({ q: "b" });
    await act(async () => void result.current.reload());
    await act(async () => {
      of("a")[0]?.d.resolve("a, late");
      await Promise.resolve();
    });
    // Asked again while its first read is still under way: still the ONE trailing read already queued.
    await act(async () => void result.current.reload());
    await act(async () => {
      of("b")[0]?.d.resolve("b");
      await of("b")[0]?.d.promise;
    });
    await waitFor(() => expect(of("b").length).toBe(2));
    await act(async () => {
      of("b")[1]?.d.resolve("b again");
    });
    await waitFor(() => expect(result.current.data).toBe("b again"));
    expect(of("b").length).toBe(2);
    expect(of("a").length).toBe(1);
  });
});
