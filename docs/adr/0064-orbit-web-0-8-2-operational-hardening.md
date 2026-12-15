# 0064 — Orbit Web 0.8.2: enterprise operational hardening -- company records, review first, access configured once, repositories kept, a CEO that answers from records, runtime security off unless chosen

## Status

Accepted (Orbit Web 0.8.2), 2026-12-10, the owner's decisions, stated here once:

- the specification "Orbit Web release 0.8.2 -- governed autonomous operations (enterprise operational hardening)";
- the answers given while it was built:
  - develop on `release-0.8.2` and push each verified phase to it, fast-forward only;
  - reserve capacity for reviews, rather than only ordering them first;
  - route the CEO's work by its confirmed plan.

For Orbit Web only. Nothing of the plugin changes, and its archive is unchanged (`integrations/` is export-ignored).
The version stays 0.8.2: this is the second half of that release.

It amends ADR 0061 (Orbit Web 0.8.0):

- §8, the virtual office: who reviews when, what a hire holds, and where accepted work goes;
- §9: employee access is no longer granted per employee at hire.

It amends ADR 0062 (CEO Chat), in what the CEO is given and where confirmed work goes, and ADR 0063 (runtime security),
in what "off" means.

## Context

0.8.2's first half (P0–P8) made the office operable: durable jobs, an Enterprise API, automation, email, delivery,
employee intelligence, performance and objectives. Using it as a company showed seven gaps, each confirmed in the code
before it was changed:

1. **Accepted work had no company home.**
   - A root's accepted result reached only the employee's desk (private, and deleted with an assistant) and any external
     deliveries.
   - The CEO's "records" were a live snapshot. Nothing the company had accepted could be found again, cited or kept.
2. **A review could wait on unrelated work, and behind new work.**
   - `readyToReview` reviewed a part's hand-in only once every sibling had ended.
   - Admission ordered a queue by aged priority alone, so a lead's review competed with brand-new work and could be
     starved by backfill.
   - Nothing typed said why a run existed.
3. **Access was granted per employee, and drifted.**
   - Every hire got an unrestricted Azure DevOps read grant (ADR 0061 §9). Assistants got a static copy, and departments
     held nothing.
   - Transfer, suspension and archiving changed nothing. `AccessWatch` never re-checked repositories, and
     `allowDelegated` skipped the check at mission creation.
4. **A repository was thrown away after every attempt.**
   - The control plane built a synthetic one-commit bundle with a made-up identity, because a shallow clone cannot be
     bundled.
   - The sandbox cloned it, and the clone was discarded: no reuse, no upstream identity, no accepted local work.
5. **The CEO answered from what it was told in the moment.** It had no retrieval of accepted work. Every confirmed
   proposal became a CEO mission, which then chose departments inside its own attempt. A proposal already given could be
   given again under a new idempotency key.
6. **"Off" was not wholly off.**
   - The allocator ran its runtime-security start with the backend off.
   - A floor above `disabled` with the backend `off` was accepted, so attempts ran unobserved: a silent downgrade.
   - The two services could disagree on the backend, and nothing limited a host to one sensor.
