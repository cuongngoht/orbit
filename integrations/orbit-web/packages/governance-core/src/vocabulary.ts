// THE GOVERNANCE VOCABULARY: every word a policy, a decision or an audit record may use, declared once.
//
// An ACTION is a row of ACTIONS, never a command line and never a tool name. Each row says WHERE the action is
// enforced, because a decision is only worth what stands behind it:
//
//   boundary  the container, the broker or the egress proxy holds it -- the agent cannot change it. Only a boundary
//             action may ever be reported as PREVENTED.
//   control   the API refuses it for a caller without the authority (the account owner's session, a run's token).
//   runtime   the agent runtime is CONFIGURED to respect it (a flag, a tool list). Defence in depth: it rests on the
//             agent's own cooperation and is never called enforcement.
//   none      nothing here can carry the action out, so it can only ever be denied.
//
// A CEILING is the loosest effect a kind of principal may ever receive for an action, whatever a rule says: an agent
// can never be allowed to modify the policy that governs it, and nobody is ever allowed to read a raw credential.

export const EFFECTS = ["allow", "require_approval", "deny"] as const;
export type Effect = (typeof EFFECTS)[number];

const RANK: Record<Effect, number> = { allow: 0, require_approval: 1, deny: 2 };

export const rankOf = (effect: Effect): number => RANK[effect];

// Deny overrides approval, approval overrides allow.
export const strictest = (a: Effect, b: Effect): Effect => (RANK[a] >= RANK[b] ? a : b);

export const isEffect = (v: unknown): v is Effect => typeof v === "string" && (EFFECTS as readonly string[]).includes(v);

// Who may be decided for: a person (the account's owner), an agent (a run, by its token), a service (Orbit Web's own
// task for an account: the scheduler, Automation) and -- since 0.8.2 -- an EXTERNAL system calling the Enterprise
// Department API with a key of one of the account's service accounts: never a person, never Orbit Web itself, and
// never above what its service account was granted.
export const PRINCIPAL_TYPES = ["human", "agent", "service", "external"] as const;
export type PrincipalType = (typeof PRINCIPAL_TYPES)[number];

export const isPrincipalType = (v: unknown): v is PrincipalType => typeof v === "string" && (PRINCIPAL_TYPES as readonly string[]).includes(v);

// Unknown is never production: an environment is production only when somebody declared it.
export const ENVIRONMENTS = ["local", "test", "development", "staging", "production", "unknown"] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

export const isEnvironment = (v: unknown): v is Environment => typeof v === "string" && (ENVIRONMENTS as readonly string[]).includes(v);

export const ENFORCEMENT_POINTS = ["boundary", "control", "runtime", "none"] as const;
export type EnforcementPoint = (typeof ENFORCEMENT_POINTS)[number];

// The subjects a Constitution speaks about; every action belongs to one.
export const POLICY_SUBJECTS = ["execution", "resources", "credentials", "filesystem", "network", "tools", "git", "production", "governance"] as const;
export type PolicySubject = (typeof POLICY_SUBJECTS)[number];

export interface ActionSpec {
  summary: string;
  subject: PolicySubject;
  enforcement: EnforcementPoint;
  // Loosening it is a high-risk change of policy.
  sensitive: boolean;
  // The loosest effect each kind of principal may ever receive. A kind that is not named has no ceiling -- and every
  // action names `external` (policy.spec.ts holds it), so no action reaches an external system by being forgotten.
  ceiling: Partial<Record<PrincipalType, Effect>>;
  // The parameters that make one request THE SAME request as another: what an approval is bound to.
  fingerprint: readonly string[];
}

const NOBODY: Record<PrincipalType, Effect> = { human: "deny", agent: "deny", service: "deny", external: "deny" };
const PEOPLE_ONLY: Partial<Record<PrincipalType, Effect>> = { agent: "deny", service: "deny", external: "deny" };
// A production action is never simply allowed to an agent: the most it gets is one approval of exactly it.
const PROTECTED: Partial<Record<PrincipalType, Effect>> = { agent: "require_approval", service: "require_approval", external: "deny" };
// An external system reaches the office only through the Enterprise Department API's own actions (and the assignment
// they lead to): every other action is never its own.
const NOT_EXTERNAL: Partial<Record<PrincipalType, Effect>> = { external: "deny" };

