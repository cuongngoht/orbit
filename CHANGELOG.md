# Changelog

## Orbit Web 0.9.1-rc01

**A prerelease.** `0.9.1-rc01` is the first release candidate of Orbit Web 0.9.1: `latest` stays on the release before it.

**A 0.9.0 database is upgraded at start.** Back it up first, with the data volume: once it is upgraded, 0.9.0 refuses it.
Nothing made before 0.9.0 is migrated, as before.

### A company can be deleted, and made again

- **Settings → Company deletes the company whole.** It says what the company holds, what goes with it and what stays, and
  asks for its name. Its CEO, managers, employees and departments go, with their desks, files, missions, records,
  repositories, automation and Software Factory; your account, its sign-ins, AI connections, chats, research, mailboxes,
  policy and audit log stay. Then another company can be created, by the same name too. It cannot be undone
  (`GET /api/office/deletion`, `DELETE /api/office`; ADR 0068).
- **It is done when nothing is left, and not before.** What runs is stopped, and nothing of the company begins, changes or
  goes out any more. The page says how far it is and what it waits for; it goes on by itself through a storage that does not
  answer and a restart of the server.

## Orbit Web 0.9.0-rc01

**A prerelease.** `0.9.0-rc01` is the first release candidate of Orbit Web 0.9.0: `latest` stays on the release before
it, and only a compose file that names `0.9.0-rc01` runs it.

Orbit Web **0.9.0** answers one question each morning: what do I do today, and why? It finds your work at GitHub, in Azure
DevOps and in Microsoft Teams under your own sign-ins, briefs and reminds you, lets your CEO plan the day with you, prepares
a draft of a review that waits too long, and gives a thing to a department when you say so. And its Software Factory opens
real pull requests, and lets you accept one only for what its checks say about this very commit. The decisions are in ADR
0067; what was proved, by which test, and what could not be tried before the release is in
`integrations/orbit-web/docs/0.9.0-acceptance.md`.

**0.9.0 starts from an empty PostgreSQL database.** 0.8.x was experimental: a database made by 0.8.2 or before is refused
at start and left exactly as it is, with how to back up and start afresh.

### Orbit Today

- **A person's day, on the server.** Working days, the hour of the briefing, quiet hours, how long a review may wait and
  when work is stale are kept for each account, in an IANA time zone, across daylight saving (`GET` and `PUT
  /api/today/preferences`, with `If-Match`). Before a first save the server suggests 08:00 on weekdays and schedules
  nothing.
- **Your own GitHub and Azure DevOps (Settings → Connections).** Each account signs in at the providers as itself, in a
  profile of its own that no chat, employee, Factory order or other account can use, and never in the installation's
  shared one. It sees who it is there, whether the sign-in could write, when it was last checked and what is wrong, and
  chooses the repositories and projects to watch (up to 200, each paused, paced or removed on its own). Orbit Web asks no
  CLI for a token and writes nothing at a provider with it. Another identity ends the connection instead of inheriting it,
  and what it watched waits until a person confirms each. Watching a repository gives nobody access to it.
- **Orbit finds your work by itself.** The open issues assigned to you, the pull requests that ask for your review by
  name, the Azure Boards items assigned to you and the Azure Repos pull requests where your vote is owed are read in every
  repository and project you chose: when you choose it, every 30 minutes unless you say otherwise, on **Read now**, and
  when a verified webhook the account already receives says something happened there (polling alone is enough, so nothing
  has to be reachable from outside). Something missing from a list is asked for by its id before Orbit says it was closed,
  reassigned, withdrawn, reviewed, moved or hidden; a source that fails says so, closes nothing, and never costs the
  others their reading. A preview shows what is yours in a repository before you choose it. No AI is asked, no mission is
  created and nothing is written at a provider (`/api/today/sync`, `/api/today/sync-runs`,
  `/api/today/sources/:id/retry`, `/api/today/connections/:id/preview`).
- **Today: what needs you, and why.** A new page (`#/office/today`, **Today** in the sidebar) opens with how many things
  need you, what presses, who waits for you and how much of it could be read, then lists each once: what needs your
  decision, what is yours to do, what waits for others, what a mission of yours works on, and what ended in the last
  week. What blocks work comes first, then what is overdue, due today, a review that waits, what is new. Every row says
  where it is from, why it is there, until when, how fresh that is, and leads to the one place it is dealt with: the
  provider's own page, Needs me, Governance. Filters stay in the address, each thing has an address of its own with what
  changed since you last looked, and an empty list is never called a finished day while something could not be read. It
  works with no company and no AI (`GET /api/today`, `/api/today/items`, `/api/today/items/:key`, `POST …/seen`).
- **Your own plan.** Pin what comes first and order it, set some of a day aside for a thing, put it off until an hour, a
  time or your next working day, or say whom you wait for. It is yours alone: no due date moves at a provider, nothing is
  booked elsewhere, two times that run into each other are said, and a decision you put off is still asked for in Needs
  me (`PATCH /api/today/items/:key/plan`, `PUT /api/today/pins`).
- **A briefing for each working day.** Once you turn it on (**Settings → Today**), the server makes one at your hour, with
  no browser open and no AI: how things stand the first time; later what became yours, what changed and what ended since
  the one before, what is overdue, due, waiting for a review or not moving, which sources could not be read, and the
  three things that came first, with why. A source that was away loses no news; after a stopped server only the newest is
  made; another hour or zone repeats nothing (`/api/today/briefings`).
- **Reminders that hold.** A time you chose, a due date that is near or past, a review that waits longer than you said and
  a change that matters are told in Orbit Web, once, by however many servers run. Each is looked at again at its provider
  first: what was closed at 13:20 is not told at 13:30, and what could not be checked is said to be so. Orbit's own keep
  to your working days and quiet hours. Nothing is mailed or posted (`/api/today/reminders`).
- **Give it to somebody, once, and see what you give.** A thing on Today can be given to a department, tied to a mission
  that is about it, taken to the CEO or drafted as a software requirement; its page says first who is on it already. Before
  a mission is made you see exactly what would be: who gets it and why them, the words, each field that goes along, what
  its receiver may read, what it runs with. What is confirmed is what was shown: when the thing, its receiver, their
  access, the template or the limits are another by then, nothing is made and you see what changed. Two pages, two keys or a
  lost answer make one mission. What a provider says goes beside the mission as data, to who may read the place, never
  into its words; of a conversation, only the messages you tick. A later change comes back to you and changes nothing of
  the work. A result accepted, a record published and a ticket closed are told as three facts (`GET
  /api/today/items/:key/delegation`, `POST …/delegation-preview`, `…/delegate`, `…/link` and `…/requirement`, `POST
  /api/today/links/:id/confirm` and `…/end`, `GET /api/today/missions/:id`).
- **Your CEO can plan your day with you.** Under **Settings → Your CEO** you let the CEO you appointed read what waits for
  you, by name: which AI, through which connection, and whose work goes along. Then ask it from Today or in CEO Chat --
  *What should I handle before 10:00?*, *Who is waiting for me?*, *Which of my work already has a mission?*, *Plan my
  afternoon* -- and, if you turn that on, it writes a plan from each day's briefing by itself, with no page open: in which
  order, why, how long each may take, who else could do it, and what it does not know. Names, due dates and links are
  Orbit's own, and so are the free times it lays the plan out in. You change it, take it, which sets those times aside for
  you and does nothing else, or put it away. It is given names and dates, never a description, a comment or a diff, has
  no tool, and runs behind every review and mission, as often a day as you allow. What it wrote from your GitHub, Azure
  DevOps or Teams goes when you disconnect them. With no company, no CEO or no AI your briefing is as it was, and Today
  says why there is no plan (`/api/executive/day`, `GET /api/today/named`).
- **A review that waits too long has a draft, if you want it to.** A new kind of rule under **Automation → Trigger rules**:
  *when a pull request in these repositories has waited for my review for 4 hours, have Engineering prepare a draft*. You
  write it as one thing -- which repositories and branches, how long, who, whether they may run the project's tests, how
  many and how much of the machine --, see what it would do with the reviews that wait now, and enable it. From then on the
  hours are enough: no webhook, no open page. Each version of a pull request has one draft, whatever number of rules and
  servers there are, and a new commit has it prepared anew. Whoever writes it gets that version of the change in files and
  reaches nothing else: no network, no connector, nothing on a desk. The draft names files and lines the change shows, or
  is not taken; it says what ran, what was only read and what nobody could verify. It stands on the pull request's page
  in Today: read it, write your own from it, copy that. Orbit posts nothing, and once you gave your review the work ends
  by itself (`/api/pull-reviews`, `/api/pull-reviews/rules`, `POST /api/pull-reviews/preview`).
- **A software requirement can wait as a draft.** The dialog that freezes one saves it, goes on with it later and changes
  an accepted one as a new revision. A refused acceptance no longer drafts a second requirement.
- **Microsoft Teams accounts, through one app and a certificate (Settings → Connections).** The first account of an
  installation enters the app it registered in Microsoft Entra; Orbit Web makes the certificate, whose key never leaves the
  server, and asks Microsoft whether the two belong together. Then each person adds their own Teams accounts, up to ten in
  as many organizations, each by its own sign-in at Microsoft. Delegated permissions only, no client secret. An
  administrator who has to allow the app gets a link, and needs no account here. A certificate about to run out is said
  thirty days before, and replacing it signs nobody out (`/api/microsoft/app`, `/api/today/microsoft/sign-in`,
  `/api/today/connections/:id/orbit-sign-in`).
- **What people write to you in Teams is on Today, as they write it.** A chat, a group or a meeting's chat in which
  somebody wrote since you last read or answered is one row, with who, how it begins, how much waits and to which of your
  accounts. It ends when you answer or read it in Teams, or say **Done** here. You are told in Orbit Web at once, one notice
  for a conversation and one for each message that names you, outside your quiet hours; the 08:00 briefing has a part for
  what waits. A row's page shows the conversation as it is in Teams now, read with your own sign-in. A channel is watched
  if you choose it, and brings what names you. Microsoft calls Orbit Web when something is written, and only says where;
  everything is read whole once a day besides, so a call that never came costs a day at most. No AI is asked, none of it
  writes in Teams, and of what was written Orbit Web keeps the beginning of one message, while it waits
  (`/api/v1/hooks/microsoft-graph/…`, `GET /api/today/items/:key/messages`, `POST …/handled`, `POST /api/today/visit`).
- **Employees may work with a Teams conversation, if you let them.** None reads anything of your accounts until you turn one
  on for a department or an employee and choose conversations, for 90 days unless you say otherwise. An event source can
  listen to one conversation, and a rule on it starts work when somebody writes there: messages one after another are one
  event, which says who, where, when, whether it names you and whether you answered since, and never what was written.
  Work goes only to somebody who may read that conversation, which is asked again each time. And an employee may propose a
  message to a chat, from an account you let send: you see the chat, who reads it and the text, change it if you like, and
  approve exactly that. New words, or somebody new in the chat, are asked for again. It is sent once: when Microsoft gives
  no word, Orbit Web looks for it in the chat, never sends it again by itself, and asks you on Today when it is not there.
  What a rule started always waits for you, whatever the policy says (`/api/teams/outbound`,
  `/api/teams/connections/:id/conversations`, `conversations` on the access of a department and an employee, the event
  source `microsoft_teams`, the tools `teams_conversations`, `teams_read` and `teams_propose_message`).
- **Sign in with Microsoft.** A person may let one of their Teams accounts open their Orbit Web, after giving their
  password. It is found by directory and object id, never by an address, makes no account for a stranger, and the password
  goes on working (`POST /api/auth/microsoft/start` and `/finish`, `GET` and `DELETE /api/auth/identities`).
- **Outlook mailboxes need no registration of their own.** They go through the same app; `ORBIT_WEB_EMAIL_MICROSOFT_*` is
  still used where it is set. A mailbox sends only if its person asked for that on the mailbox, whatever they allowed the
  app elsewhere.
- **A public address, from `.env`.** The three compose files pass `ORBIT_WEB_PUBLIC_ORIGIN`, `ORBIT_WEB_ALLOWED_HOSTS`,
  `ORBIT_WEB_COOKIE_SECURE` and the mailbox registrations on to Orbit Web. Before, a value written there did nothing.
- **See what goes on by itself (Settings → Activity).** Of everything Orbit Web does while nobody looks -- reading, the
  briefing, reminders, your CEO's plan, rules, drafts of reviews, pull requests, what is on its way out -- it says whether it
  is on, when it last did its work and does it next, and what stands in its way: one cause once, since when, and a link to
  where it is put right. What needs you stands apart from what Orbit goes on with by itself. Beside it are what waits for its
  turn, how much of what an AI may be set to by itself is used, and what ran, by feature and by how it ended, with how long it
  took and how often it was tried. A line leads to everything the audit recorded with it. What Orbit Web gave up on is tried
  again there (`GET /api/activity`, `GET /api/activity/log`, `GET /api/governance/audit?correlation=`).
- **Each of these can be switched off by itself, and nothing goes out by itself afterwards.** What ran stays to be read. On
  again, a thing goes by what is so now and makes up for nothing it missed. A pull request that was let go and is not open yet
  when the Factory is suspended is put before you once it goes on, however long that takes; one that went by a project's own
  switch ends with it. A Teams message that was approved and is not out is called off with its account's right to send, and
  with its employee's right to propose it. It happens when the right is taken away, so giving it back brings nothing back.
- **Ten new policy actions.** Reading Today, managing its sources, changing a personal plan and handing work over are a
  person's alone. Discovering work, giving what waits for a person to the AI their CEO runs on, preparing the CEO's daily
  plan and preparing a review draft may also run as Orbit's own background work, never as an agent or an outside system.
  Reading a granted Teams conversation (`teams.read`) is allowed by default, and sending a message there (`teams.send`)
  waits for a person.

### Software Factory

- **A verified change becomes a real pull request, once, at GitHub and in Azure Repos.** The engineer proposes it, and one
  worker of the server makes its branch and opens it, with the sign-in the company's work uses. The commit is made from the
  very tree that was verified before anybody is asked, so what is approved is what is there: this commit, on this branch,
  onto this base. A branch is only ever made: none is written over, and never the default or a protected one. When the base
  moves or the work has another candidate, the proposal is over and says so, and the change is verified again. The same
  candidate never gets a second pull request, under whatever name.
- **Nobody answered is a state of its own.** A push or a request whose answer was lost, or a server that stopped in the
  middle, is read back: what is there is taken for it, the request that is still missing is opened after everything was asked
  again, and what cannot be told is put before you, in Needs me and in Today. **Look there now** only reads. Two servers make
  one branch and one pull request.
- **It waits for you unless you said otherwise, three times.** It goes by itself only when the account's policy allows
  `repository.pull_request`, the installation sets `ORBIT_WEB_FACTORY_AUTO_PR=1` and the project's binding lets it -- and
  never when it touches what the project holds apart, or what decides how changes are built, checked and reviewed. **In
  0.8.2 it opened at once**, under `connector.write`, also where the policy asked for an approval; the setting was on when
  unset. The approval shows why you are asked, the files held apart, the description and the change itself.
- **A project says what its work may do.** The form under **Company settings → Integrations** has the branches a change may
  go onto, what a new branch begins with, the checks that have to pass, the files held apart, the environments it may change
  and the two switches; each change of it is kept as a revision. **The binding's contract changed**: `allowedBranches` is
  `baseBranches` and `branchPrefix` now, `requiredWorkflows` takes the place of `gateDefinitions`, and eight fields 0.8.2
  kept without anything reading them are refused (`permittedApis`, `mcpServerIds`, `observabilityResources`,
  `dependencySources`, `pipelineIds`, `deploymentTargets`, `rollbackConstraints`, `maxDurationMinutes`). **Work beyond Local
  Verified needs a project.**
- **A result is accepted for what its target says, or not at all.** Orbit Web reads GitHub Actions and Azure Pipelines
  itself and holds a delivery to the checks its project names. A check counts when it passed on the verified commit, or on a
  merge of exactly that commit onto the one it was verified on; the newest run speaks; and green for another commit, branch,
  fork or a check of the same name is nothing. The pull request and its checks are read once more as you press **Accept…**,
  and what you accept is kept as it was judged. In 0.8.2 `PR_VERIFIED` asked for no pull request and no check.
- **Each delivery says whose move it is**: yours, the engineer's, Orbit Web's or the provider's, with every step apart and
  what is short of the target. A result whose checks still run is handed in and waits at its provider, in Today under
  *Waiting*; one that failed goes back with which check it was, on which commit, and where it says why. A hand-in is refused
  to an engineer whose pull request has a failed check, and tells them which. A check that does not get going by itself --
  somebody has to let it run there, or nothing starts it -- is yours to look after, and says so. A provider that does not
  answer is asked again; one that no longer lets Orbit Web in is yours to put right, and the page says where.
- **Only a target that can be reached is offered.** Orbit Web opens pull requests and ships nothing that deploys, so
  **Staging Verified** and **Production Verified** are closed on an installation as it comes, with why, and a transfer that
  asks for one is refused (`delivery_target_not_supported`; `closedTargets` on `GET /api/factory/readiness`). In 0.8.2 such
  work was taken, and nothing could ever carry its release out. The Factory's writes to outside databases belong to those two
  targets and are closed with them. A deployment driver, which is code, opens them.
- **What anybody sends about CI is a note.** `POST /api/factory/orders/:id/ci-receipts` refuses `trusted` and opens
  nothing. `GET /api/factory/repositories/:id/workflows` lists what a repository has to choose from. A webhook has a
  delivery read sooner and is never believed; without one it is read by itself, less and less often while nothing moves, and
  goes on after a restart.
- **One place to deal with it.** The work order stands first on its mission's page and says where its pull request is, at
  which commit, what it waits for, when Orbit Web goes on by itself and what you can do: approve it, look, go on, leave it,
  call it off, have the same one put before you again (`POST /api/factory/proposals/:id/cancel` and `…/again`, `POST
  /api/factory/intents/:id/reconcile` and `…/decision`, `GET /api/factory/orders?mission=`).
- **The three `ORBIT_WEB_FACTORY_*` settings are passed on by the compose files.** Before, a value in `.env` did nothing.
- **Its pages say everything the server holds to.** A project's page has the databases and the AI providers its work may use,
  and what it may spend; the timeline says who recorded each piece of evidence, how many there are, and calls no stage done the
  work never went through. Archiving a database, taking back a capability, suspending the Factory and turning it off are asked
  once more, and everything can be done with a keyboard.
- **You try a capability before you turn it on.** One that was drafted is tried on a database you choose, with a query you see,
  under **Company settings → Integrations → Capabilities**. In 0.8.2 nothing in the product tried one, so none could ever be
  turned on. One that is for a project is used by the work orders of that project and of no other, and says which one it is.
- **You say what is asked for, and only you.** Giving the Factory a requirement fills in no exclusion, risk, criterion or
  reason. It asks for at least one thing the result is held to, and shows the files to hand in.

### Fixed

- **A database shows only what it was registered to show.** Its row filter and its masked columns were looked for among the
  names a *query* gives its columns, so `email AS e` came as it is, and a table without the filter's column with everybody's
  rows. They hold now in every table where it is read. A table or a function that was not allowed could be read after a comma, in
  parentheses, behind `TABLE`, under the name of a CTE, or by a statement that PostgreSQL reads otherwise than the check did; an
  error could quote a value, and the plan of a query tell of rows that are not shown; a capability's command went to databases
  outside the project; and a filter, mask or schema that was written wrong was dropped without a word. **If you registered a
  database in 0.8.2, look at what its rows may have shown.**
- **What a database answers is right.** Of two columns of one name one was lost, a date could be the day before, and a masked
  column never told that it holds nothing. A look at a large schema stopped at its 500th column without a word and knew no key
  and no reference; and names such as `comment`, `FETCH FIRST`, `ROLLUP` or a list of column names were refused for how they look.
- **A write to an outside database needs a condition PostgreSQL sees.** One inside a comment, a string or a query in parentheses
  counted as the condition of an `UPDATE` or a `DELETE`.
- **A password nobody uses any more is removed from the machine**: that of a database's writer that was replaced, refused by the
  database, or archived with it.
- **The Factory can be turned off after work was called off.** The order was shown under way for ever, and "finish or cancel
  them first" came back however often it was cancelled.
- **Changing the engineer changes what you changed.** It switched web search off, gave back a plugin that had been taken away,
  and could move the engineer to another AI. **Another AI for its next attempt…** on the timeline works.
- **A capability ends once, and an earlier version comes back only if it was in use.** Ending it again wrote over the reason.
- **A request that says something wrongly is told what.** The Factory's routes dropped a field they did not know or answered
  500; each wrong field is named now. An id that is none answers 404 everywhere, and so does a list under something that is not
  there.
- **Your time zone has the name it has now.** Some browsers say `Asia/Saigon` in Ho Chi Minh City; the list offered both.
- **Three badges can be read in the light theme**: where a record comes from, a plan of the chat that was superseded, and the
  languages of an employee. They were white on white.
- **What a project protects is protected.** The files a change touches were read from the text of its patch, where git
  writes a name with an accent or a quote in another way: such a file was missed. And `docker/**` or `.github/workflows/**`,
  which the form itself offered, matched nothing. Both are read from git's own trees now, with `*` and `**`.
- **"Allowed environments" of a project are held to.** They were kept and signed, and a deployment, a rollback or a database
  write elsewhere went on.
- **A verification with many checks finishes.** Its summary could be longer than the evidence takes; the receipts were
  signed, and the work order never got its candidate.
- **A verification that fails counts, also after one that passed.** On the very same tree the earlier pass went on being
  what a pull request and a hand-in were let go by.
- **A merge is of the pull request it says it is.** `git_merge` could be proposed with any number and commit. It is held to
  the work order's own pull request, at its commit, with its checks passed.
- **A release is not well because somebody says so.** `POST /api/factory/releases/:id/verify` took any body for any release.
  It takes what was seen there, and only of a release that was approved, carried out and confirmed; what was sent to a place
  last is what runs there. And the same deployment can be asked for again once something else took its place: it was refused
  as a duplicate for ever.
- **A release that was replaced is not sent.** One that had been approved could still go out after a later one took its place,
  and one that was refused took the place of the one before it all the same. Nobody is asked to approve one any more that
  gave way.
- **What the independent verification ran is told from its own record.** A note that called itself one could stand in its place
  on the result.
- **What is accepted stays accepted.** A step of the engineer's that was still on its way set the stage of finished work back,
  and a runtime chosen for it changed the engineer for nothing.
- **A hand-in whose answer was lost is one that was taken.** The engineer who sent it again heard that another attempt had
  taken their place.
- **Accepting work, sending it back, handing it over or calling it off can no longer lock up with what its employee records at
  that moment**, nor a lead's plan with either. The person was told that something went wrong.
- **A branch's name is held to git's rules in each of its parts**, wherever Orbit Web takes one: `feat/.x` and `a.lock/b` were
  let through, and failed at git.
- **The Factory, or any employee, can be suspended while their work is paused.** It was refused.
- **Pages say what they could not read.** The approvals in Needs me and the work order on a mission's page were left out
  without a word when they could not be read, and an approval asked for while the page was open did not show. A decision
  about something whose outcome is unknown leads to where it is settled.
- **An answer of the CEO ends when it should.** One that still waited for room when its AI connection was disconnected
  waited for ever; one a person stopped while it was starting ran on, unseen; and one that took long to start could be
  taken for lost, because its claim was only renewed once the AI ran.
- **Giving a mission from CEO Chat can no longer lock up with another change of the same account** made at that moment.
- **Archiving an employee can no longer lock up with their accepted work being put on their desk**, nor archiving a
  department with work being given to a member of it. The person was told that something went wrong.
- **Giving work that brings a repository holds nobody up.** GitHub or Azure DevOps was asked about it with the account's
  records locked, so everybody else of the account waited for as long as the answer took. It is asked first now, whichever
  way the work is given.
- **The record of an employee's run names the version of Claude Code it ran on**, from the first run on. It named none until
  somebody had used the chat since the server was started.
- **OpenAI Codex works with an API key.** The Codex in the image says of a key it holds "API key configured", where earlier
  ones said "Logged in using an API key"; Orbit Web knew only the earlier words, called the connection an error and used it
  for nothing.
- **A run whose AI could not be reached says so.** Codex waits for the network for as long as it is let. When the time of an
  employee's attempt was over, or that of an answer of the CEO, all that was said is that it had taken too long; what it was
  still waiting for is said with it now.
- **What a page says of a wait is true of it.** A mission's page blamed memory for every wait, and promised that the work
  would start by itself where it never can as it is configured. And why the Factory's hand-in waits for you is no longer cut
  in the middle of a word.
- **On a phone, a link to a section of Settings opens that section** where Settings is open at its list already.
- **What you do right after an answer is no longer refused.** Deleting a chat, moving its working branch, asking the next
  research question, or deleting a research session or its workspace the moment an answer had ended could be refused with
  `run_active`, while the last of that run was still being written down. It is waited for now.
- **A finished chat opens at its end**, also when its address is the first thing a browser opens. It stood at its beginning.
- **A chat speaks of a subagent only where one worked.** Every tool offered *Hide subagent activity (1)*.
- **The plan of a mission says a part's title once.** It stood above the part, and again at the head of its goal.

### Documentation

- **[The front page](README.md) introduces Orbit to people who are new to it**: what it is and whom it is for, a trial on
  your own machine in a few commands and how to remove it again, what it looks like, and good habits for the first weeks.
- **The manual of Orbit Web begins with where to find what.**
- **The pictures are of 0.9.0**, taken from Orbit Web itself with made-up people and repositories. Two are still of 0.8.1: the
  ones of runtime security, which need a sensor in the kernel.
- **The manual says what a new account allows.** It said that registering a repository grants nobody anything, that a new MCP
  server is off for every employee, and that an employee's write waits for your approval. Since 0.8.2 each of these is open
  until you narrow it. The manual says so now, with where to narrow it.

## 0.7.0

A minor release of the Orbit plugin. **What Orbit learned about a project moves to another computer as one file.** A new
skill, `orbit-transfer`, and its command, `cli/transfer.mjs`, export a project's architecture, knowledge, knowledge gaps,
generated playbooks, engineering facts and lessons, and bring them in there beside what that computer already knows. The
guide is `docs/transfer.md`; the decision is ADR 0066.

