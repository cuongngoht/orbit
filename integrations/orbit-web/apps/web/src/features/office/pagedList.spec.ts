// "LOAD MORE" BESIDE A RE-READ: rows a person loaded are read again after the new first page, merged by id; and a page
// asked for from the OLD list's cursor that answers after the list was read again is dropped -- it followed a row that may
// have moved (rows inserted at the top push the old first page's last rows onto the next page), so appending it could
// leave a row out until the next re-read. The next "Load more" reads on from the new list's cursor.
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { usePagedList, type PagedSpec } from "./pagedList";

interface Page {
  rows: string[];
  next: string | null;
}

function pages() {
  const asked: { cursor: string; resolve: (p: Page) => void }[] = [];
  const spec: PagedSpec<Page, string> = {
    itemsOf: (p) => p.rows,
    cursorOf: (p) => p.next,
    idOf: (row) => row,
    fetchPage: (cursor) => new Promise<Page>((resolve) => asked.push({ cursor, resolve })),
  };
  return { spec, asked };
}

describe("usePagedList: a page loaded from the old cursor never lands after a re-read", () => {
  test("rows inserted at the top while Load more was under way: its answer is dropped, and nothing is left out", async () => {
    const { spec, asked } = pages();
    const before: Page = { rows: ["a", "b"], next: "after-b" };
    const { result, rerender } = renderHook(({ first }: { first: Page }) => usePagedList(first, spec), { initialProps: { first: before } });
    act(() => result.current.loadMore());
    expect(asked.map((a) => a.cursor)).toEqual(["after-b"]);
    // Meanwhile "z" is listed first: the first page read again ends at "a", and "b" is now on the next page.
    rerender({ first: { rows: ["z", "a"], next: "after-a" } });
    await act(async () => asked[0]?.resolve({ rows: ["c", "d"], next: null }));
    await waitFor(() => expect(result.current.loadingMore).toBe(false));
    expect(result.current.items).toEqual(["z", "a"]);
    expect(result.current.hasMore).toBe(true);
    // The next Load more reads on from the new list's cursor: "b" is there.
    act(() => result.current.loadMore());
    expect(asked[1]?.cursor).toBe("after-a");
    await act(async () => asked[1]?.resolve({ rows: ["b", "c"], next: "after-c" }));
    await waitFor(() => expect(result.current.items).toEqual(["z", "a", "b", "c"]));
  });

  test("with no re-read meanwhile, the page loaded is appended and its cursor followed", async () => {
    const { spec, asked } = pages();
    const first: Page = { rows: ["a", "b"], next: "after-b" };
    const { result } = renderHook(() => usePagedList(first, spec));
    act(() => result.current.loadMore());
    await act(async () => asked[0]?.resolve({ rows: ["c"], next: null }));
    await waitFor(() => expect(result.current.items).toEqual(["a", "b", "c"]));
    expect(result.current.hasMore).toBe(false);
  });
});