export const ACTIONS = {
  "agent.run.start": { summary: "Start a run of an agent in a workspace.", subject: "execution", enforcement: "control", sensitive: false, ceiling: NOT_EXTERNAL, fingerprint: ["workspace", "agent"] },
  "repository.read": { summary: "Read the workspace's repository.", subject: "resources", enforcement: "runtime", sensitive: false, ceiling: NOT_EXTERNAL, fingerprint: ["workspace"] },
  "repository.write": { summary: "Change files of the workspace's repository.", subject: "resources", enforcement: "runtime", sensitive: false, ceiling: NOT_EXTERNAL, fingerprint: ["workspace"] },
  "workspace.execute": { summary: "Run commands in the workspace: builds, tests, local tools.", subject: "tools", enforcement: "runtime", sensitive: false, ceiling: NOT_EXTERNAL, fingerprint: ["workspace"] },
  "tool.web": { summary: "Use the runtime's own web fetch and web search tools.", subject: "tools", enforcement: "runtime", sensitive: true, ceiling: NOT_EXTERNAL, fingerprint: ["workspace"] },
  // A connector of the account: one of its claude.ai connectors, or an installed plugin's MCP server. The account's owner
  // chooses which a chat and research may use; the policy then decides each one, for each run.
  "tool.connector": { summary: "Use one of the account's connectors (claude.ai's, an installed plugin's server, or -- an employee's ask, made by Orbit Web with a sign-in kept on its side -- GitHub, Azure DevOps or one of the account's MCP servers).", subject: "tools", enforcement: "runtime", sensitive: true, ceiling: NOT_EXTERNAL, fingerprint: ["connector"] },
  "network.egress": { summary: "Open a connection from the agent's runtime to a host.", subject: "network", enforcement: "boundary", sensitive: true, ceiling: NOT_EXTERNAL, fingerprint: ["host", "port"] },
  "filesystem.outside_workspace": { summary: "Reach files outside the agent's own storage.", subject: "filesystem", enforcement: "boundary", sensitive: true, ceiling: PEOPLE_ONLY, fingerprint: ["path"] },
  "credential.read_raw": { summary: "Read a stored credential itself: a token, a sign-in file, a session.", subject: "credentials", enforcement: "boundary", sensitive: true, ceiling: NOBODY, fingerprint: ["credential"] },
  "settings.privileged.write": { summary: "Turn on a setting that hands the agent a sign-in or lets a repository's code run.", subject: "credentials", enforcement: "control", sensitive: true, ceiling: PEOPLE_ONLY, fingerprint: ["setting"] },
  // Git with the remote is the account policy's to decide, for an agent as for a person: allowed, Orbit Web pushes at once;
  // a person approves first, it waits for one approval of exactly that push. Never forced, never the default branch.
  "connector.write": { summary: "An employee's write through one of the account's connectors -- a comment on a work item or an issue, a work item's state -- carried out by Orbit Web with a sign-in kept on its side.", subject: "tools", enforcement: "boundary", sensitive: true, ceiling: NOT_EXTERNAL, fingerprint: ["connector", "target", "operation", "digest"] },
  "repository.push": { summary: "Git: push the work's branch to its remote repository.", subject: "git", enforcement: "boundary", sensitive: true, ceiling: NOT_EXTERNAL, fingerprint: ["repository", "remote", "ref", "commit", "force", "expectedRemoteOid"] },
  "deployment.production": { summary: "Deploy to a production environment.", subject: "production", enforcement: "boundary", sensitive: true, ceiling: PROTECTED, fingerprint: ["environment", "target", "revision"] },
  "database.production.migrate": { summary: "Migrate a production database.", subject: "production", enforcement: "boundary", sensitive: true, ceiling: PROTECTED, fingerprint: ["environment", "target", "revision"] },
  "data.production.destroy": { summary: "Delete or overwrite production data.", subject: "production", enforcement: "none", sensitive: true, ceiling: PROTECTED, fingerprint: ["environment", "target", "operation"] },
  "governance.policy.propose": { summary: "Hand in a draft of the account's policy for its owner to consider.", subject: "governance", enforcement: "control", sensitive: false, ceiling: NOT_EXTERNAL, fingerprint: ["account"] },
  "governance.policy.modify": { summary: "Change, confirm or publish the account's policy.", subject: "governance", enforcement: "control", sensitive: true, ceiling: PEOPLE_ONLY, fingerprint: ["account"] },
  "governance.approval.decide": { summary: "Approve or reject a protected action.", subject: "governance", enforcement: "control", sensitive: true, ceiling: PEOPLE_ONLY, fingerprint: ["approval"] },
  "governance.audit.modify": { summary: "Change or remove an audit record.", subject: "governance", enforcement: "control", sensitive: true, ceiling: NOBODY, fingerprint: ["event"] },
  // THE VIRTUAL OFFICE (0.8.0): what an account's owner -- or, within its grant, a manager employee -- does with it.
  "office.department.manage": { summary: "Create, rename, reorder or archive the office's departments.", subject: "governance", enforcement: "control", sensitive: false, ceiling: PEOPLE_ONLY, fingerprint: ["account"] },
  "office.roster.manage": { summary: "Move an employee between departments, or change who manages whom.", subject: "governance", enforcement: "control", sensitive: false, ceiling: PEOPLE_ONLY, fingerprint: ["employee"] },
  "employee.hire": { summary: "Hire a permanent AI employee, or change one's employment.", subject: "execution", enforcement: "control", sensitive: true, ceiling: PEOPLE_ONLY, fingerprint: ["employee"] },
  "employee.hire_assistant": { summary: "Engage a temporary assistant for one mission, within its lead's quota (the CEO's or a manager's).", subject: "execution", enforcement: "control", sensitive: true, ceiling: NOT_EXTERNAL, fingerprint: ["mission", "employee"] },
  "employee.resources.change": { summary: "Change the CPU, memory or storage an employee's attempts may use.", subject: "resources", enforcement: "control", sensitive: false, ceiling: PEOPLE_ONLY, fingerprint: ["employee"] },
  // AN EMPLOYEE'S DESK is the account's: a person looks into it (read only, every look recorded) and cleans it up when
  // it fills -- never while its work could still change it, and never an agent. Accepted work the desk could not take
  // (0.8.2) is a person's too: published once the desk has room, or let go.
  "employee.desk.read": { summary: "Look into an employee's desk: what it holds, and a file's text (read only).", subject: "resources", enforcement: "control", sensitive: true, ceiling: PEOPLE_ONLY, fingerprint: ["employee"] },
  "employee.desk.clean": { summary: "Remove files from an employee's desk, or empty its dependency cache, while it holds no work.", subject: "resources", enforcement: "control", sensitive: true, ceiling: PEOPLE_ONLY, fingerprint: ["employee"] },
  "employee.desk.publish": { summary: "Publish accepted work an employee's desk could not take, or let it go.", subject: "resources", enforcement: "control", sensitive: true, ceiling: PEOPLE_ONLY, fingerprint: ["employee"] },
  "employee.repositories.read": { summary: "Look at an employee's managed repositories: where each line stands, its versions and what it holds on disk (never a file).", subject: "resources", enforcement: "control", sensitive: true, ceiling: PEOPLE_ONLY, fingerprint: ["employee"] },
  "employee.repositories.sync": { summary: "Have one of an employee's managed repositories synced with its upstream now (only while the employee may still read it).", subject: "resources", enforcement: "control", sensitive: true, ceiling: PEOPLE_ONLY, fingerprint: ["employee"] },
  "employee.repositories.remove": { summary: "Remove one of an employee's managed repositories, a quarantined one included: its bytes on the employee's volume and its record.", subject: "resources", enforcement: "control", sensitive: true, ceiling: PEOPLE_ONLY, fingerprint: ["employee"] },
  // An external system's intake (enterprise.mission.create) gives its mission through this one: the only office action an
  // external principal reaches, and only once its own action was decided.
  "work.assign": { summary: "Give a mission to an employee, or decide on its result.", subject: "execution", enforcement: "control", sensitive: false, ceiling: { external: "allow" }, fingerprint: ["employee"] },
  "work.delegate": { summary: "Give a part of an assignment to another employee.", subject: "execution", enforcement: "control", sensitive: false, ceiling: NOT_EXTERNAL, fingerprint: ["employee"] },
  "artifact.publish": { summary: "Publish a handoff's files as immutable artifacts of the account.", subject: "resources", enforcement: "control", sensitive: false, ceiling: NOT_EXTERNAL, fingerprint: ["assignment"] },
  "notification.send": { summary: "Deliver an accepted result to a recipient.", subject: "resources", enforcement: "control", sensitive: true, ceiling: NOT_EXTERNAL, fingerprint: ["recipient", "digest"] },
  "budget.change": { summary: "Change the account's resource budget (never above the operator's authorization).", subject: "resources", enforcement: "control", sensitive: false, ceiling: PEOPLE_ONLY, fingerprint: ["account"] },
  "connection.manage": { summary: "Add, change, sign out or remove an AI connection, an MCP server or a mailbox of the account, an employee's own grant of a mailbox or of a Teams account, or the installation's Microsoft app.", subject: "credentials", enforcement: "control", sensitive: true, ceiling: PEOPLE_ONLY, fingerprint: ["connection"] },
  // GOVERNED AUTONOMOUS OPERATIONS (0.8.2): work an external system or an event brings in, results delivered outside the
  // office, mail, what an employee learns, how it performs and what the company aims for -- each its own action, decided
  // as every other. An action that can wait for a person names the intent it is about (its own id) in its fingerprint,
  // so two requests never share one approval.
  "service_account.manage": { summary: "Create, rotate, revoke or change what a service account of the Enterprise API may do.", subject: "credentials", enforcement: "control", sensitive: true, ceiling: PEOPLE_ONLY, fingerprint: ["serviceAccount"] },
  "enterprise.mission.create": { summary: "An external system, with a key of one of the account's service accounts, asks a department to take on a mission made from one of the account's templates.", subject: "execution", enforcement: "control", sensitive: true, ceiling: { agent: "deny", external: "allow" }, fingerprint: ["requestId", "serviceAccount", "department", "template", "templateRevision", "inputDigest"] },
  "enterprise.artifact.read": { summary: "An external system reads the accepted results of a mission its own service account asked for.", subject: "resources", enforcement: "control", sensitive: true, ceiling: { agent: "deny", external: "allow" }, fingerprint: ["serviceAccount", "mission", "artifact"] },
  "automation.configure": { summary: "Add, change or turn off the account's event sources, trigger rules, mission templates or automation grants.", subject: "governance", enforcement: "control", sensitive: true, ceiling: PEOPLE_ONLY, fingerprint: ["subject"] },
  "automation.execute": { summary: "Automation gives a mission made from a template because an event matched a trigger rule, within an automation grant.", subject: "execution", enforcement: "control", sensitive: true, ceiling: { agent: "deny", external: "deny" }, fingerprint: ["executionId", "grant", "rule", "template", "department"] },
  "delivery.configure": { summary: "Add or change where accepted results are delivered outside the office: a webhook, a mailbox.", subject: "governance", enforcement: "control", sensitive: true, ceiling: PEOPLE_ONLY, fingerprint: ["destination"] },
  "delivery.send": { summary: "Deliver a mission's accepted results to a destination outside the office (a webhook, an email), carried out by Orbit Web.", subject: "resources", enforcement: "boundary", sensitive: true, ceiling: { agent: "deny", external: "deny" }, fingerprint: ["deliveryId", "destination", "destinationRevision", "recipient", "operation", "artifactDigest", "payloadDigest"] },
  "email.read": { summary: "An employee reads mail of a mailbox folder it was granted, through Orbit Web (never the mailbox's sign-in).", subject: "tools", enforcement: "boundary", sensitive: true, ceiling: NOT_EXTERNAL, fingerprint: ["connection", "mailbox", "folder"] },
  "email.send": { summary: "Send, or reply to, mail from a connected mailbox, carried out by Orbit Web with a sign-in kept on its side.", subject: "tools", enforcement: "boundary", sensitive: true, ceiling: NOT_EXTERNAL, fingerprint: ["outboundId", "connection", "mailbox", "operation", "recipients", "contentDigest", "inReplyTo"] },
  // (0.9.0) A person's own conversations: read only where they let it, and written to as them only what one of them approved.
  "teams.read": { summary: "An employee reads a Teams conversation it was granted, through Orbit Web (never the account's sign-in).", subject: "tools", enforcement: "boundary", sensitive: true, ceiling: NOT_EXTERNAL, fingerprint: ["connection", "conversation"] },
  "teams.send": { summary: "Send a message an employee proposed to a Teams chat, as the person whose account it is, carried out by Orbit Web with a sign-in kept on its side. What a rule's or another system's work proposes waits for a person even where a rule here allows it.", subject: "tools", enforcement: "boundary", sensitive: true, ceiling: NOT_EXTERNAL, fingerprint: ["outboundId", "connection", "conversation", "people", "textDigest"] },
  "intelligence.promote": { summary: "Make a lesson an employee wrote during accepted work part of what that employee recalls (never another's).", subject: "resources", enforcement: "control", sensitive: false, ceiling: { agent: "deny", external: "deny" }, fingerprint: ["employee", "experience", "contentDigest"] },
  "performance.read": { summary: "Read an employee's or a department's performance measures.", subject: "governance", enforcement: "control", sensitive: false, ceiling: NOT_EXTERNAL, fingerprint: ["employee"] },
  "objective.manage": { summary: "Create, change or close the company's objectives and their key results.", subject: "governance", enforcement: "control", sensitive: false, ceiling: PEOPLE_ONLY, fingerprint: ["objective"] },
  "objective.evaluate": { summary: "Evaluate an objective's progress from its measurements, on its cadence.", subject: "execution", enforcement: "control", sensitive: false, ceiling: { agent: "deny", external: "deny" }, fingerprint: ["objective"] },
  "objective.propose": { summary: "Propose work towards an objective, for the account's owner to decide.", subject: "governance", enforcement: "control", sensitive: false, ceiling: NOT_EXTERNAL, fingerprint: ["objective"] },
  // 0.8.2 operational hardening: the company's records -- the accepted work it keeps (corporate and department records).
  "records.read": { summary: "Read the company's records: accepted documents, their provenance and their files.", subject: "resources", enforcement: "control", sensitive: true, ceiling: PEOPLE_ONLY, fingerprint: ["record"] },
  "records.manage": { summary: "Change how the company keeps a record (its classification, its retention) or publish it again.", subject: "governance", enforcement: "control", sensitive: false, ceiling: PEOPLE_ONLY, fingerprint: ["record"] },
  // 0.8.2 operational hardening: what the company's employees may use of its repositories, MCP servers and mailboxes --
  // the repository catalog, the company's and each department's access, an employee's restriction or exception.
  "access.manage": { summary: "Set what the company's employees may use: register its repositories, and set the company's, a department's or an employee's access to a repository, an MCP server or a mailbox.", subject: "governance", enforcement: "control", sensitive: true, ceiling: PEOPLE_ONLY, fingerprint: ["account"] },
  // 0.8.2 Governed Autonomous Software Factory (ADR 0065): people-only provisioning, single-engineer setup, lifecycle,
  // and owner-authorized handoff of a frozen requirement revision to the Software Factory.
  "factory.manage": { summary: "Provision, configure, suspend, resume or disable the optional Software Factory department and its single permanent engineer.", subject: "governance", enforcement: "control", sensitive: true, ceiling: PEOPLE_ONLY, fingerprint: ["account"] },
  "factory.transfer": { summary: "Authorize an exact handoff of an accepted requirement revision to the Software Factory.", subject: "execution", enforcement: "control", sensitive: true, ceiling: PEOPLE_ONLY, fingerprint: ["requirement", "revision", "transferDigest"] },
  // 0.8.2 Governed external-effect boundaries for Software Factory Git/PR, Merge, Staging, Rollback & External DB Writes:
  // Non-production operational boundaries may be set to `allow` (the permissive default), `require_approval`, or `deny` in
  // Governance; production boundaries above stay capped by `PROTECTED` (`require_approval` max for agents).
  "repository.pull_request": { summary: "Create or reconcile a remote pull request pinned to an exact base commit, candidate tree and normalized patch.", subject: "git", enforcement: "boundary", sensitive: true, ceiling: NOT_EXTERNAL, fingerprint: ["proposalId", "repository", "baseCommit", "candidateTree", "headBranch", "baseBranch", "operationDigest"] },
  "repository.merge": { summary: "Merge an approved pull request pinned to exact head SHA, branch protection and verified CI checks.", subject: "git", enforcement: "boundary", sensitive: true, ceiling: NOT_EXTERNAL, fingerprint: ["proposalId", "repository", "prNumber", "expectedHeadSha", "baseBranch", "mergeMethod", "operationDigest"] },
  "deployment.staging": { summary: "Deploy a verified pinned artifact to a registered staging target through a trusted pipeline.", subject: "production", enforcement: "boundary", sensitive: true, ceiling: NOT_EXTERNAL, fingerprint: ["proposalId", "pipeline", "environment", "revision", "artifactDigest", "inputDigest"] },
  "deployment.rollback": { summary: "Roll back a deployment target to a known-good verified release artifact.", subject: "production", enforcement: "boundary", sensitive: true, ceiling: NOT_EXTERNAL, fingerprint: ["proposalId", "pipeline", "environment", "targetRevision", "artifactDigest"] },
  "database.external.write": { summary: "Execute a separately approved, bounded external database write with schema/data preconditions and affected-row ceiling.", subject: "production", enforcement: "boundary", sensitive: true, ceiling: NOT_EXTERNAL, fingerprint: ["proposalId", "connection", "environment", "statementDigest", "paramsDigest", "maxAffectedRows"] },
  // ORBIT TODAY (0.9.0, ADR 0067): what a person has to do, read with their OWN sign-in at a provider. A person connects,
  // chooses what is watched, plans and hands work over; Orbit Web's own tasks (`service`) only read what was chosen and
  // prepare text. None of them writes outside Orbit, and choosing what to watch grants no employee anything.
  "today.source.manage": { summary: "Connect a person's own GitHub or Azure DevOps identity to Orbit Today, choose what is watched with it, pause it, confirm it or end it.", subject: "credentials", enforcement: "control", sensitive: true, ceiling: PEOPLE_ONLY, fingerprint: ["target"] },
  "today.read": { summary: "Read Orbit Today: the work found for a person, their plan of it, their briefings and reminders.", subject: "resources", enforcement: "control", sensitive: false, ceiling: PEOPLE_ONLY, fingerprint: ["account"] },
  "today.sync": { summary: "Read the sources a person chose to watch, with that person's own sign-in: on their schedule, after a provider's event, or when asked.", subject: "resources", enforcement: "control", sensitive: false, ceiling: { agent: "deny", external: "deny" }, fingerprint: ["connection"] },
  "today.plan.change": { summary: "Change a person's own plan of their day: pin, order, time, snooze or set work aside, and choose how briefings and reminders run.", subject: "resources", enforcement: "control", sensitive: false, ceiling: PEOPLE_ONLY, fingerprint: ["subject"] },
  "today.delegate": { summary: "Make a mission or a software requirement from work Today found, or tie it to one that is there.", subject: "execution", enforcement: "control", sensitive: false, ceiling: PEOPLE_ONLY, fingerprint: ["item", "round", "purpose"] },
  "executive.plan.prepare": { summary: "Have the CEO prepare a plan of the owner's day by itself, from their briefing and the work they let it read: text for a person to use, never an action.", subject: "execution", enforcement: "control", sensitive: true, ceiling: { agent: "deny", external: "deny" }, fingerprint: ["period", "employee", "briefing"] },
  // Its resource names the AI: a rule can keep one of them from ever being given it (runtime:codex).
  "executive.today.read": { summary: "Give the CEO, on the AI its owner allowed, what waits for the owner on Orbit Today: the work at the providers they chose, and what waits for them inside Orbit.", subject: "resources", enforcement: "control", sensitive: true, ceiling: { agent: "deny", external: "deny" }, fingerprint: ["runtime", "connection"] },
  "review.prepare": { summary: "Have a department prepare the draft of a pull request's review because a rule matched, within an automation grant: never posted.", subject: "execution", enforcement: "control", sensitive: true, ceiling: { agent: "deny", external: "deny" }, fingerprint: ["grant", "rule", "repository", "pullRequest", "headSha"] },
  // EMPLOYEE AUTONOMY (0.9.1, ADR 0069): an employee begins work by itself. Whether it may at all, and what it looks after,
  // is a person's to say -- never the CEO's, a manager's or the employee's own; each piece of work it then begins is
  // decided on its own, by the department's policy too, and this action gives it nothing but that beginning.
  "autonomy.configure": { summary: "Set an employee's autonomy and its responsibilities: their limits, switching them on or off, pausing them, and the company's emergency stop.", subject: "governance", enforcement: "control", sensitive: true, ceiling: PEOPLE_ONLY, fingerprint: ["subject"] },
  "autonomy.execute": { summary: "An employee begins a piece of work by itself, for one of its responsibilities, within what a person said yes to.", subject: "execution", enforcement: "control", sensitive: true, ceiling: { agent: "deny", external: "deny" }, fingerprint: ["occurrence", "employee", "responsibility", "revision", "subject", "round", "workDigest"] },
} as const satisfies Record<string, ActionSpec>;

