// Cards that work as radio buttons do: one stop for the Tab key, the arrow keys choose, and one that is closed is passed over.
import { fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, test, vi } from "vitest";
import { renderUi } from "../../testing/render";
import { RadioCards } from "./RadioCards";

type V = "one" | "two" | "three" | "four";
function Choice({ first = null, said }: { first?: V | null; said: (v: V) => void }) {
  const [v, setV] = useState<V | null>(first);
  return (
    <>
      <RadioCards<V>
        label="How many"
        value={v}
        onChoose={(x) => {
          setV(x);
          said(x);
        }}
        cards={[{ value: "one", shows: "One" }, { value: "two", closed: true, shows: "Two: too many here" }, { value: "three", shows: "Three" }, { value: "four", shows: "Four" }]}
      />
      <button type="button">After</button>
    </>
  );
}
const card = (name: string) => screen.getByRole("radio", { name });

describe("radio cards", () => {
  test("one stop for Tab: the one that is chosen, or the first that can be", async () => {
    const said = vi.fn();
    const { unmount } = renderUi(<Choice said={said} />);
    await userEvent.tab();
    expect(card("One")).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole("button", { name: "After" })).toHaveFocus();
    unmount();
    renderUi(<Choice first="three" said={said} />);
    await userEvent.tab();
    expect(card("Three")).toHaveFocus();
    expect(said).not.toHaveBeenCalled();
  });

  test("the arrow keys choose, go round, and pass over one that is closed", async () => {
    const said = vi.fn();
    renderUi(<Choice first="one" said={said} />);
    await userEvent.tab();
    await userEvent.keyboard("{ArrowDown}");
    expect(card("Three")).toHaveFocus();
    expect(card("Three")).toBeChecked();
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    expect(card("One")).toHaveFocus();
    await userEvent.keyboard("{ArrowUp}");
    expect(card("Four")).toBeChecked();
    expect(said.mock.calls.map(([v]) => v)).toEqual(["three", "four", "one", "four"]);
  });

  test("one that is closed says why, and cannot be chosen", () => {
    const said = vi.fn();
    renderUi(<Choice first="one" said={said} />);
    expect(card("Two: too many here")).toBeDisabled();
    fireEvent.click(card("Two: too many here"));
    expect(said).not.toHaveBeenCalled();
  });
});
