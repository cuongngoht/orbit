# The Office: contexts, events and states

How Orbit Web's virtual office (ADR 0061) is put together: the bounded contexts and who depends on whom, the durable
events between them, and the state machines each one owns. The code is the reference -- `apps/api/src/contexts/` and
`packages/contracts/src/workforce.ts` -- and this page says where each part lives.

## Context map

```mermaid
flowchart LR
  subgraph identity["Identity (modules/auth)"]
    accounts["accounts · users · sessions<br/>setup codes · trial"]
  end
  subgraph connections["Connections (modules/connections)"]
    conn["AI connections · homes<br/>credential store · plugin grants"]
  end
  subgraph governance["Governance (modules/governance, governance-core)"]
    policy["policy · decisions · run bindings<br/>egress proxies · audit chain"]
  end
  subgraph research["Knowledge (modules/research)"]
    sources["sources · immutable revisions<br/>frozen passages"]
  end
  subgraph workforce["Workforce (contexts/workforce)"]
    office["office · departments · employees<br/>profile & resource revisions · sandboxes<br/>appointments · delegation grants · defaults"]
  end
  subgraph work["Work (contexts/work)"]
    missions["missions · targets · assignments · reservations<br/>handoffs · decisions (Needs me) · questions<br/>data shares · team rooms · schedules · deliveries"]
  end
  subgraph execution["Execution (contexts/execution)"]
    runs["runs · conversation runs · admission · the worker<br/>artifacts · tool endpoint · desk publisher"]
  end
  subgraph executive["Executive (contexts/executive): CEO Chat"]
    chat["conversations · messages · turns<br/>mission links · the conversation's stream"]
  end
  allocator[["orbit-allocator<br/>(Docker socket)"]]

  accounts --> office
  conn -->|"connection facts (read)"| office
  conn -->|"ConnectionHooks: disconnected / removed"| runs
  policy -->|"decide · bind · egress"| runs
  policy -->|"decide office actions"| missions
  policy -->|"AccessHooks: a policy published, an access changed"| runs
  sources -->|"pinned revisions (read-only)"| runs
  office -->|"eligibility (sync, in the claim's transaction)"| missions
  office -->|"authority, slots (read: OrgReader)"| missions
  missions -->|"run intents · stop requests"| runs
  runs -->|"RunOutcomes port: handoff · ended · delegate · review · question · answer · data · room"| missions
  runs -->|"SandboxProvider port (signed HTTP)"| allocator
  chat -->|"the CEO in office · eligibility · records (read)"| office
  chat -->|"missions.create (target: CEO) · records (read)"| missions
  chat -->|"conversation runs (requested)"| runs
  runs -->|"CONVERSATION_DISPATCH: admitted · held · interrupted"| chat
```

- **Shared** (`contexts/shared`): the outbox (`workforce.events`), the per-consumer inbox, idempotency keys, the
  office version and `office.changed` on the app stream. Every table carries `account_id` (the OrbitId).
- **Domain purity**: `contexts/*/domain/` imports no framework, database, file system or HTTP (`boundaries.spec.ts`).
- **Ports**: `SANDBOX_PROVIDER` (container or development `process`), `CONNECTION_SECRETS` (the credential store),
  `RUN_OUTCOMES` (Execution → Work), `CONVERSATION_DISPATCH` (Execution → Executive: a conversation run the pass
  admitted, held or found interrupted).
- **Roles** (`contexts/work/domain/roles.ts`): the CEO, a manager with or without a team, an employee -- from the
  appointment in force and the department's working members. One place feeds what an attempt is told, the tools it is
  offered and the tool door (`AttemptContext.team.denied`, `connectorsDenied`) and whether its hand-in is taken.
- **CEO Chat** (`contexts/executive`, ADR 0062): a conversation is the company's; an answer (a TURN) is a CONVERSATION
  RUN of the CEO in office (`workforce.conversation_runs`), admitted by the same pass as attempts and never at the same
  time as another run of the CEO (both ways; since 0.9.1 but for work the CEO began by themselves); it runs the Claude CLI with no tool in a session sandbox of kind
  `executive`, decided by governance as the employee (run kind `executive`). Quick actions are Orbit's records
  (`executive/domain/records.ts`); a proposal becomes a mission only through `MissionsService.create`, where the CEO's
  plan sends it (0.8.2, below).
- **The CEO belongs to no department**: an employee appointed CEO from a department leaves it in the same transaction
  (`EmployeeDepartmentChanged`), a move of the CEO into one is refused (`appointed_ceo`), and the database's
  `appointment_matches()` holds it at commit -- so the CEO's work is the company's: its policy, its room, its defaults.
- **What a lead is told of whom it may give work to (0.9.1)**: under each name in its prompt, what the office's records say
  (`work/domain/team-facts.ts`): skills, what somebody looks after, which of the mission's repositories they may read and
  worked in before, what they have in hand, and -- where the policy lets it read `performance.read` of that department -- how
  many of their results of 90 days were accepted, from five on. Of a department: what it is there for, and how many work in it.
  What a lead *may* do with any of it is as it was.
- **When somebody moves, is appointed, or is no longer (0.9.1)**, every attempt of the company that runs is checked again at
  once (`AccessWatch`), not at its next minute: what one reads may have come from another.
