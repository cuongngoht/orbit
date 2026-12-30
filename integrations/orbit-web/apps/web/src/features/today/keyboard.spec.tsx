// Where the keyboard goes on once what had it is gone: decided when the page was drawn without it, however long that took,
// and never taken from where a person has put it meanwhile.
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { describe, expect, test } from "vitest";
import { useGoesOn, useOpener, useStepped } from "./keyboard";

describe("where the keyboard goes on", () => {
  test("what a press opened gives it back to the button it was opened from, and takes nothing as the page is first drawn", async () => {
    function Page() {
      const [open, setOpen] = useState(false);
      const opener = useOpener(open);
      return open ? (
        <button autoFocus onClick={() => setOpen(false)}>
          Close
        </button>
      ) : (
        <button ref={opener} onClick={() => setOpen(true)}>
          Open
        </button>
      );
    }
    render(<Page />);
    expect(document.body).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByRole("button", { name: "Open" })).toHaveFocus();
  });

  test("what goes in steps gives each step after the first its heading, and takes nothing as it is first drawn", async () => {
    function Steps() {
      const [step, setStep] = useState("one");
      const top = useStepped<HTMLHeadingElement>(step);
      return (
        <>
          <h2 ref={top} tabIndex={-1}>
            Step {step}
          </h2>
          <button key={step} onClick={() => setStep(step === "one" ? "two" : "one")}>
            On from {step}
          </button>
        </>
      );
    }
    render(<Steps />);
    expect(document.body).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "On from one" }));
    expect(screen.getByRole("heading", { name: "Step two" })).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "On from two" }));
    expect(screen.getByRole("heading", { name: "Step one" })).toHaveFocus();
  });

  test("from what is found next, when what had it left the page -- and left alone when it is somewhere", async () => {
    let answer: () => void = () => undefined;
    function List() {
      const [left, setLeft] = useState(["one", "two", "three"]);
      const list = useRef<HTMLUListElement>(null);
      const goesOn = useGoesOn(() => list.current?.querySelector("button"));
      // What was pressed leaves the page once the server said so.
      const done = async (name: string): Promise<void> => {
        await new Promise<void>((resolve) => (answer = resolve));
        setLeft((l) => l.filter((x) => x !== name));
        goesOn();
      };
      return (
        <>
          <ul ref={list}>
            {left.map((x) => (
              <li key={x}>
                <button onClick={() => void done(x)}>{x}</button>
              </li>
            ))}
          </ul>
          <button>Elsewhere</button>
        </>
      );
    }
    render(<List />);
    await userEvent.click(screen.getByRole("button", { name: "one" }));
    await act(async () => answer());
    expect(screen.queryByRole("button", { name: "one" })).toBeNull();
    expect(screen.getByRole("button", { name: "two" })).toHaveFocus();

    await userEvent.click(screen.getByRole("button", { name: "two" }));
    screen.getByRole("button", { name: "Elsewhere" }).focus();
    await act(async () => answer());
    expect(screen.queryByRole("button", { name: "two" })).toBeNull();
    expect(screen.getByRole("button", { name: "Elsewhere" })).toHaveFocus();
  });
});
