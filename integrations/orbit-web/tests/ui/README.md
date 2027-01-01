# Orbit Web UI evidence

Real-browser evidence for the Office and the screens around it, taken on organizations made through the REAL engine
(routes, admission, the execution worker, the integration tests' scripted CLIs) on a real PostgreSQL with pgvector --
never by writing rows. Nothing here talks to a model or a provider. It is not part of `scripts/ci.mjs`: it needs a
browser. A capture is evidence for a person to read; a flow is a pass or a failure.

It needs what the deterministic tier builds, a test database server and this machine's Chromium with Playwright:

```bash
npm run test:compile -w @orbit-web/api && npm run build -w @orbit-web/web
export ORBIT_WEB_TEST_DATABASE_URL=…   # node scripts/test-db.mjs starts one in Docker and prints the line
```

| Command | What it writes |
|---|---|
| `node tests/ui/capture.mjs --out=tests/ui/results/<label> [--release=<v>] [--screens=…] [--viewports=…] [--themes=…]` | every listed screen, as whom it names (`who`: Ann, Kim, Mia or Lee, nobody yet, or the acceptance organization's owner) and when (`when`), at 1440×900, 834×1112 and 390×844, light and dark (`screens/`), the browser's console errors, and axe-core's automated WCAG 2.x A/AA findings per screen (`axe/`, `REPORT.md`, `evidence.json`). axe is an evaluation aid: passing it is not conformance. |
| `node tests/ui/flows.mjs [--only=journey,activity,teams,messages,conversations,delegation,ceo-day,reviews,pull-requests,deliveries,starting-over] [--out=…]` | whole flows through the pages, each on an Orbit Web booted for it alone. It ends with 1 when a flow does not come to its end, or when a page threw, broke its own content policy or got a 5xx on the way, and then leaves a picture of every open page in `--out` (`tests/ui/results/flows`, which is not committed). |
| `node tests/ui/floor-perf.mjs --out=… [--sizes=10,50,100,200] [--seconds=10]` | the Office overview's cost in a real Chromium at each office size: main-thread script/task/layout/style time per second (Chrome's own metrics), long tasks, frame times, DOM size (`FLOOR.md`, `floor.json`, a screenshot per size) |
| `node tests/ui/upgrade-fixture.mjs --out=…` | the next release's upgrade fixture: a database as THIS release left it (run on the release's own tree) |

## The acceptance organization (`lib/scenario.mjs`)

One CEO, two departments with their managers, nine employees. Research's manager Minh has handed a part to Oanh, who
has handed it in: the part waits for Minh's review. Finance's manager Hoa has a new mission she has not started. Neither
Minh's review nor Hoa's work can start: the host the company shares is held by another company's long run, and the
capacity the review needs is kept for it before any new work. Both are waits the engine keeps without an owner decision.
So nothing of Northwind executes and no owner decision is open: the Office must say who each occupied employee waits
for, and must not call anybody "working". The seed checks that state before anything is captured (two attempts waiting
for resources, no live run, no open decision).

## A person's own day (`lib/today.mjs`)

Ann has a small company of her own on the same installation, and work in three GitHub repositories, two Azure DevOps
projects and Orbit itself. She signs in at both providers through the pages' own routes (the providers are the tests'
fakes, answering as `gh` and `az` print) and chooses what is watched. An overdue issue changed since she looked at it, a
work item is due today, three reviews wait for her, an employee stopped at a question and another handed in a result; she
gave one issue to Engineering, whose lead handed in what she found; an issue was closed and one review is given. One
repository is paused, one project is no longer hers to read, and one repository's last reading got no answer, so the page
has to say that its list is not all there is.

It is morning where she lives, whenever this runs: of five cities, the first where it is. She turned her briefing on the
day before, so there are two, the newest not read. One thing is pinned, two have a time set aside that run into each other,
one waits for somebody, and one she put off has come back with its reminder. The server's clock is moved through that day
(`boot().clock`, `minute()`); nothing is written past the routes. The seed checks how many things stand in each group before
anything is captured.

