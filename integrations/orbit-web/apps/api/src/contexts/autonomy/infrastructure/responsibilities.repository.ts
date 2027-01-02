// RESPONSIBILITIES, KEPT (0.9.1, ADR 0069): a row for what each is now, a row for every revision of what it said, and a
// row for every yes a person gave one. A revision never changes, and a yes only ever ends; the database refuses anything
// else. What a revision says is read through the check it was made by: one that no longer passes it says so, and is OFF.
//
// WHEN IT IS NEXT LOOKED AT is a time on the row, and who is looking is a lease on it: whoever comes after `look_until`
// takes over from whoever did not come back. What a look found is written only by whoever still holds it.
import { Inject, Injectable } from "@nestjs/common";
import { checkResponsibilityDocument, RESPONSIBILITY_STATES, type ResponsibilityAction, type ResponsibilityCounts, type ResponsibilityDocument, type ResponsibilityKind, type ResponsibilityResources, type ResponsibilitySource, type ResponsibilityState } from "@orbit-web/contracts";
import { notDeleting } from "../../../infra/db/company-fence.js";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";
import { begunAs } from "../../execution/infrastructure/own-work.reader.js";
import { stale } from "../../shared/domain.js";
import { listensTo } from "../domain/listens.js";
import type { Responsibility } from "../domain/responsibility.js";

const s = (v: unknown): string => String(v);
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : s(v));
const maybeIso = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));
const text = (v: unknown): string | null => (v === null || v === undefined ? null : s(v));

const SELECT = "SELECT r.*, v.document, v.digest FROM autonomy.responsibilities r JOIN autonomy.responsibility_revisions v ON v.account_id = r.account_id AND v.responsibility_id = r.id AND v.revision = r.revision";

function responsibilityOf(r: Row): Responsibility {
  const read = checkResponsibilityDocument(r.document);
  return {
    id: s(r.id),
    employeeId: s(r.employee_id),
    state: s(r.state) as ResponsibilityState,
    pause: r.paused_at === null ? null : { since: iso(r.paused_at), until: maybeIso(r.paused_until), reason: s(r.pause_reason ?? "") },
    revision: Number(r.revision),
    document: read.ok ? read.value : (r.document as ResponsibilityDocument),
    problems: read.ok ? [] : read.errors,
    digest: s(r.digest),
    copiedFrom: text(r.copied_from),
    template: text(r.template),
    since: maybeIso(r.since),
    nextLookAt: maybeIso(r.next_look_at),
    lookedAt: maybeIso(r.looked_at),
    createdBy: s(r.created_by),
    createdAt: iso(r.created_at),
    updatedBy: s(r.updated_by),
    updatedAt: iso(r.updated_at),
    retiredAt: maybeIso(r.retired_at),
    version: Number(r.version),
  };
}

export interface ResponsibilityRevision {
  revision: number;
  employeeId: string;
  document: ResponsibilityDocument;
  digest: string;
  material: boolean;
  reason: string;
  by: string;
  at: string;
}
// What is kept of a new revision beside what it says: whether it changed what it may reach or do, and why (a hand-over's).
export interface Revised {
  material: boolean;
  reason?: string;
}

// What a yes is to, beyond its actions: the responsibility's own sources, resources and limits as they were then, and when it
// was to end by itself (null: never), which no yes outlasts.
export interface AuthorizationScope {
  sources: ResponsibilitySource[];
  resources: ResponsibilityResources;
  limits: ResponsibilityDocument["limits"];
  until: string | null;
}
export const scopeOf = ({ sources, resources, limits, expiry }: ResponsibilityDocument): AuthorizationScope => ({ sources, resources, limits, until: expiry.at });
export interface Authorization {
  id: string;
  // For one piece of work alone: a person had it run once.
  once: boolean;
  responsibilityId: string;
  employeeId: string;
  revision: number;
  digest: string;
  actions: ResponsibilityAction[];
  scope: AuthorizationScope;
  grantedBy: string;
  grantedAt: string;
  expiresAt: string | null;
  endedAt: string | null;
  endedBy: string | null;
  endReason: string | null;
}
const authorizationOf = (r: Row): Authorization => ({
  id: s(r.id),
  once: r.once === true,
  responsibilityId: s(r.responsibility_id),
  employeeId: s(r.employee_id),
  revision: Number(r.revision),
  digest: s(r.digest),
  actions: r.actions as ResponsibilityAction[],
  scope: r.scope as AuthorizationScope,
  grantedBy: s(r.granted_by),
  grantedAt: iso(r.granted_at),
  expiresAt: maybeIso(r.expires_at),
  endedAt: maybeIso(r.ended_at),
  endedBy: text(r.ended_by),
  endReason: text(r.end_reason),
});

