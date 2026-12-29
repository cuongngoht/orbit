# What this evidence shows: Orbit Web 0.9.0, every screen of it

Taken with `tests/ui/capture.mjs`, all of its screens, against the production build that the
whole CI of tree `48efcbb66f37a5dbc6af368345b02ddf6c450fcb` made (P12 in `../../../../docs/0.9.0-acceptance.md`). It sits
beside `../0.8.2-acceptance`, whose eighteen screens are taken again here.

`REPORT.md` and `evidence.json` are what the tool wrote; `axe/` holds every finding with the element that caused it. The
repository keeps every screen at desktop size, and the Office overview at every size and theme (`../.gitignore`). To keep
them small, each picture that is committed was reduced to 256 colours after it was taken (`evidence.json` was written before).
No colour of a page moved by more than a tenth of its range: a status keeps its colour, and a soft shadow may show steps that
the page does not have. A capture is something for a person to look at; what passes or fails are the flows
(`tests/ui/flows.mjs`).

## Whose pages these are

Six people use one server. Nobody's work, message or name in it is real, and no provider was asked: GitHub, Azure DevOps and
Microsoft are the tests' own, which keep their state.

- **The acceptance organization of 0.8.2** (`lib/scenario.mjs`): one CEO, two departments with their managers, nine
  employees. Research manager Minh owes a review and waits for room on the host.
- **Ann** (`lib/today.mjs`, `lib/microsoft.mjs`) runs a small company, and her day is what Orbit Today shows. She works in
  three repositories, two projects and Teams. One place cannot be read any more, one is paused and one has not answered, so
  her day says that it is not complete. She has given an issue to a department, a draft of a review waits for her, and her
  CEO wrote a plan of the day. One of her two Microsoft accounts has to sign in again, and its times stand an hour ahead of
  the other's: the tests' clock was moved on until that sign-in had ended, and back.
- **Kim, Mia and Lee** (`lib/factory.mjs`) each have a Software Factory: Kim's opened one pull request and asks to open
  another, Mia's has a check that failed, and of one of Lee's nobody knows whether it arrived.
- **Somebody who has not signed in** sees the page to sign in, with Microsoft beside the password.

## Screens

Fifty-seven at 1440×900, 834×1112 and 390×844, light and dark: 342 shots, and no console error on any. Eighteen are
those of 0.8.2, one is the page where one begins, and thirty-eight are new in 0.9.0:

| Part | Screens |
|---|---|
| Orbit Today | the board; one thing; what is given away, before it is; what was given, and its mission; a review and its draft; a question of an employee's; a conversation; the briefing; the CEO's plan |
| Settings | Connections, with Microsoft's certificate, its app, the accounts and their channels, and a message that waits; Orbit Today; the CEO's day; Activity, and what ran |
| Automation | the rules, one about reviews and what it would do now; Teams as a source |
| CEO | the page, and an answer with what it rests on |
| Company and governance | what a department may read of Teams; the approval of a message and of a pull request; an audit narrowed to one request |
| Software Factory | a project and its required checks; a pull request that waits, one that was opened, one whose check failed, one nobody knows about, and that one in Needs me |
| Signing in | with a password, or with Microsoft |

Each shot is also checked for a layout a person cannot use, and the capture fails on one: a control covered by something
drawn over it, a control out of reach, a title squeezed to no width, and a region that scrolls up and down but is wider than
it shows (WCAG 1.4.10). Nothing of that was found.

**`settings` in the older captures is not the settings.** Up to 0.8.2 the capture asked for them by an address the web does
not read, and so took the page behind them. It asks for the right one now, and that page has a name of its own,
`new-session`.

## Automated accessibility findings (axe-core 4.14.1, WCAG 2.0 to 2.2 A and AA rules)

An evaluation aid, never a certification. Nodes found, all shots together:

| Rule | 0.8.2 (18 screens, 108 shots) | 0.9.0 (57 screens, 342 shots) |
|---|---|---|
| label-content-name-mismatch | 18 on 8 shots | 22 on 10 shots of three screens |
| aria-hidden-focus | 232 on 72 shots | 472 on 160 shots of forty screens |

What remains, and why:

- **aria-hidden-focus.** Fluent UI v9's focus manager (tabster) puts invisible `<i tabindex="0" aria-hidden="true">` sentinels
  around focus groups, and moves focus on when one is reached. axe reports each one. This is the library's design.
- **label-content-name-mismatch.** Both parts are 0.8.2's. On the page where one begins (`new-session`, 16) the buttons of
  the message's box are named by what they do, and show what is chosen. In the tree of a mission's plan at tablet size
  (`mission` and `today-mission`, 6) an item is named by its title alone, while it holds its state, who has it, its own
  controls and what is under it.

## What this does not show

- a person using a screen reader. What can be done with the keyboard alone is held by the flows, not by a picture;
- a real phone;
- any browser but Chromium;
- anything of a real provider.
