# ADR 0067 — Orbit Web 0.9.0: Orbit Today, prepared work, and deliveries proved at the exact revision

## Status

Accepted (Orbit Web 0.9.0), 2026-12-26, on branch `0.9.0` from `main` at `b4e41e2129277f415ddf0066c49dd7754e7597ed`
(PR #26). **The scope changed twice, both times by its owner.** The release was to have no Microsoft Teams; after P02 they
asked for Teams in this same release, as a connector on a par with GitHub and Azure DevOps. After P04 they designed how it
is set up: one app, entered in Settings, with a certificate Orbit Web makes, and as many accounts as a person has. It is F9
below, and everything else of the release's specification stands as it was. Extends [ADR 0064](0064-orbit-web-0-8-2-operational-hardening.md) and amends
[ADR 0065](0065-orbit-web-0-8-2-governed-software-factory.md) for how a Factory pull request is opened and what
`PR_VERIFIED` means. [ADR 0060](0060-orbit-web-a-browser-host-around-the-official-clis.md) stands: Orbit Web asks no CLI
for a token. The Orbit plugin keeps its own version; nothing under `src/`, `cli/`, `skills/`, `hooks/` or `agents/`
changes. What ran, and where, is in [the acceptance report](../../integrations/orbit-web/docs/0.9.0-acceptance.md).

## Context

Orbit Web 0.8.2 gives work to AI employees, reviews it and keeps the record. Read at the baseline, the code shows six
gaps.

1. **Orbit does not know who the person is at a provider.** `ghEnv` and `azureEnv` (`infra/process/env.ts`) name one
   `GH_CONFIG_DIR` and one `AZURE_CONFIG_DIR` for the installation. `GitHubAuthService` and `AzureAuthService` run one
   sign-in for every account. Whoever signed in last is "GitHub" for everybody, so "assigned to me" cannot be asked.
2. **No screen says what a person must do today.** Decisions are in Needs me (`InboxItem`, whose `missionId` is
   required), approvals in Governance, reviews in the Office, and the rest in GitHub and Azure DevOps. `SchedulesService`
   creates a mission for every period it runs; `JobQueue` deduplicates only while a job's row exists, and a done row is
   deleted after 14 days. Neither can hold "one briefing per day".
3. **The CEO answers and never prepares.** CEO Chat reads a bounded context and has no tool. Every conversation run is
   admitted as `EXISTING_WORK_CONTINUATION` (`admission.service.ts`); `BACKGROUND` is declared and nothing maps to it.
   `REVIEW` serves a lead reviewing a handoff inside the company, not a pull request outside it.
4. **The Factory's durable effects are proved with fakes only.** `ExternalEffectsService` has intents, attempts, leases
   and readback, and `office.module.ts` binds `DefaultExternalEffectDriver`, which answers `failed` to everything. Real
   pull requests go another way: `ConnectorWrites` clones, commits, pushes and opens the request with no durable intent
   and no readback, under the action `connector.write`, which the default policy allows.
5. **A flag turns an approval into permission.** `ORBIT_WEB_FACTORY_AUTO_PR` is on when unset, and `connector-writes.ts`
   executes at once when the policy says `require_approval` and the flag is on.
6. **CI evidence is the client's word.** `POST /api/factory/orders/:id/ci-receipts` takes `trusted` from the body, the
   caller of `propose` names `requiredWorkflows`, and the highest attempt number wins across different runs. Nothing
   reads CI from a provider, and `PR_VERIFIED` checks no pull request, no head and no CI.

Five facts decide the design.

| Fact | What follows from it |
|---|---|
| A work item's state lives at its provider. Orbit holds an observation, made at a moment. | Absence from a list is never "closed": the object is read again by its id. Every row says how fresh it is. |
| A permission is true only when it is used. | It is asked again when data is read, before a sensitive step, and before a result is shown. Unproved access hides the data. |
| No answer does not mean nothing happened. | A write outside has three ends: done, not done, unknown. Unknown is read back, never sent again. |
| A key that prevents a duplicate must live as long as the fact it protects. | Uniqueness is a constraint on the domain row, never a job's key. |
| Each decision has one authority. | Today points at Needs me, Governance and the Factory; the server settles which evidence is trusted; a model only proposes. |

## Decision

One release, nine features (F1 to F9), fresh installs only. Three new pieces, everything else reuses its owner:

- `contexts/today`: the connections, the observed work, the person's own plan, briefings, reminders and links;
- `infra/providers`: typed reading and writing at GitHub and Azure DevOps, through the official CLIs; and
  `infra/microsoft`, for what has no such CLI: the installation's Microsoft app, its certificate, and reading at Microsoft
  Graph with a person's own sign-in;
- the schema `today`, and additions to `automation`, `executive`, `workforce` and `factory`.

There is no second mission engine, approval ledger, scheduler or audit log.

### Data flow

```
 a person's own sign-in                       the installation's sign-in (Chat, Office, Factory), unchanged
 gh / az, one profile per connection          gh / az, /data/github and /data/azure
          |                                                        |
          v                                                        v
 infra/providers: `gh api --include`, `az rest`: status, headers and JSON in, typed answers out, no token out
          |                                                        |
 verified webhook --(wakes a read, nothing else)--+                |
          v                                       v                |
 today.sync  (lease per source; a page and its cursor in one transaction)
          |
          v
 items - matches - rounds - events        Needs me - approvals - reviews - blocked missions - unreconciled effects
          |                                        (read live from their owners, never copied)
          +-----------------------+----------------+
                                  v
                       one pure ranking function
                                  |
      +-------------+-------------+---------------+--------------------------+
      v             v             v               v                          v
 #/office/today  briefing     reminder      delegation preview         a review's due job
                 (no AI)      (re-reads     (digest) --confirm-->      (rule, grant, claim)
                    |         first)              |                          |
                    v                             v                          v
            CEO daily plan               MissionsService.create      TriggerDispatch -> mission
            (BACKGROUND, no tool)        FactoryRequirementsService  snapshot in /input, draft out

 Factory: verified candidate -> proposal -> policy / approval -> intent -> leased worker
          -> create-only push -> pull request -> readback -> CI on that head -> PR_VERIFIED gate -> owner accepts
```

### F1. A connection is one verified identity

- Each account signs in for itself, in **Settings › Connections**. A sign-in always runs in a new profile directory,
  `<data.control>/provider-profiles/<account>/<profile>/` (0700). It replaces the connection's profile only after the
  provider has said who signed in, so a sign-in that fails or is abandoned costs the working one nothing. It is kept as
  the person who asked, while the Orbit Web session they asked from still stands, and as the policy is at that moment.
- The shared profiles (`/data/github`, `/data/azure`) stay what Chat, the Office and the Factory use. Today never falls
  back to them, and Today's sign-in never touches them. No process-wide variable changes: a child is given its profile
  in its own environment.
- **The identity is the provider's stable id, never a name or an address.** GitHub: the numeric user id. Azure DevOps:
  the tenant and the profile id Azure DevOps answers for the sign-in, and for each organization the identity id that
  organization uses for the same person, because reviewers and assignees carry that one.
- Another identity never takes over a connection. A sign-in that turns out to be somebody else's is refused and changes
  nothing, unless the person had said that is what they want. Then the old connection ends and its generation with it: its
  jobs stop, its items, plans and rules are not carried over. A new connection starts at the next generation, and the
  scopes the account had chosen wait there, unconfirmed and unread, until a person confirms each one.
- A sign-in that expired is not an identity that ended: the connection asks its person to sign in again and goes on where
  it was. A person who disconnects ends it. The profile is deleted, queued reads are cancelled, reminders stop, and the
  outside text Orbit kept (titles, addresses, names) is emptied; the ids and the audit record stay.
- A scope is kept as the provider answered it, never as the page named it, and by its stable id: a renamed repository is
  followed, and another one under the old name is refused. A repository, project or organization that this identity can
  no longer read loses its access; the sign-in's own failure (it ended, it was asked to wait) is the connection's. An Azure
  DevOps organization that answers a good sign-in as it answers a stranger is told apart by asking the person's own profile.
- Watching a repository gives nobody anything: it registers nothing in the repository catalog and grants no department,
  employee or Factory order access.
- **No token leaves the CLI.** Requests go through `gh api --include` and `az rest`, whose answers carry the status, the
  headers and the body. Orbit Web runs neither `gh auth token` nor `az account get-access-token`, as ADR 0060 decided.
  A model, a sandbox, a log, the audit record, an event and a job never carry a profile's path or a device code.

### F2. Discovery observes, and an absence is a question

- A source is one scope at its stable id: a GitHub repository, an Azure DevOps project (work items) or an Azure Repos
  repository (pull requests). Each has its own streams, cursor, lease, schedule, completeness and error.
- Four typed readers: open issues assigned to me; open pull requests that name me as a requested reviewer; work items
  assigned to me, by WIQL and then in bounded batches; active pull requests with me as a reviewer whose vote is owed.
  They compare identity ids. A team's review request is not mine unless it names me.
- An object's key is its provider, its stable scope and its own id. A project move keeps an Azure work item's key,
  because its number belongs to the organization. The object, the round (one assignment or one request), the revision
  and the head SHA are four separate things.
- A page's items and its cursor are stored in one transaction. Only a full pass that read every page may ask about what
  it did not see, and it asks **by id**. The answers stay apart: no longer assigned, request withdrawn, closed, access
  lost, unknown. A failure closes nothing.
- An older observation never overwrites a newer one: the provider's own order decides (an update time, a revision), then
  the moment the read was asked.
- A round says who says when it began: the provider (a review's request, an assignment it dates), Orbit's own two looks
  between which it began, or nobody, when the first look found it there already. The last is never shown as a wait.
- **One reading of a connection at a time**, whoever asked for it: a second request joins it, and an event that arrives
  while its repository is being read has it read once more. A source is held by a lease with the reading's own id, and
  nothing is written of it by anyone else; a reading cut short goes on, within a quarter of an hour, at the page where
  it stood. A source that fails is tried again after a minute, later each time, with jitter, and never before a pause
  the provider asked for; the others are read meanwhile.
- A list that says it has not changed (an `ETag`) is believed for a day, and then read whole again.
- A verified webhook wakes a read of its source and is never itself evidence. It comes through the event sources the
  account already has in Automation, whose rules see the same event as before. Polling alone is enough, every 30 minutes
  unless a person says otherwise, so an installation behind NAT needs no public address.
- **Orbit's own work is read, not discovered.** Open decisions and notices, approvals still in time, reviews an employee
  owes, and mail whose sending nobody could confirm are read together from their owners, in one snapshot, each time they
  are asked for. Each says whose turn it is and which decision of the person's, if any, comes first.
- **What may be shown must be provable.** An outside item is listed only while its connection is signed in and a source
  that matched it was read successfully within the last 72 hours. Inside that window a failing source shows its items as
  last verified, with the time; past it, or once the sign-in or the access is gone, they are hidden and counted. A paused
  source's items are kept and not listed.
- Finding work calls no model, creates no mission and writes nothing outside.

### F3. Today is a projection with one ranking

- Outside work is stored; work inside Orbit is read live from its owner each time. Nothing is copied that could disagree
  with its authority, and no mission is invented to give an item a `missionId`.
- One pure function groups and ranks: decide, today, waiting, delegated, done; inside them blocking decisions, overdue,
  due today, reviews waiting, newly assigned, follow-up; then the nearest due date, the longest wait, the id. The list,
  the counts, the briefing and the CEO's context all use it, so they cannot disagree.
- One decision is counted once, whichever screens show it. A lead's review is the lead's, among what is waited for. The
  decision of the owner's that it needs, if there is one, is an entry of its own, named on the review and ranked as what
  blocks work.
- Nothing is invented: no due date, no start of a wait. A time Orbit only observed is labelled as noticed, or as first
  seen, and what was already there at the first reading is never called new.
- What ended stays for seven days, with how it ended. What was only delivered to be read is listed and not counted.
- "All done" is never said while a source is incomplete; the page says "4 of 5 sources are up to date" instead, names
  the others with why, and counts what is kept and not shown. A paused source is not a complete one, and where nothing is
  watched only Orbit's own is known: the page, the briefing and what the CEO is told say "nothing" of that much alone.
- A page of the list carries the moment it was first made at, so the next one goes on from the same day and skips
  nothing. The counts are those of everything, whatever is filtered.
- Reading has no effect. That a person looked at an item is said by the page in a request of its own, up to the event it
  showed, so what comes later stays unseen.

### F4. Briefings and reminders run on the server, without AI

- **Nothing is set until a person says so.** Orbit suggests 08:00 on weekdays; no briefing is made before a first save.
- `UNIQUE (account, period)` makes one briefing per local working day, on the time-zone arithmetic Work already has. It
  never passes through `SchedulesService`, which would create missions. The briefing and the next hour it is due are
  written in one transaction, so its job may run twice, die or be cleared away. After downtime only the latest period is
  made up. A changed schedule moves the future and repeats nothing.
- What changed is counted from each item's own events since the last briefing that could show it. A briefing keeps, for
  each source it could show, how far that source had been told of, and for one it could not, what the briefing before it
  kept. So a source that failed and came back loses no change, and tells none twice.
- **The plan is a person's own record**, apart from the provider's state: pinned and in which order, a slot, put off until,
  waiting for whom. It belongs to one round of the item and ends with it. Putting off changes no external due date and no
  required approval in Needs me. A new order names every pinned item, or is refused: another page's pin is not overruled.
- **A reminder is worked out, not scheduled.** Each minute, what an account is to be reminded of is worked out anew from
  its list, and the rows (`UNIQUE` by subject, round, kind and mark) are made to say that. There is no job for each: a
  sweep needs none to be moved or cancelled, and a server that was away finds what is due.
- **What is told was looked at again first.** Two minutes before its time an item is read at its provider through the same
  door as any reading, and it is told only if that answer is at most five minutes old. Closed or withdrawn, it is
  cancelled. Unverifiable, it is held, asked for again every quarter of an hour, and the source's warning is shown instead.
- **A person's own time and Orbit's own reminder are two things.** A time a person chose is told when it comes, at any
  hour, even with reminders turned off. Orbit's own (a due date, a long wait, a change that matters) keep to working days
  and quiet hours, and speak only of what came about since they were turned on.
- Briefings hold references, and access is asked again when an old one is opened. Nothing is mailed or posted.

### F5. A confirmed delegation creates exactly one mission

- **One function says what would be, for the preview and for the confirmation.** The preview shows what would be shared,
  with whom, why them, the goal, the outputs, the acceptance criteria, the due date, the access needed and the limits. It
  returns a digest of each part it stands on: the source, what is shared, the receiver, the work, the access, the limits,
  and what was made of the item already. Confirming works all of it out again, with the account's rules, its items and the
  receiver's place held; a part that differs is named, and nothing is made. A single digest would have said only that
  something changed.
- **The source is asked first.** An item that was read more than half a minute ago is read again at its provider before
  the preview, and before the confirmation, for five seconds at most. A provider that does not answer stops nobody: the
  preview says when it last did.
- The mission and its link are written in one transaction, and the link is unique for its item, round and purpose. Two
  tabs with two idempotency keys make one mission. A reopened item starts a new round and may be delegated again; so may
  one whose mission was cancelled or failed, and the new link says which it follows.
- **What goes along is held to the receiver's own access**, not to the giver's and not to what the department may read in
  general: the employee who will read it has to be allowed at that repository or project. It is kept as the mission's
  input (`/input/request.json`), a closed list of named facts that never holds who wrote or was assigned it, and no word of
  it enters the title, the goal or the brief. A conversation is nobody's to read but its person's, so nothing of one goes
  by itself: the person ticks messages, and those are read from Teams once more for it. A mission's input is never changed
  or deleted, so what was given stays given when the account it came from is disconnected; the page says so before.
- **Work under way is never changed by what happens to its item.** A link keeps how far its person knew the item when the
  work was made. When what the work is about is another afterwards (its name, its due date, its base or head, that it
  ended; in a conversation, that somebody wrote), the item comes back to its person as a decision, with what changed. They
  say that the work goes on as it is, up to the change they were shown, or act on the mission. Nothing else asks them.
- A conversation that was given away stays until its person answered in it: reading it does not end it any more.
- A person ties an existing mission to an item, and unties it; nothing of the item goes to that mission. What was made
  FROM an item stays made from it.
- A mission accepted, a record published and a ticket closed stay three facts, each read from whoever decides it.
- Software work goes the Factory's way and no other: a draft, an accepted revision (no order, no mission, no run), a
  transfer preview, the owner's transfer. `factory-guard` is unchanged. The order and the mission of a transfer are told
  to the item they were drafted from by the event the transfer raises, not by a call.

### F6. The CEO may prepare a plan, and only a plan

- **Two things a person allows, each off until then** (Settings → Your CEO). That their CEO is given what waits for them,
  naming the AI that receives it -- its runtime and its connection -- and whose work goes along; and that it plans their
  day by itself, on which days, not before which hour, for how many runs of that AI a day. The policy decides the first
  with an action whose resource is that AI (`executive.today.read`, `runtime:<kind>`), so that a rule can keep one of
  them from ever having it. A CEO who runs on another AI by then is given nothing until the person allows that one:
  another provider is never chosen in place of theirs.
- **What is given** is Orbit Today's own list, in its own order, read a moment before the AI is asked: at most thirty
  things, one line each, under a label (`W1`, `W2`, …) beside records, missions, departments and repositories. A line says
  what the thing is called, where it is, why it is there, who waits, until when and which mission works on it. A
  description, a comment, a diff, an address or an id is never in it. What was written by somebody else stands in
  quotation marks, as data. Microsoft Teams is a choice of its own, left out until a person makes it.
- **One plan made by itself for each briefing**, its own record (`executive.day_plans`), bound to that briefing, to the
  CEO's appointment and revision, and to a digest of what was given. A run that was cut off by no fault of its own is
  asked for again; any other end waits for the person. Its run is a kind of its own (`conversation_runs.purpose`),
  admitted as `BACKGROUND` behind every review and every mission, and stopped once the person's day is over. Nothing is
  written as a message of theirs. It has no tool, no connector and no desk.
- **The AI advises, the server knows.** Of its answer are kept an order, a reason, the minutes a thing may take, a
  department that could do it, what a reason stands on, and what the CEO does not know. A time of day, a date, a count or a
  link it writes is not read: each thing's name, state, due date and address are Orbit's, as they are when the plan is
  opened, and so are the free times, laid out between what the person set aside already. A label or a department that was
  not given is left out, and the page says so. An answer that names nothing it was given is no plan.
- **Kept only while what it stands on holds.** With the account's things held, it is asked again: the CEO is in office as
  they were, the person still allows that AI, and each thing may still be shown. Else the result is thrown away.
- **What was written from a thing goes when that thing's text goes.** Today says which things it let go of -- a connection
  was ended, a place is watched no more -- through a port of its own (`TODAY_WRITINGS`), in the same transaction, and an
  answer in CEO Chat or a plan that was written from one of them loses its words with it: a summary of a thing says what
  the thing says. Text that Today lets go of for its age alone leaves an answer as it is: that is the person's own
  conversation.
- **Taking a plan sets times aside in the person's own day, and nothing else.** It approves no mission, no transfer, no
  mail and no outside action. *Give it to …* opens F5's preview, where all of that is decided.
- **The briefing never waits for it.** With no company, no CEO, no AI, no run left or an answer that cannot be used, the
  briefing stands, and Today says the first thing that is in the way and where it is put right.

### F7. A review draft is prepared, never posted

- **A rule about reviews is a rule of Automation.** *When a pull request in these repositories has waited for my review
  for N hours, have this department prepare a draft.* An event inside Orbit (`ReviewWaiting`) is made once for one version
  of one pull request, and addressed to one rule; its execution, template, grant, limits, policy decision and history are
  the engine's own. The rule is written and changed as one thing, which makes the source, the template and the grant it
  stands on. It says what it would do with the reviews that wait now, and it is off until its owner enables it.
- **It comes due by the clock.** Once a minute, and whenever a source was read, the reviews that wait are held against the
  rules; no webhook is needed. A review waits since it was asked for, where the provider says when (GitHub), and since
  Orbit first saw it, where it does not (Azure DevOps). A new commit rests for a quarter of an hour, because another
  often follows.
- **One draft per account, repository, pull request, head and place it left its base**, whichever rule came first, and one
  piece of work on a pull request at a time. The database holds both. What failed for a reason that passes is tried again,
  three times at most for a version.
- **The change is taken once, and pinned.** The control plane fetches the head by its id, with the sign-in the company's
  work uses and never the person's own that Today reads with, into a repository without a working copy. It finds where the
  change left the branch it goes into, as that branch is now, and writes what the work reads: the diff in parts, the files
  around it, the commits and, where commands may run, the repository as one file git clones from. Nothing of it is checked
  out or run there. It is handed over in `/input`, read-only, while the receiving department may read that repository.
- **Work about something nobody here has approved is confined.** It is an ordinary mission of an ordinary department: in
  the `NEW_WORK` class, never the lead's `REVIEW`, and never the Factory's. Yet whatever its employees may do otherwise,
  this work reaches no network -- its egress is refused before the policy is asked --, uses no connector and no web
  search, begins in an empty workspace with no cache, holds no credential, hires nobody, changes no policy and teaches no
  lesson. Nothing of it is ever put on a desk. Commands run only where the rule lets them, within the processor, memory
  and minutes the rule names. What the author of the pull request wrote stands in files; the mission's title, goal and
  brief say only what Orbit knows, and no name out of the change.
- **It holds nobody who is done with it.** The next work of its employee starts from a desk this work never touched, so
  handing the draft in sets them free, however long its owner takes to look at it; sent back, it is queued again. For the
  same reason an attempt of it that something outside stopped is made again by Orbit, twice in a row at most. Any other
  work holds its employee until it is accepted, and waits for a person after such a stop, as in 0.8.2.
- **A draft is held to the change.** One whose finding names a file or a line the change does not show is not taken, and
  is told what is wrong with it. The line itself is put beside each finding by Orbit, and so is the list of the commands
  that ran, from its own record. Once handed in, the pull request is read again, and the draft is shown only if it still
  waits for that person at that head and base.
- **It stops for what would have kept it from starting.** The request, the head, the base, the rule, the grant, the
  template, the policy (`review.prepare`) and the department's access are asked when the change is taken, when the
  mission is made, while it runs and before the draft is shown. A new commit or a moved base makes a draft one of a
  version before, and the new version is prepared. A review given, a pull request closed, a request taken back, a rule
  switched off, a grant revoked, an access closed or a connection ended stops the work through the cancel Work has.
- **The draft is the person's.** It stands on the pull request's page in Today and on its mission. They read it, write
  their own beside it and copy that. Nothing posts it, and there is no button that would. That it waits to be accepted is
  the pull request's own row in Today, not a second thing to do.

### F8a. One durable way to push a branch and open a pull request

- **One path, and one writer.** The pull request tool of a Factory order writes nothing: it proposes, under
  `repository.pull_request`. What is let go is carried out by one worker of the server, with the sign-in the company's work
  uses and never one a person made for Today. `ConnectorWrites` keeps the pull requests of everybody else as they were and
  knows nothing of the Factory any more. The effects of one step -- a merge, a deployment, an external database write --
  keep `ExternalEffectsService` and the same tables; no driver for them ships, and the unconfigured one says so.
- **The commit is made before anybody decides.** A proposal pins the repository by its provider's stable id, the base commit,
  the verified tree, the digest of the patch, both branches, the title, the description, the draft state, the files touched
  and the project binding's revision. The server fetches that base into a repository of the moment, applies the patch to an
  index, compares the tree with the verified one, and takes author, time and message from the proposal. So the same proposal
  is the same SHA on every server and at every try, and a branch at that commit is there because of that proposal: no
  address, title or word of a CLI has to be believed.
- **What a change touches is read from git's two trees**, never from the text of a patch. Held apart are the paths the
  project names and, always, what decides how changes are built, checked and reviewed. Such a change is refused, or put
  before a person with those files named, as the project says. A symbolic link or a submodule is refused.
- **The rules are the server's.** The provider says which branch is the default and which are protected. The binding says
  which repositories, which base branches, what a branch begins with, what is held apart and whether a verified change may
  go by itself. A proposal keeps the revision it was decided under; the current one governs. A field of the binding that
  nothing reads would be a promise nobody keeps: eight of 0.8.2's are gone, and `environments` is held to.
- **A branch's name is git's to judge, before anybody out there is asked.** It becomes a part of what git is told to do, where
  a colon would make something else of it than a branch, and a star every branch there is.
- **The newest verification of a candidate says what is known of it, whichever way it went.** One that fails takes the pass an
  earlier one gave the very same tree, and a proposal that waits on that pass is over.
- **`deny` stops, and no approval is made up.** A pull request goes without a person only when the policy allows it, the
  installation sets `ORBIT_WEB_FACTORY_AUTO_PR`, the binding lets it, the target fits, the independent verification passed
  and nothing held apart is touched. Everything else waits for the approval of exactly that commit on that branch.
- **The approval is spent and the intent stored in one transaction**, and nothing is asked of the network in it. What has to
  be looked at out there first -- the base moved, the branch is there -- is looked at before, with no transaction held.
- **Two steps, each asked for again, each under a lease.** The branch, then the request. Before each: the order and its
  work still stand, the Factory is not suspended and was not since this was let go, the policy, the engineer's access,
  the binding, the verified tree; then the repository itself. Whoever wins the lease writes down the try, sends one
  thing, and may write what came of it only while the lease is still theirs. A branch is only ever made, never moved,
  and never the default or a protected one. "The branch is there" and "the request is open" are recorded apart.
- **What nobody answered is read, and not sent again.** For four minutes "nothing is there" proves nothing: it may still be
  under way. (A request that waits two minutes for its turn is given up unsent, so nothing of it sets out later.) After
  that, the request is there and is taken for it, whoever pressed the button; or the branch is, at that very commit, and the
  request alone is opened once everything was asked again; or neither is, or something else is, and a person is asked in
  Needs me. They look, which only reads, go on, leave it, or call it off.
- **What it stood on is gone.** A base that moved and another candidate end a proposal, which says so, and the change is
  verified again on the new base. Work that is called off, an access taken away and a rule that no longer allows it end it too.
  While the Factory is suspended it waits, and once the Factory goes on its owner says whether it is still to be opened.
  Reading back stays possible throughout, and nothing out there is ever removed: a branch that was pushed stays, and is named.
- **A candidate has one request, and a repaired change one of its own.** The same verified tree is not proposed a second time
  in a repository, under whatever name and whatever was proposed in between. To write a repaired one over the earlier branch
  would be to change what somebody may be reviewing: the earlier request is recorded as replaced and is left as it is.
- **What is refused on a decision names one that can be looked up.** A refused command takes back everything it wrote; the
  policy's decision that refused it is written again beside the refusal.
- **There is one place where it is dealt with**: the work order on its mission's page, which says where it stands, when it goes
  on by itself and what may be done. Needs me, Today and the approval lead there.

### F8b. CI counts only for the exact revision

- **The list is the owner's, on the project.** The checks that have to pass stand on the binding, each by its provider, its
  repository and its own id there, chosen from what the repository has, and held to one version of its file where the owner
  says so. One whose provider is not its repository's is refused as it is written. The current binding governs: what it asks
  for from now on is asked of work under way, and what it asks for no longer is not held against it. A list a caller sends
  along is no list at all, and an empty one never passes.
- **The server reads, and nobody's word is evidence.** A look takes in the pull request, where its two branches stand, and
  the runs of the very commit that was verified, on this branch of this repository. A webhook has a look come sooner, and
  what it says of a run is never taken. What a person enters (`POST orders/:id/ci-receipts`) is a note beside what was read;
  the body may not call itself trusted, and the table refuses a row that does. A look needs no right to write, and starts,
  stops and writes nothing.
- **A run proves something of what it ran on, and of nothing else.** Two ways, and no third: it built the verified head
  itself; or a merge whose two parents are exactly the pinned base and that head. Azure DevOps names the commit it built,
  and that commit is read. GitHub names only the head: its test merge is read, and counts when that pull request was the
  branch's only one, has gone onto the branch it was verified for since before the run was started, and that branch still
  stands where it stood. **What a run tested is settled once, one way or the other**: what is there after the branch moved
  on, or after the pull request was put elsewhere and back, says nothing of what was there then. What nobody can tell any
  more *does not count*, with why; a run of the branch itself settles it.
- **The newest run speaks**: by its number, and within one run by its try. A number of tries is never compared across runs.
  While the newest failed or has not ended, nothing older takes its place, whatever it ran on; a success that proves nothing
  is passed over for the newest one before it that proves something. Only success counts.
- **A look is whole, or it is nothing.** A page that cannot be read takes the whole look back, so an answer that is missing
  is never taken for a run that is not there; a list too long to follow to its end is one that cannot be read. One that
  began before the last that was kept is dropped. What could not be read is said beside what is known, and a check that the
  last look did not ask for is *not read yet*, never *no run*, whatever an earlier one had found of it.
- **Its time is kept with it.** From the moment it is open it is read again after as long as nothing has moved for, between
  one minute and a quarter of an hour; once an hour when nothing is under way; and for two weeks. Whoever looks meanwhile
  puts none of that off, and a try that came to nothing rests like one that worked. What a webhook says while a look is under
  way has it read again at once. Whichever server comes next goes on where the last one stopped, and nothing is written for
  it.
- **A provider that asks to be left alone is.** It asks that of a sign-in, not of a page that wants to know something: until
  the time is over nothing goes out with that sign-in, for the minute's round, a webhook, a person and an acceptance alike.
  The rule stands where every request with a sign-in goes out, so it holds for Today, the reviews and Teams as well.
- **Two gates, so neither waits for the other.** The independent verification lets a candidate be proposed, and what it ran
  is told from its own record: one that calls itself so and was entered by anybody else is refused. A hand-in is held to a
  pull request that stands for the work, and to no check that failed: that is the engineer's to mend. What still runs is not
  theirs to wait for: the result is taken, and waits at its provider. A diagnosis is taken as one, says what it lacks, and
  never claims the target.
- **Read once more as it is accepted.** The pull request and its checks are read before the transaction, and it judges what
  that very look brought. Short of its target it is refused with what is missing; not readable now, nothing is accepted
  either. The order keeps the delivery as it was judged and the database lets nobody change it: a later commit, a later run,
  a list that grew or a step of the engineer's that was still on its way rewrites no acceptance, and nobody follows that
  pull request any more. A hand-in that is sent again is the one that was taken, and is told so.
- **One standing, and whose move it is.** One pure function derives nine steps apart -- verification here, approval, branch,
  pull request, reading back, checks, release, acceptance, company record -- with what is short of the target and who moves
  next: the owner, the engineer, Orbit Web or the provider. The mission's page, the hand-in, Needs me and Today read that
  one. In Today a result whose checks still run is the provider's move, and one whose pull request waits for its owner's
  approval says to decide on that first. It is the provider's move only once Orbit Web has asked it for every check, and
  only while each gets going by itself: one that waits there for somebody to let it run, and one that nothing has started
  within half an hour, is the owner's to look after. A provider that does not answer is Orbit Web's to ask again; a sign-in
  that is not let in, or a repository that is another now, is the owner's to put right. Which pull request stands for the
  work follows from its candidate, so work that goes back to a change verified before goes back to that one's.
- **A merge is held to the same thing**: the order's own pull request, at its commit, onto its branch, with its checks
  passed. It is read again before the approval is spent and before it is sent.
- **A release is what was carried out, not what is said of it.** `STAGING_VERIFIED` and `PRODUCTION_VERIFIED` ask for all of
  the above and for a release of that commit that was approved, carried out and confirmed, and then seen to be well there by
  its owner. The commit that merged it counts too, where its files are the very ones that were verified. What was sent to a
  place last is what runs there, whether or not anybody looked since and whoever's work it was: a later release or a
  rollback takes an earlier one's place, and the same release may be asked for again. (Work that goes on to production only
  passes through staging: other work may follow it there.)
- **A release that gives way does so with the one that takes its place.** Both are written down in one transaction, so one
  that is refused takes nobody's place; and one that gave way is not sent, however far it had come.
- **No work is given a target nothing here can bring it to.** Orbit Web ships a driver for pull requests, and none that
  merges, deploys or migrates. So on an installation as it comes the two targets beyond a pull request are shown closed with
  why, and a transfer that asks for one is refused; the Factory's writes to outside databases belong to those targets and
  wait with them. A driver says itself what it carries out, and one that is bound opens them. Work that is to come to a pull
  request names its project when it is transferred.
- **What it cannot see.** GitHub does not say which merge a run tested: a base branch forced away and back between two looks
  is noticed only if GitHub lists an event for it on the pull request, or tries its merge again. Azure DevOps names the
  commit, so nothing has to be concluded there. What somebody does at the provider in the seconds between the last look and
  the acceptance is not in it: the record says which commit, which runs and which revision of the project were judged. A run
  that waits for a machine that never comes is under way as long as its provider says so, and so is one that was deleted
  there before its end was read, until a newer one speaks. What was sent to a place without Orbit Web is not known here.
- **What stays with one server.** A provider's wish to be left alone is remembered by the server that heard it: another
  one beside it asks once more, and hears it itself. Which of two looks is the later goes by the clocks of the servers that
  made them.
- **What does not come back by itself.** Work that was given for staging or production while something here could carry a
  release out, and nothing can any more, waits for a release nobody can make. Its owner is told so as they ask for one; it
  ends with that work called off, or with a driver that is there again.

### F9. Microsoft Teams, through one app of the installation's own

**One app for everything Microsoft.** The person who set Orbit Web up registers one app in Microsoft Entra and enters its
two ids in **Settings › Connections**. Teams, Outlook mailboxes and signing in to Orbit Web all go through it. Orbit Web
asks for delegated permissions only, each when it is needed. It holds no permission of its own at Microsoft, and no client
secret.

| What for | What the person allows | When it is asked for |
|---|---|---|
| Signing in to Orbit Web | `openid`, `profile` | at the button on the sign-in page |
| Messages sent to them | `Chat.Read`, `offline_access` | as the account is added |
| A channel | `Team.ReadBasic.All`, `Channel.ReadBasic.All`, `ChannelMessage.Read.All` | when a channel is chosen |
| Sending a message a person approved | `ChatMessage.Send` | when the person lets that account send |
| An Outlook mailbox | `Mail.Read`, and `Mail.Send` if it may send | as the mailbox is connected |

- **A certificate, made here, in place of a secret.** Orbit Web makes the key pair and signs the certificate itself (RSA
  2048, SHA-256, one year). The private key is sealed and never handed out; what the person carries to Entra is public.
  Each request to Microsoft's sign-in carries an assertion signed with it (PS256, `x5t#S256`).
- **Nothing of Teams is offered before Microsoft said the app works.** The check asks for a token of the app's own and
  drops it: that proves the app's id, its directory and the certificate belong together. A refusal is told by its cause.
- **Only the first account set up here may enter, change or remove the app.** Whoever could change it could change whom
  every person gives their consent to. The others use it; they are told to ask, and not whom.
- **Another certificate waits beside the one in use** until Microsoft says the app has it. A person's sign-in belongs to
  them and to the app, not to a certificate, so nobody signs in again. It is asked for thirty days before the old one runs
  out, in Settings and on Orbit Today.
- **Another app starts over.** Its people consent again, and until they do each account and mailbox says what it waits
  for. Removing the app ends the Teams accounts with what was found through them. Both say first how many they touch.
- An organization that lets nobody allow an app by themselves has an administrator who can: Orbit Web gives a link to send
  them. They need no account here, and nothing here waits for them.

**An account is one verified identity, and a person may have several.** The rules of F1 hold, with the directory's id and
the object id as the identity. Up to ten accounts belong to one Orbit account, each with its own sign-in, state and end;
all of them are the same person's, and what reaches any of them reaches one day.

- The browser goes to Microsoft and comes back to a page of Orbit Web's own, which keeps the answer for that tab alone.
  The sign-in is finished once, by the Orbit Web session that began it, within ten minutes (authorization code, PKCE, a
  state kept as a digest, and a nonce). Who signed in is read from Microsoft's own token, never from an address.
- Signing in again as somebody else is refused: that is another account to add.
- There is no program that keeps this sign-in, so Orbit Web does. The refresh token is sealed on the connection's own row
  and sealed again each time Microsoft replaces it; an access token lives in memory only.
- A guest's chats in another organization are not read: that is another directory, and another sign-in.

**Signing in to Orbit Web with Microsoft** is a switch on an account, off until its person turns it on with their Orbit
password. The account is found by directory and object id. It makes no account for a stranger, one Microsoft account opens
one user only, and the password keeps working. Removing the account, or its app, ends it.

**An Outlook mailbox** goes through the same app, unless the operator set a registration of its own for mailboxes. Microsoft
names on a token everything its person ever allowed the app, whichever sign-in asked for it. So a mailbox sends only if its
person asked for that on the mailbox: a permission they gave elsewhere opens nothing.

**A conversation is one item.** The work is a conversation in which somebody wrote to the person after they last caught up
with it. A round begins with the first message that waits and ends when they answered or read it in Teams, or say here
that they are done with it. Ten messages are one notice; a mention gives one of its own. Being told needs no AI, goes no
further than Orbit Web, and respects the quiet hours: the notice waits, the item does not.

- **Microsoft calls Orbit Web; Orbit Web does not keep asking.** An app may look for new messages once a day, and is told
  of them in between. A subscription without message content wakes a read of that one conversation by its id, with the
  person's own sign-in. It is renewed before it ends and made again when it was lost, and one whole reading a day finds
  what no call told. Where Microsoft cannot reach the installation, Settings says so.
- **A subscription is for a place, not for a person here.** Microsoft keeps one of an app for a person's chats and one for a
  channel, whoever asks. So one is made for each place, whoever watches it here is woken by it, and each reads with their
  own sign-in. When the one who asked for it stops watching, another who still watches takes it on.
- **A call is held to an address nobody can guess and to a secret, and is believed for one thing only: that it is worth
  looking.** It is kept ("this conversation, again") before it is answered, and answered at once. Twice, late or in the
  wrong order it is one more look, and a conversation is looked at by its id at most once in thirty seconds.
- **What nobody tells is looked for when it matters.** Microsoft tells no app that a person read something. Orbit Web looks
  when they come back to Today, before it reminds them, and once a day. In a channel no app can know it at all, so only
  what names the person is brought, and it stays until they answer in that thread or say that they are done.
- **A plan outlives the reading of a message.** What the person pinned, or marked as waiting for somebody, stays until they
  are done with it; what they put off or set time aside for, until they answered it. Done names the last message the page
  showed: if more was written since, it is refused and the page shows it.
- **What is kept is who, where and when, and the first 200 characters of the one message that says why, while it waits.** The
  conversation is read live when it is opened. Its text is never in an event, a log, a job or the page's stream.

**An employee reads a conversation it was let, and no account.** A person lets a department or an employee read conversations
of one of their accounts, by name and for a time; nothing is let by default, and a person's words are not a company's
because the person works there. The grant goes through the one resolver of access (company, department, employee, the lead
that engaged an assistant), as a mailbox's does: an employee's own takes the place of its department's, and the company's
ceiling holds over both. Two tools read, live and with the person's sign-in, one conversation at a time. Each read is
decided by the policy (`teams.read`) and recorded by the conversation's key. What was read is fenced as data, and is what an
experience note may rest on, so a note goes when the right to read goes.

- **The people who write there are not told that an employee reads it.** Teams has no way to say so for an app that reads
  with a person's own sign-in. The page where a conversation is let says it, and so does the guide.

**What is written may start work.** A source of events listens to one conversation, for good.

- **One event for what was said in one go.** Somebody writes three messages where one was meant. An event is kept once
  nobody wrote for a minute, or five minutes after the first, by a sweep that goes by the clock; so ten messages are one
  piece of work, and one message is one within two minutes.
- **It carries facts, never the text:** who wrote, where, when, how many, whether it names the person and whether they
  answered since. A rule cannot match on words, and no words of a stranger are ever in a mission, a job or an event. The
  work is told where to read, and reads as it was let.
- **It rests on the right to read.** Whoever the work goes to must be let read that conversation when the rule is written,
  when it is tried, and again when it starts. The CEO, who has no tools, can be given none of it.
- What the person writes, what an app writes and what Orbit Web writes for them is no event. So the depth of a chain of
  causes is always nothing here: everything automated work would write to a chat waits for a person first.

**An employee may propose a message, and Orbit Web sends it once.** It is an e-mail's protocol (0.8.2), with what a chat adds.

- **An approval is of the account, the chat, who is in it and the very words.** A chat's name says little of who reads it, so
  its people are read before the person is asked and again before it goes: somebody new sends it back to them. The person
  may put it in their own words, which is another request in the place of the first.
- **What let it be proposed is asked again each time it comes nearer:** the grant, the account's permission at Microsoft
  (`ChatMessage.Send`, asked for only when its person lets that account send), the policy, the employee. `teams.send` waits
  for a person by default. A policy may let messages go by themselves, but never those of work that a rule or an outside
  system started: Orbit Web answers nobody by itself.
- **Three outcomes.** Only a refusal Microsoft states is a message not sent. No word, a word nobody can read, or a server
  that stopped in between is *unknown*, and unknown is looked for in the chat -- a minute later, and four minutes after
  that -- and never sent again. Found, it was sent. Not found, a person says; Today asks them, once nobody else can know.
- **The key that stops a duplicate lives as long as what it protects.** One piece of work says the same words to a chat once,
  held by the table and not by a job that is cleaned up after two weeks.
- The text and the names of the people are kept for thirty days after a message is settled. The record of what was approved
  names the chat by its key, and its text and people by digests.

Messages are proposed to chats only. Sending to a channel is another permission, and a channel's readers cannot be listed as a
chat's can.

There is no Teams app package, tab or bot, and a personal Microsoft account has no chats Orbit Web could read.

### What goes on by itself is seen in one place

Nine things go on while nobody looks: reading GitHub and Azure DevOps, reading Teams, the briefing, reminders, the CEO's plan,
rules, drafts of reviews, the Factory's deliveries, and what is on its way out. *Settings → Activity* (`GET /api/activity`)
answers three questions of each: does it do what I asked of it, what has stopped and why, and where do I put that right.

- **It is a place to look.** It decides nothing and writes nothing; it asks the owners of these things. Everything on it is
  switched, settled and put right in the one place that is its own, and its line leads there. One thing had no other place
  and stays here, as in 0.8.2: what Orbit Web gave up on is tried again.
- **Off is not "never set up", and what is on but cannot do its work says what is in its way.** The CEO's plan is made from
  the day's briefing: with the briefing off it says so, and leads to that switch.
- **One cause is one trouble**, with everything it stands in the way of, and since when. What Orbit Web goes on with by itself
  is told apart from what waits for a person. Work that was given up is a trouble only while what it was for still waits.
- **What the policy withholds is named as withheld.** The page follows the account and asks again and again, so a "no" to it
  is no refusal to record.
- **The log is read from the records of those who ran it** (`GET /api/activity/log`); there is no second one. A line says what
  it was about, when it was due, how long it took, how often it was tried and how it ended. Where something was recorded in the
  audit, it leads to everything that was recorded together (`GET /api/governance/audit?correlation=`). What is said of a
  failure is Orbit Web's own sentence, or one that went through the filter everything it keeps of a failure goes through;
  nothing that was written in a ticket, a message or a change is in it.

### Each thing is switched off by itself, and nothing goes out by itself afterwards

| What | Where it is switched off |
|---|---|
| Reading GitHub and Azure DevOps | *Settings → Today*, "Read what I watch on a schedule"; one source paused, or its account disconnected, in *Settings → Connections* |
| Reading Teams | the account's chats paused; the account disconnected; the installation's Microsoft app removed |
| Briefing · reminders | a switch each in *Settings → Today* |
| The CEO's plan | the plan, and what the CEO is given of the day, in *Settings → Your CEO* |
| Rules · drafts of reviews | the rule disabled or retired; its source paused; its grant revoked; the conversation it reads taken back |
| The Factory's pull requests | a project's own switch for those that go by themselves; the Factory suspended; the Factory turned off |
| Messages employees propose | sending taken back from the account; proposing taken back from the employee |

- **A switch deletes nothing.** What ran before is in the log and in the records as it was.
- **On again, a thing goes by what is so now and makes up for nothing it missed.** An event is held against the rules that were
  on when it came. A briefing of a morning it was off is not written. A review that still waits long enough gets its draft,
  once.
- **What was let go before does not write outside by itself afterwards.** What waits for its next try is asked about at the
  moment something it stands on changes, and not only at that try: a right that was taken away and given back in between
  would never be missed. What may not go any more ends there and then, without asking a provider anything.
  - *A message* that was approved is called off when its account may send no more, and when its employee may not propose it
    any more: their right to, or their department's, its conversation, a rule, their employment, the policy. A sign-in that
    was begun before sending was stopped brings nothing back: a sign-in is used for what was asked with it, and for what the
    account may when it is finished.
  - *A pull request* that was approved, or let go by a project's own switch, and is not open yet when the Factory is suspended
    is put before its owner once the Factory goes on. Its intent keeps how often the Factory had been suspended when it was let
    go: a count and not a time, because the clocks of two servers settle no order. While the Factory stands still nothing of
    its runs out of time, and no page names an hour at which it goes on. (The Factory is stopped before its engineer and goes
    on after them, so nobody who looks in between finds one whose engineer is gone.)
  - *One that went by a project's switch alone* ends with that switch and does not come back with it. The history of the
    project's rules, which nobody changes, says whether they let it go all the while; a switch that was off for a minute was
    off. A person's word on it counts from when it is given. `ORBIT_WEB_FACTORY_AUTO_PR` is asked about when a server starts.
  - With its engineer's access, their employment, its work or the policy, whatever still waits ends as well.
- **Reading back goes on**: what may be out there already is looked up, whatever is switched off, and nothing more is written
  for it. A pull request that is found open then is told as what it is.
- **Work that was called off, or failed, holds nothing.** An order's own record hears of an acceptance and of nothing else, so
  how it stands is told by its work. In 0.8.2 an order whose work was called off was under way for ever, and the Factory could
  never be turned off again.

### One contract for a request

- **A body is one table: its fields, and what each must be** (`packages/contracts`). All that is wrong with it is said at once,
  each field by its name and never with its value. A field nobody knows is refused and never dropped: a limit that was written
  wrong would otherwise be a limit nobody holds to. What needs more than the body to be judged is its service's.
- **An id that names nothing here is a 404**, in a body as in an address, and so is one that is no id at all. What is another
  account's is answered word for word as what is not there.
- **Reading changes nothing.** A GET leaves every table as it was, but for the heartbeat of what runs meanwhile and the record
  of who looked at whose performance.
- It is asked of every route the running application declares, so a route that is added later is held to it as well.

### What a database shows is decided where its rows are read

The Factory's engineer reads a project's PostgreSQL through a broker: one `SELECT` at a time, of the tables a person allowed,
read-only and bounded. A connection may name the column by which only one tenant's rows are shown, and columns that are masked.
0.8.2 held both against the *result*, by the names the query itself gives its columns.

What a read has to keep is one sentence: **an answer is the same whatever is in what may not be shown** -- another tenant's rows,
what stands behind a mask, a table or a function nobody approved. The rest follows from it.

- **In the place of each table a query reads stands what the connection may show of it**: the rows its filter lets through, and
  its masked columns as their masks. No alias, join or expression steps around that.
- **A statement is taken apart as PostgreSQL takes it apart**, and what cannot be is refused. A checker with a reading of its own
  is walked past: `SELECT salary AS as FROM payroll`, a comment that a carriage return ends, a function that is called by a
  field's name. Every relation is held against the list of allowed ones, wherever it stands: after a comma, in parentheses,
  behind `TABLE`, or under the name of a CTE.
- **What only the database can tell is asked of it before the read runs**: which table a bare name is, and whether a function of
  its own goes by a name of PostgreSQL's. The table that was found is what is read, by its whole name.
- **A limit that cannot be proven of a table lets none of its rows be shown.** Where rows are filtered, a table without that
  column is refused.
- **What a database says of a value is a value of its**: an error that quotes one is named, and the value is left out.
- **How a query would be run is told of tables that are shown whole.** That goes by every row of a table, so with a condition
  that guesses at one the way PostgreSQL takes is an answer.
- **The sentence itself is tested.** Two databases that differ in nothing but what may not be shown are asked more than a hundred
  questions, and answer them alike to the word. Each of these questions tells the two apart when the same reader puts it to
  PostgreSQL directly. A third holds what may be shown and nothing else: what may be asked is answered as PostgreSQL itself
  answers it there -- two columns of one name are both told, a value that is not there is told as none, a date as its own day.
- **A capability's command goes the same way**: to the databases of the order's project only, under the same filter, masks and
  rule for what may be given to an AI provider.
- **What is put away leaves no password behind.** A sign-in that is replaced, refused by the database or archived with it is
  removed from the machine.
- *What it does not do.* A view and a function a person approved read what they read, and an operator or a cast that the
  database's owner made does what it does: neither the filter nor the masks nor the list of tables holds inside them. And two
  masks may be alike where the values are not, so an answer that compares, joins or groups by one says so.

## Who may do what

| Actor | Reads Today | Connections, scopes, limits, rules | Synchronizes | Plans the day | Creates a mission | Pushes, opens a pull request |
|---|---|---|---|---|---|---|
| The account's owner, in a browser session | yes | yes; of the first account set up here, the installation's Microsoft app too | asks for it | yes | confirms one | approves one exact action |
| A background job of Orbit Web (a service principal, named) | no | no | yes, while the source, its connection and `today.sync` allow it | fires reminders that are due | no | runs a stored intent, under a lease |
| A trigger rule, under the owner's grant | no | no | no | no | one review draft per claim; one per event of a Teams conversation; inside the grant | no |
| The CEO's model | only the labels it was handed | no | no | proposes | no | no |
| An employee (a department's AI) | no; a Teams conversation it was let read, live | no | no | no | only as its work already allows | no; may propose a message to a Teams chat |
| The Factory engineer | no | no | no | no | no | proposes one, for its own order |
| An Enterprise API client | no | no | no | no | as in 0.8.2, never through Today | no |
| A webhook's sender | no | no | wakes a read | no | as in 0.8.2, through its own rules | no |

New policy actions. Every one is refused to external systems, and all but the last two to agents. A policy allows or denies
them; none but `teams.send` can be sent to an approval, and none grants what another action guards. Reading Today is decided on every
request and recorded only when it is refused: the page is read many times a day, and a line for each would bury the record.
Everything that changes something is recorded either way.

| Action | Who, at most | Guards |
|---|---|---|
| `today.read` | people | reading Today, an item, a briefing |
| `today.source.manage` | people | connections, scopes, schedules, pause, resume |
| `today.plan.change` | people | pin, order, slot, snooze, waiting, preferences |
| `today.delegate` | people | confirming a delegation or a link |
| `today.sync` | people and services | reading a provider for a source |
| `executive.today.read` | people and services | giving what waits for a person to the AI their CEO runs on, which is its resource |
| `executive.plan.prepare` | people and services | the CEO's daily plan |
| `review.prepare` | people and services | preparing a review draft |
| `teams.read` | people, services and employees | an employee's reading of a Teams conversation it was let read, which is its resource |
| `teams.send` | people, services and employees | a message to a Teams chat; a person approves it, unless the owner's policy says otherwise |

Lock order is ADR 0064's: capacity, then an account's audit chain, then its rows. A long job holds a lease with its own id,
and what it writes back is written only while it still holds it.

No transaction is held across a network or a model call. What has to be asked of somebody else is asked before one opens,
and what they said is judged again inside it, in its turn. Every test file that starts a server holds to that: it fails when
a program was started, a provider or a mailbox asked, or an AI set to work inside a transaction, whatever else it tests
(`testing/outside.ts`). That is how two places of 0.8.2 were found: giving work that brings a repository asked GitHub or
Azure DevOps with the account's records locked, and a run's record asked the programs here for their versions.

## F1 to F9 against the source

Paths are under `integrations/orbit-web/apps/api/src/` unless they start with `packages/` or `apps/web/`.

| | In 0.8.2 | Missing | Reused in 0.9.0 |
|---|---|---|---|
| F1 | One sign-in per provider for the installation: `modules/github`, `modules/azure-auth`, `infra/process/env.ts` | An identity per account, scopes, isolation | `common/login-flow.ts`; the one-browser rule of `modules/connections/connection-sign-in.service.ts` |
| F2 | Repository and branch lists (`modules/sources`); connector tools that print text for a model | Typed reading of issues, reviews and work items; cursors; reconciliation | The lease and cursor design of `contexts/email/application/mail-sync.ts`; the verified hooks of `contexts/automation` |
| F3 | Needs me, approvals and pending reviews on three screens | One place, one order, outside work | `contexts/work/application/pending-reviews.queries.ts`, `contexts/work/infrastructure/decisions.ts`, `modules/governance/approvals.service.ts` |
| F4 | Schedules that create missions | A briefing, reminders, a personal plan | `contexts/work/domain/schedule.ts`, `JobQueue`, the due-job design of `contexts/objectives` |
| F5 | `MissionsService.create`, templates, the CEO's confirm, Factory requirements and transfer | A preview with a digest, a link that is unique per decision | All of them, unchanged as authorities |
| F6 | CEO Chat with `R`, `M`, `D` and `G` labels, tool-less runs (`contexts/executive`) | Work labels, a plan on a schedule, `BACKGROUND` admission, a budget | The context, the runner, admission and the runtime proofs |
| F7 | Event sources, rules, grants, templates, executions (`contexts/automation`) | A rule that comes due, a claim per head, a snapshot, findings held to the diff, work that is confined | The engine, the staged inputs (`research-inputs.ts`), `access-watch.ts`, the way the mirrors fetch (`modules/sources/safe-fetch.ts`) |
| F8 | Intents, attempts, leases, readback, receipts and gates (`contexts/factory`), proved with fakes | A real driver, one path, server-side CI evidence, a gate on the exact head | The tables and the protocol; `connector-writes.ts` for building the change |
| F9 | Microsoft as a mailbox only (`contexts/email`): OAuth, sealed tokens, per-mailbox grants, a send that is reconciled | Teams as a connection, a source, a notice, a trigger, a sign-in | The mailboxes' OAuth, sealing, grants and outbound protocol; F1 and F2's identity rules and reading engine |

## Behaviour that changes from 0.8.2

| Situation | 0.8.2 | 0.9.0 |
|---|---|---|
| The action that decides a Factory pull request | `connector.write`, allowed by default: opened at once | `repository.pull_request` |
| `ORBIT_WEB_FACTORY_AUTO_PR` unset | on | off: the owner confirms |
| The policy says `require_approval`, the flag is on | opened at once | waits for the approval |
| The policy says `allow`, the flag is on | opened at once | opened only if the binding allows it, the target fits and verification passed |
| The policy says `deny` | refused | refused |
| The base branch moved | rebuilt on the old base and opened | the old decision is void; the candidate is verified again |
| An answer lost after the push or after the request was made | an error; a retry is refused because the branch exists | `UNKNOWN`, read back, linked or finished under a new lease, or Needs me |
| Work that names no project | opened at once | goes no further than Local Verified: a target beyond it needs a project, and the transfer says so |
| A project's protected paths | read from the patch's text, so a name git quotes was missed; `docker/**` matched nothing | read from git's trees, with `*` and `**`; what decides builds, checks and reviews is held apart always |
| "Allowed environments" of a project | kept and signed, and nothing read it | a deployment, a rollback or a database write elsewhere is refused |
| Suspending the Factory while its work is paused | refused | done |
| A pull request that was let go and is not open yet when the Factory is suspended | goes on by itself once the Factory does | its owner says then whether it is still to be opened |
| An order whose work was called off, or failed | shown under way for ever; the Factory could never be turned off again | says so, and holds nothing |
| Suspending the Factory without saying why | recorded as "Suspended by owner." | recorded without a reason |
| `trusted` on a CI receipt | the client says | refused; what a person enters is a note, and the server reads the runs itself |
| `requiredWorkflows` | the caller of `propose` says | on the versioned binding, the owner's (`gateDefinitions`, which nothing read, is gone) |
| Accepting `PR_VERIFIED` | verification receipts only | the tree, the pull request and required CI, green on the verified commit, read again right before |
| Accepting `STAGING_VERIFIED`, `PRODUCTION_VERIFIED` | verification receipts only | that, and a release of that commit that was carried out, seen to be well, and is the last that was sent there, by whatever work |
| A release proposed after another of the same work | the earlier one gave way even when the new one was refused, and could still be sent when it had been approved | both or neither; one that gave way is not sent, and nobody is asked for it any more |
| Choosing one of those two for new work | offered by the policy alone, though nothing on the installation could carry a release out | offered where a driver carries it out. Orbit Web ships none: both are closed, with why, and the Factory's writes to outside databases with them |
| Saying that a release is well (`releases/:id/verify`) | any body, of any release | what was seen there, of one that was approved, carried out and confirmed |
| Deploying the same again after something else took its place | refused as a duplicate, for ever | a new proposal, with an approval of its own |
| A step recorded after the work was accepted or called off | set the work order back | refused (`order_over`) |
| Handing in work whose pull request has a failed check | taken | refused with which one failed and where; a diagnosis is taken as one |
| A hand-in sent again because its answer was lost | refused as another attempt's | told which revision it is |
| Choosing a runtime for work that is over | the engineer's profile was changed for nothing | refused (`order_over`) |
| An owner's decision on work, and a lead's plan | took the work before the account's audit chain, and could meet whoever records something of that work | the chain first, as ADR 0064 has it |
| A `git_merge` | the caller's numbers | the order's own pull request, its commit and branch, its checks passed; read again before it is sent |
| A pull request by a connector outside the Factory | `connector.write` | unchanged |
| A wrong, unknown or missing field in a request to the Factory or its databases | dropped without a word, or a 500 | 400, each such field by its name |
| An id that is none, in an address | 500 | 404 |
| A list under an order or a database that is not there | an empty list | 404 |
| Registering a database with a row filter, masks or schemas that are written wrong | registered without them | refused |
| A query that gives a masked column another name, or reads a table without the row filter's column | shown as it is, whoever's rows they are | masked; refused |
| A table that was not allowed, named after a comma, in parentheses, behind `TABLE` or as a CTE; a function that was not, called by a field's name | read; run | refused |
| A database's error that quotes a value of its | passed on | named, without the value |
| How a query would be run (`EXPLAIN`) | told of every table, with what is expected in it | told of tables that are shown whole; refused of others (`plan_not_shown`) |
| Two columns of one name in an answer, a value that is not there behind a mask, a date | one of the two; `[redacted]`; a moment, which could be the day before | both, the second as `sum_2`; none; as the database writes it |
| A look at a schema | every table's name, columns up to the 500th without a word, no key and no reference | the tables that were approved, each whole; the others by name, to be asked for; keys and references |
| A write to an outside database whose condition stands in a comment, a string or a query in parentheses | taken for one with a condition | refused |
| A capability's command | went to databases outside the project, and past its rule for what an AI provider may be given | held to both |
| A capability that was drafted | nothing in the product could try one, so none could be turned on | its owner tries it on a database and turns it on |
| A capability for one project, or for one engineer | anybody's work orders could use it | is for those it says, and a draft for one project names it |
| Ending a capability a second time, and taking one back | the first reason was written over; any earlier version came back | refused (`capability_over`); a version that was in use comes back, or none (`no_version_before`) |
| A writer's sign-in the database refuses; one that is replaced; a database that is archived | 500; the password's file stayed on the machine | 422 `write_credential_refused`; it is removed |
| Changing the engineer's profile | web search went off, a plugin that was taken away came back, and it could be moved to another AI | what was changed, and nothing else |
| Giving the Factory a requirement | an exclusion, a risk, a criterion and two reasons were filled in, and recorded as the owner's | only what they said; at least one thing it is held to has to be said |
| The databases and AI providers a project allows, and what it may spend | held to, and shown nowhere | on the project's page, where the first two are chosen |
| Archiving a database, revoking, retiring or taking back a capability, suspending the Factory, turning it off | at once | asked once more |
| Giving work that brings a repository, while GitHub or Azure DevOps answers slowly | everybody else of the account waited, for as long as the answer took | asked before anything is locked; the answers are the same |
| The record of an employee's run on Claude | named no version until a chat had run since the server's start | names it, from the first run on |
| A connection to OpenAI Codex with an API key | an error, and used for nothing: the image's Codex says it in other words than its earlier versions did | connected; both ways of saying it are understood |
| An employee's attempt, or an answer of the CEO, that is stopped at its time limit while its AI provider cannot be reached | says that it took too long | says also what it was still waiting for, in the words of the AI's own program |
| What a mission's page says of a run that waits | that memory is in use and that it starts by itself, whatever it waits for, and also where it can never start | that it starts by itself once that is over; or that it does not, and where it is told what would let it |
| Why a hand-in of the Factory waits, in Needs me | cut after 140 characters, inside a word too | up to 240 characters, at a word's end, with a sign where it goes on |
| A link to a section of Settings, on a phone where Settings is open at its list | the list stayed | the section opens |
| The timeline of an order | called a repair done that was never made, and any candidate's tree verified; cut evidence at twelve without a word | says what was done, by whom, and how many there are |
| A person's own time zone in a browser that calls it by an old name | kept and shown as `Asia/Saigon` | by the name it has now, and offered once |
| Signing in to Orbit Web | user name and password | the same; and with Microsoft, for an account its person let in with that password |
| Connecting an Outlook mailbox | needs a registration in the server's environment (`ORBIT_WEB_EMAIL_MICROSOFT_*`) | goes through the installation's Microsoft app; a registration in the environment is still used where there is one |

## Fresh installs only

0.9.0 supports a new installation. There is no upgrade migration, backfill or dual read. `migration 1` changes in the
tree, so its recorded checksum no longer matches a 0.8.x database: Orbit Web refuses to start on one before it writes
anything, and says how to back it up and start afresh. It deletes nothing by itself.

## How it is tested

Every tier is reported by itself; a fake's PASS is never called live.

| Tier | What it proves | Where |
|---|---|---|
| Pure domain | keys, ordering, rounds, periods over daylight saving, digests, what a run proves and which run speaks | `*.spec.ts` beside the code; `packages/*` |
| PostgreSQL | uniqueness, leases, two workers, restarts, retention, account isolation, refused databases; every route's contract; each switch, off and on again; what a governed read tells of what may not be shown | `apps/api/tests/integration`, on PostgreSQL 17 with pgvector |
| Providers | paging, throttling, faults, a lost answer after a write | stateful fakes of GitHub and Azure DevOps behind the same `gh` and `az` commands |
| Git | what a review's change is, however it was made; the commit of a proposal, a branch that is only ever made, foreign branches, a moved base; which commit a run tested | real temporary repositories; at both providers' stand-ins a pull request exists only for a branch that is really there, and a test merge is a merge git made |
| Browser | the 08:00 journey by keyboard, deep links, an access that ends and a server that restarts under an open page, sizes, accessibility; whole flows through the pages (`flows.mjs`) | `tests/ui`, Playwright and axe |
| Sandbox | limits, inputs without credentials | `apps/api/tests/sandbox`, real containers |
| Real CLIs | how the pinned `gh` and `az` answer | `gh api` and `az rest`, run for real |
| Microsoft | consent, the certificate, renewal, a lost or forged notification, a lost answer after a send | a stateful fake behind the same HTTP port: it checks each assertion with the very file that was downloaded, and calls the installation's own hook |
| Live providers | a real account, repository and project | `npm run test:live`, opt-in, never part of CI |

What each phase must show is in [the acceptance report's matrix](../../integrations/orbit-web/docs/0.9.0-acceptance.md).

## Consequences

- An owner sees fewer pull requests open by themselves, and has to confirm more of them, until they opt in.
- A busy base branch makes a Factory candidate be verified again more often. That is the price of a decision that means
  the exact revision.
- Whoever suspends the Factory for a minute has to let the pull requests go again that were just on their way. Otherwise
  switching it on would be what sends them.
- On a database whose rows are filtered, a table without that column cannot be read at all, not even one that holds nobody's
  data. A view that has the column can be allowed in its place. Nor is it told there how a query would be run.
- A project with no required workflow configured cannot reach `PR_VERIFIED`, and work with no project cannot be asked to.
  The page says what to configure.
- Staging and production wait for somebody to bind a deployment driver, which is code and not a setting. That takes
  something from what 0.8.2 showed, and nothing from what it did.
- On GitHub a check that runs only for pull requests proves nothing once the base has moved before it was read: it has to
  run for the branch too, or the change is verified again. A repository whose checks run on `push` never meets this.
- Every request to a provider starts a CLI process, and `az` is the slower of the two. Calls are bounded and few; what
  they cost is measured in the acceptance report.
- A GitHub sign-in made with `gh` carries the scopes GitHub CLI asks for, which include writing. Today shows that, and
  only reads.
- One identity per account at GitHub and at Azure DevOps for now: two GitHub users need two accounts. Teams has as many as
  a person adds, up to ten.
- A draft of a review reads the change and the files it touches, and the whole repository only where commands may run. It
  cannot look anything up outside, so it says what it could not verify.
- An installation without a public https address can have no Teams, no Outlook and no Microsoft sign-in: Microsoft has
  nowhere to send a person back to. Everything else works without one.
- A company's administrator may have to allow the app once, whoever registered it: many organizations no longer let their
  people allow an app to read chats.