export type ActionKind = keyof typeof ACTIONS;

export const ACTION_KINDS = Object.keys(ACTIONS) as ActionKind[];

export const isActionKind = (v: unknown): v is ActionKind => typeof v === "string" && Object.hasOwn(ACTIONS, v);

export const actionSpec = (kind: ActionKind): ActionSpec => ACTIONS[kind];

// The settings the account's owner, and the policy, stand in front of. Widening one hands the agent authority.
export const PRIVILEGED_SETTINGS = ["githubForClaude", "azureForClaude", "projectPlugins"] as const;
export type PrivilegedSetting = (typeof PRIVILEGED_SETTINGS)[number];

// THE CLAUDE ACCOUNT'S OWN SERVICE: where the Claude Code CLI signs in and reaches its model (the hosts Anthropic
// documents for Claude Code: the API, Claude Console's sign-in and claude.ai's). Declared once: the default policy
// lets a chat's or a research session's agent reach exactly these.
export const CLAUDE_ACCOUNT_HOSTS = [
  { rule: "egress-model-api", host: "api.anthropic.com", port: 443 },
  { rule: "egress-model-auth", host: "platform.claude.com", port: 443 },
  { rule: "egress-model-account", host: "claude.ai", port: 443 },
] as const;

export const isClaudeAccountHost = (host: string, port: number): boolean => CLAUDE_ACCOUNT_HOSTS.some((h) => h.host === host.toLowerCase() && h.port === port);