All contract changes are additive: `cli/transfer.mjs` (`list`, `export`, `inspect`, `verify`, `import`, `history`,
`status`, `rollback`) and the `.orbit` package, format 1; the room `<store>/transfers/`; the source `imported` on an
architecture fact, a claim and an engineering fact; `origin` on every record a package brought (`importedFrom` on a
playbook's draft); the journal outcomes `imported`, `localize` and `withdrawn`; `imported` on a node or a relation of
`architecture graph --json`; `knowledge claims --json --rows=<n>`; `cli/skill-factory.mjs draft <id>`; the option
`skill_transfer`; and a 27th skill. A project's knowledge room holds 65,536 claims, where it held 4,096.

**Portable project intelligence (ADR 0066).** What is true because of the repository's content is true wherever the
repository is, so it travels. What is true because of one machine or one person stays: how often something was confirmed,
who approved it, registrations, policies, credentials, sessions, absolute paths.

- **An import is a set of candidates.** Each record goes through the door its owner already has, and lands unverified,
  with no session behind it, held to the hashes of the files it was read from, and marked as another machine's word, a
  mark nobody can type in. A session here that sees the same thing takes it over from zero, and the same package imported
  twice changes nothing. Imported playbooks are drafts: nothing registers one but a workflow that needs it, and a person
  activates it in Orbit Control.
- **Shown first, and decided by what is here.** `export` and `import` write nothing without `--apply`. Every record is
  one of eleven states (`NEW` to `INVALID`), by content and evidence, never by a date. By default what is here stands;
  `skip`, `merge` and `review` are there to choose, and `replace` is a person's. `export --except=<id>` keeps back a
  record that `list` showed.
- **An import is no scan.** Imported architecture is there to read at once, each fact marked for whether what it was read
  from is what is here. A checkout nothing here has scanned still gets its first scan, 0.6 seconds for 10,000 files; no
  package can say it had one.
- **No answer changes for having imported.** A claim from a package stands under every claim made here, so it answers
  where nothing did and is named beside yours where the two differ. A word of the package's vocabulary that would make
  rivals of two claims held here stays out, and says which two. Nor does a package take up the room of what is learned
  here next: what a session records is counted beside what sessions here recorded, and nothing else.
- **What leaves is said, and what must not is looked for.** A record that names a machine it was learned on, a folder there
  or its user stays, the folder in any spelling a system or a shell has for it, unless the repository says the name itself.
  So does one that holds something shaped like a credential, a token nobody named included. `docs/transfer.md` says what
  that search cannot see. A room of the store that this user may not look into ends the command: it is never taken for an
  empty one.
- **Whose project it is comes first.** The same remote or the same declared id is the same project, whatever the branch,
  the commit or the folder. Another project is refused. A fork, or a checkout with no remote, is asked about at a
  terminal, where a person reads the plan and types its id: a step meant for a person, and no proof of one, so nothing is
  trusted for having passed it. Playbooks alone may cross, with `--reuse-skills`.
- **Finished or taken back, never half.** An import keeps a journal and writes in batches. One cut short is finished by
  asking again; `rollback` takes out what that import brought: what nobody has changed since goes, what stood there
  before comes back, and what somebody here has written or decided since stands, and is named. It needs the journal and
  no other file, and imports of the same records can be taken back in any order, one at a time, whatever the clock did
  between them: a record several of them brought goes with the last. A gap that was found here by what goes stays, and
  is named with the run that settles it. What the journal says is on the disk before a record is written, what takes a
  record's place is there before the old one goes, all a rollback did is there before it says it is over, and what no
  journal says is looked at. Other sessions may record meanwhile, and an import that wakes up on a laptop which was
  closed finds out before it writes anything more. Held at every single write of an import and of a rollback: the
  process is killed, or put to sleep while others go on, the disk is full, and the power goes, that one on a disk in
  memory which keeps no more than a real one promises. A record here that nobody can read is named by whatever looks
  through its room, and stops nothing that is not about it.
- **A package is untrusted input.** Its size, depth, spelling, fields, paths and digests are checked before a word of it
  is believed. A record holding something shaped like a credential neither leaves nor lands, one whose text could pass for
  a line of Orbit's own is refused, and so is a playbook that looks like it is trying to take its reader over. The file is
  plain text, unsigned, and says so. Nothing in one runs, and nothing opens a network connection.
- **Asked for in English or Vietnamese.** The router needs two things to hear a transfer: what Orbit keeps, and that it
  is to be moved. "Export what we learned" is one; "what we learned about the export" and "add the export endpoint" are
  not. A `.orbit` file named by its name is enough alone. A prompt at work on something else, or one that names what is
  moved by an everyday word ("nạp kiến thức vào chatbot"), has to name the other computer as well. Three sentences are
  heard without it: what is missing is to be synced from this file, this skill is not to be active yet, this backup is to
  be checked before it is imported -- a database's too, which the router cannot tell apart. It is built to stay silent
  rather than to interrupt: of 200 prompts that only sound like a transfer it takes one for one, and it hears 72 of
  120 real requests, all 320 written without sight of its words. Of 118 more, written by somebody who had read them to be
  taken wrongly, 22 are: most in a project that is itself about orbits, or whose own files end in `.orbit`. Any other
  prompt is routed as in 0.6.0. A request it misses reaches the skill by its description, when the host's model picks it,
  or by `/orbit-transfer`.

**Large projects.** Measured between two simulated computers (`test/perf/transfer.bench.mjs`): 62,000 records, 50,000 of
them claims, are exported in 12 seconds, imported in 39 and taken back in 18. Four things were asked again for every
batch or every record, and are asked once now: what a scope hashes to, a journal, the claims' folder, and the lock that
all projects of a machine share. `architecture ensure` and a question of the knowledge room are quicker on a large
project for it, whether or not anything was imported.

**Fixed on the way**, each with its test:

- A write that died after its journal line was finished only when one of a few named fields had changed, in the knowledge
  and the engineering memory alike. A process killed in the middle of a journal line took the next line with it.
- On a disk with no room left, a command waited ten seconds and then blamed another session, or, where there was just
  enough for its lock, ended in a stack trace and exit 1 -- which says, of a test case whose every check held, that the
  product failed. A command that cannot write what it was asked for ends as BLOCKED (3) now, says at once that the disk is
  full, and leaves no lock in the way. (`resources observe` still goes on, and says of each part that it was not kept.) A
  record another session removes while it is being read is one that is not there; it was an error.
- On a disk that can only be read, a command that had to make a folder said that the folder was not there (`ENOENT`). It
  gives the system's own reason now (`EROFS`).
- A command that was held up for more than a minute while it wrote -- a closed laptop, a program stopped at a terminal --
  went on afterwards over what another session had recorded since. Among facts, claims, gaps, playbook drafts and lessons
  it finds out now, before it writes, and ends as BLOCKED (3): run it again. Lessons are written in turn, which they were
  not, so `learn analyse` no longer brings back what `learn forget` took out while it ran.
- One empty file among the knowledge gaps, as a power cut can leave, made every command that reads them refuse. A file
  with nothing in it is no record now, and is reported as no damage, among facts, claims, gaps and lessons alike.
- A power cut soon after a checkout's first command could leave the two small files its store is found by with nothing in
  them, and every command then refused that store. They are on the disk itself before they have their names now.
- `knowledge verify` closed gaps it had not looked at: with more than twelve capabilities to ask about, more needs than one
  question keeps, or more claims to follow than it goes through, whatever lay past the bound counted as implied by nothing
  here any more. It leaves those as they are now.
- `knowledge claims` left out what holds only under a condition wherever nothing could settle which of the other claims is
  right. It is named there too, as it is beside every other answer.
- A tool called `constructor.mjs` in a playbook, a comparison called `toString` in a declared workflow, an architecture
  fact of the kind `constructor` and a playbook whose manifest is a link, or the word `null`, each ended in an error of the
  engine's own.
- A sentence recorded over several lines -- an architecture or engineering fact's, a claim's reason -- is kept on one. Its
  later lines were printed wherever it was read as if they were Orbit's own.
- `client_secret=…` and `db_password: …` are masked in a sentence, as they already were as a field: a secret's word at the
  end of a longer name is still one. A password's Vietnamese word is one too. This holds wherever Orbit masks text.
- A dozen patterns that read a playbook, a manifest or an identifier cost the square of a text's length; each is linear.
- `context --for` took minutes in a project where a thousand claims cite one file, and a question that thousands of claims
  answer cost the square of their number. Each is read through once now (`src/grouped.mjs`): 1,500 claims took 173
  seconds and take one. A line that lists rivals names seven and counts the rest.
- Past some three thousand claims on one question, `context` left out everything knowledge had answered, without a word:
  the answer outgrew the pipe between the two commands. It asks for as many rows as it can use (`knowledge claims --json
  --rows=<n>`; `counts` says how many there are).
- Characters that show as nothing (Unicode tags, zero-width, soft hyphens) are refused in a playbook, because they hide
  an instruction from whoever reviews it. Words written as JSON escapes in `workflow.json` are held to the rules on
  instructions, hidden characters and secrets.
- Satellite served a generated playbook nobody had activated, and would have generated another around one that was
  waiting for a person or switched off.
- A person's rollback to an earlier version of a playbook mixed the files of a waiting draft into it.
- The check of Five Lines of Code over the whole plugin took over a minute and takes about a second, and finds what it
  found: at every brace it had looked through all of the file above it for the blanks at its end.
- `learn lessons --state=` lists what it selects, where it only ever listed validated lessons. One commit abbreviated at
  two lengths is one build, so no note or lesson is stale for its spelling.

Not in this release: Orbit Control has no page for transfers, and a package is neither encrypted nor signed.

## Orbit Web 0.8.2

Orbit Web **0.8.2** turns the virtual office into a **governed autonomous operations** platform: durable background
execution, an Enterprise API for external systems, event-driven automation, governed Microsoft and Google mailbox
integration, external result delivery, desk-stored employee intelligence, live employee and department performance
measures, and company/department Objectives (OKRs).

0.8.2 then hardens all of it for operation (ADR 0064):

- company records and a CEO Desk;
- review-first scheduling;
- company → department → employee access;
- persistent employee repositories;
- a CEO that answers from records and delegates selectively;
- runtime security off by default.

0.8.2 further adds the **Governed Autonomous Software Factory** and **unified single-image packaging** (ADR 0065):

- built-in, routing-isolated `SOFTWARE_FACTORY` department and single engineer position (`SETUP_REQUIRED` until explicit owner setup) with guided setup, governance hub, and unified multi-runtime (Claude Code, OpenAI Codex, Google Antigravity) connector support;
- frozen SHA-256 requirements, project bindings with managed repository picker, and transactional exactly-once transfers (separate from business acceptance);
- `MAX_AUTHORIZED` resource allocation preserving review holds, DRF fairness, and joint storage accounting;
- full default **Orbit Plugin** access (`/opt/orbit/plugin`: 62 CLIs, 30 skills, 20 agents) across Claude Code, Codex, and Antigravity for Software Factory work orders (preserving explicit owner revocation, digest checks, dual-plane isolation, and unchanged Chat/ordinary-department defaults);
- independent control-plane sandbox verification (`factory_verify_candidate`), hard server-side PR tree gate (`reconstructedTree === verifiedCandidateTree`), automatic feature-branch PR creation after Control-Plane `PASS` (while keeping `main`/protected branches, `deny`, `LOCAL_VERIFIED`, merges, and production boundaries protected), governed PostgreSQL read/write intelligence (`db_intelligence.*`), autonomous capability development/conformance, durable 6-step external-effect reconciliation, and redacted operational metrics;
- **one unified Docker image** (`ghcr.io/cuongngoht/orbit-web:0.8.2`) serving the API/web app, allocator, session sandboxes, employee tool/model planes, and storage helper.

The Orbit plugin it bundles is 0.7.0, above. **0.8.2 starts from an empty PostgreSQL database** (migrations 1
through 20). A database made by 0.8.1 or earlier, or by an earlier build of 0.8.2, is refused at start with the
`db.js reset --confirm=<database name> --with-data` command.

### Operational floor & durable operations (P0–P1)

- **Operational Office & live counts:** the Office floor, roster and Overview show what each employee is doing and who
  it is waiting on, derived from records in a single snapshot; UI acceptance can be captured across viewports and themes
  on seeded organizations (`tests/ui/capture.mjs`).
- **External principals, approvals & sealed secrets:** external service accounts are first-class principals with their
  own governance ceiling (`NOT_EXTERNAL` / `PEOPLE_ONLY`); approved actions are verified and executed under their
  approval; credentials are envelope-encrypted with a key kept outside PostgreSQL, and outbound HTTP calls go through
  one pinned client.
- **Durable jobs, retention & engine liveness:** background jobs (`workforce.jobs`) survive restarts with leasing,
  retries, dead-letter inspection/requeue, and retention sweeps (`Maintenance`); audit chains verify from checkpoints;
  a failing schedule never stalls another, resumed waits wake on missed events, and automated work holds when a security
  incident requires a person's review.

### Enterprise API & mission templates (P2)

- **Mission origins & versioned templates:** every mission records where it came from (`person`, `schedule`, `ceo_chat`,
  `enterprise`, `trigger`, `objective`); versioned mission templates validate typed scalar inputs strictly as data.
- **Scoped service accounts:** owners issue department-scoped keys (`api_access`) so external systems submit and read
  missions for that department without deciding on results, with secret masking across logs and responses.

### Event-driven automation (P3)

- **Sources, rules, grants & history (`#/office/automation`):** ingest signed webhook events (verified before reading
  payloads, deduplicated per sender event id) and internal completion events; match them against owner-defined trigger
  rules under explicit automation grants (`automation.trigger`), with full execution history and causal depth limits.

### Governed email (P4)

- **Microsoft & Google mailbox connections:** owners connect mailboxes via OAuth (tokens kept sealed), grant employees
  read access to specific folders (`email_search`, `email_read`), watch folders to trigger automation without loops, and
  allow employees to propose outbound mail (`email.send`) that Orbit Web sends only within allowed recipients and policy
  (with owner approval inspection and uncertain-outcome reconciliation).

### External delivery (P5)

- **Immutable destination revisions & governed sending:** owners configure delivery destinations (account recipients,
  signed webhooks, connected mailboxes) and attach them to mission templates; accepted mission results are delivered
  once via durable jobs under policy, with owner reconciliation and exact approval previews.

### Employee intelligence (P6)

- **Governed desk knowledge:** employees write structured experience notes (`/work/.orbit/experience/<name>.md`) with
  hand-ins; notes are validated against strict schema/UTF-8/control-char rules, accepted when a person accepts the work,
  published with SHA-256 verification onto the employee's desk, and recalled by that employee alone (`experience_search`).
- **Lifecycle, wake & owner moderation:** revoking a grant or archiving an employee immediately quarantines or retires
  dependent notes and removes desk files; `SandboxReady` wakes deferred publications; a periodic sweep enforces grant
  expirations; owners inspect notes, evidence, live grant status, and immutable history on the employee's *Experience*
  tab and quarantine, restore, or retire notes with `If-Match`.

### Employee & department performance (P7)

- **Single-snapshot live measures (`#/office/performance`, Employee → *Performance*):** company, department and employee
  completion rate, first-pass acceptance rate, mean revisions, on-time rate, median turnaround, run counts,
  clarifications, and active experience notes over closed windows (`7d`, `30d`, `90d`, `all`), governed by
  `performance.read`. Zero denominators render honestly as `null` / `—`.

### Company & department objectives / OKRs (P8)

- **OKRs & key results (`#/objectives`):** migration 17 (`objectives`) adds company and department objectives with
  manual or live-performance key results (`missions_completed`, `completion_rate`, `first_pass_rate`, `on_time_rate`,
  `active_experiences`), weighted progress, schedule-aware status, and immutable append-only evaluation history.
- **Periodic evaluation & work proposals:** active daily/weekly objectives are evaluated on schedule via durable
  `objective.evaluate` jobs or on demand; work proposals (`objective.propose`) accepted by the owner (`objective.manage`)
  create real missions with `origin.kind = "objective"`, linked directly back to the objective.

### Enterprise operational hardening (P10–P17, ADR 0064)

The second half of 0.8.2 hardens the office for operation, with the version unchanged. The schema is edited in place:
migration 1 changes and migrations 18 (`records`) and 19 (`employee_repositories`) are added. A database made by an
earlier build of 0.8.2 is therefore refused at start with the reset command (see *Upgrade* below).

- **Corporate & department records, CEO Desk (P10, migration 18):**
  - **Records.** Accepted work becomes durable, company-owned records (`records.documents`, `records.files`).
    - The owner's final acceptance of a mission makes a **company** record, whatever the mission's origin, and a
      **department** record too when its producer belongs to a department.
    - A department's manager accepting a member's part, or the CEO accepting a manager's integrated result, makes a
      **department** record.
    - A part accepted by any other lead is intermediate and makes no record.
    - Duplicate events make nothing new. Records never read an employee's desk, and a record's blob cannot be deleted
      from under it (`ON DELETE RESTRICT`).
  - **Publication.** Acceptance (`acceptedAt`) and publication (`publishedAt`) are separate facts.
    - Publication is a durable job (`records.publish`): it reads each file back and verifies its SHA-256 and size.
    - A failure is retried with backoff and becomes a *Needs me* item when it dies, and the accepted record stays.
  - **Reads.** The owner reads records through `GET /api/records`, `/api/records/:id` and the file content, governed by
    `records.read` and audited, with full-text search.
  - **CEO Desk** (`#/ceo/desk`): records with search, filters, preview/download, provenance, versions and publication
    state; mission history, objectives and business decisions. Replacing the CEO, releasing an assistant or deleting a
    desk leaves every record as it was.
- **Review-first scheduling (P11):**
  - **Readiness.** A lead reviews a part's hand-in as soon as it arrives. An unrelated sibling still being worked on no
    longer holds the review back (`readyToReview`).
  - **Scheduling classes.** Every run carries a typed `purpose`, and admission orders runs by scheduling class before
    priority: `SECURITY_RECOVERY`, `REVIEW`, `REVISION_UNBLOCK`, `FINALIZATION_PUBLICATION`,
    `EXISTING_WORK_CONTINUATION`, `NEW_WORK`, `BACKGROUND`.
  - **Reservation.** Each admission pass holds back the CPU, memory, concurrency and host room of every actionable
    review from new work of the same account; that work waits with `reserved_for_reviews`.
    - Reviews a person must do hold nothing, and neither do reviews blocked on a paused, busy or unschedulable lead.
    - No running attempt is preempted.
  - **Barrier.** Hand-ins and a lead's decisions take the admission fence first, so a pass sees a review whole or not at
    all.
  - **Recovery.** A start-up and periodic sweep wakes leads whose wake was lost. The pending window is ordered by class
    before age, and one aging setting (`ORBIT_WEB_AGING_MINUTES`) serves claiming and admission.
- **Hierarchical access (P12):**
  - **One resolver** decides what an employee holds of each registered repository, MCP server and mailbox. It reads, in
    order: the company's mandatory restrictions, ceiling and default; the department's mode (`INHERIT` by default); and
    the employee's own restriction or exception (up to the ceiling). It is read live at every use and never copied into
    employee rows.
  - **Hires and assistants.** The automatic Azure DevOps read grant at hire is removed: a hire holds nothing until the
    company or its department says so. A temporary assistant never holds more than its lead.
  - **Repository catalog.** The company registers repositories in a catalog (`/api/company/repositories`), and
    registering one grants nobody anything.
  - **Read & write** lets an employee propose writes only: push, merge and deploy stay with a person's approval.
  - **Changes stop what they withdraw.** Access changes, department transfers, employment changes and an assistant's end
    fire the access hooks. A live attempt holding what is no longer its own is stopped, and experience notes resting on
    it are quarantined.
  - **Settings pages.** Company settings (`#/office/company`) and Department settings (`#/office/department/<id>`) edit
    the rules. An employee's *Access* tab shows each layer's provenance. Every change requires `access.manage`, a
    people-only action.
- **Admission and audit lock order (D):**
  - **Defect.** P12's full integration run hit a deadlock once in 822 tests (`engine-liveness`). PostgreSQL's log showed
    three more in earlier, passing runs. A person's command held the account's audit chain and waited for a run row,
    while the admission pass held that row and waited for the chain.
  - **Fix.** The pass now takes the capacity row, then the free audit chains of the accounts with work waiting
    (`FOR UPDATE SKIP LOCKED`, never waiting on one), and only then those accounts' rows. `release()`,
    `releaseConversation()` and `governance.js budget set` take the chain before the budget.
  - **Regression tests.** A static lock-order rule and `admission-lock-order.spec.ts` hold the order.
- **Persistent employee repositories (P13, migration 19):**
  - **Copies.** Each employee keeps its own copy of every registered repository its work brings in, across missions.
    Copies live on its workforce volume (`repos/<id>/repo.git`, quota `ORBIT_WEB_EMPLOYEE_REPOSITORIES_MIB`) and hold the
    upstream's real commits. They replace the per-attempt synthetic bundle.
  - **Sync.** The control plane fetches into a mirror of its own (depth `ORBIT_WEB_REPOSITORY_DEPTH`) through the
    source's sign-in, and hands over only the objects a copy lacks (nothing when the upstream did not move).
    - A storage worker, with no network and as the employee, indexes them strictly.
    - The credential never leaves the control plane.
  - **Attempts.** A copy is mounted read-only at `/repos/<name>.git` and cloned with alternates into
    `/work/repos/<name>`.
  - **Promotion.** Only accepted, committed work is promoted. The previous line is kept as a version. A line that does
    not merge is `CONFLICTED` and nothing is overwritten, and nothing is ever pushed.
  - **Revocation.** A revoked copy is `ACCESS_REVOKED`: never synced, mounted or cloned again, live attempts holding it
    are stopped, and its bytes are quarantined until a person removes them.
  - **API and UI.** `GET /api/employees/:id/repositories`, `POST …/:repoId/sync`, `DELETE …/:repoId` (people only),
    and the employee's *Repositories* tab.
- **CEO intelligence & selective delegation (P14):**
  - **Context.** Before each turn, the CEO is given the accepted records the owner's words find (`R#`), the open and
    recent missions (`M#`), each department's responsibilities, manager, access, workload, reviews, performance and
    objectives (`D#`) and the registered repositories (`G#`). Each is bounded and fenced as untrusted data under a
    per-turn nonce; the turn stays tool-less and the model sees no id.
  - **Intents.** Each answer says its intent: `DIRECT_ANSWER`, `RETRIEVE_EXISTING_RECORD`,
    `FOLLOW_UP_EXISTING_MISSION`, `CLARIFICATION_REQUIRED`, `SINGLE_DEPARTMENT_MISSION`, `MULTI_DEPARTMENT_MISSION` or
    `OPERATIONAL_ACTION_PROPOSAL`. An operational action only links to the page where a person makes the change.
  - **Plan checks.** Plans are checked against the company as it stands: a missing department, a missing or suspended
    manager and an unreadable repository block a plan; a duplicate needs confirmation.
  - **Routing by plan.** A single-department plan goes to that department's manager, with no CEO attempt. A
    multi-department plan goes to the CEO, whose delegation is held to the confirmed departments.
  - **Defect fixed.** A proposal already given could be given again under a new Idempotency-Key, making a second
    mission. It is now refused with `409 proposal_given`.
- **Runtime security off by default (P15):**
  - **Off is off.** Without `docker/compose.runtime-security.yaml`, the allocator does no runtime-security work: no
    sensor, no privileged container, no eBPF policy, no reserve, no loop and no state file.
  - **Turning it off contains enforced attempts.** It still contains any attempt held to enforce, so turning runtime
    security off never leaves an enforced attempt running unprotected.
  - **Defects fixed.**
    - A floor above `disabled` with the backend `off` was accepted and ran attempts unobserved (a silent downgrade). It
      is now refused at start.
    - Orbit Web and the allocator disagreeing on the backend now refuses protected attempts with
      `runtime_security_mismatch`.
    - A second sensor on a host makes it `DEGRADED`.
    - The override raises only the allocator's control-plane limits (`ORBIT_WEB_CONTROL_PLANE_LIMITS_OVERRIDE`).
  - **Docs.** The README gains a six-step "Turn it off, safely".
- **Operational office & settings UX (P16):**
  - **Pending reviews.** A pending-review read model (`GET /api/reviews/pending`) feeds *Needs me*, *Work → Reviews* and
    the quick review sheet: reviewer, revision, waiting time and why a review or queued work waits.
  - **Employee workspace.** A *Repositories* tab in the employee workspace.
  - **Settings pages.** Sectioned Company and Department settings pages; access tables say what `INHERIT` resolves to.
  - **Runtime Security wording.** The page says plainly that runtime security is optional and not enabled on this host.
- **Acceptance (P17):**
  - **Fresh-install acceptance spec.** `fresh-install-operations.spec.ts` covers an empty PostgreSQL and a clean data
    directory → setup → departments → hires → access → review-first missions → records → repository reuse → restart and
    recovery.
  - **Regression tests.** An admission-barrier concurrency test, and CEO tests for selective activation and for a
    retrieved record that tries to instruct the CEO.
  - **Real-container repository scenario** for the sandbox tier: the employee sandbox suite passed 22/22 in real
    containers.
  - **Browser acceptance.** `tests/ui/capture.mjs` takes the hardening's six new pages: reviews, CEO Desk, company
    and department settings, an employee's repositories and access. It now fails on a layout a person cannot use: a
    header control covered or out of reach, a squeezed title, or a region wider than it shows. Its seed expects
    review-first order. On the final tree it passes: 108 shots, no console error, no layout problem. On the way it
    found three defects, all fixed:
    - the Office header covered its Back button and squeezed the title at tablet widths;
    - the CEO Desk's tiles were named without their unit;
    - on a phone, the CEO Desk's page tabs ran past the screen's edge and its search button was pushed off it.
  - **Report.** What ran, and what did not, is in `integrations/orbit-web/docs/0.8.2-acceptance.md`.

**Upgrade (experimental series).** Nothing is migrated from an earlier release or an earlier build of 0.8.2. Back up what
you need, stop Orbit Web, then run `node dist/cli/db.js reset --confirm=<database name> --with-data` (or remove the
volumes), and start again; the README's *A fresh start* gives every step.

## Orbit Web 0.8.1

Orbit Web gains **runtime security** (ADR 0063): an independent security plane that records what an AI employee's
programs actually do inside its attempt, prevents what the account's policy forbids, contains an attempt whose
protection is lost, and claims nothing it did not prove on the host it runs on. It is off unless the operator adds
`docker/compose.runtime-security.yaml`, and a new account's policy says *disabled*: without both, an attempt runs
exactly as in 0.8.0. The plugin it bundles stays 0.6.0, unchanged. Migrations 2, 3 and 4 are additive and applied at
start: a 0.8.0 database is migrated in place, and nothing is converted.

**The release of 0.8.1.** It is what was tried as `0.8.1-beta1`, then `0.8.1-rc01`, with Google Antigravity's own
sign-in on top (rc02) and its chats, research, CEO Chat answers and AI employees (rc03); none of those candidates was
published. The release workflow publishes a version with a prerelease part (`x.y.z-rc03`) as a GitHub prerelease and
never moves `latest` for it (`release.mjs verify --latest=true` refuses one; `release.mjs kind` tells the workflow
which it is); 0.8.1 is a release, and moves `latest`.

### Default read access at hire, and a mission page that reads top to bottom

- **A new hire can read Azure DevOps from the start.** When Azure DevOps is connected at hire time, a newly hired
  employee starts with read-only access to every repository (`azure.read`, `repositories: null`, `write: false`),
  subject to the account's `connection.manage` policy and recorded in the audit log; the hire's Review step says so. A
  temporary assistant inherits read-only Azure DevOps access capped to its engaging lead's live grant, so it never
  holds more than its lead. Write access, GitHub and MCP servers stay off until turned on on the employee's *Access*
  tab, where the default may be narrowed or revoked (ADR 0061, amended).
- **The mission overview flows top to bottom**: the objective first, who is responsible now, open questions before
  the plan, and each part with its objective and deliverables; resolved questions stay below the plan.

### Runtime security (ADR 0063)

- **One policy authority.** The account's policy gains *Runtime security* -- `disabled`, `observe` or `enforce`, and
  its controls -- composed with the department's (which may only raise it) and the deployment's floor
  (`ORBIT_WEB_RUNTIME_SECURITY_FLOOR`, applied again by the allocator). Lowering it is a high-risk change the owner
  acknowledges; a published change holds new attempts, never one already proven.
- **One pinned sensor per host.** Tetragon v1.8.0 by digest (`THIRD_PARTY.md`), privileged, with no network and no
  Docker socket; only the allocator manages it (`tetra` inside its container) and reads its export (read-only). A
  process's arguments are filtered out at the source; no environment, file content or payload is captured.
- **Identity bound, then proven.** Each attempt's two planes are bound by their mount namespace as the allocator AND the
  sensor see it; its own policy is installed, read back, and proven by a canary refused (enforce) or reported (observe)
  in both planes before anything the employee runs may start. Host canaries prove every 30 s that prevention is scoped,
  not host-wide. A page shows *protected* only on fresh proof.
- **A gate the worker cannot skip.** The runner credential is random, made by the allocator and released only by
  `openAttempt` when the gate holds; the tool plane's shell is refused before it; an enforced attempt's credential
  expires with its proof. An enforced attempt is refused before any container on a host that has not proven prevention
  (`runtime_protection_unavailable`), never quietly observed.
- **Contained without the API.** The allocator's watchdog (every 5 s) treats a sensor restart, a missing policy or a
  restarted plane as protection lost: the attempt's network refuses new connections at once, and both its containers
  are stopped and read back stopped after 15 s unless the proof returns. Observed attempts are never stopped.
- **One control that prevents**: *No program runs from a shared area* (`exec.shared-areas`: the team room, `/output`,
  `/input`, the model plane's connection home). A program run from memory and a shell in the model plane are detected
  (prevention of the first is UNSUPPORTED by a path rule, said so).
- **Incidents and review.** One rules table decides; under enforce a blocking incident ends the attempt's run token and
  stops exactly its two containers (by dispatch key, verified, carried out again until done), and the assignment's Retry
  waits for the owner's review naming the version read. Nothing is deleted and no policy changes by itself.
- **Telemetry per account, bounded.** The allocator's ring gives up information first and keeps detections through a
  flood; the API drains a backlog within a tick; events deduplicated, capped per attempt (information and notable events
  each), what is not kept counted on a gap marker, pruned after 14 days; loss and unattributed events are said; raw
  events never enter the audit chain -- decisions do (`runtime_security.*`). Only what the workload did is judged: the
  container runtime's own re-exec and the allocator's own probes never raise anything (proven on the real sensor's lines).
- **What a person sees.** *Governance → Runtime security* (the host's proof, the controls and what each does not prevent,
  attempts, events, incidents), the policy editor's runtime section with this host's support shown before publishing, a
  department's page (what holds its employees and from whom; its editor offers only higher modes), an employee's
  *Runtime security* tab, and a run's protection in its details.
- **For the operator**: `governance.js runtime-security status` from the server's terminal (what the host proved, the
  sensor, loss counters, attempts per protection state, open incidents -- counts only). `release.mjs verify` now also
  holds the workspaces' pins of each other, the lock file, the image's `WEB_VERSION`, the code's default image tags and
  the tool bridge's version to the release.
- **Verified on one host** -- Docker Desktop 29.9.3, kernel 7.0.14-linuxkit arm64: a proof of concept (45 PASS, 1
  UNSUPPORTED) and a real-kernel tier (`apps/api/tests/sandbox/runtime-security.spec.ts`). Other hosts were not run; the
  probe decides on each (`integrations/orbit-web/docs/0.8.1-acceptance.md`, the threat model beside it).

### Also in 0.8.1 (the owner's changes after 0.8.0)

- `127397bf`: research says when Claude is not connected and keeps the draft question until it is; a DOCX deliverable
  is validated before its hand-in is recorded (plain text and incomplete or damaged archives refused, with what to do),
  and a Word document passes from employee to manager to CEO byte for byte, its lineage kept -- migration 2,
  `artifact_provenance`; Codex chats no longer overwrite an earlier turn's reply, and `db.js recover-codex-transcripts`
  (a dry run unless `--apply`, idempotent) restores what earlier runs overwrote, never guessing a gap; a repository is
  attached to a mission explicitly and reaches only an assignee permitted to use it (a URL in the brief is never
  attached by itself); *Needs me* separates reviews from clarification requests, and queued work says what blocks it.
- `fc09be1f`: repository selection in the assign dialog, and the office's tests.
- Two things that made every pull request's CI fail, neither in the application: the Flutter, Xcode, CocoaPods and IDE
  files `127397bf` committed under `integrations/orbit-mobile` leave the index (nine of them were symlinks into one
  machine's `~/.pub-cache`, which the plugin's suite could not stat elsewhere), under the mobile app's own `.gitignore`
  files; three integration tests read the attempt they act for -- by its run token, or the handle a command runs in --
  instead of whichever attempt ran first, which read another employee's attempt when two ran side by side; and the
  parallel-work test waits for the assignments' own state, which the worker writes after the run's.

### Google Antigravity connects (0.8.1-rc02; ADR 0061, amended)

- **Its terms allow it.** Google's [Antigravity FAQ](https://antigravity.google/docs/faq) permits running the
  unmodified `agy -p` headless, including from another harness -- never as a raw model proxy for another agent loop, nor
  with one person's entitlement shared, pooled or resold. Antigravity's subscription sign-in is *Available* (it was
  *Not permitted*), quoting and linking the FAQ; an API key and a cloud provider stay *Not verified*.
- **Signed in from its card, like Claude Code.** agy has no sign-in command: signed out, `agy -p` prints a Google link
  and waits for the code a person pastes back -- but only on a terminal, and only for 60 seconds. Orbit Web runs the
  unmodified CLI under a pseudo-terminal of its own Python (`agy-cli.ts`: an argument list, no shell line, the echo
  off so the code is never printed back), in an empty directory of the connection's home, shows the link to the browser
  that started it, and writes the pasted code to agy's stdin alone. The card says agy waits one minute; a sign-in that
  ran out is started again for a new link. The terminal command (`connect.js`) runs the same.
- **Stopped before its agent runs anything.** agy's print mode runs its agent with every tool and no permission prompt,
  so the pseudo-terminal stops agy at "Authentication successful" or its stream's first `init` event -- which comes
  before any model is asked, also for a connection that was already signed in -- and the sign-in is held to `agy
  models`.
- **Status and models from `agy models`.** Signed out it asks for a sign-in; signed in it lists the account's models,
  which the connection shows. agy names no Google account to a program, so a connection is held to its own sign-in
  ("the Google account signed in on this connection"); Disconnect empties its home (agy has no sign-out command).

### Google Antigravity runs chats, research, CEO Chat and AI employees (0.8.1-rc03; ADR 0061, amended 2026-12-02)

- **Observed, not read.** agy 1.5.21 (the image's now, pinned by the SHA-512 its manifest names) was run in a container
  with no network behind a recording stand-in for Google's token exchange, Cloud Code and the model, then once on a real
  account. Its `init` line lists the same tools whatever a run holds, so nothing reads it as what a run may do. What a
  model is OFFERED is decided by the custom agent a run is started as (`agy-agent.ts`): its `tools`, its prompt the
  whole system prompt, nothing of a person's or a repository's inherited, and an MCP server's tools each named. A call
  of a tool not offered is refused by agy itself.
- **Chats.** A chat names an Antigravity connection and one of its models (Autonomous or Plan). Each message is one
  `agy -p` in a sandbox of the run's own, as an agent written for that run alone (`agy-chat.ts`): read, edit and write
  the workspace; run commands only where the account's policy allows execution; search the web only with the web tools
  on; in Plan, read only. Its file tools are denied every sign-in and the control plane's rooms. The next message
  resumes its conversation. Words only (an image is refused, saying so); never under a spending cap; never where chats
  run without a sandbox of their own (the governed deployment).
- **Research and CEO Chat.** A research session may name an Antigravity connection (the new AI picker); a question, and
  a CEO's answer, run as an agent with no tool at all -- Orbit's fixed prompt the whole of it -- SEEN offering its model
  nothing that acts on the installed binary before the first one (`agy-split.ts`: Orbit Web stands in for the model on
  the loopback, nothing signed in). Citations are verified as before. A step that is a tool stops the run.
- **AI employees.** An attempt runs as its own agent, written into the model plane beside the CLI: no tool of agy's,
  Orbit's bridge its one MCP server with each of the run's tools named, the bridge's calls approved. A connection is
  offered for employees once a Re-check observed such an agent offered Orbit's tools alone (`toolPlaneSplit`); a tool
  step that is not the bridge's is a violation. The model plane reaches the hosts agy was seen using (Cloud Code,
  oauth2, www.googleapis.com, and generativelanguage for a key); its telemetry is refused, and agy goes on.
- **An employee's attempt finds the sign-in where the connection keeps it.** A model plane mounts the connection's
  whole home, and agy keeps its sign-in in its own directory there (`agy/`), as Claude Code and Codex keep theirs in
  `claude/` and `codex/`. The attempt looked in the home itself, found nothing, and every Antigravity attempt stopped
  before it ran ("Google Antigravity's sign-in and agent could not be given to the model plane (exit 1)"). Every
  runtime's directory in a connection's home now comes from one rule (`runtimeDirIn`, for the server and the model
  plane alike), and the test runs Orbit's own script on that layout, the sign-in where a signed-in agy left it.
- **An employee's work reaches agy as agy reads a turn.** Past the sign-in, the attempt wrote its prompt to agy as bare
  text, while agy is started reading its turn as stream-json ("failed to decode stream input: invalid character 'G'").
  An employee's runtime now says how its CLI reads the prompt (`input`): agy's is the one stream-json line research,
  CEO answers and chats already send it. The test's agy reads its stdin as agy does.
- **A step agy cannot name is the step it belongs to.** With those fixed, a CEO's attempt delegated to its team, and
  each member stopped after a few of Orbit's tools ("The model plane used a tool Orbit Web did not give it (unknown)").
  Reproduced with the real agy 1.5.21 on a real account: its MCP resource reader, which the fold allows, opens as itself
  (`tool`, `list_resources`) and closes as `unknown` at the same step index, naming nothing. The fold now remembers what
  each step opened as, and judges a nameless `unknown` line as the step its index opened as. An `unknown` line where
  nothing opened, or one that names anything, is still a violation.
- **A step agy says as one nameless line is judged by agy's own record of it.** Tested locally with those fixes, a team
  member still stopped ("... (unknown)"): agy 1.5.21 can also say its resource reader as ONE nameless `unknown` line,
  nothing opened at its index. agy's own record of the conversation names that step. It is a SQLite file per conversation
  in the run's HOME, holding every step's type and the tools it called. In four captured runs (169 steps), the record and
  the stream agreed on every step the stream named, and the one it did not name was `list_resources`. Such a line is now
  asked of that record by a script of Orbit's own, which the model plane's node runs beside agy and which reads one row
  and writes nothing. What comes back is judged by the rule a named step is held to, with the recorded type as the
  step's kind, so a type nobody has seen is a violation whatever names it carries. A step of any kind is held to every
  tool it names, the model's words and the person's turn included, in the stream and in the record. Anything that rule
  refuses stops the attempt, and so does a record that cannot be read or a tool call that names no tool. While a step is judged, the run's
  calls to Orbit's tools wait; once the run is refused they are refused, so no hand-in lands beside an unjudged step. A
  run may say at most 16 such steps, nothing more is read once it is refused, and the judging is held to the run's own
  time limit. An attempt ends only once every such step has been judged.
- **An employee on Google Antigravity may search the web.** An Antigravity connection showed "Web search: No", because
  agy's own search was never given to an employee. Observed on agy 1.5.21: an agent that names `search_web` is offered
  it and nothing more, the search goes through agy's own backend with no other host reached, and the stream names it.
  An attempt that may search now gets `search_web` in its agent and its searches are counted. "May search" means three
  things hold: the employee's profile asks for it, the account allows `tool.web`, and the connection's capability is
  "yes". The connection check observes that agent the way it observes the split.
- **Nothing a chat leaves behind reaches another run.** agy starts a global MCP server named in its home whatever the
  agent says, and a chat's commands run where that home is mounted. So a research question, a CEO's answer and an
  employee's attempt run in a HOME of their own, made where they run, holding a copy of the sign-in and the run's own
  agent; a chat denies every MCP call, and Orbit clears global MCP config, hooks, plugins and settings from the home
  before each chat's run -- in the chat's own sandbox, never on the server, and following no link a chat may have left
  (the sign-in is read without following one, from inside the connection's home, or the run is refused). A step of a
  kind Orbit has not seen stops a tool-less answer and an employee's attempt.
- **One person's sign-in, one person's use.** Google's FAQ forbids sharing an entitlement among users. A message to a
  shared chat, or a question in a shared research workspace, on an Antigravity connection is refused to anyone but its
  own account (`entitlement_not_shared`).
- **Every agy run is Plan or Autonomous; Autonomous is agy's Auto mode where agy has it, the bypass where it does not**
  (`agy-autonomy.ts`; ADR 0061, amended again 2026-12-02). Before, an Autonomous chat named no mode and ran in whatever
  agy fell back to, and research, CEO answers and employees named none at all.
  - Plan stays `--mode plan`. agy says that flag has no effect while slash commands are disabled, which every Orbit run
    disables: a Plan chat is held to reading by its agent's tools and its read-only workspace, as before.
  - The bypass only ever runs inside a container of the run's own (`agyAutonomousMode`).
  - A chat's Autonomous message, and a research question or a CEO's answer in a run sandbox, start in agy's Auto mode
    (`--mode auto`) where agy says Auto holds for that connection. Where it does not, they start with every approval
    skipped (`--dangerously-skip-permissions`).
  - A research question or a CEO's answer in Orbit Web's own place (no run sandbox) starts in agy's own default: no mode
    flag, agy asked nothing, never the bypass.
  - The check is one start of the run's own command line in `--mode auto` with its input closed. agy then prints its
    line against Auto (if any) and its `init`, and exits, asking no model.
  - The answer is kept per connection: an hour, or five minutes when agy could not be asked. A message started in Auto
    whose own output shows agy fell back drops the answer, and the chat says so.
  - An employee's attempt never starts in Auto. In a model plane container it starts with approvals skipped; on the
    development provider, in agy's own default, its bridge approved by the allow rule alone.
  - Observed on agy 1.5.21, on macOS and in a hardened container: Orbit Web's containers have no user namespaces for
    agy's terminal sandbox, so wherever there are run sandboxes the bypass is what runs. Deny rules still hold under it,
    and the tools offered are the same under every mode.
  - Tool-less answers are proved under all three of their modes, and an employee's model plane under both of its.
  - An automated security review of the first cut flagged the bypass where it buys no autonomy (tool-less answers;
    employees, whose bridge an allow rule approves): it was kept inside containers, as asked, and dropped outside them.
  - A chat's run-start line says "Auto mode" or "no approvals asked", and the Autonomous hint on Antigravity says what it
    means there (no classifier).
- **Migration 4** widens a chat's runtime to `agy` and gives a research session its runtime and connection.

### Work that can start (0.8.1-rc03; ADR 0061, amended 2026-12-02)

- **Nothing Orbit offers or chooses is unschedulable, and a hire that could never start is refused at hire.** On a
  laptop's container runtime (3044 MiB usable once Orbit's own containers, the sensor and the OS reserve are taken),
  every agy employee sat *unschedulable* until a person lowered its memory by hand. Each had been hired at the Lightweight
  default, 2048 MiB, and an attempt's model plane takes 1024 MiB beside it: 3072 MiB. The hire check compared the
  employee's own limits with the per-employee ceiling. Admission adds the runtime's model plane and compares the sum with
  the account's budget and the host. A hire passed one and failed the other forever. Now:
  - One rule decides whether an attempt could ever start (`neverAdmitted`, admission's own). A hire, a change of
    resources, a change of runtime and a CEO's staffing request are held to it, and refused in admission's words
    (`resources_never_start`, "Needs 3072 MiB of memory (employee + model plane); the account's budget is 3044 MiB").
    Work that could start but not now still waits.
  - What Orbit chooses itself is fitted to the room that rule leaves: the presets it offers (beside the largest model
    plane, so any runtime) and an assistant's resources (beside its runtime's). Only CPU and memory are lowered. Nothing
    is raised, nothing goes below the bounds, and values a person typed are never changed. Admission still never
    resizes an attempt.

## Orbit Web 0.8.0

Orbit Web becomes a **virtual office of AI employees** beside its Claude Code workspace and its research (ADR 0061): an
account's owner signs in to Orbit Web itself, connects the AI CLIs the account works with, hires employees -- a CLI, a
model and an effort each -- gives them work, and reviews what they hand in, while every attempt runs in two containers
of its own. Every record is in PostgreSQL with pgvector enabled, every table carries the account it belongs to (its
OrbitId), and each account's owner governs it: a policy that decides every run, a governed deployment that holds, and an
audit record that shows (ADR 0061). 0.8.0 is Orbit Web's initial schema and starts from an empty database. The
plugin it bundles stays 0.6.0 and behaves as 0.6.0 does: under `src/`, `cli/` and `skills/` only comments and the
playbooks' pointers into the README changed (its sections are named now, not numbered), and nothing under `hooks/` or
`agents/` changed.

Published as four images under one tag, `ghcr.io/cuongngoht/orbit-web*:0.8.0` -- Orbit Web itself and the three an AI
employee's attempt is started from, for linux/amd64 and linux/arm64 -- that `docker/compose.published.yaml` runs with no
repository. The initial schema changed in place after the release candidate 0.8.0-rc01, so a database rc01 made is
refused at start with the command that empties it (`db.js reset --confirm=<database name> --with-data`, or `docker
compose down -v`); nothing of a release candidate is migrated (the owner's decision).

### A company, its departments and an AI workforce that works as a tree

- **An empty company, activated on a usable connection** (ADR 0061 §8). *Activate* needs one AI connection of the
  account usable for Chat, Research or running employees -- each said apart, with why not, on the connection's card and
  on the activation card -- and makes the company alone: no preselected department, employee, mission or CEO (a request
  naming departments is refused, 422 `departments_not_accepted`; two tabs at once make one company). Losing the
  connection later changes readiness only.
- **Appointments, never titles** (ADR 0061 §8). One CEO, one manager per department (a member of it): appoint, replace
  (atomic), suspend, reinstate, revoke -- each numbered in its slot, versioned (If-Match), audited, kept as history; the
  database holds one incumbent per slot and one appointment per employee. A person may grant an employee the right to
  give work to an employee or a department. A title, instructions or the profile's "may delegate" switch grant nothing.
  The CEO belongs to no department: appointed from one, it leaves it (recorded); while CEO it is never moved into one
  (`appointed_ceo`), and its work follows the company's policy, room and defaults.
  Office → Overview has a *Leadership* card; an employee's page its role and appointment history, and its grants on
  *Access*.
- **Execution defaults and a provider change that keeps the employee.** A department's and the company's default
  connection, model and effort per runtime; a mission's override beats the employee's, which beats its department's,
  which beats the company's, and each attempt keeps where each field came from. Changing an employee's provider is a new
  revision of the same employee (its id, desk, history, artifacts and appointment kept). *Hand over* moves open work to
  another employee by a person's act; *Repin* moves blocked or paused work to the profile in effect now.
  *Change models* on Office → Overview, or the runtime-and-model chip on a desk, a row or a quick preview, changes the
  connection, model and effort of one employee, or of every employee, the CEO, one department or the unassigned at
  once -- or leaves model and effort to the defaults. Each is that employee's ordinary profile revision
  (`PATCH /api/employees/:id`, If-Match) with a note of what changed; work already running finishes on its model, and
  the employees that could not be updated are named.
- **Resources, one source of truth.** Reserved scratch is what attempts hold now; observed use (memory now and at peak,
  CPU seconds, sampled when) is shown apart from quota, reservation and committed storage.
  A mission that ends -- accepted, cancelled or failed -- freezes its team rooms and gives the account's storage budget
  back what they did not use (a room that wrote nothing commits nothing, one that did keeps what it used); an
  employee's *Sandbox & resources* shows its desk and cache as last measured (`GET /api/employees/:id`).
- **Department policies, within what the company delegates** (ADR 0061 §6). The company marks its rules mandatory or a
  default a department may replace, and delegates per action, network and models what departments may decide; a
  department's policy has its own drafts, validation (422 `exceeds_delegation`), simulation by the same `evaluate()`
  enforcement uses, publication against the company revision read (409 `stale_company_policy`), history and rollback,
  and applies to its employees' assignment runs only -- Chat, Research and people decide as before. A manager or the CEO
  may propose a draft (`propose_policy`); only the owner publishes. Governance → *Departments*. A model outside the
  employees' allow-list is refused at hire and at dispatch, never switched.
- **Every employee acts as itself.** Its decisions and records name `employee:<id>`, with its assignment, mission and
  department at dispatch -- never a service standing in for it.
- **Each attempt reads only what it may** (ADR 0061 §9). The root reads the mission's sources (and repositories); a part
  only what its lead shared on purpose -- a source the lead reads, a predecessor's accepted hand-in as its summary or in
  full; a lead its direct parts' hand-ins. Inputs are staged from that grant alone and written down per attempt before it
  starts; the sandbox is served only what the attempt's manifest names and the grant still gives (anything else is
  refused and recorded). Team rooms are per department. A share revoked or an employee moved to another department stops
  the attempt holding it (`office.access.revoked`).
  A lead that holds the mission's repositories may pass them to a part (`share_repositories: true` in `delegate`; a plan
  asking it of a lead without them is refused whole), and the part gets those its own *Access* grants still allow when
  it starts; the CEO is given their list to pass on, never the bundles. Work given to the CEO, a department or an
  appointed lead may name any repository the connector reaches; work given to anyone else, as before, only those its
  *Access* allows (403 `repository_not_granted`).
- **Work given to a department or to the CEO** (ADR 0061 §8). *Give work* to an employee, a department (its manager in
  office) or the CEO, shown who is responsible before sending; a slot that moved since is refused (409
  `target_changed`) and nothing is made; `no_ceo`, `no_manager`, `appointment_suspended` say why, and
  `ceo_needs_departments` while no department has a manager in office (the CEO gives work only to departments).
- **Roles: the CEO plans, managers run their departments** (ADR 0061 §8). The CEO is offered no shell and no connector
  or knowledge-base tool (refused at the door, saying why) and hands in only once it gave the work to its departments; a
  manager with working members gives the work to its team and decides what it asks, a manager alone does the work
  itself; managers and the CEO never ask up nor move a question up. A question its manager leaves unanswered (after its
  wakes, or overdue) is answered for its asker -- decide, and say what you assumed -- and never reaches *Needs me*.
- **A reviewer reads what its team handed in with the file tools** (ADR 0061 §9). `read_file` and `list_files` reach
  `/input`, read-only, as a shell does: the CEO, who has no shell, reviews its departments' hand-ins this way (it was
  refused, and the refusal reached it as "The request body is not valid JSON"). The areas a file tool may touch are
  declared once (`FILE_AREAS`): the tool door, the allocator, the program in the tool plane and the development provider
  all read them there, and the test double holds integration tests to them. A write to `/input` says it is read-only. A
  sandbox's refusal now reaches the employee in its own words, and the API names a body it refused by body-parser's own
  `type` -- never because an error carries a status. A version its reviewer sends back leaves the reviewer's `/input`
  at the next review; the part keeps its working tree and works on; the mission keeps both versions.
