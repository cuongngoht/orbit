// THE INPUT A MISSION WAS GIVEN (0.8.2: a template's; 0.9.0: also one a person gave from what waits for them; 0.9.1: also what
// an employee's responsibility found): kept beside the mission, in the transaction that made it, with the SHA-256 of its
// canonical JSON. It is data its root attempts read as /input/request.json -- never words of the mission's title, goal or
// brief -- and it is never changed: a mission keeps the input it was made for.
import { Inject, Injectable } from "@nestjs/common";
import { Db, jsonParam } from "../../../infra/db/db.js";
import { requestDigest } from "../../shared/infrastructure/idempotency.js";

// Data by name: a template's is flat (TemplateInput), what was found has a list in it.
export type MissionInput = Readonly<Record<string, unknown>>;

export interface MissionInputRecord {
  input: MissionInput;
  digest: string;
  createdAt: string;
}

@Injectable()
export class MissionInputRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // In the transaction that inserts the mission.
  async keep(orbitId: string, missionId: string, input: MissionInput, at: string): Promise<void> {
    await this.db.query("INSERT INTO workforce.mission_inputs (account_id, mission_id, input, digest, created_at) VALUES ($1, $2, $3::jsonb, $4, $5)", [orbitId, missionId, jsonParam(input), requestDigest(input), at]);
  }

  async of(orbitId: string, missionId: string): Promise<MissionInputRecord | null> {
    const r = await this.db.one("SELECT input, digest, created_at FROM workforce.mission_inputs WHERE account_id = $1 AND mission_id = $2", [orbitId, missionId]);
    return r === null ? null : { input: r.input as MissionInput, digest: String(r.digest), createdAt: String(r.created_at) };
  }
}