// Why a decision came out the way it did. A decision carries every code that applied, in the order it applied.
export const REASON_CODES = [
  "RULE_MATCHED",
  "DEFAULT_DECISION",
  "OVERLAY_NARROWED",
  "PRINCIPAL_CEILING",
  "NO_EXECUTOR",
  "NO_PUBLISHED_POLICY",
  "UNKNOWN_ACTION",
  "NO_VERIFIED_IDENTITY",
  "ACCOUNT_MISMATCH",
  "ISOLATION_NOT_PROVEN",
  "AUDIT_UNAVAILABLE",
  // An employee's connection, decided by the policy's employee network access (network.ts): any public host on 80 or
  // 443 (AUTONOMOUS), a host the allow-list names (RESTRICTED), a host it does not name, a port that is not 80 or 443.
  "EMPLOYEE_NETWORK_AUTONOMOUS",
  "EMPLOYEE_NETWORK_ALLOWED",
  "EMPLOYEE_NETWORK_NOT_LISTED",
  "EMPLOYEE_NETWORK_PORT",
  // An employee's request decided with its department's policy (department.ts): the department set an action the company
  // delegated to it; the department narrowed what the company said; the department's choice was held to the company's
  // delegation (a cap lowered after it was published); a grant the decision needs is not held.
  "DEPARTMENT_DECIDED",
  "DEPARTMENT_NARROWED",
  "DELEGATION_CAPPED",
  "NO_GRANT",
  // (0.9.1) What an employee's own work asks for, held to the yes a person gave what it began for (EvaluationFacts.yes):
  // that yes was taken back; it ran out; it was given anew and no longer lets this; it says no such action; it names no such
  // place, or nobody of that address; its employee's mode does nothing outside Orbit Web; the company stopped all such work.
  "RESPONSIBILITY_GRANT_ENDED",
  "RESPONSIBILITY_GRANT_EXPIRED",
  "RESPONSIBILITY_GRANT_CHANGED",
  "RESPONSIBILITY_ACTION_NOT_NAMED",
  "RESPONSIBILITY_RESOURCE_NOT_NAMED",
  "AUTONOMY_MODE_INTERNAL",
  "AUTONOMY_STOPPED",
] as const;
export type ReasonCode = (typeof REASON_CODES)[number];