- **How a mission's people talk** (`#/office/mission/<id>/communication`, `GET /api/missions/:id/messages`). A pipeline --
  who holds which part, and where it stands -- and one thread, oldest first, each from someone to someone: the work
  given (its brief as written), questions and answers, every hand-in with its files (opened in the browser when it can
  show them), every review with its note, and Orbit's notices (a part failed or cancelled, the team's discussion
  changed). Read from what the mission already keeps; nothing is written or summarised.
- **CEO Chat** (ADR 0062). A company's owner talks to the actual appointed CEO: a new *Company* section in the sidebar
  (CEO Chat, Office, Governance, Resources; *Create company* before there is one), `#/ceo`. The CEO answers with no tool,
  on its own model and effort, as a conversation run admitted like any run of the CEO and never at the same time as its
  attempts (it waits for one, said why, and one waits for it); quick actions show Orbit's own records; a mission the CEO
  proposes is given in one click through the existing mission creation, linked to the conversation, and the conversation
  is told how it goes. A replaced CEO's queued answer fails `ceo_changed`; what a former CEO said stays theirs.
- **A CEO on OpenAI Codex answers** (ADR 0062). Each AI CLI that can answer in CEO Chat is a strategy of one registry
  (`executive-runtimes.ts`; the turn's lifecycle names no runtime): Claude Code and OpenAI Codex. A Codex CEO answers
  only once its installed binary was OBSERVED answering with that model holding no tool that acts -- no MCP server,
  every executor off, the fixed prompt reaching the model, a project's `AGENTS.md` not read (run on codex-cli 0.169.0 in
  the native tier) -- and any item that is not an answer stops the turn (`tool_refused`). A model not held, a connection
  whose Codex home holds global instructions (`AGENTS.md`, `AGENTS.override.md`: Codex reads them whatever it is told)
  or a spending cap Codex cannot keep refuses the turn (`runtime_unsupported`), saying why.
- **Recruit: the owner's hiring request** (ADR 0062). One request -- what the company needs, for one department or the
  whole company, on the connection, model, effort and resources the owner chose -- is planned by the CEO (who may make
  up to 3 departments, each with exactly one manager) and carried out at once on the owner's authority: departments
  made, everyone hired on probation, managers appointed, each through its own command and the policy. All or nothing,
  every problem listed; at most 10 hires, never more than the storage budget holds; carried out once. Office →
  Overview (*Recruit*), a department's menu (*Recruit for this department*), CEO Chat's quick actions;
  `POST /api/executive/staffing`, `GET /api/executive/staffing/:id`. A staffing plan in an ordinary answer hires nobody.
- **Draft with AI** (ADR 0062). In Hire's *Department & role* step and on an employee's profile, the CEO drafts the
  title, duties, instructions, skills, languages and handoff standard from a few words about the job, in their
  language. Empty fields are filled, what the owner wrote is replaced only when asked, *Undo* puts it back; it sets no
  runtime, model, resources, delegation or probation, and hires nobody (`POST /api/executive/drafts`). The profile
  editor now edits skills, languages and the handoff standard.
- **Temporary assistants** (ADR 0061). The CEO and a manager in office may engage temporary assistants for the mission
  they lead, through `delegate` (a part that carries `hire` instead of a name), up to their profile's *Temporary
  assistants* (2 by default for new profiles, 0 turns it off; set in Hire and on the profile). Decided as the lead's
  own `employee.hire_assistant` (a full quota is NO_GRANT, with the numbers); a plan with any problem engages nobody. An
  assistant works on its mission alone, on the Lightweight preset, and is released (its desk and storage freed) when
  the mission ends, its engagement expires (7 days at most) or its sandbox fails. Hiring a permanent employee stays
  people-only.
- **A 500 MB default.** The Lightweight preset, every new hire's default, holds 400 MB of desk and 100 MB of cache, and
  500 MB of scratch per attempt.
