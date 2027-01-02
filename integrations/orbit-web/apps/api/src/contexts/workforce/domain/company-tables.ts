// WHAT A COMPANY IS, IN THE DATABASE (0.9.1, ADR 0068): every table Orbit Web keeps, and whose its rows are -- the
// company's, which go when its owner deletes it, or the account's, which stay. A table is in one of the two lists and
// never in neither: a test reads the database's own catalogue and fails for one that nobody placed, so what a later
// release adds to a company cannot be left behind by its deletion.
//
// The order is the references': what refers to a row goes before it. So each step is a transaction of its own, holds
// nothing of anybody else's for long, and one cut short goes on where it stopped -- what is gone is gone, and what is
// left is found again. The office itself is not here: its row goes last, in the transaction that says the company is gone.

// Some rows of one table: every one of the account's ($1), or those `rows` names. $2 is the kinds of background work
// that are the account's own (never the company's).
export interface TableRows {
  table: string;
  rows?: string;
}

// One step: a table in pieces; or its rows together in one statement, where they refer to one another -- and, where the
// rows of two tables do, both tables' rows in that one statement.
export interface Removal {
  how: "pieces" | "together";
  of: readonly TableRows[];
}

const pieces = (...tables: (string | TableRows)[]): Removal[] => tables.map((t) => ({ how: "pieces", of: [typeof t === "string" ? { table: t } : t] }));
const together = (...tables: string[]): Removal => ({ how: "together", of: tables.map((table) => ({ table })) });

// An incident with an employee, their work or their mission in it. (A chat's or a research run's names none.)
const COMPANY_INCIDENT = "(employee_id IS NOT NULL OR assignment_id IS NOT NULL OR mission_id IS NOT NULL)";
// What Orbit Today keeps about the company's own work, never about an approval that stays (a push from a person's chat).
const COMPANY_SUBJECT = "subject LIKE 'orbit:%' AND NOT EXISTS (SELECT 1 FROM governance.approvals a WHERE a.account_id = $1 AND subject = 'orbit:approval:' || a.id)";

export const COMPANY_TABLES: readonly Removal[] = [
  ...pieces("autonomy.verifications", "autonomy.decisions", "autonomy.claims", "autonomy.outside_writes", "autonomy.occurrences", "autonomy.readings", "autonomy.drafts", "autonomy.source_reads", "autonomy.moments"),
  ...pieces(
    "autonomy.profile_revisions",
    "autonomy.profiles",
    "autonomy.stops",
    "autonomy.company_settings",
    "automation.grant_revisions",
    "automation.trigger_executions",
    "db_intelligence.attestations",
    "db_intelligence.fixture_grants",
    "db_intelligence.query_receipts",
    "db_intelligence.write_credentials",
    "db_intelligence.write_receipts",
    "db_intelligence.connections",
    "delivery.attempts",
    "delivery.deliveries",
    "delivery.destination_revisions",
    "delivery.destinations",
    "email.outbound",
    "email.mailbox_grants",
    "email.sync_state",
    "email.watched_folders",
    "enterprise.grants",
    "enterprise.rate_windows",
    "enterprise.requests",
    "enterprise.credentials",
    "enterprise.service_accounts",
    "executive.day_settings",
    "executive.day_tries",
    "executive.day_plans",
    "executive.events",
    "executive.mission_links",
    "executive.profile_drafts",
    "executive.staffing_requests",
  ),
  together("factory.capabilities"),
  ...pieces("factory.check_runs", "factory.checkpoints", "factory.ci_receipts", "factory.engine_consents", "factory.engine_receipts"),
  together("factory.evidence_records"),
  ...pieces("factory.external_attempts", "factory.positions", "factory.pull_requests", "factory.dispatch_intents"),
  together("factory.release_records"),
  together("factory.external_proposals"),
  ...pieces(
    "factory.pipelines",
    "factory.project_binding_revisions",
    "factory.runtime_selections",
    "factory.verification_receipts",
    "governance.department_policy_heads",
    { table: "governance.policy_overrides", rows: "kind = 'employee'" },
    "intelligence.experience_history",
    "intelligence.experiences",
    "intelligence.grant_uses",
    "objectives.evaluations",
    "objectives.key_results",
    "objectives.proposals",
    "objectives.objectives",
    "pull_reviews.files",
    "pull_reviews.reviews",
    "automation.incoming_events",
    "automation.event_source_revisions",
    "automation.trigger_rule_revisions",
    "automation.grants",
    "automation.trigger_rules",
    "records.files",
    "records.documents",
    { table: "security.events", rows: "run_kind IN ('assignment', 'executive')" },
    { table: "security.incident_actions", rows: `incident_id IN (SELECT i.id FROM security.incidents i WHERE i.account_id = $1 AND ${COMPANY_INCIDENT})` },
    { table: "security.incidents", rows: COMPANY_INCIDENT },
    "security.protections",
    "teams.heard",
    "teams.outbound",
    "teams.grants",
    "teams.watches",
    "automation.event_sources",
    // Every approval names the workspace it was asked from, or none: the company's are asked by its employees and by itself.
    { table: "governance.approvals", rows: "workspace_id IS NULL" },
    { table: "governance.run_bindings", rows: "kind IN ('assignment', 'executive')" },
    // (What a run was held to goes after the run.)
    "autonomy.authorizations",
    "autonomy.responsibility_revisions",
  ),
  together("autonomy.responsibilities"),
  ...pieces(
    "governance.department_policy_revisions",
    "today.links",
    { table: "today.personal_states", rows: COMPANY_SUBJECT },
    { table: "today.reminders", rows: COMPANY_SUBJECT },
    "factory.orders",
    "factory.transfer_decisions",
  ),
  together("factory.requirement_revisions", "factory.requirements"),
  ...pieces("factory.project_bindings"),
  together("executive.turns", "executive.messages"),
  ...pieces(
    "executive.conversations",
    // What the company may use of an MCP server is a setting of the server's, made with it, and the server stays.
    { table: "workforce.access_rules", rows: "NOT (scope = 'company' AND resource_kind = 'mcp_server')" },
  ),
  together("workforce.appointments"),
  together("workforce.artifacts"),
  ...pieces(
    "workforce.assignment_repositories",
    "workforce.attempt_inputs",
    "workforce.blobs",
    "workforce.clarification_routes",
    "workforce.clarifications",
    "workforce.compute_reservations",
    "workforce.consumer_inbox",
    "workforce.conversation_runs",
    "workforce.data_shares",
    "workforce.decisions",
    "workforce.delegation_grants",
    "workforce.desk_publications",
    "workforce.employee_profiles",
    "workforce.employee_repository_versions",
    "workforce.employee_repositories",
    "workforce.employee_resources",
    "workforce.events",
    "workforce.handoffs",
    "workforce.idempotency_keys",
    { table: "workforce.jobs", rows: "kind <> ALL($2::text[])" },
    "workforce.mission_inputs",
    "workforce.mission_repositories",
    "workforce.occurrences",
    "workforce.repository_catalog",
    "workforce.run_commands",
    "workforce.run_connections",
    "workforce.runs",
  ),
  // An assignment in an employee's hands has its reservation at every commit, so they go in one.
  together("workforce.reservations", "workforce.assignments"),
  ...pieces(
    "workforce.sandboxes",
    "workforce.schedule_revisions",
    "workforce.schedules",
    // What the research library holds is counted here too.
    { table: "workforce.storage_usage", rows: "category <> 'research'" },
    "workforce.team_room_changes",
    "workforce.team_rooms",
    "workforce.missions",
    "workforce.mission_template_revisions",
    "workforce.mission_templates",
    "workforce.toolbox_items",
  ),
  together("workforce.employees"),
  ...pieces("workforce.departments"),
];

