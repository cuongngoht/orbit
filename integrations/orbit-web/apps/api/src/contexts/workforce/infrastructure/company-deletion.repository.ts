// A COMPANY'S DELETION, AS THE DATABASE KEEPS IT (0.9.1, ADR 0068): what is being deleted and how far that is, on the
// office's own row; what the company holds, counted; and its rows removed in the order company-tables.ts gives -- a piece
// of a table at a time, or the rows that refer to one another together.
//
// Nothing here decides anything: who may ask, what has to have stopped first and when it is over are
// CompanyDeletionService's. What it removes, PostgreSQL itself lets go of for a company being deleted and for no other
// (migration 32).
import { Inject, Injectable } from "@nestjs/common";
import type { CompanyDeletion, CompanyDeletionStep, CompanyHolds } from "@orbit-web/contracts";
import { Db, type Param, type Row } from "../../../infra/db/db.js";
import { stale } from "../../shared/domain.js";
import { COMPANY_TABLES, type Removal, type TableRows } from "../domain/company-tables.js";
import { deletionOf } from "./repositories.js";

const str = (v: unknown): string => String(v);

// How many rows of a table go in one statement (a transaction of its own): small enough that nobody waits for it.
const PIECE = 5_000;

export interface CompanyRow {
  officeId: string;
  name: string;
  version: number;
  deletion: (CompanyDeletion & { id: string }) | null;
}

function companyOf(r: Row): CompanyRow {
  const deletion = deletionOf(r);
  return { officeId: str(r.id), name: str(r.name), version: Number(r.version), deletion: deletion === null ? null : { ...deletion, id: str(r.deletion_id) } };
}

const COLUMNS = "id, name, version, deletion_id, deletion_requested_at, deletion_requested_by, deletion_step, deletion_waiting";

// Whether `sql` asks for the kinds of background work that are the account's own ($2): PostgreSQL refuses a parameter
// nothing names.
const params = (sql: string, orbitId: string, ownKinds: readonly string[]): Param[] => (sql.includes("$2") ? [orbitId, ownKinds] : [orbitId]);

const whose = (t: TableRows): string => `account_id = $1${t.rows === undefined ? "" : ` AND ${t.rows}`}`;

// One step's statement: a piece of its one table, or every row of each of its tables. It answers how many went (`n`).
export function removalSql(step: Removal, piece = PIECE): string {
  if (step.how === "pieces") {
    const [t] = step.of as [TableRows];
    return `WITH gone AS (DELETE FROM ${t.table} WHERE ctid = ANY (ARRAY(SELECT ctid FROM ${t.table} WHERE ${whose(t)} LIMIT ${piece})) RETURNING 1) SELECT count(*) AS n FROM gone`;
  }
  const names = step.of.map((_t, i) => `gone_${i}`);
  return `WITH ${step.of.map((t, i) => `${names[i]} AS (DELETE FROM ${t.table} WHERE ${whose(t)} RETURNING 1)`).join(", ")} SELECT ${names.map((n) => `(SELECT count(*) FROM ${n})`).join(" + ")} AS n`;
}

// The tables that still hold something of the company.
export const leftSql = (): string => COMPANY_TABLES.flatMap((step) => step.of.map((t) => `SELECT '${t.table}' AS t WHERE EXISTS (SELECT 1 FROM ${t.table} WHERE ${whose(t)})`)).join("\nUNION ALL ");

