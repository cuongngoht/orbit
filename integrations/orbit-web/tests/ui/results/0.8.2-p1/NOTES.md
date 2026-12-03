# What this evidence shows: Orbit Web 0.8.2, phase 1 (the operational office)

Taken with `tests/ui/capture.mjs` on the acceptance organization (`tests/ui/lib/scenario.mjs`: one CEO, two departments
with managers, nine employees, a part waiting for its lead's review, a manager waiting for its team, nothing executing,
no owner decision), against the build of this phase, beside `../0.8.1-before` (the same organization on 0.8.1).
`REPORT.md` and `evidence.json` are what the tool wrote; `axe/` holds every finding with the element that caused it.

## Screens

Eleven screens at 1440×900, 834×1112 and 390×844, light and dark: 66 shots, no console error. The Workforce
(`#/office/workforce`) and Automation (`#/office/automation`) are new in 0.8.2; Objectives is not built yet in this phase.

## Automated accessibility findings (axe-core 4.14.1, WCAG 2.0-2.2 A and AA rules)

An evaluation aid, never a certification. Nodes found, all shots of a screen together:

| Rule | 0.8.1 (54 shots) | 0.8.2 phase 1 (66 shots) |
|---|---|---|
| color-contrast | 191 on 43 shots | 0 |
| label-content-name-mismatch | 70 on 28 shots | 20 on 8 shots |
| aria-hidden-focus | 112 on 36 shots | 128 on 44 shots |

What changed:

- **Contrast.** Muted text (`colorNeutralForeground3`) read 4.3:1 or less on the page's surfaces; it is now `#67645c` in
  light and `#a8a49a` in dark, at least 4.5:1 on every surface it was found on (WCAG 1.4.3).
- **Label in name** (WCAG 2.5.3: a control's name contains the words it shows, so a voice user can say what they see).
  The count tiles read their figure before their label with no space between words; they now read "Available 15
  employees" in the order they are seen. The model chips and the floor's capacity pill had names that did not contain
  their text; their names now begin with it. The sidebar's account button, open, is called by the name it shows, and says
  whose account it is in its tooltip.

- **Count tiles.** Six to a row on a desktop, a tile's word sat beside its figure and was cut short ("Exec…",
  "Decisio…"); the word now sits above the figure and reads whole at every size.

What remains, and why:

- **aria-hidden-focus, every screen.** Fluent UI v9's focus manager (tabster) puts invisible `<i tabindex="0"
  aria-hidden="true" data-tabster-dummy>` sentinels around focus groups and moves focus on to the next real element when
  one is reached. axe reports each sentinel. This is the library's design; Orbit Web does not change it.
- **label-content-name-mismatch on Settings (16).** The Settings shot opens over the chat's new-session screen; its
  composer's Repository and Model buttons and its narrow-screen "Account and settings" button predate 0.8.2 and are not
  among 0.8.2's surfaces.
- **label-content-name-mismatch on the Mission page at tablet size (4).** The team tree's items are named by their title
  while they hold the title, the state, the employee and their own controls and children. Naming an item by all of it
  is not right either; the tree needs a structure in which an item's name is its own row. Left to the release's
  integrated UX pass (phase 9).

## Floor performance (`tests/ui/floor-perf.mjs`)

Main-thread time each second the floor is open (Chrome's own tracing, headless, this host), 10 s per size, one third of
the employees with a run executing. `FLOOR.md` is the floor as it opens; `FLOOR-illustrative.md` the illustrated floor,
which a person turns on; `../0.8.1-before/FLOOR.md` is 0.8.1's Office on the same organizations.

| Employees | 0.8.1 task ms/s | 0.8.2, as it opens | 0.8.2, illustrated | 0.8.1 frame p95 | 0.8.2 as it opens, frame p95 |
|---|---|---|---|---|---|
| 10 | 422 | 23 | 354 | 16.7 ms | 16.8 ms |
| 50 | 994 | 40 | 809 | 33.4 ms | 16.7 ms |
| 100 | 1016 | 60 | 996 | 83.3 ms | 16.8 ms |
| 200 | 1020 | 57 | 987 | 83.4 ms | 16.8 ms |

What kept the main thread busy, and what changed:

- **Script.** 0.8.1 moved every figure from React state about 30 times a second, with work that grew with the square of
  the employees (141-571 ms/s of script). The floor now asks for an animation frame only while a figure has somewhere
  to go, moves figures with transforms from refs, and stops on a hidden page, under reduced motion and under "Pause
  animation". Script is now 3-4 ms/s at every size.
- **Style and layout.** With script gone, a first 0.8.2 measurement still read 311-990 ms/s of task time, 73-246 ms/s
  of it layout and 38-156 ms/s style. The cause was 267 CSS animations on the floor's SVG figures and furniture (a
  breathing figure, a blinking screen, steam). Chromium does not composite an animation on an SVG child element: each
  one recomputes style, lays out and paints on the main thread every frame. On the floor as it opens -- the
  operational floor, which shows only what the records say -- they are held still (`orbit-floor-still`). Layout and
  style are now 0 ms/s, and every frame is drawn on time (600 frames in 10 s, p95 16.8 ms, none over 50 ms) at 200
  employees.
- **The illustrated floor** keeps its motion: it is a person's choice, labelled illustrative, and its cost is said
  here rather than hidden. At 100 employees and more it holds the main thread most of each second and drops frames
  (412 of 600, p95 50 ms). "Pause animation" stops it.

What this does not measure: a real GPU, a slower machine, or a page left open for hours. The numbers are one host's,
compared with each other, not a budget for any other machine.
