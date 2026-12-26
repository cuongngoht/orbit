// WHERE THE KEYBOARD GOES ON (0.9.0): what a person does may take what they pressed off the page, and the keyboard with it.
// Each of these waits for the page to be drawn without it, not for a time that may be too short.
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

// What a press opened gives the keyboard back once it is closed: to the button it was opened from.
export function useOpener<E extends HTMLElement = HTMLButtonElement>(open: boolean): RefObject<E | null> {
  const opener = useRef<E>(null);
  const was = useRef(open);
  useEffect(() => {
    if (was.current && !open) opener.current?.focus();
    was.current = open;
  }, [open]);
  return opener;
}

// What is shown in steps in one place gives each step after the first its keyboard: with what was pressed gone, an open dialog
// would be left without one, and is then hidden from a screen reader.
export function useStepped<E extends HTMLElement = HTMLElement>(step: string): RefObject<E | null> {
  const top = useRef<E>(null);
  const was = useRef(step);
  useEffect(() => {
    if (was.current !== step) top.current?.focus();
    was.current = step;
  }, [step]);
  return top;
}

// To be called once something was done: when what had the keyboard is gone with it, the keyboard goes on from what `next`
// finds. A keyboard that is somewhere is left there.
export function useGoesOn(next: (from: string) => HTMLElement | null | undefined): (from?: string) => void {
  const [done, setDone] = useState<{ from: string } | null>(null);
  const find = useRef(next);
  useEffect(() => {
    find.current = next;
  });
  useEffect(() => {
    if (done !== null && document.activeElement === document.body) find.current(done.from)?.focus();
  }, [done]);
  return useCallback((from = "") => setDone({ from }), []);
}