@Injectable()
export class CompanyDeletionRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // The account's company, and its deletion if it is being deleted. `lock`: to change it, inside a transaction.
  async company(orbitId: string, lock = false): Promise<CompanyRow | null> {
    const row = await this.db.one(`SELECT ${COLUMNS} FROM workforce.offices WHERE account_id = $1${lock ? " FOR UPDATE" : ""}`, [orbitId]);
    return row === null ? null : companyOf(row);
  }

  // Every company being deleted, whatever became of its background work (a start looks at each).
  async going(): Promise<{ orbitId: string; deletionId: string }[]> {
    return (await this.db.query("SELECT account_id, deletion_id FROM workforce.offices WHERE deletion_id IS NOT NULL ORDER BY deletion_requested_at, id")).map((r) => ({ orbitId: str(r.account_id), deletionId: str(r.deletion_id) }));
  }

  // From here on it is being deleted: against the version its owner read (If-Match).
  async begin(orbitId: string, deletionId: string, by: string, at: string, expectedVersion: number): Promise<CompanyRow> {
    const row = await this.db.one(
      `UPDATE workforce.offices SET deletion_id = $2, deletion_requested_at = $3, deletion_requested_by = $4, deletion_step = 'stopping', updated_at = $3, version = version + 1
        WHERE account_id = $1 AND version = $5 AND deletion_id IS NULL RETURNING ${COLUMNS}`,
      [orbitId, deletionId, at, by, expectedVersion],
    );
    if (row === null) throw stale("The company changed since it was read: read it again.");
    return companyOf(row);
  }

  // Whether nobody is in the middle of a command that may not have seen that it is being deleted (company-gate.ts: each
  // holds the company while it runs). Asked in the caller's transaction, it keeps them out to its end; it never waits.
  async quiet(orbitId: string): Promise<boolean> {
    return (await this.db.one("SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS ok", [`company:${orbitId}`]))?.ok === true;
  }

  // How far it is, and what it waits for (null: it goes on). Whether that said anything new.
  async at(orbitId: string, deletionId: string, step: CompanyDeletionStep, waiting: string | null): Promise<boolean> {
    return (
      (await this.db.run(
        `UPDATE workforce.offices SET deletion_step = $3, deletion_waiting = $4, updated_at = now(), version = version + 1
          WHERE account_id = $1 AND deletion_id = $2 AND (deletion_step <> $3 OR deletion_waiting IS DISTINCT FROM $4)`,
        [orbitId, deletionId, step, waiting === null ? null : waiting.slice(0, 500)],
      )) > 0
    );
  }

  // What its owner is about to delete: who and what, and how much room it takes.
  async holds(orbitId: string): Promise<CompanyHolds> {
    const r = (await this.db.one(
      `SELECT (SELECT count(*) FROM workforce.departments WHERE account_id = $1) AS departments,
              (SELECT count(*) FROM workforce.employees WHERE account_id = $1 AND employment <> 'deleted') AS employees,
              (SELECT count(*) FROM workforce.missions WHERE account_id = $1) AS missions,
              (SELECT count(*) FROM workforce.missions WHERE account_id = $1 AND state = 'open') AS open_missions,
              (SELECT count(*) FROM records.documents WHERE account_id = $1) AS records,
              (SELECT count(*) FROM workforce.repository_catalog WHERE account_id = $1) AS repositories,
              (SELECT count(*) FROM db_intelligence.connections WHERE account_id = $1) AS databases,
              (SELECT count(*) FROM automation.trigger_rules WHERE account_id = $1) + (SELECT count(*) FROM workforce.schedules WHERE account_id = $1) AS automations,
              (SELECT COALESCE(sum(used_mib), 0) FROM workforce.storage_usage WHERE account_id = $1 AND category <> 'research') AS storage`,
      [orbitId],
    )) as Row;
    return {
      departments: Number(r.departments),
      employees: Number(r.employees),
      missions: Number(r.missions),
      openMissions: Number(r.open_missions),
      records: Number(r.records),
      repositories: Number(r.repositories),
      databases: Number(r.databases),
      automations: Number(r.automations),
      storageMiB: Math.round(Number(r.storage)),
    };
  }

  // One statement of one step, in a transaction of its own. How many rows went: 0, and the step is over.
  async removeSome(orbitId: string, ownKinds: readonly string[], step: Removal): Promise<number> {
    const sql = removalSql(step);
    return this.db.tx(async () => {
      // A step that goes in one statement takes as long as the company is big.
      if (step.how === "together") await this.db.query("SELECT set_config('statement_timeout', '600000', true)");
      return Number((await this.db.one(sql, params(sql, orbitId, ownKinds)))?.n ?? 0);
    });
  }

  // What still holds something of it.
  async left(orbitId: string, ownKinds: readonly string[]): Promise<string[]> {
    const sql = leftSql();
    return (await this.db.query(sql, params(sql, orbitId, ownKinds))).map((r) => str(r.t));
  }

  // The company itself, in the transaction that says it is gone: its office's row; its employees, named in the account's
  // governance and audit for as long as those are kept, marked deleted; and what it held of the host's room given back.
  async finish(orbitId: string, deletionId: string, at: string): Promise<{ employees: number }> {
    const employees = await this.db.run("UPDATE governance.account_resources SET deleted_at = $2 WHERE account_id = $1 AND kind = 'employee' AND deleted_at IS NULL", [orbitId, at]);
    await this.db.query("UPDATE workforce.budgets SET reserved_cpu_millis = 0, reserved_memory_mib = 0, running = 0, updated_at = $2, version = version + 1 WHERE account_id = $1 AND (reserved_cpu_millis <> 0 OR reserved_memory_mib <> 0 OR running <> 0)", [orbitId, at]);
    if ((await this.db.run("DELETE FROM workforce.offices WHERE account_id = $1 AND deletion_id = $2", [orbitId, deletionId])) !== 1) throw new Error("the office being deleted is not there");
    return { employees };
  }
}
