# What this evidence shows: Orbit Web 0.8.2, its operational hardening (P10 to P17)

Taken with `tests/ui/capture.mjs` on the acceptance organization (`tests/ui/lib/scenario.mjs`), against the build of
`3f5b008e`, the release head's code (the commit after it changed documentation only). It was built in a clean worktree,
so nothing uncommitted is in it. It sits beside `../0.8.2-p1`, this release's first phase.

`REPORT.md` and `evidence.json` are what the tool wrote; `axe/` holds every finding with the element that caused it.
The repository keeps every screen at desktop size, and the Office overview at every size and theme (`../.gitignore`).

## The organization

One CEO, two departments with their managers, nine employees, all made through the real engine.

- Oanh's part waits for Research manager Minh's review.
- Finance manager Hoa's new mission waits too.
- Why both wait:
  - The host the account shares is held by another company's long run, so Minh's review waits for resources.
  - Review-first scheduling (P11) keeps the capacity that review needs for it.
  - So Hoa's work waits behind the review (`reserved_for_reviews`), even though it would fit on the host.
- Nothing of the company executes, and no owner decision is open.

Before this capture the seed still expected the order from before P11: Hoa's new work running before Minh's review. It
waited for a state the engine no longer makes. It now expects the review-first order and asserts it.

## Screens

Eighteen screens at 1440×900, 834×1112 and 390×844, light and dark: 108 shots, no console error.

Six of the screens are the hardening's own:
- Reviews (`#/office/work/reviews`);
- the CEO Desk (`#/ceo/desk`);
- Company settings (`#/office/company`);
- a department's settings;
- an employee's repositories;
- an employee's access.

Each shot is also checked for a layout a person cannot use, and the capture fails on one:
- a header control covered by something drawn over it;
- a header control out of reach: outside the window, in no strip that scrolls it into view;
- a title squeezed to no width;
- a region that scrolls up and down but is wider than it shows (WCAG 1.4.10).

This capture found none of them, on any shot.

## What the capture found, and what changed

Three defects on 0.8.2 surfaces, each fixed and checked again:

- **The Office header covered its own Back button** and squeezed the title away at tablet widths and in narrow windows
  beside the sidebar.
  - Cause: the seventh navigation pill (Company settings, P12) made the non-shrinking pill track wider than the row.
  - Fix (`1bad5395`): the navigation wraps onto a row of its own when both do not fit, and a track narrower than its
    pills scrolls them.
  - Before: Back covered and the title squeezed on the mission, department and employee pages at 834 px, and the
    Overview's title squeezed. axe saw it as `target-size`, 12 nodes, "partially obscured, 85.4 × 7 px".
  - After: none.
- **The CEO Desk's count tiles** were named without the unit they show (WCAG 2.5.3, `label-content-name-mismatch`, 24
  nodes). Their names now say the words shown, in order, then what pressing does (`1bad5395`, held by
  `CeoDesk.spec.tsx`).
- **On a phone, the CEO Desk was cut off.**
  - Its page tabs ran past the screen's edge, so Objectives and Business decisions could not be scrolled to.
  - Its search button was pushed off the screen: the content showed 390 px of 420 px.
  - Cause: the strip carried only the `orbit-hscroll` class, which hid a scrollbar without ever making the strip
    scroll.
  - Fix (`3f5b008e`): the class now makes a strip scroll, and the words box gives up width before the button does.
  - Before, on `1bad5395`'s build: the only failing shot of 36 at phone and tablet sizes.
  - After: none.

## Automated accessibility findings (axe-core 4.14.1, WCAG 2.0 to 2.2 A and AA rules)

An evaluation aid, never a certification. Nodes found, all shots together:

| Rule | 0.8.2 phase 1 (66 shots) | before the fixes (108 shots) | this capture (108 shots) |
|---|---|---|---|
| target-size | none recorded | 12 on 12 shots | none |
| label-content-name-mismatch | 20 on 8 shots | 44 on 14 shots (CEO Desk 24) | 18 on 8 shots (Settings 16, the Mission page at tablet size 2) |
| aria-hidden-focus | 128 on 44 shots | 232 on 72 shots | 232 on 72 shots |

What remains, and why:

- **aria-hidden-focus, every screen.** Fluent UI v9's focus manager (tabster) puts invisible
  `<i tabindex="0" aria-hidden="true" data-tabster-dummy>` sentinels around focus groups, and moves focus on when one is
  reached. axe reports each one. This is the library's design. More shots hold one here than in phase 1 because there
  are more screens.
- **label-content-name-mismatch on Settings (16).** The Settings shot opens over the chat's new-session screen. Its
  composer's buttons predate 0.8.2 and are not among this release's surfaces.
- **label-content-name-mismatch on the Mission page at tablet size (2).** The team tree's items are named by their
  title, while each holds the title, the state, the employee, its own controls and its children. The tree needs a
  structure in which an item's name is its own row.

What this does not show:
- a person using a screen reader or a keyboard end to end;
- a real phone;
- any browser but Chromium.
