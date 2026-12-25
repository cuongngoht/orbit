# ADR 0065 — Orbit Web 0.8.2: Governed Autonomous Software Factory

## Status

Implemented (Orbit Web 0.8.2, Milestones F0–F11), 2026-12-15. Extends [ADR 0064](0064-orbit-web-0-8-2-operational-hardening.md) on branch `release-0.8.2` (baseline `cbca955b1f0e084c9e2d18a730b3460c7494a9fb`).

### Distinction of Four Durable States

Orbit Web 0.8.2 strictly separates four durable facts across the Software Factory lifecycle:

| Fact | Authority & Storage | What It Proves (and Never Implies) |
|---|---|---|
| **Accepted requirement** | `factory.requirements` + `factory.requirement_revisions` (`state = 'accepted'`) | Owner confirmed an immutable SHA-256 requirement revision. Creates **zero** Factory orders, missions, runs, or compute reservations. |
| **Granted action** | `governance.approvals` (`state = 'consumed'`) + `factory.dispatch_intents` (`state = 'pending'`) | Owner approved one exact action fingerprint; approval consumption atomically persisted a durable dispatch intent inside PostgreSQL with **zero** external network calls. |
| **Observed effect** | `factory.external_attempts` + `factory.release_records` + `db_intelligence.write_receipts` | Provider-confirmed or readback-verified remote state (commit SHA, PR number, CI receipt, serving revision, or committed DB row count). Timeout/crash stays `UNKNOWN` until trusted readback or human reconciliation. |
| **Accepted delivery** | `workforce.assignments` (`ACCEPTED`) + `records.documents` (`publication`) | Owner accepted a verified Factory handoff whose independent verifier gate passed. Company record publication tracks independently (`pending | published | failed`) and never destroys the accepted handoff. |

### Disabling Effect Types Without Losing Records

Every Factory capability and external effect can be disabled independently while preserving all audit trails, orders, evidence, receipts, and read-only reconciliation:
- **Halt all new Factory work**: `POST /api/factory/suspend` stops new transfers/proposals and closes tool doors; read-only `POST /api/factory/intents/:id/reconcile` stays active so in-flight remote effects are never hidden.
- **Disable specific external effect classes**: Set the corresponding action (`repository.pull_request`, `repository.merge`, `deployment.staging`, `deployment.production`, `deployment.rollback`, `database.external.write`, `database.production.migrate`) to `effect: "deny"` in Account Policy (`Governance → Policy`). `deployment.production` and `database.production.migrate` ship **denied by default** (`PRODUCTION_VERIFIED` closed by default); `data.production.destroy` remains permanently `enforcement: "none"`.
- **Disable a database destination or write path**: Revoke `database` access in `Company / Department Access` (evicts pools and cancels in-flight reads via `pg_cancel_backend`) or archive the connection (`DELETE /api/factory/databases/:id`).
- **Disable a generated capability**: `POST /api/factory/capabilities/:id/revoke` (`revoked`, `retired`, or `rolled_back`) immediately refuses execution at the tool door.
- **Cancel a pending external proposal**: `POST /api/factory/proposals/:id/cancel` halts un-dispatched intents while keeping read-only readback open for any `in_flight` or `unknown` attempt.

- **Scope**: Orbit Web (`integrations/orbit-web/`) and governed integration with the pinned Orbit Engine subset. The root Orbit Engine stays independently versioned at `0.6.0` (export-ignoring `integrations/` and `evaluator/`).
- **Version**: Stays `0.8.2` (no `0.8.3` branch or tag).
- **Schema policy**: Fresh-install schema only (no upgrade migrations, conversion adapters, historical backfills or dual reads for earlier experimental 0.8.x installations). `migration 1` is edited in place for base-table invariants and one clean fresh-install schema block (`version: 20`, `software_factory`) defines the Factory, Database Intelligence and Durable External Effects tables. Earlier databases are refused at start with `db.js reset --confirm=<database name> --with-data`.
- **Runtime security**: eBPF/Tetragon remains disabled by default; required runtime protection floors are never lowered.

## Context

Orbit Web 0.8.2 (ADR 0064) established company records, review-first scheduling, hierarchical live access, managed per-employee repositories, CEO intelligence with selective delegation, and runtime security off by default. Operating an autonomous software engineering capability inside the same company revealed ten structural gaps that cannot be solved by adding prompts or creating parallel engines:

1. **No built-in, routing-isolated engineering department.** Companies started with zero departments; any ordinary engineering department would be visible to CEO business routing, open to staffing/delegation/template/schedule/API bypasses, and unprotected against rename/archive/multi-hire drift.
2. **No separation between business acceptance and engineering transfer.** Accepting a CEO business proposal could either trigger nothing or mix business research with software delivery without an immutable requirement digest, scope binding, and separate owner transfer decision.
3. **Fixed presets cannot safely express maximum authorized compute.** Fixed resource profiles require manual tuning and either under-utilize authorized capacity or fail admission; fitting a low preset cannot derive the lawful maximum while preserving `HELD_FOR_REVIEWS`, dominant-resource fairness, joint storage accounting and non-deadlocking independent verification.
4. **No unified Orbit Engine execution across all three CLIs.** Employee model planes keep `orbitPlugin: false` (never loading native plugins beside credentials), and the `workstation` stage does not yet carry a verified, read-only Engine subset exposed via typed catalog operations across Claude Code, OpenAI Codex and Google Antigravity.
5. **No governed database intelligence.** `ACCESS_RESOURCE_KINDS` covered only repositories, MCP servers and mailboxes; employees had no attested, read-only, AST-validated PostgreSQL broker isolated from direct container networking.
6. **No governed adapter capability drafting.** Root `src/skill-factory/gap.mjs` and `src/automation/intelligence.mjs` intentionally draft instruction-only workflow playbooks and refuse executable code; bridging a transport gap like `postgres-wire` requires a separate, credential-free, conformance-tested capability lifecycle.
7. **No independent verification outside the employee workspace.** Self-reported PASS or employee-edited tests cannot verify delivery targets (`LOCAL_VERIFIED`, `PR_VERIFIED`, `STAGING_VERIFIED`, `PRODUCTION_VERIFIED`).
8. **Synchronous external writes lack crash recovery.** `ApprovalService.grant` executed external actions synchronously outside a transaction; `connector-writes.ts` cloned twice without pinning base SHA/tree or tracking push vs PR separately.
9. **Production boundaries declared `enforcement: "none"`.** `deployment.production` and `database.production.migrate` had no real executors or serialized release bindings.
10. **No Factory-specific operational UX.** Office, CEO Chat, Transfer Preview, Engineering Timeline, Settings (bindings & capability registry) and Needs me lacked truthful projections of Factory state, reconciliation and stale proposals.

## Architectural Ownership (One Authority Per Fact)

No parallel mission engine, approval ledger, employee system, workflow scheduler, repository catalog or policy implementation is added.

| Durable Fact | Single Authority |
|---|---|
| `SOFTWARE_FACTORY` department, single engineer position, employee, appointment, readiness, suspension | `contexts/workforce` |
| CEO conversations, business proposals, filtered business context | `contexts/executive` |
| Frozen requirements, project bindings, transfer decisions, Factory orders, checkpoints, evidence, independent verification receipts, governed capabilities | `contexts/factory` (orchestrating Work/Execution/Governance via ports & ids) |
| Missions, assignments, handoffs, routing guard (`factory-guard.ts`), acceptance | `contexts/work` |
| Runs, `MAX_AUTHORIZED` admission, sandboxes, `ToolsService`, unified Engine catalog & multi-runtime attempts | `contexts/execution` |
| Policy vocabulary, approvals, durable external dispatch intents & attempts, reconciliation, audit chain | `modules/governance` + `packages/governance-core` |
| Hierarchical access rules (repositories, MCP servers, mailboxes, databases, pipelines, environments) | `modules/employee-access` + `contexts/workforce/domain/access.ts` |
| Attested database connections, AST read boundary, masking, fixture/external write proposals | `modules/db-intelligence` |
| Accepted corporate & department records | `contexts/records` |
| Reusable employee & engineering lessons | `contexts/intelligence` |

## Decisions

### 1. Built-in `SOFTWARE_FACTORY` Department & Single Permanent Engineer
- `workforce.departments` gains `system_kind` (`'SOFTWARE_FACTORY'` or `NULL`) with a partial unique index enforcing at most one live `SOFTWARE_FACTORY` department per account, independent of display name, protected by DB triggers and service rules against archiving, changing `system_kind`, or identity takeover.
- Company activation (`OfficeService.activate`) atomically provisions `SOFTWARE_FACTORY` and its single default engineer position (`SETUP_REQUIRED` until an owner selects a verified eligible connection, consents, and commits minimum storage). Client-supplied sample departments remain refused (`422 departments_not_accepted`). `POST /api/factory/provision` provides idempotent repair for compatible companies.
- Exactly one permanent engineer (appointed manager of `SOFTWARE_FACTORY`, `maxAssistants = 0`, `canDelegate = false`) may hold the position. Temporary assistants, auto-hiring, delegation, native subagents, staffing a second member or moving other employees into `SOFTWARE_FACTORY` are refused at both domain and DB boundaries.

