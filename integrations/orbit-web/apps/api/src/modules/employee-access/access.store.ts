// WHAT THE COMPANY'S EMPLOYEES MAY USE, AS IT IS KEPT (0.8.2): the repositories the company registered
// (workforce.repository_catalog), the rules each scope set (workforce.access_rules), the repositories a mission's work may
// clone (workforce.mission_repositories) -- and, read only, what the resolver needs of the email context's mailboxes and of
// the Teams accounts a person connected (each connection, and the department and employee grants on it). Nothing here
// decides who holds what: the one resolver (contexts/workforce/domain/access.ts) does, from what this reads.
import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import type { AccessMode, AccessResourceKind, AccessRule, AccessScope, GrantedMode, RepositoryCatalogEntry, RepositorySource } from "@orbit-web/contracts";
import { Db, type Row } from "../../infra/db/db.js";

const s = (v: unknown): string => String(v);
const maybe = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
const ZERO = "00000000-0000-0000-0000-000000000000";

// A rule as kept, with whose it is.
export interface StoredRule extends AccessRule {
  scope: AccessScope;
  departmentId: string | null;
  employeeId: string | null;
}

// A rule's subject: the company, one department, one employee.
export type RuleSubject = { scope: "company" } | { scope: "department"; id: string } | { scope: "employee"; id: string };

// A mailbox as the resolver needs it: what it is, and whether it is the account's still (not disconnected -- whether its
// sign-in works NOW is the reading's to say: a grant gives nothing while it does not, and gives again once a person signs
// in again).
export interface MailboxResource {
  id: string;
  mailbox: string;
  provider: string;
  state: string;
  usable: boolean;
}

// A Teams account a person connected, likewise (whether its sign-in works now is the reading's to say).
export interface TeamsAccountResource {
  id: string;
  account: string;
  state: string;
  usable: boolean;
}

export interface DatabaseResource {
  id: string;
  name: string;
  engine: string;
  environment: string;
  databaseName: string;
  usable: boolean;
}

// A live grant on a mailbox (not revoked, not past its end), and whose it is.
export interface MailboxGrantLayerRow {
  id: string;
  connectionId: string;
  employeeId: string | null;
  departmentId: string | null;
  mayReply: boolean;
  maySend: boolean;
  folderIds: string[];
}

// A live grant on a Teams account's conversations, and whose it is.
export interface ConversationGrantLayerRow {
  id: string;
  connectionId: string;
  employeeId: string | null;
  departmentId: string | null;
  mayPropose: boolean;
  // By their keys.
  conversations: string[];
}

function entryOf(r: Row): RepositoryCatalogEntry {
  return {
    id: s(r.id),
    source: s(r.source) as RepositorySource,
    externalId: s(r.external_id),
    fullName: s(r.full_name),
    owner: s(r.owner),
    project: maybe(r.project),
    name: s(r.name),
    defaultBranch: maybe(r.default_branch),
    registeredBy: s(r.registered_by),
    registeredAt: s(r.registered_at),
    archivedAt: maybe(r.archived_at),
    version: Number(r.version),
  };
}

function ruleOf(r: Row): StoredRule {
  return {
    scope: s(r.scope) as AccessScope,
    departmentId: maybe(r.department_id),
    employeeId: maybe(r.employee_id),
    kind: s(r.resource_kind) as AccessResourceKind,
    resourceId: s(r.resource_id),
    mode: s(r.mode) as AccessMode,
    ceiling: maybe(r.ceiling) as GrantedMode | null,
    branches: strings(r.branches),
    setBy: maybe(r.set_by),
    setAt: maybe(r.set_at),
    version: Number(r.version),
  };
}

const subjectId = (subject: RuleSubject): string | null => (subject.scope === "company" ? null : subject.id);

@Injectable()
export class AccessStore {
  constructor(@Inject(Db) private readonly db: Db) {}

  // ---- the repository catalog -------------------------------------------------------------------------------------

  // The company's repositories (with the archived ones when asked), by name.
  async catalog(orbitId: string, withArchived = false): Promise<RepositoryCatalogEntry[]> {
    const rows = await this.db.query(`SELECT * FROM workforce.repository_catalog WHERE account_id = $1${withArchived ? "" : " AND archived_at IS NULL"} ORDER BY lower(full_name), id`, [orbitId]);
    return rows.map(entryOf);
  }