const revisionOf = (r: Row): ResponsibilityRevision => ({
  revision: Number(r.revision),
  employeeId: s(r.employee_id),
  document: r.document as ResponsibilityDocument,
  digest: s(r.digest),
  material: r.material === true,
  reason: s(r.reason),
  by: s(r.created_by),
  at: iso(r.created_at),
});

// A lease on one responsibility's look.
export interface Look {
  responsibility: Responsibility;
  token: string;
  // How often it had been woken when this look began.
  wakes: number;
}
// What a look leaves: when the next one is, and -- where nobody may look before that, whatever comes -- that.
export interface Looked {
  next: string | null;
  notBefore: string | null;
  // When it is looked at again where something woke it meanwhile.
  stirred: string;
  // Up to when its times were dealt with.
  since: string | null;
}

@Injectable()
export class ResponsibilitiesRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  async get(orbitId: string, id: string, hold = false): Promise<Responsibility | null> {
    const r = await this.db.one(`${SELECT} WHERE r.account_id = $1 AND r.id = $2${hold ? " FOR UPDATE OF r" : ""}`, [orbitId, id]);
    return r === null ? null : responsibilityOf(r);
  }

  // What an employee looks after -- or what of it is over. (Several are held in one order, whoever holds them.)
  async ofEmployee(orbitId: string, employeeId: string, o: { hold?: boolean; retired?: boolean } = {}): Promise<Responsibility[]> {
    return (await this.db.query(`${SELECT} WHERE r.account_id = $1 AND r.employee_id = $2 AND (r.state = 'retired') = $3 ORDER BY ${o.hold === true ? "r.id FOR UPDATE OF r" : "r.created_at, r.id"}`, [orbitId, employeeId, o.retired === true])).map(responsibilityOf);
  }

  // Everybody's of one kind that is switched on.
  async ofKind(orbitId: string, kind: ResponsibilityKind): Promise<Responsibility[]> {
    return (await this.db.query(`${SELECT} WHERE r.account_id = $1 AND r.kind = $2 AND r.state IN ('enabled', 'paused') ORDER BY r.created_at, r.id`, [orbitId, kind])).map(responsibilityOf);
  }

  // What is switched on, and can be read, of these employees: by its name.
  async enabledOf(orbitId: string, employeeIds: readonly string[]): Promise<Responsibility[]> {
    if (employeeIds.length === 0) return [];
    return (await this.db.query(`${SELECT} WHERE r.account_id = $1 AND r.employee_id = ANY($2::uuid[]) AND r.state = 'enabled' ORDER BY r.employee_id, r.name, r.id`, [orbitId, [...employeeIds]])).map(responsibilityOf).filter((r) => r.problems.length === 0);
  }

  async counts(orbitId: string, employeeId: string): Promise<ResponsibilityCounts> {
    const rows = await this.db.query("SELECT state, count(*) AS n FROM autonomy.responsibilities WHERE account_id = $1 AND employee_id = $2 GROUP BY state", [orbitId, employeeId]);
    return { ...(Object.fromEntries(RESPONSIBILITY_STATES.map((x) => [x, 0])) as ResponsibilityCounts), ...Object.fromEntries(rows.map((r) => [s(r.state), Number(r.n)])) };
  }

  // A new one, and its first revision.
  async insert(orbitId: string, r: Omit<Responsibility, "problems">): Promise<void> {
    await this.db.tx(async () => {
      await this.db.query(
        `INSERT INTO autonomy.responsibilities (id, account_id, employee_id, state, revision, name, kind, trigger_kind, priority, critical, expires_at, listens, copied_from, template, created_by, created_at, updated_by, updated_at, version)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $15, $16, 1)`,
        [r.id, orbitId, r.employeeId, r.state, r.revision, ...this.told(r.document), r.copiedFrom, r.template, r.createdBy, r.createdAt],
      );
      await this.revise(orbitId, r, { material: true });
    });
  }

  // It as an act leaves it, against the version it was read at; with a new revision, where it says something new.
  // (`lease`: whoever was looking is not any more -- a person's act is the last word.)
  async save(orbitId: string, r: Responsibility, revised: Revised | null = null): Promise<Responsibility> {
    return this.db.tx(async () => {
      if (revised !== null) await this.revise(orbitId, r, revised);
      const n = await this.db.run(
        `UPDATE autonomy.responsibilities SET employee_id = $4, state = $5, paused_at = $6, paused_until = $7, pause_reason = $8, revision = $9, name = $10, kind = $11, trigger_kind = $12, priority = $13, critical = $14, expires_at = $15,
                listens = $16, next_look_at = $17, not_before = NULL, since = $18, look_token = NULL, look_until = NULL, updated_by = $19, updated_at = $20, retired_at = $21, version = version + 1
          WHERE account_id = $1 AND id = $2 AND version = $3`,
        [orbitId, r.id, r.version, r.employeeId, r.state, r.pause?.since ?? null, r.pause?.until ?? null, r.pause?.reason ?? null, r.revision, ...this.told(r.document), r.nextLookAt, r.since, r.updatedBy, r.updatedAt, r.retiredAt],
      );
      if (n === 0) throw stale("This responsibility was changed meanwhile: look at it as it is now.");
      return { ...r, version: r.version + 1 };
    });
  }

  // What of a document its row says too, so that nobody has to read the document to list it.
  private told(d: ResponsibilityDocument): [string, string, string, number, boolean, string | null, string[]] {
    return [d.name, d.kind, d.trigger.kind, d.priority, d.critical, d.expiry.at, listensTo(d)];
  }

  private async revise(orbitId: string, r: Omit<Responsibility, "problems">, { material, reason }: Revised): Promise<void> {
    await this.db.query(
      "INSERT INTO autonomy.responsibility_revisions (account_id, responsibility_id, revision, employee_id, document, digest, material, reason, created_by, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
      [orbitId, r.id, r.revision, r.employeeId, jsonParam(r.document), r.digest, material, reason ?? "", r.updatedBy, r.updatedAt],
    );
  }

  async revision(orbitId: string, id: string, revision: number): Promise<ResponsibilityRevision | null> {
    return (await this.revisions(orbitId, id, revision))[0] ?? null;
  }

  // What it said, newest first.
  async revisions(orbitId: string, id: string, only: number | null = null): Promise<ResponsibilityRevision[]> {
    const rows = await this.db.query("SELECT * FROM autonomy.responsibility_revisions WHERE account_id = $1 AND responsibility_id = $2 AND ($3::int IS NULL OR revision = $3) ORDER BY revision DESC LIMIT 200", [orbitId, id, only]);
    return rows.map(revisionOf);
  }

  // ---- a person's yes ----------------------------------------------------------------------------------------------

  // One it looks for work by is in force at a time: whoever gives another ends the one before first. (One for a single
  // piece of work stands beside it.)
  async authorize(orbitId: string, a: Omit<Authorization, "endedAt" | "endedBy" | "endReason">): Promise<void> {
    await this.db.query(
      "INSERT INTO autonomy.authorizations (id, account_id, responsibility_id, employee_id, revision, digest, actions, scope, granted_by, granted_at, expires_at, once) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)",
      [a.id, orbitId, a.responsibilityId, a.employeeId, a.revision, a.digest, a.actions, jsonParam(a.scope), a.grantedBy, a.grantedAt, a.expiresAt, a.once],
    );
  }

  // The one each of these looks for work by, where it was never ended (it may have run out: whoever asks looks at
  // `expiresAt`).
  async inForce(orbitId: string, responsibilityIds: readonly string[]): Promise<Map<string, Authorization>> {
    const rows = responsibilityIds.length === 0 ? [] : await this.db.query("SELECT * FROM autonomy.authorizations WHERE account_id = $1 AND responsibility_id = ANY($2) AND ended_at IS NULL AND NOT once", [orbitId, responsibilityIds]);
    return new Map(rows.map(authorizationOf).map((a) => [a.responsibilityId, a]));
  }
  async authorization(orbitId: string, responsibilityId: string): Promise<Authorization | null> {
    return (await this.inForce(orbitId, [responsibilityId])).get(responsibilityId) ?? null;
  }
  // One of them by its own id, ended or not.
  async authorizationOf(orbitId: string, id: string): Promise<Authorization | null> {
    const r = await this.db.one("SELECT * FROM autonomy.authorizations WHERE account_id = $1 AND id = $2", [orbitId, id]);
    return r === null ? null : authorizationOf(r);
  }

  // What a mission is held to that an employee began by itself, whoever works at it: the yes it began under (null: it is
  // known no more). Null: somebody gave it -- or took it over since, and it is work like any other. A colleague's check of what
  // came of such work (`checking`) is held to the same one.
  async heldTo(orbitId: string, missionId: string): Promise<{ yes: Authorization | null; checking: boolean } | null> {
    const r = await this.db.one(
      `SELECT y.*, m.origin_kind = 'check' AS checking FROM workforce.missions m JOIN workforce.assignments a ON a.account_id = m.account_id AND a.mission_id = m.id AND a.parent_id IS NULL AND a.apart
         LEFT JOIN autonomy.occurrences o ON o.account_id = m.account_id AND o.mission_id = ${begunAs("m")} AND o.began_at IS NOT NULL
         LEFT JOIN autonomy.authorizations y ON y.account_id = o.account_id AND y.id = o.authorization_id
        WHERE m.account_id = $1 AND m.id = $2 AND m.origin_kind IN ('responsibility', 'check')`,
      [orbitId, missionId],
    );
    return r === null ? null : { yes: r.id === null ? null : authorizationOf(r), checking: r.checking === true };
  }
  // Whether a mission is a colleague's check of what somebody else's work came to.
  async isCheck(orbitId: string, missionId: string): Promise<boolean> {
    return (await this.db.one("SELECT 1 AS x FROM workforce.missions WHERE account_id = $1 AND id = $2 AND origin_kind = 'check'", [orbitId, missionId])) !== null;
  }
  // One that work began under, and the one its responsibility looks for work by now (null each: there is none).
  async thenAndNow(orbitId: string, id: string): Promise<{ began: Authorization | null; standing: Authorization | null }> {
    const rows = await this.db.query(
      `SELECT * FROM autonomy.authorizations WHERE account_id = $1 AND responsibility_id = (SELECT responsibility_id FROM autonomy.authorizations WHERE account_id = $1 AND id = $2)
          AND (id = $2 OR (ended_at IS NULL AND NOT once))`,
      [orbitId, id],
    );
    const all = rows.map(authorizationOf);
    return { began: all.find((a) => a.id === id) ?? null, standing: all.find((a) => a.endedAt === null && !a.once) ?? null };
  }

  async authorizations(orbitId: string, responsibilityId: string): Promise<Authorization[]> {
    return (await this.db.query("SELECT * FROM autonomy.authorizations WHERE account_id = $1 AND responsibility_id = $2 ORDER BY granted_at DESC, id LIMIT 200", [orbitId, responsibilityId])).map(authorizationOf);
  }

  // Whether the one it looks for work by was in force to end.
  async endAuthorization(orbitId: string, responsibilityId: string, by: string, reason: string, at: string): Promise<boolean> {
    return (await this.db.run("UPDATE autonomy.authorizations SET ended_at = $3, ended_by = $4, end_reason = $5 WHERE account_id = $1 AND responsibility_id = $2 AND ended_at IS NULL AND NOT once", [orbitId, responsibilityId, at, by, reason])) > 0;
  }
  // The same of one for a single piece of work.
  async endOnce(orbitId: string, id: string, by: string, reason: string, at: string): Promise<boolean> {
    return (await this.db.run("UPDATE autonomy.authorizations SET ended_at = $3, ended_by = $4, end_reason = $5 WHERE account_id = $1 AND id = $2 AND ended_at IS NULL AND once", [orbitId, id, at, by, reason])) > 0;
  }

  // ---- looking -----------------------------------------------------------------------------------------------------

  // What is due, in turn: the longest waiting of each account, and in it of each employee, before the second of anyone.
  async due(now: string, limit: number): Promise<{ orbitId: string; id: string }[]> {
    const rows = await this.db.query(
      `SELECT account_id, id FROM (
         SELECT d.*, row_number() OVER (PARTITION BY account_id ORDER BY of_employee, next_look_at, id) AS of_account FROM (
           SELECT r.account_id, r.id, r.next_look_at, row_number() OVER (PARTITION BY r.account_id, r.employee_id ORDER BY r.next_look_at, r.id) AS of_employee
             FROM autonomy.responsibilities r
            WHERE r.next_look_at <= $1 AND (r.look_until IS NULL OR r.look_until <= $1) AND ${notDeleting("r.account_id")}) d) q
       ORDER BY of_account, of_employee, next_look_at, id LIMIT $2`,
      [now, limit],
    );
    return rows.map((r) => ({ orbitId: s(r.account_id), id: s(r.id) }));
  }

  // Takes one that is due, until `until` (null: somebody else has it, or it is due no more).
  async look(orbitId: string, id: string, token: string, now: string, until: string): Promise<Look | null> {
    return this.db.tx(async () => {
      const r = await this.db.one(`${SELECT} WHERE r.account_id = $1 AND r.id = $2 AND r.next_look_at <= $3 AND (r.look_until IS NULL OR r.look_until <= $3) FOR UPDATE OF r SKIP LOCKED`, [orbitId, id, now]);
      if (r === null) return null;
      await this.db.query("UPDATE autonomy.responsibilities SET look_token = $3, look_until = $4 WHERE account_id = $1 AND id = $2", [orbitId, id, token, until]);
      return { responsibility: responsibilityOf(r), token, wakes: Number(r.wakes) };
    });
  }

  // The look is over, and when the next one is (false: it was not this one's any more, and nothing was changed). Asked in
  // the transaction that writes what it found, so what somebody else may have found again is never written twice. What came
  // while it looked may have come too late for it: then it is looked at again soon.
  async looked(orbitId: string, { responsibility: { id }, token, wakes }: Look, n: Looked, at: string): Promise<boolean> {
    const rows = await this.db.run(
      `UPDATE autonomy.responsibilities SET looked_at = $4, look_token = NULL, look_until = NULL, since = COALESCE($8, since), not_before = $6,
              next_look_at = CASE WHEN wakes = $9 OR $6::timestamptz IS NOT NULL THEN $5::timestamptz ELSE LEAST($5::timestamptz, $7::timestamptz) END
        WHERE account_id = $1 AND id = $2 AND look_token = $3`,
      [orbitId, id, token, at, n.next, n.notBefore, n.stirred, n.since, wakes],
    );
    return rows > 0;
  }

  // Something one of these names happened: whoever listens to it is looked at soon (not before it may be), and several at
  // once are one look. Nobody is woken whose employee is switched off.
  async stir(orbitId: string, names: readonly string[], at: string): Promise<number> {
    return this.db.run(
      `UPDATE autonomy.responsibilities SET wakes = wakes + 1, next_look_at = GREATEST(LEAST(next_look_at, $3::timestamptz), not_before)
        WHERE account_id = $1 AND id IN (
          SELECT r.id FROM autonomy.responsibilities r JOIN autonomy.profiles p ON p.account_id = r.account_id AND p.employee_id = r.employee_id AND p.enabled
           WHERE r.account_id = $1 AND r.listens && $2::text[] AND (r.state = 'enabled' OR (r.state = 'paused' AND r.paused_until IS NOT NULL)) AND (r.expires_at IS NULL OR r.expires_at > $3) ORDER BY r.id FOR NO KEY UPDATE OF r)`,
      [orbitId, names, at],
    );
  }

  // What employees may know is not what it was -- one's, a department's, everybody's: whoever could not read all it watches is
  // looked at again soon.
  async stirBehind(orbitId: string, whose: { employeeId?: string; departmentId?: string }, at: string): Promise<number> {
    return this.db.run(
      `UPDATE autonomy.responsibilities SET wakes = wakes + 1, next_look_at = GREATEST(LEAST(next_look_at, $2::timestamptz), not_before)
        WHERE account_id = $1 AND next_look_at IS NOT NULL AND id IN (
          SELECT r.id FROM autonomy.responsibilities r JOIN workforce.employees e ON e.account_id = r.account_id AND e.id = r.employee_id
           WHERE r.account_id = $1 AND ($3::uuid IS NULL OR e.id = $3) AND ($4::uuid IS NULL OR e.department_id = $4)
             AND EXISTS (SELECT 1 FROM autonomy.source_reads x WHERE x.account_id = r.account_id AND x.responsibility_id = r.id AND (x.failing_since IS NOT NULL OR x.missing IS NOT NULL))
           ORDER BY r.id FOR NO KEY UPDATE OF r)`,
      [orbitId, at, whose.employeeId ?? null, whose.departmentId ?? null],
    );
  }

  // Its employee is not what it was (switched on or off, set differently, at work again): everything it looks after that is
  // on is looked at again -- now, or not at all (null). Whoever was looking is not any more. (`since`: its times count from
  // then on.)
  async lookAgain(orbitId: string, employeeId: string, at: string | null, since: string | null = null): Promise<void> {
    await this.db.query(
      `UPDATE autonomy.responsibilities SET next_look_at = $3, not_before = NULL, look_token = NULL, look_until = NULL, since = COALESCE($4, since)
        WHERE account_id = $1 AND id IN (SELECT id FROM autonomy.responsibilities WHERE account_id = $1 AND employee_id = $2 AND state IN ('enabled', 'paused') ORDER BY id FOR NO KEY UPDATE)`,
      [orbitId, employeeId, at, since],
    );
  }
}