7. **A deadlock** (found by P12's full run, 1 test in 822): a person's command held an account's audit chain and waited
   for a run row, while the admission pass held that row and waited for the chain.

## Alternatives considered

| | what it gives | why not, or why |
|---|---|---|
| **Records as copies of the employee's desk** | nothing new to store | a desk is the employee's, private, and goes with an assistant; the company's record must outlive every employee and never read a desk. Rejected: records reference the verified artifact blob instead. |
| **Reviews first by order only** | simpler admission | backfill takes the capacity a review needs the moment it is freed, so ordering alone still starves a review. The owner chose to reserve capacity. |
| **Preempting running attempts for reviews** | instant reviews | stops work in the middle and wastes it. Rejected: no preemption; reservation applies to what is admitted next. |
| **Copying department access into employee rows** | cheap reads | goes stale on every change (the defect this replaces). Rejected: one resolver reads every layer live. |
| **Keeping per-attempt bundles, made real** | no new storage | still clones everything every time and keeps no accepted work. Rejected: copies persist per employee. |
| **A CEO that searches records with a tool** | fresher retrieval | a tool would give the CEO a door the tool-less turn does not have. Rejected: retrieval runs before the turn, and its results are fenced data. |
| **Migrating earlier 0.8.2 databases** | no reset | an experimental series; the owner ruled migration and backward compatibility out. Earlier databases are refused with the reset command. |

## Decision

### 1. Company and department records (P10)

- **Records belong to the company.** They live in a `records` context of their own (migration 18) and reference the
  verified artifact blob (`ON DELETE RESTRICT`). They never read or copy an employee's desk.
- **Which acceptance makes which record.**
  - A mission's final acceptance by its owner makes company records, whatever the origin.
  - An acceptance by an authorized lead above a department makes department records.
  - An acceptance by a lead who is not a manager makes none: it is an intermediate step.
  - Each record is keyed by hand-in, revision, file and scope, so a replayed event makes nothing new.
- **Acceptance and publication are two facts.** Publication is a durable job that reads every file back and verifies
  its hash and size. Its failure is retried, and a person is asked when it dies. The accepted record never goes away.
- **Reads.** The owner reads records through `records.read`, and every read is audited. Restricted records are never
  given to the CEO.

### 2. Review first (P11)

- **Readiness.** A part handed in is ready for its lead's review at once.
- **Scheduling classes.** Every run says why it exists (`purpose`), and its scheduling class is derived from that purpose:
  `SECURITY_RECOVERY`, `REVIEW`, `REVISION_UNBLOCK`, `FINALIZATION_PUBLICATION`, `EXISTING_WORK_CONTINUATION`,
  `NEW_WORK`, `BACKGROUND`. Admission orders by class, then aged priority.
- **Reserved capacity.** Each pass holds back, from new and background work of the same account, the CPU, memory,
  concurrency and host room of every ACTIONABLE review. Such work waits with `reserved_for_reviews`, and nothing running
  is preempted.
  - A review is actionable when its lead could start it: active, its sandbox ready, not paused, not blocked on a person,
    and its run schedulable.
  - Reviews a person must do hold nothing.
- **The barrier.** The admission pass holds the account's capacity row `FOR UPDATE`. A hand-in and a lead's decision
  take it `FOR SHARE` first, so a pass sees a review whole or not at all.
- **Lost wakes.** A sweep at start and periodically wakes leads whose wake was lost.

### 3. Access configured once, inherited, read live (P12)

- **One pure resolver.** It reads, in order:
  1. the company's mandatory restrictions;
  2. its ceiling;
  3. its default;
  4. the department's mode (`INHERIT` by default);
  5. the employee's own restriction, or an exception up to the ceiling and never past a mandatory restriction.

  A mission's scope narrows an attempt further, and the policy still decides each use: both a grant and a decision are
  needed.
- **Who holds nothing.** Inactive employees resolve to nothing, and a temporary assistant to its lead's access ∩ its
  mission. A hire holds nothing until the company or its department says so.
- **One service applies it everywhere:**
  - connectors and connector writes;
  - knowledge and email;
  - mission repositories;
  - managed copies;
  - the access views;
  - experience dependencies;
  - the CEO's context.
- **Every change fires the access hooks:** a rule change, a transfer, an employment change, an appointment change, the
  end of an assistant. Live attempts holding what is no longer theirs are stopped.
- **Governance.** Settings changes are people-only actions (`company.settings.manage`, `department.settings.manage`,
  `access.manage`), audited with before and after.

### 4. One lock order for admission (D)

- **The order:** capacity row → the accounts' audit chains → their rows.
- **The pass never waits on a chain.** It takes the chains it can (`FOR UPDATE SKIP LOCKED`) and leaves an account whose
  chain a person's command holds to the next pass.
- **Releases follow the same order.** Releasing a reservation, and the operator's `budget set`, take the chain before
  the budget.
- **Enforcement.** A static rule in `lock-order.spec.ts` and an integration test with side connections hold it.

### 5. An employee's repositories, kept (P13)

- **Copies.** Each employee keeps a bare copy per registered repository (migration 19), on its own volume and quota.
- **Sync.**
  - The control plane alone holds the source's credential. It fetches into a mirror of its own: depth-bounded, branch
    only, no tags or submodules, objects checked, no hooks.
  - It hands the copy only the objects it lacks, as a pack. A storage worker indexes the pack as the employee, with no
    network.
  - Copies hold the upstream's real commits.
- **Attempts.** An attempt gets read-only mounts of the copies its mission brought in and its employee may read now, and
  a clone that borrows their objects.
- **Promotion.** Only accepted, committed work is promoted. The previous line is kept as a version. A line that does not
  merge is `CONFLICTED` and nothing is overwritten. Nothing is pushed: writing upstream stays the approval-gated
  proposal.
- **Revocation.** A revoked copy is never synced, mounted or cloned again. Live attempts holding it are stopped, and its
  bytes are quarantined until a person removes them. No retroactive erasure is claimed.

### 6. A CEO that answers from records, and delegates only where its plan says (P14)

- **Retrieval before each turn.** Before each turn the backend retrieves, for the turn's account alone:
  - published, unrestricted records the owner's words find (full-text search), and the latest ones;
  - open and recent missions;
  - each department's responsibilities, manager, access, workload, reviews owed, 30-day performance and objectives;
  - the registered repositories.
- **Fenced, labelled facts.** Each fact is one bounded line under a label, in sections fenced as untrusted data under a
  per-turn nonce that is scrubbed from what they quote. The turn stays tool-less, and the model sees no id, path or
  credential.
- **Intents.** The answer says its intent; labels map back to ids server-side, and a label never given is dropped.
- **Plan checks.** A plan is checked when kept and again when given: a missing department or manager, a suspended
  appointment or an unreadable repository blocks it; a duplicate needs confirmation.
- **Route by plan.** A single-department plan targets that department, with no CEO attempt. A multi-department plan
  targets the CEO, whose delegation is held to the confirmed departments.
- **No authority changes.** The CEO never changes a budget, a mandatory policy or a permission: an operational action is
  a link to the page where a person does it. A given proposal is given once (`409 proposal_given`).

### 7. Runtime security is an operator's explicit choice (P15)

- **Off.** Without the override, the allocator does no runtime-security work. Turning it off still contains any attempt
  held to enforce, by record or by label.
- **Activation fails closed.** A floor above `disabled` with the backend off is refused at start. Disagreeing services
  refuse protected attempts (`runtime_security_mismatch`).
- **One sensor per host.** A second sensor degrades the host: enforce is refused, observe is degraded.
- **Limits.** The override raises only the allocator's control-plane limits, by name.

### 8. What a person sees is what the backend knows (P16)

- **Pending reviews.** One read model feeds *Needs me*, *Work → Reviews* and the quick review sheet.
- **Settings and workspace pages.** Company and Department settings show what `INHERIT` resolves to and from which layer.
  The employee workspace shows each managed copy.
- **Runtime Security** says it is optional and not enabled on a host without it.
- **No dead buttons.** No button exists without a working endpoint.

### 9. No migration

- **Schema edits in place.** The schema is edited in place: migration 1 changes, and 18 and 19 are added.
- **Earlier databases are refused.** A database made by any earlier build is refused at start with the explicit reset
  command. Nothing is reset, dropped or converted by itself.

## Consequences

- **What the company gains:**
  - it keeps what it accepted, findable and verified, whoever made it;
  - reviews no longer wait on unrelated work or behind new work;
  - access is set once per company and department, and every change takes effect on live work;
  - employees keep real repositories across missions;
  - the CEO cites what the company already has instead of starting work.
- **The schema changed under an experimental series:** an earlier 0.8.2 database must be reset (backed up first).
- **Each employee's repositories take storage on the workforce volume** (default quota 4 GiB per employee). The bytes of
  a revoked copy stay until a person removes them.
- **Limits:**
  - the CEO's retrieval is full-text search over bounded excerpts (no semantic recall);
  - a record's retention is `permanent` or `until` a date to review it, and Orbit Web never deletes a record by itself; there is no legal-hold workflow;
  - repository promotion is local, and pushing upstream stays a separately approved proposal;
  - runtime security's enabled path was measured in 0.8.1 and not re-measured here;
  - what ran, what did not and why is in `integrations/orbit-web/docs/0.8.2-acceptance.md`.
