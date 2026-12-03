// MISSION TEMPLATES' ROWS (0.8.2): one row per template (its name, state, current revision and version) and every
// revision of its document kept whole -- with the SHA-256 of its canonical JSON -- and never changed (a trigger in the
// database refuses it): a mission and an approval name the revision they were made from.
import { Inject, Injectable } from "@nestjs/common";
import type { MissionTemplateDocument, MissionTemplateRevisionView, MissionTemplateState, MissionTemplateView } from "@orbit-web/contracts";
import { Db, jsonParam, type Row } from "../../../infra/db/db.js";
import { requestDigest } from "../../shared/infrastructure/idempotency.js";

const s = (v: unknown): string => String(v);

const CURRENT = `SELECT t.*, r.document, r.digest FROM workforce.mission_templates t
  JOIN workforce.mission_template_revisions r ON r.account_id = t.account_id AND r.template_id = t.id AND r.revision = t.revision`;

const viewOf = (r: Row): MissionTemplateView => ({
  id: s(r.id),
  name: s(r.name),
  state: s(r.state) as MissionTemplateState,
  revision: Number(r.revision),
  document: r.document as MissionTemplateDocument,
  digest: s(r.digest),
  createdBy: s(r.created_by),
  createdAt: s(r.created_at),
  updatedAt: s(r.updated_at),
  version: Number(r.version),
});

const revisionOf = (r: Row): MissionTemplateRevisionView => ({ revision: Number(r.revision), document: r.document as MissionTemplateDocument, digest: s(r.digest), createdBy: s(r.created_by), createdAt: s(r.created_at) });

export const documentDigest = (document: MissionTemplateDocument): string => requestDigest(document);

@Injectable()
export class MissionTemplateRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  async list(orbitId: string): Promise<MissionTemplateView[]> {
    return (await this.db.query(`${CURRENT} WHERE t.account_id = $1 ORDER BY lower(t.name), t.id`, [orbitId])).map(viewOf);
  }

  // `lock`: "share" holds the template as it is until the transaction ends (a mission made from it), "update" takes it to
  // change it.
  async get(orbitId: string, id: string, lock: "share" | "update" | null = null): Promise<MissionTemplateView | null> {
    const r = await this.db.one(`${CURRENT} WHERE t.account_id = $1 AND t.id = $2${lock === null ? "" : lock === "share" ? " FOR SHARE OF t" : " FOR UPDATE OF t"}`, [orbitId, id]);
    return r === null ? null : viewOf(r);
  }

  async revision(orbitId: string, id: string, revision: number): Promise<MissionTemplateRevisionView | null> {
    const r = await this.db.one("SELECT revision, document, digest, created_by, created_at FROM workforce.mission_template_revisions WHERE account_id = $1 AND template_id = $2 AND revision = $3", [orbitId, id, revision]);
    return r === null ? null : revisionOf(r);
  }

  async revisions(orbitId: string, id: string): Promise<MissionTemplateRevisionView[]> {
    return (await this.db.query("SELECT revision, document, digest, created_by, created_at FROM workforce.mission_template_revisions WHERE account_id = $1 AND template_id = $2 ORDER BY revision DESC", [orbitId, id])).map(revisionOf);
  }

  async insert(orbitId: string, id: string, name: string, document: MissionTemplateDocument, by: string, at: string): Promise<void> {
    await this.db.query("INSERT INTO workforce.mission_templates (id, account_id, name, state, revision, created_by, created_at, updated_at) VALUES ($1, $2, $3, 'active', 1, $4, $5, $5)", [id, orbitId, name, by, at]);
    await this.keepRevision(orbitId, id, 1, document, by, at);
  }

  // The template's name and state, and -- when its document changed -- a new revision of it. Its version moves either way.
  async update(t: MissionTemplateView, orbitId: string, change: { name: string; state: MissionTemplateState; document: MissionTemplateDocument | null }, by: string, at: string): Promise<void> {
    const revision = change.document === null ? t.revision : t.revision + 1;
    if (change.document !== null) await this.keepRevision(orbitId, t.id, revision, change.document, by, at);
    await this.db.query("UPDATE workforce.mission_templates SET name = $3, state = $4, revision = $5, updated_at = $6, version = version + 1 WHERE account_id = $1 AND id = $2", [orbitId, t.id, change.name, change.state, revision, at]);
  }

  private async keepRevision(orbitId: string, id: string, revision: number, document: MissionTemplateDocument, by: string, at: string): Promise<void> {
    await this.db.query("INSERT INTO workforce.mission_template_revisions (account_id, template_id, revision, document, digest, created_by, created_at) VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7)", [orbitId, id, revision, jsonParam(document), documentDigest(document), by, at]);
  }
}