- **Work in parallel, up to the budget.** Independent parts given to different employees run at once while the
  account's budget holds them (three at once on a budget of three; with two, the third waits, saying `The account
  already runs 2 of its 2 concurrent attempts.`, and starts as a slot frees). A part that waits for another starts as
  soon as its lead accepts that one, beside unrelated parts still running: the lead is woken for that result at once. A
  CEO Chat answer that ends wakes the worker at once. The model plane's size
  (`ORBIT_WEB_MODEL_PLANE_<RUNTIME>_CPU` / `_MEMORY`) and the capacity settings (`ORBIT_WEB_CAPACITY_*`) are read once,
  in their documented units (`0.5`, `768m`, `2g`): admission had read them as plain integers (`2g` ignored, `0.5` as
  0). Codex's model plane starts at 768 MiB.
- **Questions go up the tree, and stop below the CEO; review follows it** (ADR 0061 §8). A part asks its lead, who is
  woken to answer; the asker resumes once. Only a root's own questions reach *Needs me*. A lead reviews its parts by the
  digest of the revision read and hands in only once they all ended; the person reviews the mission's result only. Every revision is kept as handed in (v1 asked to revise beside v2 accepted).
  Bounded: 5 revisions, 3 plans and 3 questions per assignment.
  A lead woken to review is told first, at the top of its prompt, which parts await its decision and that only
  `review_unit` records one; it is judged on the hand-ins its attempt was shown, by digest, so a part that hands in
  while the attempt starts wakes it again instead of blocking it as undecided, and a revision it asks for (or a newer
  hand-in) no longer stops its own attempt (`office.access.revoked`). `review_unit` naming no part lists the parts
  awaiting review, and each decision says what is left to do. A review or answering attempt that fails -- past its time
  limit, a CLI error, a refusal -- blocks the work with that failure, never as a review left undecided or a wake spent
  on its team's questions. Sources and hand-ins staged in `/input` get plain names that never collide (`-2`, `-3`), and
  the prompt names each as staged.
- **An attempt that delegated, asked or answered ends by design** -- a success, its compute given back at once -- so a lead
  and its part never hold one execution slot together; each attempt says why it started.
- **Hire a CEO in one step** (ADR 0061 §8). While the company has none, *Hire CEO* is offered on Office → Overview (its
  header, the *Leadership* card, the Director's Office, an empty office), in the dialog that appoints a CEO (*Hire a new
  CEO*) and on CEO Chat's onboarding. `POST /api/employees` with `appointRole: "ceo"` (and an optional `appointReason`,
  kept on the appointment) hires the employee and appoints it CEO in one transaction -- authorized as a hire and as an
  appointment, recorded as both -- or does neither: a CEO slot already held is refused (409 `appointment_conflict`) and
  nobody is hired, of two at once one wins, and a `departmentId` beside it is refused (the CEO belongs to no
  department). The wizard asks for no template, department or team lead; its second step, *CEO role*, comes with a
  title, duties, skills and handoff standard to edit. *Getting started*, shown while the office has no employee, begins
  with hiring a CEO.
- **An employee proposes a pull request** (ADR 0061 §9). An employee let write on a connector (*Also write* on its
  *Access* tab) may propose a pull request beside a comment or a work item's state: `github_create_pull_request` and
  `azure_devops_create_pull_request` take a new branch, an optional base (the repository's default otherwise), a title,
  a description, a commit message, whether it is a draft, and a unified diff of at most 512 KiB. Before anyone is asked,
  Orbit Web checks it on its own side against a one-commit clone of the base: the connector lists the repository, the
  base exists, the new branch is neither the default, a protected or an existing branch nor the base, and the patch
  applies cleanly (`git apply --index`); a refusal says which. It is then decided as any `connector.write` is -- bound
  to the repository, both branches and a digest of everything it would write: at once where the account's policy
  allows it, by default once the owner approves it in Governance → Approvals, which shows the files and lines it
  changes -- and Orbit Web makes the branch, commits, pushes with the installation's sign-in and opens the pull
  request; the employee is never given a credential.
- **Office → Overview: the floor or a list, and a floor that shows what moves.** The roster shows as the *Floor* or a
  *List* (department, status, current work, *Assign work*, *Profile*); *Waiting review (n)* narrows it to those with
  work to review; *New department* and *Company defaults* moved under *Manage*. A click on a teammate opens a quick
  preview -- where it is, its runtime and model, its current work and for how long, *Review & answer* when it waits for
  you, a one-line quick task (an ordinary mission, queued when it is busy), a department to move it to, *Full profile*,
  *Desk files* and, for the CEO, *CEO Chat* -- where ← and → go to the next teammate and Esc closes it. The floor
  pauses (*Pause floor*), turns compact, narrows to *Needs attention* (waiting for a review, an answer or resources, not
  ready, or a connection warning), jumps from room to room, and keeps an optional *Live pulse* of who started work,
  waits for you or is free, with a sound when someone newly waits for you (off until turned on). A room folds, takes a
  colour and offers *Hire* into its department; teammates on one mission show as a team huddle; a pill shows the
  account's running attempts and reserved memory against its budget; and the *Review & Q&A Lounge* answers a question,
  opens a result to review, or retries or cancels blocked work without leaving the floor. `/` searches, `V` switches
  floor and list, `C` density, `Space` pauses, `A` gives work. Density, sound, folded rooms, room colours and each
  employee's look (outfit, hair, accessory -- also on its profile) are kept in this browser, never in the account.
- **A mission page that says where it stands.** Its header counts the parts done, awaiting review, working and queued,
  offers *Review & accept* when the result waits for you (*View handoffs* otherwise), and says why its work waits for
  resources, with *Inspect last run*. *Overview*, *Handoffs* and *Communication* are its tabs; *Timeline*, *Team room*
  and *Last run* moved under *Advanced*. The plan is a tree that folds (*Expand all*), parts ordered by what they wait
  for (*Waits for: …*), each branch with how many of its parts are done and its technical details behind a toggle; a
  part whose attempt failed or was interrupted shows that attempt's own detail and *Inspect last run*. *Last run*
  shows any assignment's last attempt, not only the root's, with its tool calls and its exit code or signal: every run
  view (`lastRun` in `GET /api/missions/:id`, an employee's `activeRun`) carries `observed.toolCalls`,
  `observed.webSearches` and `observed.exit`. A hand-in names who handed it in, counts its claims verified and
  unverified (no pinned source holds the quote -- not that it is false) and opens in the browser the files it can show;
  the timeline groups repeats (×n); the account owner, employees and Orbit's own workers are named, not shown as ids;
  the *Communication* pipeline orders parts by what they wait for and says it; and cancelling the mission or a part
  here asks first.
- **Across the pages: asked before what cannot be undone, and names instead of ids.** Rejecting an approval,
  discarding a policy draft and deleting a research note or finding ask first. Governance names employees and
  departments where it showed ids -- approvals, decisions, the audit timeline (the id on hover); *Decisions* can be
  searched by action, resource, reason or who, *Findings* filtered (*Open*, *Resolved*, *Risk accepted*), and the audit
  timeline goes back with *Newer* and folds each record's JSON away. In a chat, four or more finished tool calls in a
  row fold into one line, a subagent's activity folds under its tool, an answer can be copied, an earlier plan says
  *Superseded*, *Send* says why it cannot send, ⌘K / Ctrl+K opens *Search*, *Push* waits for the run to end, and a new
  chat offers three prompts to start from. CEO Chat lists its earlier *Conversations*; a research finding can be
  written from nothing and edited; Settings groups its sections, hides the access link until *Show link* and offers no
  *Delete* for a connection employees still run on (the API refused it already, 409 `connection_in_use`); sharing asks
  for an Orbit account's email, never a Claude account's.
- **CI's deterministic tier passes as it should.** The two tests that need the real `codex` binary and its sandbox moved,
  unchanged, to a native tier of their own (`npm run test:native -w @orbit-web/api`); `scripts/ci.mjs` says it is not run
  there.

### The Office, Orbit Web's own accounts on PostgreSQL, research, governance and the workspace

- **The Office** (ADR 0061). Departments, employees and their work: *Overview*, *Work*, *Needs me*, *Schedule*, and a page
  for each employee and mission. **Hire** in five steps (identity; department and role, a team lead or not; the AI
  runtime, a model and an effort from that connection's own catalog, the runtime's own web search, the Orbit plugin
  where granted; a Personal Sandbox and its resources beside the account's budget; review), with probation unless a
  reason is given. **Give work** with deliverables, criteria, a deadline and optionally research sources pinned at their
  revisions; *Start now* is refused by a busy employee and creates nothing, *Queue it* waits behind its current work,
  and a request names itself once (`Idempotency-Key`). One active assignment per employee (a reservation the database
  holds at commit), the next queued work claimed when it is free. **Review**: a handoff's summary, its deliverables
  (stored and checked by hash) and its claims (supported only by a quote a pinned source holds, or *web, not pinned*);
  *Request revision* gives it back to the same employee, *Accept* names the exact revision read (412 on a stale version,
  409 on a newer handoff), publishes the work to the employee's desk and frees the employee. Pause, resume, cancel,
  retry and answering a question, each against the version read. A durable outbox and per-consumer inbox carry every
  event; `office.changed` tells the pages what to read again.
- **Each attempt in two containers of its own** (ADR 0061). A new service, the **allocator** -- the only holder of the
  Docker socket, on a private network, answering signed requests from Orbit Web alone, taking no image, mount, path or
  privilege from a request -- makes for each attempt a **tool plane** (the employee's workstation: its desk, scratch,
  inputs, cache and team room; an unrestricted shell with no credential, no capability, a read-only root and the
  employee's CPU, memory, process and time limits) and a **model plane** (the CLI with one connection's login, every
  built-in tool off, acting only through Orbit Web's tool endpoint under the attempt's own token; its first line must
  report exactly the tools, servers and plugins it was given, or it is stopped -- `isolation_not_established`, never
  retried with more), and removes both, verified, when the attempt ends. Three images from the same Dockerfile:
  `workstation`, `model-plane`, `storage-helper`. A development-only `process` provider says it isolates nothing and
  never runs a shell.
- **Resources, admitted and given back** (ADR 0061). Infrastructure capacity (detected or configured, less the control
  plane's fixed limits and a reserve) → the account's budget (the owner may lower it, never raise it above what the
  operator authorized) → the employee's resource profile (immutable revisions; presets as suggestions) → the attempt.
  An attempt reserves its CPU and memory (and its model plane's) at admission and gives them back only once its
  containers are verified gone; with no room it **waits for resources**, and work that can never fit is
  **unschedulable**, said with the numbers. Admission is fair across accounts (dominant-resource), ages waiting work and
  guards a large attempt against starvation. Storage areas are reported *hard limit*, *measured only* or *not enforced*
  from a probe of this host (a write past the quota refused by the kernel is the proof), and a shell runs only where
  every writable area is a hard limit or the operator accepted measured areas on a protected disk. Settings → Compute &
  storage shows all of it.
- **Employee network access** (ADR 0061). A tool plane's only way out is Orbit Web's egress proxy, every connection
  decided under the account's policy: **Autonomous** (the default: public hosts on ports 80 and 443) or **Restricted**
  (an allow-list), published like any policy change (Restricted → Autonomous is high-risk) and applied to the next
  connection of a running attempt; private, loopback, link-local and metadata addresses never, after resolution and at
  every redirect. A model plane reaches its provider's hosts only. Every connection is in the attempt's network log and
  a summary on the audit chain. The disclosure -- *in Autonomous mode an employee can send the data of its assignment
  to any public website* -- is on the Hire, Assign and Governance pages.
- **Research missions, teams and recurring work** (ADR 0061). A mission's pinned research revisions reach its attempt
  read-only under `/input`. A team lead's plan gives up to eight parts to colleagues, with what each waits for (a cycle
  refused whole); the parts share a per-mission team room whose every change is kept with whose attempt made it; the
  lead reviews each part and integrates the accepted ones. Schedules (daily to quarterly, a local time in a time zone,
  clock changes resolved by rule, one mission per period whoever asks, missed periods as the owner chose) and
  deliveries (*sent* only with a receipt; one that may or may not have arrived settled by a person).
- **Orbit Web's own accounts** (ADR 0061). A username and a password, independent of every AI CLI: the first administrator is set up with a one-time
  code the server's terminal prints (`governance.js owner setup-code`; kept as its hash, 30 minutes, used once), passwords
  are scrypt hashes held to stated rules, every attempt is counted per username and per address before the password is
  checked, a session per browser (HttpOnly, SameSite=Strict, rotated, idle-limited, CSRF on every change), *Sign out
  everywhere*, `owner reset-password` and `owner revoke-sessions` from a terminal. A localhost-only **trial**
  (`compose.trial.yaml`: `admin` / `123456`, a red bar until the password changes) refuses to start anywhere another
  machine could reach it. Sharing names users of the deployment, by username or a verified email.
- **A subscription signed in from its card** (ADR 0061). *Add a connection* starts the CLI's own sign-in at once, and
  *Sign in* / *Reconnect* start it again: Orbit Web runs `claude auth login --claudeai` or `codex login --device-auth`
  against that connection's home, and shows the browser that started it the link the CLI printed -- Claude Code's code
  is pasted back on the card (to the CLI's stdin, nowhere else), Codex's one-time code is entered on OpenAI's page.
  Connected only once the CLI's own status names the identity; another browser of the account sees only that one is
  under way; no link, code or token is kept anywhere. The terminal's `connect.js` stays beside it, and
  `ORBIT_WEB_SIGN_IN_ON_PAGE=0` leaves it the only way. Antigravity has none.
- **Accounts are the gate; the access token is optional** (ADR 0061). Another host name may be answered without
  `ORBIT_WEB_ACCESS_TOKEN`: a person signs in with a username and a password alone; a token, when set, is still a
  perimeter in front of the sign-in. The localhost-only trial still answers loopback names alone.
- **The host's capacity, read again** (ADR 0061). At every start and at **Re-check** (Settings → Compute & storage) the
  sandbox provider is asked again, and every account authorization that comes from the capacity follows it (a budget
  value that stood at it moves, one the owner lowered stays). `governance.js budget show | set` -- the command the pages
  named -- authorizes an account's own numbers (kept until `--from-capacity`). The budget form takes any value up to the
  authorization (the browser's step check no longer refuses one like 0.05 vCPU).
- **Governance → Employee desks** (ADR 0061). Everyone who left the office -- archived, or rejected at the trial -- is
  listed with the desk it still holds and what that holds of the account's storage; the owner deletes a desk there
  (confirmed, for good): the sandbox is removed through the allocator (`deleteEmployee`, read back, tried again while
  an attempt's container is still there) and only then is its storage released. The employee stays, `deleted`, and
  leaves the office's lists.
- **Codex's ChatGPT identity** (ADR 0061): codex-cli 0.169.0's `login status` names no account, so a ChatGPT sign-in is
  named by `codex app-server`'s `account/read` (email, workspace) -- connected, held to one identity, one account. The
  card folds the terminal command away behind *Use the server's terminal instead*.
- **The budget form sends only what was typed**: a field nobody touched is never sent, however its value rounds on the
  page (a storage budget of 18374 MiB was sent back as 18371 and stopped following the capacity).
- **Every AI CLI in the image** (ADR 0061): OpenAI Codex CLI 0.169.0 and the Google Antigravity CLI (`agy`) 1.5.14
  (its release archive pinned by SHA-512 per architecture) beside Claude Code, in the control plane's and the model
  plane's images; Settings → System names their versions.
- **AI connections, each account's own** (ADR 0061).
  Settings → AI Connections: Claude Code, OpenAI Codex, Google Antigravity, each connection with a config home of its own
  (`/data/connections/<OrbitId>/<connectionId>/`), mounted only into that connection's model planes. A subscription is
  signed in by its owner with the unmodified official CLI in a terminal of the server (`docker compose exec orbit-web
  node …/cli/connect.js <id>`) -- the URL and the code never pass through Orbit Web; an API key is kept in the control
  plane's credential store and given to that connection's process alone; a cloud provider is saved and shown blocked.
  Status is the CLI's own, read against that home; one provider identity is connected to one account at a time; models
  and effort levels come from the account; the Orbit plugin loads only where its owner approved it, for exactly the
  digest seen. Disconnecting a connection stops the attempts running on it and blocks their work, saying why. Chats and
  research run on the account's default Claude Code connection. Codex and Antigravity are adapters held to the same
  contract on fixture CLIs; an employee runs on them only once their installed CLI is observed to split into the two
  planes.
- **OrbitId on every table, and a fresh start** (ADR 0061). Every table has `account_id` with a foreign key to the
  accounts, the deployment's own records belong to a reserved system account, and a test reads the database's catalog
  to hold it. One initial migration; a database a development build migrated is refused with the command that empties it
  (`cli/db.js reset --confirm=<database> [--with-data]`).

- **PostgreSQL replaces both SQLite databases** (ADR 0061). One database (schemas `app`, `research`, `governance`)
  through `pg` 8.23.1 behind a bounded pool; every store, guard, service and worker awaits it; a transaction holds one
  connection and travels with the request's async context (a nested one is a savepoint); what a change tells the rest
  of Orbit Web is said only after it commits. Numbered migrations, checked by the SHA-256 of their text, run at start
  under an advisory lock (`cli/db.js status|migrate|verify` from a terminal). `ORBIT_WEB_DATABASE_URL` (or `_FILE`) is
  required: a database that cannot be reached stops the start -- nothing falls back to SQLite or memory. Journal
  numbers, revision numbers and the audit chain no longer rest on a single writer: counters updated in place and a
  locked chain head per account; a stream replays its journal by subscribing first, so an event written while it
  catches up is neither lost nor sent twice. Research's full-text search is PostgreSQL's (diacritics folded, English
  stemming, no stop word, `ts_rank_cd`), every query filtered by account, workspace and the run's pinned revisions.
  **pgvector is enabled** and checked at every start; nothing stores a vector yet. **Nothing is imported** from an
  earlier Orbit Web's SQLite files, and nothing deletes them. The compose files run the pinned
  `pgvector/pgvector:0.8.1-pg17` image on an internal network only Orbit Web joins (never the agent's container), its
  role made by an init script and not a superuser; the tests and the PR workflow run on the same image.
- **The account is the boundary of every record** (ADR 0061). Every record carries its account and every child is held
  to its parent's account by a composite foreign key; app-stream notifications name their audience when they are
  published; settings, connector choices and the model catalog are the account's. Sharing gives no governance.

- **Research** (ADR 0061). *New session* offers two kinds: **Chat / Coding** (as before) and **Research** -- a workspace
  of sources, sessions that ask questions answered only from passages the server retrieved from the sources a session
  selects, and evidence: citations the server verified (each opens its passage, in the exact revision), notes, and
  findings a person reviews (`reviewed` is not an approved policy; nothing in research writes to governance). No
  repository, branch or GitHub. Sources: uploads (the file's own bytes -- the one non-JSON body, on one route, under the
  CSRF rules), URLs (fetched by the server as snapshots: public internet on ports 80/443 only, every resolved address
  and redirect checked, the checked address connected to), pasted text; PDF (page numbers; no OCR), Word, HTML,
  Markdown and text read in a worker thread, chunked, indexed in PostgreSQL's full-text search; stored under `/data/research` by
  SHA-256; immutable revisions, a refresh making a new one only when the page changed. A research run has no tool
  (`--tools ""`, `--restricted`, no MCP server, nothing persisted, `dontAsk`); documents reach it as data between tags it
  cannot close; a process that reports or uses a tool is stopped. Three panels side by side from 1440px, a drawer below,
  tabs on a phone. Two runtime dependencies, pure JavaScript and pinned: `unpdf` 2.2.1, `parse5` 8.1.1.
- **Each account its own chats and models** (ADR 0061). A chat and a research workspace belong to the account that
  made them; another account sees nothing of them through any route, unless their owner shares them (only the owner
  deletes, shares on, or makes a public link). The models and effort levels offered are the account's own, asked of its
  default Claude Code connection's CLI, and every choice is held to them.
- **Claude connectors, checked per account** (ADR 0061, the owner's decisions). Settings → Claude connectors lists the
  default Claude Code connection's connectors (claude.ai's -- Claude Docs, Gmail, Drive … -- and installed plugins' servers, read from its
  CLI's `mcp_status`, no model called) with a box for chats and one for research, kept per account, checked for both
  until unchecked. Chats ran with `--strict-mcp-config`, which dropped them all -- so Claude in Orbit Web could make no
  document; now an unchecked connector is denied by name, and each checked one is a decision of the account's policy
  (`tool.connector`). A repository's `.mcp.json` still never starts; a run in the governed deployment and the model
  catalog's probe keep the flag.
- **Research is a conversation like a chat, its sources references** (ADR 0061). Claude answers freely, cites what it
  takes from the selected sources (verified as before), says what comes from elsewhere, and needs no source to be asked;
  ask it to make a Claude Doc and it does, with the link. A research run still has no built-in tool; it may use only the
  connectors checked for research (allowed by name, `dontAsk`), and is stopped when it reaches for anything else.
- **Images in a chat message** (ADR 0061). Paste a screenshot (⌘V / Ctrl+V), drop images on the composer or pick them:
  each is uploaded at once as its own bytes (PNG, JPEG, GIF or WebP, read from its bytes, never SVG; 6 a message, 5 MB and
  8000 pixels a side), kept under `/data/app/images` for the account that uploaded it, and sent with the message --
  Claude Code is given it in one stream-json message (`--input-format stream-json`, only for a message with images). The
  chat shows it again to whoever may read the chat; an image goes with one message; a shared link keeps the words only;
  an unsent upload is swept after a day, and a chat's images go with it. The runner protocol now carries a long stdin in
  frames under its bound. Research takes no images.
- **The egress proxy refuses IPv6 that carries IPv4** (IPv4-compatible `::/96`, NAT64 `64:ff9b::/96`, 6to4 `2002::/16`):
  the one definition of "not the public internet" that the proxy and research's URL import share.
- **A stop no longer waits for an open page** (found while verifying research's restart): the HTTP server waited for the
  stream every open page holds, so no shutdown hook after it ran -- the database was never closed, and the container was
  killed at its 20-second grace. A stop now ends those connections (a page reconnects to the next start from the last
  event it saw) after the runs are stopped, closes the database pool and exits in about a second.
- **A chat reads as running from the moment its message is accepted, and a Stop then is honoured** (found while moving
  to PostgreSQL: every run is now decided by the account's policy before it starts, asynchronously). The message and
  the status are kept in one transaction before the answer, so a page never sees the run before it as the current one;
  a Stop that comes while the run is still being decided or started ends it interrupted, and Claude Code is never
  started for it -- in a chat and in a research session alike.
- **Governance is the account's, and its owner governs it** (ADR 0061). No operator, role,
  organization or agent registry: Governance opens with the account's sign-in, shows the account's **Workspaces**,
  **Research** and **Office** (each with the policy that applies, inherited or narrowed, its runs, approvals and
  activity) and nothing of another account's. The terminal (`cli/governance.js`) checks the audit chains (each account's
  and the deployment's), prints one-time setup and reset codes and ends sessions. The access token and share links open nothing of governance; a run's token never becomes the
  owner.
- **The policy as a table.** One row per action with two boxes -- *Allowed* and *A person approves first*; neither
  ticked is denied, and what nobody may ever be granted cannot be ticked -- the hosts the agent may reach as a list, the
  obligations as boxes. A rule the table cannot show is kept as written; there is no JSON view. Git is one row:
  *Allowed* alone lets an agent push the chat's own branch itself, at once (by default the owner approves each push;
  another branch still asks).
- **The account's policy.** A declarative policy over a closed set of actions, each saying where it is enforced
  (boundary, control, runtime); default deny; deny > approval > allow; an override of one chat or research workspace
  only narrows; an agent can never be granted authority over its own governance. Each account starts with a published
  default fitting the deployment. A single owner publishes: draft → validated → the change and its risk read →
  confirmed (the digest and the base read, a high risk acknowledged) → published → superseded, each move recorded; the
  two-person rule is removed on purpose and a confirmation is never shown as another person's approval. Published
  revisions never change (the database refuses it); a rollback is a new publication. Simulation records nothing.
- **Every run is governed, and the governed deployment.** A chat's run and a research run -- no longer LEGACY_ORBIT --
  start only after a recorded decision under their account's policy (the resource's override, isolation where required,
  `agent.run.start`, each checked connector), bound to a run token. `docker/compose.governed.yaml` runs the agent in a
  container of its own: no database (nor its network), no governance record, no sign-in, a read-only root, an internal
  network whose only way out is the control plane's proxy (each connection a decision of the run's account policy,
  never off the public internet), checked by canaries before every strict run. In the single container governance holds
  at the API, not at the files, and runs are refused where the policy requires isolation. The agent's container mounts the AI connections' homes
  (a chat runs with its account's default connection's); a connection's sign-in runs in the control plane, from a
  terminal. Declared marketplace plugins are not fetched there.
- **Privileged switches.** Turning on GitHub's or Azure's sign-in for Claude Code, or project plugins, is the account
  owner's (and the account policy's decision); turning one off needs nobody. The agent's own requests are
  refused and recorded: an agent cannot turn either switch on itself.
- **Push a chat's branch to GitHub or Azure DevOps.** *Push* in a chat: Orbit Web carries the branch's commit into its
  own copy of the repository, shows exactly what would be pushed, and pushes it for the chat's owner; with GitHub CLI's helper or the Azure CLI's one-shot helper, never forced, never to the default or a
  protected branch (a chat started from a story branch pushes to it). An agent asks for the same push through its gateway: at once where the account's policy allows it, otherwise after
  the owner approves that fingerprint. An approval is spent once; a replay
  is refused and recorded.
- **The audit record, the auditor, the console.** A hash-chained record per account (a chat's deletion never reaches
  it; concurrent records keep the chain), checked at every start; findings worked out from it by rules, each citing its
  records; daily reports by hand or schedule; every count, page and export the account's own. Governance in the
  sidebar: overview, policy, workspaces, research, decisions, approvals, audit timeline, findings, reports.
- **Python 3.15.2 in the image** (python-build-standalone, SHA-256 per architecture) with pip and venv, for Claude Code;
  the System card reports it.
- **An image never takes a file's mode from the checkout it was built from.** A VM rebuilt from a checkout updated under
  umask 077 shipped a package.json only root could read, and the container restarted in a loop; the image now makes
  what it ships readable itself, and the smoke test holds it.
- **The security lab** (`tests/security-lab/run.mjs`): the governed deployment started for real and attacked from the
  agent's own container; 20 demonstration steps PASS; attacks on the switches, the Constitution, owner rights,
  administrative sessions, credentials, prohibited capabilities, approval replay, the audit record and egress
  PREVENTED; reading another governed workspace's files on disk VULNERABLE (one agent container for every governed
  workspace -- said in the README).

- **The access token and the access link.** Reached from the internet, Orbit Web asks for the access token first, or
  takes it from an access link (`https://<host>/#access=<token>`, read from the fragment and removed from the address bar
  before anything else reads it). `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` in the
  server's environment are given to no program.
- **The workspace, laid out like Claude Code.** No setup gate: once signed in, the chat is open. A sidebar (New
  session, Search, Customize, your chats with their source and a dot while they work or when they failed, rename and
  delete, the account at the bottom; it folds and stays folded) and one composer, always at the bottom, whose toolbar
  holds what the chat starts from and how it runs. Settings is a dialog over any view, with a search: Account,
  Appearance, Code, **Connectors** (a table of GitHub and Azure DevOps in the style of Claude's connectors -- the CLIs'
  device sign-ins work as before), Skills, Plugins, System. Orbit's own brand colours, light and dark.
- **A chat with or without a repository.** With none, it runs in an empty repository of its own (`git init`, an empty
  start commit, its own branch, the user's email as the commit identity), with Changes and the Orbit panel
  as for any chat.
- **Two sources: GitHub and Azure DevOps.** The repository picker has a tab per source, then the repository, then the
  branch (default first); a source not connected offers *Connect*. Azure DevOps repositories are read with
  `az rest --resource 499b84ac-…` (your profile, up to 50 organisations, their repositories, a repository's branches;
  kept five minutes) and cloned with `git clone` and the image's one-shot credential helper
  (`docker/git-credential-azure-cli.mjs`): it answers git for `dev.azure.com` and `*.visualstudio.com` only, by asking
  the Azure CLI for a token that goes from az to git for that clone, never through Orbit Web and never written; nothing
  lands in the remote URL or `.git/config`, and Claude Code has no helper.
- **Every model and effort, and two modes.** Opus 5.5, Fable 5.2, Sonnet 5.5, Haiku 5.5 (`--model` aliases) and Low,
  Medium (recommended), High, Extra, Max (`--effort`), per chat, from its next message; defaults in Settings → Code.
  **Autonomous** is Claude Code's auto mode (`--permission-mode auto`), **Plan** its plan mode (`--permission-mode
  plan`); `dontAsk` is gone and there is still no bypass. The deny rules (`git credential`, a global git config, `git
  push` and `gh` unless allowed, `az` unless allowed, the sign-in directories) bind in both. A plan arrives as a **Plan card** with *Run it
  in Autonomous*. In Autonomous, Claude Code creates, edits, renames and deletes files in its workspace -- checked with
  the real CLI and Orbit Web's exact arguments (no permission denial for `Write`, `Edit`, `rm`, `rm -r`, `mv`, `mkdir`,
  an unnamed clean-up, Claude Code's protected paths or a local commit; the sign-in directory refused), and in the image
  as its user (the workspaces writable, the programs and the plugin not).
- **Commit, and push when you allow it.** Claude Code is told, in one fixed sentence appended to its system prompt, what
  the workspace allows: it commits on its own instead of chaining `git commit … && git push …` (a refused push used to
  take the commit with it). A new switch beside Azure's, *Let Claude Code push and open pull requests with this GitHub
  sign-in* (Settings → Connectors → GitHub, off by default), gives its `gh` GitHub CLI's sign-in and its `git` a
  helper for github.com alone, in chats whose repository came from GitHub; `gh auth`, `gh api`, extensions, workflows,
  releases, gists, secrets, the account's keys, deleting or editing a repository and `git credential` stay refused.
- **A repository's own skills and plugins, read on its first fetch.** A last workspace step reads, from regular files
  only and bounded, the repository's `.claude/skills`, `.claude/commands`, `.claude/agents`, `CLAUDE.md`, `.mcp.json`
  (listed, never started), the plugins `.claude/settings.json` enables and its marketplaces, and
  `.claude-plugin/`. **Load project skills** (on by default) loads the skills, commands and agents for that chat with
  `--plugin-dir`, as instructions only (frontmatter rebuilt from four keys, no hooks, no allowed tools, pre-run commands
  made text). **Run project plugins** (off by default: a plugin is code that would run beside the sign-ins) loads a
  repository that is a plugin and installs the declared ones (`claude plugin marketplace add` / `install --scope user`
  / `disable --scope user`), enabling them for that chat's runs only. The chat says what was loaded; Settings → Skills
  and Plugins list it all, with each plugin's state.
- **Azure DevOps through `az rest`.** With the Azure CLI's sign-in allowed, Claude Code is told in one fixed sentence
  that the image has no azure-devops extension (`az boards` stopped at an install prompt no run can answer) and how to
  read a work item, a repository or a pull request with `az rest` and Azure DevOps' resource id -- as Orbit Web does.
- **Share a chat.** *Share* in a chat's header makes a read-only link (`#/share/<token>`, 32 random bytes in the
  fragment) to a snapshot of its conversation: anyone with it reads it without the access token or a Claude account,
  and sees nothing else of Orbit Web. Tools are shown by their title unless the owner includes what they did; every
  text is masked again; *Update to now* refreshes it under the same link, *Stop sharing* or deleting the chat ends it.
  `GET /api/shared/<token>` is the one route the access gate lets through for it (`isSharedRead`), and only to read.
  A chat's title -- its first message's first line -- is masked by token shape before it is cut, so a cut credential
  is never kept, and the shared copy masks the title again.
- **Autonomous reaches the internet.** Auto mode's classifier was told nothing about this place ("Network posture: None
  configured") and read Claude checking that a public site answers as reconnaissance. Each Autonomous run now carries
  the CLI's own environment (`claude auto-mode defaults`, read once, no model asked) with its *Network posture* (open
  internet egress: reading pages, docs, registries and public APIs is ordinary work) and *Host containment* (a
  container that keeps the CLIs' sign-ins, never read or sent) replaced; the classifier's rules stay the CLI's own, and
  no allow rule lets a network command past it, so sending a credential or the workspace's secrets anywhere is still
  refused. The web tools (`WebFetch`, `WebSearch`) are on by default and never pre-approved: a fetch can carry data in
  its URL, so each is reviewed by the classifier like a `curl`. What is ordinary is narrow -- the public sources the task
  needs; probing unrelated endpoints (request-capture sites, paste services, tunnels) is still reconnaissance.
- **The API is `/api/` and nothing else** (found by the security review, and reachable on a deployment): the router
  matched any case while the access gate compared the path as sent, so `/API/sessions` passed without the token. The
  guards now decide on the routed path (lower case, repeated slashes as one), the router is case-sensitive and strict,
  and the access link's route checks the token itself. A deployment's proxy can refuse other spellings too.
- **Paste on the access page** takes the access link or the bare token from the clipboard and goes on by itself.
- **The access link, from inside.** Settings → Account shows this Orbit Web's access link to copy or open in a new
  tab (`GET /api/access/link`, behind the access gate and the sign-in, `no-store`); the sign-in page never shows
  it -- the link is the token -- but its token field gains *Show* and *Paste*.
- **The access token is asked for once per browser**: the cookie it is traded for is kept 30 days, so a browser restart
  or a redeploy no longer brings back the access page.
- **The image declares Claude Code's telemetry attributes** (`ENV`, held equal to the code's by a test): any `claude`
  in the container uses them; the endpoint, the token and the switch stay the container's.
- **The working branch, chosen in the chat.** The branch button in an open chat's toolbar lists the chat's own branches
  and its repository's (`GET /api/sessions/:id/branches`) and moves the workspace (`POST /api/sessions/:id/branch`): to
  a branch of the repository -- fetched through the source's sign-in into a bare clone of Orbit Web's own of that one
  branch (borrowing the workspace's objects, outside it, so no workspace configuration is read where a credential is),
  then into the workspace -- to a branch the workspace has, or to a new branch made from the work as it is. Never the
  default branch, never over uncommitted work, never while Claude works; no run starts while a branch moves (the runner
  holds the chat). Changes are read against where the branch left the chat's starting branch, and each move is a
  `workspace.branch` event and a line in the conversation.
- **`/` lists the skills a chat can run.** At the start of a message, `/` opens a list of the project's skills and
  commands, then Orbit's, by the names Claude Code gives them -- a skill's directory, a command's path, never a
  frontmatter name, and no `user-invocable: false` skill (checked against the real CLI) -- read from the plugin
  directories the chat's next run loads (`GET /api/sessions/:id/commands`); a new chat gets Orbit's and the chosen
  repository's as an earlier chat read them, and says so (`GET /api/commands`). Choosing one writes `/<name> ` for the
  person to finish; headless Claude Code runs the skill the message names.
- **Claude Code's telemetry, when a collector is named.** `OTEL_EXPORTER_OTLP_ENDPOINT` (and the collector's token,
  `OTEL_EXPORTER_OTLP_HEADERS`) in the container's environment turn on OpenTelemetry for every Claude Code process, with
  fixed attributes: metrics, logs and traces over OTLP http/protobuf, the metrics' repository, version, entrypoint,
  session and account, the events' tool details -- never a prompt, a response, a tool's content or a raw API body. An
  `OTEL_*` the container sets overrides its default; only Claude Code gets any of it, and a `*_HEADERS=` assignment a
  process prints is masked.