- **Why a run failed (0.9.1)** is asked in one place (`automation/infrastructure/run-failures.ts`): the jobs and steps of a check, a
  workflow or a build that failed, what they said, and a mark that two failures have in common when they are one. Three ask it: the
  employees' tools `github_checks` and `azure_devops_checks`, a responsibility that is about to look into one, and the Factory for the
  checks of its deliveries. It only reads, and never with a transaction open.
- **A requirement from a result (0.9.1)**: an employee may hand in `requirement.json`, and `POST
  /api/factory/requirements/from-result {missionId, projectBindingId?}` has its owner draft one requirement from a result they
  accepted ([how](0.9.1-architecture.md#technical-work-and-the-software-factory)). Accepting it and giving it to the Factory are
  acts of their own, as before.
- **What a result names is looked up (0.9.1)**, where the work was its employee's own: files, commands, queries, pages and
  repositories are looked for in what Orbit Web wrote down itself while the attempt went on (`execution/domain/shown.ts`,
  `execution/infrastructure/attempt-seen.reader.ts`), when it is handed in and again before its owner is asked about it. A
  colleague's check of it is a mission of origin `check` that hands in `verdict.json`, completes itself and leaves no record
  ([how](0.9.1-architecture.md#what-a-result-has-to-show)). Work that a person gives is handed in as before.
- **Pure rules of Work** (`contexts/work/domain/`): `authority.ts` (whom a lead may give work to: its appointment in force
  and its grants), `target.ts` (who a mission goes to), `team.ts` (a plan's rules, `leadNext`: review, answer or wait),
  `data-authorization.ts` (what one attempt may read), `assignment.ts` (the state machine). Workforce keeps
  `appointment.ts` and `execution-precedence.ts` (mission > employee > department > company).
- **Synchronous edges** stay inside one transaction (eligibility at a claim, the reservation, the run intent);
  everything else crosses as a durable event or a stop request on the run row.

## 0.8.2 bounded contexts (Governed Autonomous Operations)

- **Enterprise** (`contexts/enterprise`, migration 8): department-scoped service accounts, signed API keys, and
  mission intake (`origin.kind = "enterprise"`) via versioned mission templates; external principals cannot decide on
  work outcomes (`PEOPLE_ONLY`).
- **Automation** (`contexts/automation`, migrations 10–11): signed webhook sources, internal completion events,
  automation grants, trigger rules, and trigger executions (`origin.kind = "trigger"` with causal depth bounds).
- **Email** (`contexts/email`, migrations 12–14): OAuth-connected Microsoft and Google mailboxes (tokens sealed at rest),
  folder grants to a department (every member reads through it) or to one employee (in its department's place)
  (`email_search` / `email_read`; `ReadableMailboxes` holds each to the access resolver), watched-folder automation
  sources, and governed outbound mail proposals (`email.send`).
- **Delivery** (`contexts/delivery`, migration 15): immutable external destination revisions (account recipients, signed
  webhooks, mailbox mail) attached to mission templates; accepted results are sent once via durable `JobQueue` jobs
  under policy, with owner reconciliation.
- **Employee intelligence** (`contexts/intelligence`, migration 16): structured experience notes taken at hand-in,
  validated, accepted with the work, published to the employee's desk with SHA-256 verification, recalled via
  `experience_search`, swept/quarantined immediately on grant revocation (`AccessHooks`) or departure, woken on
  `SandboxReady`, and moderated by the owner (`GET/POST /api/experiences/...`).
- **Performance** (`contexts/performance`): single-snapshot read-only measures (`performance.read`) across company,
  departments, and employees over closed windows (`7d`, `30d`, `90d`, `all`), reporting honest `null` rates on zero
  denominators.
- **Records** (`contexts/records`, migration 18): accepted work kept by the company, apart from any desk
  (`records.documents`, `records.files`). Records are made from the acceptances the office already announces, in the
  transaction that handles the event, once: an event delivered again finds its record already made
  (`one_record_per_handoff`). The rules are in `records/domain/records.ts` (`recordsOfAcceptance`).
  - **The owner accepts a mission's final result** (`MissionCompleted`): a COMPANY record, whatever the mission's origin
    and whoever it was given to, and a department record too when its producer belongs to a department.
  - **A department's manager in office accepts a member's part, or the CEO accepts a manager's integrated result**
    (`AssignmentAccepted`): a record of that department.
  - **Any other lead accepts a part**: nothing. That work is intermediate.

  Publication is a durable job (`records.publish`). It reads every file the record names back from the artifact store,
  verifies its SHA-256 and size, and keeps a bounded excerpt of its text for search. Only then is the record published.
  A failure is retried with backoff, and a record that cannot be published becomes a *Needs me* item
  (`record_publication`) and stays accepted. A sweep asks again for every record still pending, so a restart loses
  nothing.

  A record is never deleted (`document_kept`), its files keep what they were accepted as (`file_fixed`), and the bytes
  they name cannot be removed from under them (`records.files` → `workforce.blobs` `ON DELETE RESTRICT`). Replacing the
  CEO, releasing an assistant or deleting a desk changes no record.

  A person reads records only through `records.read` (people only), and every read is audited with what was read, never
  what it holds: `GET /api/records` (scope, department, mission, origin, dates, publication and a text search),
  `GET /api/records/:id` (provenance, acceptance, the versions in its series),
  `GET /api/records/:id/files/:fileId/content` (verified bytes, served as an attachment), `PATCH /api/records/:id`
  (classification and retention only, at the version read) and `POST /api/records/:id/publish` (ask again). The CEO
  Desk (`#/ceo/desk`) shows them. CEO Chat stands only on published, *internal* records.
- **Access** (`contexts/workforce/domain/access.ts`, `modules/employee-access`, migration 1): ONE resolver,
  `resolveAccess`, decides what an employee holds of each repository the company registered
  (`workforce.repository_catalog`), each MCP server and each mailbox, from the rules of `workforce.access_rules`, read
  live at every use and never copied down: not employed or not usable → nothing; the company's ceiling at *No access*
  → nothing (a mandatory restriction); the company's default; the department's mode, then the employee's own (a
  restriction, or an exception) replace it (*Inherit* does not); a restriction only lowers; the company's ceiling caps;
  a temporary assistant never holds more than its lead. Branch lists only narrow, and the company's protected branches
  are never written to. *Read & write* lets an employee propose writes (each still `connector.write`'s), never push,
  merge or deploy. Every reader asks it (`EffectiveAccessService`): the Access, Company settings and Department settings
  pages, a mission's repositories (`MissionRepositoryGrants`: registered, and readable by its receiver or the
  departments it may pass the work to), an employee's managed repositories, the connector and knowledge tools, the
  mailbox tools, the access watch and an experience's dependencies. A hire holds nothing of its own; registering a repository grants
  nobody anything. A change of a rule (`access.manage`, people only, at the version read: `stale_rule`) or a transfer
  fires `AccessHooks`: live attempts holding what is no longer theirs stop (`ACCESS_REVOKED`), and experience notes
  resting on it are quarantined.
- **Managed repositories** (`contexts/workforce/application/managed-repositories.service.ts`, migration 19): each
  employee keeps its OWN copy of each registered repository its work brought in (`workforce.employee_repositories`, one
  line per branch), on its workforce volume beside its desk (`repos/<catalog id>/repo.git`, its own quota:
  `ORBIT_WEB_EMPLOYEE_REPOSITORIES_MIB`), across its missions. The control plane fetches the upstream into a mirror of
  its own (`<data.control>/repo-mirrors/<account>/<catalog id>.git`) through the source's sign-in -- a bounded depth
  (`ORBIT_WEB_REPOSITORY_DEPTH`; deeper, twice then four times and at most 256 times it, for a copy holding accepted
  work on a revision the branch moved further past, until its history reaches that revision again), only the branch
  asked, no tag or submodule, every object checked, one sync at a time per mirror -- and hands the employee's storage
  worker a pack of the upstream's own commits that its copy lacks (at most `ORBIT_WEB_REPOSITORY_TRANSFER_MIB`): an
  unchanged upstream sends nothing, and the credential never leaves the control plane. An attempt is handed only the
  copies its mission brought in and its employee may read now (`AttemptSpec.repositories`): each mounted read-only at
  `/repos/<name>.git` and cloned into `/work/repos/<name>`, the upstream as `upstream/<branch>`, the employee as
  committer, hooks off. Only work the reviewer ACCEPTED is promoted into the copy's local line (`WorkspacePublisher`, in
  the claim that publishes the desk), each promotion a version (`workforce.employee_repository_versions`; the line it
  replaced kept as `refs/orbit/versions/<n>`); a line that does not merge cleanly is CONFLICTED, nothing overwritten,
  and the next attempt told. Nothing is pushed: a change reaches its source only as a pull request a person approves.
  When its employee may no longer read one, the copy is quarantined (`ACCESS_REVOKED`): never synced, mounted or cloned
  again, its bytes kept until a person removes them (`DELETE /api/employees/:id/repositories/:repoId`, people only);
  nothing claims to erase what was already read. A temporary assistant keeps copies of its own (of what its lead shared
  with its part), never its lead's, and holds them only while its lead may read them too: a change to the lead's access
  re-checks the assistant's copies and live attempts with the lead's, and its copies go with its sandbox when it is
  released. An employee that leaves archives its copies (`ARCHIVED`); one that is idle runs nothing. A person reads them
  (`GET /api/employees/:id/repositories`) and syncs one now (`POST …/:repoId/sync`); every move is audited
  (`office.repository.changed`).
- **CEO intelligence** (`contexts/executive`, 0.8.2): before each answer the backend reads what the company knows for the
  owner's words (`ExecutiveContext`) and hands it to the CEO's tool-less CLI in sections of their own, fenced like the
  rest of the prompt and marked as data: the ACCEPTED records that match them (`RecordsRepository.forCeo`: published and
  internal only -- never a restricted record, never a desk -- found by a text search over the owner's words with nothing
  a query language reads as an operator, the latest filling the rest; each true as of when it was accepted, at most 10
  and 8 KiB), the missions open and lately ended, each department (its responsibilities, its manager and whether it is
  free, its people and their duties, the repositories it may read, its work, the reviews it owes, its last 30 days, its
  objectives, its records), the registered repositories with who may read and write them, and the capacity there is.
  Each fact is one bounded line under a LABEL (`R1` a record, `M1` a mission, `D1` a department, `G1` a repository); the
  labels map to ids only on the server (kept on the turn, `executive.turns.context`), so the model never sees an id,
  and a label it was not given is left out of what it says, said so. The CEO ends each answer with one `orbit-intent`
  block (`executive/domain/intent.ts`): `DIRECT_ANSWER`, `RETRIEVE_EXISTING_RECORD`, `FOLLOW_UP_EXISTING_MISSION`,
  `CLARIFICATION_REQUIRED`, `SINGLE_DEPARTMENT_MISSION`, `MULTI_DEPARTMENT_MISSION` or `OPERATIONAL_ACTION_PROPOSAL`
  (`executive.messages.intent`). A mission it writes is kept only with a plan of departments that reads as written --
  one department, or several, each once with its own contribution and deliverable -- so a question, a record or a
  follow-up never makes one. What the plan means against the company now (`executive/domain/plan.ts`,
  `ExecutivePlans`) is found when the answer is kept and again when the owner gives it: a department gone, without a
  manager in office or with a suspended one, a repository the company did not register or no chosen department may
  read, refuse giving it (`plan_not_givable`); a mission still open with the same title or goal is given only when the
  owner says it is not the same work (`duplicate_mission`, then `confirmDuplicate`). Availability is shown to plan with,
  never a refusal: the admission pass decides when work starts. Giving it (one click, the existing mission creation,
  held to who the owner saw) sends a plan of ONE department to that department -- its manager; the CEO runs nothing for
  it -- and a plan of SEVERAL to the CEO with the confirmed plan kept on the mission (`workforce.missions.delegation`):
  `TeamService` holds the CEO's delegation to those departments (anything else is "outside the departments the owner
  confirmed"), each told what it was confirmed for, and the mission's repositories to what they may read. A proposal is
  given once (`proposal_given`, naming its mission); under its key it answers what it answered. A change only a person
  makes -- a budget, access, a policy, staffing, a schedule, a setting -- is proposed on the page where a person makes
  it (`OPERATIONAL_ACTION_PAGES`) and changes nothing: the CEO never raises a budget, changes a policy or grants access.
- **Objectives** (`contexts/objectives`, migration 17): company and department OKRs (`#/objectives`), manual and
  live-performance key results, append-only `objectives.evaluations` (manual or scheduled `objective.evaluate` durable
  jobs), and governed work proposals (`objective.propose` / `objective.manage`) that spawn missions with
  `origin.kind = "objective"` on acceptance.

## Temporary assistants

The CEO and a department's manager (an appointment in force) engage TEMPORARY ASSISTANTS for the mission at hand: a part
of their `delegate` plan may `hire` (a name, a title, duties, skills, languages) instead of naming someone.

- **Where it goes** (`work/domain/assistants.ts`): a manager's assistant joins its own department and takes the part
  itself; the CEO names a department with a manager in office -- the assistant joins it, and the part goes to that
  manager, who can then give the assistant work. A manager alone is offered `delegate` while its quota has room.
- **The quota** is the owner's, per employee (`profile.maxAssistants`, 0-5; the hire templates say 2; 0 turns it off):
  the lead's LIVE assistants (`engaged_by`, not released, not expired) and those its plan engages before this one.
- **Decided as the lead**, with the plan, in one transaction (`TeamService.delegate` → `HiringService.decideAssistant`):
  `employee.hire_assistant` with the grant the quota gives (full: `NO_GRANT`, "2 of 2 assistants engaged"), the
  department, the mission's time, the execution a hire is held to (its department's defaults for the lead's runtime,
  else the company's, else what the lead runs on) and the Lightweight resources. A plan with any problem engages
  nobody and gives nothing; its decisions stay on the record. Then `engageAssistant` makes it: `kind = assistant`,
  `mission_scope` (its mission), `expires_at` (at most 7 days, or the mission's deadline), active at once.
- **Scoped to its mission**: the `OrgReader` counts an assistant as working only on its own mission, so it changes no
  role or scope elsewhere; it takes no appointment, delegation grant, mission or another mission's work.
- **Released** (`workforce/application/assistant-releases.ts`, a system actor) when its mission's ROOT is accepted,
  cancelled or failed, when its sandbox fails, or when a sweep finds its engagement expired: its open work is cancelled
  through `HeldWorkPort.cancelOpen` (its lead is woken), it is archived and its desk deleted -- the provisioner removes
  it and only then frees its storage. Hiring a permanent employee (`employee.hire`) stays a person's.

## Recruiting and drafting with the CEO (Executive)

- **A hiring request** (*Recruit*: the Overview, a department's menu, CEO Chat; `POST /api/executive/staffing`). The
  owner's words, a scope (one department or the whole company) and what every hire runs on and holds (the owner's
  connection, model, effort and resource preset). The CEO plans it in a turn of kind `staffing` and writes one
  `orbit-staffing` block; when that turn ends, `StaffingRunner` (`executive/application/staffing.ts`) holds the plan to
  the company as it is then (`executive/domain/staffing.ts`: the scope, the room -- at most 10 hires and what the
  storage budget holds --, at most 3 new departments, unique names, the managers) and carries it out at once AS THE
  PERSON WHO ASKED (`deferredOwnerActor`): `OfficeService.createDepartment`, `HiringService.hire` (on probation),
  `AppointmentsService.appoint`, each decided by the policy as their own click would be, in one savepoint -- all or
  nothing. The request (`executive.staffing_requests`) leaves `planning` once (`hired`, `refused` or `failed`), and Orbit
  reports it in the conversation (a `staffing` report). It is sent again, never retried.
- **A profile draft** (*Draft with AI* in Hire and on a profile; `POST /api/executive/drafts`). A turn of kind `profile`
  whose answer holds one `orbit-profile` block; `ProfileDrafts` keeps a profile's descriptive fields alone
  (`executive.profile_drafts`) for the form to fill. It hires nobody.
- Both are handlers of one registry (`TurnTasks`), by the turn's kind: the turn's lifecycle names no kind, and a block
  of one kind written in a turn of another is ignored, saying so.

## Work in parallel, and what bounds it

Independent work runs at once: one admission pass admits every candidate that fits, the worker drives each attempt it
was handed without waiting for another, and a lead's parts with no wait are claimable together.

**Reviews first (0.8.2).** A lead is woken for a part's hand-in as soon as it arrives, whatever its other parts are
doing (`work/domain/team.ts` `readyToReview`): it decides on what was handed in, ends its attempt while the others still
run, and is woken again for the next. A part that waits for another starts as soon as its lead accepts that one. Every
run says why it exists (`workforce.runs.purpose`: work, review, integration, answer, revision, information, resume,
retry, recovery) and admission orders each account's queue by the class that follows from it
(`packages/contracts/src/scheduling.ts`): SECURITY_RECOVERY, REVIEW, REVISION_UNBLOCK, FINALIZATION_PUBLICATION,
EXISTING_WORK_CONTINUATION, NEW_WORK, BACKGROUND -- then aged priority, then how long it waited. A first attempt is
NEW_WORK whatever path gave it (a person, a schedule, an objective, CEO Chat, the Enterprise API, a trigger, a lead's
plan). A review that could start and is not running -- its run waiting, or its lead about to be woken -- **holds the
capacity it needs** from its account's new and background work: such work that would fit beside it waits,
`reserved_for_reviews`, naming the reviews (the run's `waitingCode` and `waitingReason`), and starts once they have. A
review a person must do (a mission's root), one whose employee cannot work or runs something else, and one that can
never start hold nothing. A transaction that makes a review ready takes the admission fence first (the capacity row FOR
SHARE), so a pass sees it wholly or not at all; a lead whose wake was lost is woken by the sweep, once at start and
every 30 seconds. One aging setting (`ORBIT_WEB_AGING_MINUTES`) ages both the claim queue and admission. What holds work
back, in the order admission says it (`execution/domain/admission.ts`):

- **The account's concurrency** (`maxConcurrent`: by default one per usable vCPU) -- "The account already runs n of its
  n concurrent attempts."
- **The budget's CPU, memory and storage**: an attempt needs its employee's profile PLUS its runtime's model plane
  (Claude Code 0.5 vCPU / 1024 MiB, Codex 0.5 / 768, Antigravity 0.5 / 1024 by default:
  `ORBIT_WEB_MODEL_PLANE_<RUNTIME>_CPU` / `_MEMORY`, read once in their units). A Lightweight Claude attempt needs 1.5
  vCPU and 3072 MiB.
- **The host's usable capacity**: what the container runtime gives, less the control plane's limits and a reserve
  (`ORBIT_WEB_CAPACITY_*`, `ORBIT_WEB_CONTROL_PLANE_LIMITS`). On a Mac with Docker Desktop's default 8 GiB VM this is
  about 4 GiB: one Lightweight Claude attempt at a time. More memory for Docker Desktop, then *Re-check* in Settings →
  Compute & storage, raises it; the owner can lower the budget there, and the operator can set it
  (`governance.js budget set`), never above the host.
- **One run of an employee at a time** (and a lead holds itself while its team works), and the dependencies a lead
  declares. Two exceptions since 0.9.1: an answer in CEO Chat does not wait for an attempt at work the CEO began by
  themselves; and an employee's AI that reads what somebody wrote they are to look after
  ([in somebody's own words](0.9.1-architecture.md#in-somebodys-own-words)) waits for none of their work, and holds none up.
- **Work an employee began by itself (0.9.1)** has all of this to fit into, and then its own: a share of the budget and of
  the server that all such work has together, room beside it for an answer to a person, its minutes of a day, and its AI
  connection (`own_share`, `own_last_room`, `own_storage`, `own_minutes`, `connection_busy`, `connection_limited`;
  [what own work may take](0.9.1-architecture.md#what-own-work-may-take)).

**Seeing what waits for a review (0.8.2).** `GET /api/reviews/pending` (the owner's session;
`work/application/pending-reviews.queries.ts`) reads, from one snapshot, every hand-in that waits for a decision across
the office, oldest first: the part or result, its producer, who decides it (the lead, through its own assignment, or the
person for a mission's result), the hand-in revision and since when it waits, the lead's run it rests on (its state, its
purpose, admission's own `waitingCode` and `waitingReason`, and whether a stop was asked of it), and what a person must
decide first (the open Needs me items on the part, its lead or the lead's run). Its standing is the first of an ordered
set of facts that holds (`work/domain/review-status.ts`, `REVIEW_STATUS_CODES`): the person's own review, a lead that
cannot work, has ended, is paused or blocked, a run that can never start, a lead reviewing now or running something else
first, a run admission holds back or has not considered yet, a lead busy elsewhere, no run asked for yet. Beside them,
the new work admission holds back for these reviews (`reserved_for_reviews`, in its run's own words). The Office shows
it in Work › Reviews, in Needs me and in the quick review sheet, and a mission's summary says why its first attempt has
not started (`MissionSummary.admission`: requested, waiting for resources or unschedulable, with the reason the run
says). Nothing there is worked out by the page.

**The order a pass locks in (0.8.2).** A pass takes the capacity row, then the audit chain of every account with work
waiting -- only the chains no command holds now, never waiting for one -- and only then those accounts' rows (their
waiting runs, budgets, the office's version). A person's command holds its account's chain from its start, so a pass
and a command never each wait for what the other holds: an account whose chain a command holds is left wholly for the
next pass. Releasing compute takes the chain before the budget too, as does the operator's `governance.js budget set`.
`src/contexts/lock-order.spec.ts` holds the order in every transaction's own text, and
`tests/integration/admission-lock-order.spec.ts` holds it for the pass, against a connection that holds the chain.

## Events

Every durable event is a row of `INTEGRATION_EVENTS` (`packages/contracts/src/workforce.ts`), validated against its
schema version when written and when read, written in the transaction of the change that raised it. Consumers record
each event they handled in the inbox (`consumer_inbox`) in the transaction of their effect, so a replay changes nothing.

| event | raised by | handled by |
|---|---|---|
| `OfficeSetUp`, `DepartmentCreated`, `DepartmentChanged`, `DepartmentArchived` | Workforce (office, departments) | the pages (`office.changed`) |
| `EmployeeHired`, `EmployeeProfileRevised`, `EmployeeDepartmentChanged` | Workforce (hiring, an employee's revisions) | the pages |
| `EmployeeEmploymentChanged`, `EmployeeActivated` | Workforce (employment) | `work.scheduler` (queued work may start) |
| `EmployeeResourcesRevised`, `BudgetChanged`, `CapacityChanged` | Workforce, the budget, the capacity probe | the admission pass (pending runs re-read) |
| `SandboxProvisionRequested` | Workforce (hire, a retried provisioning) | the sandbox provisioner (polls `PROVISIONING`, woken by the outbox) |
| `SandboxReady`, `SandboxFailed` | the sandbox provisioner | `work.scheduler` (on ready); `workforce.assistants` (on failed: an assistant is released) |
| `MissionCreated`, `MissionPlanRevised` | Work (a new mission, a team's plan) | the pages |
| `AssignmentQueued`, `AssignmentClaimed` | Work (create, the queue) | `work.scheduler` (on queued) |
| `AssignmentDelegated`, `AssignmentReviewing`, `AssignmentAnswering` | Work (a lead's plan, its review, its team's questions) | the pages |
| `ClarificationRequested`, `ClarificationEscalated` | Work (a question asked, moved up a level) | `work.team` (wakes the lead it is asked of) |
| `ClarificationAnswered`, `ClarificationWithdrawn` | Work (answered once; withdrawn with its asker's end) | the pages |
| `AppointmentChanged`, `DelegationGrantChanged` | Workforce (appointments, grants) | the pages |
| `AssignmentHandedOver` | Work (a person's handover) | `work.scheduler`, `execution.workspace-cleanup` |
| `RunRequested`, `RunStarted`, `RunFinished`, `StaleResultRejected` | Work / Execution | the worker (polls `requested`, woken by the outbox) |
| `ResourcesReserved`, `RunWaitingForResources`, `RunUnschedulable`, `ResourcesReleased` | Execution (admission, release) | the admission pass; the mission's timeline |
| `HandoffSubmitted` | Work (a hand-in) | `work.team` (wakes a waiting lead) |
| `RevisionRequested`, `InformationProvided` | Work (a person's review, an answer) | the worker (a new attempt) |
| `AssignmentAccepted` | Work (a person's or a lead's acceptance) | `execution.desk` (publish to the desk), `work.delivery` (deliveries), `workforce.assistants` (a root's: its mission's assistants are released) |
| `DeskPublished` | Execution (the desk publisher) | `execution.workspace-cleanup` |
| `AssignmentBlocked`, `AssignmentPaused`, `AssignmentResumed` | Work | the pages; Needs me |
| `AssignmentCancelling`, `AssignmentCancelled`, `AssignmentFailed` | Work | `work.team`, `work.cascade` (a lead's open parts end with it; its question is withdrawn), `execution.workspace-cleanup`, `workforce.assistants` (a root's: its mission's assistants are released) |
| `EmployeeDepartmentChanged` | Workforce | `execution.access` (an attempt holding another department's room is stopped) |
| `ReservationReleased` | Work (the employee is free) | `work.scheduler` (its next queued work) |
| `ExecutiveMissionLinked` | Executive (a mission given from a CEO Chat conversation) | the mission's timeline ("Given to Research from CEO Chat, as the CEO's plan proposed"; "Given to the CEO from CEO Chat, held to the departments the owner confirmed: …") |
| `HandoffSubmitted`, `AssignmentAccepted`, `AssignmentBlocked`, `AssignmentFailed`, `AssignmentCancelled`, `ClarificationRequested`, `RunUnschedulable` | Work / Execution | also `executive.notices`: one system message in the conversation a mission was given from (its root's end, a question for the owner, work that cannot start) |
| `DecisionRequested`, `DecisionResolved` | Work (Needs me) | the pages |
| `OccurrenceCreated` | Work (a schedule's period) | the pages |
| `DeliveryRequested`, `DeliveryReconciled` | Work (deliveries) | the pages |
| `PluginGrantChanged`, `ConnectionChanged` | Connections | `work.scheduler` (on a connection change) |

## States

### An assignment (Work)

```mermaid
stateDiagram-v2
  [*] --> QUEUED: enqueue (employee busy)
  [*] --> ASSIGNED: claim now
  QUEUED --> ASSIGNED: claim (employee free)
  ASSIGNED --> RUNNING: attempt started
  RECOVERING --> RUNNING: attempt started
  RUNNING --> AWAITING_ACCEPTANCE: handoff
  ASSIGNED --> AWAITING_ACCEPTANCE: handoff
  REVIEWING --> AWAITING_ACCEPTANCE: handoff (integrated)
  AWAITING_ACCEPTANCE --> ASSIGNED: request revision
  AWAITING_ACCEPTANCE --> COMPLETED: accept
  RUNNING --> WAITING_FOR_SUBORDINATES: delegate (attempt ends by design)
  ASSIGNED --> WAITING_FOR_SUBORDINATES: delegate
  REVIEWING --> WAITING_FOR_SUBORDINATES: delegate again / wait for revisions
  ANSWERING --> WAITING_FOR_SUBORDINATES: answered · moved up (attempt ends by design)
  WAITING_FOR_SUBORDINATES --> REVIEWING: parts handed in / all ended
  WAITING_FOR_SUBORDINATES --> ANSWERING: a part asked
  RUNNING --> BLOCKED: question (attempt ends by design) · failure · isolation · access revoked
  ASSIGNED --> BLOCKED
  REVIEWING --> BLOCKED
  ANSWERING --> BLOCKED
  RECOVERING --> BLOCKED
  BLOCKED --> ASSIGNED: answered once (by its lead or the person) · retry
  BLOCKED --> REVIEWING: answered (a lead that asked while reviewing)
  RUNNING --> RECOVERING: worker lost
  ASSIGNED --> RECOVERING
  REVIEWING --> RECOVERING
  RECOVERING --> ASSIGNED: reconciled
  ASSIGNED --> PAUSED: pause
  RUNNING --> PAUSED: pause
  PAUSED --> ASSIGNED: resume (it was acting)
  PAUSED --> WAITING_FOR_SUBORDINATES: resume (it was waiting)
  RUNNING --> CANCELLING: cancel (attempt live)
  CANCELLING --> CANCELLED: attempt stopped
  ASSIGNED --> CANCELLED: cancel
  QUEUED --> CANCELLED: cancel
  RUNNING --> FAILED_FINAL: fail
  COMPLETED --> [*]
  CANCELLED --> [*]
  FAILED_FINAL --> [*]
```

An employee holds one assignment at a time: a reservation row exists exactly while its assignment is in a holding state
(a deferred constraint trigger checks it at commit). Every claim and every new attempt moves the **fence**; a result
from an older fence is refused (`StaleResultRejected`). An attempt ACTS only while its fence is current and its work is
in ASSIGNED, RUNNING, REVIEWING, ANSWERING or RECOVERING: once it delegated, asked or handed in, its tools are closed
and its run is stopped by design (a success, `Ended by design: ...`). Commands name the version they were made against
(If-Match → 412); a review names the handoff digest it read (→ 409); the person reviews a mission's root only, a lead
its parts. Bounds: 5 revisions of one hand-in (`rework_limit`), 3 plans (`replan_limit`), 3 questions
(`question_limit`) per assignment; a lead is woken at most twice for one question before it moves up by itself.

### A question (Work)

A part asks its LEAD; the root asks the person who gave the work (Needs me) -- unless it is a manager, which decides.
`open` → `answered` (a compare-and-set: two answers at once resume the asker exactly once) or `withdrawn` (its asker
ended). Managers and the CEO never move a question up; a lead who leads by a grant may, only to a lead below the CEO.
A question left unanswered after its lead's wakes, or overdue, moves up by itself to a lead below the CEO -- or, where
the next hop would be the CEO or the person, is answered for its asker by `system:clarifications` ("decide with your
best judgment and say what you assumed"). Each hop is appended to its route (`workforce.clarification_routes`, never
changed). The person's answer to a question asked of a lead is refused (409 `asked_of_lead`).

### A conversation run, and a turn (Execution, Executive)

A CONVERSATION RUN (`workforce.conversation_runs`): `requested` → `waiting` (said why: the employee's attempt runs, the
account's budget or the host is in use) → `starting` (admitted: its compute reserved, leased to this process's worker)
→ `running` → `succeeded` | `failed` | `interrupted` | `cancelled`; one that can never start as configured is `failed`
with the numbers. One live per employee (a unique index), and none while an attempt of the employee is live (and the
reverse: the admission pass holds the attempt). Released (`released_at`, the budget's counters) once its process is gone.
A TURN (`executive.turns`, of kind `answer`, `staffing` or `profile`) follows it: `queued` (behind the conversation's
running answer) → `waiting` → `running` →
`completed` | `failed` (`ceo_changed`, `ceo_unavailable`, `runtime_unsupported`, `governance`, `unschedulable`, `tool_refused`, `cli_error`) |
`interrupted` (a stop, a restart, a time limit, a connection gone) | `cancelled`; one waiting and one running per
conversation at most, and an owner's message joins the turn that has not started.

### A run, one attempt (Execution)

```mermaid
stateDiagram-v2
  [*] --> requested
  requested --> waiting_for_resources: no room now
  requested --> unschedulable: can never fit as configured
  waiting_for_resources --> starting: admitted (reservation)
  unschedulable --> waiting_for_resources: profile / budget / capacity changed
  requested --> starting: admitted
  starting --> running: CLI init line accepted
  starting --> failed: provider or isolation refused
  running --> succeeded
  running --> failed: CLI error · timeout · disconnected connection · isolation
  running --> cancelled: pause · cancel · replaced
  running --> interrupted: worker lost · shutdown
  running --> unknown: cannot be established
  succeeded --> [*]
  failed --> [*]
  cancelled --> [*]
  interrupted --> [*]
```

A run's compute reservation is held from admission until its containers are verified gone; then `ResourcesReleased`
wakes the admission pass. Recovery: a run whose worker is gone is stopped and removed through the provider (verified)
before Work hears it was interrupted, never run a second time.

**What an attempt's file tools reach.** The areas are declared once, `FILE_AREAS` in
`contexts/execution/infrastructure/sandbox/allocator-protocol.ts`:

| area | access | what it holds |
|---|---|---|
| `/work` | read and write | the assignment's working tree, seeded from the desk |
| `/output` | read and write | what is handed in |
| `/input` | read only | what was handed to this attempt: its parts' latest hand-ins for a lead's review (`unit-<key>-<file>`), what its lead shared, the mission's sources |
| `/team` | read and write | the team room |

`/toolbox` is the desk's toolbox inside `/work`.

Every layer reads that declaration:
- the tool door (`tools.service.ts` `pathOf`);
- the allocator and the program it runs in the tool plane, which is handed the declaration as data;
- the development provider;
- the integration tests' double.

A path is held to the area it names, through links too. A refusal is the tool's answer, in its own words. A version a
lead sends back is not in its next `/input`; the part keeps its `/work` and works on; the mission keeps every version.

**What the owner reads of the people's exchanges.** A mission's *Communication* tab shows two things:
- **a pipeline:** who holds which part, and its stage;
- **one thread** (`GET /api/missions/:id/messages`, `work/domain/mission-thread.ts`), built from the records the mission
  already keeps, each message from someone to someone:
  - the work given;
  - questions, their moves and their answers;
  - hand-ins, with their files;
  - reviews, with their notes;
  - Orbit's notices.

### A company being deleted (Workforce)

`[*] → stopping → volumes → files → records → (gone)`, and no way back (0.9.1, [ADR
0068](../../../docs/adr/0068-orbit-web-0-9-1-a-company-is-deleted-whole.md)). It stands on the office's own row
(`workforce.offices.deletion_*`), and one durable job of the account's own (`office.delete`) goes on with it, through a
storage that does not answer and a server that stops. `CompanyDeletionService` has the steps.

- **The gate** (`shared/infrastructure/company-gate.ts`): each command of the office enters first, and is refused (409
  `company_deleting`) once its company is being deleted. Only Orbit Web itself goes on.
- **The fence** (`infra/db/company-fence.ts`): whatever works by the clock asks `notDeleting(account)` in the statement that
  chooses its next piece of work. Something new that works by the clock asks it too.
- **The tables** (`workforce/domain/company-tables.ts`): each table with an `account_id` is the company's, in the order it is
  emptied in, or kept. `company-tables.spec` reads the database's catalog and fails for one that is neither.
- **The files** (`workforce/application/company-files.port.ts`): each keeper of files on the control plane's disk removes the
  company's.

### An employee (Workforce)

```mermaid
stateDiagram-v2
  [*] --> candidate
  candidate --> probation: start probation
  candidate --> active: activate (probation skipped, with a reason)
  probation --> active: activate
  candidate --> archived: reject · archive
  probation --> archived: reject · archive
  probation --> suspended: suspend
  active --> suspended: suspend
  suspended --> active: reinstate
  active --> archived: archive
  suspended --> archived: archive
```

Availability is separate: `available`, `busy` (holds an assignment) or `ineligible` (with the reason: employment, an
expired assistant, its sandbox not READY, its connection not connected).

### A personal sandbox (Workforce)

`PROVISIONING → READY | FAILED → ARCHIVED`. READY only once its desk, cache and toolbox areas exist with their labels, a
write test passed in each, and each area's enforcement level is recorded with its evidence; no container runs.

### A managed repository (Workforce)

One line (a branch) of an employee's copy of one registered repository: `NOT_CLONED → CLONING → READY | LOCAL_CHANGES |
CONFLICTED`; a settled line (and `SYNC_REQUIRED`, `FAILED`) `→ SYNCING →` a settled state again; a sync that could not
take the upstream in goes back to the state it left (`FAILED` when the copy has never been made). `READY`: the local line
is the upstream's. `LOCAL_CHANGES`: it holds accepted commits the upstream does not (and may be behind it).
`CONFLICTED`: the upstream, or an accepted work tree, does not merge into it cleanly -- nothing overwritten, the accepted
work kept aside. Any state but `ARCHIVED` `→ ACCESS_REVOKED` when its employee may no longer read it, and back (to
`SYNC_REQUIRED`, or `NOT_CLONED`) when it may again; `→ ARCHIVED` with its employee, after which nothing moves it. A claim
(a sync, a promotion, a person's removal) holds the line while it is asked; one nobody settled is taken back after 20
minutes.

### A delivery (Work)

`PENDING_CHANNEL` (no channel yet) · `PENDING → SENDING → SENT` (only with a receipt) · `NEEDS_RECONCILIATION` (it may or
may not have reached its receiver: a person says which) · `FAILED`.