An is her CEO, and she let An read what waits for her. An wrote a plan of the day from its briefing, which she has not
taken yet, and answered *Which of my work already has a mission?* (`lib/ceo.mjs` writes what the CEO's AI would).

A rule of hers has reviews prepared that waited four hours. Quynh, who is the department for that, prepared one: it found
that a discount can be more than the cart is worth, and ran the project's tests (`lib/reviews.mjs`).

## A day with Orbit, by keyboard (`flows/journey.mjs`)

Fourteen steps, from the evening somebody new sets Orbit up to the next afternoon, with no company and no AI. They connect
GitHub with the code the page shows, and Azure DevOps, and choose three repositories, a project and a repository of it. At
eight the page and the briefing say what needs them, who waits for it, and that one of five sources could not be read. Two
things are put off until half past one; one of them is merged at 13:20, and at 13:30 they are told of the other alone. One
thing has an address: *Back* returns to the list, and the address opens it anywhere. A repository that is no longer theirs
to read is gone from every page that is open. The server is started again under the open page, which goes on by itself and
finds what was new meanwhile. Somebody else on the installation sees nothing of it. The same at the sizes of a tablet and a
phone, light and dark: no control is covered or out of reach, and no page is wider than its screen. At the end, nothing was
written at a provider and no AI was asked anything.

Everything on the way is done with the keyboard (`lib/keyboard.mjs`: a control is walked to with Tab as a person does, and
after each thing that opens or closes the keyboard has to be somewhere on the page). `boot().restart()` starts the server
again on its own files, database and port. `lib/layout.mjs` says which controls cannot be reached and what is wider than
shown; the captures use the same.

## What goes on by itself (`flows/activity.mjs`)

Nine steps on *Settings → Activity*. To somebody new nothing goes on yet, and each line says where it begins. Of Ann's day it
says first which project she may not read any more, and leads to where that is put right. What GitHub does not answer Orbit goes
on with by itself, and the open page says so once it did. What Orbit gave up on says why, and is tried again right there. What
ran is read by what it was about and how it ended; a line leads to everything the audit recorded with it, and *Back* returns.
Reading is switched off: nobody is asked anything, and what it did stays. It is switched on again and goes on, and nothing
leaves Orbit for it.

## Microsoft (`lib/microsoft.mjs`)

Microsoft is the tests' stand-in (`apps/api/src/testing/fake-microsoft.ts`, and `fake-teams.ts` for the chats and channels
people write in) behind the one port every request to it goes through. It checks each assertion with the very `.cer` file
that was downloaded from the page, and keeps what each person allowed the app. In the browser its sign-in page is a
redirect that answers for the person a flow names: nobody reaches `login.microsoftonline.com`. Orbit Web is told that its
public address is `https://orbit.example.com`; the browser is sent to where it really listens, and so are Microsoft's
calls, which are real requests made as somebody writes.

`flows/teams.mjs` is ten steps: the owner of a new installation enters an app, takes the certificate to it, adds two
accounts of two organizations (an administrator allows the app in the second one by the link), lets one open Orbit Web and
comes back through it; somebody nobody let in is refused; another Orbit Web account sees none of it; the certificate is
renewed with nobody signing in again; the app is removed.

`flows/messages.mjs` is nine: somebody writes and the open page has it, with a notice that says who; a mention in the other
organization; the conversation read as it is in Teams and answered there; one only read there, found as the person comes
back; one they say they are done with; channels allowed, one chosen, and what names them in it; the account removed, with
all that was written to it.

For the captures Ann's first account watches a channel beside its chats, and three people wrote to her: alone, in a group
where one names her, and in the channel. Where the screens need it, she also let that account send, and let Releases, whose
manager is Thu, read a chat and a group and propose messages there (`lib/conversations.mjs`). A rule had Thu answer: one
message went out, of one Microsoft never said whether it took it and Orbit Web looked for it twice, and one waits for her.

## An employee and a chat (`flows/conversations.mjs`)

Eleven steps on a company of its own: its owner lets an account send, at Microsoft; lets a department read one group chat
and propose messages to it; an event source listens to that chat, and a rule on it starts nothing until it is enabled; three
messages one after another start one mission, and none of their words are in it; the answer an employee proposes waits in
Today and on Approvals; its owner writes it in their own words, approves that, and it is in the chat once; the conversation
is answered, and the result accepted; of the next answer Microsoft gives no word, and Orbit Web sends nothing again; it looks
twice, then Today asks, and the owner has it sent; and when sending is taken back, what waited is refused, with why.

## Work made of it (`flows/delegation.mjs`)

