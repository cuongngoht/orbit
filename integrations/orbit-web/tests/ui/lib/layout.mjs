// WHAT THE LAYOUT OF A PAGE TAKES FROM A PERSON, whatever the size of their window: controls they cannot reach, and regions
// wider than they show. Asked of the page itself, in the browser.
/* global document, window -- both functions run in the page (page.evaluate), where both are defined */

// What a person cannot use on the page, by its layout alone. Each is a defect of the page, never a finding to weigh, so
// a capture or a flow that finds one fails.
//
// The page header's controls -- its buttons, links and tabs -- and its title; or, with a dialog open over the page, which
// waits behind it, the dialog's own:
//   covered       on screen, but a hit test at the centre of what shows lands on something drawn over it;
//   out of reach  partly or wholly outside the window, inside no strip that scrolls it into view (a page scrolling
//                 sideways does not count: a page is never wider than its window);
//   squeezed      a title with words, given no width.
// 0.8.2: the Office's navigation pills covered the Back button and squeezed the title at tablet widths, and the CEO
// Desk's page tabs ran past a phone's edge, where nothing could scroll them into view.
export function controlProblemsOf(page) {
  return page.evaluate(() => {
    const view = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
    const cut = (a, b) => ({ left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) });
    const empty = (r) => r.right - r.left < 1 || r.bottom - r.top < 1;
    const within = (r, box) => r.left >= box.left - 1 && r.right <= box.right + 1 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1;
    const scrolls = (value) => value === "auto" || value === "scroll";
    // The elements around `el` that scroll (the page's own root and body excluded), nearest first.
    const scrollers = (el) => {
      const found = [];
      for (let a = el.parentElement; a !== null && a !== document.body && a !== document.documentElement; a = a.parentElement) {
        const st = window.getComputedStyle(a);
        if (scrolls(st.overflowX) || scrolls(st.overflowY)) found.push({ box: a.getBoundingClientRect(), x: scrolls(st.overflowX), y: scrolls(st.overflowY) });
      }
      return found;
    };
    // Every way the control leaves the window has a scrolling strip that is itself inside the window.
    const reachable = (r, around) => {
      const sideways = r.left < -1 || r.right > view.right + 1;
      const upDown = r.top < -1 || r.bottom > view.bottom + 1;
      const strip = (axis) => around.some((s) => s[axis] && within(s.box, view));
      return (!sideways || strip("x")) && (!upDown || strip("y"));
    };
    // The words a person sees (innerText leaves out text drawn invisibly, as a tab's reserved bold copy).
    const name = (el) => (el.getAttribute("aria-label") ?? el.innerText ?? el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40) || el.tagName.toLowerCase();
    const problemOf = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return el.tagName === "H1" && (el.textContent ?? "").trim() !== "" ? "squeezed" : null;
      const around = scrollers(el);
      if (!reachable(r, around)) return "out of reach";
      const shown = around.reduce((v, s) => cut(v, s.box), cut(r, view));
      if (empty(shown)) return null; // scrolled out of its strip: the person scrolls to it
      const hit = document.elementFromPoint((shown.left + shown.right) / 2, (shown.top + shown.bottom) / 2);
      return hit !== null && el.contains(hit) ? null : "covered";
    };
    const dialog = [...document.querySelectorAll("[role='dialog'][aria-modal='true']")].filter((d) => d.getBoundingClientRect().height > 0).at(-1);
    const controls = dialog === undefined ? [...document.querySelectorAll("header button, header a[href], header [role='tab'], header h1")] : [...dialog.querySelectorAll("button, a[href], [role='tab'], h1, h2")];
    return controls.flatMap((el) => {
      const problem = problemOf(el);
      return problem === null ? [] : [`${name(el)} (${problem})`];
    });
  });
}

// The page, and its regions that scroll up and down, when they are wider than they show: what does not fit is either
// cut off or needs scrolling in two directions to read (WCAG 1.4.10, Reflow). A region scrolls up and down when it was
// made to scroll only that way (it hides what is wider), or when it scrolls both ways and holds more than its height. A
// strip that scrolls only sideways -- tabs, pills -- is what it is meant to be, and is never counted, though CSS gives it
// a vertical `auto` too.
export function widerOf(page) {
  return page.evaluate(() => {
    const scrolls = (value) => value === "auto" || value === "scroll";
    const upDown = (el) => {
      const st = window.getComputedStyle(el);
      if (!scrolls(st.overflowY) || el.clientHeight < 1) return false;
      return !scrolls(st.overflowX) || el.scrollHeight > el.clientHeight + 1;
    };
    const regions = [document.scrollingElement, ...[...document.querySelectorAll("body *")].filter(upDown)].filter((el) => el !== null);
    const heading = (el) => (el.querySelector("h1, h2, h3")?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
    const name = (el) => {
      if (el === document.scrollingElement) return "the page";
      const label = el.getAttribute("aria-label") ?? el.getAttribute("role");
      if (label !== null) return label;
      const h = heading(el);
      return h === "" ? el.tagName.toLowerCase() : `${el.tagName.toLowerCase()} holding "${h}"`;
    };
    return regions.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => `${name(el)} (${el.clientWidth} px shows ${el.scrollWidth} px)`);
  });
}