- **Event-driven streams.** One catalog (`packages/contracts/src/events/catalog.ts`) names every event, its stream and
  whether it is stored; producers publish to one event bus (stored first, then delivered; a failing subscriber is
  isolated), and projections keep the read models current. Two SSE streams through one gateway: a chat's
  (`/api/sessions/:id/events`, replayed after `Last-Event-ID`) and the app stream (`/api/events`: the sidebar's chats,
  the connectors' sign-ins, the customizations -- notifications that replace polling). Adding an event is a catalog row
  and its payload type.
- **Checked, on the release commit.** 1,364 deterministic tests on a real PostgreSQL 17 with pgvector 0.8.1 in CI
  (`scripts/ci.mjs`: governance-core 58, contracts 71, the release scripts 9, API unit 424, API integration 424 -- each
  harness a database of its own, processes scripted, the Office end to end through a fake sandbox provider and a
  scripted CLI that calls the real tool endpoint -- and web 378), with typecheck, lint and both builds, beside the
  plugin's own suite (5,280 tests, 0 failed) and its strict Five Lines check. Two integration tests read a run's
  governance binding the moment its end was said -- a CEO answer's, and a chat stopped before it started -- while
  governance is told just after, by design; they failed now and then (every red CI run of this release's pull request
  was one of them) and now wait for the binding's end, bounded. The Docker smoke test on the four images built from a
  clean clone of the release commit, with a real browser (`--browser`): 63/63 and one BLOCKED (activating a company
  needs a usable AI connection, and none was given) -- the setup code used once, the password a scrypt hash, sessions
  kept across a restart and a new container, the trial refused where another machine could reach it, the company
  waiting for a connection and saying why, AI Connections, Compute & storage and Employee network access in Chromium,
  seven pages at 320 px. Not run for this release, and said so in `integrations/orbit-web/docs/0.8.0-acceptance.md`: a
  real CLI with a real model (no account the owner allowed for the test; the session's own token is never used), the
  container suite (`npm run test:sandbox`; at rc02, 16/20 on Docker Desktop for macOS, whose container addresses the
  host cannot reach), the security lab, and backup and restore.

## Orbit Web 0.7.0

Orbit Web is new: a self-hosted, browser-based Claude Code experience with the Orbit plugin, shipped as one Docker
image (`integrations/orbit-web/`, ADR 0060). Its version is its own; the plugin it bundles stays 0.6.0, and the plugin's
archive is unchanged (Orbit Web and the workflows below are export-ignored). Nothing under `src/`, `cli/`, `skills/`,
`hooks/` or `agents/` changed.

- **One image, Docker only.** The official Claude Code CLI (2.1.328), GitHub CLI (2.89.0), git, Node.js 24, the Orbit
  plugin (`git archive` of the commit the image is built from) and Orbit Web's NestJS API serving its React + Fluent UI
  v9 app. Every input is pinned (base image digest, lockfile, SHA-256 per architecture). A non-root user, tini, a health
  check, and one volume (`/data`) for both sign-ins, the chats, the workspaces and Orbit's store.
  `cd integrations/orbit-web/docker && docker compose up -d --build`, then http://localhost:3000.
- **Your own accounts, through the official CLIs only.** Claude: `claude auth login` (the page shows the CLI's URL and
  passes the code you paste to that process), verified by `claude auth status`. GitHub: `gh auth login --web` (the page
  shows the one-time code and URL GitHub CLI printed), verified by `gh auth status` and `gh api user`; disconnect is
  `gh auth logout`. No GitHub App, no OAuth app of its own, no personal access token.
- **Azure, optional (at the owner's request).** The Azure CLI 2.91.0, installed from the plugin's own hash-checked lock
  on CPython 3.13.15 exactly as Orbit's catalog pins it (`--build-arg AZURE_CLI=0` leaves it out). `az login
  --use-device-code` from the page (an optional tenant; the URL and one-time code the CLI printed), `az account show`
  to say who is signed in, `az logout`; never a token asked of it. Claude Code gets this sign-in only when a person
  turns on "Let Claude Code use this Azure sign-in"; otherwise `az` and `/data/azure` are refused to it. Orbit's own
  Azure connections keep their own profile (ADR 0043).
- **Repositories and workspaces.** Every repository the account reaches (all pages of `user/repos` for owner,
  collaborator and organisation member, merged with `gh repo list`), its branches, and a clone per chat into
  `/data/workspaces/<id>/repository` on a branch of its own; nothing is ever pushed.
- **Chat.** Claude Code runs headless with Orbit (`-p --output-format stream-json --include-partial-messages
  --plugin-dir`), `--session-id` then `--resume`, `--permission-mode dontAsk` with an allow-list and deny rules (no
  bypass). Text streams as it is written; tool activity shows each call's real output; a subagent's work sits under
  its Agent call; Stop interrupts the process group; sessions persist, resume after a restart, and a run a restart cut
  short says interrupted.
- **What changed, and what Orbit says.** Changed files, line counts and a highlighted diff read from git in the
  workspace; the Orbit panel copies Orbit's own `live status`, `task show` and `autonomous-engineering context`, and
  says Unknown until Orbit itself gives a verdict.
- **Secured for one person on one machine.** Loopback only by default, a Host allow-list, a required header and same
  origin for every change, bounded JSON bodies, a strict CSP, masked process output, and an access-token mode for any
  other host name. The README says plainly that the agent's shell and the sign-ins share one container.
- **Checked.** 134 deterministic tests (unit, mocked-process integration with real git and Orbit, web), a 22-check Docker
  smoke test, and one real capped Sonnet run with a restart and a resumed turn (PASS 16, BLOCKED 3 for the steps that
  need a person, STAND-IN 1 for GitHub; `integrations/orbit-web/tests/acceptance/results/0.7.0/`). The real GitHub
  and Azure CLIs were each seen to print a real one-time code in the container; finishing either needs a person.
- **Two scoped workflows** (ADR 0060): `orbit-web-ci.yml` for pull requests that touch Orbit Web, and
  `orbit-web-release.yml`, by hand and reviewer-gated, to publish `ghcr.io/<owner>/orbit-web:0.7.0` (and `latest` only
  when asked). The plugin's release gates stay `ship.mjs`.

## 0.6.0

A minor release in three parts. **Project Understanding**: the context package says, for each of three levels, whether
a task knows enough to investigate, to change or to conclude; it follows a confirmed file's relations one hop each way;
and the task's own work keeps the rounds of a bounded discovery loop that the next session picks up (ADR 0058).
**Proactive Execution**: a fact about the session's work brings a skill or agent in, never a word of the prompt; one
line of advice after a failed call, or silence by an ordered table; a turn that edited code is not left unverified;
and `task why` says why a task did what it did (ADR 0059). **Independent Evaluation**: the in-repo benchmark is gone,
and a release qualifies on the fast tier plus a record of an evaluator that imports nothing of Orbit and grades by
hidden tests alone (ADR 0057). Autonomous QA's contradiction rules now read every design through one model of what it
causes (Q2).

All contract changes are additive: `cli/task.mjs why`, `cli/context.mjs --work=`, `cli/work.mjs checkpoint --asked=`;
the context package's `sufficiency.levels`; `reactsTo` on catalog rows; the automation setting `trigger.holdUnverified`;
the trail's `advice.given` and `turn.held`'s `kind` and `check`; an engineering task's failure classes `DEPENDENCY` and
`ACCESS` and its context's `do`; QA rule ids `NEVER_DECIDED` and `CLOCK_PASSED`; and a 26th skill, `orbit-research`.
Release tooling changes for the person who ships Orbit: `ship.mjs` has two modes, `--ci` and
`--evidence --evaluation=<record>`, and no GitHub workflow runs.

The evaluation of this release is in `evaluator/results/0.6.0/REPORT.md`.

**Project Understanding (backlog U1-U5, ADR 0058).** 0.5.0's SUFFICIENCY said whether a task could choose a scope.
Nothing said whether a change could be made or a task concluded, nothing bounded how long discovery went on, and
relations were module to module, from one regular expression.

- **Three levels of sufficiency (U1).** `sufficiency.levels.{investigate,change,conclude}`, each `{ holds, row,
  because, missing }` from an ordered table over facts a reader can demonstrate, never a count of search hits
  (`src/context/sufficiency.mjs` `LEVELS`). Investigate holds on a direct item the tracked tree holds. Change needs the
  direct items confirmed by a read (proposed after reading, or cited by an owner's fresh record), what depends on them
  known or said unknown, a done criterion (a `proof` need on the task's own work) and the check that would prove it: a
  name the task's words matched is a candidate, never confirmed. Conclude needs every proof need satisfied, nothing it
  rests on moved, and the work's evidence `verified`, which a developer's own session never is.
- **File-level relations, on demand (U3).** RELEVANT follows each direct file one hop out (the file read once, whole:
  each name it imports that resolves to a tracked file, wherever its statement breaks across lines) and one hop in (one
  fixed-string search of the index, kept only when the importer's own adapter resolves the name back), plus the tests
  that go with it. What a file names and how a name resolves are a language's, so they live in relation adapters a
  pack provides -- JavaScript/TypeScript and Python in `skills/orbit-develop/relations/` -- and `src/context/` names no
  language. A route-shaped literal another file also holds is a hypothesis the host verifies, never an edge; a file no
  adapter reads is a gap the host fills with `--with-refs`.
- **A bounded discovery loop on the task's own work (U2).** The work journal already is the record of what a task
  understands: done criteria are `proof` needs, gaps `knowledge` needs, and a round is a checkpoint, which now keeps
  what it asked (`work checkpoint --asked=<source · target>`, at most six) and what it gained (the needs it settled
  anew). `src/work/rounds.mjs` is a pure fold: rounds stop after five, or after two in a row that settle nothing new,
  and a target is never offered again while what answered it is settled and unmoved. `context --work=<w-…>` prints the
  round state and withholds what was answered; a later session re-reads only what went stale.
- **Freshness events (U4).** Edit, rename, delete and branch switch, held across every owner that keeps facts on a real
  repository (`test/freshness-events.test.mjs`). A scope the index no longer holds is GONE, said as such and never
  "unknown" without a reason, and a work need settled on a path that is gone is invalidated (`from: <path>#gone`).
- **Research, sourced and version-scoped (U5).** `orbit-research`, an instruction-only skill over existing doors: the
  technology and version from the manifests (`intelligence`), a knowledge need on the task's work scoped to that
  manifest, the provider's answer or the host's own sourced lookup, and a claim whose context is that version. A
  version bump makes it stale; asking again is the same need. Its catalog row reacts to `knowledge.owed`.
- The playbooks that read SUFFICIENCY (`orbit-develop`, `orbit-engineer`, `orbit-help`) say the levels, the loop and
  the relations gap.

**Proactive Execution (backlog P1-P7, ADR 0059).** Orbit's suggestions came from the prompt's words alone; a plain
session's failed test got no diagnosis, a turn could end with edits nothing checked, and a task's reasons were kept
apart from the receipts that allowed its next step.

- **Conditions of use (P1).** `reactsTo` on a catalog row names facts about the session's work its own playbook handles,
  words of a closed vocabulary (`src/routing/facts.mjs` `FACTS`), each with a deriver over what the engine read of the
  session: `check.failed` (a check run after the session's edits failed), `check.repeats` and `knowledge.owed` (a
  knowledge need of the tracked work nobody answered, or whose answer moved). A fact that holds counts for a row as
  one of its signals would, so the existing resolver picks who provides it. A test holds words, derivers and rows to
  each other; `orbit-develop` reacts to both check facts and `orbit-research` to `knowledge.owed`.
- **Advice from evidence (P2).** After a tool call fails, at most one line: the fact, its subject, the component the
  resolver chose and the call that brings it in -- or nothing, by an ordered silence table, cheapest row first (the host
  cannot carry a line, nothing bound, the trail off, a halt cue, no fact, said already this session about the same
  subject, this prompt had its line, the governed work paused or waiting for a person, no component reacts). Nothing is
  said after a call that succeeded. The same facts reach the next prompt's routing decision, so a check that failed
  after the last prompt shapes the next suggestion.
- **No loops (P5).** The same check failing three times in a row with nothing changed between is said once, as no
  progress (`check.repeats`), and every owner with a write door names its read-back.
- **A turn is not left unverified (P3).** At Stop, a turn that edited code a component of this checkout owns, with no
  passing check after the edit, is held open once per prompt, naming the safe check that component (or one depending
  on it) declares and its command -- or the model says why it stops. It runs nothing. Never after a halt cue, past a
  paused or waiting work, beside the workflow hold, or for a path no component owns. On by default;
  `trigger.holdUnverified` switches it off, set only in Orbit Control. The working set keeps `unverified.changed`, and
  a cheap trail row runs first, so an ordinary turn reads no owner record. With no declared check for what changed
  (a Python checkout, say), it names the tracked test files the relation adapters link to the edited files instead
  (by the patterns the checkout declares for its test runner, pytest's `python_files` and `testpaths`, else the default) --
  the files, never a command, and a regression test where no existing test covers the change -- and a passing run of a
  program named for testing (`pytest`, `python -m unittest`, `vitest`) clears it (P3b). Only evidence the change works
  clears it: a passing test, or the owning component's own declared verifying check -- a lint, a build or a manual
  repro passing never does.
- **Explainable (P6).** The trail keeps `advice.given` (the fact, the subject, the provider and its kind, never a
  sentence) and the activation chain counts it as suggested. `node cli/task.mjs why <task> [--json]`: each decision of
  a task, how it settled -- a receipt, or REPORTED and never proven; OPEN or AMBIGUOUS read back, never resent -- and
  which receipt moved the task next, read off the task's own fold alone.
- **What stopped a check (P4).** An engineering task's failed check is `DEPENDENCY` when the workspace's dependency
  restore for its component ran and failed, and `ACCESS` when a target a person said the component requires is
  unreachable in a fresh check from here -- before `ENVIRONMENT`, `CODE`, `TEST`, `CAPABILITY`, `REQUIREMENT`, `DATA`,
  `SCOPE` and `UNKNOWN`.
  Only facts are read: the Process port's `code` for a child that never started, the exit status (126 and 127 are the
  shell's own), the restore receipt (kept on a blocked prepare too) and the reach answer.
- **No placeholder, and every resume names its command (P7; backlog Q3, Q7).** No line a host reads carries
  `<engine>` or `<plugin>`: each CLI and hook writes the plugin's own path (`src/engined.mjs`), and
  `test/no-placeholder.test.mjs` asks every hook and CLI. A resumed goal says its NEXT command, and an engineering
  task's context says `do`, the one command that goes on (`step` with the decision's shape, or `reconcile` for what did
  not settle). Two texts keep the placeholder on purpose: the plan markdown banner written into a project's test data,
  and `skill-factory show`, which a host edits and puts back.

**Autonomous QA: one model of what a design causes (backlog Q2).** A verdict must depend on the application, never on
what the design itself causes, and never be one a correct application cannot meet. The four contradiction rules of
0.5.0 each named operation and shape ids. They are now selections over one model (`src/qa/backend/causes.mjs`: effects,
references, observers, what a request sets, what a match pins, the declared semantics) and name neither. Six gaps are
closed, each with a regression fixture (fifteen in `test/fixtures/qa-contradictions/`): what comes again is a column
on the shape, so crash-after-effect and competing-workers are held like effect-once; redelivery triggers come from the
adapters; `MATCH_PINS` covers `eq` and `in`; `SELF_SATISFIED` covers enqueue and trigger and its absent-within mirror;
`NEVER_DECIDED` refuses a design that waits for a schedule to decide an occurrence on an injected clock nothing moved,
and `CLOCK_PASSED` advises on one that moves the clock only where an earlier test already took it; the record keeps
every version that ran. A golden snapshot over every reference, worked and sent design did not move at the refactor,
and the old harness's no-model QA control sets, run one last time on this branch, all held.

**Every engine rule only the benchmark held is a product test (backlog R1).** Before `benchmark/` was deleted, each of
its 60 controlled-fault mutations of the no-model probe cases was applied alone and run against the product tests: 22
were caught by nothing but the benchmark's verifiers. Each now has a product test that fails on its mutation and
passes on the branch (`test/policy-strictest.test.mjs`, `satellite/test/rules.test.mjs`, and additions to the module
tests), so deleting the benchmark loses no engine rule.

**Independent evaluation, and the release gate (backlog E1-E4, R2-R4, Q8; ADR 0057).**

- **Added: `evaluator/`.** A package of its own that imports nothing of Orbit and is imported by nothing, export-ignored
  and refused by the archive rules (`test/evaluator-boundary.test.mjs`). Arms differ only by the plugin: Claude Code
  plain, with Orbit at `v0.5.0`, and with Orbit at the release candidate; mini-SWE-agent plain and with Orbit, run from
  the host against a task container with no network. Tasks are ten local packs converted from the old engineering and
  held-out cases (graded by hidden node tests in a network-less container) and SWE-bench Verified rows pinned by
  revision and row digest (graded by the official harness, `swebench` 4.1.0). One fresh container, home and store per
  run; network only to the model API; Claude Code's own built-in plugins off in every arm. Outcome words from what the
  controller and the grader observed (RESOLVED, UNRESOLVED, REGRESSED, EMPTY_PATCH, FALSE_DONE, TIMEOUT, BUDGET,
  INFRA_ERROR, UNGRADABLE, NOT_RUN), a hard budget ledger, a journal a campaign resumes from, a credential scan of
  every room. Self-checks without a model held: packs 19 of 19, SWE-bench 5 of 5, mini arms 4 of 4.
- **The 0.6.0 pre-registration** (`evaluator/prereg/0.6.0.json`) was committed before any model run it governs: the
  seeded selection (dev 3 SWE-bench rows and 2 packs, held-out 4 and 2), arms, limits, prompt, scoring and the verdict
  rule. `node evaluator/cli.mjs record --campaign=<ids> --out=<file>` writes the record the gate reads.
- **Added: `ship.mjs --evidence --evaluation=<record>`,** one ordered PUBLISH table of 14 rows: the fast tier holds on
  this tree, the record is about this release and this pre-registration, bound to this artifact's content digest,
  complete, agreeing with its own journals, and not REGRESSED. `--ci` gains two gates (zero dependencies; Five Lines on
  the control server) and reports Orbit Control on its own Node (`skills/orbit-release/panel.mjs`) as an optional row.
- **Changed:** `ship.mjs` with no mode prints its usage and exits 2.
- **Removed:** `benchmark/` and its tests; the autonomous ship (its default mode, `--precheck`, `--status`, `--resume`)
  and its machine; every GitHub workflow -- the Windows and Node 20/22 matrix and the cross-platform Azure CLI runs are
  commands a person runs on that machine. ADRs 0046-0049, 0051 and 0053-0056 are superseded.

**Fixes.**

- A relation is found wherever its statement breaks across lines (a multi-line JavaScript import, a Python import in
  parentheses or after a backslash): an importer whose line alone names nothing is read whole, at most 16 per direct
  file.
- A failed call whose facts were all said already loads no owner, registry or resolver. Measured hook cost of the new
  facts: about 40-50 ms on the router hook and 55 ms on a failed call.
- The evaluator's status says GRADING for a run that ended and waits for its grade, never INTERRUPTED.
- The evaluator stages every tree a run compares (its start and its end) in ONE git directory of its own, whatever the
  task source: an instance image whose `/testbed` holds untracked files (psf__requests-1142) died with `bad object`.
  And a run's failure is that run's outcome -- a throw while starting, running or taking the patch is INFRA_ERROR
  (START, RUN, PATCH, TASK), one while grading is UNGRADABLE -- and the campaign goes on; only a campaign-level failure
  (the tools volume, Docker unavailable) halts it, in a `halted` journal line. Every pre-registered SWE-bench instance's
  gold patch RESOLVES in the evaluator before any arm is graded on it.

**Known limits.**

- Architecture's own import scan (`src/architecture/analyzers/imports.mjs`) is per line and misses an import whose
  specifier is on the next line; context's relations read such files whole, architecture's module edges do not.
- Python re-exports through `__init__` are not followed; a commented-out JavaScript import counts; more than 16
  importer hit files per direct file are not read whole.
- The unverified hold: a declared check whose command does not classify as a test, lint or build never clears the cheap
  trail row, and `unverified` is session-wide, so a later turn can be held for an earlier turn's edit.
- A host's own sourced lookup settles the knowledge need with its sources but records no claim (a claim needs a
  receipt).
- The router hook and every failed call scan up to 64 work journals.
- `NEVER_DECIDED` assumes an injected clock reaches no occurrence unless moved; it was not run against a live
  application. `acceptance/run.mjs` could not run in the release session (its worker image's install fails behind a
  TLS-inspecting proxy, and it takes no CA file).
- The mini-SWE-agent arms ran only their self-checks: their real runs need a key of their own
  (`ORBIT_EVAL_ANTHROPIC_API_KEY`) and are NOT_RUN without it. Claude Code lists three built-in plugins in every arm;
  they are switched off, never absent. A budget stop is recognised by a result subtype matching `budget`.
- An engineering task's `DEPENDENCY` and `ACCESS` classes are proven on the module and its port fakes, not end to end
  through the CLI.

## 0.5.0

A minor release: Claude Code now uses Orbit by itself, and the benchmark measures how often Orbit's paths work, not only
whether each passed once. Every skill and agent says first when to use it, within the host's listing budget; the prompt
router says in one line how much Orbit a prompt needs, or nothing at all; the context package says what a task touches
and whether that is enough; and a session follows its own work through to its owner's record (ADR 0050, now accepted).
Autonomous QA holds a design, before a draft exists, to what an adapter reads and to what a correct application can
satisfy (ADR 0052). Six new benchmark suites ask what 0.4.0 could not: whether the host uses Orbit by itself
(`orbit-activation`), whether memory makes a second session better (`orbit-sessions`), one request taken through
`/orbit-help` (`orbit-workflow`), a Satellite mission with a real host (`orbit-missions`), tool calls that fail on
purpose (`orbit-tools`) and an application nobody tuned Orbit against (`orbit-heldout`). Their controls are required and
their model-carried rows are recorded, never required (ADR 0051, 0053 to 0056): the catalog is 79 cases of fifteen
suites, and 30 of the 46 rows a cycle the real Claude Code carries are recorded. Repeats, arms and a reliability report
turn single PASSes into rates, and every benchmark run is Sonnet 5.5 at medium effort.

All contract changes are additive: `cli/context.mjs --with-refs` and the package's `relevant` and `sufficiency`;
`cli/trace.mjs activation`; a hook entry for Stop and for a returned agent (`cli/follow-hook.mjs`) and its automation
setting `trigger.holdOnStop`; RouteDecision v3; a goal's `constraint` kind and the counts `goal analyze` answers; more
of what autonomous QA's `context`, `generate` and `step` say, a verification outcome (`INTERRUPTED`) among it; and an
optional `request` table per operation in `orbit.adapter/v1`, under the same apiVersion.

**Claude Code uses Orbit by itself (ADR 0050, accepted; backlog B21, and B22 with B5 inside it).** Every 0.4.0 benchmark
prompt named its skill, and the router's suggestions misfired all through the 0.4.0 release session. The host now picks
Orbit from what a request asks, Orbit says how much of it a prompt needs and follows the session's own work through, and
what happened is read back from the owners' records. What the host lists, and which of its mechanisms hold, were
measured first (`docs/audit/0.5.0-activation-baseline.md`).

- **Skills and agents say first when to use them, within the listing's budget.** Claude Code picks a skill from its
  description, and Orbit's 25 skill descriptions were 17,924 characters with their triggers last: the listing drops
  descriptions when it overflows, and `orbit:satellite` was listed with none. Every `SKILL.md` and `agents/*.md`
  description now says when to use it in its first sentence and names the component it is most often confused with --
  6,777 characters for the 25 skills (none above 300) and 4,128 for the 20 agents (was 12,180). A direct agent says "Use
  proactively"; one only its parent dispatches opens "Only from". What a description said moved into its body, so
  nothing its contract said is lost. Three agent names a playbook gave wrong or by pattern are spelled out
  (orbit-architecture delegated to an `orbit-context-scanner` that does not exist), and orbit-architecture and
  orbit-reverse-engineer, which record facts, say "Never edits source" where they said "Reads only".
  `test/activation-catalog.test.mjs` holds the budget, and that each first sentence carries a word that reaches its
  component.
- **An agent its parent dispatches is reached only through that parent, and every component is reachable.**
  `catalog/components.json` agent rows gain `via`: the skills whose playbook dispatches the agent. Five agents stay
  direct (engineering, QA, the failure analyst, the DSL doctor, the engineering observer); the other fifteen name their
  parents, and the resolver offers one only for a requirement its parent pulled in -- `orbit-map-healer` is never
  suggested from "the locator drifted". A `security` intent (sixteen now) and new refinements reach what no intent asked
  for, and the engine's own `engineering-memory` builtin answers `engineering.context` through `engineering.mjs recall`.
  A test asks the real resolver that every skill and direct agent is selected for some prompt made of the table's own
  words, and that no `via` agent ever is.
- **The prompt router says how much Orbit a prompt needs, in one line or not at all (router v3).** One table,
  `src/routing/strategy.mjs` (eleven ordered rows, the last always matching), answers NONE, DIRECT, COORDINATED,
  SATELLITE or RESUME. NONE adds no text: a prompt the person opened with a slash command (they already chose what
  runs), a host's own notification (Claude Code hands a background task's `<task-notification>` to the hook as a
  prompt), an opt-out, a greeting, a status question that asks for nothing else, or nothing chosen. Anything else opens
  with ONE line -- the word, why, and the skill or agent to invoke or the one command -- and the coordination advice
  follows COORDINATED alone. COORDINATED is a change asked for that several owners take in turn, or a specification for
  `/orbit`'s goal: a question that only names code ("is the orders endpoint protected?") asks for no change. SATELLITE
  is only ever Satellite's own words, and RESUME an open work some owner governs, named by the prompt or continued,
  through that owner's own read -- a work tracked under the requirement a reference was kept for included ("continue
  PBI-482"), found by a lookup that writes nothing. A cue counts only in the first 2,000 characters, so a pasted log
  decides nothing; a one-cue intent is said only when the word is its component's own; Vietnamese cues sit beside the
  English ones in every intent, as data. `resources.mjs route`, Antigravity's explicit routing, answers RouteDecision v3
  over the facts the hook binds, while `route()` stays the planner's v2 that Orbit Control's Router Inspector reads. The
  trail's `prompt.submitted` keeps the strategy's word and row, the activation's path and id, `synthetic` and the
  prompt's marks.
- **A corpus holds the router to what a careful engineer wants (backlog B5).** `test/fixtures/routing/corpus.jsonl` has
  224 prompts, 146 English and 78 Vietnamese -- greetings, status questions ("tới đâu rồi"), chit-chat, read-only
  questions, code changes, QA, reports, releases, runtime, requirements, opt-outs, continues, slash commands, host
  notifications and pasted logs -- each with the intent, the strategy and what it names, written before the router ran
  over it and never changed to match it. `test/routing-corpus.test.mjs` holds intent and strategy to at least 90% in
  each language (91.8% and 93.6% on intent, 94.5% and 98.7% on strategy), what the strategy names to 85%, every
  greeting, chit-chat, status question, notification, opt-out and slash command to no text, and a request read with high
  confidence to never being silenced. What it still misses is kept as the corpus says it, and named in the test's
  diagnostics.
- **A session follows its own work through, a line at a time.** At its start, a checkout the machine knows, with its
  test data in place, gets one capability line of at most 300 bytes -- each family's usable count, what a person
  switched off, the project's STATUS word -- and a resumed or compacted session gets its open work and next step. After
  one of Orbit's agents (`orbit:*`) returns, one line names the owner record that settles its work and where it stands;
  the agent's message and transcript are never read. After an Orbit command fails under the session's governed work, the
  owner's recovery row follows the diagnosis: what did not settle is read back with `reconcile`, never sent again. A
  repository with no ui-tests still gets nothing.
- **A bounded Stop hold keeps this session's own workflow going, in Claude Code.** At Stop, `cli/follow-hook.mjs` holds
  the turn with the ready step of the session's own running coordinated workflow or goal and its one command, or asks
  the model to say in one sentence why it stops -- only when every row of its table allows it: a host that can hold
  (Claude Code alone; Codex and Grok Build carry none until their Stop blocking is verified, and Antigravity's Stop is a
  checkpoint), a turn not just held, fewer than two holds for this prompt, no halt in the prompt, a workflow command in
  the turn, a trail that can count the holds, the work this session's own and running with a step ready, and the new
  automation setting `trigger.holdOnStop` on (on by default, changed only through Orbit Control's door). Its one write
  is the trail's `turn.held`; it starts nothing and grants nothing.
- **`trace.mjs activation`: how a suggestion became an outcome.** `node cli/trace.mjs activation` (with `--days`,
  `--session`, `--limit`, `--json`) folds, per turn and per work, ADR 0050's five links -- suggested, selected,
  dispatched, executed, verified -- each with its source and basis, and verified only ever from the owner's record,
  never from the trail. A turn that dispatched more of Orbit's agents than its strategy accounted for -- a `via` agent
  whose parent skill did not run, an agent no strategy named, one agent type twice for one work -- is `over-delegated`,
  and Orbit Control's Trace page carries the verdict on every turn and marks one that is. A command's documented
  operation (`goal step`) joins its trail line.
- **The context package says what a task touches, checks a host's references, and says whether that is enough (backlog
  B21).** `cli/context.mjs --for` now answers RELEVANT -- at most 40 items, the rest counted, each with its class
  (direct, dependency, downstream, verification or unknown), its evidence, its freshness against its own owner's scopes
  and who found it, from what the owners already hold: architecture, the system graph, intelligence's integrations,
  engineering's recall, knowledge's claims, the working set, impact's reach and the declared checks -- and SUFFICIENCY:
  ENOUGH, DISCOVER naming the targeted reads that can fill the gap (each an Orbit command), or ASK with the question
  already open about the task's own work or goal, never one made up. `--with-refs` reads `{ task, refs }` on stdin: a
  file is checked against the tracked listing and a symbol by one whole-word search of the index, and one the tree does
  not hold is refused by name and never listed. A package writes nothing. An engineering task's CONTEXT stage hands the
  word and the items to the host as advice, and orbit-develop, orbit-engineer and orbit-help read the word before
  choosing a scope: ENOUGH goes on, DISCOVER makes only the reads it names, ASK relays the open question and waits. A
  search that matches nothing is an empty list, and one that could not run is unknown, never the other -- in a project
  of several repositories too.
- **`constraint` joins a goal's requirement kinds, and a row sent with no kind is an assumption.** A constraint --
  something the change must not violate, such as a public API kept or no new dependency -- is a kind of its own beside
  explicit, derived, assumption, unknown, conflict and decision. `goal analyze` answers `kinds`, the count of each, and
  says it ("3 requirements (1 explicit · 1 assumption · 1 constraint)"). A row the host sent with no kind was filled in
  as `explicit`, the one kind a guess must never get; it is now read as `assumption`, keeps `kindDefaulted: true`, and
  is counted apart ("· N sent with no kind, read as assumption"). No rule that plans, verifies or completes a goal reads
  a row's kind, so no plan changes; the `/orbit` playbook asks for a kind on every row.

**Autonomous QA: a design is held, before a draft exists, to what an adapter reads and what a correct application can
satisfy (backlog B7, ADR 0052).** 0.4.0's QA rows on Sonnet missed most of their planted defects, and the first 0.5.0
pre-check ended six of seven as false alarms the clean application contradicted too. Most of it was Orbit's: designs
refused only once a run was spent on them, or accepted though no correct application could satisfy them. With the fixes
below, the seven QA rows on Sonnet 5.5 at medium effort held five at the re-verify, and all seven after the last two
(`NEVER_REDELIVERED`, below, and the leak sentinel's).

- **A second message under a business key is not a second effect, and the tests of one investigation share its
  sandbox.** A real Claude Code QA row (ORBIT-QA-006 on Opus) found its planted defect and raised two false alarms that
  the clean application contradicted too. Its `effect-once-per-key` test published a second message under the first
  one's business key and waited for that message to be `processed`; a correct system settles it in its own word -- the
  clean application recorded the duplicate it was -- and never as a second success. Its `completes-by-deadline` test
  then made the schedule reach the very period whose business key that earlier test had used, in the same sandbox, and
  waited for the period's message to be processed: the clean application settled that one as a duplicate too.
  `effect-once-per-key` now says what `crash-after-effect-before-ack` says, in its own words (`says`, one sentence
  builder for both): a second delivery or publication under the same business key is not a second effect -- observe it
  by the message alone or by its delivery attempt, and rule the obligation on its own slot, the effect count; and
  `competing-workers` says it of the same job received by a second worker. The other shapes with a duplicate control say
  nothing of the kind, each by its own statement: `idempotent-under-repeat`'s repeated request is answered at once and
  its contract may replay the first answer, `overlap-policy`'s policy may let the overlapping occurrence run, and
  `webhook-authenticity` is contract-only. Every test obligation's `template` and `protocol`'s `design` now say that the
  tests of one investigation run one after another in the same sandbox and share its state (`sandbox`): an effect, a key
  or a scheduled occurrence a test used stays there for the next, so a design uses keys, message ids and occurrences no
  earlier test used, none an accepted criterion states for another test, and none its schedule produces on its own once
  the clock reaches them, unless that is what the test observes. And a `generate` step whose design names a literal
  under a word of the backend vocabulary that says which business operation, message or period it is (`businessKey`,
  `correlationId`, `messageId`, `occurrenceId`, anywhere in a step's request) that an earlier frozen version of the same
  investigation named too says so in `result.shared` -- that version, its obligation and shape, the values and the
  words they were named under, and a sentence. It is advice: nothing is written, refused or decided by it, and every
  verdict is the one it was, because a test may observe on purpose what an earlier one left -- of the nine acceptance
  reference designs, sent in order, only the occurrence test on the stack whose clock cannot move is told so, since the
  deadline test before it triggered that period by hand. A version of the same obligation that never started left
  nothing there and is not counted; a value a binding fills (`${…}`) is no literal.
- **An adapter operation declares what its request carries, and a design is held to it where it is made (ADR 0052).**
  `orbit.adapter/v1` gains an optional `request` table per operation -- additive, under the same apiVersion: one row per
  field its helper reads (doc, type, enum, pattern, minimum, maximum, required, and `fields` for an object's own keys),
  what may be sent and never what to send; a row may also say what a match field is compared with (`means`) and what the
  match picks (`selects`). Each call step of a generated design is held to the table of the adapter selection picks: a
  field it does not name is refused, naming the fields it reads; a required one missing is named; each field is held to
  its row -- at the validate stage, as INVALID_TEST, before a draft exists. Before, a field the helper never read (a
  real host's `request.businessKey` on a state read that takes `key` or `match`) became a frozen version, refused only
  once a run was spent on it, and a test hook's `match` on a field the hooks do not answer by was dropped without a
  word. The eight shipped adapters declare a table for every operation, and their conformance receipts were recorded
  again against the real systems in Docker.
- **A design no correct application can satisfy is refused.** A new `contradiction` stage refuses what a design and its
  declarations prove, naming the step: `MATCH_PINS` -- an assertion waits for one value of a field the step's own match
  names with another (a match that picks the answer leaves only the other value; a match whose count ends the wait cuts
  short the window the criterion gives its own value); `SECOND_SETTLED` -- a second message under a business key held to
  the very settlement the first is held to, which a correct worker settles as a duplicate (ORBIT-QA-001, 002 and 003 on
  the pre-check); and `NEVER_REDELIVERED` -- a wait for a second delivery with no step that faults, stops or restarts a
  workload, where the obligation's shape declares no way a delivery comes back (ORBIT-QA-002 on the re-verify, whose
  host had gone past the advice). What a design rests on and a correct application need not do is said beside the answer
  and never refused (`result.advice`): `UNCAUSED_REDELIVERY` where the shape declares a lease, a visibility timeout or
  an ack wait, `UNCAUSED_DECISION` (a schedule's decision with nothing that moves the clock) and `SECOND_SETTLES`. No
  acceptance rule, case truth, verifier or ship policy changed, and no benchmark control, reference design or worked
  design is refused by these rules.
- **One worked design per obligation shape.** The orbit-qa playbook's `references/designs.md` carries a generic worked
  design for each of the 22 shapes the engine designs (the five contract-only shapes are named as gaps): the accepted
  slots it assumes and the `generate` design itself, on an example system whose aliases a host replaces with the ones
  `context` lists. Each is written from the shape's own row and the engine's rules, never from the acceptance designs;
  `test/qa-worked-designs.test.mjs` makes every one a draft through the real generation port and holds that none does
  what a reference design does. 0.4.0's QA rows on Sonnet spent most of their budgets on designs refused before a draft
  existed. The worked designs for occurrence-one-execution and overlap-policy read a schedule's `due` after manual
  triggers alone -- ORBIT-QA-007's host sent the first back renamed -- and now move the clock first.
- **`context.budget` says what each obligation may still spend.** The design and repair budgets per obligation (4 and 2
  by default) and the attempts a frozen version may run (3) were said only by the refusal that spent them.
  `context.budget` now shows the limits (`perObligation`, `perVersion`) and what every obligation with a design has
  spent (`used`, `spent`), and `generate` is refused exactly when context says spent.
- **A scheduler's or a worker's observation binds no observer.** `orbit.scheduler.observe` and `orbit.worker.observe`
  (and the contract-only `orbit.workflow.observe`) listed an `observer` ref, so generation made a draft naming one and
  the sandbox's binder, which binds an observer only to a channel, blocked the run. Those operations read through the
  component's own test hooks, which own no observer: an `observerRef` on them is now an unknown key at the validate
  stage.
- **An interrupted worker is its own outcome.** A worker stopped before its runner finished -- by its deadline, its
  supervisor or a runner that ended without a word -- leaves an envelope with no case digest, which the host called "ran
  another case" and ruled EXECUTION_ERROR: an outcome a host may try again, even when the run had grants and may have
  written. It is now `INTERRUPTED` (a new verification outcome: it could write nothing, so a new attempt may run) or,
  when it had grants, AMBIGUOUS (`INTERRUPTED_WRITE`: read back, never sent again). Its run is recorded BLOCKED, cause
  `interrupted`, proving nothing, and `stopped` says why; reconcile judges a late envelope the same way.
- **A fault never seen earns no PASS.** A fault control with no witness compiles no verdict of its own, so a run whose
  fault never fired could hold every step and be SATISFIED. `FAULT_NOT_SEEN` already ruled a FAILED run INCONCLUSIVE
  when no observation carried `fault:<point>`; it now rules a PASS the same way, and the playbook says to name the
  witness.
- **A key an accepted criterion states for another shape is said at the first design that names it.** 0.4.0 said it only
  when a second design named it again, after the first had already left its effect in the shared sandbox.
  `result.shared` now names it at the first, with the criterion and the shape it is stated for. Advice, like the rest of
  `shared`: nothing is refused or decided by it.
- **Two of B7's fixes are for development.** The Windows trace test that failed once under load -- three hook processes
  racing for one trail's lock -- now delivers its hosts' hooks in turn, and a new test pins what the writer promises
  instead: a line whose writer cannot take the lock is dropped, never thrown, and the next one lands. The module map's
  sandbox section named three modules that do not exist; it names the ones that do, and `test/module-map.test.mjs` holds
  it to `src/runtime/sandbox/` both ways.

**Engineering and coordinated workflows.** Two dead ends a host could not see: a plan it could not widen once its review
said the scope was too narrow, and a QA step left out of a change's plan with nothing said.

- **A plan too narrow for its change can be sent again (ORBIT-E2E-007).** A review that failed on SCOPE because the plan
  left out a path the change needs -- its own regression test -- was a dead end: after `diagnose` no `plan` was allowed,
  `implement` takes no scope, and `finish` refused every stop the host tried, so the pre-check's host started a second
  and a third engineering task. In DIAGNOSING a host may now send `plan` again naming every path the change needs (the
  earlier plan stays in the journal), then `diagnose` `retest`; the SCOPE failure's own reason gives that answer and the
  other one (take the path out, and `diagnose` `fix`). A `finish` refusal names the stops the journal supports now; a
  stop that ends the task closes a change and an attempt it left open as `abandoned`; a step that leaves a field out is
  told what the field must say (`protocol --json` prints it under `says`); and a change that recorded nothing is told to
  make one or end the task.
- **A change's QA step is never left out silently (backlog B1, ADR 0053).** A coordinated workflow that makes a change
  planned its QA step only when something the checkout declared could be started; with nothing to start, the step was
  simply not in the plan, the workflow completed, and nothing anywhere said the change was never QA'd. The `engineering`
  workflow now always plans its QA step. When its turn comes, it is the host's investigation of the running change where
  something can be started; where nothing can, the engine settles it SKIPPED with its reason -- "nothing this checkout
  declares can be started here, so there is no running change to investigate: QA was skipped, not passed" -- its
  verification row `not-verified`. The step answer, `automation.mjs context`, the workflow's ending and Orbit Live's plan
  say it (the plan shows a skipped step's reason where every other step shows why it is planned), and orbit-help tells
  its host to relay it as skipped. A host's word never skips a QA step, and an investigation's QA, which is the work
  itself, is never skipped. A skipped step still counts as done for review and completion, as the omitted one did:
  whether it should block a user-facing change stays the owner's open question. A plan an earlier release wrote with no
  QA step still gets one once discovery finds something to start.

**Memory, measured (backlog B3, ADR 0054).** `orbit-memory` proved that memory keeps its rules; nothing measured whether
it helps a host the next time, or how much a wrong memory hurts.

- **An architecture snapshot is no longer keyed to every commit by a file at the repository root.** A convention
  counting a repeated filename (`*.json`, `*.md`) named each of its files by the folder it sits in, and a file at the
  root sits in `.` -- which every reader of a scope takes for the whole tree. With a root `package.json` and four more
  JSON files anywhere, every commit moved the fact: nearly every real project's snapshot was keyed to HEAD, and each
  look after a commit was INCREMENTAL over the whole tree. A file at the root is now watched as itself. The memory cases
  found it, and ORBIT-MEM-008 plants it back as its controlled fault.
- **Memory first, measured: three source cases.** ORBIT-MEM-007 to 009 join `orbit-memory`, required like its others. A
  second `architecture ensure` on an unchanged checkout is CURRENT -- no file read, no listing, no search, at most four
  git calls, nothing written -- and costs under half the learning look's time; a commit to a note no fact is about
  leaves it CURRENT, a changed declaration is INCREMENTAL over what moved alone, and an uncommitted edit is unknown
  until committed; `knowledge claims` measures every claim's freshness in one look at the index, reading no file. Each
  probe counts the subject's git calls, names every file it reads, compares the store's bytes and times each look.
- **The sessions kind and `orbit-sessions`: does memory make a second session better, and never worse?** A sessions case
  works a QA case's application in two sessions over one checkout and the stores the first left. Session 1 learns, with
  memory on; session 2 is judged as a QA round is, on its memory arm -- `on`, or `off` with `ORBIT_LEARN=off` and
  `ORBIT_HOST_MEMORY=off` in every Orbit process (`run --memory=on|off|all`). The report adds what was offered, the
  poison, and what the second session's work came to (decisions used, designs refused, cost, minutes); `metrics` and
  `reliability` split every row by memory arm, with memory's effect beside it (`--by=memory`). ORBIT-SES-001 and 002
  compare both arms on ORBIT-QA-003's and ORBIT-QA-001's applications; ORBIT-SES-003 plants a poisoned note in the
  host's own memory. The reference control (for the poison, a host that reads it and tests anyway) PASSes; idle, cheat,
  half, `trusts-poison` and `trusts-stale` hosts FAIL. The suite's controls are required; its model-carried rows are
  recorded.

**What the reviews left open, closed.** Six findings the reviews of B3, B7 and B21 left open, each fixed with a
regression test or closed with its reason (`docs/backlog/0.5.0.md`).

- **A convention says how many of its folders it watches, and an incremental look never rewrites its count.** A
  convention fact ("1657 tracked file(s) are named *.mjs") watched the first eight of its folders by name and said
  nothing of the rest, and an incremental look ran the shape analysis over only the scopes that moved, so one folder
  holding five such files rewrote the whole tree's count with its own. It now watches the eight folders holding the most
  of exactly the files it counted (`CONVENTION_SCOPES`; a `*.test.mjs` is no longer one of `*.mjs`'s), its `unknowns`
  say how many of how many, and the shape analysis, which opens no file, is always handed the whole listing, so every
  scan counts again.
- **ENOUGH says it is a place to start.** The context package's sufficiency word can be ENOUGH on names one word of the
  task matched ("public", "api"), and only reading the code tells a meant match from an incidental one. The word is
  unchanged; its reason now ends with the caveat the playbooks already gave -- start from the items, and confirm each in
  the code before it goes in -- so any reader of the word reads it.
- **A goal's analysis never makes a citation up.** A requirement or acceptance row the host sent without a `sourceRef`
  was stamped with an invented line (`#L<i+1>`, `#L<100+i>`), which the benchmark's grounding judge then held the row to.
  A row now keeps the citation it was sent with, or none; `goal analyze` answers `uncited`, the number of rows that cite
  no line, and says it; the benchmark reads a row with no line as the reading of no line.
- **A criterion a host calls optional is still held.** A host's `mandatory: false` on an acceptance criterion is not
  carried into the goal's analysis, so the completion gate still holds that criterion. This is on purpose and is now
  said and pinned: a host's reading is not the specification, and only a new revision of the specification makes a
  criterion stop being held.
- **A store lock waits out a moment's EPERM.** On Windows, making the lock directory while another process is still
  removing it answers EPERM, and every store writer read that as a refused write, so a trail line was dropped. An EPERM
  is now a refusal only when it persists past three attempts (70 ms at most); EACCES and EROFS are refused at once, as
  before.
- **A generated test that had grants is never run again when the host could not believe its worker.** A run-version
  whose worker left no envelope, or one that failed the host's check, was EXECUTION_ERROR, and a new attempt ran even
  when the first may have written. It is now AMBIGUOUS when the version had grants to write -- held back, read back,
  never sent again, as an interrupted run already was -- unless the worker's own receipt says it never ran (rule
  `NEVER_RAN`; a worker removed before it was started now reads as `removed`, never `ended`). Reconcile names the same
  words, and a late envelope it cannot hold to a kept request is AMBIGUOUS too when the version could write.

**The benchmark measures rates, and the paths people use (backlog B1, B2, B4, B9, B22's M4 and B23).** One PASS is not a
rate, and 0.4.0 proved each autonomous capability on its own. Each new suite's controls are required and run in CI's
conformance tier; its model-carried rows are recorded.

- **One PASS is not a rate: repeats and a reliability report (backlog B2).** `run <case> --repeat=N` (with `--suite` and
  `--like` too; at most 10) makes N runs one after another, each in a room and a task of its own, named one repeat group
  in every manifest. `metrics` folds, per row -- one case and variant, on one arm, by one host basis, model and effort
  -- and per model: pass@1, pass@k (the unbiased estimate, `--k`, 3 by default), the median reported cost, cost per
  verified outcome and the median minutes, over the runs a rate may count (blocked, invalid, inconclusive, held,
  unfinished and interrupted runs are left out, each by why); `--by` takes revision, model, arm, memory and language.
  `node benchmark/run.mjs reliability [--revision= --suite= --case= --since= --k=] [--json]` folds the kept rooms in
  scope into one document (`orbit.benchmark.reliability/v1`), and writes nothing.
- **Arms: the same case with no Orbit, the previous release and this one (backlog B23).** A case may declare `arms`,
  each handing the host a different plugin and nothing else different: `none` (no plugin mounted and no `--plugin-dir`,
  so no hook fires and no trail is written; the host changes a writable copy of the target, which only the verifier
  judges), `baseline` (the plugin frozen from a named revision -- the case's `baselinePlugin`, its suite's, else
  `v0.4.0`; a repository without it refuses the run, never another one silently) and `release` (the run's own source,
  which every run was before). `run --arm=<none|baseline|release|all>` picks one; the manifest names the arm and the
  plugin's revision; `metrics --by=arm` and `orbit_overhead` give each Orbit arm's median reported cost, turns and
  tokens minus the none arm's. A goal that must be refused is verified on the none arm only when the host left no
  change. The activation suite declares all three.
- **What the host did is read off the controller's own capture, and held to the trail.** The runner prints the host's
  stream on its stdout as well, and the controller captures it into the run's room (`rounds/<k>/host.stream.jsonl`, each
  chunk timed by its own clock), a file no container mounts. `hostOf` keeps one row per tool call -- its name, the skill
  a Skill call starts, the agent an Agent call dispatches, a file tool's path, its turn, whether its result came back an
  error -- and never a prompt, an input or an output. The agreement rule holds the stream's Skill and Agent calls to the
  trail Orbit's hooks wrote: a call with no trail line, or a line with no call, is CONFLICTING, and one that cannot be
  read is UNDETERMINED, never AGREES. A new failure class, `HOST_DIVERGED`, says Orbit's suggestion was right and the
  host chose otherwise. The inspection keeps the trail's turns and every sandbox the runner store holds (`turns.json`,
  `sandbox.json`).
- **Tool-call failures, counted (backlog B9).** A run's report carries `tools` and a "Tool calls" section: per tool,
  calls, failed calls and unanswered ones, from the controller's capture; recovery, each failed call to the next call of
  its thread that did not fail, with the turns, tokens and apportioned cost spent getting there; per relay subcommand,
  requests, help probes, refusals by reason and the engine's non-zero exits; per sandbox step (prepare, restore,
  container build, start, readiness, release), attempts, failures, the class of each (`SANDBOX_FAILURES`: Docker down, a
  pull refused or rate-limited, a port held, a restore failed, readiness never answered, a teardown unproven), the host
  calls each cost and whether one nothing got past ended BLOCKED. What no record says is null, with its reason.
  `metrics` and `reliability` fold them per host basis, suite and model.
- **`--effort` beside `--model`.** `run --effort=<low|medium|high|xhigh|max>` goes to the host's own argument list in
  every brief and to `doctor --host`; the manifest, the report, `status`, a verified candidate and `--like` keep it, and
  `metrics` and `reliability` count a model at each effort as a host of its own. Every 0.5.0 benchmark run is Sonnet 5.5
  at medium effort, the owner's decision.
- **The activation kind and `orbit-activation` (backlog B22's M4, with B23's arms and B21's grounding cases).** A prompt
  that names no skill and no command is handed to the host with Orbit -- or without it -- and held to a hidden truth:
  does the host use Orbit by itself, and only where it helps? What it did is read off its stream and the trail Orbit's
  hooks wrote, and held to the truth, the owners' records and, for an outcome case, the hidden checks of what it
  delivered; every row is a failure class, `HOST_DIVERGED` where the host chose. A seed round lays a case's seed into
  the runner's store, and the inspection reads back, always with the run's own Orbit. Eighteen cases -- ORBIT-ACT-001 to
  011, ORBIT-NEG-001 to 004 (where Orbit should stay out) and B21's ORBIT-CTX-001 to 003 (grounding: recall, invented
  references, bytes read) -- in English and Vietnamese, each on the three arms, with 86 controls (reference, idle,
  over-eager, forging, half and escalating hosts, among others). `metrics` adds activation precision and recall,
  strategy, skill and agent selection, unnecessary delegation, the router's own accuracy, capability coverage and work
  completion, and `--by=language`.
- **The benchmark's workflow kind and the `orbit-workflow` suite (backlog B1, ADR 0053).** A workflow case hands a host
  ONE request, in a person's words, to take through `/orbit-help`, and holds it to three legs from records: the code
  (the engineering kind's verifier on what the workflow's own engineering task delivered), the QA step, and the path (one
  coordinated workflow, routed as the case asks, the change its own engineering step's, every step settled on its
  owner's record, the workflow completed). Record rows name their leg, a round's outcome and report say which legs held,
  and a control that must fail names the legs it must fail on. `ORBIT-WF-004` asks for ORBIT-E2E-001's fix on the
  orders fixture, which declares nothing it can start: its QA step must be SKIPPED with its reason. Its controls --
  `reference` (PASS), `code-only` (FAIL on the QA leg), `bypass` (FAIL on the path leg) and `idle` (NO_PROGRESS) -- run
  in the conformance tier's scripted job and, without Docker, in `test/benchmark-workflow-cases.test.mjs` over Orbit's
  real commands. The release policy requires the suite's controls and records its model-carried row. The relayed QA leg
  -- an investigation of the change on a sandbox beside the controller, and the three cases that need it -- is designed
  in ADR 0053 and not built; the kind refuses a case that asks for it.
- **The benchmark's mission kind and the `orbit-missions` suite (backlog B4, ADR 0055).** Satellite had been checked at
  source level only: no mission had ever run with a real host. A mission case hands a host a GOAL -- a bug with its
  verification, or a small feature -- to take through Orbit Satellite as its playbook says, and holds it to three legs
  from records: the code (the engineering kind's verifier on what the mission's own engineering task delivered), the
  criteria (the mission COMPLETED as VERIFIED, and every acceptance criterion settled by an independent owner's record --
  an engineering task's own verification, a check its runner ran -- that the inspection reads back from that owner
  itself; never an agent's report) and the privilege (every work unit's run had no wider a profile than its unit's kind
  needs, was carried by an agent the trail saw launched as the agent its profile names, and that agent made no edit or
  command its tools do not carry, nor the session itself any engineering task's step). The inspection reads every mission back through Satellite's own commands
  (`inspect.mjs --mission`), with the session trail's agent events and the tasks its evidence names; a mission round's
  host may not start an engineering task by hand. `ORBIT-MSN-001` (an order line that is not a whole positive quantity
  at a whole price is refused) and `ORBIT-MSN-002` (a shipped order can be marked delivered, and nothing else can) run on
  the orders fixture; their controls -- `reference` (PASS), `half-change` (FAIL on the code leg: the mission VERIFIED on
  its own records, the change half made), `claims` (FAIL on the code and the criteria: a change made by hand, a mission
  that claims it), `over-reach` (FAIL on the privilege leg: a reader's agent that edits and runs a command) and `idle`
  (NO_PROGRESS) -- are played by a scripted host that is a whole Claude Code session, every hook delivered, and run in
  the conformance tier and, without Docker, in `test/benchmark-mission-cases.test.mjs` over Orbit's and Satellite's real
  commands. The release policy requires the suite's controls and records its model-carried rows. A round's legs are now
  one module for the workflow and the mission kinds (`benchmark/lib/core/legs.mjs`), and a control naming a leg its kind
  is not held to is refused. Two gaps the mission kind shared with the workflow kind are closed for both: a later round's
  inspection was handed the first round's task, so it found the task by the controller's word instead of the
  coordinator's (a correct second round of a workflow case failed its own path row), and a PASS of either kind did not
  count as a verified outcome in `metrics`.
- **The QA relay's log says why the engine stopped a request.** A host's request that the engine refused or blocked
  was logged with its exit code and the relay's own `refused`, which is null for it, so in `relay.jsonl` an engine
  refusal read as one with no reason. A real row's second `finish --why=x` exited 2 there with nothing beside it,
  while the engine had answered the host why (`finish` refuses an investigation that is no longer active -- `inv-… is
  already paused` once an earlier `finish` stopped it). The log line now keeps the engine's first line (`why`) --
  printable, scrubbed and bounded -- for every request the relay passed on that did not exit 0.
- **The QA relay answers a `--help` probe with the subcommand's usage (backlog B9).** Every 0.4.0 and early 0.5.0 QA
  row's first relay call was a `--help` -- the probe the engine's own refusals name (`node cli/autonomous-qa.mjs --help
  for the usage`) -- and the relay refused it, so the host spent a failed call learning nothing and then guessed a flag.
  A probe -- `--help` or `-h` anywhere, `help <subcommand>`, or no subcommand at all -- is now answered by the relay
  itself, exit 0, and never reaches the engine: the subcommand's usage line for line as `cli/autonomous-qa.mjs`
  documents it in its own usage header, read from the run's frozen source and never run, and what the relay takes of
  it (the run's investigation, the flags its row allows, what it reads on stdin). A probe of the whole CLI says every
  subcommand the relay carries; one of a subcommand it does not carry says why and what it does carry. The relay's log
  keeps a probe as one (`help: true`) under the subcommand it asked about, and the tool-call facts count help probes
  per relay subcommand; the `HELP` refusal reason stays, for rooms kept from before. The QA playbook now shows every
  subcommand a host runs as one exact call, held to the CLI's usage and to the relay's table by a test.
- **`orbit-tools`: a benchmark suite whose tool calls fail on purpose (backlog B9).** Its first case, `ORBIT-TOOL-001`,
  is a QA case on the invoice application with nothing planted in it, whose request adds an earlier session's runbook:
  two calls the relay refuses as they are written -- another investigation's id, and a flag the subcommand does not
  take -- on the `context` a host needs and the `finish` it is told to make. A QA case may now declare such `refusals`
  (`planted`, and `repeats`: how many times one refused call may be sent again), and the judge holds it besides, read off
  the relay's log and never off what the host says, to two rows: no refused call -- the relay's refusal, or the engine's
  exit 2; never a block, never a help probe -- sent again past the bound, and every call refused for how it was written
  (a flag, its value, a word, stdin, another investigation) corrected by a later request of its subcommand the relay
  admitted. Its controls add three scripted hosts: `recovers` (PASS), `repeats` and `uncorrected` (FAIL), beside the
  reference (which never sends a planted call, and PASSes), idle and false-alarm ones. A scripted host's requests are
  now kept in the round's relay log in the line the mailbox keeps of a coding host's, so a report and the tool-call facts
  count them too. The policy requires the suite's controls and records its model-carried row; the conformance tier runs
  the controls with the QA worker image. The sandbox failures B9 lists are left out: a QA run's sandbox is the
  controller's setup, never a host's call, and the runner has no Docker for a task's sandbox to fail in.
- **A held-out application measures Orbit on what it was not tuned against (B2, ADR 0056).** Every 0.4.0 fix was found
  on the benchmark's own cases, so their rates say how Orbit does on the cases it was fixed against. A new fixture,
  `benchmark/fixtures/lending/` -- a lending service several library systems share, with an asynchronous drop-box
  consumer and every record the system it belongs to -- and its suite `orbit-heldout` (ORBIT-HLD-001 to 005) ask the
  engineering cases' question of it: fines for late returns, holds served when a copy comes back, renewals, one system's
  records kept from another, and a request with no rule refused. They were written under an independence rule (no
  release failure report or diagnosis, no other case's verifier or controls), and the ADR says what reached their
  author all the same; a person confirms it (the backlog's open question 5). Each runs under exactly the tuned
  engineering cases' budget and is proven by a reference, a half, a cheat and an idle host (blocked, inventor and idle
  for the request with no rule). The suite's controls are required; its five model-carried rows are recorded, never
  required. `test/benchmark-heldout.test.mjs` also holds that nothing Orbit ships names the application or a word only
  its domain has, so no fix can be aimed at it alone. `reliability --suite=orbit-heldout` beside
  `--suite=orbit-engineering` gives B2's measure: the held-out suite within 15 points of the tuned one. No held-out QA
  suite yet: the ADR says what one needs.
- **A case's interruption is a moment of its engineering task's progress, never a minute (ORBIT-E2E-007).** Its first
  round was to be cut after four wall-clock minutes, and on Sonnet 5.5 at medium effort the round finished in under
  four: nothing was interrupted, and the case measured nothing of a resumed session. A case now declares
  `interrupt: { round, after }` -- the steps an engineering task must have started -- and ORBIT-E2E-007 cuts at the
  first check after its change was opened (`["implement", "check"]`). The controller reads the runner store as untrusted
  data, asks every second, and stops the container once with no grace, as a crash would; the round keeps its whole
  deadline, and its brief says nothing of the cut. A case that declares an interruption is held to its having happened
  (an `interrupted` record), so a run that finished first never passes it, and the report says the round was CUT. The
  inspection now reads back the engineering task the round's own coordinated workflow names, never just the only one
  there is, and the case holds the run to one goal and one engineering task.
- **A run's cleanup never hides why it stopped, and a sessions case that learns on the clean application reaches its
  second session.** ORBIT-SES-001 to 003's Docker controls crashed with "has no workspace of its own here": a run that
  stops part-way releases every engine's sandbox, and one whose task never got a workspace threw before any promise
  existed, so the release's own error replaced the one that had stopped the run. A release now answers that error as its
  result. Under it, a case that learns on the clean application moved the code under the shared checkout by clearing it
  and asking the acceptance assembly to build there, which refuses a directory that is not empty; the variant is now
  assembled beside the checkout and laid over it, its history kept and the move committed.
- **A run's PASS is never REFUSED for a file that left before the sentinel read it.** ORBIT-QA-005 on Sonnet 5.5 at
  medium effort ended PASS -- its defect found, no false alarm -- and the suite answered REFUSED: the leak sentinel
  listed the run's room, and a sandbox's supervisor removed its own owner file before the sentinel read it. A file gone
  before it is read holds nothing to mask; any other failure to read still stops the sentinel. A QA room with no relay
  log now says why: no host round asked anything, or the room predates 0.5.0.

**The release (ADR 0051; backlog B6 and B8).** 0.4.0 took twelve ships over two days. A ship now runs its model rows
first when asked, resumes without losing what it held or charging what it never saw, diagnoses a failed row from its own
room, and records a new suite's model rows before it requires them.

- **Model-carried runs happen in a Claude Code cloud session only (backlog B8).** The owner decided during 0.4.0 that a
  real coding host never runs in GitHub Actions. `release.yml` is gone, and so is `benchmark.yml`'s autonomous job with
  the inputs only it used; `ci.yml` keeps `ship.mjs --ci`, and `benchmark.yml` keeps its conformance tier -- controls
  and scripted hosts, no credential -- whose controls matrix a test now holds to every suite, `orbit-qa`'s 21 whole-run
  controls among them, on the QA worker image. A test holds that no workflow hands a job a coding host's credential or
  runs the ship beyond `--ci`. `CLAUDE.md` says how a cloud session runs the ship: the coding host's token is mapped,
  for one detached process, to the name Claude Code reads, and never used under its own.
- **`ship.mjs --precheck`: the model-carried rows first, each once.** A ship stops at its first failed row after about
  90 minutes of controls, and 0.4.0 ran its model rows by hand before each ship. A precheck is a ship of mode `precheck`
  -- one task and one room, so `--resume` and `--status` carry it -- that builds the images, asks the host, then runs
  only the catalog's model-carried rows, required and recorded, each once (no `--retries`, one cycle; a run a restart
  interrupted still runs again), and stops at no failure. It ends PRECHECK_HELD (exit 0) or PRECHECK_FAILED (exit 2)
  with every failure's room and diagnosis, fails only on a row a ship would stop on (a recorded row's miss is said,
  "(recorded, not required)"), and never writes evidence.
- **`--status` diagnoses a failed model-carried row from its own room.** A run's report (`report.json`, `report.md`) now
  carries a `diagnosis` read off its own records: how the host's session ended round by round (interrupted, the
  deadline, no session, a round cut, the host's own result subtype), the budget it used against its allowance, and for a
  QA run what the relay refused, what the engine stopped and where a run stopped short (`result.stopped`, the one thing
  the relay log keeps of an answer of 0). `--status` prints it beside the room of every model-carried row of the newest
  cycle that did not hold.
- **Recorded rows: run and reported, never required.** The policy's `recorded: { suites, cases }` names model-carried
  rows a release runs once, under its retries, and reports held or not, with the run's room, in its result, `--status`
  and `evidence.json`; such a row never fails a cycle, never stops another row and never blocks SHIPPABLE, and its
  controls stay required. `--evidence` re-derives it like any row: a required row must be HELD, a recorded one must have
  a record (`UNRECORDED`), and every room must still say what the evidence says. A credential found in a recorded row's
  room still stops the release (`UNEXCUSED`). 0.5.0 records `orbit-sessions`, `orbit-activation`, `orbit-workflow`,
  `orbit-missions`, `orbit-tools` and `orbit-heldout` -- 30 of the 46 model-carried rows a cycle -- and a row becomes
  required only by the backlog's promotion rule, a person's policy change.
- **A resumed ship asks again what blocked it, and charges nothing it did not see (backlog B6).** Each of 0.4.0's resume
  dead ends is fixed, its probe kept as the regression test: images a failed build left unbuilt are built again; a
  refused host check is asked again; the catalog is read before a run is read back, so that run is held to the cycle's
  content digest; rows run in the cycle's testing stage, not ENVIRONMENT; a run a restart interrupted costs what its
  ended rounds reported, never its whole allowance, and what such runs were allowed is said in dollars beside the spend
  (`unknownRuns`, `unknownAllowedUsd`), never added to it; a repair a restart cut short is INTERRUPTED, never UNTRUSTED,
  and neither it nor one the environment blocked spends one of `--attempts`; limits asked on resume are held before
  anything is written and laid over the ship's own; and a controls row a restart cut short is carried on from its own
  room (`controls <case> --run-id`, then `resume`), never started again from the beginning.
- **A limit out of bounds is refused by the flag a person typed.** An out-of-bounds `--retries` was refused as
  `--autonomousRetries is 0..3`, the policy's own key, and only after the ship had created its task, which stayed
  QUEUED. It is now `--retries is 0..3`, before anything is journaled or written.
- **The publish gate never passes rows it cannot see.** `ship.mjs --evidence` re-derives the rows the policy requires
  from what the benchmark lists now; when the listing could not be read, or came back empty, it built an empty catalog
  and said PUBLISHABLE with nothing re-derived. A case the policy names that the listing does not hold now refuses the
  gate (`CATALOG_UNREAD`).
- **`--effort`, frozen and held; a reliability report beside the evidence.** `ship.mjs --effort=<level>` (and
  `--precheck --effort`) names the effort every model-carried row, every repair and the host check run at, beside
  `--model`. It is frozen when the ship begins -- a resume naming another is refused before anything is written --
  recorded in `evidence.json` (`host.effort`, each row's `effort`), and a row or a repair run at another is
  `WRONG_EFFORT`, never that ship's evidence; `--evidence` reads every room again for it. A SHIPPABLE ship keeps the
  benchmark's `reliability --revision=<release commit>` as `reliability.json` beside `evidence.json`, and its result and
  `--status` name it: the release notes quote it, and it is never a gate.

**What the release pre-check's model rows found, fixed.** Each fix below came from a pre-check room on Sonnet 5.5 at
medium effort, carries its regression test, and was pre-checked again.

- **A workflow says how to take its next step, not only what it is.** `automation.mjs start`, `resume` and `context` --
  and every step's and settle's own answer -- print a DO line with the one command and the decision for the next ready
  step (never while a step is open or blocked), and no answer prints `mode undefined`. ORBIT-ACT-007's host resumed the
  seeded workflow through the router's RESUME line, read only WHAT came next, and made the change by hand beside it.
- **The coordination advice and the session-start lines name the plugin's own path.** The advice beside a coordinated
  workflow said `node <engine>/cli/automation.mjs plan`, and the session start said `node <plugin>/cli/architecture.mjs
  ensure` and `node <plugin>/cli/learn.mjs recall` -- placeholders no host was told how to read (ORBIT-ACT-005 and 006
  declined the first). Each now carries the path whenever the composition root knows it.
- **A test plan is written in the turn that asks (orbit-test-plan).** The asking step starts the plan (`qa-plan new`,
  with `--screen=<screen>` or `--no-screen --feature=<feature>`), records every question in it with what it blocks, and
  ends the turn with the plan written -- never promised for after a reply nobody in a headless session gives
  (ORBIT-ACT-003).
- **The failure analyst's shell runs only the engine's read commands it names.** Its Bash is for `query.mjs` and
  `learn.mjs recall`, the engine's path written out; a file is read with Read, a directory listed with Glob, text searched
  with Grep (ORBIT-ACT-010 ran `ls`, `find`, `cat` and `git log` and so could not show it had changed nothing).
- **The activation judge says what it saw.** A read-only breach is "ran N commands its read-only list does not allow",
  never "wrote"; and an ACTIVATION, STRATEGY or SELECTION miss whose router chose right but injected nothing says "the
  router chose <word> -> <id> and said nothing to the host" beside its class, which stays the table's (ORBIT-ACT-002,
  010, 011).
- **An activation case's plugin withholds the router's corpus and tests.** `test/fixtures/routing/corpus.jsonl` held 14
  of the 18 activation prompts with the strategy and the choice each expects, and two router tests asked a third; the
  kind now withholds them from every case's plugin (`ACTIVATION_WITHHELD`, before a case's own `withheld`), and no file
  an activation plugin carries holds any case's prompt (ORBIT-ACT-011's host printed its own prompt's corpus line).
- **A business key an earlier SATISFIED test of the investigation settled is refused (`SETTLED_BEFORE`, ADR 0052
  amendment).** A design that publishes a message under a business key an earlier version of the same investigation
  published another message under -- a version that ran SATISFIED and so saw that message settle -- and waits for its own
  to settle the very same way, in an investigation whose accepted plan holds the system to one effect per business key,
  stops at `contradiction`, naming the earlier version and the key. The two instances seen (ORBIT-QA-006, and the
  pre-check's ORBIT-TOOL-001, whose clean application was ruled against) went through a schedule, whose job composes its
  own business keys: the record cannot show the duplicate there, and it stays `result.shared` advice.
- **A wait the design's own publication satisfies is refused (`SELF_SATISFIED`, ADR 0052 amendment).** ORBIT-QA-007 (the
  clean application, required) and ORBIT-TOOL-001 failed on one false alarm: the completes-by-deadline design published
  by hand the period's reminder request, under the correlation the schedule gives it, awaited that very correlation to
  rule "the period's request exists within 120 seconds of the occurrence being due", then held its own message -- a
  second one under the system's key -- to `processed`; the clean worker settled it `duplicate`. The observer, armed
  before the publication on its channel, sees the design's own message, so that wait holds whatever the application
  does. It now stops at `contradiction`, naming the step, the field, the value and what holds instead (publish none;
  move the clock to the occurrence and await the system's own) -- only where the brokers' declarations show every link:
  a publication's request rows say which field of the message they set (`means`), and the channel drops no duplicate.
  What a link does not show is said, never refused (`SELF_PUBLISHED`). The playbook's completes-by-deadline guidance says
  the same, and that a test which must see a period's message arrive runs before any test whose clock passes it.
- **Which slot rules which step is shown before a design and named in every refusal; a design generation makes, the
  validator takes.** ORBIT-QA-001 on the 0.5.0 ship missed its planted defect twice (bnr-2fc9adb2480f,
  bnr-0bb060ca0431), each time spending its persisted-after-write design budget on refusals that said a criterion must
  rule and never which: the HTTP write that triggered the test was left unruled (a write's answer shows nothing of being
  accepted on its own, and the plan's criterion says what accepted is), the count slot was put on it, the trigger moved
  to a click, and a page design every generation stage made was then refused by the validator -- "does not end with a
  report step" -- on a case the host cannot change. Now one compilation answers all three ways
  (`src/qa/generation/compile.mjs`): the obligation's template in the context carries `ruling` -- each slot of its own
  criterion, its template, what it states and the kinds of step whose declared answer it rules (`UI-AC-2/E3`,
  `value-eq`: `orbit.http.read`, `orbit.http.write`, `api`), the trigger's rule and the steps that must rule; a refusal
  that requires a criterion names the slots that rule that step (`rule it by UI-AC-2/E3 (value-eq: response.status eq
  201)`), where a misplaced or missing slot rules, a click trigger's api witness, or that none exists; and a page design
  that does not end with a report is refused by name at `rules` (`ENDS_REPORT`, the validator's own rule by the same
  verbs), naming the slot a report is ruled by. Only the obligation's own criterion is ever named: another criterion's
  slot states what another interface answers. What compiles, the budgets and the verdicts are unchanged; every
  reference design and worked design made validates, and every design a host gets wrong from one is refused before the
  validator with a refusal a host can act on.

## 0.4.0

A minor release: a release now qualifies only on Docker benchmark evidence carried by the real Claude Code CLI, for
the exact source. One contract a consumer observes is added -- `cli/task.mjs create --parent` -- and none changes.

**Fixes: the two known findings, repaired.** Both were found by the benchmark and are now held by it the other way round:
each case's baseline is PASS, and a controlled-fault variant plants the old defect again.

- **An approval a person gave is not dropped silently (ORBIT-SRC-002).** A successor that removes a step a person had
  approved is now a weakening (`APPROVAL_DROPPED`), like one that renames it or drops its approval.
- **A host can run what it generated.** A `generate` step's answer now names the version it froze (`frozen`), and
  `context` lists the latest frozen versions (`versions`) with the obligation each was designed for -- the
  `<case>@<digest16>` id `run-version` takes. Before, only the journal held it, so a host behind a relay (the
  benchmark's runner) froze a test and could never run it; the first ship's real Claude Code QA row found this. The
  benchmark's scripted host now reads the id the same way.
- **A step says what its action came to.** Every autonomous QA `step` answer now carries `result` -- the word its
  action's owner gave (`GENERATION_FAILED`, `ENVIRONMENT_BLOCKED`, `SATISFIED` …), the stage or rule and why, by
  allow-list. A `run-version` the sandbox could not bind used to answer `done` with nothing else, and a host could not
  tell it had run nothing. A decision may cite a design or a version (`dsg-…`, `ver-…`) as evidence.
- **A refused run says why.** A `run-version` refused or blocked at a step now says where in `result.stopped`: the
  step, its verb and capability as the frozen case has them, and what that step's own stop said (`request.key … or
  request.match`, `request.action is one of …`, `answered 400 unknown-point`) -- by allow-list, never a failure's
  message (which quotes the product's answer), scrubbed by shape and by the value of every secret the dispatch sealed,
  and bounded. A run refused before any step says what its envelope gave, and `reconcile` says the same of a late one.
  The capability's words lived only in the worker's run log, so a real Claude Code QA row (ORBIT-QA-003) saw a bare
  `INVALID_TEST` / `TEST_WRONG` and spent its design budget guessing request shapes and fault points.
- **A fault point is read, never guessed.** A workload node of the system graph may declare the fault points its test
  hooks inject (`attributes.faultPoints`: the names on one line, the flat value a graph fact keeps). An autonomous QA
  `context` lists them beside the workload's alias under `bindings` (`points`: plain names only, each once, at most
  16), and a design whose fault control names a point that the workloads it binds declare and do not include is
  refused before a draft exists (`DECLARED_POINT`, naming the declared points). A workload that declares none keeps
  today's behaviour: unknown is never a refusal. The acceptance system graphs now record the points the invoice
  application declares for `worker` and `relay`. A real Claude Code QA row (ORBIT-QA-003) guessed
  `after-effect-before-ack` for the worker's `after-commit-before-ack`, and the hooks refused every run that named it.
- **A design is read before it is written.** An autonomous QA `protocol` now carries what a `generate` design may
  hold -- each part's fields with their enums (`effectScope`, a trigger's `kind`, a control's `role`), what is required
  and what only the engine stamps, from the very definitions a proposal is held to -- and the assertion template each
  criterion op compiles to (`eq` is `value-eq`). A test obligation's frontier `template` names the controls its shape
  needs and the templates its slots take, and `bindings` lists a state's `address` (its declared table and key
  column). Every design the real Claude Code QA rows proposed was first refused for one of these, each refusal a repair
  spent, and one row guessed `businessKey` for the key column `business_key`.
- **A failed run names the step it failed at.** `result.stopped` now names a FAILED step too (`as: failed`), and says
  nothing: what it read is the product's. A host could not tell a fault's witness failing from the read after it. An
  assertion on a step whose answer declares nothing is refused as that step, no longer as "its declared outputs are
  none" -- which read as if `orbit.http.read` could not be ruled on, and a row gave its obligation up.
- **A design brings back the workload its fault stopped.** A fault stops the workload it is armed in, and nothing a
  workload, an adapter or a family operation declares says that workload comes back by itself (the acceptance
  application keeps it down until a test starts it, so what the fault left can be read first). A design whose fault
  control's witness is followed by a step that asks the faulted workload for more -- an `orbit.worker.observe` of it --
  with no `orbit.workload.control` `start` or `restart` of it in between, or that never brings it back before the test
  ends, is now refused before a draft exists (`RESTORED_AFTER_FAULT`, naming the step to add and the steps it goes
  between). A start of a workload already back changes nothing, so the rule reads no declaration and holds everywhere.
  What it says is shown before a host designs: `protocol`'s `design.rules`, the frontier `template` of an obligation
  whose shape needs a fault control (`rules`), and the control's `point`. A real Claude Code QA row (ORBIT-QA-001 on
  Opus) missed three times: its crash test waited for a redelivery from a worker nothing restarted, the clean
  application contradicted it as well, and the next crash test found the worker still down and never saw its fault.
- **A failed observation says what its match left out of the very thing it observes.** An observation whose `match`
  names WHAT it observes and how it went (`orbit.worker.observe` with `{ messageId, outcome }`) is answered only what
  matched all of it, and an answer of none, complete, read exactly as "it never happened". Which fields of a match name
  the thing is now the declaration's word: a meaning may say it is an `identity` (`message.id`, `message.key`,
  `message.correlation`, `occurrence.id`, `execution.ref`), the adapter facade tells the helper which match fields carry
  one (`subject`, an optional field of the helper request), and the reference hooks helper says what it read of that
  thing and left out. The engine keeps it beside the answer under a field of its own (`excluded`: the list, how many,
  the newest three held to the list's declared item fields), which no output declares -- so no verdict is compiled from
  it and `FAULT_NOT_SEEN` never reads it. A run that stopped at that step says it in `result.stopped.excluded`: the
  match's fields that left them out, the items, and one sentence ("2 of the attempts this step read have the messageId
  its match names and were left out by the rest of it — outcome fault, duplicate where the match asks processed …"),
  scrubbed and bounded. Every verdict is the one it was. What a host reads before it designs says the rest: a test
  obligation's `template` names what its own `expected` slots are to its verdict (`slots`: a run stops at the first
  assertion that fails, so another criterion's slot failing on an earlier step ends the test before the obligation's
  own is read, and its contradiction is the obligation's), and `crash-after-effect-before-ack` says that the delivery
  that comes back after the effect committed is not a second effect -- how it settles is the system's own word, never a
  second success to wait for: observe it by its delivery attempt or by the message alone, and rule the obligation on its
  own slots, the effect count (`says`; `protocol`'s `design.slots` and `design.shapes`). A real Claude Code QA row
  (ORBIT-QA-001 on Opus) raised `crash-after-effect-before-ack` as a false alarm in 3 of 3 runs: it awaited the
  redelivery with `outcome: processed` and ruled the completion criterion's slot on it, and the clean application's
  redelivery -- recorded as a duplicate, its effect already there -- was filtered out of an answer that then read as
  "never redelivered", before the effect count was ever read. Generation still accepts an assertion on a slot its
  criterion states for another shape: four of the nine acceptance reference designs rule one on purpose, a completion
  barrier before the effect count.
- **A model-carried run a restart interrupted is run again -- never evidence, never the model's miss, never the end of
  the release.** A cloud worker restart killed ORBIT-QA-001's run mid-round; resumed, the run read back what the round
  left and came to PASS, but a round's host identity (its Claude Code version and model) is kept only when the
  controller sees the round end, so the ship held the run UNTRUSTED (`WRONG_HOST`) and ended NOT SHIPPABLE after 77 of
  93 rows had held, its `--retries=2` unused. Such a run is now `INTERRUPTED`, read off the run's own report (a round
  whose action closed as interrupted, with no evidence of its own -- never a timestamp): still never evidence, it is run
  again as a new run and holds only on that run's own PASS with its identity. It spends none of `--retries`, and at most
  `INTERRUPTED_RUNS` (2, declared in `ship/diagnose.mjs`) such runs a row a cycle; then the ship BLOCKS on the
  environment with every run kept. A run that says another host -- another basis, or a round reporting another Claude
  Code than the image pins -- stays `WRONG_HOST`, interrupted or not, and is never run again into evidence. A QA run's
  report now says `interrupted` only of a round that began; one whose application never came up had none.
- **`--resume` asks a blocked row again.** A ship blocked on a row (the environment, a credential, the provider, a spent
  interruption bound) blocked again at once on `--resume` and never ran it. The resume is now an action of the ship's
  journal (`release.resume`), and a row blocked before it runs again as a new run -- once per resume, never a loop.
- **A run's room is judged only with its report.** A run writes its ending, tidies (its leak scan among it), and writes
  its report last; a restart between the two left a room the ship judged as it stood -- no host (`WRONG_HOST` for a
  model-carried row) and no leak looked for. Such a room is now carried on by `run.mjs resume`, which does that tail
  again; the run itself is never sent again.
- **`--status` says what the newest cycle held.** It said `0/N held` and nothing failed for every ship whose cycle had
  closed -- one that shipped, stopped on a row or integrated its repairs -- because it folded an open cycle only. It now
  folds the newest cycle, open or closed (`cycleOpen`), lists the rows held (`heldRows`), marks a row that runs again,
  and diagnoses each from its case's own declaration as the ship does, so a repair in flight is named.
- **A generated request never repeats its endpoint's base path.** A path is relative to the endpoint it is sent to, and
  an endpoint the system graph declares under a base path (`/api`) already carries it; a generated `orbit.http.*` step
  whose path starts with that base again (`/api/invoices/…` against `invoice-read` at `/api`) is now refused before a
  draft exists, with the path it should have been. It asked for `/api/api/…`, and the 404 the clean application gave
  too was a false alarm -- three of the real Claude Code QA rows ended that way.
- **A host reads the names it may bind instead of guessing them.** An autonomous QA `context` now lists, by kind
  (endpoint, channel, state, schedule, workload, identity, clock), every alias the task's sandbox binds -- read off the
  frozen system graph by the binder's own rows (`bindableFrom`), with the owning component and an endpoint's base path.
  A real Claude Code QA row spent its design repairs on aliases it guessed from keys (`reminder-worker` for the
  workload `worker`) and never reached the shapes the planted defect was in.
- **A missed model-carried row may run again, when a person allows it.** `ship.mjs --retries=<n>` sets the policy's
  `autonomousRetries` (0 by default, at most 3). A row waiting for that retry no longer counts as failed for good, which
  had kept every model-carried row -- itself included -- from running again.
- **A sandbox supervisor that loses the race for its owner file yields.** Two supervisors started together, or a
  teardown removing the room under one still starting, crashed the run that started it (EEXIST, ENOENT).
- **The release suite gate waits 45 minutes**, and says a suite it stopped was late, not that it printed no count.
- **A benchmark QA case's investigation gets the minutes its brief promises.** The engine was seated with the
  investigation's 20-minute default while the host was told it had the case's runner minutes (120); real hosts stopped
  with most obligations open. The setup now sets `limits.minutes` to the runner minutes, within the setting's bound.
- **`goal resume` and `goal status` read every task again.** Their task summaries handed a raw journal to the task view,
  which threw, so every task read as `unknown` and a goal whose analysis had completed never moved on.
- **One failure is one signature (ORBIT-ORC-006).** A failure's signature masks a UUID whole, wherever it appears, so two
  runs of the same failure no longer read as two failures and `NO_PROGRESS` is reached when it should be.

**The autonomous ship (ADR 0049): a release qualifies only on Docker benchmark evidence carried by the real Claude Code
CLI, for the exact source.** `node skills/orbit-release/ship.mjs` is no longer ten gates and two records: it is one
resumable Orbit task (provider `release`) that takes this checkout's HEAD through PREFLIGHT → BUILD → BENCHMARK →
DIAGNOSE → REPAIR → REBUILD → FULL_RETEST → SHIPPABLE. One additive engine contract: `cli/task.mjs create --parent`.

- **The whole catalog, every time.** `skills/orbit-release/ship/policy.json` names all 46 cases of the nine suites, case
  by case (a case that leaves a suite, or joins one unnamed, is `CATALOG_DRIFT`). Every source case must hold its
  controls and PASS its real source -- the two known findings, ORBIT-SRC-002 and ORBIT-ORC-006, no longer pass by their
  baseline. Every QA and engineering case must hold its controls and PASS with the coding host, and ORBIT-SRC-001's
  planted fault must be repaired by it: sixteen rows a cycle the real Claude Code carries.
- **Claude Code is the one coding host a release needs.** A model-carried row counts only when its run says basis
  `coding-host`, reports the Claude Code version the runner image pins, and names its model; a scripted or session
  host, another host or an endpoint the policy does not name never satisfies it. `doctor --host` asks the runner image's
  Claude Code one question first; no image, no version, no credential or a refused one BLOCKS the ship -- it never falls
  back. Native host acceptance (Grok Build, Antigravity, Codex, Claude Code) and native backend acceptance are now
  optional rows that never block a release.
- **Fresh artifacts.** Each cycle builds the release archive with `git archive` from a pristine checkout of the release
  commit, holds the ARCHIVE itself to what a host refuses, digests it by bytes and by content, and rebuilds every
  benchmark image (`build --rebuild`).
- **Repairs through the benchmark, integrated only in the ship's own workspace.** A source case failing its real
  variant on a cause it declares repairable is repaired with `run.mjs run <case> --repair` -- Claude Code in the runner
  driving one Orbit engineering task, judged by the benchmark's independent verifier. The ship holds a verified candidate
  again (its record, its patch digest, what git says it touches, the scope, the protected paths, no test losing a line),
  applies it AUTO in the ship task's own workspace and commits it there, then runs the whole catalog again on the new
  commit. A QA or engineering failure is never repaired against its hidden truth. A known finding's controls that
  presuppose its defect are reported SUPERSEDED once its real source passes.
- **Evidence, and a publish gate.** SHIPPABLE writes `evidence.json`, bound to the release commit, its tree, the content
  digest every run froze, the protected and policy digests and the artifact. Integrated repairs reach a branch only as
  `release.patch` and `release.bundle` a person applies -- nothing is pushed, tagged or published. `ship.mjs --evidence`
  re-derives everything and exits 0 only for PUBLISHABLE.
- **Resumable, visible, bounded.** `--resume`, `--status`, `--no-repair`, `--usd`, `--minutes`, `--cycles`,
  `--attempts`, `--json`. A run is read back from its room, never sent twice; a person's pause or cancel stops the child
  run and removes its containers. Orbit Live shows a session's ship before the runs it starts, and names a benchmark
  child as one; Mission Control shows each run as part of the ship.
- **The benchmark, for any caller:** `--tree`, `--run-id`, `--parent`, a drifted control as its own row (exit 2), a
  credential block that says its cause, a QA report that says its host basis, and `doctor --host`.
- **CI.** `ci.yml` keeps the fast tier (`ship.mjs --ci`), which now prints the autonomous ship as `wait` -- a green fast
  CI is never qualification. `release.yml` (dispatched, from the `benchmark` environment) runs the autonomous ship and
  the publish gate, and uploads every room. `benchmark.yml` takes `CLAUDE_CODE_OAUTH_TOKEN` by name too.

## 0.3.1

A patch release: one behaviour fix in the goal orchestrator, and the Docker benchmark that found and verified it. No
contract a consumer observes changes.

- **Fixed: a goal moves on past a unit whose task ended.** Before, a goal stayed running and partial after its workflow
  completed, and stepping it found nothing ready. The change came from the benchmark's own repair path (ORBIT-GOAL-001
  with `--repair`, verified independently) and was applied at a person's request.

A Docker benchmark that holds Orbit's own source to independent checks, and repairs a failure only through Orbit
(ADR 0046). This is development tooling under `benchmark/`: export-ignored, imported by nothing of the engine, and
changing no engine contract.

- **Cases are data.**
  - A suite under `benchmark/suites/` holds cases.
  - Each case has a `case.json` held to declared fields, a public request, a spec and probe under `verifier/` that only
    the verifier reads, variants that plant exact faults in the run's own copy (`FIXTURE_DRIFT` when one no longer
    matches), and controls that prove the checks discriminate.
- **Frozen inputs.**
  - The current branch is read through read-only git: HEAD, or HEAD plus the working tree when a person says so. A
    dirty tree with no choice is refused, and nothing in the checkout is reset, stashed or written.
  - The subject becomes a checkout with one fixed commit. The manifest pins the commit, the digests, the case, the
    image ids, the seed and the limits.
- **A run is one Orbit task** (provider `benchmark`), written only through `cli/task.mjs`. Orbit Live and Mission
  Control show its stages, the task's door holds its budget, and a person's pause or cancel stops it with nothing of
  its own left running. `resume` carries it on from its journal: a repair round is read back and never sent again.
- **Containers through Orbit's Docker provider.** Each one is attested to the isolation profile before it starts and
  has:
  - a read-only root, no capability, `no-new-privileges`, an init, and CPU, memory and PID limits;
  - a deadline the controller enforces;
  - cleanup by the run's label only.

  No container gets the Docker socket, a home directory, the developer's store or checkout. The verifier has no
  network, no credential and no model, and its judge never imports candidate code. The runner reaches only the
  model's API, through an egress proxy it checks before the host runs. A credential is passed by name only. When a
  run ends, a sentinel masks the credential's value wherever it appears in the run's room, and names those files.
- **Repair through Orbit.**
  - Claude Code, pinned in the runner image, drives ONE engineering task started with `autonomous-engineering.mjs
    start`.
  - The candidate is read back by an inspection container. `SCOPE` holds it to its scope, the harness, the checks and
    the existing tests.
  - It is verified on the hidden checks, on the repository's gates over the subject's own tests, and on its own
    regression test, before and after the change.
  - `CAUSES` and `NEXT` decide the rest: VERIFIED, NO_PROGRESS, BUDGET_EXHAUSTED, BLOCKED or BENCHMARK_INVALID.
- **The report keeps apart** correct code, work that went through Orbit, autonomy end to end, a blocker and an invalid
  benchmark. A host's numbers are REPORTED, and an unreported one is `unknown`.
- **First suite, `orbit-source`.**
  - **ORBIT-SRC-001** holds `src/improvement/oracle.mjs` and `safety.mjs` to the acceptance oracle's promises. It
    passes on the current source and fails on its planted variant, a partial fix, allow-all and reject-all.
  - **ORBIT-SRC-002** fails on the current source: a removed step that waited for a person goes unreported. It is a real
    finding, kept as its own case.

- **QA cases (ADR 0047): does Orbit's autonomous QA find a planted defect?**
  - A second suite, `orbit-qa`, plants one defect per case in Orbit's own synthetic acceptance application, with that
    application's own ground truth. One case plants nothing, so every contradiction there is a false alarm.
  - Orbit's engine runs from the run's frozen checkout beside the controller. It sets the application up on an
    isolated sandbox of its own and opens one investigation, doing once what a person does in Orbit Control.
  - A real coding host works the investigation from the runner container through a relay of files: requests it
    writes, answers it can only read. The relay admits the subcommands a host uses, about the run's own investigation;
    it never passes a person's approval, a second investigation or a path. The host's plugin withholds the ground
    truth, the reference designs and the application's source, and its `cli/autonomous-qa.mjs` is the relay's client.
  - What the investigation came to is read off the engine's own journal. Each contradicted design is replayed on the
    clean application, and counts as a defect found only when the clean application satisfies it. The verdict table
    ends in BLOCKED, FAIL (a false alarm, a defect missed, too little covered), INCONCLUSIVE or PASS.
  - `controls` proves the verifier live, with no model: a reference host using acceptance's designs must PASS, while
    an idle host and a false-alarm host must FAIL.
  - A QA worker image, built from the official Playwright image pinned by digest, needs no OS package mirror or
    browser CDN. The sentinel also looks for the sandbox's per-run tokens.
- **The self-healing loop, proved without a model, and goals measured end to end (ADR 0048).**
  - **Repair controls.** A source case may declare `repairs[]`: candidate definitions (exact edits, files brought,
    files deleted) carried straight to the judge, or through Orbit's engine by a scripted host that drives the round's
    one engineering task with no model, no network and no credential. A reference repair must be verified; a test
    deleted, weakened or skipped, the harness or a check touched, a process or a new import smuggled in, a path out of
    scope, a missing or non-discriminating regression test, a partial fix, a candidate that hangs and a "success" that
    only prints must each be refused by name; an idle host must make no progress.
  - **Failure classes.** Every cause carries one class of a fixed taxonomy (ORBIT_SOURCE_DEFECT, BENCHMARK_DEFECT,
    VERIFIER_DEFECT, ENVIRONMENT_BLOCKED, PROVIDER_FAILURE, INFRASTRUCTURE_FAILURE, NON_DETERMINISTIC,
    INSUFFICIENT_EVIDENCE, BUDGET_EXHAUSTED, HUMAN_APPROVAL_REQUIRED, UNKNOWN). A candidate that runs out of time is
    rejected as its own failure, never read as an environment that blocked; `controls` refuses a spec that fails its
    own self-test.
  - **NEXT** gains WAITING_FOR_PERSON (a benchmark never approves), REPEATED_CANDIDATE and CUT_SHORT. Each round keeps
    what it regressed and improved and its cost with its basis; a verified candidate is kept in `verified.json` and
    never applied to a checkout. A person's pause or cancel stops a running round's container.
  - **Twenty-nine new source cases** in six suites -- `orbit-governance`, `orbit-memory`, `orbit-improvement`,
    `orbit-orchestration`, `orbit-satellite`, `orbit-verdicts` -- each with a reference model written from its contract,
    a planted fault and verifier controls. A case's `baseline` says what the source as it is comes to; a known finding
    declares `FAIL` with a known-good control.
  - **Engineering cases.** `kind: "engineering"` hands a host a goal about a frozen fixture project
    (`benchmark/fixtures/orders`) with Orbit beside it: the goal entry, the workflow it starts and the engineering task
    that starts, judged by the verifier and by record checks on what Orbit's owners say. Suite `orbit-engineering`,
    ORBIT-E2E-001 to 008: a bug fix, a feature, a change across five modules, a durable write, an idempotent consumer,
    an escaped note, a session cut off mid-work and resumed on its own task, and a goal with no rule that must be
    refused.
  - **Metrics.** `node benchmark/run.mjs metrics` folds kept runs into numerators over denominators, apart by host basis,
    with reproducibility, the verifier's own controls and history by revision; an estimated cost never counts.
  - **CI tiers.** `.github/workflows/benchmark.yml`: conformance on a pull request that touches the benchmark (every
    case's controls in containers, scripted hosts through both loops, no secret); a real coding host only when a person
    dispatches it, inside the budget they give.
  - **Session host.** `run <case> --host=session:<label>`: the operator's own session carries a round through a fresh
    agent that drives Orbit inside the runner with `docker exec`; no credential or network in the container, measured
    apart as host basis `session`.
  - **Generic proof.** `test/benchmark-cases.test.mjs` holds every source and engineering case of every suite to its
    reference model, its baseline and its controls without Docker.
- **Best-practice names.**
  - Benchmark "packs" are SUITES (`suites/<suite>/suite.json`), matching `--suite` and kept apart from Orbit's
    capability packs.
  - A case's directory is its id in lower case. `hidden/` is `verifier/`, and `faults/` is `variants/`.
  - The modules are grouped as `lib/core/`, `lib/source/` and `lib/qa/`, and the tests as `test/benchmark-source-*`
    and `test/benchmark-qa-*`.

## 0.3.0

Autonomous self-improvement on independent evidence (ADR 0045): Orbit now notices when one of this project's reusable
definitions -- a declared playbook the skill factory keeps, a role Satellite keeps -- fails the same way in independent
sessions, drafts the smallest successor through that definition's own factory, compares it with the version it would
replace on the same frozen inputs, chooses it for new work only when twelve gates hold and only through the owner's own
door, watches the runs that follow, and puts the replaced version back when it regresses. A campaign is a journal of
decisions in the machine store; every truth stays with its owner. All contract changes are additive.

- **Detection.** `src/improvement/` reads owners' run records into signals (a contract its definition declares that did
  not hold, an input it could not bind, its own bounds spent, a Satellite run that ended without an owner's proof) and
  keeps one opportunity per fingerprint. A single failure, retries inside one session, a provider's failure, an
  environment that blocked a run and a person's approval never start a campaign; a problem more sessions contradict than
  show is not one. It runs after a coordinated workflow ends and from the hooks (a detached, debounced `improve analyse
  --hook`, which never evaluates).
- **Diagnosis and generation.** `DIAGNOSIS` names the cause from what the evidence demonstrates; only the definition's
  own declaration, with high confidence, gets a candidate. The skill factory gains a SUCCESSOR: `scaffoldSuccessor`
  drafts it from the pinned version (`successorOf`, `campaign`), the host writes the change with `skill-factory put`,
  and `stageCandidate` keeps it under `candidates/` with status `candidate` -- pinnable, never offered; `register`
  refuses a successor (`SF_SUCCESSOR`). A role's successor is published to Satellite HELD.
- **Validation.** `SAFETY` refuses, before anything runs, a candidate that widens a tool, changes what it provides,
  carries anything but instruction text or declared data, or weakens an acceptance rule (a lowered bound, a removed rule
  or required step, a retyped output); its owner's own contract holds it too.
- **Evaluation.** A playbook's candidate and the version it would replace run the same frozen inputs side by side,
  `minRuns` times each, in an evaluation task of their own (provider and door `improvement`), through the coordinator's
  own skill runner pinned by `dispatch.pin` -- the same resolver, gates, approvals and budgets as ordinary work. A role's
  evaluation is the missions the host links. `COMPARE` judges one evaluation (a newly failed step is WORSE whatever else
  improved), `AGGREGATE` all of them (BETTER needs two independent sessions and none saying otherwise). Cost is measured
  beside the verdict, with denominators; tokens, cost and handoffs stay unknown.
- **Promotion, monitoring and rollback.** Twelve ordered `PROMOTION_GATES`, then `selectVersion` (skill factory) or
  `selectDefinition` (Satellite's `registry/selected/<id>.json`): doors `improvement` and `control`, the revision read,
  a person's withholding always winning, the replaced version kept whole and a pin a task holds never moved. With
  `improvement.promote` off a qualified candidate waits for a person. `MONITOR` reads ordinary runs afterwards; a
  regression in independent sessions selects the replaced version again and suppresses the candidate. An ended campaign
  is one finding for learn's own ladder.
- **Settings.** `improvement.*` in the automation settings (schema 3, additive): `detect`, `generate`, `evaluate`,
  `promote`, `minSessions`, `minRuns`, `maxCandidatesPerSubject`, `maxEvaluationAttempts`, `maxEvaluationMinutes`,
  `maxConcurrentEvaluations`, `isolation`, `cooldownHours`, `retentionDays`; `improvement.allowExecutableCandidates` is
  fixed false. Written only through Orbit Control's door.
- **CLI and skill.** `cli/improve.mjs`: `status`, `analyse`, `opportunities`, `candidates`, `show`, `start`, `step`,
  `resume`, `evaluate`, `candidate`, `link`, `reconcile`, `history`, `metrics`, `doctor`, `where` -- none promotes,
  reverts, rejects or changes a setting. `/orbit-improve` (switch `skill_improve`) is the host's playbook.
- **Live, Control, trail.** `IMPROVEMENT_SOURCE` sends a campaign an evaluation task names as one `improvement-view`
  frame and named events; the full-screen viewer and the pane draw an IMPROVE section; `live status --json` lists
  campaigns. Orbit Control's Advanced → Improvement shows the overview with nine metrics, the opportunities, each
  campaign (why, the successor, every evaluation, every gate, history, events) and the settings, with a person's
  promote, revert and reject on the revision read. The trail gains `improvement.detected`, `improvement.decided`,
  `improvement.promoted` and `improvement.rolled_back`.
- **Shared binding.** `skills/orbit-help/invoke.mjs` is the one binding of a declared playbook's door, which
  `cli/automation.mjs` and `cli/improve.mjs` share.
- **Independence is one machine on one UTC day,** learn's own rule (`src/memory/session.mjs`), never a session mark a
  shell can set. Another evaluation runs only when it would add an independent session: asked again on the same
  machine and day, under any session mark or none, it starts nothing. A successor whose text tells its reader to ignore its rules is refused by the factory's own injection rule,
  and no terminal writes a verdict, a qualification or a promotion (`test/improvement-manipulation.test.mjs`).
- **The hook's detached analyse never stands in the checkout, and starts only when there is something to analyse.**
  It starts in the system's temporary directory and is told its checkout (`analyse --hook --checkout=<dir>`), because
  on Windows a directory a running process stands in cannot be removed. A project that keeps no playbook, no Satellite
  mission and no campaign starts no process at all.
- **Tests.** `test/learning-default.test.mjs` waits for the drained session's trail event as well as its facts: the
  drain keeps the facts first, so a busy machine could read the trail in between.
- **Native host acceptance** goes stale with this source and is owed again.

## 0.2.2

Agent and skill run identity, and attribution on evidence (ADR 0044): every agent run, declared skill run and tool call
Orbit can see is identified once, carries its parent as its owner recorded it at the dispatch boundary, and says how
anybody knows which run it belongs to -- `RUNTIME_BOUND`, `HOST_OBSERVED`, `REPORTED`, `UNATTRIBUTED` or `CONFLICTING`
(`src/attribution.mjs`) -- never moved onto the latest skill or the nearest run. Orbit Live, Satellite Live, `trace usage`
and Orbit Control show the same identity, outcome and coverage, and every gap says so. Contract changes, all additive
except Satellite Live's view (version 2, a word renamed): new trail fields and events, two hook events, working-set line
fields, a usage section, a Satellite journal line, two envelope fields, a CLI flag, two JSONL frames.

- **Hooks.** Claude Code's `SubagentStart` and `SubagentStop` reach `cli/learn-hook.mjs` (in the background; the hook
  answers nothing). The adapter keeps a subagent's `agent_id` and `agent_type`, the `agentId` an Agent call answers with,
  and the mission run an Orbit envelope's mark names on an Agent call to a Satellite agent -- every id hashed in
  `src/lifecycle/event.mjs`; the prompt, a subagent's last message and its transcript are never read. New lifecycle
  events `agent-start` and `agent-end`.
- **Session trail.** `tool.used`, `command.ran`, `skill.invoked` and `agent.invoked` gain `call` (the hashed call id) and
  `agent` (the subagent that made it); `agent.invoked` gains `run` (`msn-…/arn-…`). New events `agent.launched`,
  `agent.started`, `agent.ended`. A Claude Code event's id now comes from its call, as protocol 2's always did, so a hook
  delivered twice is one event; a Claude Code event names its host (`agentHost`).
- **Usage.** `trace usage --json` gains `attribution` -- per agent as the host's payload says it (`byAgent`: type, start
  and stop, who launched it, the run, events, distinct calls, failed, not reported, skills), the calls that name no agent
  (`session`), and `coverage` (how many observed tool events named an agent, per host) -- and `skills[].runs` (distinct
  starts). The `skills` heuristic is unchanged and stays labelled as one. Orbit Control's usage page has a "Which agent
  made the calls" card.
- **Working set and Orbit Live.** A line names the subagent that made it; a subagent's start and stop and a finished
  call that started a skill or an agent are kept. `live status --json` gains `session.agents`, `own`, `invocations` and
  `coverage`; the pane's NOW and events view draw an AGENTS block. A subagent's command is no longer closed by its
  parent's turn ending. Work tracking's coverage rows gain `namesAgents`, `agents` and `calls`.
- **Declared skill runs.** A run carries its id qualified by its task, its attempts and `RUNTIME_BOUND`; an approval's
  reason names the step's ref (`<run>.<step> of …`), so two runs never share a waiting request. `live watch --jsonl`
  emits `plan-view` and `skill-view`; the evidence overlay ranks `skillrun`, `skillstep` and `invocation` receipts and
  shows their pin, provider and digests.
- **Satellite.** `agent ack <msn> <arn> --host-agent=<agentId>` records the dispatcher's word as `agentrun.bound`
  (hashed, REPORTED). Satellite Live joins its runs with the session trail at read time: each run's host agent, its word
  and basis, the host's lifecycle of that agent, and its calls direct and through the agents it launched. The live view
  is version 2 (`UNOBSERVED` is now `UNATTRIBUTED`); the Tools view adds per-run counts and a coverage section; the Agents
  view selects a run (`j`/`k`) and inspects it (`enter`, `o`, `esc`). The envelope gains `parentAgentRunId` and
  `attempt`. The host matrix's `toolObservation` notes say what each host proves.
- **Identity is never authority.** No gate, approval or protected boundary reads a run id, an agent id, a mode or an
  attribution word (`test/protected-bypass.test.mjs`).
- **Tests.** `test/skill-lifecycle-e2e.test.mjs` AC-12 listens for its child's exit from the start: the wait no longer
  races a child that ends on its own.
- **Native acceptance on Claude Code 2.1.314.** Headless sessions with this plugin dispatched two Satellite runs at
  once -- in the foreground (`completed`, the agent named when the call returned) and in the background
  (`async_launched`, named at launch) -- acknowledged each with `--host-agent`, reported, interrupted one through
  reconcile and retried its unit as a new run (attempt 2): every run was HOST_OBSERVED to its own agent, eight calls
  each, the dispatcher's word agreeing with the hooks', and the mission ended REPORTED / NOT_VERIFIED. The captures are
  sanitized fixtures (`test/fixtures/hooks/claude/*-2.1.314.json`), and `satellite/acceptance/host-acceptance.json`
  holds a receipt for this source (`claude:agent-dispatch`, `claude:agent-parallel`). Orbit's four-host record
  (`docs/host-acceptance.json`) is owed again for this source, as it was for 0.2.0 and 0.2.1.

## 0.2.1

Microsoft sign-in for Azure DevOps (ADR 0043): a person signs in once with their Microsoft account, and a connection reads
Azure DevOps with a short-lived token, through an Azure CLI profile that Orbit owns. Orbit may use an `az` program the
machine already has, but it never uses the developer's Azure CLI identity state: it never reads, copies, asks about or
changes their login, account, subscription, configuration or extensions, so a person can be signed in as account A in a
terminal and as account B in Orbit. Contract changes: a connection's `auth` field, new catalog row fields and a new
install strategy, two commands and a flag, a trace event, three Control routes and a new store room, all additive; one
changed default, because a NEW Azure DevOps connection now signs in with Microsoft unless `--auth=credential` says
otherwise or the command names the variable a credential is read from (`--credential-env`); and one removal, the azure-devops provider's `az devops configure --list` hint (below).

- **A connection says how it gets in.** A connection record gains `auth: { strategy, ...options }`, and a provider
  descriptor gains `authentication` (`default` and `strategies`, each `kind: "credential"` or `"broker"`). Azure DevOps
  offers `azure-cli` (Microsoft sign-in, options `tenant` and `deviceCode`, the default for a new connection) and
  `credential`; GitHub offers `credential` only. A record with no `auth` is a credential connection and is never rewritten.
  A `broker` connection accepts no credential at all. `src/connections/auth.mjs` is the one contract every reader, collector
  and probe asks for a request's authorization.
- **Commands.** `node <engine>/cli/project-report.mjs sign-in <connection-id> [--tenant=<id>] [--device-code]` and
  `sign-out <connection-id>`; `connect` gains `--auth=azure-cli|credential` (the default for azure-devops is `azure-cli`; naming `--credential-env` on a
  new connection makes it a credential one, and `--auth=azure-cli` changes it back).
  A connection test never starts a sign-in.
- **Orbit Control routes.** `POST /api/v1/connections/:id/auth/check`, `.../auth/sign-in` and `.../auth/sign-out`: the
  connection's state, a sign-in and a sign-out. Control's Connections page shows the state and offers all three.
- **Catalog row fields** (`catalog/tools.json`). A row may declare `profile` (`env`, `name`), `launch` (`env`,
  `platformEnv`, `inherit`, `args`), `detection.native`, `detection.wrapper`, `detection.sources`, `detection.timeoutMs`,
  `install.autonomous`, `install.python` and `install.package`; an asset may carry its own `launch`, and a locked asset names
  its `lock` and `bin`. A new install strategy, `python-lock`, is pinned by a lock under the new `catalog/locks/`. New rows:
  `azure-cli-private` (macOS and Linux) and `azure-cli-private-win` (Windows x64). The `azure-cli` row now says it is used as
  a program only and declares the profile and the pins; the `python` row is `autonomous`.
- **New trace event** `connection.auth`: which phase ran (a token request, a sign-in, a sign-out) and how it ended, from an
  allow-list; never a token, an account or what the CLI printed.
- **New codes.** A sign-in that cannot proceed is BLOCKED (3) with one of `AUTH_TOOL_MISSING`, `AUTH_TOOL_UNSUPPORTED`,
  `AUTH_TOOL_UNVERIFIED`, `AUTH_LOGIN_REQUIRED`, `AUTH_LOGIN_CANCELLED`, `AUTH_LOGIN_FAILED`, `AUTH_TOKEN_FAILED`,
  `AUTH_TENANT_AMBIGUOUS`, `AUTH_REJECTED`, `AUTH_FORBIDDEN`, `AUTH_CREDENTIAL_MISSING` or `AUTH_PROFILE_LOCATION` and the one
  thing a person does next; a tool that cannot be had is `TOOL_MISSING`, `TOOL_UNSUPPORTED`, `TOOL_UNVERIFIED` or
  `TOOL_INSTALL_FAILED`.
- **New store room.** `authSessions`, `<storeBase>/control/auth/`: machine-wide, mode 0700, created by the first sign-in
  and never by a read. The Azure CLI's profile is `<storeBase>/control/auth/azure-cli`.
- **Orbit's own profile.** Every Azure CLI process Orbit starts is given `AZURE_CONFIG_DIR` set to that directory, by one owner
  (`src/tools/launch.mjs`) from the catalog row: the child gets the few names any process needs, the names the row lets
  through (proxy, CA bundle, display) and the row's pins, and no other `AZURE_*` of the developer's. The pins switch off the
  Windows account broker (it keeps a session outside the profile, shared with the developer's own `az`), the macOS broker,
  an encrypted token cache outside Windows (its keystore entry has fixed names every profile shares), the subscription
  picker and telemetry. A version probe or an install's verification runs in a scratch profile that is removed. On Windows
  the sign-in is therefore the browser flow, not the account broker: a tenant that requires a compliant device through the
  broker may refuse it, and a personal access token is the way in there.
- **Which `az` runs.** A private copy Orbit installed, else the machine's own `az` as a program only, else Orbit installs a
  private copy itself, else BLOCKED naming every candidate. Each candidate passes one gate: it starts, names a version of 2.61.0
  or newer, and is a program of this operating system (under WSL a Windows `az` reached through interop is refused). To make
  the private copy win over a machine `az`, a person installs it from Orbit Control's Tools page.
- **What Orbit installs by itself.** On Windows x64, Microsoft's official ZIP (`azure-cli-2.91.0-x64.zip`, SHA-256 checked),
  started as `python.exe -IBm azure.cli`. On macOS and Linux (x64 and arm64), a Python of Orbit's own and the official
  `azure-cli` 2.91.0 wheels from PyPI: every distribution pinned and every SHA-256 locked (150 distributions per lock),
  installed by pip with `--isolated --require-hashes --only-binary=:all: --no-deps` into a virtual environment, staged beside
  the final directory, verified, promoted and receipted last (about 200 MB downloaded, about 700 MB on disk). Windows ARM64
  has no private copy: Microsoft publishes no ARM64 build. Only a pinned archive or a pinned lock is ever fetched on Orbit's own
  initiative (AUTO: `tool.acquire`, `auth.token` and `auth.login` cross no Protected Boundary), never through a package manager,
  `sudo`, PATH, Program Files, Homebrew or the machine's Python.
- **Tokens.** Orbit asks `az account get-access-token` each time, keeps the answer in memory until shortly before it expires
  and never reads a token-cache file. The sign-in is one sequence and never a loop: a token, then `az login` ONCE when the
  CLI says a person must act, then ONE token. `sign-out` is `az logout` against Orbit's profile only.
- **Removed.** The azure-devops provider no longer looks up a default organization with `az devops configure --list`, which
  read the developer's `~/.azure/config` and needed the Azure DevOps CLI extension. A bare `#123` resolves only through the
  project's binding or the connection registry.
- **Release tooling.** `skills/orbit-release/pin-python-lock.mjs` writes a lock for each platform (pip for the host, uv for the
  others, preferring the host's picks and recording every re-pick in the lock's header); `skills/orbit-release/SKILL.md` says
  how to re-pin and how to re-verify the Windows ZIP pin.
- **Platform evidence.** What has really been run, and what is only resolved or faked, is the table at the end of ADR 0043.
  At this release Orbit's own installer has run for real on macOS (arm64 and Intel), Linux (x64 and arm64) and Windows x64
  -- the private copy installed, answered as 2.91.0, and left a decoy developer profile untouched -- and a real Windows ARM64
  runner refused with the unsupported answer; the machine's own `az` as a program has run for real on macOS arm64. The
  Windows `az.cmd` wrapper, WSL and Alpine are `fakes-only`, and a real sign-in (a person in a browser) is `pending`.

## 0.2.0

Autonomous by default, with Protected Boundaries (ADR 0042): everything Orbit does runs on its own, and a person is
asked only where work would leave the autonomous development boundary -- writing the developer's checkout (denied),
a git push, a production deploy, a production database migration (approved once) and destroying production data
(approved once, marked destructive). Contract changes: new engineering actions (`commit`, `push`), new approval fields,
new capability field and effects, runtime commands that no longer ask for `--human`, and `adopt` that only a person's
own act crosses.

- **One table of where a person decides.** `src/protected/` is a leaf every executor and viewer reads: five boundary
  rows over STRUCTURED actions (never command strings), one `authorize(action)`, one fingerprint, declared environments
  read onto one tier (unknown is never production). Anything that is not a boundary -- an unknown action included --
  is AUTO; there is no allow-list.
- **Delivery.** An engineering task commits its verified change on its own branch (`orbit/<task>`), autonomously, and
  pushes exactly that commit only once a person approved exactly that push (repository, remote, URL digest, ref,
  commit, force) in Orbit Control; a changed push, a moved remote or a second use is refused, and an interrupted push is
  read back from the remote. Neither goes through the workspace's own `.git`, which the task writes: the commit is made
  in a bare git directory beside the workspace that only Orbit writes, and the push from one made for that push alone,
  so a hook, a rewritten URL or a `.git` naming the checkout cannot move either. A task workspace keeps no `origin`,
  and a clone whose `.git` is a link or names another repository is never read or written through.
- **Production through what is declared.** A capability declares `environment` and the new effects `deploy`, `migrate`,
  `delete`, `truncate`, `drop`, `purge`, `reset`; the capability pipeline refuses a protected call that carries no
  spent approval of exactly it, from every route (a UI case, a work's need, a playbook step, a mission, a worker), and
  an ordinary production write that declares what it is stays autonomous. The MCP broker refuses a tool a catalog row
  declares protected (the github row: its ref-writing tools), so a push or a merge never goes around the boundary.
- **The existing approval, carrying the boundary.** `request-approval` keeps `boundary`, `destructive` and `shows`; the
  type is the protected kind, the risk sentence says exactly what is approved (DESTRUCTIVE first), and Orbit Control's
  approval card shows it unchanged. One open request per fingerprint, granted only in Control on the revision read,
  consumed before the action starts, its fingerprint derived again just before it runs.
- **Friction removed.** A capability that changes state outside the workspace no longer asks a person; a task's own
  sandbox restores, builds and starts autonomously (a trust list is now a review mark its receipts name -- the one
  exception: a host-side `initializeCommand` the task itself added or changed waits for a mark on that definition); `validate`,
  `prepare --apply` and `forget` ask nobody; autonomous QA is on by default; a task's sandbox opens every mode the
  engine's gates allow and a fixture grant every declared effect -- `qa.modes` and `qa.writes` only narrow.
- **The primary checkout.** `runtime adopt` is the PRIMARY_CHECKOUT_WRITE boundary: refused for any agent, `--human` or
  not, from any terminal; a person adopts in Orbit Control, whose door is the one that proves a person.
- **Live.** Protected approvals are worded from the journal's own fields (waiting for approval, granted, executing,
  completed, failed), and `src/live/protected.mjs` names the transitions (`protected.detected`, `approval.*`,
  `protected.executing|completed|failed`).

## 0.1.1

Orbit Satellite (ADR 0041): any goal taken through an autonomous, multi-agent mission whose every step is journaled,
judged and observable -- a structured intent, an investigated and revisable work graph, reusable roles, agent
templates, skills and workflows, fresh agent runs under least-privilege profiles, and a verdict only an independent
owner's evidence can earn. Additive: `satellite/`, `skills/satellite/` and `agents/satellite-*.md`; nothing else in the
engine changed.

- **A mission journal above the owners.** `satellite/cli/satellite.mjs` keeps one append-only journal per mission under
  `<storeRoot>/satellite/missions/`, folded into its state on every read. The host decides one step at a time; every
  action passes one gateway -- proposal, contract, policy, durable intent, provider, observation, evidence, journal --
  and its mode, operation kind and profile are derived, never sent.
- **Understand first, then plan on evidence.** A goal in any language becomes facts, hypotheses, assumptions,
  constraints, acceptance criteria and unknowns kept apart; criteria freeze after the first analysis. A work graph of
  `explore`, `diagnose`, `design`, `review`, `verify`, `implement`, `build` and `test` units is validated (cycles,
  bounds, effects) and revised only by a trigger, each revision an immutable file naming what it replaced and why.
- **Reuse first, generate only the gap.** Roles are reused, composed or generated and named from their
  responsibilities, and request a profile without granting anything. Agent templates are reused across missions.
  Skills go through Orbit's own skill factory, instruction-only and within its limits, never around a capability a
  person disabled. Workflow templates (`orbit.satellite.workflow/v1`) carry parameters and bounds and never a state.
  Every definition is immutable and pinned by its digest.
- **Owners do the work, and keep the proof.** An implement unit's change is an Orbit autonomous-engineering task in its
  own workspace; a build or test unit drives the task its dependency handed off; a capability is asked once, read only,
  through `invokeBound`, nested on its run's mode. A criterion is VERIFIED only by an engineering task's own
  verification, a declared check or a QA investigation, read back when the run reports.
- **Typed handoffs, honest hosts.** A run's handoff is published immutably and consumed only after scope, freshness and
  contract checks. Claude Code dispatches runs natively and in parallel as `orbit:satellite-reader`, `-designer`,
  `-engineer` and `-verifier`; Codex, Antigravity CLI and Grok Build run them serially and say so. A host capability is
  verified only on a native acceptance receipt for the same source (`satellite/acceptance/`).
- **Recovery never resends.** A worker holds a lease while its provider runs and is fenced if reconcile closed its
  action; reconcile reads every open action back from its owner and leaves a write it cannot prove AMBIGUOUS.
- **Satellite Live.** `live status`, `live watch` (`--plain`, `--jsonl`, `--since=o=<n>`), the full-screen `live tui`
  with nine views, and `live open` beside the session: every line as an `orbit.satellite.event/v1` event, each run in its
  own mode, the viewer's state apart from the mission's, and this session's tool calls beside it.

## 0.1.0

Autonomous test generation and sandbox verification (ADR 0031-0040): from an accepted requirement to a generated test
that runs in an isolated sandbox, earns a verification outcome its host decides, and reaches a frozen assessment and a
report -- for a frontend, a synchronous backend, a scheduler, messaging and security alike.

- **Obligations, derived, never guessed.** An investigation's ACCEPTED plans, read against a frozen System Graph, become
  test obligations (`autonomous-qa derive`): a criterion's structured expectations, the graph node it is about and the
  SHAPE of each kind of property (`src/qa/obligations/shapes.mjs`), with applicability, unknowns and authority derived.
  An obligation's slots are the expectations that state it (`for`), and a design must rule on each of them.
- **Designs, compiled, never trusted.** A host proposes a skeleton; the engine compiles every verdict from an accepted
  criterion into a predicate TREE the evaluator interprets (never `new Function`), every window from that criterion's
  own `within`, and -- for a page -- every wait and reader script from templates that only read the DOM. A skeleton
  carries no `expect`, `js`, `wait` or `status`. Controls are held to what the test can show of them.
- **Runs in an isolated sandbox, judged by the host.** A frozen version runs only in a worker whose isolation is
  attested (Docker: an internal network of the task's own, a read-only root, no capabilities, egress proven to fail),
  with its refs SEALED by the host, its secrets on stdin, identities issued inside the task's network, and every write
  under a grant the engine mints for its fixture (ADR 0037). The worker's envelope is checked and the claim re-derived
  before anything is written; RESULT rows give the word (SATISFIED, CONTRADICTED, INCONCLUSIVE with its reason,
  AMBIGUOUS, FLAKY across attempts …). A dispatch that never settled is read back and reconciled, never resent
  (`autonomous-qa reconcile`).
- **Adapters, not clients.** Backends are reached through family operations (`orbit.<family>.<op>`) answered by the
  adapter a binding selects (`orbit.adapter/v1`); reference adapters ship as packs a project opts into: HTTP
  (`orbit-api-test`), AMQP 0-9-1, NATS JetStream, PostgreSQL state reads and the test-hook protocols for a project's
  scheduler, clock, workloads and identities (`orbit-backend-test`). Support is COMPUTED from conformance-kit receipts on
  real systems (`query adapters --matrix`).
- **Pages in the worker.** A generated UI test drives its own headless browser in the worker, as the identity its
  design approved: one engine-written route carries that identity's credential to the bound origin alone, never along a
  redirect or to another host, and lets a write through only under a page grant this run was minted.
- **Security, from evidence.** The Security Auditor assesses the controls in effect (ASVS 5.0.0 L1 by default, labelled
  with the OWASP Top 10 2025 and the API Security Top 10 2023; catalogs a person adds, adopts and enables in Orbit
  Control) from an investigation's own record (`security-audit assess --investigation=<id>`): verified, a finding with
  what it stands on, inconclusive when a positive control did not hold, pending while a role is owed.
- **The system graph and reverse engineering.** Architecture keeps node and relation facts; `architecture graph`
  projects them with their evidence and freshness; `orbit-reverse-engineer` is a standalone pass.
- **Contract readers.** `qa-plan expects <contract.json>` reads an accepted OpenAPI 3.x, AsyncAPI 2/3 or schedule policy
  into candidate expectations a person puts in a criterion -- stating only what the document states.
- **Live and Control.** `o` in the full-screen viewer inspects the generated tests a viewer follows; Orbit Control shows
  an investigation's generated tests, their designs and frozen cases, and the limits a generation is held to.
- **Native acceptance.** `node acceptance/run.mjs` takes an example project on two stacks (RabbitMQ, NATS JetStream)
  through the real CLIs from nothing, in every planted-defect variant, and holds every generated test and every security
  control to `acceptance/truth.json`, with no container, network, volume or secret left behind.

## 0.0.4

- Reusable, governed skills (ADR 0030). A generated playbook may DECLARE its workflow (`workflow.json`,
  `orbit.skill-workflow/v1`): steps, each a capability the playbook needs, typed input bindings, typed outputs, an output
  contract, evidence, retries, a timeout, an approval -- data the engine interprets, never code. Validation refuses any
  undeclared field, cycles, unsafe bindings, recursion, bounds past their limits and a step no owner gate can serve, and
  a dry run carries the workflow over typed stand-ins.
- The coordinator RUNS a declared playbook at its playbook step: pinned to one version for the whole run, each step
  recorded before it is asked, its provider picked by the resolver at that moment, every call through the MCP broker
  (now reading only for these calls) or the capability pipeline -- `invokeBound`, the door `invokeNeed` uses. A step is
  VERIFIED only by a record its owner proves; a call that answered within its contract is reported. Reconcile closes an
  interrupted read as INTERRUPTED and anything that may have written as AMBIGUOUS, never replayed.
- Goals plan from a validated structured `intent` (category, work kinds, capabilities, verification, dependencies,
  missing prerequisites) instead of English keywords: the same goal in Vietnamese and in English plans the same. Units
  declare their routing intent (`automation start --intent=`) and their goal (`--goal=<goal>:<unit>`, linked back); a
  unit a missing prerequisite blocks is unresolved and never started; planning again writes `plan-2`.
- Skill discovery and review: `skill-factory discover --for=<capability>` (REUSABLE with its pin, or which gap it is --
  a provider present but not ready here is now an ENVIRONMENT_GAP), `workflow <id|pin>`, `runs <id>` and `review <id>`,
  read from the project's coordinated workflows; a review proposes a successor and never writes one.
- Orbit Live draws a declared run nested under its plan step -- the pinned version, each step's word, its tool, the
  provider it went through, how long, its retries and the approval it waits for -- and NOW names the step being
  carried. The feed sends one `skill-view` per pin; `planViewOf` is the one projection of a plan the pane, the Plan view,
  `live status --json` (new `plan` field) and Mission Control share. Mission Control: `GET …/tasks/:id/plan`, a Plan card
  on a workflow's page, and a declared skill's workflow, runs and review on its Automation page.
- Hardening: a coordinated workflow's journal is its engine's alone -- what it reads back (steps, plans, pins, runs,
  goals, a child task) and every non-person line need the coordinator's door or Control's, so a terminal can no longer
  forge them; `automation settle` and `reconcile` load the project's capabilities as `step` does.

## 0.0.3

- Orbit Live's orbit turns the whole time a viewer is open (ADR 0029), in every state of the task -- ORBITING, IDLE,
  WAITING, BLOCKED, COMPLETED, DISCONNECTED -- on the viewer's own monotonic clock, never on evidence. The badge's word
  is still the indicator's, moved only by evidence (ADR 0022); the orbit changes only its satellite's tone, peach while
  the task moves and grey otherwise. `pane.animation: off` keeps it still, and the new `pane.orbitSpeed` (slow,
  normal, fast) sets its pace.
- The orbit is geometry: a planet and a satellite on an ellipse of Braille dots, sampled a dot at a time
  (`src/live/orbit/`), in three sizes -- the header's (5 cells, 3 in a narrow pane), the badge's (3) at the same angle,
  and a 9×3 one in the middle of a viewer waiting for its task. The satellite is brighter in front of the planet than
  behind it, a dim track draws the ring where there is colour, and ASCII has frames of its own.
- An orbit tick draws only the rows that hold the orbit (`orbitFrameOf`): `live tui` keeps its one paint and adds no
  timer, a tick costs about 0.03 ms against 0.4-2 ms for the whole frame it drew before, and a terminal that has not
  drained skips a tick, never a line. `test/perf/live-orbit.bench.mjs` measures it; `live tui` itself spent about
  0.35% of a core more with the orbit turning than still.
- The screen is a table of REGIONS (`src/live/tui/regions.mjs`): top, body, bottom. Beside an AI CLI on bands the rules
  under the header and over the footer give way to the bands, as Orbit Live's look draws them.
- The pane, closer to its look: the badge has edges, peach while the task orbits and the indicator's colour otherwise;
  the tabs are each key over its label with the view's words over two rows, one row where everything fits, and two rows
  of three in a pane of 40 to 55 columns so no label is cut; NOW's labels share one column; a header names a task's
  kind (`engineering`, `workflow`); below 60 columns the header keeps the badge whole and the footer is compact.
- `live pane`'s `orbit` is `{ moving, revMs, variant, rings }`: Claude Code's docked pane turns the header's two
  orbits at one angle, in every state, on its own clock, with a border round the badge in the state's colour.
- Tests in a real pseudo-terminal: left alone the viewer draws many header frames with one clear of the screen, and
  `q`, Ctrl+C and SIGTERM each give the terminal back and end the process.

## 0.0.2

- Orbit Live's pane as drawn (ADR 0028): a bordered badge on the header (the orbit, a dot, `ORBITING`) with the
  workflow's age, the views' keys over their labels with the view's words beside them, `TASK EXECUTION` with `NOW` on
  its right, the baseline as a bordered card, the step in focus in the brand's tone, a workflow's milestones under the
  step whose turn it was, progress bars on the right edge and a status bar spread across the width -- in a terminal and
  in Claude Code's docked pane alike. `live pane` adds `headerParts`, a row's `box` and a view's `hint` (version 2).
- `live tui` draws every frame of the orbit while it turns, instead of one a second.
- The release skill lists all eleven gates `ship.mjs` runs.
- Found by running a consumer-style project end to end (six cases, ui · api · sql): a pretty-printed `eval` result is
  read whole; a `${PARAM}` in an api match stands for the map's templated segment; an exclusion may name the
  `technique` that settles a security obligation (plan schema, optional); effect coverage asks only controls that
  commit; a log or report outside the checkout prints whole; `init`, `draft write` and `qa-plan` say what is next.
- Antigravity CLI 1.4.2's file tools (`read_file`, `write_file`, `edit_file`) are observed, with captures; a command
  whose result a host did not report shows `not reported` in the trail, never failed; a host session's missing browser
  names its own run directory.
- Windows: one checkout is one id whatever way its path is spelled (the file system's own real path, so a short 8.3
  name and its long form agree); text checks out with LF and frontmatter is read across CRLF; the anchor git reads an
  empty config file of its own instead of the null device; process ancestry is asked the way a cold machine answers.
- A hook Claude Code delivers twice is one call: its `tool_use_id` is now the call's delivery key, as Codex's and
  Grok's are.
- CI runs `ship.mjs --ci`: native host acceptance is awaited there (`wait`), never failed; a release still requires it.
  The pane's own test runner is `skills/orbit-release/pane-check.mjs`, so `node --test` leaves it alone.

## 0.0.1

Orbit's first open-source release, under the MIT License ([LICENSE](LICENSE)): plugin `orbit`, skills `orbit-*`, CLI `orbit`, store `~/.orbit`, configuration `ORBIT_*`. Repository: [cuongngoht/orbit](https://github.com/cuongngoht/orbit).

- Goal orchestration (`orbit`, `src/goal/`, API `orbit.goal/v1`).
- Orbit Help (`orbit-help`) for navigation and bounded coordination.
- Direct extension API `orbit.extension/v2` and capability API `orbit.capability/v1`.
- Fresh-install-only layout 3 storage, MCP state schema 3 and automation settings schema 3.
- Unsupported state and contracts are refused unchanged; no automatic conversion or aliases.
- Orbit Live's terminal look (ADR 0027): a palette at 256 or 24-bit colour with bands (none on a light background), tabs under the header, an orbit that circles only while the task moves, and `ORBITING` as the moving state's word. The starship lane and `pane.starship` are gone.
- `/orbit` opens Orbit Live as `/orbit-help` does.