### 2. Single Routing Guard & Four Distinct Decisions
- One pure rule (`contexts/work/domain/factory-guard.ts`) enforced on the shared write path blocks every mission creation, preview, template, schedule, Enterprise API intake, automation trigger, objective proposal, staffing plan, delegation grant, handover (both directions), queue claim, retry, resume and repin targeting `SOFTWARE_FACTORY` or its engineer unless backed by an unforgeable transaction-scoped `FactoryTransferProof`.
- `ExecutiveContext`, `ExecutivePlans`, `OrgReader` (`departmentsManaged`, `authority`), and `MissionRepositoryGrants` (`via === "all"`) exclude `system_kind IS NOT NULL` before truncation and repository offers.
- Four separately persisted, audited owner decisions: (1) business acceptance / direct requirement acceptance (`POST /api/factory/requirements/:id/accept`, creating zero missions); (2) explicit transfer (`POST /api/factory/requirements/:id/transfer`) serialized on source revision with `UNIQUE (account_id, source_revision_id)` and `UNIQUE (account_id, mission_id)` and four versioned canonical SHA-256 digests (`requirementDigest`, `transferDigest`, `candidateManifest`, `actionFingerprint`); (3) per-action protected approval; (4) engineering delivery acceptance.

### 3. `MAX_AUTHORIZED` Resource Strategy
- Resource profiles carry a discriminated strategy (`FIXED | MAX_AUTHORIZED`). Under `MAX_AUTHORIZED`, admission computes one immutable effective profile per admission pass component-wise:
  `toolTarget = min(roomFor(modelPlane, effectiveAccountBudget, usableHost), profileBounds, employeeCeiling, applicableDepartmentCeiling, workOrderCeiling)`.
- Model-plane overhead is added once; impossible minimums stay `unschedulable` (never silently clamped); `HELD_FOR_REVIEWS`, DRF across accounts, starvation guards (separating compute vs storage holds), joint storage accounting and lock order (`capacity → free audit chains → budgets/runs`) remain intact.
- Before admitting an independent verifier run that needs capacity held by an implementation attempt, the implementation attempt checkpoints and releases compute so implementation and verification never circularly wait.

### 4. One Governed Orbit Engine Across Claude Code, Codex & Antigravity
- `docker/Dockerfile` builds **one unified image** (`ghcr.io/cuongngoht/orbit-web:0.8.2`) serving every Orbit Web role (API/web, allocator, session sandboxes, employee tool plane, employee model plane, and storage helper), replacing the earlier 4-package layout (`orbit-web`, `orbit-web-workstation`, `orbit-web-model-plane`, `orbit-web-storage-helper`). It packages the verified, read-only trusted Engine subset (no hooks, no credentials, SHA-256 file manifest + provenance) into `/opt/orbit/engine`, keeps `/connection` and `/etc/claude-code` absent in the image, and relies on allocator-enforced container isolation (separate tool/model containers, UIDs `20001` vs `10001`, `ReadonlyRootfs`, `CapDrop: ALL`, `no-new-privileges`, `Entrypoint: [""]`, `Healthcheck: NONE`, plane-scoped `PATH`/cleared plugin env vars, and `orbitPlugin: false` in model planes).
- `modules/connections/plugin.ts` tracks explicit owner consent for `engine_subset` digests independently from native Claude plugin grants.
- `ToolsService` applies a run-scoped overlay (`RunToolScope`), rejects duplicate tool names before dispatch, exposes only typed catalog Engine commands (never an arbitrary CLI wrapper), and never treats root Engine `AUTO` decisions as external authority in Orbit Web.
- Narrowly scoped Factory runtime selection at new attempt boundaries supports fixed default or owner-authorized selection across Claude Code, Codex and Antigravity with fresh provider sessions and zero credential conversion/proxying.