// Why a person's yes to an employee's own work does not let something: each a deny, and the decision names it.
export const OWN_WORK_REASONS = ["RESPONSIBILITY_GRANT_ENDED", "RESPONSIBILITY_GRANT_EXPIRED", "RESPONSIBILITY_GRANT_CHANGED", "RESPONSIBILITY_ACTION_NOT_NAMED", "RESPONSIBILITY_RESOURCE_NOT_NAMED", "AUTONOMY_MODE_INTERNAL", "AUTONOMY_STOPPED"] as const satisfies readonly ReasonCode[];
export type OwnWorkReason = (typeof OWN_WORK_REASONS)[number];

// What a decision is about, inside one account: the account itself (its settings, its policy), one of its chats
// (Claude Code workspaces), one of its research workspaces, or one of its employees (an assignment's run). Every run is
// held to its account's policy, and says which.
export const ENFORCEMENT_SCOPES = ["ACCOUNT", "ACCOUNT_WORKSPACE", "ACCOUNT_RESEARCH", "ACCOUNT_EMPLOYEE"] as const;
export type EnforcementScope = (typeof ENFORCEMENT_SCOPES)[number];

// The kinds of run a policy decides for: a chat's, a research session's, an employee's assignment, and an employee's
// bounded answer in CEO Chat (executive: no tool, decided as the employee, like its assignments).
export const RUN_KINDS = ["chat", "research", "assignment", "executive"] as const;
export type RunKind = (typeof RUN_KINDS)[number];

export const isRunKind = (v: unknown): v is RunKind => typeof v === "string" && (RUN_KINDS as readonly string[]).includes(v);

// What a run's decisions are about.
export const RUN_SCOPES: Record<RunKind, EnforcementScope> = { chat: "ACCOUNT_WORKSPACE", research: "ACCOUNT_RESEARCH", assignment: "ACCOUNT_EMPLOYEE", executive: "ACCOUNT_EMPLOYEE" };