  async entry(orbitId: string, id: string, lock = false): Promise<RepositoryCatalogEntry | null> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const r = await this.db.one(`SELECT * FROM workforce.repository_catalog WHERE account_id = $1 AND id = $2${lock ? " FOR UPDATE" : ""}`, [orbitId, id]);
    return r === null ? null : entryOf(r);
  }

  // The entry of a repository as its connector names it (archived or not).
  async entryOf(orbitId: string, source: RepositorySource, externalId: string, lock = false): Promise<RepositoryCatalogEntry | null> {
    const r = await this.db.one(`SELECT * FROM workforce.repository_catalog WHERE account_id = $1 AND source = $2 AND external_id = $3${lock ? " FOR UPDATE" : ""}`, [orbitId, source, externalId]);
    return r === null ? null : entryOf(r);
  }

  async countLive(orbitId: string): Promise<number> {
    const r = await this.db.one("SELECT count(*) AS n FROM workforce.repository_catalog WHERE account_id = $1 AND archived_at IS NULL", [orbitId]);
    return Number(r?.n ?? 0);
  }

  // Registered, or registered again (an archived entry comes back with what its connector says now, and no rule).
  async register(orbitId: string, r: Omit<RepositoryCatalogEntry, "id" | "registeredBy" | "registeredAt" | "archivedAt" | "version">, by: string): Promise<RepositoryCatalogEntry> {
    const row = await this.db.one(
      `INSERT INTO workforce.repository_catalog (id, account_id, source, external_id, full_name, owner, project, name, default_branch, registered_by, registered_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now())
       ON CONFLICT (account_id, source, external_id) DO UPDATE
          SET full_name = EXCLUDED.full_name, owner = EXCLUDED.owner, project = EXCLUDED.project, name = EXCLUDED.name, default_branch = EXCLUDED.default_branch,
              registered_by = EXCLUDED.registered_by, registered_at = EXCLUDED.registered_at, archived_by = NULL, archived_at = NULL,
              version = workforce.repository_catalog.version + 1
        WHERE workforce.repository_catalog.archived_at IS NOT NULL
       RETURNING *`,
      [randomUUID(), orbitId, r.source, r.externalId, r.fullName, r.owner, r.project, r.name, r.defaultBranch, by],
    );
    if (row === null) throw new Error("already registered");
    return entryOf(row);
  }

  async archive(orbitId: string, id: string, by: string): Promise<boolean> {
    return (await this.db.run("UPDATE workforce.repository_catalog SET archived_by = $3, archived_at = now(), version = version + 1 WHERE account_id = $1 AND id = $2 AND archived_at IS NULL", [orbitId, id, by])) === 1;
  }

  // ---- the rules ----------------------------------------------------------------------------------------------------

  // The rules one subject set.
  async rulesOf(orbitId: string, subject: RuleSubject): Promise<StoredRule[]> {
    const rows = await this.db.query(
      `SELECT * FROM workforce.access_rules WHERE account_id = $1 AND scope = $2 AND coalesce(department_id, employee_id, '${ZERO}'::uuid) = coalesce($3::uuid, '${ZERO}'::uuid)
        ORDER BY resource_kind, resource_id`,
      [orbitId, subject.scope, subjectId(subject)],
    );
    return rows.map(ruleOf);
  }

  // Every rule the resolver reads for these departments and employees: the company's, theirs.
  async rulesFor(orbitId: string, departmentIds: readonly string[], employeeIds: readonly string[]): Promise<StoredRule[]> {
    const rows = await this.db.query(
      `SELECT * FROM workforce.access_rules
        WHERE account_id = $1 AND (scope = 'company' OR department_id = ANY ($2::uuid[]) OR employee_id = ANY ($3::uuid[]))`,
      [orbitId, [...departmentIds], [...employeeIds]],
    );
    return rows.map(ruleOf);
  }

  async rule(orbitId: string, subject: RuleSubject, kind: AccessResourceKind, resourceId: string, lock = false): Promise<StoredRule | null> {
    const r = await this.db.one(
      `SELECT * FROM workforce.access_rules
        WHERE account_id = $1 AND scope = $2 AND coalesce(department_id, employee_id, '${ZERO}'::uuid) = coalesce($3::uuid, '${ZERO}'::uuid) AND resource_kind = $4 AND resource_id = $5${lock ? " FOR UPDATE" : ""}`,
      [orbitId, subject.scope, subjectId(subject), kind, resourceId],
    );
    return r === null ? null : ruleOf(r);
  }

  // Sets one rule (null: removes it -- a rule that says nothing is never kept). What it was.
  async setRule(orbitId: string, subject: RuleSubject, kind: AccessResourceKind, resourceId: string, to: { mode: AccessMode; ceiling: GrantedMode | null; branches: readonly string[] } | null, by: string): Promise<void> {
    const at = subjectId(subject);
    if (to === null) {
      await this.db.run(
        `DELETE FROM workforce.access_rules
          WHERE account_id = $1 AND scope = $2 AND coalesce(department_id, employee_id, '${ZERO}'::uuid) = coalesce($3::uuid, '${ZERO}'::uuid) AND resource_kind = $4 AND resource_id = $5`,
        [orbitId, subject.scope, at, kind, resourceId],
      );
      return;
    }
    await this.db.run(
      `INSERT INTO workforce.access_rules (id, account_id, scope, department_id, employee_id, resource_kind, resource_id, mode, ceiling, branches, set_by, set_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now())
       ON CONFLICT (account_id, scope, coalesce(department_id, employee_id, '${ZERO}'::uuid), resource_kind, resource_id) DO UPDATE
          SET mode = EXCLUDED.mode, ceiling = EXCLUDED.ceiling, branches = EXCLUDED.branches, set_by = EXCLUDED.set_by, set_at = EXCLUDED.set_at,
              version = workforce.access_rules.version + 1`,
      [randomUUID(), orbitId, subject.scope, subject.scope === "department" ? at : null, subject.scope === "employee" ? at : null, kind, resourceId, to.mode, to.ceiling, [...to.branches], by],
    );
  }

  // Every rule of one resource, at every scope, removed (it is gone): how many.
  async dropRulesOf(orbitId: string, kind: AccessResourceKind, resourceId: string): Promise<StoredRule[]> {
    return (await this.db.query("DELETE FROM workforce.access_rules WHERE account_id = $1 AND resource_kind = $2 AND resource_id = $3 RETURNING *", [orbitId, kind, resourceId])).map(ruleOf);
  }

  // ---- a mission's repositories ------------------------------------------------------------------------------------

  async keepMissionRepositories(orbitId: string, missionId: string, repositories: readonly { repositoryId: string; branch: string | null }[], by: string): Promise<void> {
    for (const [position, r] of repositories.entries()) {
      await this.db.run(
        `INSERT INTO workforce.mission_repositories (account_id, mission_id, position, repository_id, branch, created_by, created_at) VALUES ($1, $2, $3, $4, $5, $6, now())`,
        [orbitId, missionId, position, r.repositoryId, r.branch, by],
      );
    }
  }

  // A mission's repositories, in the order asked, each with its catalog entry (archived or not).
  async missionRepositories(orbitId: string, missionId: string): Promise<{ entry: RepositoryCatalogEntry; branch: string | null }[]> {
    const rows = await this.db.query(
      `SELECT c.*, m.branch AS mission_branch FROM workforce.mission_repositories m
         JOIN workforce.repository_catalog c ON c.account_id = m.account_id AND c.id = m.repository_id
        WHERE m.account_id = $1 AND m.mission_id = $2 ORDER BY m.position`,
      [orbitId, missionId],
    );
    return rows.map((r) => ({ entry: entryOf(r), branch: maybe(r.mission_branch) }));
  }

  // ---- what the resolver reads of the mailboxes and the Teams accounts --------------------------------------------------

  async mailboxes(orbitId: string): Promise<MailboxResource[]> {
    const rows = await this.db.query("SELECT id, mailbox, provider, state FROM email.connections WHERE account_id = $1 ORDER BY mailbox, id", [orbitId]);
    return rows.map((r) => ({ id: s(r.id), mailbox: s(r.mailbox), provider: s(r.provider), state: s(r.state), usable: r.state !== "disconnected" }));
  }

  async teamsAccounts(orbitId: string): Promise<TeamsAccountResource[]> {
    const rows = await this.db.query("SELECT id, login, state FROM today.connections WHERE account_id = $1 AND provider = 'microsoft_teams' AND state <> 'ended' ORDER BY login, id", [orbitId]);
    return rows.map((r) => ({ id: s(r.id), account: s(r.login), state: s(r.state), usable: true }));
  }

  async databases(orbitId: string): Promise<DatabaseResource[]> {
    const rows = await this.db.query(
      "SELECT id, name, engine, environment, database_name, archived_at FROM db_intelligence.connections WHERE account_id = $1 AND archived_at IS NULL ORDER BY lower(name), id",
      [orbitId],
    );
    return rows.map((r) => ({
      id: s(r.id),
      name: s(r.name),
      engine: s(r.engine),
      environment: s(r.environment),
      databaseName: s(r.database_name),
      usable: r.archived_at === null,
    }));
  }

  // The live grants these departments and employees hold.
  async mailboxGrants(orbitId: string, departmentIds: readonly string[], employeeIds: readonly string[]): Promise<MailboxGrantLayerRow[]> {
    const rows = await this.db.query(
      `SELECT id, connection_id, employee_id, department_id, may_reply, may_send, folder_ids FROM email.mailbox_grants
        WHERE account_id = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())
          AND (department_id = ANY ($2::uuid[]) OR employee_id = ANY ($3::uuid[]))`,
      [orbitId, [...departmentIds], [...employeeIds]],
    );
    return rows.map((r) => ({ id: s(r.id), connectionId: s(r.connection_id), employeeId: maybe(r.employee_id), departmentId: maybe(r.department_id), mayReply: r.may_reply === true, maySend: r.may_send === true, folderIds: strings(r.folder_ids) }));
  }

  async conversationGrants(orbitId: string, departmentIds: readonly string[], employeeIds: readonly string[]): Promise<ConversationGrantLayerRow[]> {
    const rows = await this.db.query(
      `SELECT id, connection_id, employee_id, department_id, may_propose, ARRAY(SELECT c ->> 'key' FROM jsonb_array_elements(conversations) c) AS keys FROM teams.grants
        WHERE account_id = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())
          AND (department_id = ANY ($2::uuid[]) OR employee_id = ANY ($3::uuid[]))`,
      [orbitId, [...departmentIds], [...employeeIds]],
    );
    return rows.map((r) => ({ id: s(r.id), connectionId: s(r.connection_id), employeeId: maybe(r.employee_id), departmentId: maybe(r.department_id), mayPropose: r.may_propose === true, conversations: strings(r.keys) }));
  }
}
