// WHAT ORBIT WEB WROTE DOWN ITSELF OF ONE ATTEMPT (0.9.1, ADR 0069; domain/shown.ts): what it was given, what it ran and how that
// ended, what it read under a grant and from which databases, and where its sandbox went. None of it is the employee's word. Of
// what an attempt may do thousands of times -- a command, a query, a host it goes to -- only what it names is looked for.
import { Inject, Injectable } from "@nestjs/common";
import { Db, type Row } from "../../../infra/db/db.js";
import { tellsOf, type Tells } from "../domain/command-line.js";
import type { Named, SeenAttempt, SeenCommand, SeenThere } from "../domain/shown.js";

// Under these, what it read may hold the address of any page.
const HOLDS_PAGES = ["connector", "knowledge", "mailbox", "teams"];

@Injectable()
export class AttemptSeenReader {
  constructor(@Inject(Db) private readonly db: Db) {}

  // All of it but the files it hands in. `web`: whether its AI might look things up on the web by itself.
  async of(orbitId: string, runId: string, { web, ...named }: Named & { web: boolean }): Promise<Omit<SeenAttempt, "files">> {
    const [run, inputs, about, commands, queries, databases, given, used, hosts] = await Promise.all([
      this.db.one("SELECT sandbox->'shell' = 'true'::jsonb AS shell FROM workforce.runs WHERE account_id = $1 AND id = $2", [orbitId, runId]),
      this.db.query("SELECT name, staged_at AS at FROM workforce.attempt_inputs WHERE account_id = $1 AND run_id = $2", [orbitId, runId]),
      // (Its root alone was given what the mission was made for.)
      this.db.one(
        `SELECT i.input::text AS said FROM workforce.runs r
           JOIN workforce.assignments a ON a.account_id = r.account_id AND a.id = r.assignment_id AND a.parent_id IS NULL
           JOIN workforce.mission_inputs i ON i.account_id = a.account_id AND i.mission_id = a.mission_id
          WHERE r.account_id = $1 AND r.id = $2`,
        [orbitId, runId],
      ),
      named.commands.length === 0 ? Promise.resolve([]) : this.db.query(
        `SELECT * FROM (SELECT row_number() OVER (ORDER BY seq) AS n, command, exit_code, timed_out, tells, ran_at FROM workforce.run_commands WHERE account_id = $1 AND run_id = $2) c
          WHERE c.n = ANY($3::bigint[])`,
        [orbitId, runId, named.commands],
      ),
      named.queries.length === 0 ? Promise.resolve([]) : this.db.query(
        `SELECT q.id, c.name, q.outcome, q.row_count, q.executed_at FROM db_intelligence.query_receipts q
           JOIN db_intelligence.connections c ON c.account_id = q.account_id AND c.id = q.connection_id
          WHERE q.account_id = $1 AND q.run_id = $2 AND q.id = ANY($3::uuid[])`,
        [orbitId, runId, named.queries],
      ),
      this.db.query(
        `SELECT c.name, min(q.executed_at) AS at FROM db_intelligence.query_receipts q JOIN db_intelligence.connections c ON c.account_id = q.account_id AND c.id = q.connection_id
          WHERE q.account_id = $1 AND q.run_id = $2 AND q.outcome = 'ok' GROUP BY c.name`,
        [orbitId, runId],
      ),
      // (Its clone is one for all of an assignment's attempts, made from the commit that was there at the first of them.)
      this.db.query(
        `SELECT c.full_name AS name, k.upstream_revision AS commit, k.cloned_at AS at FROM workforce.runs r
           JOIN workforce.assignments a ON a.account_id = r.account_id AND a.id = r.assignment_id
           JOIN workforce.mission_repositories m ON m.account_id = a.account_id AND m.mission_id = a.mission_id
           JOIN workforce.repository_catalog c ON c.account_id = m.account_id AND c.id = m.repository_id
           LEFT JOIN LATERAL (
             SELECT x.upstream_revision, x.cloned_at FROM workforce.assignment_repositories x
               JOIN workforce.employee_repositories e ON e.account_id = x.account_id AND e.id = x.managed_id AND e.repository_id = m.repository_id
              WHERE x.account_id = a.account_id AND x.assignment_id = a.id AND x.employee_id = a.employee_id ORDER BY x.cloned_at DESC LIMIT 1) k ON true
          WHERE r.account_id = $1 AND r.id = $2 ORDER BY m.position`,
        [orbitId, runId],
      ),
      this.db.query(
        `SELECT u.scope, u.first_used_at AS at, c.full_name AS repository, COALESCE(e.mailbox, t.login) AS name FROM intelligence.grant_uses u
           LEFT JOIN workforce.repository_catalog c ON u.scope LIKE 'repository:%' AND c.account_id = u.account_id AND c.id::text = split_part(u.scope, ':', 2)
           LEFT JOIN email.connections e ON u.scope LIKE 'mailbox:%' AND e.account_id = u.account_id AND e.id::text = split_part(u.scope, ':', 2)
           LEFT JOIN today.connections t ON u.scope LIKE 'teams:%' AND t.account_id = u.account_id AND t.id::text = split_part(u.scope, ':', 2)
          WHERE u.account_id = $1 AND u.run_id = $2 ORDER BY u.first_used_at`,
        [orbitId, runId],
      ),
      named.hosts.length === 0 ? Promise.resolve([]) : this.db.query(
        "SELECT lower(host) AS name, min(opened_at) AS at FROM workforce.run_connections WHERE account_id = $1 AND run_id = $2 AND verdict <> 'refused' AND lower(host) = ANY($3::text[]) GROUP BY 1",
        [orbitId, runId, named.hosts],
      ),
    ]);
    return {
      inputs: inputs.map(thereOf),
      about: about === null ? "" : String(about.said),
      shell: run?.shell === true,
      commands: new Map(commands.map((r) => [Number(r.n), commandOf(r)])),
      queries: queries.map((r) => ({ id: String(r.id), database: String(r.name), ok: r.outcome === "ok", rows: Number(r.row_count), at: when(r.executed_at) })),
      repositories: each([...given, ...used.map((r) => ({ name: r.repository, at: r.at, commit: null }))]).map((r) => ({ ...thereOf(r), commit: r.commit === null ? null : String(r.commit) })),
      read: each([...used, ...databases]).map(thereOf),
      hosts: hosts.map(thereOf),
      elsewhere: web || used.some((r) => HOLDS_PAGES.includes(String(r.scope).split(":")[0] ?? "")),
    };
  }
}

const when = (v: unknown): string => (v instanceof Date ? v : new Date(String(v))).toISOString();
const thereOf = (r: Row): SeenThere => ({ name: String(r.name), at: r.at === null ? null : when(r.at) });
const commandOf = (r: Row): SeenCommand => ({
  command: String(r.command), exitCode: r.exit_code === null ? null : Number(r.exit_code), timedOut: r.timed_out === true, tells: (r.tells as Tells | null) ?? tellsOf(String(r.command)), at: when(r.ran_at),
});
// Each that has a name, once: as it is said first.
const each = (of: readonly Row[]): Row[] => of.filter((r, i) => typeof r.name === "string" && of.findIndex((x) => x.name === r.name) === i);