// The account's, whatever becomes of its company -- and the office's own row, which goes last (office-deletion).
export const KEPT_TABLES: readonly string[] = [
  // Who signs in, how the account is set up, its AI connections, and its chats.
  "app.account_sessions",
  "app.account_settings",
  "app.accounts",
  "app.ai_connections",
  "app.events",
  "app.external_identities",
  "app.images",
  "app.login_throttle",
  "app.messages",
  "app.microsoft_app",
  "app.microsoft_certificates",
  "app.plugin_grants",
  "app.project_inventories",
  "app.runs",
  "app.runtime_installations",
  "app.session_access",
  "app.sessions",
  "app.setup_codes",
  "app.shares",
  "app.users",
  // A mailbox a person signed in to: which employee may use it goes, the sign-in stays.
  "email.connections",
  "email.sign_ins",
  // The account's policy, and the record of everything that was done -- the company's deletion too.
  "governance.account_resources",
  "governance.audit_chains",
  "governance.audit_checkpoints",
  "governance.audit_events",
  "governance.finding_resolutions",
  "governance.isolation_checks",
  "governance.policy_heads",
  "governance.policy_revisions",
  "governance.reports",
  // The research library.
  "research.research_chunks",
  "research.research_citations",
  "research.research_events",
  "research.research_finding_citations",
  "research.research_findings",
  "research.research_messages",
  "research.research_notes",
  "research.research_run_passages",
  "research.research_run_revisions",
  "research.research_runs",
  "research.research_session_sources",
  "research.research_sessions",
  "research.research_source_revisions",
  "research.research_sources",
  "research.research_workspace_access",
  "research.research_workspaces",
  // The installation's sensor feed (no account's).
  "security.feed",
  // A person's own day: what was found for them at their providers.
  "today.briefings",
  "today.connections",
  "today.item_events",
  "today.item_matches",
  "today.items",
  "today.preferences",
  "today.rounds",
  "today.sign_ins",
  "today.source_streams",
  "today.source_wakes",
  "today.sources",
  "today.sync_run_sources",
  "today.sync_runs",
  "today.teams_subscriptions",
  // How much of the host this account may use, and what only ever counts up.
  "workforce.budgets",
  "workforce.capacity",
  "workforce.consumer_registrations",
  "workforce.office_versions",
  "workforce.offices",
];