Ten steps on a company of its own with two departments and a CEO: nobody is on an issue; who could take it, and what they
may read of it; exactly what would be given; the ticket changes before the press, so nothing is given until it was looked
at again; the mission says where it came from; a later change comes back to its person and changes nothing of the work; the
result is accepted, and the ticket is still open; a mission made in the office is tied to a ticket and untied; the CEO is
asked in the person's own words; a requirement is drafted, gone on with and accepted, and nobody is set to work by it.

## A plan of the day (`flows/ceo-day.mjs`)

Twelve steps on two mornings: what the CEO could do is offered, and allowed in Settings, where the AI that would be given
the day is named; the next morning, with no page open, one plan is written from the briefing; its person looks closer,
gives one thing to the department it named, leaves one out, moves a time into another, and takes the rest; asks a
question from Today and has the afternoon planned in the conversation; limits the runs of the AI; disconnects GitHub, and
everything written from it is gone; and takes the permission back.

## A review prepared by a rule (`flows/reviews.mjs`)

Ten steps on one long day: a review that waits says that a department could prepare it; the rule is written as one thing
and says what it would do with the two that wait; made, it does nothing; enabled, the one that waited long enough is
prepared; the draft names the line of the change; its person writes their own from it and copies that; a new commit makes
it one of a version before, and the new version has its own; the other is prepared when its hours are over, with every page
closed; the rule is switched off; the review is given at GitHub, and the work on it ends. Nothing is written at GitHub
throughout.

The repositories are real ones, in a folder of the moment that stands for GitHub (`boot().git`): no flow and no capture
fetches from github.com. `minute()` lets a minute of the server's clock pass: what is done once a minute is done, and what
that asked for has run. No such minute passes by itself.

## A pull request of the Factory's (`flows/pull-requests.mjs`, `lib/factory.mjs`)

Eight steps on a company with a Software Factory: a project is entered in the form, which says what its work may do; a
verified change comes to its owner as the pull request it would be, and nothing of it is at GitHub; they read the
description and the change, approve that, and it is there once; GitHub is gone the moment the next one's branch was sent,
so the page says nobody knows, and a minute later that it is open; a push that never arrived is theirs to say, from Needs
me; the base moved, so approving is refused with why; one is called off and asked for again; and once the installation and
the project both let it, a verified one goes by itself, but never one that touches what is held apart.

The kit of the API's own tests (`apps/api/src/testing/factory-office.ts`) does the engineer's part: it clones, commits,
has the change verified and proposes it, all with real git in a real folder, on the server the flow looks at. `lib/factory.mjs`
also makes the three companies the captures show: Kim's, on GitHub, with one that passed its checks and was accepted and one
that waits; Mia's, in the same repository, with one a check of which failed after it was handed in; and Lee's, in Azure
Repos, where nobody can tell what became of one.

## What checks it (`flows/deliveries.mjs`)

Eight steps: the owner chooses, in the project's form, which of the repository's workflows have to pass, and holds one to
the version that is there; the pull request opens, and the open page says by itself whose move it is and how each check
stands; handed in while they run, it waits for GitHub in Today, and accepting it is refused with what is missing; one fails,
and it goes back with which check, on which commit, and where; mended it is another commit, for which nothing that ran on
the one before counts, not even green; its checks pass, and what is accepted is that commit, whatever they come to later;
somebody pushes to a branch before the press, and nothing is accepted; and the same in Azure DevOps, in another company's
browser, with a pipeline. What runs is started and ended by the flow, on commits git made; Orbit Web only reads it.

## Starting over (`flows/starting-over.mjs`)

Ten steps, by keyboard: the company's own settings lead to where it is deleted, which says what it holds and what goes with
it; its name is asked for, and left alone nothing happened; the same on a tablet and a phone, light and dark; asked for, what
was being done is stopped, and while the storage gives no answer the page says that it waits for it; so does the office,
whatever page of it is opened; the server is started again under the open page, which says by itself that the company is gone;
the AI connection, the policy and the record of what was done are as they were; the same company is made again by its name, its
CEO hired and its first mission accepted; and another person's company on the same installation is as it was.

## The floor organizations

`seedFloor(size)`: departments of ten, a third of the employees with a run executing (held open until the measurement
ends), a quarter of those with a second mission queued, the rest idle -- on a fake host large enough for all of them.

## Results

`results/<label>/`: `0.8.1-before` is the release 0.8.1 UI (commit 5045580) on these organizations. The repository
keeps every screen at desktop size and the Office overview at every size; a capture writes all of them to disk.
