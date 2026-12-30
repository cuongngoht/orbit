// BY KEYBOARD ALONE (0.9.0): from control to control as a person goes who uses no pointer. What the keyboard does not come to
// in as many presses as any page here has controls is a defect of the page, and the flow fails there; and so is a page that
// takes away what was pressed and leaves the keyboard nowhere, since a person would have to begin again from its top.
import { setTimeout as wait } from "node:timers/promises";

const MOST = 150;
const SOON_MS = 5_000;

export function byKeyboard(page) {
  /* global document -- run in the page (evaluate), where it is defined */
  const here = (it) => it.evaluate((el) => el === document.activeElement);
  const soon = async (is, otherwise) => {
    const until = performance.now() + SOON_MS;
    while (!(await is())) {
      if (performance.now() > until) throw new Error(otherwise);
      await wait(25);
    }
  };
  // To a control: with Tab from where the keyboard is, or with the key its kind goes by (the entries of a menu: ArrowDown).
  const to = async (it, key = "Tab") => {
    await it.waitFor();
    for (let i = 0; i <= MOST; i += 1) {
      if (await here(it)) return;
      await page.keyboard.press(key);
    }
    throw new Error(`the keyboard does not come to ${it}`);
  };
  return {
    to,
    press: async (it, key = "Enter") => {
      await to(it);
      await page.keyboard.press(key);
    },
    // An entry of the menu that is open.
    choose: async (it) => {
      await to(it, "ArrowDown");
      await page.keyboard.press("Enter");
    },
    write: async (it, words) => {
      await to(it);
      await page.keyboard.type(words);
    },
    // Once something was done the keyboard is at `it`: without being taken there.
    rests: (it) => soon(() => here(it), `the keyboard is not at ${it}`),
    // Or anywhere, as long as it is somewhere on the page.
    goesOn: () => soon(() => page.evaluate(() => document.activeElement !== null && document.activeElement !== document.body), "the keyboard is nowhere on the page"),
  };
}