### 5. Evidence-First Engineering, Governed PostgreSQL Broker & Capability Factory
- Discovery tracks `OBSERVED | VERIFIED | INFERRED | UNKNOWN | BLOCKED` facts with freshness and drift detection.
- `modules/db-intelligence` extends hierarchical access (`database`, `pipeline`, `environment`), enforces server/TLS/role attestation (refusing superuser, owner, bypassrls and excessive privileges), parses single-statement SQL through a dialect-aware AST allow-list, executes inside `READ ONLY` transactions with bounded search path, timeouts, row/byte limits, masking and export-right checks, cancels in-flight queries on revocation, and blocks direct DB networking from both employee container planes.
- Root `src/skill-factory/gap.mjs` and `src/automation/intelligence.mjs` retain workflow-only drafting. A separate governed adapter lifecycle in `contexts/factory` classifies capability gaps, drafts restricted adapter/mapping candidates (e.g., `postgres-wire` using `orbit.state.read` where matching), verifies them in credential-free workers against real isolated PostgreSQL, enforces consent/activation/revocation/rollback, exposes versioned commands across all runtimes, and resumes the blocked step once (bounded to depth 1 and 2 draft repairs).

### 6. Independent Verification, Durable External Effects & Production Boundaries
- Independent verification executes outside the employee's editable workspace on a clean candidate checkout with pinned runner, suite and fixtures (including the synthetic half-open freight-quotes scenario inside Orbit Web's test suite), enforcing delivery target evidence gates on both Factory and generic handoff/acceptance endpoints.
- `ApprovalService` + `ExternalEffectsService` implement the 6-step durable external effect protocol (immutable proposal → live revalidation as original employee → atomic consume + durable `dispatch_intent` + `JobQueue` job returning `pending` → `external_attempt` persisted before provider call → `UNKNOWN` state reconciled by trusted provider readback or human decision → read-only reconciliation continues on cancellation/revocation).
- Git/PR/CI pins base SHA, candidate commit/tree and exact patch fidelity, separates push from PR creation, binds CI to exact remote head SHA + workflow definition, and enforces branch protection on merge.
- Staging and production pipelines bind immutable release revisions, workflow definitions, artifact digests and rollback plans, serialize conflicting releases per target, verify serving revision/health/smoke/migrations post-release, and activate `enforcement: "boundary"` for `deployment.production` and `database.production.migrate` only once all routes and negative tests pass (keeping actual external production execution closed without separate authorization).

## Threat Model Summary

| Threat | Enforced Control |
|---|---|
| Business research / prompt keywords triggering software development | Tool-less CEO turn; `SOFTWARE_FACTORY` excluded from CEO context, plans, `OrgReader` and `via: "all"` repo offers; `factory-guard.ts` requires unforgeable tx-scoped transfer proof. |
| Alternate entry path bypass (direct API, template, schedule, trigger, Enterprise API, handover, alias, grant) | Single `factory-guard.ts` enforced in shared Work write path (`MissionsService`, `TeamService`, `OrgReader`, `AppointmentsService`). |
| Double transfer / stale preview / classification drift / mid-tx crash | Serialized lock on immutable source revision, 4 canonical digests, `expectedAssignee` & `expectedVersion` check, `UNIQUE (account_id, source_revision_id)` & `UNIQUE (account_id, mission_id)`, full transaction rollback. |
| Self-verified PASS / tampered tests / hidden-test access | Verifier runs on clean candidate checkout outside employee `/work`; hidden fixtures/verdicts live outside editable workspace; handoff & accept endpoints enforce signed verifier receipts. |
| Credential theft / direct DB access / SQL injection / excessive DB role | Credentials stay in control-plane `SecretBox`/`CredentialStore`; both employee planes denied direct DB network; role attestation refuses superuser/owner/bypassrls; AST single-statement allow-list + `READ ONLY` tx + masking + mid-query cancel. |
| Generated capability escalating privileges or shadowing tools | Credential-free worker execution; broker independently validates structured calls; duplicate tool names refused fail-closed; never imported into control plane; no generation around permission denials. |
| Duplicate remote push / PR / deploy across process crash or timeout | Atomic approval consume + durable `dispatch_intent`; `external_attempt` written before network call; `UNKNOWN` reconciled via trusted provider readback, never blind retry; stale lease tokens rejected. |
| Cross-tenant disclosure across orders, DBs, artifacts, caches, capabilities, jobs | Composite `account_id` FKs + `account_never_moves()` trigger on every table; account derived strictly from session or bound run. |

## Consequences

- Fresh installations provision one governed `SOFTWARE_FACTORY` department per company without breaking ordinary business workflows or requiring a worker connection to activate the company.
- Earlier experimental 0.8.2 databases must be backed up and reset with `db.js reset --confirm=<database name> --with-data` before running this build.
- Every protected external effect is auditable, crash-safe and reconcilable without ever claiming completion before provider verification.
- Evidence levels remain strictly distinguished (`PASS`, `FAIL`, `BLOCKED`, `SKIPPED`, `NOT RUN`), and real external accounts/production environments stay disabled unless expressly authorized.
